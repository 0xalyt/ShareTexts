import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { build, transform } from 'esbuild';
import { pureLinkUrl } from '../src/lib/linkUrl';
import { sharedLinkUrls } from '../src/lib/sharedLinkUrls';
import { startTextDragOut } from '../src/lib/dragOut';

// Exercise the real card event handler and drag payload without mounting UI.
const cardCode = await transform(readFileSync('src/components/LinkCard.tsx', 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'transform' });
const cardModule = { exports: {} as Record<string, any> };
let cardState: unknown[] = [];
runInNewContext(cardCode.code, {
  module: cardModule, exports: cardModule.exports, URL,
  require: (name: string) => name === 'react' ? {
    createElement: (type: any, props: any, ...children: any[]) => ({ type, props: { ...props, children } }),
    useEffect: () => {}, useRef: () => ({ current: null }), useState: () => [cardState.shift() ?? null, () => {}],
  } : name.endsWith('/i18n') ? { useI18n: () => ({ t: (key: string) => key }) }
    : name.endsWith('/utils') ? { sanitizeUrl: pureLinkUrl }
      : name.endsWith('/dragOut') ? { startTextDragOut } : {},
});
for (const disabled of [false, true]) {
  const url = 'https://example.com/caption';
  const payload = new Map<string, string>();
  let propagates = true;
  let cancelled = false;
  cardState = [{ url, data: { url, title: 'Example', image: '/api/preview?image=1' } }, null];
  const card = cardModule.exports.LinkCard({ url, disabled });
  assert.equal(card.props.draggable, !disabled);
  assert.equal(card.props.children[0].props.children[0].props.draggable, false, 'artwork cannot start an independent native image drag');
  card.props.onDragStart({
    currentTarget: null,
    dataTransfer: { getData: (type: string) => payload.get(type) || '', setData: (type: string, value: string) => payload.set(type, value), clearData: () => payload.clear() },
    stopPropagation: () => { propagates = false; }, preventDefault: () => { cancelled = true; },
  });
  // SavedRow's enclosing attachment handler would otherwise replace the URL.
  if (propagates) { payload.clear(); payload.set('Files', 'attachment'); }
  assert.equal(payload.get('text/uri-list'), disabled ? undefined : url, 'caption link drag exports the URL, not the enclosing file');
  assert.equal(payload.has('Files'), false);
  assert.equal(cancelled, false, 'do not cancel after capture-phase tracking marks the drag active');
}

// A temporary metadata failure must not become a permanent offline-shell entry.
const swListeners = new Map<string, (event: any) => void>();
runInNewContext(readFileSync('public/sw.js', 'utf8'), {
  URL,
  self: { location: { origin: 'https://sharetexts.example' }, addEventListener: (name: string, listener: (event: any) => void) => swListeners.set(name, listener) },
  caches: { match: async () => ({ unavailable: true }) },
});
for (const path of ['/api/preview?url=https://example.com/', '/api/preview?image=1&url=https://example.com/art.png']) {
  let intercepted = false;
  swListeners.get('fetch')!({ request: new Request(`https://sharetexts.example${path}`), respondWith: () => { intercepted = true; } });
  assert.equal(intercepted, false, 'preview metadata and images obey HTTP expiry, not CacheStorage');
}

for (const url of ['javascript:alert(1)', 'data:text/html,hello', 'vbscript:msgbox(1)']) {
  assert.equal(pureLinkUrl(url), null, 'untrusted text cannot become a non-web link');
}

