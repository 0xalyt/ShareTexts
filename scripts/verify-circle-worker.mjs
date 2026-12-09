// Circle mailbox gate — drives the REAL `Circle` Durable Object in Node.
//
// workerd can't run everywhere, so this bundles worker/src/circle.ts with
// esbuild against the same `cloudflare:workers` shim the room/space suites use
// and feeds it real signed requests:
//   create → auth failures (unsigned / stale / replay / non-member / forged) →
//   invite → code-join as a pending device → approval writes membership + wrap
//   → sealed chunk PUT/GET is byte-identical → oversize chunk refused → item
//   list carries no names → ack → owner-only delete → signed log append.
// It also times every route so the report can quote a number, not the word
// "fast".
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sharetext-circle-'));
const shimPath = path.join(root, 'worker', 'test', 'cf-shim.ts');
const out = await build({
  entryPoints: { circle: path.join(root, 'worker', 'src', 'circle.ts'), registry: path.join(root, 'worker', 'src', 'registry.ts'), shim: shimPath, vapid: path.join(root, 'worker', 'src', 'vapid.ts') },
  bundle: true, format: 'esm', platform: 'neutral',
  alias: { 'cloudflare:workers': shimPath }, outdir: tmp, write: false, logLevel: 'silent',
});
for (const f of out.outputFiles) writeFileSync(f.path, f.contents);
const bust = '?t=' + Date.now();
const { FakeCtx } = await import(pathToFileURL(path.join(tmp, 'shim.js')).href + bust);
const { Circle } = await import(pathToFileURL(path.join(tmp, 'circle.js')).href + bust);
const { Registry } = await import(pathToFileURL(path.join(tmp, 'registry.js')).href + bust);
const { encryptPayload } = await import(pathToFileURL(path.join(tmp, 'vapid.js')).href + bust);

// Capture the pair created inside the DO, and let Node carry a 101 upgrade.
let lastPair = null;
const OrigPair = globalThis.WebSocketPair;
globalThis.WebSocketPair = class extends OrigPair {
  constructor() {
    super();
    lastPair = this;
  }
};
const RealResponse = globalThis.Response;
globalThis.Response = class extends RealResponse {
  constructor(body, init = {}) {
    if (init.status === 101 && init.webSocket) return { status: 101, webSocket: init.webSocket };
    super(body, init);
  }
};

const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64');
const b64url = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64url');
const enc = new TextEncoder();

async function newDevice() {
  const sign = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const ecdh = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const spki = await crypto.subtle.exportKey('spki', sign.publicKey);
  const dev = {
    deviceId: b64(await crypto.subtle.digest('SHA-256', spki)).replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase(),
    signPub: b64(spki),
    ecdhPub: b64(await crypto.subtle.exportKey('spki', ecdh.publicKey)),
    sign,
  };
  dev.signRequest = async (method, path, body, opts = {}) => {
    // Binary bodies are hashed as bytes: a signature covers what is sent.
    const raw = body instanceof Uint8Array ? body : enc.encode(body);
    const time = opts.time ?? Date.now();
    const nonce = opts.nonce ?? b64(crypto.getRandomValues(new Uint8Array(12)));
    const digest = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw))).toString('hex');
    const msg = `${method}\n${path}\n${digest}\n${time}\n${nonce}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, dev.sign.privateKey, enc.encode(msg));
    return {
      'x-st-device': dev.deviceId, 'x-st-time': String(time), 'x-st-nonce': nonce,
      'x-st-sig': b64(sig), 'content-type': 'application/json',
    };
  };
  return dev;
}

const circleId = crypto.randomUUID();
const circleCtx = new FakeCtx();
const quotaRegistryCtx = new FakeCtx();
const quotaRegistry = new Registry(quotaRegistryCtx, {});
const quotaEnv = { REGISTRY: { idFromName: (name) => name, get: () => quotaRegistry } };
const co = new Circle(circleCtx, quotaEnv);
const timings = [];
const quiet = { log: console.log };
async function call(method, tail, { headers = {}, body = '', label } = {}) {
  const url = `https://internal/circle/${circleId}${tail}`;
  const init = { method, headers, body: method === 'GET' || method === 'DELETE' ? undefined : body };
  const started = performance.now();
  const res = await co.fetch(new Request(url, init));
  timings.push({ label: label ?? `${method} ${tail}`, ms: performance.now() - started });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* binary or empty */ }
  return { status: res.status, body: parsed, text, res };
}
const signFor = (dev, id, method, tail, body = '', opts) => dev.signRequest(method, `/circle/${id}${tail}`, body, opts);
const sign = (dev, method, tail, body = '', opts) => signFor(dev, circleId, method, tail, body, opts);

