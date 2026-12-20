import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { build, transform } from 'esbuild';
import { pureLinkUrl } from '../src/lib/linkUrl';
import { sharedLinkUrls } from '../src/lib/linkUrl';
import { previewTarget } from '../src/lib/previewTarget';
import { startTextDragOut } from '../src/lib/dragOut';

// Exercise the actual card handlers without UI setup.
const cardCode = await transform(readFileSync('src/components/LinkCard.tsx', 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'transform' });
const cardModule = { exports: {} as Record<string, any> };
let cardState: unknown[] = [];
let loaded = 0;
runInNewContext(cardCode.code, {
  module: cardModule, exports: cardModule.exports, URL,
  require: (name: string) => name === 'react' ? {
    createElement: (type: any, props: any, ...children: any[]) => ({ type, props: { ...props, children } }),
    useState: () => [cardState.shift() ?? null, () => {}],
  } : name.endsWith('/i18n') ? { useI18n: () => ({ t: (key: string) => key }) }
    : name.endsWith('/utils') ? { sanitizeUrl: pureLinkUrl }
      : name.endsWith('/dragOut') ? { startTextDragOut }
        : name.endsWith('/linkPreview') ? { canPreviewLink: () => true, fetchLinkPreview: async () => { loaded++; return null; } } : {},
});
for (const disabled of [false, true]) {
  const url = 'https://example.com/caption#private';
  const payload = new Map<string, string>();
  let propagates = true;
  let cancelled = false;
  cardState = [{ url, status: 'shown', data: { title: 'Example', image: 'data:image/png;base64,iVBORw0KGgo=' } }, null];
  const card = cardModule.exports.LinkCard({ url, disabled });
  const anchor = card.props.children[0];
  assert.equal(anchor.props.draggable, !disabled);
  assert.equal(anchor.props.href, disabled ? undefined : url, 'navigation keeps the original fragment');
  assert.equal(anchor.props.children[0].props.children[0].props.draggable, false, 'artwork has no independent native image drag');
  assert.equal(card.props.children[1] === false, disabled, 'selection mode exposes no preview action');
  anchor.props.onDragStart({
    currentTarget: null,
    dataTransfer: { getData: (type: string) => payload.get(type) || '', setData: (type: string, value: string) => payload.set(type, value), clearData: () => payload.clear() },
    stopPropagation: () => { propagates = false; }, preventDefault: () => { cancelled = true; },
  });
  if (propagates) { payload.clear(); payload.set('Files', 'attachment'); }
  assert.equal(payload.get('text/uri-list'), disabled ? undefined : url, 'a saved caption drag exports its link, not the attachment');
  assert.equal(payload.has('Files'), false);
  assert.equal(cancelled, false, 'do not cancel after capture-phase drag tracking');
}
cardState = [null, null];
const idle = cardModule.exports.LinkCard({ url: 'https://example.com/article' });
assert.equal(loaded, 0, 'rendering must never fetch metadata or artwork');
await idle.props.children[1].props.onClick({ stopPropagation() {} });
assert.equal(loaded, 1, 'only the explicit preview action starts a request');
cardState = [{ url: 'https://example.com/old', status: 'shown', data: { title: 'Old title' } }, null];
const edited = cardModule.exports.LinkCard({ url: 'https://example.com/new' });
assert.equal(edited.props.children[1].props['aria-disabled'], false, 'a changed destination requires new consent');

