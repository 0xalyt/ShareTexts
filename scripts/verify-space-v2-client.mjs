#!/usr/bin/env node
/**
 * verify-space-v2-client.mjs — proves the real frontend Space v2 client
 * (src/lib/space/keys.ts + api.ts + uploader.ts) against the real Cloudflare
 * Worker Space DO + router (worker/src/index.ts + worker/src/space.ts),
 * including STALE/REPLAY retries, streaming PUT empty-body signing, creator
 * controls, signed WS join, and v1 backwards compatibility.
 */
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-space-v2-'));

async function buildDeviceBundle(outName) {
  const entryFile = path.join(tmpDir, `${outName}.entry.ts`);
  fs.writeFileSync(entryFile, `
    export * as api from ${JSON.stringify(path.join(ROOT, 'src/lib/space/api.ts'))};
    export * as keys from ${JSON.stringify(path.join(ROOT, 'src/lib/space/keys.ts'))};
    export * as uploader from ${JSON.stringify(path.join(ROOT, 'src/lib/space/uploader.ts'))};
  `);
  const outfile = path.join(tmpDir, `${outName}.mjs`);
  await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    external: ['cloudflare:workers'],
    define: { 'import.meta.env': '{}' },
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

// Minimal in-memory DurableObjectState mock matching scripts/verify-worker.mjs.
function mockState() {
  const store = new Map();
  let alarm = null;
  const sockets = new Set();
  const storage = {
    async get(key) { return store.get(key); },
    async put(key, val) { store.set(key, val); },
    async delete(key) {
      if (Array.isArray(key)) { for (const k of key) store.delete(k); return key.length; }
      return store.delete(key);
    },
    async list({ prefix = '', limit } = {}) {
      const out = new Map();
      const keys = [...store.keys()].filter(k => k.startsWith(prefix)).sort();
      for (const k of (limit ? keys.slice(0, limit) : keys)) out.set(k, store.get(k));
      return out;
    },
    async deleteAll() { store.clear(); },
    async setAlarm(t) { alarm = t; },
    async deleteAlarm() { alarm = null; },
    async getAlarm() { return alarm; },
    async transaction(fn) { return fn(storage); },
  };
  return {
    storage,
    acceptWebSocket(ws, tags = []) { ws._tags = tags; sockets.add(ws); },
    getWebSockets() { return [...sockets]; },
    getTags(ws) { return ws._tags || []; },
    _sockets: sockets,
  };
}

// Minimal in-memory localStorage per simulated browser device.
function makeStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}