// The live line carries no credentials in its URL. The first frame is the
// same signed proof every other route sends in headers — here inside the
// socket because browser WebSockets cannot set headers.
const authFrame = async (dev, id = circleId) => {
  const time = Date.now();
  const nonce = b64(crypto.getRandomValues(new Uint8Array(12)));
  const digest = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(0)))).toString('hex');
  const msg = `GET
/circle/${id}/live
${digest}
${time}
${nonce}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, dev.sign.privateKey, enc.encode(msg));
  return JSON.stringify({ deviceId: dev.deviceId, time, nonce, sig: b64(sig) });
};
const openLive = async (dev, { authed = true } = {}) => {
  const res = await co.fetch(new Request(`https://internal/circle/${circleId}/live`, {
    method: 'GET', headers: { Upgrade: 'websocket' },
  }));
  const out = { res, pair: lastPair, server: lastPair?.server, client: lastPair?.client };
  if (authed && res.status === 101) await co.webSocketMessage(out.server, await authFrame(dev));
  return out;
};
const eventsOn = (server) => server.sent.filter((x) => typeof x === 'string').map((x) => JSON.parse(x));

const A = await newDevice();
const B = await newDevice();
const C = await newDevice();
const D = await newDevice();

async function addMember(dev) {
  const joinSecret = b64(crypto.getRandomValues(new Uint8Array(16)));
  const inviteId = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(joinSecret)))).toString('hex');
  const inviteBody = JSON.stringify({ inviteId });
  const invite = await call('POST', '/invite', { headers: await sign(A, 'POST', '/invite', inviteBody), body: inviteBody });
  const joinBody = JSON.stringify({
    inviteId, code: invite.body?.code || '', deviceId: dev.deviceId, signPub: dev.signPub, ecdhPub: dev.ecdhPub,
  });
  const join = await call('POST', '/join', { headers: await sign(dev, 'POST', '/join', joinBody), body: joinBody });
  const approvalBody = JSON.stringify({ deviceId: dev.deviceId, wrapped: 'wrapped-for-' + dev.deviceId, sig: 'sig-by-' + A.deviceId });
  const approval = await call('POST', '/approve', { headers: await sign(A, 'POST', '/approve', approvalBody), body: approvalBody });
  return { invite, join, approval };
}

async function makePushSubscription(endpoint) {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    endpoint,
    p256dh: b64url(await crypto.subtle.exportKey('raw', keys.publicKey)),
    auth: b64url(authBytes),
    title: 'Hop',
    body: 'Something is waiting',
    // test-only handles for decrypting what the server sends this subscription
    _private: keys.privateKey,
    _authBytes: authBytes,
    _pubRaw: new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)),
  };
}

// The receiver half of RFC 8291: exactly what a browser does with a push.
async function decryptPushBody(bodyBytes, uaPrivate, authBytes, uaPubRaw) {
  const body = new Uint8Array(bodyBytes);
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPubRaw = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, uaPrivate, 256);
  const cat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const keyInfo = cat(enc.encode('WebPush: info'), new Uint8Array([0]), uaPubRaw, asPubRaw);
  const sharedKey = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const ikm = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: authBytes, info: keyInfo }, sharedKey, 256);
  const ikmKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const cek = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: cat(enc.encode('Content-Encoding: aes128gcm'), new Uint8Array([0])) }, ikmKey, 128);
  const nonce = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: cat(enc.encode('Content-Encoding: nonce'), new Uint8Array([0])) }, ikmKey, 96);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, ciphertext));
  // Padding delimiter: the LAST non-zero octet, per RFC 8188 §2.
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  if (end < 0 || plain[end] !== 0x02) throw new Error('no padding delimiter');
  return new TextDecoder().decode(plain.slice(0, end));
}

