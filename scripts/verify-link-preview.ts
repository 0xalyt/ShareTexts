import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { fetchPreview, fetchPreviewImage } from '../server-link-preview';
import { previewTarget } from '../src/lib/previewTarget';

const link = new URL('https://example.com/article');
const publicAnswer = { address: '93.184.216.34', family: 4 };
const neverResolve = async () => assert.fail('a literal address must not use DNS');
const neverOpen = async () => assert.fail('a non-public address must never be dialed');
for (const literal of [
  '127.0.0.1', '10.0.0.1', '100.64.0.1', '169.254.169.254', '172.16.0.1',
  '192.168.1.1', '0.0.0.0', '[::1]', '[::ffff:7f00:1]', '[fd00::1]', '[fe80::1]',
  '[64:ff9b::a00:1]', '[2002:7f00:1::1]',
]) {
  let dials = 0;
  let lookups = 0;
  assert.equal(await fetchPreview(new URL(`http://${literal}/`), async () => {
    lookups++;
    return neverResolve();
  }, async () => {
    dials++;
    return neverOpen();
  }), null);
  assert.equal(dials, 0, `${literal} must not be dialed`);
  assert.equal(lookups, 0, `${literal} must not use DNS`);
}

for (const addresses of [
  [],
  [{ address: '127.0.0.1', family: 4 }],
  [publicAnswer, { address: '::ffff:127.0.0.1', family: 6 }],
  [{ ...publicAnswer, family: 6 }],
]) {
  let dials = 0;
  assert.equal(await fetchPreview(link, async () => addresses, async () => {
    dials++;
    return neverOpen();
  }), null);
  assert.equal(dials, 0, 'private, mixed, invalid and empty DNS results never reach transport');
}

function page(statusCode: number, headers: IncomingMessage['headers'], html: string | Buffer = '') {
  return Object.assign(Readable.from([Buffer.from(html)]), { statusCode, headers }) as unknown as IncomingMessage;
}

let lookups = 0;
let dials = 0;
for (const currentTitle of ['First title', 'Changed title']) {
  const result = await fetchPreview(link, async hostname => {
    assert.equal(hostname, link.hostname);
    return ++lookups === dials + 1 ? [publicAnswer] : [{ address: '127.0.0.1', family: 4 }];
  }, async (_url, options) => {
    dials++;
    assert.equal(options.hostname, publicAnswer.address, 'dial the validated address, not the DNS name');
    assert.equal(options.family, publicAnswer.family);
    assert.equal(options.port, 443);
    assert.equal(options.servername, link.hostname, 'keep normal TLS certificate verification');
    assert.deepEqual((options.headers as Record<string, string>).Host, link.host);
    assert.equal(options.path, '/article');
    assert.equal(options.agent, false);
    return page(200, { 'content-type': 'text/html; charset=utf-8' },
      `<head><title>${currentTitle}</title><meta name="description" content="Short summary"></head>`);
  });
  assert.deepEqual(result, { title: currentTitle, description: 'Short summary' }, 'return only fresh metadata, never the source URL');
}
assert.equal(lookups, 2, 'each preview has one validation lookup and no DNS connect lookup');
assert.equal(dials, 2, 'a repeated preview fetches fresh metadata');

for (const excluded of ['https://cdn.example.com/cover.png?token=private', 'http://[', 'https://host.internal/cover.png']) {
  for (const firstKey of ['og:image:secure_url', 'og:image']) {
    const result = await fetchPreview(link, async () => [publicAnswer], async () =>
      page(200, { 'content-type': 'text/html' }, `<head>
        <meta property="${firstKey}" content="${excluded}">
        <meta property="og:image" content="/cover.png#unused-fragment">
        <meta name="twitter:image" content="https://cdn.example.com/twitter.png">
      </head>`));
    assert.equal(result?.image, 'https://example.com/cover.png', `${firstKey}: excluded artwork must not hide a later eligible image`);
  }
}

const malformed = `<head><meta property=og:title content="Bounded metadata">${' '.repeat(1024 * 1024)}<meta name="description" content="Outside cap">`;
const started = performance.now();
assert.deepEqual(await fetchPreview(link, async () => [publicAnswer], async () =>
  page(200, { 'content-type': 'text/html' }, malformed)), {
  title: 'Bounded metadata', description: null,
}, 'read valid attributes in a large, incomplete document without scanning past the cap');
assert.ok(performance.now() - started < 1000, 'bounded HTML parsing should finish in under one second');