let passed = 0;
let failed = 0;
function ok(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

try {
  // Bundle worker (mocking cloudflare:workers DurableObject base class).
  const workerBundlePath = path.join(tmpDir, 'worker.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'worker/src/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    outfile: workerBundlePath,
    plugins: [{
      name: 'cf-workers-stub',
      setup(build) {
        build.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf', namespace: 'cf' }));
        build.onLoad({ filter: /.*/, namespace: 'cf' }, () => ({
          contents: 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
          loader: 'js',
        }));
      },
    }],
    logLevel: 'silent',
  });
  const workerMod = await import(pathToFileURL(workerBundlePath).href);
  const { default: workerFetch, Space, Registry } = workerMod;

  // Wire DO namespaces for the Worker router.
  const registryInstances = new Map();
  const spaceInstances = new Map();
  const makeNamespace = (Ctor, map) => ({
    idFromName(name) { return name; },
    get(id) {
      let inst = map.get(id);
      if (!inst) {
        inst = new Ctor(mockState(), env);
        map.set(id, inst);
      }
      return { fetch: (req) => inst.fetch(req), _inst: inst };
    },
  });
  const env = {
    REGISTRY: null,
    SPACES: null,
    ALLOWED_ORIGINS: 'https://sharetexts.online',
  };
  env.REGISTRY = makeNamespace(Registry, registryInstances);
  env.SPACES = makeNamespace(Space, spaceInstances);

  // Build separate client module instances per simulated device (so each has its own
  // non-extractable ECDSA keypair in memory and its own localStorage).
  const devA = await buildDeviceBundle('devA');
  const devB = await buildDeviceBundle('devB');
  const devC = await buildDeviceBundle('devC');
  const { api: apiA, keys: keysA, uploader: uploaderA } = devA;
  const { api: apiB } = devB;
  const { api: apiC } = devC;

  const storeA = makeStorage();
  const storeB = makeStorage();
  const storeC = makeStorage();
  let activeStore = storeA;
  let injectOnce = null;

  globalThis.window = {
    location: { origin: 'https://sharetexts.online' },
    localStorage: new Proxy({}, {
      get: (_, prop) => (...args) => activeStore[prop](...args),
    }),
  };
  globalThis.localStorage = globalThis.window.localStorage;
  globalThis.URL.createObjectURL = () => 'blob:mock';
  globalThis.URL.revokeObjectURL = () => {};

  const realFetch = async (url, init = {}) => {
    const fullUrl = String(url).startsWith('http') ? String(url) : `https://sharetexts.online${url}`;
    const req = new Request(fullUrl, init);
    if (injectOnce) {
      const fn = injectOnce;
      injectOnce = null;
      const injected = fn(req);
      if (injected) return injected;
    }
    return workerFetch.fetch(req, env, { waitUntil() {} });
  };
  globalThis.fetch = realFetch;

  // ── 1. V2 Create (creator = Device A) ─────────────────────────────────
  activeStore = storeA;
  const created = await apiA.createSpace({ name: 'Design Sprint', durationMs: 24 * 3600_000 });
  ok('v2 create returns credentialVersion 2', created.credentialVersion === 2);
  ok('v2 create returns no bearer token or manageKey', !created.token && !created.manageKey);
  ok('v2 create keeps inviteSecret client-side', typeof created.inviteSecret === 'string' && created.inviteSecret.length >= 24);
  ok('v2 create stores local v2 creator creds', apiA.localCreds(created.spaceId)?.v === 2 && apiA.localCreds(created.spaceId)?.isCreator === true);

  // ── 2. Signed text + STALE retry + REPLAY retry ───────────────────────
  injectOnce = () => new Response(JSON.stringify({ error: 'STALE', now: Date.now() }), { status: 401, headers: { 'content-type': 'application/json' } });
  const textItem = await apiA.addText(created.spaceId, 'hello v2 world', 'text');
  ok('v2 addText recovers from 401 STALE and succeeds', textItem.text === 'hello v2 world');

  injectOnce = () => new Response(JSON.stringify({ error: 'REPLAY' }), { status: 409, headers: { 'content-type': 'application/json' } });
  const linkItem = await apiA.addText(created.spaceId, 'https://sharetexts.online', 'link');
  ok('v2 addText recovers from 409 REPLAY and succeeds', linkItem.kind === 'link');

  // ── 3. Streaming direct file upload (empty-body digest) + download ────
  const fileBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const file = new File([fileBytes], 'note.bin', { type: 'application/octet-stream' });
  const { done } = uploaderA.uploadFile(created.spaceId, file, () => {});
  const uploaded = await done;
  ok('v2 direct file upload signs empty-body digest and reaches READY', uploaded.state === 'READY' && uploaded.size === 10);
  const blobUrl = await apiA.fetchItemBlobUrl(created.spaceId, uploaded);
  ok('v2 authorized file download succeeds', blobUrl === 'blob:mock');

  // ── 4. Link enrolment (Device B) + signed rejoin without inviteSecret ─
  activeStore = storeB;
  const snapB = await apiB.joinSpace(created.spaceId, created.inviteSecret);
  ok('v2 link enrolment succeeds for Device B', snapB.spaceId === created.spaceId && snapB.isCreator === false);
  ok('v2 Device B sees creator items', snapB.items.length === 3);
  const rejoinB = await apiB.joinSpace(created.spaceId, '');
  ok('v2 Device B rejoins via signed /join without inviteSecret', rejoinB.participantId === snapB.participantId);

  // ── 5. Human-code enrolment (Device C) ────────────────────────────────
  activeStore = storeC;
  const codeJoinC = await apiC.joinByCode(created.code);
  ok('v2 code join enrols Device C without x-space-token', codeJoinC.spaceId === created.spaceId && codeJoinC.token === '');
  ok('v2 Device C stored v2 creds', apiC.localCreds(created.spaceId)?.v === 2);
  const rejoinC = await apiC.joinSpace(created.spaceId, '');
  ok('v2 Device C rejoins via signed /join', rejoinC.participantId === codeJoinC.snapshot.participantId);

  // ── 6. Signed WebSocket join_space verification ───────────────────────
  activeStore = storeA;
  const spaceInst = spaceInstances.get(created.spaceId);
  const sentFrames = [];
  const fakeWs = {
    readyState: 1,
    _tags: ['cid-1'],
    _att: { authorized: false, participantId: null },
    serializeAttachment(a) { this._att = a; },
    deserializeAttachment() { return this._att; },
    send(s) { sentFrames.push(JSON.parse(s)); },
    close() {},
  };
  spaceInst.ctx._sockets.add(fakeWs);
  // Sign with apiA's identity via keysA? keysA is a separate bundle instance; test via
  // Space DO verifying a join payload signed by keysA after enrolling keysA's pubkey:
  const idK = await keysA.getSpaceIdentity();
  const enrollK = await realFetch(`/space/${created.spaceId}/v2/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-name': 'WS Device' },
    body: JSON.stringify({ inviteSecret: created.inviteSecret, signPub: idK.signPub }),
  });
  ok('v2 WS test device enrolled', enrollK.status === 200);
  const wsPayload = await keysA.signSpaceWsJoin(created.spaceId, 'WS Device');
  await spaceInst.webSocketMessage(fakeWs, JSON.stringify({ v: 1, event: 'join_space', payload: wsPayload }));
  ok('v2 signed WebSocket join_space authorizes and receives space_sync', sentFrames.some(f => f.event === 'space_sync') && fakeWs._att.authorized === true);

  // ── 7. Creator controls: rotate invite, rotate code, remove member ────
  activeStore = storeA;
  const oldSecret = created.inviteSecret;
  const rotated = await apiA.rotateSpaceInvite(created.spaceId);
  ok('v2 rotateSpaceInvite returns a new secret', rotated.inviteSecret !== oldSecret);
  const staleEnroll = await realFetch(`/space/${created.spaceId}/v2/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ inviteSecret: oldSecret, signPub: idK.signPub }),
  });
  ok('v2 old invite link is rejected after rotation', staleEnroll.status === 401);

  const oldCode = created.code;
  const rotatedCode = await apiA.rotateSpaceCode(created.spaceId);
  ok('v2 rotateSpaceCode returns a new code', rotatedCode.code && rotatedCode.code !== oldCode);
  const staleCodeRes = await realFetch('/space/join-code', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: oldCode, signPub: idK.signPub }),
  });
  ok('v2 old code is rejected after rotation', staleCodeRes.status === 404);

  await apiA.removeSpaceMember(created.spaceId, snapB.participantId);
  activeStore = storeB;
  let bRejected = false;
  try { await apiB.addText(created.spaceId, 'after removal', 'text'); } catch (e) { bRejected = e.status === 401; }
  ok('v2 removed device loses signed REST access', bRejected);

  activeStore = storeA;
  await apiA.closeSpace(created.spaceId);
  let closedAfter = false;
  try { await apiA.joinSpace(created.spaceId, ''); } catch (e) { closedAfter = e.status === 410; }
  ok('v2 creator closes space by signed role', closedAfter);

  // ── 8. Legacy v1 backwards compatibility ──────────────────────────────
  const v1Id = crypto.randomUUID();
  const v1CreateRes = await realFetch(`/space/${v1Id}/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-key': 'legacy-dev', 'x-device-name': 'Legacy' },
    body: JSON.stringify({ name: 'Legacy Space', durationMs: 24 * 3600_000 }),
  });
  assert.equal(v1CreateRes.status, 200);
  const v1Created = await v1CreateRes.json();
  ok('legacy v1 create still returns token + manageKey', typeof v1Created.token === 'string' && typeof v1Created.manageKey === 'string');

  activeStore = storeB;
  const v1Snap = await apiB.joinSpace(v1Id, v1Created.token);
  ok('client joins legacy v1 Space transparently via link', v1Snap.spaceId === v1Id && apiB.localCreds(v1Id)?.v === 1);
  const v1Text = await apiB.addText(v1Id, 'legacy still works', 'text');
  ok('client adds text to legacy v1 Space via Bearer', v1Text.text === 'legacy still works');

  activeStore = storeC;
  const v1Code = await apiC.joinByCode(v1Created.code);
  ok('client joins legacy v1 Space via human code and receives x-space-token', v1Code.spaceId === v1Id && v1Code.token === v1Created.token);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