async function makeVapidEnv() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    VAPID_PUBLIC_KEY: b64url(await crypto.subtle.exportKey('raw', keys.publicKey)),
    VAPID_PRIVATE_KEY: b64url(await crypto.subtle.exportKey('pkcs8', keys.privateKey)),
    VAPID_SUBJECT: 'mailto:test@example.com',
  };
}

// ── creation ────────────────────────────────────────────────────────────────
{
  const createBody = JSON.stringify({ deviceId: A.deviceId, signPub: A.signPub, ecdhPub: A.ecdhPub });
  const r = await call('POST', '/create', {
    headers: { 'content-type': 'application/json' }, body: createBody, label: 'POST /create',
  });
  check('create registers the first device', r.status === 200 && r.body?.epoch === 1);

  const again = await call('POST', '/create', { headers: { 'content-type': 'application/json' }, body: createBody });
  check('a second create is refused', again.status === 409);
}

// Input caps are enforced before a circle is written.
{
  const freshCtx = new FakeCtx();
  const fresh = new Circle(freshCtx, quotaEnv);
  const id = crypto.randomUUID();
  const body = JSON.stringify({ deviceId: A.deviceId, signPub: 'x'.repeat(513), ecdhPub: A.ecdhPub });
  const r = await fresh.fetch(new Request(`https://internal/circle/${id}/create`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  }));
  check('oversize key on create is refused', r.status === 400 && (await r.json()).error === 'BAD_KEYS');
}

// ── authentication ──────────────────────────────────────────────────────────
{
  const bare = await call('GET', '/members');
  check('an unsigned request is refused', bare.status === 401);

  const stale = await call('GET', '/members', { headers: await sign(A, 'GET', '/members', '', { time: Date.now() - 120_000 }) });
  check('a stale timestamp is refused', stale.status === 401);

  const signedOnce = await sign(A, 'GET', '/members');
  const ok = await call('GET', '/members', { headers: signedOnce, label: 'GET /members' });
  check('a signed member reads the circle', ok.status === 200 && ok.body?.members?.length === 1);

  // The SAME headers, replayed byte for byte.
  const replay = await call('GET', '/members', { headers: signedOnce });
  check('a replayed nonce is refused', replay.status === 409, `status ${replay.status}`);

  const outsider = await call('GET', '/members', { headers: await sign(C, 'GET', '/members') });
  check('a non-member is refused', outsider.status === 403);

  const forged = await sign(A, 'GET', '/members');
  forged['x-st-sig'] = b64(new Uint8Array(64));
  check('a forged signature is refused', (await call('GET', '/members', { headers: forged })).status === 401);

  // A forged request must not burn the nonce it carries.
  const fixedNonce = b64(crypto.getRandomValues(new Uint8Array(12)));
  const bad = await sign(A, 'GET', '/members', '', { nonce: fixedNonce });
  bad['x-st-sig'] = b64(new Uint8Array(64));
  const badTry = await call('GET', '/members', { headers: bad });
  const goodHeaders = await sign(A, 'GET', '/members', '', { nonce: fixedNonce });
  const goodTry = await call('GET', '/members', { headers: goodHeaders });
  const replayed = await call('GET', '/members', { headers: goodHeaders });
  check('a forged signature does not burn its nonce', badTry.status === 401 && goodTry.status === 200 && replayed.status === 409,
    `${badTry.status}/${goodTry.status}/${replayed.status}`);
}

// ── invite and pending join ─────────────────────────────────────────────────
let invite;
{
  // The join secret is the client's: the server is given only its hash.
  const joinSecret = b64(crypto.getRandomValues(new Uint8Array(16)));
  const inviteId = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(joinSecret)))).toString('hex');
  const inviteBody = JSON.stringify({ inviteId });
  const r = await call('POST', '/invite', { headers: await sign(A, 'POST', '/invite', inviteBody), body: inviteBody, label: 'POST /invite' });
  invite = r.body;
  check('invite echoes the client id and mints an 8-char code',
    r.status === 200 && invite?.inviteId === inviteId && /^[A-Z2-9]{8}$/.test(invite?.code || ''),
    invite?.code);
  check('invite expires within ten minutes', !!invite && invite.expiresAt - Date.now() <= 10 * 60 * 1000 + 1000);
}