assert.deepEqual(sharedLinkUrls('Read https://example.com/a, then [this](https://example.org/b).'), ['https://example.com/a', 'https://example.org/b']);
assert.deepEqual(sharedLinkUrls('Read **https://example.com/article**.'), ['https://example.com/article']);
assert.deepEqual(sharedLinkUrls('Read **this https://example.com/article**.'), ['https://example.com/article']);
assert.deepEqual(sharedLinkUrls('See *https://example.com/italic* and ~~https://example.com/strike~~.'), ['https://example.com/italic', 'https://example.com/strike']);
assert.deepEqual(sharedLinkUrls('[https://label.example/](https://target.example/article)'), ['https://target.example/article']);
assert.deepEqual(sharedLinkUrls('[Wikipedia](https://en.wikipedia.org/wiki/Foo_(bar))'), ['https://en.wikipedia.org/wiki/Foo_(bar)']);
assert.deepEqual(sharedLinkUrls('[https://label.example/](https://target.example/a_((b)))and [next](https://next.example/).'), ['https://target.example/a_((b))', 'https://next.example/']);
assert.deepEqual(sharedLinkUrls('Read https://example.com/a)b.'), ['https://example.com/a)b']);
assert.deepEqual(sharedLinkUrls('Read https://example.com/a*b*c.'), ['https://example.com/a*b*c']);
assert.deepEqual(sharedLinkUrls('www.example.com'), ['https://www.example.com/']);
assert.deepEqual(sharedLinkUrls('https://example.com/a_(b)'), ['https://example.com/a_(b)']);
assert.deepEqual(sharedLinkUrls('`https://example.com` and ```https://example.org``` javascript:alert(1)'), []);
assert.deepEqual(sharedLinkUrls('https://a.com https://a.com https://b.com https://c.com https://d.com'), ['https://a.com/', 'https://b.com/', 'https://c.com/']);

// Browser-side privacy: fragments can contain room/enrolment secrets. They
// must never enter the preview request URL, even before the server strips them.
const clientBundle = await build({ entryPoints: ['src/lib/linkPreview.ts'], external: ['./socket'], bundle: true, platform: 'node', format: 'cjs', write: false });
const client = { exports: {} as Record<string, any> };
const browserRequests: string[] = [];
runInNewContext(clientBundle.outputFiles[0].text, {
  module: client, exports: client.exports, URL, setTimeout, clearTimeout, AbortController,
  require: () => ({ signalingHttpBase: () => '' }),
  window: { location: { origin: 'https://sharetexts.example' } },
  fetch: async (url: string, options: any) => {
    browserRequests.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ url: 'https://example.com/', title: 'Example' }) };
  },
});
const original = 'https://example.com/?article=1#private-enrolment-secret';
const preview = await client.exports.fetchLinkPreview(original);
assert.equal(preview.url, original, 'navigation keeps the original fragment');
assert.equal(new URL(browserRequests[0], 'https://sharetexts.example').searchParams.get('url'), 'https://example.com/?article=1', 'preview request excludes the fragment');
await client.exports.fetchLinkPreview('https://alice:password@example.com/');
assert.equal(browserRequests.length, 1, 'credential-bearing URLs never reach the preview service');