for (const [encoding, compress] of [
  ['gzip', gzipSync], ['deflate', deflateSync], ['br', brotliCompressSync],
] as const) {
  assert.deepEqual(await fetchPreview(link, async () => [publicAnswer], async () =>
    page(200, { 'content-type': 'text/html', 'content-encoding': encoding }, compress(malformed))), {
    title: 'Bounded metadata', description: null,
  }, `decode ${encoding} without parsing beyond the decompressed byte cap`);
}

for (const location of ['/another-article', 'http://169.254.169.254/internal']) {
  let dials = 0;
  const redirect = page(302, { location, 'content-type': 'text/html' });
  assert.equal(await fetchPreview(link, async () => [publicAnswer], async () => {
    dials++;
    return redirect;
  }), null);
  assert.equal(dials, 1, 'a redirect must never open another connection');
  assert.ok(redirect.destroyed, 'close the refused response');
}

assert.equal(previewTarget('https://example.com/article#private')?.href, link.href);
for (const url of [
  'https://user:password@example.com/',
  'https://example.com/article?auth=private',
  'https://example.com/article?unknown=private',
  'https://example.com/reset/private',
  'https://example.com/%74oken/private',
  'https://example.com:444/article',
  'https://sharetexts.online./r/fixture',
  'https://www.sharetexts.online/s/fixture',
  'https://sharetext-phi.vercel.app/space/fixture#k=private',
  'https://self-hosted.example.com/s/fixture',
  'https://host.internal/article',
  'file:///fixture',
]) assert.equal(previewTarget(url, 'self-hosted.example.com'), null, 'refuse sensitive or unsupported preview targets');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/bi2lfoAAAAASUVORK5CYII=', 'base64');
const artwork = await fetchPreviewImage(link, async () => [publicAnswer], async (_url, options) => {
  assert.equal(options.hostname, publicAnswer.address, 'artwork uses the same validated socket address');
  assert.equal(options.servername, link.hostname);
  assert.equal((options.headers as Record<string, string>).Cookie, undefined);
  assert.equal((options.headers as Record<string, string>).Authorization, undefined);
  return page(200, { 'content-type': 'image/png' }, png);
});
assert.equal(artwork?.type, 'image/png');
assert.deepEqual(artwork?.body, png);
for (const [type, bytes] of [
  ['image/svg+xml', Buffer.from('<svg onload="alert(1)"/>')],
  ['image/png', Buffer.from('<html>not a raster</html>')],
  ['image/jpeg', png],
  ['image/png', Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)])],
] as const) {
  assert.equal(await fetchPreviewImage(link, async () => [publicAnswer], async () => page(200, { 'content-type': type }, bytes)), null);
}
const oversized = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]);
assert.equal(await fetchPreviewImage(link, async () => [publicAnswer], async () =>
  page(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }, gzipSync(oversized))), null, 'the raster cap also bounds decompressed bytes');
let imageDials = 0;
assert.equal(await fetchPreviewImage(link, async () => [publicAnswer, { address: '127.0.0.1', family: 4 }], async () => {
  imageDials++;
  return page(200, { 'content-type': 'image/png' }, png);
}), null);
assert.equal(imageDials, 0, 'mixed/private DNS cannot reach the artwork transport');
for (const location of ['/cover.png', 'http://169.254.169.254/private']) {
  let dials = 0;
  const redirect = page(302, { location, 'content-type': 'image/png' });
  assert.equal(await fetchPreviewImage(link, async () => [publicAnswer], async () => { dials++; return redirect; }), null);
  assert.equal(dials, 1, 'artwork cannot follow redirects either');
  assert.ok(redirect.destroyed);
}
for (const [image, expected] of [
  ['/cover.png#local-fragment', 'https://example.com/cover.png'],
  ['https://cdn.example.com/cover.png?token=private', null],
  ['https://example.com/reset/private', null],
  ['data:image/svg+xml,private', null],
] as const) {
  const metadata = await fetchPreview(link, async () => [publicAnswer], async () => page(200, { 'content-type': 'text/html' },
    '<head><meta property="og:title" content="Public title"><meta property="og:image" content="' + image + '"></head>'));
  assert.equal(metadata?.title, 'Public title');
  assert.equal(metadata?.image ?? null, expected, 'artwork inherits the private URL policy');
}
const timeoutStarted = performance.now();
assert.equal(await fetchPreviewImage(link, () => new Promise(() => {}), neverOpen), null);
assert.ok(performance.now() - timeoutStarted < 7500, 'the six-second deadline also bounds DNS');

console.log('PASS link preview egress: public IP pinning, private/mixed DNS and redirects refused, fresh metadata, bounded validated artwork, private URL policy and DNS deadline');