{
  const joinBody = JSON.stringify({
    inviteId: invite.inviteId, code: invite.code, deviceId: B.deviceId, signPub: B.signPub, ecdhPub: B.ecdhPub,
  });
  const r = await call('POST', '/join', { headers: await sign(B, 'POST', '/join', joinBody), body: joinBody, label: 'POST /join' });
  check('a joiner with the code becomes pending, not a member', r.status === 200 && r.body?.pending === true);
  check('the join relay carries a transcript hash, not keys', /^[0-9a-f]{64}$/.test(r.body?.transcript || ''));

  const members = await call('GET', '/members', { headers: await sign(A, 'GET', '/members') });
  check('a pending device is not in the member list', members.body?.members?.length === 1);

  const selfBody = JSON.stringify({ deviceId: B.deviceId, wrapped: 'x', sig: 'y' });
  const selfApprove = await call('POST', '/approve', { headers: await sign(B, 'POST', '/approve', selfBody), body: selfBody });
  check('a pending device cannot approve itself', selfApprove.status === 403);
}

// ── approval ────────────────────────────────────────────────────────────────
{
  const body = JSON.stringify({ deviceId: B.deviceId, wrapped: 'sealed-key-for-B', sig: 'sig-by-A' });
  const r = await call('POST', '/approve', { headers: await sign(A, 'POST', '/approve', body), body, label: 'POST /approve' });
  check('approval writes membership and a wrap', r.status === 200 && r.body?.ok === true);

  const members = await call('GET', '/members', { headers: await sign(A, 'GET', '/members') });
  check('the circle now has two devices', members.body?.members?.length === 2);
  check('the wrap is stored per device and epoch',
    members.body?.wraps?.some((w) => w.deviceId === B.deviceId && w.epoch === 1));

  const reuse = JSON.stringify({ inviteId: invite.inviteId, code: '', deviceId: C.deviceId, signPub: C.signPub, ecdhPub: C.ecdhPub });
  const rejoin = await call('POST', '/join', { headers: await sign(C, 'POST', '/join', reuse), body: reuse });
  check('an invite is not reusable once approved', rejoin.status === 410 || rejoin.status === 403);
}

// ── live line ───────────────────────────────────────────────────────────────
let liveA;
let liveB;
{
  // The upgrade itself carries no credentials, so it always succeeds — what
  // must be refused is a bad or missing auth frame.
  const probe = await openLive(A, { authed: false });
  check('a live upgrade connects without any credentials in the URL', probe.res.status === 101);
  await co.webSocketMessage(probe.server, 'not json at all');
  const probeEvents = probe.server.sent.filter((x) => typeof x === 'string').map((x) => { try { return JSON.parse(x); } catch { return null; } });
  check('a garbage first frame is refused with auth-error and a 4002 close',
    probeEvents.some((m) => m?.t === 'auth-error') && probe.server.closedCode === 4002,
    `close ${probe.server.closedCode}`);

  const badKey = await openLive(A, { authed: false });
  const forgedFrame = JSON.parse(await authFrame(A));
  forgedFrame.sig = forgedFrame.sig.slice(0, -4) + 'AAAA';
  await co.webSocketMessage(badKey.server, JSON.stringify(forgedFrame));
  check('a forged auth frame is refused',
    badKey.server.sent.some((x) => typeof x === 'string' && x.includes('auth-error')) && badKey.server.closedCode === 4002);

  liveA = await openLive(A);
  liveB = await openLive(B);
  check('a signed auth frame opens the line', liveA.res.status === 101 && liveB.res.status === 101 && liveA.server.closedCode === null && liveB.server.closedCode === null,
    `${liveA.res.status}/${liveB.res.status}`);
  check('the live line greets with presence only', eventsOn(liveB.server).some((m) => m.t === 'hello' && Array.isArray(m.online)));
  check('an unauthenticated socket hears nothing',
    !probe.server.sent.some((x) => typeof x === 'string' && x.includes('"hello"')),
    `frames ${probe.server.sent.length}`);
}