const swListeners = new Map<string, (event: any) => void>();
runInNewContext(readFileSync('public/sw.js', 'utf8'), {
  URL,
  self: { location: { origin: 'https://sharetexts.example' }, addEventListener: (name: string, listener: (event: any) => void) => swListeners.set(name, listener) },
  caches: { match: async () => ({ stale: true }) },
});
for (const method of ['GET', 'POST']) {
  let intercepted = false;
  swListeners.get('fetch')!({ request: new Request('https://sharetexts.example/api/preview', { method }), respondWith: () => { intercepted = true; } });
  assert.equal(intercepted, false, 'the service worker never persists preview responses');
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


// The real browser helper strips fragments, refuses private links, and POSTs artwork.
const clientBundle = await build({ entryPoints: ['src/lib/linkPreview.ts'], bundle: true, platform: 'node', format: 'cjs', write: false, define: { 'import.meta.env.VITE_LINK_PREVIEW_AVAILABLE': 'true' } });
const client = { exports: {} as Record<string, any> };
const browserRequests: { url: string; body: unknown }[] = [];
runInNewContext(clientBundle.outputFiles[0].text, {
  module: client, exports: client.exports, URL, setTimeout, clearTimeout, AbortController,
  window: { location: { hostname: 'sharetexts.example' } },
  FileReader: class {
    result = 'data:image/png;base64,iVBORw0KGgo=';
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  },
  fetch: async (url: string, options: any) => {
    const body = JSON.parse(options.body);
    browserRequests.push({ url, body });
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    return {
      status: 200,
      json: async () => ({ title: 'Example', image: 'https://cdn.example.com/cover.png' }),
      blob: async () => ({ type: 'image/png', size: 68 }),
    };
  },
});
const preview = await client.exports.fetchLinkPreview('https://example.com/article#private-enrolment-secret');
assert.equal(preview.title, 'Example');
assert.match(preview.image, /^data:image\/png;base64,/);
assert.deepEqual(browserRequests, [
  { url: '/api/preview', body: { url: 'https://example.com/article' } },
  { url: '/api/preview', body: { url: 'https://cdn.example.com/cover.png', image: true } },
]);
for (const url of ['https://example.com/?token=private', 'https://alice:password@example.com/', 'https://sharetexts.online/s/private', 'https://sharetexts.example/room/private', 'https://example.com/reset/private']) {
  assert.equal(await client.exports.fetchLinkPreview(url), null);
}
assert.equal(browserRequests.length, 2, 'private links never leave the browser');

// A five-second metadata response plus five-second artwork response must work;
// neither may consume the other's bounded request window.
for (const [metadataMs, artworkMs, hasArtwork] of [[5000, 5000, true], [9000, 0, false], [0, 9000, false]] as const) {
  let now = 0;
  let sequence = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const timedClient = { exports: {} as Record<string, any> };
  runInNewContext(clientBundle.outputFiles[0].text, {
    module: timedClient, exports: timedClient.exports, URL, AbortController,
    window: { location: { hostname: 'sharetexts.example' } },
    setTimeout: (run: () => void, delay: number) => {
      const id = ++sequence;
      timers.set(id, { at: now + delay, run });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
    FileReader: class {
      result = 'data:image/png;base64,iVBORw0KGgo=';
      onload?: () => void;
      readAsDataURL() { this.onload?.(); }
    },
    fetch: async (_url: string, options: any) => {
      now += JSON.parse(options.body).image ? artworkMs : metadataMs;
      for (const [id, timer] of timers) {
        if (timer.at <= now) { timers.delete(id); timer.run(); }
      }
      if (options.signal.aborted) throw new Error('Request timed out');
      return {
        status: 200,
        json: async () => ({ image: 'https://cdn.example.com/cover.png' }),
        blob: async () => ({ type: 'image/png', size: 68 }),
      };
    },
  });
  const result = await timedClient.exports.fetchLinkPreview('https://example.com/article');
  assert.equal(Boolean(result?.image), hasArtwork, `${metadataMs}ms metadata / ${artworkMs}ms artwork: independent bounded requests`);
  assert.equal(timers.size, 0, 'completed preview requests release their timers');
}

// Stub outbound networking only. Request validation, shared policy, rate and
// concurrent-request limits, POST bodies, and response headers remain real.
const handlerCode = await transform(readFileSync('server-preview-handler.ts', 'utf8'), { loader: 'ts', format: 'cjs' });
const handlerModule = { exports: {} as Record<string, any> };
const calls: string[] = [];
let release!: () => void;
const held = new Promise<void>(resolve => { release = resolve; });
runInNewContext(handlerCode.code, {
  module: handlerModule, exports: handlerModule.exports, URL, Buffer, process,
  require: (name: string) => name.includes('previewTarget') ? { previewTarget } : {
    fetchPreview: async (url: URL) => {
      calls.push(url.href);
      if (url.pathname === '/held') await held;
      return { title: 'Fresh title', description: null };
    },
    fetchPreviewImage: async (url: URL) => {
      calls.push(url.href);
      return { body: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), type: 'image/png' };
    },
  },
});
async function query(raw: string, options: { image?: boolean; method?: string; ip?: string; url?: string; body?: string; parsed?: boolean; host?: string } = {}) {
  const body = options.body ?? JSON.stringify(options.image ? { url: raw, image: true } : { url: raw });
  const req = Object.assign(Readable.from([body]), {
    method: options.method || 'POST', url: options.url || '/api/preview',
    headers: { host: options.host || 'localhost:3000', 'content-type': 'application/json' },
    socket: { remoteAddress: 'shared-proxy' },
    ...(options.parsed ? { body: JSON.parse(body) } : {}),
  });
  const res = {
    status: 200, headers: {} as Record<string, string>, body: undefined as unknown,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    writeHead(status: number) { this.status = status; return this; },
    end(value?: unknown) { this.body = value; return this; },
  };
  await handlerModule.exports.handleLinkPreview(req, res, options.ip || 'default-client');
  return res;
}
assert.equal((await query('https://example.com/', { method: 'GET' })).status, 405);
for (const raw of ['file:///private', 'https://example.com/article?token=private', 'https://example.com/article#private', 'https://user:password@example.com/', 'https://example.com/reset/private', 'https://sharetexts.online/s/private', 'http://localhost:3000/article']) {
  assert.equal((await query(raw)).status, 400);
}
assert.equal(calls.length, 0, 'invalid/private POST bodies cannot trigger outbound work');
assert.equal((await query('https://example.com/article', { url: '/api/preview?url=private' })).status, 400);
assert.equal((await query('', { body: '{invalid' })).status, 400);
assert.equal((await query('', { body: JSON.stringify({ url: 'x'.repeat(8193) }) })).status, 400);
for (const parsed of [false, true]) {
  const result = await query('https://example.com/article', { parsed });
  assert.equal(result.status, 200);
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(String(result.body)).title, 'Fresh title');
}
assert.equal(calls.length, 2, 'repeated requests fetch fresh metadata rather than retaining URLs');
const artwork = await query('https://cdn.example.com/cover.png', { image: true });
assert.equal(artwork.headers['Content-Type'], 'image/png');
assert.equal(artwork.headers['Cache-Control'], 'no-store');
assert.equal(artwork.headers['X-Content-Type-Options'], 'nosniff');
for (let n = 0; n < 30; n++) {
  assert.equal((await query('https://example.com/article', { ip: 'client-a' })).status, 200);
  assert.equal((await query('https://example.com/article', { ip: 'client-b' })).status, 200);
}
assert.equal((await query('https://example.com/article', { ip: 'client-a' })).status, 429);
assert.equal((await query('https://example.com/article', { ip: 'client-c' })).status, 200, 'trusted proxy clients retain separate budgets');

const concurrent = Array.from({ length: 9 }, (_, index) => query('https://example.com/held', { parsed: true, ip: 'concurrent-' + index }));
try {
  const ninth = await Promise.race([concurrent[8], new Promise<null>(resolve => setTimeout(() => resolve(null), 300))]);
  assert.equal(ninth?.status, 429, 'enforce the outbound concurrency cap after asynchronous body parsing');
} finally {
  release();
  await Promise.all(concurrent);
}
console.log('[verify-link-preview] GREEN — prose, card consent and drag behavior, private URL guards, POST-only artwork, fresh responses, rate and concurrency limits');