// Stub only the external DNS/HTTP boundary. The handler, URL/range checks,
// redirect loop, parser, stream limits, cache and response headers are real.
const nativeRequire = createRequire(import.meta.url);
const fixtures = new Map<string, { status?: number; type?: string; location?: string; chunks?: Buffer[] }>();
const calls: string[] = [];
const dns: string[] = [];
let pins = 0;
const request = (url: URL, options: any, ready: (response: Readable) => void) => {
  calls.push(url.href);
  assert.equal(options.headers.Cookie, undefined);
  assert.equal(options.headers.Authorization, undefined);
  options.lookup(url.hostname, {}, (error: unknown, address: string, family: number) => {
    assert.equal(error, null);
    assert.equal(address, '93.184.215.14');
    assert.equal(family, 4);
    pins++;
  });
  const fixture = fixtures.get(url.href) ?? { type: 'text/html', chunks: [Buffer.from('<title>Fallback &amp; title</title>')] };
  const outgoing = new EventEmitter() as EventEmitter & { end(): void };
  outgoing.end = () => {
    const incoming = Readable.from(fixture.chunks || []);
    Object.assign(incoming, { statusCode: fixture.status || 200, headers: { 'content-type': fixture.type || 'text/html', location: fixture.location } });
    queueMicrotask(() => ready(incoming));
  };
  return outgoing;
};
const bundled = await build({ entryPoints: ['src/lib/server/linkPreview.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} as Record<string, any> };
runInNewContext(bundled.outputFiles[0].text, {
  module, exports: module.exports, Buffer, URL, setTimeout, clearTimeout, AbortController, process: { env: {} },
  require: (name: string) => name === 'node:dns/promises' ? { lookup: async (host: string) => {
    dns.push(host);
    if (host === 'timeout.example.com') return new Promise(() => {});
    if (host === 'private.example.com') return [{ address: '127.0.0.1', family: 4 }];
    if (host === 'mixed.example.com') return [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.1', family: 4 }];
    if (host === 'mapped.example.com') return [{ address: '::ffff:7f00:1', family: 6 }];
    return [{ address: '93.184.215.14', family: 4 }];
  } } : name === 'node:http' || name === 'node:https' ? { request } : nativeRequire(name),
});
let sequence = 0;
const handle = module.exports.handleLinkPreview;
async function query(url: string, image = false, method = 'GET', ip = `test-${sequence++}`, trustedClientIp?: string) {
  const headers: Record<string, string> = {};
  const res = {
    status: 200, body: Buffer.alloc(0),
    setHeader(key: string, value: string) { headers[key.toLowerCase()] = value; },
    writeHead(status: number) { this.status = status; return this; },
    end(body?: string | Buffer) { this.body = Buffer.from(body || ''); return this; },
  };
  await handle({ method, url: `/api/preview?url=${encodeURIComponent(url)}${image ? '&image=1' : ''}`, headers: { cookie: 'must-not-forward' }, socket: { remoteAddress: ip } }, res, trustedClientIp);
  return { ...res, headers, json: () => JSON.parse(res.body.toString()) };
}

for (const url of [
  'http://127.0.0.1', 'http://2130706433', 'http://0177.0.0.1', 'http://0x7f000001',
  'http://10.1.2.3', 'http://172.16.0.1', 'http://192.168.1.1', 'http://169.254.169.254',
  'http://100.64.0.1', 'http://0.0.0.0', 'http://224.0.0.1', 'http://198.18.0.1',
  'http://[::1]', 'http://[::]', 'http://[fd00::1]', 'http://[fe80::1]',
  'http://[::ffff:127.0.0.1]', 'http://[::ffff:7f00:1]', 'http://[2002:7f00:1::]',
  'http://localhost.', 'http://printer.local', 'http://host.internal', 'http://singlelabel',
  'https://user:password@example.com', 'https://example.com:8443',
  'file:///etc/passwd', 'data:text/html,hello', 'javascript:alert(1)', 'https://example.com/\nprivate',
]) assert.equal((await query(url)).status, 400, url);
assert.equal(calls.length, 0, 'literal/local targets never reach HTTP');
for (const host of ['private', 'mixed', 'mapped']) {
  assert.equal((await query(`https://${host}.example.com/`)).json().unavailable, true);
}
assert.equal(calls.length, 0, 'private or mixed DNS answers never connect');

fixtures.set('https://example.com/article', { chunks: [Buffer.from(`
  <!-- <meta property="og:title" content="Fake comment"> -->
  <script>const fake = '<meta property="og:title" content="Fake script">';</script>
  <META content="An &quot;OG&quot; title" PROPERTY="og:title">
  <meta name=description content="It's readable &amp; safe">
  <meta property='og:image' content='/cover.png'>
  <meta property=og:site_name content=Example></HEAD><p>Body</p>`)] });
const article = await query('https://example.com/article');
assert.deepEqual(article.json(), { url: 'https://example.com/article', title: 'An "OG" title', description: "It's readable & safe", image: 'https://example.com/cover.png', siteName: 'Example' });
assert.equal(article.headers['cache-control'], 'private, no-store');
assert.equal(article.headers['x-content-type-options'], 'nosniff');
const count = calls.length;
await query('https://example.com/article');
assert.equal(calls.length, count, 'metadata cache avoids repeated upstream fetches');
assert.equal((await query('https://example.com/fallback')).json().title, 'Fallback & title');

for (const location of ['http://127.0.0.1/secret', 'http://169.254.169.254/', 'file:///etc/passwd', 'http://private.example.com/', 'https://user:pass@example.com/']) {
  const url = `https://example.com/redirect-${sequence}`;
  fixtures.set(url, { status: 302, location });
  const before = calls.length;
  assert.equal((await query(url)).json().unavailable, true);
  assert.equal(calls.length, before + 1, 'redirect never connects to the blocked destination');
}
fixtures.set('https://example.com/loop', { status: 302, location: '/loop' });
const beforeLoop = calls.length;
assert.equal((await query('https://example.com/loop')).json().unavailable, true);
assert.equal(calls.length, beforeLoop + 4, 'redirect loop is bounded');
fixtures.set('https://example.com/large', { chunks: [Buffer.alloc(1024 * 1024, ' '), Buffer.from('<title>Past the cap</title>')] });
assert.equal((await query('https://example.com/large')).json().title, null, 'HTML parser never reads past the byte cap');

// Unclosed tags must not rescan a whole document for every opening bracket.
for (const tag of ['meta', 'script', 'title']) {
  fixtures.set(`https://example.com/malformed-${tag}`, { chunks: [Buffer.from(`<${tag} `.repeat(30000))] });
  const start = Date.now();
  assert.equal((await query(`https://example.com/malformed-${tag}`)).json().title, null);
  assert.ok(Date.now() - start < 1000, `malformed ${tag} parsing stays bounded`);
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9E0AAAAASUVORK5CYII=', 'base64');
fixtures.set('https://example.com/cover.png', { type: 'image/png', chunks: [png] });
const image = await query('https://example.com/cover.png', true);
assert.equal(image.status, 200);
assert.equal(image.headers['content-type'], 'image/png');
assert.deepEqual(image.body, png);
for (const [path, type, chunks] of [
  ['svg', 'image/svg+xml', [Buffer.from('<svg onload="alert(1)"/>')]],
  ['fake', 'image/png', [Buffer.from('<html>not an image</html>')]],
  ['big', 'image/png', [png, Buffer.alloc(2 * 1024 * 1024)]],
] as const) {
  fixtures.set(`https://example.com/${path}`, { type, chunks: [...chunks] });
  assert.equal((await query(`https://example.com/${path}`, true)).status, 404, path);
}
assert.equal((await query('https://example.com/', false, 'POST')).status, 405);
for (let n = 0; n < 60; n++) assert.equal((await query('https://example.com/article', false, 'GET', 'limited')).status, 200);
assert.equal((await query('https://example.com/article', false, 'GET', 'limited')).status, 429);
for (let n = 0; n < 60; n++) {
  assert.equal((await query('https://example.com/article', false, 'GET', 'shared-proxy', 'client-a')).status, 200);
  assert.equal((await query('https://example.com/article', false, 'GET', 'shared-proxy', 'client-b')).status, 200);
}
assert.equal((await query('https://example.com/article', false, 'GET', 'shared-proxy', 'client-a')).status, 429);
assert.equal((await query('https://example.com/article', false, 'GET', 'shared-proxy', 'client-c')).status, 200);
const began = Date.now();
assert.equal((await query('https://timeout.example.com/')).json().unavailable, true);
assert.ok(Date.now() - began < 7500, 'the deadline also covers DNS');
assert.equal(pins, calls.length, 'every HTTP connection uses the validated address');
assert.ok(dns.includes('mixed.example.com'));
console.log('[verify-link-preview] GREEN — URL extraction, public-IP pinning, private/mixed DNS, redirects, metadata, image safety, byte/time budgets, cache and rate limits');