// ── sealed chunks ───────────────────────────────────────────────────────────
const itemId = crypto.randomUUID();
const plaintext = crypto.getRandomValues(new Uint8Array(1024));
let bytesBeforeItem = 0;
bytesBeforeItem = circleCtx.storage.map.get('meta')?.bytes ?? 0;
{
  const put = await call('PUT', `/item/${itemId}/chunk/0`, {
    headers: {
      ...(await sign(A, 'PUT', `/item/${itemId}/chunk/0`, plaintext)),
      'content-type': 'application/octet-stream',
      'x-st-chunks': '2', 'x-st-epoch': '1', 'x-st-size': String(plaintext.byteLength),
    },
    body: plaintext, label: 'PUT chunk',
  });
  check('a sealed chunk is accepted', put.status === 200 && put.body?.bytes === 1024);

  const partial = await call('GET', '/items', { headers: await sign(A, 'GET', '/items') });
  check('items says not ready after one of two chunks', partial.body?.items?.[0]?.ready === false);

  const badChunkBody = new Uint8Array([7]);
  const badChunk = await call('PUT', `/item/${itemId}/chunk/2`, {
    headers: {
      ...(await sign(A, 'PUT', `/item/${itemId}/chunk/2`, badChunkBody)),
      'content-type': 'application/octet-stream',
    },
    body: badChunkBody,
  });
  check('chunk index beyond the item is refused', badChunk.status === 400 && badChunk.body?.error === 'BAD_CHUNK');
  check('a refused chunk index stores nothing', circleCtx.storage.map.get(`chunk:${itemId}:2`) === undefined);

  const get = await co.fetch(new Request(`https://internal/circle/${circleId}/item/${itemId}/chunk/0`, {
    method: 'GET', headers: await sign(B, 'GET', `/item/${itemId}/chunk/0`),
  }));
  const bytes = new Uint8Array(await get.arrayBuffer());
  check('the other device reads back identical bytes',
    get.status === 200 && bytes.length === plaintext.length && bytes.every((b, i) => b === plaintext[i]));
  check('the chunk response is not cacheable', get.headers.get('cache-control') === 'no-store');

  const oversize = await call('PUT', `/item/${itemId}/chunk/1`, {
    headers: {
      ...(await sign(A, 'PUT', `/item/${itemId}/chunk/1`, new Uint8Array(1024 * 1024 + 1))),
      'x-st-chunks': '2', 'content-type': 'application/octet-stream',
    },
    body: new Uint8Array(1024 * 1024 + 1), label: 'PUT oversize',
  });
  check('a chunk over 1 MiB is refused', oversize.status === 413);

  const second = crypto.getRandomValues(new Uint8Array(10));
  const complete = await call('PUT', `/item/${itemId}/chunk/1`, {
    headers: {
      ...(await sign(A, 'PUT', `/item/${itemId}/chunk/1`, second)),
      'content-type': 'application/octet-stream',
    },
    body: second, label: 'PUT completing chunk',
  });
  check('the completing chunk is accepted', complete.status === 200);
  const itemEventsForB = eventsOn(liveB.server).filter((m) => m.t === 'item' && m.id === itemId);
  const itemEventsForA = eventsOn(liveA.server).filter((m) => m.t === 'item' && m.id === itemId);
  check('the other live socket receives exactly one item event', itemEventsForB.length === 1);
  check('the sender live socket receives no item echo', itemEventsForA.length === 0);
  const metaAfterComplete = circleCtx.storage.map.get('meta');
  check('meta bytes equal the two stored chunk sizes', metaAfterComplete?.bytes === plaintext.byteLength + second.byteLength,
    String(metaAfterComplete?.bytes));

  const replacement = crypto.getRandomValues(new Uint8Array(20));
  const reput = await call('PUT', `/item/${itemId}/chunk/0`, {
    headers: {
      ...(await sign(A, 'PUT', `/item/${itemId}/chunk/0`, replacement)),
      'content-type': 'application/octet-stream',
    },
    body: replacement,
  });
  const metaAfterReput = circleCtx.storage.map.get('meta');
  // The replacement is smaller than the original chunk — exact accounting
  // settles the difference instead of drifting the mailbox total.
  check('re-putting a stored chunk settles the byte difference',
    reput.status === 200 && metaAfterReput?.bytes === replacement.byteLength + second.byteLength,
    `${metaAfterReput?.bytes} vs ${replacement.byteLength + second.byteLength}`);
  const reputAgain = await call('PUT', `/item/${itemId}/chunk/0`, {
    headers: {
      ...(await sign(A, 'PUT', `/item/${itemId}/chunk/0`, replacement)),
      'content-type': 'application/octet-stream',
    },
    body: replacement,
  });
  check('re-putting identical bytes leaves accounting unchanged',
    reputAgain.status === 200 && (circleCtx.storage.map.get('meta')?.bytes ?? 0) === replacement.byteLength + second.byteLength);

  const items = await call('GET', '/items', { headers: await sign(A, 'GET', '/items'), label: 'GET /items' });
  const listed = items.body?.items?.[0];
  check('the item list has sizes and epochs but no names',
    items.status === 200 && listed?.itemId === itemId && listed?.chunks === 2 && !('name' in (listed ?? {})));
  check('the server knows the epoch the item was sealed under', listed?.epoch === 1);
  check('items says ready after both chunks', listed?.ready === true);
}

// ── ack, ownership, delete ──────────────────────────────────────────────────
{
  const ackBody = JSON.stringify({ ack: true });
  const ack = await call('POST', `/item/${itemId}`, { headers: await sign(B, 'POST', `/item/${itemId}`, ackBody), body: ackBody, label: 'POST ack' });
  check('an ack is recorded', ack.status === 200);
  check('the sender live socket receives the ack event',
    eventsOn(liveA.server).some((m) => m.t === 'ack' && m.id === itemId && m.by === B.deviceId));
  const items = await call('GET', '/items', { headers: await sign(A, 'GET', '/items') });
  check('the ack names the device that got it', items.body?.items?.[0]?.acked?.includes(B.deviceId) === true);
  const liveText = [...liveA.server.sent, ...liveB.server.sent].filter((x) => typeof x === 'string').join('\n');
  check('live events never carry sizes or names', !/"(?:size|name)"\s*:/.test(liveText));

  const foreign = await call('DELETE', `/item/${itemId}`, { headers: await sign(B, 'DELETE', `/item/${itemId}`) });
  check('another device cannot delete your item', foreign.status === 403);

  const own = await call('DELETE', `/item/${itemId}`, { headers: await sign(A, 'DELETE', `/item/${itemId}`), label: 'DELETE item' });
  const after = await call('GET', '/items', { headers: await sign(A, 'GET', '/items') });
  check('the owner deletes it and it stops being listed', own.status === 200 && (after.body?.items?.length ?? -1) === 0);
  check('deleting the item returns meta bytes to their previous value',
    (circleCtx.storage.map.get('meta')?.bytes ?? 0) === bytesBeforeItem,
    String(circleCtx.storage.map.get('meta')?.bytes));
}

// ── removing a device ───────────────────────────────────────────────────────
{
  const added = await addMember(C);
  check('a third device can join for removal tests', added.approval.status === 200);

  const selfBody = JSON.stringify({ deviceId: A.deviceId });
  const self = await call('POST', '/remove', { headers: await sign(A, 'POST', '/remove', selfBody), body: selfBody });
  check('remove refuses yourself and points at leave', self.status === 400 && self.body?.error === 'USE_LEAVE');

  const cLive = await openLive(C);
  const removeBody = JSON.stringify({ deviceId: C.deviceId });
  const removed = await call('POST', '/remove', { headers: await sign(A, 'POST', '/remove', removeBody), body: removeBody });
  check('a member can remove another device', removed.status === 200 && removed.body?.ok === true);
  check('the removed socket is told and closed',
    eventsOn(cLive.server).some((m) => m.t === 'removed') && cLive.server.closedCode === 4001,
    `code ${cLive.server.closedCode}`);
  const after = await call('GET', '/members', { headers: await sign(C, 'GET', '/members') });
  check('a removed device is no longer a member', after.status === 403 && after.body?.error === 'NOT_A_MEMBER');
}

// ── push wake-up ────────────────────────────────────────────────────────────
{
  const added = await addMember(D);
  check('an offline device can join for push tests', added.approval.status === 200);

  const endpointD = 'https://fcm.googleapis.com/fcm/send/offline-device';
  const endpointB = 'https://push.services.mozilla.com/wpush/v2/live-device';
  const subD = await makePushSubscription(endpointD);
  const noPushBody = JSON.stringify(subD);
  const noPush = await call('POST', '/push', { headers: await sign(D, 'POST', '/push', noPushBody), body: noPushBody });
  check('push registration without VAPID is honestly unavailable', noPush.status === 503 && noPush.body?.error === 'NO_PUSH');

  co.env = { ...quotaEnv, ...(await makeVapidEnv()) };
  {
    const bads = ['https://169.254.169.254/latest/meta-data', 'https://evil.example.com/x', 'http://fcm.googleapis.com/x'];
    const results = [];
    for (const bad of bads) {
      const badBody = JSON.stringify({ ...subD, endpoint: bad });
      const refused = await call('POST', '/push', { headers: await sign(D, 'POST', '/push', badBody), body: badBody });
      results.push(refused.status);
    }
    check('only real browser push vendors are accepted as endpoints', results.every((s) => s === 400), results.join(','));
  }
  const registerD = await call('POST', '/push', { headers: await sign(D, 'POST', '/push', noPushBody), body: noPushBody });
  const subB = await makePushSubscription(endpointB);
  const registerBBody = JSON.stringify(subB);
  const registerB = await call('POST', '/push', { headers: await sign(B, 'POST', '/push', registerBBody), body: registerBBody });
  check('push subscriptions are stored one per device', registerD.status === 200 && registerB.status === 200);

  const originalFetch = globalThis.fetch;
  const pushes = [];
  globalThis.fetch = async (endpoint, init) => {
    pushes.push({ endpoint: String(endpoint), init });
    return new RealResponse(null, { status: 410 });
  };
  try {
    const wakeItem = crypto.randomUUID();
    const sealed = crypto.getRandomValues(new Uint8Array(32));
    const put = await call('PUT', `/item/${wakeItem}/chunk/0`, {
      headers: {
        ...(await sign(A, 'PUT', `/item/${wakeItem}/chunk/0`, sealed)),
        'content-type': 'application/octet-stream',
        'x-st-chunks': '1', 'x-st-epoch': '1', 'x-st-size': String(sealed.byteLength),
      },
      body: sealed,
    });
    await circleCtx.drainWaitUntil();
    check('completing an item still succeeds while push runs in the background', put.status === 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
  check('push wakes exactly the offline member', pushes.length === 1 && pushes[0]?.endpoint === endpointD,
    pushes.map((x) => x.endpoint).join(','));
  const pushedBody = pushes[0] ? Buffer.from(pushes[0].init.body) : Buffer.alloc(0);
  check('the push payload is not readable as clear text', !pushedBody.includes(Buffer.from('hop')));
  check('a gone push endpoint is pruned', circleCtx.storage.map.get(`push:${D.deviceId}`) === undefined);
  check('no push is sent for a member with a live socket', !pushes.some((x) => x.endpoint === endpointB));

  // The strongest test a push can pass in Node: decrypt the body the way the
  // receiving browser would. If the RFC chain is wrong anywhere this throws.
  if (pushes[0]) {
    try {
      const clear = await decryptPushBody(pushes[0].init.body, subD._private, subD._authBytes, subD._pubRaw);
      const parsed = JSON.parse(clear);
      check('the push body decrypts end-to-end like a browser would', parsed.hop === 1 && parsed.title === 'Hop');
    } catch (err) {
      check('the push body decrypts end-to-end like a browser would', false, String(err?.message ?? err));
    }
  }
}

// ── RFC 8291 Appendix A vector — byte-exact against the standard ──────────
{
  const b64urlDecode = (s) => new Uint8Array(Buffer.from(s, 'base64url'));
  const asPubRaw = b64urlDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const asPrivate = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256',
    x: Buffer.from(asPubRaw.slice(1, 33)).toString('base64url'),
    y: Buffer.from(asPubRaw.slice(33, 65)).toString('base64url'),
    d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const body = await encryptPayload(
    {
      endpoint: 'https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV',
      p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    },
    'When I grow up, I want to be a watermelon',
    { asPrivate, asPubRaw, salt: b64urlDecode('DGv6ra1nlYgDCS1FRnbzlw') },
  );
  const expected = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
  check('the encryption matches the RFC 8291 Appendix A vector byte-exactly',
    Buffer.from(body).toString('base64url') === expected);
}

// ── leaving the last device empties the circle ─────────────────────────────
{
  const ctx = new FakeCtx();
  const circle = new Circle(ctx, quotaEnv);
  const dev = await newDevice();
  const id = crypto.randomUUID();
  const createBody = JSON.stringify({ deviceId: dev.deviceId, signPub: dev.signPub, ecdhPub: dev.ecdhPub });
  const created = await circle.fetch(new Request(`https://internal/circle/${id}/create`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: createBody,
  }));
  const leave = await circle.fetch(new Request(`https://internal/circle/${id}/leave`, {
    method: 'POST', headers: await signFor(dev, id, 'POST', '/leave', ''),
  }));
  const body = await leave.json();
  check('the last member leaving empties the circle',
    created.status === 200 && leave.status === 200 && body.empty === true && ctx.storage.map.size === 0,
    `keys ${ctx.storage.map.size}`);
  check('the last member leaving clears the alarm', ctx.storage.alarm === null);
}

// ── alarm sweep ─────────────────────────────────────────────────────────────
{
  const ctx = new FakeCtx();
  const circle = new Circle(ctx, quotaEnv);
  const now = Date.now();
  const expiredItem = crypto.randomUUID();
  ctx.storage.map.set('meta', { circleId: crypto.randomUUID(), createdAt: now, epoch: 1, logSeq: 0, items: 1, bytes: 4 });
  ctx.storage.map.set('lastActive', now);
  ctx.storage.map.set('nonce:device:old', now - 6 * 60 * 1000);
  ctx.storage.map.set('nonce:device:fresh', now);
  ctx.storage.map.set('invite:expired', { inviteId: 'expired', code: 'EXPIRED1', createdAt: now - 20_000, expiresAt: now - 1000, usedAt: null });
  ctx.storage.map.set('code:EXPIRED1', 'expired');
  ctx.storage.map.set('pending:olddevice', { deviceId: 'olddevice', signPub: 'x', ecdhPub: 'x', joinedAt: now - 11 * 60 * 1000 });
  ctx.storage.map.set(`item:${expiredItem}`, {
    itemId: expiredItem, fromDevice: 'device', epoch: 1, size: 4, chunks: 1,
    createdAt: now - 10_000, expiresAt: now - 1000, acks: [], stored: [0], bytes: 4,
  });
  ctx.storage.map.set(`chunk:${expiredItem}:0`, new Uint8Array(4).buffer);
  ctx.storage.map.set(`chunk:${expiredItem}:7`, new Uint8Array(4).buffer);
  await circle.alarm();
  check('the alarm sweep removes stale nonces invites pending records and expired items',
    !ctx.storage.map.has('nonce:device:old')
    && !ctx.storage.map.has('invite:expired') && !ctx.storage.map.has('code:EXPIRED1')
    && !ctx.storage.map.has('pending:olddevice') && !ctx.storage.map.has(`item:${expiredItem}`)
    && !ctx.storage.map.has(`chunk:${expiredItem}:0`) && !ctx.storage.map.has(`chunk:${expiredItem}:7`));
  check('the alarm sweep keeps a fresh nonce and re-arms',
    ctx.storage.map.has('nonce:device:fresh') && typeof ctx.storage.alarm === 'number' && ctx.storage.alarm > Date.now());
}

// ── the membership log ──────────────────────────────────────────────────────
{
  const body = JSON.stringify({ kind: 'add_device', body: '{"device":"' + B.deviceId + '"}', sig: 'sig', ts: Date.now() });
  const append = await call('POST', '/log', { headers: await sign(A, 'POST', '/log', body), body, label: 'POST /log' });
  // Signatures bind the whole target, query included.
  const read = await call('GET', '/log?since=0', { headers: await sign(A, 'GET', '/log'), label: 'GET /log' });
  if (append.status !== 200) console.log('    log append status', append.status, JSON.stringify(append.body));
  check('a signed log entry is chained with a sequence number',
    append.status === 200 && append.body?.seq === 1 && read.body?.entries?.[0]?.signer === A.deviceId);
  check('the log records the signer, never a key', !('signPub' in (read.body?.entries?.[0] ?? {})));
}

rmSync(tmp, { recursive: true, force: true });
void quiet;

const sorted = timings.map((t) => t.ms).sort((a, b) => a - b);
const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
const median = sorted[Math.floor(sorted.length / 2)];
console.log(`\n  routes timed: ${timings.length} · median ${median.toFixed(2)} ms · p95 ${p95.toFixed(2)} ms (Node emulator wall time)`);

console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
