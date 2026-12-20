// Emulator protocol test for the Cloudflare signaling worker.
//
// workerd can't run on every machine, so this bundles the REAL Room and
// Registry Durable Object classes with esbuild (aliasing `cloudflare:workers`
// to a small runtime shim) and drives them directly in Node:
//   create → lookup → code-join → peer_joined → signal → relay (text + binary)
//   → third-device rejection (ROOM_FULL) → wrong-code (INVALID_CODE) →
//   brute-force limit (RATE_LIMITED) → disconnect/resume → manual close, plus
//   the explicit state machine (WAITING→CONNECTED→TRANSFERRING→…→CLOSED),
//   live idle-timeout expiry, and Registry register/lookup.
// For a test against a real `wrangler dev` instance, see verify-worker-live.mjs.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { tsImport } from 'tsx/esm/api';

const { encryptText, generateKey } = await tsImport('../src/lib/crypto.ts', import.meta.url);
const { makeInvitation } = await tsImport('../src/lib/invitation.ts', import.meta.url);
const { generateTOTP } = await tsImport('../src/lib/totp.ts', import.meta.url);
const { validateTOTP: validateWorkerTOTP } = await tsImport('../worker/src/totp.ts', import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();
const isGapStorageKey = (key) => key.startsWith('gap:') || key.startsWith('gapframe:') || key.startsWith('gapbox:');
const gapMailboxSeqs = (ctx, pid) => ctx.storage.map.get(`gapbox:${pid}`)?.seqs ?? [];

// ---- build the real classes against the shim ------------------------------
const tmp = mkdtempSync(path.join(os.tmpdir(), 'sharetext-worker-'));
const shimPath = path.join(root, 'worker', 'test', 'cf-shim.ts');
const out = await build({
  entryPoints: {
    index: path.join(root, 'worker', 'src', 'index.ts'),
    room: path.join(root, 'worker', 'src', 'room.ts'),
    registry: path.join(root, 'worker', 'src', 'registry.ts'),
    metrics: path.join(root, 'worker', 'src', 'metrics.ts'),
    lobby: path.join(root, 'worker', 'src', 'lobby.ts'),
    space: path.join(root, 'worker', 'src', 'space.ts'),
    shim: shimPath,
  },
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  alias: { 'cloudflare:workers': shimPath },
  outdir: tmp,
  write: false,
  logLevel: 'silent',
});
for (const f of out.outputFiles) writeFileSync(f.path, f.contents);

const cacheBust = '?t=' + Date.now();
const { FakeCtx } = await import(pathToFileURL(path.join(tmp, 'shim.js')).href + cacheBust);
const { Room, ROOM_TTL } = await import(pathToFileURL(path.join(tmp, 'room.js')).href + cacheBust);
const { Registry } = await import(pathToFileURL(path.join(tmp, 'registry.js')).href + cacheBust);
const { Metrics } = await import(pathToFileURL(path.join(tmp, 'metrics.js')).href + cacheBust);
const { Lobby } = await import(pathToFileURL(path.join(tmp, 'lobby.js')).href + cacheBust);
const { Space, SPACE_TTL_CAP } = await import(pathToFileURL(path.join(tmp, 'space.js')).href + cacheBust);
const { default: worker, Stats } = await import(pathToFileURL(path.join(tmp, 'index.js')).href + cacheBust);

// Capture the pair created inside each DO fetch.
let lastPair = null;
const OrigPair = globalThis.WebSocketPair;
globalThis.WebSocketPair = class extends OrigPair {
  constructor() {
    super();
    lastPair = this;
  }
};

// Node's Response rejects status 101; emulate the Workers upgrade response.
const RealResponse = globalThis.Response;
globalThis.Response = class extends RealResponse {
  constructor(body, init = {}) {
    if (init.status === 101 && init.webSocket) {
      return { status: 101, webSocket: init.webSocket };
    }
    super(body, init);
  }
};

// ---- driver ---------------------------------------------------------------
let seq = 0;
async function connect(room, roomId, forceCid) {
  const query = forceCid ? `room=${roomId}&cid=${forceCid}` : `room=${roomId}`;
  await room.fetch(new Request(`http://x/ws?${query}`, { headers: { Upgrade: 'websocket' } }));
  const client = lastPair.client;
  const server = lastPair.server;
  const cid = server.deserializeAttachment()?.cid ?? room.ctx?.getTags?.(server)?.[0] ?? forceCid ?? null;
  const inbox = [];
  const binary = [];
  const frames = [];
  client.onmessage = (ev) => {
    frames.push(ev.data);
    if (typeof ev.data === 'string') inbox.push(JSON.parse(ev.data));
    else binary.push(ev.data);
  };
  const send = async (event, payload) => {
    const id = `r${seq++}`;
    await room.webSocketMessage(server, JSON.stringify({ v: 1, id, event, payload }));
    const ack = inbox.find((m) => m.type === 'ack' && m.id === id);
    return ack ? (ack.ok ? { success: true, ...ack } : { success: false, code: ack.code, error: ack.message }) : { success: false, error: 'no ack' };
  };
  const waitFor = async (pred, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hit = inbox.find(pred);
      if (hit) return hit.payload !== undefined ? hit.payload : hit;
      await sleep(25);
    }
    return null;
  };
  const close = () => {
    try { client.close(1000, 'test'); } catch { /* noop */ }
    try { room.webSocketClose(server); } catch { /* noop */ }
  };
  return { client, server, inbox, binary, frames, send, waitFor, cid, close };
}

const codeFor = (secret, createdAt = 0) => new OTPAuth.TOTP({ issuer: 'ShareText', label: 'Session', algorithm: 'SHA1', digits: 6, period: 90, secret }).generate({ timestamp: Date.now() - createdAt });
const roomState = (ctx) => ctx.storage.map.get('room')?.state ?? null;
const assertState = (ctx, expected) => check(`state = ${expected}`, roomState(ctx) === expected, `got ${roomState(ctx)}`);

function makeEnv() {
  return { REGISTRY: { get: () => ({ fetch: async () => new Response(JSON.stringify({ ok: true })) }), idFromName: () => ({}) } };
}

async function runRoomProtocol() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());

  // create → WAITING
  const SECOND_PID = 'pid-second-device-00000000';
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'pid-creator-device-00000000' });
  const capabilities = creator.server.sent
    .filter(frame => typeof frame === 'string')
    .map(frame => JSON.parse(frame))
    .find(frame => frame.event === 'relay_capabilities');
  check('Worker advertises binary targeting on every room connection', capabilities?.payload?.binaryTargets === true);
  check('Worker advertises sticky binary target state', capabilities?.payload?.stickyBinaryTargets === true, JSON.stringify(capabilities?.payload));
  check('Worker advertises the exact binary frame budget', capabilities?.payload?.binaryFrameBytes === 520 * 1024, JSON.stringify(capabilities?.payload));
  check('create_room ack', created.success === true && created.roomId === roomId, `room ${String(created.roomId).slice(0, 8)}`);
  check('creator roster + stable pid in ack', created.myParticipantId === 'pid-creator-device-00000000' && created.roster?.participants?.length === 1);
  const secret = created.secret;
  assertState(ctx, 'WAITING');

  // join → CONNECTED + peer_joined (the delta now carries a stable participant
  // id, the roster snapshot, and the deterministic initiator pick)
  const code = codeFor(secret, created.createdAt);
  const joiner = await connect(room, roomId);
  const joined = await joiner.send('join_with_code', { code, pid: SECOND_PID });
  check('join_with_code ack', joined.success === true && joined.roomId === roomId);
  const peerJoined = await creator.waitFor((m) => m.type === 'event' && m.event === 'peer_joined');
  check('creator receives peer_joined', !!peerJoined?.peerId, `peer ${String(peerJoined?.peerId).slice(0, 8)}`);
  const joinerCid = SECOND_PID; // the delta now speaks participant ids
  check('delta carries the stable participant id', peerJoined?.peerId === SECOND_PID);
  check('delta carries the roster snapshot + initiator', Array.isArray(peerJoined?.roster?.participants) && peerJoined.roster.participants.length === 2 && peerJoined.initiatorId === 'pid-creator-device-00000000');
  check('joiner ack carries the roster snapshot', joined.roster?.participants?.length === 2 && joined.myParticipantId === SECOND_PID);
  assertState(ctx, 'CONNECTED');

  const beforeJoinRetry = creator.inbox.length;
  const retriedJoin = await joiner.send('join_with_code', { code, pid: SECOND_PID });
  check('same-socket code retry acknowledges the original seat without joining again', retriedJoin.myParticipantId === SECOND_PID
    && retriedJoin.roster?.participants?.length === 2 && creator.inbox.length === beforeJoinRetry);

  const beforeHeartbeat = creator.inbox.length;
  for (let heartbeat = 0; heartbeat < 3; heartbeat++) {
    const refreshed = await joiner.send('resume_room', { roomId, secret, pid: SECOND_PID });
    check('same-cid heartbeat acknowledged', refreshed.success === true);
  }
  check('same-cid heartbeat emits no recovery or join', !creator.inbox.slice(beforeHeartbeat).some(m =>
    m.type === 'event' && (m.event === 'peer_recovered' || m.event === 'peer_joined')));
  const beforeReconnect = creator.inbox.length;
  await joiner.send('resume_room', { roomId, secret, pid: SECOND_PID, reconnect: true });
  check('explicit same-cid reconnect emits recovery', creator.inbox.slice(beforeReconnect).filter(m => m.event === 'peer_recovered').length === 1);
  creator.inbox.splice(beforeReconnect);

  // signal forwarding — addressed by PARTICIPANT id now (the modern wire form)
  const sigPromise = creator.waitFor((m) => m.type === 'event' && m.event === 'signal');
  await joiner.send('signal', { to: SECOND_PID === 'pid-second-device-00000000' ? 'pid-creator-device-00000000' : SECOND_PID, signal: { type: 'offer', sdp: 'v=0 fake sdp' } });
  const sig = await sigPromise;
  check('signal forwarded to creator (pid-addressed)', sig?.from === SECOND_PID && sig?.signal?.type === 'offer');
  // Legacy addressing (raw cid) must still resolve — a stale client that
  // echoes socket ids must not silently lose signaling.
  const sig2Promise = joiner.waitFor((m) => m.type === 'event' && m.event === 'signal');
  await creator.send('signal', { to: joiner.cid, signal: { type: 'answer', sdp: 'v=0 fake answer' } });
  const sig2 = await sig2Promise;
  check('signal forwarded with legacy cid addressing', sig2?.from === 'pid-creator-device-00000000' && sig2?.signal?.type === 'answer');

  // relay text → TRANSFERRING. Payload must look like ciphertext (the OWASP
  // message-validation gate rejects non-base64 broadcast attempts).
  const relayPromise = joiner.waitFor((m) => m.type === 'event' && m.event === 'relay_message');
  await creator.send('relay_message', { data: 'enc:AAAA' });
  const relayed = await relayPromise;
  check('relay_message (text) forwarded', relayed?.data === 'enc:AAAA');
  // Non-ciphertext payloads (e.g. a plaintext JSON broadcast) are rejected.
  await creator.send('relay_message', { data: '{"hello":"world"}' });
  const rejected = await joiner.waitFor((m) => m.type === 'event' && m.event === 'relay_message' && m.payload?.data === '{"hello":"world"}', 300);
  check('malformed relay payload rejected', !rejected);
  // v2 chunk envelope — the app's text messages / hello / control packets all
  // travel as chunk envelopes. Keep legacy enc: coverage alongside real encryption.
  const envelope = JSON.stringify({ version: 1, type: 'chunk', transferId: '7e2b9c0a-1111-4222-8333-444455556666', sequence: 0, total: 1, payload: 'enc:QQ==' });
  const envPromise = joiner.waitFor((m) => m.type === 'event' && m.event === 'relay_message' && m.payload?.data === envelope);
  await creator.send('relay_message', { data: envelope });
  const envRelayed = await envPromise;
  check('relay_message (v2 chunk envelope) forwarded', envRelayed?.data === envelope);
  // A JSON string that only LOOKS like an envelope but carries a non-ciphertext
  // payload is still rejected (the gate keeps its teeth).
  await creator.send('relay_message', { data: JSON.stringify({ version: 1, type: 'chunk', payload: 'plaintext-not-allowed' }) });
  const envRejected = await joiner.waitFor((m) => m.type === 'event' && m.event === 'relay_message' && m.payload?.data?.includes?.('plaintext-not-allowed'), 300);
  check('envelope with non-ciphertext payload rejected', !envRejected);
  const encrypted = await encryptText('real client relay payload', await generateKey(secret));
  const encryptedEmpty = await encryptText('', await generateKey(secret));
  const wrap = payload => JSON.stringify({ version: 1, type: 'chunk', transferId: uuid(), sequence: 0, total: 1, payload });
  for (const [name, data] of [['raw encryptText output', encrypted], ['real encryptText chunk', wrap(encrypted)], ['empty encrypted message', wrap(encryptedEmpty)]]) {
    const before = joiner.inbox.length;
    await creator.send('relay_message', { data });
    check(`${name} forwarded intact`, joiner.inbox.slice(before).some(m => m.event === 'relay_message' && m.payload?.data === data));
  }
  const valid = JSON.parse(encrypted);
  const longEncrypted = await encryptText('long relay text '.repeat(20000), await generateKey(secret));
  const chunkSize = 128 * 1024;
  const total = Math.ceil(longEncrypted.length / chunkSize);
  check('real encrypted relay message spans multiple chunks', total > 2);
  const longChunks = Array.from({ length: total }, (_, sequence) => ({ version: 1, type: 'chunk', transferId: uuid(), sequence, total, payload: longEncrypted.slice(sequence * chunkSize, (sequence + 1) * chunkSize) }));
  for (const packet of longChunks) {
    const data = JSON.stringify(packet);
    const before = joiner.inbox.length;
    await creator.send('relay_message', { data });
    check(`encrypted fragment ${packet.sequence + 1}/${total} forwarded intact`, joiner.inbox.slice(before).some(m => m.event === 'relay_message' && m.payload?.data === data));
  }
  const padded = await encryptText('x'.repeat(98265), await generateKey(secret));
  check('real ciphertext padding crosses the client chunk boundary', padded[chunkSize - 1] === '=' && padded[chunkSize] === '=');
  for (let sequence = 0; sequence < 2; sequence++) {
    const data = JSON.stringify({ version: 1, type: 'chunk', transferId: uuid(), sequence, total: 2, payload: padded.slice(sequence * chunkSize, (sequence + 1) * chunkSize) });
    const before = joiner.inbox.length;
    await creator.send('relay_message', { data });
    check(`padding-split fragment ${sequence} forwarded intact`, joiner.inbox.slice(before).some(m => m.event === 'relay_message' && m.payload?.data === data));
  }
  for (const text of ['', 'x', 'xx']) {
    const ciphertext = await encryptText(text, await generateKey(secret));
    let allForwarded = true;
    for (let offset = 1; offset < ciphertext.length; offset++) {
      // A fresh wake keeps this exhaustive test independent of frame-rate limits.
      const wake = new Room(ctx, makeEnv());
      const transferId = uuid();
      for (const [sequence, payload] of [ciphertext.slice(0, offset), ciphertext.slice(offset)].entries()) {
        const data = JSON.stringify({ version: 1, type: 'chunk', transferId, sequence, total: 2, payload });
        const before = joiner.inbox.length;
        await wake.webSocketMessage(creator.server, JSON.stringify({ v: 1, event: 'relay_message', payload: { data } }));
        allForwarded &&= joiner.inbox.slice(before).some(m => m.event === 'relay_message' && m.payload?.data === data);
      }
    }
    check(`real encryptText output split at every offset (${text.length} plaintext bytes)`, allForwarded);
  }
  for (const [sequence, payload] of [[0, '{"i":"bad"'], [1, 'AAAA=AAAA'], [1, 'AAAA===' ], [1, 'AAAA"x}'], [1, 'A'.repeat(chunkSize + 1)]]) {
    const wake = new Room(ctx, makeEnv());
    const before = joiner.inbox.length;
    await wake.webSocketMessage(creator.server, JSON.stringify({ v: 1, event: 'relay_message', payload: { data: JSON.stringify({ version: 1, type: 'chunk', transferId: uuid(), sequence, total: 2, payload }) } }));
    check('invalid split ciphertext rejected', !joiner.inbox.slice(before).some(m => m.event === 'relay_message'));
  }
  for (const patch of [{ total: 1 }, { total: 1.5 }, { total: 2 ** 32 }, { sequence: -1 }, { sequence: total }, { sequence: 0.5 }, { transferId: '' }, { payload: '' }, { payload: longChunks[0].payload.slice(1) }, { payload: ' '.repeat(chunkSize) }]) {
    const before = joiner.inbox.length;
    await creator.send('relay_message', { data: JSON.stringify({ ...longChunks[0], ...patch }) });
    check('malformed encrypted fragment rejected', !joiner.inbox.slice(before).some(m => m.event === 'relay_message'));
  }
  const invalid = [
    ['empty payload', ''],
    ['malformed JSON', '{'],
    ['missing IV', JSON.stringify({ c: valid.c })],
    ['missing ciphertext', JSON.stringify({ i: valid.i })],
    ['extra field', JSON.stringify({ ...valid, plaintext: 'not allowed' })],
    ['invalid IV base64', JSON.stringify({ ...valid, i: '!'.repeat(16) })],
    ['wrong IV length', JSON.stringify({ ...valid, i: 'QUJDRA==' })],
    ['empty ciphertext', JSON.stringify({ ...valid, c: '' })],
    ['short ciphertext', JSON.stringify({ ...valid, c: 'QUJDRA==' })],
    ['invalid ciphertext base64', JSON.stringify({ ...valid, c: 'not base64!' })],
    ['noncanonical base64', JSON.stringify({ ...valid, c: 'A'.repeat(21) + 'B==' })],
    ['non-string field', JSON.stringify({ ...valid, c: 123 })],
    ['array instead of object', JSON.stringify([valid.i, valid.c])],
    ['null instead of object', ' null '],
    ['oversize payload', JSON.stringify({ ...valid, c: 'A'.repeat(512 * 1024) })],
  ];
  for (const [name, payload] of invalid) {
    for (const data of [payload, wrap(payload)]) {
      const before = joiner.inbox.length;
      await creator.send('relay_message', { data });
      check(`${name} rejected (${data === payload ? 'raw' : 'chunk'})`, !joiner.inbox.slice(before).some(m => m.event === 'relay_message'));
    }
  }
  assertState(ctx, 'TRANSFERRING');

  // relay binary
  const binPromise = new Promise((resolve) => {
    const t0 = Date.now();
    const poll = () => {
      if (joiner.binary.length) return resolve(joiner.binary.shift());
      if (Date.now() - t0 > 4000) return resolve(null);
      setTimeout(poll, 25);
    };
    poll();
  });
  const chunk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 99, 98]);
  await room.webSocketMessage(creator.server, chunk.buffer);
  const rb = await binPromise;
  check('relay_message (binary) forwarded intact', rb instanceof ArrayBuffer && new Uint8Array(rb)[21] === 98);
  const binaryIndex = joiner.frames.indexOf(rb);
  const label = JSON.parse(joiner.frames[binaryIndex - 1]);
  check('binary sender label immediately precedes unchanged legacy frame', label.event === 'relay_binary' && label.payload.from === 'pid-creator-device-00000000');
  const beforeLarge = joiner.binary.length;
  await room.webSocketMessage(creator.server, new ArrayBuffer(131120));
  await room.webSocketMessage(creator.server, new ArrayBuffer(520 * 1024));
  await room.webSocketMessage(creator.server, new ArrayBuffer(520 * 1024 + 1));
  await sleep(25);
  check('legacy full encrypted chunk and cap boundary pass; oversized binary is dropped', joiner.binary.length === beforeLarge + 2 && joiner.binary.at(-2).byteLength === 131120 && joiner.binary.at(-1).byteLength === 520 * 1024);

  // abuse control: text frames over the per-connection rate limit are dropped
  const before = joiner.inbox.length;
  for (let i = 0; i < 80; i++) await room.webSocketMessage(creator.server, JSON.stringify({ v: 1, id: `f${i}`, event: 'relay_message', payload: { data: 'enc:AAAA' } }));
  await sleep(120);
  const forwardedAfterFlood = joiner.inbox.length - before;
  check('frame flood throttled (≤60 forwarded of 80)', forwardedAfterFlood <= 61, `forwarded ${forwardedAfterFlood}`);

  // multi-device: a THIRD device joins the same room — the roster grows,
  // there is no product-level participant cap.
  const third = await connect(room, roomId);
  const thirdRes = await third.send('join_with_code', { code, pid: 'pid-third-device-00000000' });
  check('third device joins the same room (no product cap)', thirdRes.success === true && thirdRes.myParticipantId === 'pid-third-device-00000000', thirdRes.error);
  check('roster holds all three participants', (ctx.storage.map.get('room')?.participants?.length ?? 0) === 3);
  await third.send('signal', { to: 'pid-creator-device-00000000', signal: { type: 'answer', sdp: 'v=0 test' } });
  const binaryBefore = [joiner.binary.length, third.binary.length];
  await room.webSocketMessage(creator.server, chunk.buffer);
  await sleep(25);
  check('unaddressed binary reaches both peers despite unrelated targeted signal', joiner.binary.length === binaryBefore[0] + 1 && third.binary.length === binaryBefore[1] + 1);
  check('legacy raw-binary consumer receives original bytes with new Worker', new Uint8Array(third.binary.at(-1))[21] === 98);
  room.frameBuckets.clear();
  const beforeTarget = [joiner.binary.length, third.binary.length];
  const targeting = creator.send('relay_binary_target', { to: SECOND_PID });
  check('binary target is attached synchronously and survives hibernation', creator.server.deserializeAttachment()?.relayTo === SECOND_PID);
  await third.send('signal', { to: 'pid-creator-device-00000000', signal: { type: 'answer', sdp: 'v=0 interleaved' } });
  await Promise.all([targeting, new Room(ctx, makeEnv()).webSocketMessage(creator.server, chunk.buffer)]);
  check('binary target survives unrelated sender signaling; unselected peer receives no bytes', joiner.binary.length === beforeTarget[0] + 1 && third.binary.length === beforeTarget[1]);
  await creator.send('relay_binary_target', { to: 'not-a-member' });
  await room.webSocketMessage(creator.server, chunk.buffer);
  check('unknown binary recipient fails closed', joiner.binary.length === beforeTarget[0] + 1 && third.binary.length === beforeTarget[1]);
  const beforeText = [joiner.inbox.length, third.inbox.length];
  await creator.send('relay_message', { to: SECOND_PID, data: 'enc:AAAA' });
  check('targeted text reaches selected peer only', joiner.inbox.slice(beforeText[0]).some(m => m.event === 'relay_message') && !third.inbox.slice(beforeText[1]).some(m => m.event === 'relay_message'));
  await creator.send('relay_message', { to: 'not-a-member', data: 'enc:AAAA' });
  check('unknown text recipient fails closed', !third.inbox.slice(beforeText[1]).some(m => m.event === 'relay_message'));
  await room.webSocketMessage(creator.server, chunk.buffer);
  check('binary hint is one-shot; legacy broadcast still reaches all peers', joiner.binary.length === beforeTarget[0] + 2 && third.binary.length === beforeTarget[1] + 1);
  room.frameBuckets.clear();
  const beforeBurst = joiner.binary.length;
  const burstStart = Date.now();
  const burstFrames = [new ArrayBuffer(61476), new ArrayBuffer(61476), new ArrayBuffer(8256)];
  for (let i = 0; i < 720; i++) {
    await creator.send('relay_binary_target', { to: SECOND_PID });
    await room.webSocketMessage(creator.server, burstFrames[i % 3]);
  }
  check('30 MiB relay burst: 720 hinted fragments pass within one quota window', Date.now() - burstStart < 10000 && joiner.binary.length === beforeBurst + 720, `${joiner.binary.length - beforeBurst}/720`);
  check('paired target hints do not double-charge binary quota', room.frameBuckets.get(creator.cid)?.binCount === 720);
  for (let i = 0; i < 80; i++) await creator.send('relay_binary_target', { to: SECOND_PID });
  check('unpaired target hint flood is still metered', room.frameBuckets.get(creator.cid)?.binCount === 799);
  const creatorAtt = creator.server.deserializeAttachment();
  creator.server.serializeAttachment({ cid: creatorAtt.cid, pid: creatorAtt.pid });
  room.frameBuckets.clear();
  // A FORGED roster claim — reusing another device's pid — is just a seat
  // reclaim (the room secret gates every action): the roster must not grow.
  const fourth = await connect(room, roomId);
  const fourthRes = await fourth.send('join_with_code', { code, pid: 'pid-third-device-00000000' });
  check('reused pid reclaims the seat (roster stays 3)', fourthRes.success === true && (ctx.storage.map.get('room')?.participants?.length ?? 0) === 3);
  third.close();
  fourth.close();

  // wrong code → INVALID_CODE; then brute-force → RATE_LIMITED
  const wrongCode = await connect(room, roomId);
  const bad = await wrongCode.send('join_with_code', { code: '000000' });
  check('wrong code → INVALID_CODE', bad.success === false && bad.code === 'INVALID_CODE', bad.error);
  let limited = null;
  for (let i = 0; i < 11; i++) {
    limited = await wrongCode.send('join_with_code', { code: '000000' });
  }
  check('brute-force limit → RATE_LIMITED', limited.success === false && limited.code === 'RATE_LIMITED', limited.error);
  wrongCode.close();

  // disconnect joiner → 60s disconnect grace: the seat is HELD (no scary
  // "disconnected" banner for a tab refresh or a network blip)
  const discPromise = creator.waitFor((m) => m.type === 'event' && m.event === 'peer_disconnected', 400);
  joiner.client.close(1000, 'test');
  await room.webSocketClose(joiner.server);
  const early = await discPromise;
  check('no immediate peer_disconnected during grace', !early);
  // TRANSFERRING is a transient relay-activity marker — any join/resume
  // recompute from the live roster lands back on CONNECTED.
  assertState(ctx, 'CONNECTED');

  // resume with the same pid within the grace window → seat reclaimed
  // silently (peer_recovered, not peer_joined)
  const preSt = ctx.storage.map.get('room');
  console.log('  [dbg] pre-resume: members', preSt.participants?.length, 'grace keys', preSt.grace ? Object.keys(preSt.grace).length : 0);
  const rejoiner = await connect(room, roomId, joinerCid);
  const resumed = await rejoiner.send('resume_room', { roomId, secret, pid: SECOND_PID });
  check('resume_room ack', resumed.success === true);
  const recovered = await creator.waitFor((m) => m.type === 'event' && m.event === 'peer_recovered');
  check('creator sees peer_recovered (stable participant id)', recovered?.peerId === SECOND_PID);
  assertState(ctx, 'CONNECTED');
  check('seat reclaimed by the same participant id', ctx.storage.map.get('room')?.participants?.some((p) => p.pid === SECOND_PID && p.cid === rejoiner.cid));
  // waitFor re-scans the whole inbox — the initial peer_joined is still in
  // it, so look only at messages received AFTER the peer_recovered event.
  const recoveredIdx = creator.inbox.findIndex((m) => m.type === 'event' && m.event === 'peer_recovered');
  const noJoinNoise = creator.inbox.slice(recoveredIdx + 1).find((m) => m.type === 'event' && m.event === 'peer_joined');
  check('recovery does not emit a redundant peer_joined', !noJoinNoise);

  // A device WITHOUT the room secret cannot enter — grace or not, the
  // secret is the credential (there is no seat to "steal": membership is
  // pid-keyed, and the roster guard is the only cap).
  const intruder = await connect(room, roomId);
  const intruderRes = await intruder.send('resume_room', { roomId, secret: 'WRONG-SECRET-WRONG-SECRET-1' });
  check('stranger cannot enter without the secret', intruderRes.success === false, intruderRes.error);
  intruder.close();

  // manual close → room_closed to both; storage cleared
  const closeA = creator.waitFor((m) => m.type === 'event' && m.event === 'room_closed');
  const closeB = rejoiner.waitFor((m) => m.type === 'event' && m.event === 'room_closed');
  await rejoiner.send('close_room');
  const [ca, cb] = [await closeA, await closeB];
  check('creator got room_closed', ca?.reason === 'manual_close');
  check('rejoiner got room_closed', cb?.reason === 'manual_close');
  check('storage cleared after close', ctx.storage.map.size === 0);

  // closed room rejects a fresh join
  const late = await connect(room, roomId);
  const lateRes = await late.send('join_with_code', { code });
  check('closed room rejects joins', lateRes.success === false, lateRes.error);
  late.close();
}

async function runInstantInvitation() {
  const invitation = makeInvitation();
  const ctx = new FakeCtx();
  let registered;
  const env = { REGISTRY: { idFromName: () => ({}), get: () => ({ fetch: async request => {
    registered = await request.json();
    return new Response(JSON.stringify({ ok: true }));
  } }) } };
  const room = new Room(ctx, env);
  const creator = await connect(room, invitation.roomId);
  const created = await creator.send('create_room', invitation);
  check('client invitation preserves room, credential and code anchor', created.success && created.roomId === invitation.roomId && created.secret === invitation.secret && created.createdAt === invitation.createdAt);
  check('invitation registers the same lookup credential and anchor', registered.roomId === invitation.roomId && registered.secret === invitation.secret && registered.createdAt === invitation.createdAt);
  const retried = await creator.send('create_room', invitation);
  check('lost-ack retry preserves the same participant, without a second seat', retried.success && retried.myParticipantId === invitation.pid && retried.roster.participants.length === 1);
  const intruder = await connect(room, invitation.roomId);
  const denied = await intruder.send('create_room', makeInvitation());
  check('another invitation cannot overwrite a registered room', !denied.success && denied.code === 'ROOM_EXISTS');
  const joiner = await connect(room, invitation.roomId);
  const joined = await joiner.send('join_with_code', { code: generateTOTP(invitation.secret, invitation.createdAt), pid: uuid() });
  check('the pre-rendered client code joins the registered Worker room', joined.success);
  const malformed = await connect(new Room(new FakeCtx(), makeEnv()), uuid());
  const fallback = await malformed.send('create_room', { secret: 'not-a-secret', createdAt: Date.now() + 600_000 });
  check('malformed credential and far-future clock use server values', fallback.success && /^[A-Z2-7]{26}$/.test(fallback.secret) && Math.abs(fallback.createdAt - Date.now()) < 1000);
  const fastInvitation = { ...makeInvitation(), createdAt: Date.now() + 290_000 };
  const skewedRoom = new Room(new FakeCtx(), makeEnv());
  const fastCreator = await connect(skewedRoom, fastInvitation.roomId);
  const fastCreated = await fastCreator.send('create_room', fastInvitation);
  check('a 290-second fast clock falls back inside the validation window', fastCreated.success && Math.abs(fastCreated.createdAt - Date.now()) < 1000);
  const fastJoiner = await connect(skewedRoom, fastInvitation.roomId);
  const initialCode = generateTOTP(fastInvitation.secret, Date.now()); // creator sees counter zero before acknowledgement
  check('the provisional initial code still joins with a fast creator clock', (await fastJoiner.send('join_with_code', { code: initialCode, pid: uuid() })).success);
  const nearFastInvitation = { ...makeInvitation(), createdAt: Date.now() + 100_000 };
  const nearFastRoom = new Room(new FakeCtx(), makeEnv());
  const nearFastCreator = await connect(nearFastRoom, nearFastInvitation.roomId);
  const nearFastCreated = await nearFastCreator.send('create_room', nearFastInvitation);
  check('a clock outside the ±1 validation window falls back to server time', nearFastCreated.success && Math.abs(nearFastCreated.createdAt - Date.now()) < 1000, `anchor delta ${nearFastCreated.createdAt - Date.now()}`);
}

async function runLinkJoinAuth() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'pid-creator-device-00000000' });
  const missing = await connect(room, roomId);
  const noSecret = await missing.send('join_with_link', { roomId, pid: 'pid-no-secret-device-000000' });
  check('link join without the secret is refused', noSecret.success === false && noSecret.code === 'INVALID_SESSION' && noSecret.secret === undefined, noSecret.code);
  const wrong = await connect(room, roomId);
  const badSecret = await wrong.send('join_with_link', { roomId, secret: 'A'.repeat(26), pid: 'pid-bad-secret-device-00000' });
  check('link join with a wrong secret is refused', badSecret.success === false && badSecret.code === 'INVALID_SESSION' && badSecret.secret === undefined, badSecret.code);
  check('refused link joins take no seat', ctx.storage.map.get('room')?.participants?.length === 1);
  const joiner = await connect(room, roomId);
  const joined = await joiner.send('join_with_link', { roomId, secret: created.secret, pid: 'pid-link-device-00000000000' });
  check('link join with the room secret is seated', joined.success === true && joined.roomId === roomId, joined.error);
  for (const peer of [creator, missing, wrong, joiner]) peer.close();
}

async function runRefreshCode() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room');
  const beforeAnchor = created.createdAt;

  const refreshed = await creator.send('refresh_code', { roomId, secret: created.secret });
  check('refresh_code ack', refreshed.success === true && typeof refreshed.createdAt === 'number');
  check('refresh_code re-anchors to a later time', refreshed.createdAt >= beforeAnchor);

  // The new anchor produces a fresh window; the OLD code is still accepted
  // within the ±1 validation grace, so a joiner mid-typing isn't cut off.
  const newCode = codeFor(created.secret, refreshed.createdAt);
  const joiner = await connect(room, roomId);
  const joined = await joiner.send('join_with_code', { code: newCode });
  check('fresh code joins after refresh_code', joined.success === true, joined.error);
  const oldCode = codeFor(created.secret, beforeAnchor);
  if (oldCode !== newCode) {
    const graceJoiner = await connect(room, roomId);
    const joinedOld = await graceJoiner.send('join_with_code', { code: oldCode });
    check('old code still joins within the ±1 grace window', joinedOld.success === true, joinedOld.error);
    graceJoiner.close();
  } else {
    check('old code still joins within the ±1 grace window', true, 'same TOTP window — value identical');
  }
  joiner.close();
  creator.close();
}

async function runLiveIdleExpiry() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room');
  const code = codeFor(created.secret, created.createdAt);
  const joiner = await connect(room, roomId);
  const joined = await joiner.send('join_with_code', { code });
  if (!joined.success) { check('expiry: join', false, joined.error); return; }
  assertState(ctx, 'CONNECTED');

  // Simulate the idle TTL elapsing, then fire the alarm on a fresh instance.
  ctx.storage.map.set('room', { ...ctx.storage.map.get('room'), lastActive: Date.now() - ROOM_TTL - 1000 });
  const closeA = creator.waitFor((m) => m.type === 'event' && m.event === 'room_closed');
  const closeB = joiner.waitFor((m) => m.type === 'event' && m.event === 'room_closed');
  const fresh = new Room(ctx, makeEnv());
  await fresh.alarm();
  const [ca, cb] = [await closeA, await closeB];
  check('live idle-timeout → room_closed(idle_timeout)', ca?.reason === 'idle_timeout' && cb?.reason === 'idle_timeout');
  check('expired room storage cleared', ctx.storage.map.size === 0);
}

async function runDisconnectedState() {
  const SECOND_PID = 'pid-second-device-00000000';
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const a = await connect(room, roomId);
  const created = await a.send('create_room', { pid: 'pid-creator-device-00000000' });
  const joiner = await connect(room, roomId);
  await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: SECOND_PID });
  assertState(ctx, 'CONNECTED');

  // Grace: a closed seat is HELD for 60s (tab refresh / network blip must not
  // look like a disconnect), so the state stays CONNECTED after each close.
  a.client.close(1000, 'test');
  await room.webSocketClose(a.server);
  assertState(ctx, 'CONNECTED');
  check('creator seat grace-held', (ctx.storage.map.get('room')?.grace?.['pid-creator-device-00000000'] ?? 0) > Date.now());
  joiner.client.close(1000, 'test');
  await room.webSocketClose(joiner.server);
  assertState(ctx, 'CONNECTED');

  // Expire both grace deadlines → alarm confirms the evictions.
  const st = ctx.storage.map.get('room');
  ctx.storage.map.set('room', { ...st, grace: Object.fromEntries(Object.entries(st.grace ?? {}).map(([k, v]) => [k, Date.now() - 10])) });
  const fresh = new Room(ctx, makeEnv());
  await fresh.alarm();
  assertState(ctx, 'DISCONNECTED');
  check('evicted seats cleared', (ctx.storage.map.get('room')?.participants?.length ?? 1) === 0 && !ctx.storage.map.get('room')?.grace);

  // Empty room expires via alarm (no peers to notify) once past its TTL.
  // A fresh instance reads the back-dated state from storage — the cached
  // `fresh` object still holds the pre-eviction room in memory.
  ctx.storage.map.set('room', { ...ctx.storage.map.get('room'), lastActive: Date.now() - ROOM_TTL - 1000 });
  const fresh2 = new Room(ctx, makeEnv());
  await fresh2.alarm();
  check('empty room storage cleared by alarm', ctx.storage.map.size === 0);
}

async function runGraceHeartbeat() {
  const ctx = new FakeCtx();
  const roomId = uuid();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  const survivor = await connect(room, roomId);
  await survivor.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'survivor' });
  creator.client.close();
  await room.webSocketClose(creator.server);
  const deadline = ctx.storage.map.get('room').grace['creator-device'];
  const now = Date.now;
  try {
    Date.now = () => deadline - 1000;
    await survivor.send('resume_room', { roomId, secret: created.secret, pid: 'survivor' });
    const alarm = await ctx.storage.getAlarm();
    check('heartbeat preserves pending disconnect grace alarm', Number.isFinite(deadline) && alarm !== null && alarm <= deadline);
    Date.now = () => deadline + 1;
    await room.alarm();
    check('departed device evicted at grace deadline after heartbeat', ctx.storage.map.get('room').participants.length === 1 && ctx.storage.map.get('room').participants[0].pid === 'survivor');
  } finally {
    Date.now = now;
  }
}

async function runGraceReclaim() {
  const ctx = new FakeCtx();
  const roomId = uuid();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  creator.client.close();
  await room.webSocketClose(creator.server);
  const deadline = ctx.storage.map.get('room').grace['creator-device'];
  const returning = await connect(room, roomId);
  check('grace reclaim uses a fresh cid', returning.cid !== creator.cid);
  const denied = await returning.send('resume_room', { roomId, secret: 'wrong-secret', pid: 'creator-device' });
  check('unauthorized resume preserves pending grace', !denied.success && ctx.storage.map.get('room').grace['creator-device'] === deadline);
  const resumed = await returning.send('resume_room', { roomId, secret: created.secret, pid: 'creator-device' });
  check('fresh cid resume cancels its seat grace', resumed.success && !ctx.storage.map.get('room').grace?.['creator-device']);
  const joiner = await connect(room, roomId);
  const joined = await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'next-device' });
  check('next device pairs within reclaimed creator grace', joined.success);
  const now = Date.now;
  try {
    Date.now = () => deadline + 1;
    await room.alarm();
    check('old grace alarm keeps both reclaimed seats', ctx.storage.map.get('room').participants.length === 2);
    check('old grace alarm emits no disconnect after reclaim', [returning, joiner].every(peer => !peer.inbox.some(m => m.event === 'peer_disconnected')));
    const data = await encryptText('after reclaimed grace', await generateKey(created.secret));
    for (const [sender, receiver] of [[returning, joiner], [joiner, returning]]) {
      const before = receiver.inbox.length;
      await sender.send('relay_message', { data });
      check('reclaimed seat relays ciphertext after old grace', receiver.inbox.slice(before).some(m => m.event === 'relay_message' && m.payload?.data === data));
    }
  } finally {
    Date.now = now;
    returning.close();
    joiner.close();
  }
}

async function runConnectionReclaims() {
  const ctx = new FakeCtx();
  const roomId = uuid();
  const room = new Room(ctx, makeEnv());
  let current = await connect(room, roomId);
  const created = await current.send('create_room', { pid: 'creator-device' });
  let resumed = true;
  for (let i = 0; i < 12; i++) {
    current.client.close();
    await room.webSocketClose(current.server);
    current = await connect(room, roomId);
    const result = await current.send('resume_room', { roomId, secret: created.secret, pid: 'creator-device' });
    resumed &&= result.success === true;
  }
  check('twelve Worker fresh-cid reclaims succeed', resumed);
  check('Worker reclaim connection cache stays bounded', room.conns.size === 1);
  check('Worker reclaim durable connection records stay bounded', (await ctx.storage.list({ prefix: 'conn:' })).size === 1);
  current.close();
}

// Stay Connected: room-wide promise flips, BOTH peers get the echo, the
// state persists, and a non-member cannot flip someone else's room.
async function runStayConnected() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  await creator.send('create_room');
  const secret = ctx.storage.map.get('room').secret;
  const joiner = await connect(room, roomId);
  const codeRes = await creator.send('refresh_code', { roomId, secret });
  const code = codeFor(secret, ctx.storage.map.get('room').codeAnchor);
  const joined = await joiner.send('join_with_code', { code });
  check('stay: joiner seated', joined.success === true);

  const echoC = creator.waitFor((m) => m.type === 'event' && m.event === 'stay_connected_state');
  const echoJ = joiner.waitFor((m) => m.type === 'event' && m.event === 'stay_connected_state');
  const ack = await joiner.send('stay_connected_enable');
  const [ec, ej] = [await echoC, await echoJ];
  check('stay: enable acked', ack.success === true && ack.enabled === true, JSON.stringify(ack));
  check('stay: creator echoed enabled', ec?.enabled === true);
  check('stay: joiner echoed enabled', ej?.enabled === true);
  check('stay: persisted on room state', ctx.storage.map.get('room')?.stayConnected === true);

  const offC = creator.waitFor((m) => m.type === 'event' && m.event === 'stay_connected_state' && m.payload?.enabled === false);
  await joiner.send('stay_connected_disable');
  check('stay: disable echoed', (await offC)?.enabled === false);
  check('stay: disabled persisted', ctx.storage.map.get('room')?.stayConnected === false);

  // A socket that never joined cannot flip the room's promise.
  const stranger = await connect(room, roomId);
  const denied = await stranger.send('stay_connected_enable');
  check('stay: non-member rejected', denied.success === false, denied.error);
  stranger.close();
  creator.close();
  joiner.close();
}

// Stay Connected must outlive BOTH devices going away — that is the promise's
// entire point. The empty room keeps accepting a remembered member (or a
// fresh device holding the secret when no snapshot exists), never a stranger;
// only a member can close it in that phase.
async function runStayEmptySurvival() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room');
  const secret = created.secret;
  const joiner = await connect(room, roomId);
  const codeRes = await creator.send('refresh_code', { roomId, secret });
  const code = codeFor(secret, ctx.storage.map.get('room').codeAnchor);
  const joined = await joiner.send('join_with_code', { code });
  check('stay-empty: joiner seated', joined.success === true);
  await joiner.send('stay_connected_enable');

  // Both devices go away (the exact "closed both tabs" case).
  creator.close();
  joiner.close();
  await sleep(50);
  check('stay-empty: room survives both tabs closing', ctx.storage.map.get('room') != null);

  // A stranger (no secret knowledge, fresh cid) must NOT get the empty seat.
  const stranger = await connect(room, roomId);
  const strangerJoin = await stranger.send('resume_room', { roomId, secret: 'wrong-secret-xxxxxxxxxxxxxxx' });
  check('stay-empty: stranger rejected with bad secret', strangerJoin.success === false, strangerJoin.error);
  stranger.close();

  // The creator returns with the right secret — recognized via the persisted
  // membership snapshot even though its seat was freed.
  const returning = await connect(room, roomId);
  const resumed = await returning.send('resume_room', { roomId, secret });
  check('stay-empty: member re-enters empty room', resumed.success === true, resumed.error || '');
  check('stay-empty: promise still on', resumed.stayConnected === true);

  // A socket that never joined (fresh cid, no seat, no membership) cannot
  // close someone else's promise room even by sending close_room directly.
  const outside = await connect(room, roomId);
  await outside.send('close_room');
  check('stay-empty: outsider close did not destroy room', ctx.storage.map.get('room') != null);
  outside.close();

  // The member who IS part of the room can end it for everyone.
  await returning.send('close_room');
  check('stay-empty: member close ends the room', ctx.storage.map.get('room') == null);
  returning.close();
}

// Regression for the real return-later failure shape: two devices rarely
// close in the same millisecond, so their disconnect-grace deadlines are
// staggered. Finalizing the FIRST seat must not destroy the room while the
// second seat is still inside grace; only the last eviction may enter the
// empty-room phase. The browser continuity gate proved this red end-to-end.
async function runStayStaggeredGraceSurvival() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  const secret = created.secret;
  const joiner = await connect(room, roomId);
  const code = codeFor(secret, ctx.storage.map.get('room').codeAnchor);
  await joiner.send('join_with_code', { code, pid: 'joiner-device' });
  await joiner.send('stay_connected_enable');

  creator.client.close();
  await room.webSocketClose(creator.server);
  joiner.client.close();
  await room.webSocketClose(joiner.server);

  const st = ctx.storage.map.get('room');
  const joinerDeadline = Date.now() + 60_000;
  ctx.storage.map.set('room', {
    ...st,
    grace: { 'creator-device': Date.now() - 10, 'joiner-device': joinerDeadline },
  });
  await new Room(ctx, makeEnv()).alarm();
  const afterFirst = ctx.storage.map.get('room');
  check('stay-staggered: first grace eviction does not destroy the room', afterFirst != null);
  check('stay-staggered: later seat survives inside its grace', afterFirst?.participants?.length === 1 && afterFirst.participants[0].pid === 'joiner-device');
  const nextAlarm = await ctx.storage.getAlarm();
  check('stay-staggered: next grace deadline stays armed', typeof nextAlarm === 'number' && nextAlarm <= joinerDeadline);

  if (afterFirst) {
    ctx.storage.map.set('room', {
      ...afterFirst,
      grace: { 'joiner-device': Date.now() - 10 },
    });
    await new Room(ctx, makeEnv()).alarm();
    const empty = ctx.storage.map.get('room');
    check('stay-staggered: final eviction enters the empty stay phase', empty != null && empty.participants.length === 0 && typeof empty.stayExpiresAt === 'number');
    const postEviction = new Room(ctx, makeEnv());
    const returning = await connect(postEviction, roomId);
    const resumed = await returning.send('resume_room', { roomId, secret, pid: 'creator-device' });
    check('stay-staggered: remembered member re-enters after real eviction', resumed.success === true, resumed.error || '');
    check('stay-staggered: server Stay truth survives re-entry', resumed.stayConnected === true);
    returning.close();
  }
}

// The staggered-grace invariant is not Stay-specific. An ordinary room also
// has to survive the first eviction while the second seat is still inside
// grace; after the LAST eviction it becomes the normal rejoinable tombstone.
async function runOrdinaryStaggeredGraceSurvival() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  const secret = created.secret;
  const joiner = await connect(room, roomId);
  const code = codeFor(secret, ctx.storage.map.get('room').codeAnchor);
  await joiner.send('join_with_code', { code, pid: 'joiner-device' });

  creator.client.close();
  await room.webSocketClose(creator.server);
  joiner.client.close();
  await room.webSocketClose(joiner.server);
  const st = ctx.storage.map.get('room');
  ctx.storage.map.set('room', {
    ...st,
    grace: { 'creator-device': Date.now() - 10, 'joiner-device': Date.now() + 60_000 },
  });
  await new Room(ctx, makeEnv()).alarm();
  const afterFirst = ctx.storage.map.get('room');
  check('ordinary-staggered: first grace eviction does not destroy the room', afterFirst != null);
  check('ordinary-staggered: later ordinary seat survives inside grace', afterFirst?.participants?.length === 1 && afterFirst.participants[0].pid === 'joiner-device');
  if (!afterFirst) return;
  ctx.storage.map.set('room', { ...afterFirst, grace: { 'joiner-device': Date.now() - 10 } });
  await new Room(ctx, makeEnv()).alarm();
  const empty = ctx.storage.map.get('room');
  check('ordinary-staggered: final eviction leaves a rejoinable tombstone', empty != null && empty.participants.length === 0 && empty.stayExpiresAt === undefined);
  const postEviction = new Room(ctx, makeEnv());
  const returning = await connect(postEviction, roomId);
  const resumed = await returning.send('resume_room', { roomId, secret, pid: 'creator-device' });
  check('ordinary-staggered: member re-enters the ordinary tombstone', resumed.success === true, resumed.error || '');
  check('ordinary-staggered: ordinary re-entry stays ordinary', resumed.stayConnected === false);
  returning.close();
}

// Regression for the red-team heatmap high finding "Stay Connected empty
// rooms never actually expire": the empty-stay alarm used to recompute
// `now + STAY_EMPTY_MS` on every fire, so the 30-day cap slid forward
// forever. The deadline must now be set once, survive intermediate alarms
// unchanged, destroy the room when reached, and clear when a member rejoins.
async function runStayEmptyExpiry() {
  const STAY_EMPTY_MS = 30 * 24 * 60 * 60 * 1000;
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room');
  const secret = created.secret;
  const joiner = await connect(room, roomId);
  const code = codeFor(secret, ctx.storage.map.get('room').codeAnchor);
  await joiner.send('join_with_code', { code });
  await joiner.send('stay_connected_enable');

  // Both devices go away; back-date grace so the alarm evicts both seats.
  creator.close();
  joiner.close();
  await sleep(50);
  const st1 = ctx.storage.map.get('room');
  ctx.storage.map.set('room', { ...st1, grace: Object.fromEntries(Object.entries(st1.grace ?? {}).map(([k, v]) => [k, Date.now() - 10])) });
  const fresh = new Room(ctx, makeEnv());
  await fresh.alarm();
  const afterFirst = ctx.storage.map.get('room');
  check('stay-expiry: room survives first empty alarm', afterFirst != null);
  check('stay-expiry: absolute deadline persisted once', typeof afterFirst?.stayExpiresAt === 'number' && afterFirst.stayExpiresAt > Date.now());
  const firstDeadline = afterFirst?.stayExpiresAt;

  // Second and third alarms must NOT move the deadline — this was the bug.
  await new Room(ctx, makeEnv()).alarm();
  await new Room(ctx, makeEnv()).alarm();
  const afterMore = ctx.storage.map.get('room');
  check('stay-expiry: repeated alarms never extend the deadline', afterMore?.stayExpiresAt === firstDeadline);

  // A remembered member re-entering before the deadline clears the countdown.
  const returning = await connect(room, roomId);
  const resumed = await returning.send('resume_room', { roomId, secret });
  check('stay-expiry: member re-enters before deadline', resumed.success === true, resumed.error || '');
  check('stay-expiry: rejoin clears the deadline', ctx.storage.map.get('room')?.stayExpiresAt === undefined);
  returning.close();
  await sleep(50);

  // Empty again (grace back-dated): a FRESH deadline is earned, not the old one.
  const st2 = ctx.storage.map.get('room');
  ctx.storage.map.set('room', { ...st2, grace: Object.fromEntries(Object.entries(st2.grace ?? {}).map(([k, v]) => [k, Date.now() - 10])) });
  await new Room(ctx, makeEnv()).alarm();
  const secondDeadline = ctx.storage.map.get('room')?.stayExpiresAt;
  check('stay-expiry: fresh empty period earns a fresh deadline', typeof secondDeadline === 'number' && secondDeadline > Date.now() + STAY_EMPTY_MS - 60_000);

  // Past the deadline the room is actually destroyed — no more renewal loop.
  const st3 = ctx.storage.map.get('room');
  ctx.storage.map.set('room', { ...st3, stayExpiresAt: Date.now() - 1000 });
  await new Room(ctx, makeEnv()).alarm();
  check('stay-expiry: room destroyed once the deadline passes', ctx.storage.map.size === 0);
}

// Regression for the "rejoin doesn't always work" bug: a device whose
// connection id CHANGED (every real reconnect after the old socket dies)
// must be able to re-enter a room it holds the secret for — stay promise or
// not. The 128-bit secret is the room's credential; the old snapshot gate
// wrongly demanded a remembered cid and answered ROOM_FULL instead.
async function runFreshCidRejoin() {
  // Non-stay room: creator seats, both sockets die (seats freed), a brand-new
  // cid presents the correct secret — must be let back in, not ROOM_FULL.
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room');
  const secret = created.secret;
  creator.close();
  await sleep(50);
  check('rejoin: room survives creator leaving', ctx.storage.map.get('room') != null);
  const fresh = await connect(room, roomId);
  const resumed = await fresh.send('resume_room', { roomId, secret });
  check('rejoin: fresh cid + correct secret enters empty room', resumed.success === true, resumed.error || '');
  check('rejoin: room seated again', (ctx.storage.map.get('room')?.participants?.length ?? 0) >= 1);
  // ...and the security half: a WRONG secret still gets nothing.
  const intruder = await connect(room, roomId);
  const denied = await intruder.send('resume_room', { roomId, secret: 'WRONG-SECRET-WRONG-SECRET-1' });
  check('rejoin: wrong secret still rejected', denied.success === false, denied.error);
  intruder.close();
  await fresh.send('close_room');
  fresh.close();
}

async function runPush() {
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room');
  const secret = created.secret;

  // Unauthenticated / wrong-secret push → 401.
  const noAuth = await room.fetch(new Request('http://x/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roomId, text: 'hi' }) }));
  check('push without secret → 401', noAuth.status === 401);
  const badAuth = await room.fetch(new Request('http://x/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer WRONG' },
    body: JSON.stringify({ roomId, text: 'hi' }),
  }));
  check('push with wrong secret → 401', badAuth.status === 401);

  // Text push → creator receives push_message(kind=text).
  const textPromise = creator.waitFor((m) => m.type === 'event' && m.event === 'push_message');
  const textRes = await room.fetch(new Request('http://x/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify({ roomId, text: 'Hello from an agent' }),
  }));
  check('text push → 200', textRes.status === 200);
  const textMsg = await textPromise;
  check('creator receives push_message text', textMsg?.kind === 'text' && textMsg?.text === 'Hello from an agent', textMsg?.text);

  // File push (multi-chunk) → creator receives every chunk intact, in order.
  const fileBytes = Buffer.from('\x00\x01 payload '.repeat(50) + '\xff\xfe', 'utf8'); // ~700 bytes → 1 chunk
  const big = Buffer.alloc(90 * 1024, 7); // 90KB → 2 chunks (45KB each)
  big.set(fileBytes, 0);
  const b64 = big.toString('base64');
  const chunkPromise = creator.waitFor((m) => m.type === 'event' && m.event === 'push_message' && m.payload?.kind === 'file' && m.payload?.chunkIndex === 1, 6000);
  const fileRes = await room.fetch(new Request('http://x/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify({ roomId, name: 'payload.bin', mimeType: 'application/octet-stream', dataBase64: b64 }),
  }));
  check('file push → 200', fileRes.status === 200);
  const lastChunk = await chunkPromise;
  check('file push chunked (2 chunks)', lastChunk?.chunkCount === 2, `count ${lastChunk?.chunkCount}`);
  const fileEvents = creator.inbox.filter((m) => m.type === 'event' && m.event === 'push_message' && m.payload?.kind === 'file' && m.payload?.id === lastChunk?.id);
  const joined = Buffer.concat(fileEvents.map((e) => Buffer.from(e.payload.dataBase64, 'base64')));
  check('file push reassembles byte-identical', joined.length === big.length && joined.equals(big), `${joined.length} bytes`);

  // Push to a closed/missing room → 404.
  const gone = await room.fetch(new Request('http://x/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify({ roomId, text: 'hi' }),
  }));
  await creator.send('close_room');
  const afterClose = await room.fetch(new Request('http://x/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify({ roomId, text: 'hi' }),
  }));
  check('push before close ok, after close → 404', gone.status === 200 && afterClose.status === 404);
  creator.close();
}

async function runGaplessRelay() {
  // ── the gapless relay: nothing sent while a device is away is lost ──────
  {
    const ctx = new FakeCtx();
    const roomId = uuid();
    const room = new Room(ctx, makeEnv());
    const creator = await connect(room, roomId);
    const created = await creator.send('create_room', { pid: 'creator-device' });
    const joiner = await connect(room, roomId);
    await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'joiner-device' });

    // 1. live frames carry monotonic sequence numbers and store nothing.
    for (const data of ['enc:QQ==', 'enc:Qg==', 'enc:Qw==']) {
      await creator.send('relay_message', { data });
    }
    const liveFrames = joiner.inbox.filter(m => m.event === 'relay_message');
    check('live relay frames carry sequence numbers', liveFrames.length >= 3 && liveFrames.every(m => typeof m.payload?.s === 'number'));
    const seqs = liveFrames.map(m => m.payload.s);
    check('live sequences are monotonic', seqs.every((v, i) => i === 0 || v > seqs[i - 1]), seqs.join(','));
    const storedWhileLive = [...ctx.storage.map.keys()].filter(k => k.startsWith('gap:'));
    check('nothing is stored while every socket is live', storedWhileLive.length === 0, `${storedWhileLive.length} keys`);

    // 2. the joiner drops away; frames sent meanwhile wait for its return.
    joiner.client.close();
    await room.webSocketClose(joiner.server);
    for (const data of ['enc:RA==', 'enc:Rg==', 'enc:Rw==']) {
      await creator.send('relay_message', { data });
    }
    check('frames for an away device are held', gapMailboxSeqs(ctx, 'joiner-device').length === 3, `${gapMailboxSeqs(ctx, 'joiner-device').length} held`);

    const returning = await connect(room, roomId);
    const resumed = await returning.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    check('returning device resumes', resumed.success === true);
    const flushed = returning.inbox.filter(m => m.event === 'relay_message');
    check('held frames arrive on return', flushed.length === 3, `${flushed.length} arrived`);
    check('held frames arrive in order', flushed.length === 3 && flushed.every((m, i) => i === 0 || m.payload.s > flushed[i - 1].payload.s), flushed.map(m => m.payload?.s).join(','));
    check('held frames arrive with their payloads intact', ['enc:RA==', 'enc:Rg==', 'enc:Rw=='].every(d => flushed.some(m => m.payload?.data === d)));
    const afterFlush = [...ctx.storage.map.keys()].filter(isGapStorageKey);
    check('the hold is empty after delivery', afterFlush.length === 0, `${afterFlush.length} keys left`);

    // 3. frames delivered live are NOT re-delivered after a resume (no dupes).
    const beforeLive = returning.inbox.filter(m => m.event === 'relay_message').length;
    await creator.send('relay_message', { data: 'enc:TA==' });
    check('live frame arrives once', returning.inbox.filter(m => m.event === 'relay_message' && m.payload?.data === 'enc:TA==').length === 1);
    returning.client.close();
    await room.webSocketClose(returning.server);
    const again = await connect(room, roomId);
    await again.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    const redelivered = again.inbox.filter(m => m.event === 'relay_message' && m.payload?.data === 'enc:TA==');
    check('a frame already received live is never repeated', redelivered.length === 0);
    check('nothing new was held for a clean close', [...ctx.storage.map.keys()].filter(k => k.startsWith('gap:joiner-device:')).length === 0);

    // 4. targeted frames wait for their addressee, not for everyone.
    again.client.close();
    await room.webSocketClose(again.server);
    await creator.send('relay_message', { to: 'joiner-device', data: 'enc:UA==' });
    check('targeted frame held for its away addressee', gapMailboxSeqs(ctx, 'joiner-device').length === 1);
    const returning2 = await connect(room, roomId);
    await returning2.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    check('targeted frame reaches its addressee on return', returning2.inbox.some(m => m.event === 'relay_message' && m.payload?.data === 'enc:UA=='));

    creator.close();
    returning2.close();
  }

  // 5. the cap: more than 200 held frames drops the oldest — and the
  //    surviving sequence numbers make the hole visible instead of silent.
  {
    const ctx = new FakeCtx();
    const roomId = uuid();
    const room = new Room(ctx, makeEnv());
    const creator = await connect(room, roomId);
    const created = await creator.send('create_room', { pid: 'creator-device' });
    const joiner = await connect(room, roomId);
    await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'joiner-device' });
    joiner.client.close();
    await room.webSocketClose(joiner.server);
    // 205 frames in a tight loop would trip the per-connection abuse bucket
    // (60 text frames / 10s) — which is correct behavior for a real flood.
    // Simulating 200ms between frames keeps the test inside the legitimate
    // rate a human conversation produces.
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      for (let i = 0; i < 205; i++) {
        fakeNow += 200;
        await creator.send('relay_message', { data: 'enc:' + Buffer.from([i & 0xff]).toString('base64') });
      }
    } finally {
      Date.now = realNow;
    }
    check('the hold caps at 200 frames', gapMailboxSeqs(ctx, 'joiner-device').length === 200, `${gapMailboxSeqs(ctx, 'joiner-device').length} held`);
    const canonicalHeld = [...ctx.storage.map.keys()].filter(k => k.startsWith('gapframe:'));
    check('the cap keeps exactly the surviving canonical payloads', canonicalHeld.length === 200, `frames=${canonicalHeld.length}`);
    const returning = await connect(room, roomId);
    await returning.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    const flushed = returning.inbox.filter(m => m.event === 'relay_message').map(m => m.payload.s).sort((a, b) => a - b);
    check('exactly the newest 200 frames survive', flushed.length === 200, `${flushed.length}`);
    check('the dropped oldest frames leave a visible hole (first surviving seq = 6)', flushed[0] === 6, `first=${flushed[0]}`);
    check('the surviving frames are contiguous after the hole', flushed.every((v, i) => i === 0 || v === flushed[i - 1] + 1));
    const residue = [...ctx.storage.map.keys()].filter(isGapStorageKey);
    check('a fully flushed capped mailbox leaves no gap storage behind', residue.length === 0, `${residue.length} keys left`);
    creator.close();
    returning.close();
  }

  // 6. rows written by the pre-canonical deploy remain deliverable: storage
  //    migration must never turn a room upgrade into silent message loss.
  {
    const ctx = new FakeCtx();
    const roomId = uuid();
    const room = new Room(ctx, makeEnv());
    const creator = await connect(room, roomId);
    const created = await creator.send('create_room', { pid: 'creator-device' });
    const joiner = await connect(room, roomId);
    await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'joiner-device' });
    joiner.client.close();
    await room.webSocketClose(joiner.server);
    for (let seq = 1; seq <= 150; seq++) {
      ctx.storage.map.set(`gap:joiner-device:${String(seq).padStart(12, '0')}`, { s: seq, from: 'creator-device', data: `enc:legacy-row-${seq}` });
    }
    const returning = await connect(room, roomId);
    await returning.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    check('legacy per-recipient rows still flush after the storage migration', returning.inbox.filter((m) => m.event === 'relay_message').length === 150);
    check('legacy rows are consumed after delivery beyond the 128-key storage batch limit', [...ctx.storage.map.keys()].filter((key) => key.startsWith('gap:joiner-device:')).length === 0);
    creator.close();
    returning.close();
  }

  // 7. deployment straddle: legacy rows and canonical rows can coexist for
  //    one recipient. Ordering is by sequence number across both formats.
  {
    const ctx = new FakeCtx();
    const roomId = uuid();
    const room = new Room(ctx, makeEnv());
    const creator = await connect(room, roomId);
    const created = await creator.send('create_room', { pid: 'creator-device' });
    const joiner = await connect(room, roomId);
    await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'joiner-device' });
    joiner.client.close();
    await room.webSocketClose(joiner.server);
    const roomRow = ctx.storage.map.get('room');
    roomRow.relaySeq = 2;
    ctx.storage.map.set('room', roomRow);
    ctx.storage.map.set('gap:joiner-device:000000000001', { s: 1, from: 'creator-device', data: 'enc:legacy-one' });
    ctx.storage.map.set('gap:joiner-device:000000000002', { s: 2, from: 'creator-device', data: 'enc:legacy-two' });
    await creator.send('relay_message', { data: 'enc:bW9kZXJuT25l' });
    await creator.send('relay_message', { data: 'enc:bW9kZXJuVHdv' });
    const returning = await connect(room, roomId);
    await returning.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    const payloads = returning.inbox.filter((m) => m.event === 'relay_message').map((m) => m.payload?.data);
    check('legacy and canonical frames flush in sequence order across formats', payloads.join('|') === 'enc:legacy-one|enc:legacy-two|enc:bW9kZXJuT25l|enc:bW9kZXJuVHdv', payloads.join('|'));
    check('mixed-format flush leaves no gap storage behind', [...ctx.storage.map.keys()].filter(isGapStorageKey).length === 0);
    creator.close();
    returning.close();
  }

  // 8. a store that commits while the flush is in flight must not fall into
  //    a now-open socket's blind spot: the same return visit keeps draining
  //    until the mailbox is genuinely quiet.
  {
    const ctx = new FakeCtx();
    const roomId = uuid();
    const room = new Room(ctx, makeEnv());
    const creator = await connect(room, roomId);
    const created = await creator.send('create_room', { pid: 'creator-device' });
    const joiner = await connect(room, roomId);
    await joiner.send('join_with_code', { code: codeFor(created.secret, created.createdAt), pid: 'joiner-device' });
    joiner.client.close();
    await room.webSocketClose(joiner.server);
    await creator.send('relay_message', { data: 'enc:Zmlyc3Q' });

    const realTransaction = ctx.storage.transaction.bind(ctx.storage);
    let injectedMidFlush = false;
    ctx.storage.transaction = async (fn) => {
      if (!injectedMidFlush) {
        injectedMidFlush = true;
        ctx.storage.map.set('gapframe:000000000002', { s: 2, from: 'creator-device', data: 'enc:c2Vjb25k' });
        ctx.storage.map.set('gapbox:joiner-device', { seqs: [1, 2] });
      }
      return realTransaction(fn);
    };
    const returning = await connect(room, roomId);
    await returning.send('resume_room', { roomId, secret: created.secret, pid: 'joiner-device' });
    const payloads = returning.inbox.filter((m) => m.event === 'relay_message').map((m) => m.payload?.data);
    check('a frame committed mid-flush is delivered on the same return', payloads.join('|') === 'enc:Zmlyc3Q|enc:c2Vjb25k', payloads.join('|'));
    check('a drained mid-flush mailbox leaves no gap storage behind', [...ctx.storage.map.keys()].filter(isGapStorageKey).length === 0);
    creator.close();
    returning.close();
  }
}

async function runStickyBinaryTargets() {
  // Binary fan-out must not need one targeting text frame per chunk. A new
  // client opts into sticky state explicitly; a legacy client's attachment
  // keeps the old one-shot semantics so mixed deploys never change routing.
  const ctx = new FakeCtx();
  const roomId = uuid();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  const code = codeFor(created.secret, created.createdAt);
  const first = await connect(room, roomId);
  await first.send('join_with_code', { code, pid: 'target-one' });
  const second = await connect(room, roomId);
  await second.send('join_with_code', { code, pid: 'target-two' });
  const hint = (to, sticky = false) => JSON.stringify({
    v: 1,
    event: 'relay_binary_target',
    payload: { to, ...(sticky ? { sticky: true } : {}) },
  });
  const binary = (byte) => new Uint8Array([byte]).buffer;
  const counts = () => [first.binary.length, second.binary.length];

  await room.webSocketMessage(creator.server, hint('target-one'));
  await room.webSocketMessage(creator.server, binary(1));
  const afterOneShot = creator.server.deserializeAttachment();
  check('legacy binary target state remains one-shot', afterOneShot?.relayTo === undefined && afterOneShot?.sticky === undefined && afterOneShot?.cid === creator.cid);

  await room.webSocketMessage(creator.server, hint('target-one', true));
  await room.webSocketMessage(creator.server, binary(2));
  check('sticky binary target state survives its first frame', creator.server.deserializeAttachment()?.relayTo === 'target-one');
  const beforeSticky = counts();
  await room.webSocketMessage(creator.server, binary(3));
  await sleep(25);
  const afterSticky = counts();
  check('sticky binary target routes repeated frames without another hint', afterSticky[0] === beforeSticky[0] + 1 && afterSticky[1] === beforeSticky[1], JSON.stringify({ beforeSticky, afterSticky }));

  await room.webSocketMessage(creator.server, hint('target-two', true));
  await room.webSocketMessage(creator.server, binary(4));
  await sleep(25);
  const afterSwitch = counts();
  check('sticky binary target switches only when a new hint arrives', afterSwitch[0] === afterSticky[0] && afterSwitch[1] === afterSticky[1] + 1, JSON.stringify({ afterSticky, afterSwitch }));

  await room.webSocketMessage(creator.server, hint(null, true));
  await room.webSocketMessage(creator.server, binary(5));
  await sleep(25);
  const afterBroadcast = counts();
  check('an explicit empty sticky target broadcasts again', afterBroadcast[0] === afterSwitch[0] + 1 && afterBroadcast[1] === afterSwitch[1] + 1, JSON.stringify({ afterSwitch, afterBroadcast }));

  await room.webSocketMessage(creator.server, hint('missing-participant', true));
  await room.webSocketMessage(creator.server, binary(6));
  await sleep(25);
  const afterMissing = counts();
  check('sticky binary targeting still drops frames for unknown recipients', afterMissing[0] === afterBroadcast[0] && afterMissing[1] === afterBroadcast[1], JSON.stringify({ afterBroadcast, afterMissing }));

  await room.webSocketMessage(creator.server, hint('x'.repeat(2048), true));
  const oversizedAttachment = creator.server.deserializeAttachment();
  check('oversized binary target state stays bounded', typeof oversizedAttachment?.relayTo === 'string' && oversizedAttachment.relayTo.length <= 64, JSON.stringify({ length: oversizedAttachment?.relayTo?.length }));
  await room.webSocketMessage(creator.server, binary(7));
  await sleep(25);
  const afterOversized = counts();
  check('oversized sticky binary targets drop instead of broadcasting', afterOversized[0] === afterMissing[0] && afterOversized[1] === afterMissing[1], JSON.stringify({ afterMissing, afterOversized }));
  creator.close();
  first.close();
  second.close();
}

async function runServerIssuedSocketIdentity() {
  // ── Finding #10: server-issued socket identities & seat binding ─────────
  const ctx = new FakeCtx();
  const env = makeEnv();
  const roomId = uuid();
  const room = new Room(ctx, env);

  // 1. Worker /ws route accepts handshakes without ?cid= and ignores any
  //    client-supplied ?cid= query parameter.
  const routeEnv = {
    ...env,
    ROOMS: {
      idFromName: (name) => ({ toString: () => name }),
      get: () => ({ fetch: (req) => room.fetch(req) }),
    },
  };
  const noCidRes = await worker.fetch(new Request(`https://sharetext-signaling.example/ws?room=${roomId}`, {
    headers: { Upgrade: 'websocket', Origin: 'https://sharetexts.online' },
  }), routeEnv);
  check('/ws accepts WebSocket handshake without client cid', noCidRes.status === 101);
  const noCidServer = lastPair.server;
  const noCidAtt = noCidServer.deserializeAttachment();
  check('server issues UUID cid tag and unseated attachment on accept',
    typeof noCidAtt?.cid === 'string' && noCidAtt.pid === null && ctx.getTags(noCidServer)[0] === noCidAtt.cid);
  noCidServer.close(1000, 'test');
  await room.webSocketClose(noCidServer);

  // Create room and join a second member.
  const creatorPid = 'pid-socket-bind-creator-0001';
  const joinerPid = 'pid-socket-bind-joiner-0002';
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { roomId, pid: creatorPid });
  check('seat-binding room created', created.success === true);
  const secret = created.secret;
  const code = codeFor(secret, created.createdAt);

  const joiner = await connect(room, roomId);
  const joined = await joiner.send('join_with_code', { code, pid: joinerPid });
  check('seat-binding joiner seated', joined.success === true);

  // 2. Client-supplied ?cid= matching creator's real cid MUST be ignored.
  const spoof = await connect(room, roomId, creator.cid);
  check('client-supplied ?cid= is ignored; server issues distinct cid',
    typeof spoof.cid === 'string' && spoof.cid !== creator.cid && ctx.getTags(spoof.server)[0] === spoof.cid);
  check('unauthenticated socket has null pid attachment', spoof.server.deserializeAttachment()?.pid === null);

  const beforeSpoofText = joiner.inbox.length;
  const beforeSpoofBin = joiner.binary.length;
  await spoof.send('relay_message', { data: 'enc:AAAA' });
  await room.webSocketMessage(spoof.server, new Uint8Array([9, 9, 9]).buffer);
  await spoof.send('signal', { to: joinerPid, signal: { type: 'offer', sdp: 'v=0 spoof' } });
  await spoof.send('key_wrap', { wrap: { toPid: joinerPid, fromPid: creatorPid, ecdhPub: 'AA', iv: 'AA', ct: 'AA' } });
  const spoofStay = await spoof.send('stay_connected_enable');
  await spoof.send('close_room');
  await sleep(30);
  check('spoofed ?cid= socket cannot inject text relay or signals',
    joiner.inbox.slice(beforeSpoofText).length === 0);
  check('spoofed ?cid= socket cannot inject binary relay',
    joiner.binary.length === beforeSpoofBin);
  check('spoofed ?cid= socket cannot enable stay_connected',
    spoofStay.success === false && spoofStay.code === 'NOT_A_MEMBER');
  check('spoofed ?cid= socket cannot close room',
    ctx.storage.map.get('room')?.roomId === roomId);

  // Closing the spoofed socket must not disturb creator's seat or trigger grace.
  spoof.client.close(1000, 'test');
  await room.webSocketClose(spoof.server);
  check('closing spoofed socket does not put creator into grace',
    !ctx.storage.map.get('room')?.grace?.[creatorPid]);

  // 3. Duplicate DO tag defense-in-depth: even if another socket carries the
  //    same tag as creator without a matching bound seat attachment, it fails
  //    closed for inbound auth, outbound delivery, and disconnect handling.
  const dupPair = new WebSocketPair();
  const [dupClient, dupServer] = Object.values(dupPair);
  const dupInbox = [];
  dupClient.onmessage = (ev) => { if (typeof ev.data === 'string') dupInbox.push(JSON.parse(ev.data)); };
  ctx.acceptWebSocket(dupServer, [creator.cid]);
  dupServer.serializeAttachment({ cid: creator.cid, pid: null });

  const beforeDupJoinerText = joiner.inbox.length;
  const beforeDupJoinerBin = joiner.binary.length;
  await room.webSocketMessage(dupServer, JSON.stringify({ v: 1, id: 'dup1', event: 'relay_message', payload: { data: 'enc:BBBB' } }));
  await room.webSocketMessage(dupServer, new Uint8Array([7, 7]).buffer);
  await room.webSocketMessage(dupServer, JSON.stringify({ v: 1, id: 'dup2', event: 'close_room' }));
  await sleep(20);
  check('duplicate-tagged socket with pid:null cannot relay text or close room',
    joiner.inbox.slice(beforeDupJoinerText).length === 0 && ctx.storage.map.get('room')?.roomId === roomId);
  check('duplicate-tagged socket with pid:null cannot relay binary',
    joiner.binary.length === beforeDupJoinerBin);

  // Outbound relay from joiner to creator must reach ONLY creator, never dupClient.
  const beforeCreatorInbox = creator.inbox.length;
  await joiner.send('relay_message', { to: creatorPid, data: 'enc:CCCC' });
  await sleep(20);
  check('outbound relay routes only to bound creator socket, not duplicate-tagged impostor',
    creator.inbox.slice(beforeCreatorInbox).some((m) => m.event === 'relay_message' && m.payload?.data === 'enc:CCCC') && dupInbox.length === 0);

  // Closing the duplicate-tagged impostor must NOT drop creator's conn or put creator into grace.
  dupClient.close(1000, 'test');
  await room.webSocketClose(dupServer);
  check('closing duplicate-tagged impostor leaves creator seat and conn intact',
    !ctx.storage.map.get('room')?.grace?.[creatorPid] && ctx.storage.map.has('conn:' + creator.cid));

  // 4. Overlapping old/new sockets: joiner opens a replacement socket while
  //    the old socket is still OPEN. Only a valid resume grant transfers the
  //    seat, and the old socket is immediately revoked.
  const joinerNew = await connect(room, roomId);
  const badResume = await joinerNew.send('resume_room', { roomId, secret: 'WRONG-SECRET-WRONG-SECRET-1', pid: joinerPid });
  check('overlapping new socket rejected with invalid resume grant', badResume.success === false);

  const beforeUnresumed = creator.inbox.length;
  await joinerNew.send('relay_message', { data: 'enc:DDDD' });
  await sleep(20);
  check('unresumed overlapping socket cannot relay',
    creator.inbox.slice(beforeUnresumed).length === 0);

  const goodResume = await joinerNew.send('resume_room', { roomId, secret, pid: joinerPid, reconnect: true });
  check('overlapping new socket reclaims seat with valid resume grant',
    goodResume.success === true && joinerNew.server.deserializeAttachment()?.pid === joinerPid);
  check('old overlapping socket attachment is immediately revoked',
    joiner.server.deserializeAttachment()?.pid === null);

  // Old socket can no longer send text, binary, or close_room.
  const beforeOldSendText = creator.inbox.length;
  const beforeOldSendBin = creator.binary.length;
  await joiner.send('relay_message', { data: 'enc:EEEE' });
  await room.webSocketMessage(joiner.server, new Uint8Array([4, 2]).buffer);
  await joiner.send('close_room');
  await sleep(20);
  check('revoked old socket cannot relay text or close room',
    creator.inbox.slice(beforeOldSendText).length === 0 && ctx.storage.map.get('room')?.roomId === roomId);
  check('revoked old socket cannot relay binary',
    creator.binary.length === beforeOldSendBin);

  // Inbound relays from creator go ONLY to joinerNew, never to still-open old joiner.
  const beforeNewText = joinerNew.inbox.length;
  const beforeOldRecvText = joiner.inbox.length;
  const beforeNewBin = joinerNew.binary.length;
  const beforeOldRecvBin = joiner.binary.length;
  await creator.send('relay_message', { data: 'enc:FFFF' });
  await room.webSocketMessage(creator.server, new Uint8Array([1, 2, 3, 4]).buffer);
  await sleep(20);
  check('inbound text and binary route only to resumed socket, not superseded open socket',
    joinerNew.inbox.slice(beforeNewText).some((m) => m.event === 'relay_message' && m.payload?.data === 'enc:FFFF')
    && joinerNew.binary.length === beforeNewBin + 1
    && joiner.inbox.slice(beforeOldRecvText).length === 0
    && joiner.binary.length === beforeOldRecvBin);

  // 5. Hibernation restore: fresh Room instance with empty in-memory caches.
  //    Keep an unauthenticated stranger and the revoked old socket open across wake.
  const stranger = await connect(room, roomId, joinerNew.cid);
  const woken = new Room(ctx, env);

  // Authorized sockets still work across hibernation wake (text + targeted binary).
  const beforeWakeText = joinerNew.inbox.length;
  const beforeWakeBin = joinerNew.binary.length;
  await woken.webSocketMessage(creator.server, JSON.stringify({ v: 1, id: 'wake1', event: 'relay_message', payload: { data: 'enc:GGGG' } }));
  await woken.webSocketMessage(creator.server, JSON.stringify({ v: 1, id: 'wake2', event: 'relay_binary_target', payload: { to: joinerPid } }));
  await woken.webSocketMessage(creator.server, new Uint8Array([5, 6, 7]).buffer);
  await sleep(20);
  check('hibernation restore preserves authorized text and targeted binary relay',
    joinerNew.inbox.slice(beforeWakeText).some((m) => m.event === 'relay_message' && m.payload?.data === 'enc:GGGG')
    && joinerNew.binary.length === beforeWakeBin + 1);
  check('hibernation restore keeps socket identity attachment after one-shot binary hint',
    creator.server.deserializeAttachment()?.cid === creator.cid && creator.server.deserializeAttachment()?.pid === creatorPid);

  // Unauthenticated stranger and revoked old socket remain blocked after wake.
  const beforeWakeHostileText = creator.inbox.length;
  const beforeWakeHostileBin = creator.binary.length;
  await woken.webSocketMessage(stranger.server, JSON.stringify({ v: 1, id: 'wake3', event: 'relay_message', payload: { data: 'enc:HHHH' } }));
  await woken.webSocketMessage(stranger.server, new Uint8Array([8, 8]).buffer);
  await woken.webSocketMessage(joiner.server, JSON.stringify({ v: 1, id: 'wake4', event: 'relay_message', payload: { data: 'enc:IIII' } }));
  await woken.webSocketMessage(joiner.server, new Uint8Array([9, 9]).buffer);
  await woken.webSocketMessage(stranger.server, JSON.stringify({ v: 1, id: 'wake5', event: 'close_room' }));
  await woken.webSocketMessage(joiner.server, JSON.stringify({ v: 1, id: 'wake6', event: 'close_room' }));
  await sleep(20);
  check('hibernation restore keeps unauthenticated and revoked sockets blocked',
    creator.inbox.slice(beforeWakeHostileText).length === 0
    && creator.binary.length === beforeWakeHostileBin
    && ctx.storage.map.get('room')?.roomId === roomId);

  // Closing the superseded old socket after hibernation wake does not put joinerPid into grace.
  joiner.client.close(1000, 'test');
  await woken.webSocketClose(joiner.server);
  check('closing superseded old socket after hibernation wake does not disturb active seat',
    !ctx.storage.map.get('room')?.grace?.[joinerPid]);

  stranger.close();
  creator.close();
  joinerNew.close();
}

async function runGapFanoutStorage() {
  // ── abuse economics: fan-out must not photocopy the ciphertext ──────────
  // Red-team proof: 63 away recipients turned one 512 KiB relay frame into
  // 63 stored copies. The product behavior is store-and-forward for every
  // away recipient; the storage behavior must be one canonical ciphertext
  // plus tiny per-recipient sequence indexes.
  const ctx = new FakeCtx();
  const roomId = uuid();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  const code = codeFor(created.secret, created.createdAt);
  const first = await connect(room, roomId);
  await first.send('join_with_code', { code, pid: 'away-device-one' });
  const second = await connect(room, roomId);
  await second.send('join_with_code', { code, pid: 'away-device-two' });
  first.client.close();
  await room.webSocketClose(first.server);
  second.client.close();
  await room.webSocketClose(second.server);

  const payload = 'enc:' + 'A'.repeat(32 * 1024);
  const realPut = ctx.storage.put.bind(ctx.storage);
  let canonicalWriteBytes = 0;
  ctx.storage.put = async (key, value) => {
    if (key.startsWith('gapframe:')) canonicalWriteBytes += (JSON.stringify(value) ?? '').length;
    return realPut(key, value);
  };
  await creator.send('relay_message', { data: payload });
  const afterStoreWriteBytes = canonicalWriteBytes;
  const gapEntries = [...ctx.storage.map.entries()].filter(([key]) => isGapStorageKey(key));
  const footprint = gapEntries.reduce((sum, [key, value]) => {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
    return sum + key.length + serialized.length;
  }, 0);
  check('fan-out stores one ciphertext copy, not one per away recipient', footprint < payload.length * 1.5, `${footprint} stored bytes for a ${payload.length}-byte frame`);
  check('fan-out indexes do not multiply storage rows per frame', gapEntries.length <= 3, `${gapEntries.length} rows for one frame and two recipients`);

  const firstReturn = await connect(room, roomId);
  await firstReturn.send('resume_room', { roomId, secret: created.secret, pid: 'away-device-one' });
  check('first away recipient receives the shared frame intact', firstReturn.inbox.some((m) => m.event === 'relay_message' && m.payload?.data === payload));
  check('consuming one mailbox never rewrites the shared ciphertext', canonicalWriteBytes === afterStoreWriteBytes, `${afterStoreWriteBytes} → ${canonicalWriteBytes} canonical write bytes`);
  const secondReturn = await connect(room, roomId);
  await secondReturn.send('resume_room', { roomId, secret: created.secret, pid: 'away-device-two' });
  check('second away recipient receives the same frame intact exactly once', secondReturn.inbox.filter((m) => m.event === 'relay_message' && m.payload?.data === payload).length === 1);
  const leftBehind = [...ctx.storage.map.keys()].filter(isGapStorageKey);
  check('shared fan-out storage is empty after every recipient returns', leftBehind.length === 0, `${leftBehind.length} keys left`);
  creator.close();
  firstReturn.close();
  secondReturn.close();
}

async function runGapEvictionRejoin() {
  // Grace eviction removes the seat, not the device's entitlement to frames
  // already held for it: the product promise is that a device with the room
  // credential can rejoin and recover. The shared ciphertext must survive
  // until every owed recipient has consumed it.
  const ctx = new FakeCtx();
  const roomId = uuid();
  const room = new Room(ctx, makeEnv());
  const creator = await connect(room, roomId);
  const created = await creator.send('create_room', { pid: 'creator-device' });
  const code = codeFor(created.secret, created.createdAt);
  const evicted = await connect(room, roomId);
  await evicted.send('join_with_code', { code, pid: 'away-device-one' });
  const survivor = await connect(room, roomId);
  await survivor.send('join_with_code', { code, pid: 'away-device-two' });
  evicted.client.close();
  await room.webSocketClose(evicted.server);
  survivor.client.close();
  await room.webSocketClose(survivor.server);
  const payload = 'enc:' + 'B'.repeat(1024);
  await creator.send('relay_message', { data: payload });

  const roomRow = ctx.storage.map.get('room');
  roomRow.grace['away-device-one'] = Date.now() - 1;
  ctx.storage.map.set('room', roomRow);
  await room.alarm();

  check('grace eviction keeps the evicted device’s held frame for rejoin', gapMailboxSeqs(ctx, 'away-device-one').length === 1, `${gapMailboxSeqs(ctx, 'away-device-one').length} seqs held`);
  check('eviction preserves the other recipient’s reference to the shared frame', gapMailboxSeqs(ctx, 'away-device-two').length === 1 && [...ctx.storage.map.keys()].some((key) => key.startsWith('gapframe:')));
  const evictedReturn = await connect(room, roomId);
  await evictedReturn.send('resume_room', { roomId, secret: created.secret, pid: 'away-device-one' });
  check('evicted device rejoins and receives its held frame exactly once', evictedReturn.inbox.filter((m) => m.event === 'relay_message' && m.payload?.data === payload).length === 1);
  check('one rejoin does not consume the survivor’s shared frame', gapMailboxSeqs(ctx, 'away-device-two').length === 1 && [...ctx.storage.map.keys()].some((key) => key.startsWith('gapframe:')));
  const survivorReturn = await connect(room, roomId);
  await survivorReturn.send('resume_room', { roomId, secret: created.secret, pid: 'away-device-two' });
  check('surviving recipient receives the shared frame after the evicted device', survivorReturn.inbox.some((m) => m.event === 'relay_message' && m.payload?.data === payload));
  check('shared storage empties only after every owed recipient returns', [...ctx.storage.map.keys()].filter(isGapStorageKey).length === 0);
  creator.close();
  evictedReturn.close();
  survivorReturn.close();
}

const randomBase32Secret = () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return [...crypto.getRandomValues(new Uint8Array(26))].map((byte) => alphabet[byte % 32]).join('');
};

const registryTotp = (secret) => new OTPAuth.TOTP({ issuer: 'ShareText', label: 'Session', algorithm: 'SHA1', digits: 6, period: 90, secret });
const registryCodeAtStep = (secret, createdAt, at, step) => registryTotp(secret).generate({ timestamp: at - createdAt + step * 90_000 });
const registryCodesValidAt = (secret, createdAt, at) => {
  const codes = new Set();
  for (let step = -1; step <= 1; step++) codes.add(registryCodeAtStep(secret, createdAt, at, step));
  return codes;
};

async function runRegistry() {
  const ctx = new FakeCtx();
  const reg = new Registry(ctx, {});
  const roomId = uuid();
  const secret = 'AABBCCDDEEFFGGHHJJKKLLMMNNOOPPQQ';
  const createdAt = Date.now();
  await reg.fetch(new Request('http://x/register', { method: 'POST', body: JSON.stringify({ roomId, secret, createdAt, expiresAt: Date.now() + 3600e3 }) }));
  const code = codeFor(secret, createdAt);
  const ok = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code }) }));
  const found = await ok.json();
  check('registry lookup finds room by code', ok.status === 200 && found.roomId === roomId);
  const miss = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: '000000' }) }));
  check('registry rejects a wrong code', miss.status === 404);

  const infiniteExpiryId = uuid();
  const infiniteExpiry = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: `{"roomId":"${infiniteExpiryId}","secret":"${secret}","createdAt":${createdAt},"expiresAt":1e999}`,
  }));
  check('registry rejects a non-finite room expiry', infiniteExpiry.status === 400 && !ctx.storage.map.has(`room:${infiniteExpiryId}`));
  const infiniteAnchorId = uuid();
  const infiniteAnchor = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: `{"roomId":"${infiniteAnchorId}","secret":"${secret}","createdAt":1e999,"expiresAt":${createdAt + 3600e3}}`,
  }));
  check('registry rejects a non-finite TOTP anchor', infiniteAnchor.status === 400 && !ctx.storage.map.has(`room:${infiniteAnchorId}`));
  const unsafeExpiryId = uuid();
  const unsafeExpiry = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: `{"roomId":"${unsafeExpiryId}","secret":"${secret}","createdAt":${createdAt},"expiresAt":1e18}`,
  }));
  check('registry rejects an inexact room expiry', unsafeExpiry.status === 400 && !ctx.storage.map.has(`room:${unsafeExpiryId}`));
  const unsafeAnchorId = uuid();
  const unsafeAnchor = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: `{"roomId":"${unsafeAnchorId}","secret":"${secret}","createdAt":1e18,"expiresAt":${createdAt + 3600e3}}`,
  }));
  check('registry rejects an inexact TOTP anchor', unsafeAnchor.status === 400 && !ctx.storage.map.has(`room:${unsafeAnchorId}`));
  const badSecretId = uuid();
  const badSecret = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: JSON.stringify({ roomId: badSecretId, secret: '!!!!!!!!', createdAt, expiresAt: createdAt + 3600e3 }),
  }));
  check('registry rejects a secret that cannot feed HMAC', badSecret.status === 400 && !ctx.storage.map.has(`room:${badSecretId}`));

  // Stable short-code share links: /s/<8 chars> resolves to full credentials.
  const shortCode = roomId.replace(/-/g, '').slice(0, 8);
  const short = await reg.fetch(new Request('http://x/resolve-short', { method: 'POST', body: JSON.stringify({ code: shortCode }) }));
  const shortFound = await short.json();
  check('registry resolves a short share code to the room', short.status === 200 && shortFound.roomId === roomId && shortFound.secret === secret && shortFound.createdAt === createdAt);
  const v2RoomId = uuid();
  const v2Pairing = new OTPAuth.Secret({ size: 16 }).base32;
  const v2Register = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: JSON.stringify({ roomId: v2RoomId, secret: v2Pairing, credentialV: 2, createdAt, expiresAt: createdAt + 3600e3 }),
  }));
  check('registry accepts a v2 room registration using only the pairing seed', v2Register.status === 200);
  const v2Short = await reg.fetch(new Request('http://x/resolve-short', { method: 'POST', body: JSON.stringify({ code: v2RoomId.replace(/-/g, '').slice(0, 8) }) }));
  const v2ShortFound = await v2Short.json();
  check('registry v2 short links are discovery-only', v2Short.status === 200
    && v2ShortFound.roomId === v2RoomId
    && v2ShortFound.credentialVersion === 2
    && v2ShortFound.secret === undefined);

  const shortMiss = await reg.fetch(new Request('http://x/resolve-short', { method: 'POST', body: JSON.stringify({ code: 'deadbeef' }) }));
  check('registry rejects an unknown short code', shortMiss.status === 404);
  const shortBad = await reg.fetch(new Request('http://x/resolve-short', { method: 'POST', body: JSON.stringify({ code: 'not-a-code' }) }));
  check('registry rejects a malformed short code', shortBad.status === 404);
  const shortEnv = { REGISTRY: { idFromName: name => name, get: () => ({ fetch: request => reg.fetch(request) }) } };
  const resolve = (code, ip) => worker.fetch(new Request('https://worker.test/resolve-short', {
    method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify({ code }),
  }), shortEnv);
  const shortStatuses = [];
  let shortResult;
  for (let i = 0; i < 11; i++) {
    shortResult = await resolve(i % 2 ? shortCode.toUpperCase() : shortCode, '192.0.2.11');
    shortStatuses.push(shortResult.status);
  }
  check('short bearer code shares one caller quota across normalized spellings',
    shortStatuses.slice(0, -1).every(status => status === 200) && shortResult.status === 429 && !(await shortResult.json()).secret);
  const otherRecipient = await resolve(shortCode, '192.0.2.12');
  check('short bearer code still resolves for another caller', otherRecipient.status === 200 && (await otherRecipient.json()).secret === secret);

  // Edge-side abuse protection: the per-IP sliding window (lookup limit is
  // 20/60s in RATE_LIMITS) must 429 once exhausted and reset on the next
  // window. Shared networks aren't broken because real deployments always
  // present a client IP; unknown/absent IPs are deliberately not limited.
  let limited = false;
  for (let i = 0; i < 25; i++) {
    const r = await reg.fetch(new Request('http://x/rate-check', { method: 'POST', body: JSON.stringify({ ip: '203.0.113.7', scope: 'lookup' }) }));
    const out = await r.json();
    if (!out.ok) limited = true;
  }
  check('rate limit 429s after 20 lookups from one IP', limited);
  const fresh = await reg.fetch(new Request('http://x/rate-check', { method: 'POST', body: JSON.stringify({ ip: '203.0.113.8', scope: 'lookup' }) }));
  check('rate limit is per-IP (fresh IP allowed)', (await fresh.json()).ok === true);
  const unknown = await reg.fetch(new Request('http://x/rate-check', { method: 'POST', body: JSON.stringify({ ip: 'unknown', scope: 'lookup' }) }));
  check('rate limit skips unknown IPs (dev/test)', (await unknown.json()).ok === true);

  // Leases come out of the same counter: however they are split, one IP
  // never gets more than the limit per window.
  let granted = 0;
  for (let i = 0; i < 10; i++) {
    const r = await reg.fetch(new Request('http://x/rate-lease', { method: 'POST', body: JSON.stringify({ ip: '203.0.113.9', scope: 'lookup', want: 99 }) }));
    const out = await r.json();
    granted += out.granted;
    if (i === 0) check('rate lease grants a share and a reset time', out.granted === 4 && out.resetAt > Date.now(), JSON.stringify(out));
  }
  check('rate leases never exceed the per-window limit', granted === 20, `got ${granted}`);
}

async function runRegistryIndexedLookup() {
  const ctx = new FakeCtx();
  const reg = new Registry(ctx, {});
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const rooms = [];
    const futureLookupAt = now + 9 * 90 * 1000;
    const codesOverlap = (first, second, at) => {
      const secondCodes = registryCodesValidAt(second.secret, second.createdAt, at);
      return [...registryCodesValidAt(first.secret, first.createdAt, at)].some((code) => secondCodes.has(code));
    };
    const nonCollidingSecret = (createdAt) => {
      for (;;) {
        const secret = randomBase32Secret();
        const candidate = { secret, createdAt };
        if (rooms.every((other) => !codesOverlap(candidate, other, now) && !codesOverlap(candidate, other, futureLookupAt))) return secret;
      }
    };
    for (let i = 0; i < 6; i++) {
      const room = {
        roomId: uuid(),
        secret: nonCollidingSecret(now - i * 1000),
        createdAt: now - i * 1000,
        expiresAt: now + 3600e3,
      };
      rooms.push(room);
      await reg.fetch(new Request('http://x/register', { method: 'POST', body: JSON.stringify(room) }));
    }

    const first = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(rooms[0].secret, rooms[0].createdAt) }) }));
    check('indexed registry lookup finds the first registered room', first.status === 200 && (await first.json()).roomId === rooms[0].roomId);

    const realList = ctx.storage.list.bind(ctx.storage);
    let listCalls = 0;
    ctx.storage.list = (opts) => {
      listCalls++;
      return realList(opts);
    };

    for (const room of rooms) {
      const hit = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(room.secret, room.createdAt) }) }));
      check('indexed registry lookup finds every live room without rescanning', hit.status === 200 && (await hit.json()).roomId === room.roomId);
    }
    const parallel = await Promise.all(rooms.map((room) => reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(room.secret, room.createdAt) }) }))));
    check('concurrent indexed lookups remain correct', parallel.every((res) => res.status === 200));
    const validNow = new Set();
    for (const room of rooms) {
      for (const code of registryCodesValidAt(room.secret, room.createdAt, now)) validNow.add(code);
    }
    for (const step of [-1, 1]) {
      const edgeHit = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: registryCodeAtStep(rooms[0].secret, rooms[0].createdAt, now, step) }) }));
      check('indexed lookup accepts the exact validation-window edges', edgeHit.status === 200 && (await edgeHit.json()).roomId === rooms[0].roomId, `step ${step}`);
    }
    const outsideCodes = [];
    for (const room of rooms) {
      for (const step of [-2, 2]) {
        const code = registryCodeAtStep(room.secret, room.createdAt, now, step);
        if (!validNow.has(code)) outsideCodes.push(code);
      }
    }
    check('validation-window test has codes outside the accepted range', outsideCodes.length > 0, `${outsideCodes.length}`);
    for (const code of outsideCodes.slice(0, 3)) {
      const outside = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code }) }));
      check('indexed lookup rejects codes just outside the validation window', outside.status === 404);
    }
    let twoStepOutside = null;
    for (const room of rooms) {
      for (const step of [-2, 2]) {
        const code = registryCodeAtStep(room.secret, room.createdAt, now, step);
        if (!validNow.has(code)) { twoStepOutside = { room, code, step }; break; }
      }
      if (twoStepOutside) break;
    }
    check('room validation rejects codes two TOTP steps away', !!twoStepOutside && !(await validateWorkerTOTP(twoStepOutside.room.secret, twoStepOutside.code, twoStepOutside.room.createdAt)), twoStepOutside ? `step ${twoStepOutside.step}` : 'no independent outside code');
    const absentCodes = [];
    for (let value = 0; value < 1_000_000 && absentCodes.length < 3; value++) {
      const code = String(value).padStart(6, '0');
      if (!validNow.has(code)) absentCodes.push(code);
    }
    const originalSign = crypto.subtle.sign;
    const realSign = originalSign.bind(crypto.subtle);
    let hmacSigns = 0;
    crypto.subtle.sign = async (...args) => {
      hmacSigns++;
      return realSign(...args);
    };
    for (const code of absentCodes) {
      const miss = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code }) }));
      check('indexed registry misses stay cheap and negative', miss.status === 404);
    }
    check('indexed registry misses do not HMAC the room population', hmacSigns === 0, `${hmacSigns} HMACs`);
    hmacSigns = 0;
    const hitForHmacCount = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(rooms[0].secret, rooms[0].createdAt) }) }));
    check('indexed registry hits validate only their candidates', hitForHmacCount.status === 200 && hmacSigns <= 3, `${hmacSigns} HMACs`);
    crypto.subtle.sign = originalSign;
    check('warm indexed lookups do not scan stored room rows', listCalls === 0, `${listCalls} scans`);

    ctx.storage.map.set('room:corrupt', { secret: rooms[0].secret, createdAt: Number.NaN, expiresAt: now + 3600e3 });
    const beforeColdStart = listCalls;
    const restarted = new Registry(ctx, {});
    const coldHit = await restarted.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(rooms[0].secret, rooms[0].createdAt) }) }));
    check('a registry restart rebuilds lookup state from durable rows', coldHit.status === 200 && (await coldHit.json()).roomId === rooms[0].roomId);
    check('a cold restart drops malformed durable rows instead of poisoning lookup', !ctx.storage.map.has('room:corrupt'));
    check('a cold restart scans durable rows once, not once per lookup', listCalls === beforeColdStart + 1, `${listCalls - beforeColdStart} scans`);
    const warmAfterRestart = await restarted.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(rooms[1].secret, rooms[1].createdAt) }) }));
    check('the rebuilt index is warm after one restart scan', warmAfterRestart.status === 200 && (await warmAfterRestart.json()).roomId === rooms[1].roomId && listCalls === beforeColdStart + 1, `${listCalls - beforeColdStart} scans`);

    const beforeRolling = listCalls;
    now += 9 * 90 * 1000;
    for (const room of rooms) {
      const hit = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(room.secret, room.createdAt) }) }));
      check('indexed lookup survives rolling TOTP windows', hit.status === 200 && (await hit.json()).roomId === room.roomId);
    }
    const rolledEdge = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: registryCodeAtStep(rooms[0].secret, rooms[0].createdAt, now, 1) }) }));
    check('rolling maintenance preserves the forward validation edge', rolledEdge.status === 200 && (await rolledEdge.json()).roomId === rooms[0].roomId);
    check('rolling the TOTP index does not rescan stored room rows', listCalls === beforeRolling, `${listCalls - beforeRolling} scans`);

    let refreshedSecret = randomBase32Secret();
    for (;;) {
      const candidate = { secret: refreshedSecret, createdAt: now };
      if (rooms.slice(1).every((other) => !codesOverlap(candidate, other, now))) break;
      refreshedSecret = randomBase32Secret();
    }
    const refreshed = { ...rooms[0], secret: refreshedSecret, createdAt: now };
    await reg.fetch(new Request('http://x/register', { method: 'POST', body: JSON.stringify(refreshed) }));
    const refreshedHit = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(refreshed.secret, refreshed.createdAt) }) }));
    check('re-registering a refreshed anchor updates the lookup index', refreshedHit.status === 200 && (await refreshedHit.json()).roomId === refreshed.roomId);
    const refreshedValid = registryCodesValidAt(refreshed.secret, refreshed.createdAt, now);
    const staleCode = [...registryCodesValidAt(rooms[0].secret, rooms[0].createdAt, now)].find((code) => !refreshedValid.has(code));
    const staleHit = staleCode
      ? await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: staleCode }) }))
      : null;
    check('re-registering drops the room\'s stale codes from the lookup index', !!staleCode && staleHit?.status === 404);

    now += 3601e3;
    const expired = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(rooms[1].secret, rooms[1].createdAt) }) }));
    check('expired rooms are never returned from the lookup index', expired.status === 404);
  } finally {
    Date.now = realNow;
  }
}

async function runRegistryColdPagination() {
  const ctx = new FakeCtx();
  const reg = new Registry(ctx, {});
  const now = Date.now();
  const roomId = uuid();
  const secret = randomBase32Secret();
  const createdAt = now;
  const realList = ctx.storage.list.bind(ctx.storage);
  let listCalls = 0;
  ctx.storage.list = (opts) => {
    listCalls++;
    return realList(opts);
  };
  const registered = await reg.fetch(new Request('http://x/register', {
    method: 'POST',
    body: JSON.stringify({ roomId, secret, createdAt, expiresAt: now + 3600e3 }),
  }));
  check('registering a room does not cold-scan existing registry rows', registered.status === 200 && listCalls === 0, `${listCalls} scans`);
  for (let i = 0; i < 513; i++) {
    ctx.storage.map.set(`room:expired-${String(i).padStart(3, '0')}`, { secret, createdAt, expiresAt: now - 1 });
  }
  const originalSign = crypto.subtle.sign;
  const realSign = originalSign.bind(crypto.subtle);
  let hmacSigns = 0;
  crypto.subtle.sign = async (...args) => {
    hmacSigns++;
    return realSign(...args);
  };
  const hit = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(secret, createdAt) }) }));
  crypto.subtle.sign = originalSign;
  check('cold registry rebuild paginates large shards', hit.status === 200 && (await hit.json()).roomId === roomId && listCalls === 2, `${listCalls} scans`);
  check('cold rebuild reuses write-path index entries instead of recomputing them', hmacSigns <= 7, `${hmacSigns} HMACs`);
  check('cold registry rebuild sweeps expired rows across every page', ![...ctx.storage.map.keys()].some((key) => key.startsWith('room:expired-')));
  const warm = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(secret, createdAt) }) }));
  check('paginated cold rebuild is warm afterwards', warm.status === 200 && listCalls === 2, `${listCalls} scans`);
}

async function runRegistryRegistrationRaces() {
  const ctx = new FakeCtx();
  const reg = new Registry(ctx, {});
  const realNow = Date.now;
  const now = realNow();
  Date.now = () => now;
  const realPut = ctx.storage.put.bind(ctx.storage);
  try {
    const roomId = uuid();
    const secret = randomBase32Secret();
    const firstCreatedAt = now - 4 * 90 * 1000;
    const refreshedCreatedAt = now;
    let releaseShortPut;
    let firstShortSeen;
    const firstShortPut = new Promise((resolve) => { releaseShortPut = resolve; });
    const firstShortStarted = new Promise((resolve) => { firstShortSeen = resolve; });
    let blockShortPut = true;
    ctx.storage.put = async (key, value) => {
      if (blockShortPut && key.startsWith('short:')) {
        blockShortPut = false;
        firstShortSeen();
        await firstShortPut;
      }
      return realPut(key, value);
    };

    const firstRegister = reg.fetch(new Request('http://x/register', {
      method: 'POST',
      body: JSON.stringify({ roomId, secret, createdAt: firstCreatedAt, expiresAt: now + 3600e3 }),
    }));
    await firstShortStarted;
    const refreshedRegisterPromise = reg.fetch(new Request('http://x/register', {
      method: 'POST',
      body: JSON.stringify({ roomId, secret, createdAt: refreshedCreatedAt, expiresAt: now + 3600e3 }),
    }));
    await sleep(10);
    releaseShortPut();
    const [initialRegister, refreshedRegister] = await Promise.all([firstRegister, refreshedRegisterPromise]);
    check('overlapping room registrations both complete', initialRegister.status === 200 && refreshedRegister.status === 200);
    check('the later registration wins durable room state', ctx.storage.map.get(`room:${roomId}`)?.createdAt === refreshedCreatedAt);
    const hit = await reg.fetch(new Request('http://x/lookup', { method: 'POST', body: JSON.stringify({ code: codeFor(secret, refreshedCreatedAt) }) }));
    check('the lookup index cannot rewind to an older anchor after a registration race', hit.status === 200 && (await hit.json()).roomId === roomId);
  } finally {
    Date.now = realNow;
    ctx.storage.put = realPut;
  }
}

/** The router spends leased attempts locally: the 21st lookup from one IP
 *  still 429s, and the Registry is asked far less than once per request. */
async function runRateLease() {
  const registry = new Registry(new FakeCtx(), {});
  let leaseCalls = 0;
  const env = {
    REGISTRY: { idFromName: name => name, get: () => ({ fetch: (req) => {
      if (new URL(req.url).pathname === '/rate-lease') leaseCalls++;
      return registry.fetch(req);
    } }) },
  };
  const statuses = [];
  for (let i = 0; i < 30; i++) {
    const res = await worker.fetch(new Request('https://worker.test/lookup', {
      method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.20', 'content-type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    }), env);
    statuses.push(res.status);
  }
  const limited = statuses.filter((st) => st === 429).length;
  check('router allows exactly 20 lookups per IP per window, then 429s', limited === 10 && statuses.slice(0, 20).every((st) => st !== 429), statuses.join(','));
  check('router leases attempts instead of one Registry call per request', leaseCalls <= 10, `got ${leaseCalls}`);
  const other = await worker.fetch(new Request('https://worker.test/lookup', {
    method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.21', 'content-type': 'application/json' },
    body: JSON.stringify({ code: '123456' }),
  }), env);
  check('router rate limit stays per-IP', other.status !== 429, `got ${other.status}`);
}

async function runRegistryDayRollover() {
  const realNow = Date.now;
  let now = Date.UTC(2026, 0, 1, 23, 30, 0);
  Date.now = () => now;
  try {
    const dayFor = (at) => new Date(at).toISOString().slice(0, 10);
    const shards = new Map();
    const shardFor = (name) => {
      if (!shards.has(name)) shards.set(name, new Registry(new FakeCtx(), {}));
      return shards.get(name);
    };
    const roomId = uuid();
    const secret = randomBase32Secret();
    const createdAt = now;
    const createdShard = shardFor('registry-' + dayFor(createdAt));
    await createdShard.fetch(new Request('http://x/register', {
      method: 'POST',
      body: JSON.stringify({ roomId, secret, createdAt, expiresAt: createdAt + 3 * 3600e3 }),
    }));
    now += 90 * 60 * 1000;
    const env = { REGISTRY: { idFromName: (name) => name, get: shardFor } };
    const hit = await worker.fetch(new Request('https://worker.test/lookup', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '198.51.100.30', 'content-type': 'application/json' },
      body: JSON.stringify({ code: codeFor(secret, createdAt) }),
    }), env);
    check('indexed lookup survives the UTC registry-shard rollover', hit.status === 200 && (await hit.json()).roomId === roomId, `status ${hit.status}`);
  } finally {
    Date.now = realNow;
  }
}

/** Leases are per isolate and Cloudflare may spread one visitor's requests
 *  over several. A visitor whose requests scatter must not be refused before
 *  they have made at least half the limit, and across isolates the total
 *  allowed per window must never pass the limit. */
async function runRateLeaseIsolates() {
  const isolates = [];
  for (let i = 0; i < 8; i++) {
    isolates.push((await import(pathToFileURL(path.join(tmp, 'index.js')).href + cacheBust + '&isolate=' + i)).default);
  }
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let earliestRefusal = Infinity;
  let maxAllowed = 0;
  for (let trial = 0; trial < 60; trial++) {
    const registry = new Registry(new FakeCtx(), {});
    const env = { REGISTRY: { idFromName: name => name, get: () => registry } };
    const spread = 2 + (trial % 7);
    const ip = '198.51.100.' + (100 + trial);
    let allowed = 0;
    for (let i = 0; i < 40; i++) {
      const res = await isolates[rand(spread)].fetch(new Request('https://worker.test/lookup', {
        method: 'POST', headers: { 'cf-connecting-ip': ip, 'content-type': 'application/json' },
        body: JSON.stringify({ code: '123456' }),
      }), env);
      if (res.status === 429) earliestRefusal = Math.min(earliestRefusal, i);
      else allowed++;
    }
    maxAllowed = Math.max(maxAllowed, allowed);
  }
  check('a visitor spread over 2-8 isolates is never refused before half the limit', earliestRefusal >= 10, `first 429 at attempt ${earliestRefusal + 1}`);
  check('across isolates one IP never gets more than the limit', maxAllowed <= 20, `got ${maxAllowed}`);

  // An ordinary visit: make a room, join one, a couple of retries, every
  // request on a different isolate. Nothing is refused.
  const registry = new Registry(new FakeCtx(), {});
  const env = { REGISTRY: { idFromName: name => name, get: () => registry } };
  const statuses = [];
  for (let i = 0; i < 8; i++) {
    const res = await isolates[i].fetch(new Request('https://worker.test/lookup', {
      method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.250', 'content-type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    }), env);
    statuses.push(res.status);
  }
  check('an ordinary visit across 8 isolates is never refused', statuses.every((st) => st !== 429), statuses.join(','));
}

/**
 * The landing-page "rooms made" tracker counts real connections and nothing
 * else. It used to be floored at 113 — an invented number that made a fresh
 * deployment look busy. The floor is gone: a wiped counter reports 0, and the
 * only guarantee is that it grows by exactly one per counted room while the
 * storage survives.
 *
 * SEMANTICS: rooms.confirmed_created is fired by Room.handleCreate once per
 * confirmed room creation — never on ack-loss retry (which hits handleResume),
 * never on duplicate create, and never delayed until a second peer connects.
 * Legacy paired totals under lifetime:rooms.created stay separate and are
 * never converted into confirmed room-creation counts.
 */

const discoveryProofBits = (payload, solution) => {
  const digest = createHash('sha256').update(`${payload}|${solution}`).digest();
  let bits = 0;
  for (const byte of digest) {
    if (byte === 0) { bits += 8; continue; }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
};
const encodeDiscoveryProof = (challenge, solution) => Buffer.from(JSON.stringify({ challenge, solution })).toString('base64url');
const solveDiscoveryProofValue = (challenge, start = 0) => {
  const payload = challenge?.payload || 'missing-challenge';
  const difficulty = challenge?.difficulty || 1;
  for (let i = start; i < 100_000_000; i++) {
    const solution = String(i);
    if (discoveryProofBits(payload, solution) >= difficulty) {
      return { proof: encodeDiscoveryProof(challenge, solution), solution };
    }
  }
  throw new Error('proof search exhausted');
};
const solveDiscoveryProof = (challenge) => solveDiscoveryProofValue(challenge).proof;
const invalidDiscoveryProof = (challenge) => {
  const payload = challenge?.payload || 'missing-challenge';
  const difficulty = challenge?.difficulty || 1;
  for (let i = 0; i < 1000; i++) {
    const solution = 'bad-' + i;
    if (discoveryProofBits(payload, solution) < difficulty) return encodeDiscoveryProof(challenge, solution);
  }
  throw new Error('could not construct an invalid proof');
};

async function runDiscoveryProofOfWork() {
  const ctx = new FakeCtx();
  const reg = new Registry(ctx, {});
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  const attempt = (ip, scope = 'room-code', proof) => reg.fetch(new Request('http://x/discovery-guard/attempt', {
    method: 'POST', body: JSON.stringify({ ip, scope, proof }),
  }));
  const hit = (ip, scope = 'room-code') => reg.fetch(new Request('http://x/discovery-guard/hit', {
    method: 'POST', body: JSON.stringify({ ip, scope }),
  }));
  const roomPressure = () => ctx.storage.map.get('dg:v1:global:room-code')?.level ?? 0;
  const spentCount = () => [...ctx.storage.map.keys()].filter((key) => key.startsWith('dg:v1:spent:')).length;
  try {
    const ip = '203.0.113.90';
    const first = await attempt(ip);
    const second = await attempt(ip);
    check('discovery guard allows the room-code burst before proof is needed', first.status === 200 && second.status === 200, `${first.status},${second.status}`);
    const challenged = await attempt(ip);
    const challengeBody = await challenged.json();
    const challenge = challengeBody.proofOfWork;
    check('repeated room-code misses require adaptive proof of work', challenged.status === 428 && challengeBody.error === 'proof_of_work_required', `status ${challenged.status}`);
    check('discovery challenge carries the signed v1 work contract', !!challenge
      && challenge.v === 1 && challenge.scope === 'room-code'
      && typeof challenge.payload === 'string' && /^[A-Za-z0-9_-]+$/.test(challenge.signature || '')
      && Number.isSafeInteger(challenge.issuedAt) && challenge.expiresAt - now === 120_000
      && challenge.difficulty >= 16 && challenge.difficulty <= 23, JSON.stringify(challengeBody));
    check('an unproven challenge response does not spend scan budget', roomPressure() === 8, `level ${roomPressure()}`);

    const wrong = await attempt(ip, 'room-code', invalidDiscoveryProof(challenge));
    check('a wrong proof is rejected with a fresh challenge', wrong.status === 428, `status ${wrong.status}`);
    const firstSolution = solveDiscoveryProofValue(challenge);
    const secondSolution = solveDiscoveryProofValue(challenge, Number(firstSolution.solution) + 1);
    const proof = firstSolution.proof;
    const proved = await attempt(ip, 'room-code', proof);
    check('a valid proof pays for exactly one discovery attempt', proved.status === 200 && roomPressure() === 12, `status ${proved.status}, level ${roomPressure()}`);
    check('a valid proof is persisted as spent exactly once', spentCount() === 1, `${spentCount()} rows`);
    const replay = await attempt(ip, 'room-code', proof);
    check('replaying the same proof cannot pay for a second attempt', replay.status === 428 && roomPressure() === 12 && spentCount() === 1, `status ${replay.status}, level ${roomPressure()}, rows ${spentCount()}`);
    const credit = await hit(ip);
    check('a real hit refunds exactly its own miss precharge without refilling scan pressure', credit.status === 200 && roomPressure() === 8, `level ${roomPressure()}`);
    const alternateReplay = await attempt(ip, 'room-code', secondSolution.proof);
    check('another solution to the same challenge cannot pay for a second attempt', alternateReplay.status === 428 && roomPressure() === 8 && spentCount() === 1, `status ${alternateReplay.status}, level ${roomPressure()}, rows ${spentCount()}`);
    const isolated = await attempt(ip, 'short-link');
    check('discovery pressure is scoped so one oracle does not burn another', isolated.status === 200, `status ${isolated.status}`);

    for (let i = 0; i < 20; i++) await attempt('203.0.113.' + (100 + i));
    const distributed = await attempt('203.0.113.150');
    check('fresh distributed IPs still meet the global scan budget', distributed.status === 428, `status ${distributed.status}`);

    ctx.storage.map.set('dg:v1:global:room-code', { level: 240, updatedAt: now });
    const heavy = await attempt('203.0.113.151');
    const heavyChallenge = (await heavy.json()).proofOfWork;
    check('sustained global pressure raises proof difficulty', heavy.status === 428 && heavyChallenge?.difficulty > (challenge?.difficulty ?? 0), `${challenge?.difficulty} → ${heavyChallenge?.difficulty}`);

    const selfHitBefore = roomPressure();
    const selfHitChallenge = (await (await attempt('203.0.113.160')).json()).proofOfWork;
    const selfHitProof = solveDiscoveryProof(selfHitChallenge);
    const selfHitAttempt = await attempt('203.0.113.160', 'room-code', selfHitProof);
    await hit('203.0.113.160');
    check('a self-hit at maximum pressure cannot drain victim scan pressure', selfHitAttempt.status === 200 && roomPressure() === selfHitBefore, `${selfHitBefore} → ${roomPressure()}`);

    const raceChallenge = (await (await attempt('203.0.113.152')).json()).proofOfWork;
    const raceProof = solveDiscoveryProof(raceChallenge);
    const race = await Promise.all(Array.from({ length: 5 }, () => attempt('203.0.113.152', 'room-code', raceProof)));
    check('concurrent replays spend one proof at most once', race.filter((res) => res.status === 200).length === 1 && race.filter((res) => res.status === 428).length === 4, race.map((res) => res.status).join(','));

    const expiredChallenge = (await (await attempt('203.0.113.153')).json()).proofOfWork;
    now += 121_000;
    const expiredProof = solveDiscoveryProof(expiredChallenge);
    const expired = await attempt('203.0.113.153', 'room-code', expiredProof);
    check('an otherwise valid expired proof is rejected', expired.status === 428, `status ${expired.status}`);

    now += 9 * 60_000;
    const recovered = await attempt('203.0.113.154');
    check('proof pressure decays after scanning stops', recovered.status === 200, `status ${recovered.status}`);
    reg.discoveryIpBuckets.clear();
    for (let i = 0; i < 4096; i++) reg.discoveryIpBuckets.set(`room-code:192.0.2.${i}`, { level: 0, updatedAt: now - 60_000 });
    const admittedFreshIp = await attempt('198.51.100.200');
    check('a full memory table evicts decayed rows instead of banning fresh users', admittedFreshIp.status === 200, `status ${admittedFreshIp.status}`);

    await reg.alarm();
    check('the discovery alarm sweeps expired spent-proof rows', spentCount() === 0, `${spentCount()} rows left`);
  } finally {
    Date.now = realNow;
  }
}

async function runDiscoveryEdgeProofOfWork() {
  const realNow = Date.now;
  let now = 1_800_000_100_000;
  Date.now = () => now;
  try {
    const dos = new Map();
    const doFor = (name) => {
      if (!dos.has(name)) dos.set(name, new Registry(new FakeCtx(), {}));
      return dos.get(name);
    };
    let lookupCalls = 0;
    let discoveryHitCalls = 0;
    const env = {
      REGISTRY: { idFromName: (name) => name, get: (name) => ({ fetch: (req) => {
        const pathName = new URL(req.url).pathname;
        if (name.startsWith('registry-') && pathName === '/lookup') lookupCalls++;
        if (pathName === '/discovery-guard/hit') discoveryHitCalls++;
        return doFor(name).fetch(req);
      } }) },
    };
    const ip = '198.51.100.99';
    const lookup = (proof, code = '123456', ipOverride = ip) => worker.fetch(new Request('https://worker.test/lookup', {
      method: 'POST',
      headers: {
        'cf-connecting-ip': ipOverride,
        'content-type': 'application/json',
        ...(proof ? { 'x-discovery-proof': proof } : {}),
      },
      body: JSON.stringify({ code }),
    }), env);

    const one = await lookup();
    const two = await lookup();
    const lookupsBeforeChallenge = lookupCalls;
    const challenged = await lookup();
    check('edge lookup allows ordinary mistakes before challenging', one.status === 404 && two.status === 404, `${one.status},${two.status}`);
    const challengeBody = await challenged.json();
    check('edge lookup returns the proof challenge instead of scanning the registry', challenged.status === 428 && challengeBody.error === 'proof_of_work_required' && lookupCalls === lookupsBeforeChallenge, `status ${challenged.status}, lookups ${lookupCalls}`);
    const proof = solveDiscoveryProof(challengeBody.proofOfWork);
    const proved = await lookup(proof);
    check('a solved edge proof retries the same lookup once', proved.status === 404 && lookupCalls > lookupsBeforeChallenge, `status ${proved.status}, lookups ${lookupCalls}`);
    const lookupsAfterProof = lookupCalls;
    const replayed = await lookup(proof);
    check('edge proof replay is rejected before the registry oracle', replayed.status === 428 && lookupCalls === lookupsAfterProof, `status ${replayed.status}, lookups ${lookupCalls}`);

    const day = new Date(now).toISOString().slice(0, 10);
    const roomId = uuid();
    const secret = randomBase32Secret();
    await doFor('registry-' + day).fetch(new Request('http://x/register', {
      method: 'POST', body: JSON.stringify({ roomId, secret, createdAt: now, expiresAt: now + 3600e3 }),
    }));
    const correct = codeFor(secret, now);
    const hitIp = '198.51.100.100';
    const hitStatuses = [];
    for (let i = 0; i < 3; i++) hitStatuses.push((await lookup(undefined, correct, hitIp)).status);
    check('successful room lookups invoke the exact hit refund path', hitStatuses.every((status) => status === 200) && discoveryHitCalls === 3, `${hitStatuses.join(',')}, credits ${discoveryHitCalls}`);

    const shortIp = '198.51.100.101';
    const shortStatuses = [];
    for (let i = 0; i < 5; i++) {
      shortStatuses.push((await worker.fetch(new Request('https://worker.test/resolve-short', {
        method: 'POST', headers: { 'cf-connecting-ip': shortIp, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'deadbeef' }),
      }), env)).status);
    }
    check('short-link discovery gets its own adaptive challenge budget', shortStatuses.slice(0, 4).every((status) => status === 404) && shortStatuses[4] === 428, shortStatuses.join(','));

    const spaceIp = '198.51.100.102';
    const checkStatuses = [];
    for (let i = 0; i < 8; i++) {
      checkStatuses.push((await worker.fetch(new Request('https://worker.test/space-code/check?code=AAAAAAAA', {
        headers: { 'cf-connecting-ip': spaceIp },
      }), env)).status);
    }
    check('space-code availability checks share the space scan budget', checkStatuses.slice(0, 7).every((status) => status === 200) && checkStatuses[7] === 428, checkStatuses.join(','));

    const joinIp = '198.51.100.103';
    const joinStatuses = [];
    for (let i = 0; i < 8; i++) {
      joinStatuses.push((await worker.fetch(new Request('https://worker.test/space/join-code', {
        method: 'POST', headers: { 'cf-connecting-ip': joinIp, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'AAAAAAAA' }),
      }), env)).status);
    }
    check('space-code joins share the space scan budget', joinStatuses.slice(0, 7).every((status) => status === 404) && joinStatuses[7] === 428, joinStatuses.join(','));

    const outageEnv = {
      REGISTRY: { idFromName: (name) => name, get: (name) => ({
        fetch: (req) => {
          if (name === 'discovery-guard') throw new Error('guard unavailable');
          return doFor(name).fetch(req);
        },
      }) },
    };
    const outage = await worker.fetch(new Request('https://worker.test/lookup', {
      method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.104', 'content-type': 'application/json' },
      body: JSON.stringify({ code: correct }),
    }), outageEnv);
    check('the discovery oracle fails closed when the guard is unavailable', outage.status === 503, `status ${outage.status}`);
  } finally {
    Date.now = realNow;
  }
}

async function runMetrics() {
  const metrics = new Metrics(new FakeCtx(), {});
  const post = (name) => metrics.fetch(new Request('http://x/event', {
    method: 'POST',
    body: JSON.stringify({ name }),
  }));

  // First rooms.created on FRESH storage counts 1 — no seed, no floor.
  await post('rooms.created');
  let snap = await (await metrics.fetch(new Request('http://x/metrics'))).json();
  check('fresh storage counts the first room as 1', snap.lifetime_rooms_created === 1, `got ${snap.lifetime_rooms_created}`);

  // Each subsequent room grows it by exactly one.
  await post('rooms.created');
  await post('rooms.created');
  snap = await (await metrics.fetch(new Request('http://x/metrics'))).json();
  check('lifetime rooms counter grows monotonically', snap.lifetime_rooms_created === 3, `got ${snap.lifetime_rooms_created}`);

  // A metrics DO reset (redeploy/eviction) reports the truth: zero, not a
  // floor. The UI hides the number below 10, so an honest zero is invisible
  // rather than embarrassing.
  const fresh = new Metrics(new FakeCtx(), {});
  snap = await (await fresh.fetch(new Request('http://x/metrics'))).json();
  check('storage reset reports 0 (no invented floor)', snap.lifetime_rooms_created === 0, `got ${snap.lifetime_rooms_created}`);

  // A long run stays exact — no offset, no drift.
  const ahead = new Metrics(new FakeCtx(), {});
  for (let i = 0; i < 40; i++) await ahead.fetch(new Request('http://x/event', { method: 'POST', body: JSON.stringify({ name: 'rooms.created' }) }));
  snap = await (await ahead.fetch(new Request('http://x/metrics'))).json();
  check('40 rooms counts exactly 40', snap.lifetime_rooms_created === 40, `got ${snap.lifetime_rooms_created}`);

  // Other metric names never touch the lifetime counter.
  const other = new Metrics(new FakeCtx(), {});
  await other.fetch(new Request('http://x/event', { method: 'POST', body: JSON.stringify({ name: 'joins.succeeded' }) }));
  snap = await (await other.fetch(new Request('http://x/metrics'))).json();
  check('non-room metrics do not inflate the rooms counter', snap.lifetime_rooms_created === 0, `got ${snap.lifetime_rooms_created}`);

  // Rooms flush buffered counters as one batch.
  const batch = new Metrics(new FakeCtx(), {});
  const okBatch = await batch.fetch(new Request('http://x/event', { method: 'POST', body: JSON.stringify({ counts: { 'rooms.created': 2, 'relay.binary_messages': 5 } }) }));
  snap = await (await batch.fetch(new Request('http://x/metrics'))).json();
  check('a batch adds every count once', okBatch.status === 200 && snap.lifetime_rooms_created === 2 && snap.totals['relay.binary_messages'] === 5, JSON.stringify(snap.totals));
  const badBatch = await batch.fetch(new Request('http://x/event', { method: 'POST', body: JSON.stringify({ counts: { 'rooms.created': -3 } }) }));
  check('a batch with a bad count is rejected whole', badBatch.status === 400);

  // Confirmed room creations live under their own key: legacy paired totals
  // under lifetime:rooms.created must NEVER be converted into created counts,
  // and stale Stats cache entries under 'roomsCreated' must NEVER leak through.
  const metricsCtx = new FakeCtx();
  metricsCtx.storage.map.set('lifetime:rooms.created', 420);
  const confirmedMetrics = new Metrics(metricsCtx, {});
  const envWithMetrics = {
    ...makeEnv(),
    METRICS: { get: () => confirmedMetrics, idFromName: () => ({}) },
  };
  const statsCtx = new FakeCtx();
  statsCtx.storage.map.set('roomsCreated', { value: 420, at: Date.now() });
  const stats = new Stats(statsCtx, envWithMetrics);

  let statsSnap = await (await stats.fetch(new Request('http://x/stats'))).json();
  check('legacy paired totals and stale cache are never converted into roomsCreated', statsSnap.roomsCreated === 0, `got ${statsSnap.roomsCreated}`);

  // Creating a room with one peer counts 1 immediately (not waiting for a 2nd peer).
  const room1Id = uuid();
  const room1 = new Room(new FakeCtx(), envWithMetrics);
  const creator1 = await connect(room1, room1Id);
  const created1 = await creator1.send('create_room', {});
  check('room1 created', created1.success && !!created1.secret);
  let mSnap = await (await confirmedMetrics.fetch(new Request('http://x/metrics'))).json();
  check('1-peer room creation counts 1 confirmed room immediately', mSnap.lifetime_rooms_confirmed_created === 1 && mSnap.lifetime_rooms_created === 420, JSON.stringify(mSnap));

  // Retrying create_room with the same secret hits handleResume and does not double-count.
  const retry1 = await creator1.send('create_room', { secret: created1.secret });
  check('create_room retry succeeds via resume', retry1.success);
  mSnap = await (await confirmedMetrics.fetch(new Request('http://x/metrics'))).json();
  check('create_room retry does not double-count', mSnap.lifetime_rooms_confirmed_created === 1, `got ${mSnap.lifetime_rooms_confirmed_created}`);

  // A second peer joining does not increment confirmed room creations.
  const joiner1 = await connect(room1, room1Id);
  const joined1 = await joiner1.send('join_with_code', { code: codeFor(created1.secret, created1.createdAt) });
  check('second peer joins room1', joined1.success);
  mSnap = await (await confirmedMetrics.fetch(new Request('http://x/metrics'))).json();
  check('pairing a second peer does not double-count room creation', mSnap.lifetime_rooms_confirmed_created === 1, `got ${mSnap.lifetime_rooms_confirmed_created}`);

  // Stats reads the fresh confirmed count after cache expiry.
  statsCtx.storage.map.delete('roomsConfirmedCreated');
  statsSnap = await (await stats.fetch(new Request('http://x/stats'))).json();
  check('Stats /stats exposes the confirmed roomsCreated total', statsSnap.roomsCreated === 1, `got ${statsSnap.roomsCreated}`);

  // Creating a second distinct room increments to 2.
  const room2Id = uuid();
  const room2 = new Room(new FakeCtx(), envWithMetrics);
  const creator2 = await connect(room2, room2Id);
  const created2 = await creator2.send('create_room', {});
  check('room2 created', created2.success);
  mSnap = await (await confirmedMetrics.fetch(new Request('http://x/metrics'))).json();
  check('second room increments confirmed creations to 2', mSnap.lifetime_rooms_confirmed_created === 2, `got ${mSnap.lifetime_rooms_confirmed_created}`);

  // Private usage insights: worker /api/event accepts both single text/plain
  // and JSON { counts } batches, rejects unknown names/bad counts, and
  // /metrics exposes the derived insights summary.
  const insightsMetrics = new Metrics(new FakeCtx(), {});
  const insightsReg = new Registry(new FakeCtx(), {});
  const insightsEnv = {
    METRICS: { idFromName: () => 'metrics', get: () => ({ fetch: (r) => insightsMetrics.fetch(r) }) },
    REGISTRY: { idFromName: () => 'reg', get: () => ({ fetch: (r) => insightsReg.fetch(r) }) },
    ALLOWED_ORIGINS: 'https://sharetexts.online',
  };
  const evHeaders = { origin: 'https://sharetexts.online', 'cf-connecting-ip': '203.0.113.42' };
  const rSingle = await worker.fetch(new Request('https://w/api/event', { method: 'POST', headers: evHeaders, body: 'product.page_view' }), insightsEnv);
  const rBatch = await worker.fetch(new Request('https://w/api/event', {
    method: 'POST',
    headers: { ...evHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ counts: { 'insight.tap_send': 1, 'insight.zone_hero': 1, 'insight.visit_engaged_action': 1, 'insight.vp_mobile': 1 } }),
  }), insightsEnv);
  const rBadName = await worker.fetch(new Request('https://w/api/event', {
    method: 'POST',
    headers: { ...evHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ counts: { 'insight.room_secret_leak': 1 } }),
  }), insightsEnv);
  const rBadCount = await worker.fetch(new Request('https://w/api/event', {
    method: 'POST',
    headers: { ...evHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ counts: { 'insight.tap_send': 99 } }),
  }), insightsEnv);
  const rProductBatch = await worker.fetch(new Request('https://w/api/event', {
    method: 'POST',
    headers: { ...evHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ counts: { 'product.activation': 50 } }),
  }), insightsEnv);
  const iSnap = await (await worker.fetch(new Request('https://w/metrics', { headers: evHeaders }), insightsEnv)).json();
  check(
    'worker /api/event accepts single + batched insights and rejects invalid payloads',
    rSingle.status === 204 && rBatch.status === 204 && rBadName.status === 400 && rBadCount.status === 400 && rProductBatch.status === 400,
    `statuses ${rSingle.status}/${rBatch.status}/${rBadName.status}/${rBadCount.status}/${rProductBatch.status}`,
  );
  check(
    'worker /metrics derives insights CTR, visits, heatmap zones, and viewport',
    iSnap.insights?.views === 1
      && iSnap.insights?.taps?.send === 1
      && iSnap.insights?.ctr_pct?.send === 100
      && iSnap.insights?.visits?.engaged_action === 1
      && iSnap.insights?.heatmap_zones?.hero === 1
      && iSnap.insights?.viewport?.mobile === 1,
    JSON.stringify(iSnap.insights),
  );
}

// Room credential v2: pairing, content, link enrolment, and membership proof
// are separate objects. The old room secret must not be a master bearer.
async function runRoomV2CredentialEnrollment() {
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const shaHex = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data))].map(b => b.toString(16).padStart(2, '0')).join('');
  const makeDevice = async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const signPub = b64u(await crypto.subtle.exportKey('spki', pair.publicKey));
    const ecdhPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const ecdhPub = b64u(await crypto.subtle.exportKey('spki', ecdhPair.publicKey));
    return { pair, signPub, ecdhPub, deviceId: 'd_' + (await shaHex(signPub)).slice(0, 24) };
  };
  const deviceProof = async (device, action, roomId) => {
    const time = Date.now();
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(12)));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.pair.privateKey,
      new TextEncoder().encode(`${action}\n${roomId}\n${time}\n${nonce}`));
    return { v: 2, pid: device.deviceId, time, nonce, sig: b64u(sig) };
  };
  const resumeProof = (device, roomId) => deviceProof(device, 'resume_room', roomId);
  const creator = await makeDevice();
  const joiner = await makeDevice();
  const linker = await makeDevice();
  const pairingSecret = new OTPAuth.Secret({ size: 16 }).base32;
  const contentSecret = new OTPAuth.Secret({ size: 16 }).base32;
  const linkSecret = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const linkHash = await shaHex(linkSecret);
  const pushSecret = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const pushHash = await shaHex(pushSecret);
  const roomId = uuid();
  const ctx = new FakeCtx();
  const room = new Room(ctx, makeEnv());

  const a = await connect(room, roomId);
  // The custody cutover (Phase B): a create carrying the content secret is
  // REJECTED — a worker that never holds the key can never serve or leak it.
  const custodialCreate = await a.send('create_room', {
    v: 2, pairingSecret, contentSecret, linkHash, pushHash, signPub: creator.signPub,
  });
  check('Room v2 create carrying a content secret is refused — the relay never custodies keys', custodialCreate.success === false);
  const created = await a.send('create_room', {
    v: 2,
    pairingSecret,
    linkHash,
    pushHash,
    signPub: creator.signPub,
  });
  check('Room v2 create splits credentials and returns no master secret', created.success === true
    && created.credentialVersion === 2
    && created.secret === undefined
    && created.pairingSecret === pairingSecret
    && created.contentSecret === undefined
    && created.myParticipantId === creator.deviceId);

  const refreshBearer = await a.send('refresh_code', { secret: pairingSecret });
  check('Room v2 pairing secret alone cannot refresh codes', refreshBearer.success === false);
  const refreshProof = await deviceProof(creator, 'refresh_code', roomId);
  const refreshSeated = await a.send('refresh_code', refreshProof);
  check('Room v2 signed membership proof can refresh pairing codes', refreshSeated.success === true);
  const refreshReplay = await a.send('refresh_code', refreshProof);
  check('Room v2 refresh proof cannot be replayed', refreshReplay.success === false);

  const code = codeFor(pairingSecret, created.createdAt);
  const b = await connect(room, roomId);
  const joined = await b.send('join_with_code', { v: 2, code, signPub: joiner.signPub, ecdhPub: joiner.ecdhPub });
  check('Room v2 code enrolment is credentialed without ANY server-served content key', joined.success === true
    && joined.secret === undefined
    && joined.contentSecret === undefined
    && joined.myParticipantId === joiner.deviceId);

  check('Room v2 non-creator enrolment does not receive the pairing seed', joined.pairingSecret === undefined);
  const joinerRefreshProof = await deviceProof(joiner, 'refresh_code', roomId);
  const joinerRefresh = await b.send('refresh_code', joinerRefreshProof);
  check('Room v2 non-creator cannot rotate the pairing window', joinerRefresh.success === false);
  const c = await connect(room, roomId);
  const linked = await c.send('join_with_link', { v: 2, linkSecret, signPub: linker.signPub, ecdhPub: linker.ecdhPub });
  check('Room v2 link secret is enrolment-only', linked.success === true && linked.secret === undefined && linked.contentSecret === undefined);

  const duplicateLink = await c.send('join_with_link', { v: 2, linkSecret, signPub: linker.signPub, ecdhPub: linker.ecdhPub });
  check('Room v2 duplicate link acknowledgement never reissues a master secret', duplicateLink.success === true && duplicateLink.secret === undefined);

  const rotatedLinkSecret = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const rotateProof = await deviceProof(creator, 'rotate_link', roomId);
  const rotateBad = await a.send('rotate_link', { ...rotateProof, linkHash: '00'.repeat(32) });
  const rotateOk = rotateBad.success === false ? await a.send('rotate_link', { ...await deviceProof(creator, 'rotate_link', roomId), linkHash: await shaHex(rotatedLinkSecret) }) : rotateBad;
  check('Room v2 creator can rotate link enrolment', rotateOk.success === true);
  const oldLinkJoin = await connect(room, roomId);
  const oldLinkJoiner = await makeDevice();
  const oldLinkResult = await oldLinkJoin.send('join_with_link', { v: 2, linkSecret, signPub: oldLinkJoiner.signPub, ecdhPub: oldLinkJoiner.ecdhPub });
  check('Room v2 rotated-out link secret cannot enrol', oldLinkResult.success === false);
  oldLinkJoin.close();

  const pushBody = JSON.stringify({ roomId, text: 'hello from an agent' });
  const deniedPush = await room.fetch(new Request('http://x/push', { method: 'POST', headers: { authorization: 'Bearer ' + contentSecret }, body: pushBody }));
  check('Room v2 content secret cannot authorize agent push', deniedPush.status === 401);
  const pushed = await room.fetch(new Request('http://x/push', { method: 'POST', headers: { authorization: 'Bearer ' + pushSecret }, body: pushBody }));
  check('Room v2 scoped push capability authorizes only agent push', pushed.status === 200);

  b.close();
  const returning = await connect(room, roomId);
  const bearerOnly = await returning.send('resume_room', { secret: contentSecret, pid: joiner.deviceId });
  check('Room v2 content secret alone cannot resume membership', bearerOnly.success === false);
  const proof = await resumeProof(joiner, roomId);
  const resumed = await returning.send('resume_room', proof);
  check('Room v2 signed device proof resumes membership', resumed.success === true && resumed.contentSecret === undefined && resumed.myParticipantId === joiner.deviceId);
  const replayed = await returning.send('resume_room', proof);
  check('Room v2 resume proof cannot be replayed', replayed.success === false);
  const stored = ctx.storage.map.get('room');
  stored.participants = stored.participants.filter((p) => p.pid !== joiner.deviceId);
  const evictedReturn = await connect(room, roomId);
  const evictedProof = await resumeProof(joiner, roomId);
  const evictedResume = await evictedReturn.send('resume_room', evictedProof);
  check('Room v2 evicted member can re-enter with device proof', evictedResume.success === true && evictedResume.myParticipantId === joiner.deviceId);
  evictedReturn.close();
  a.close();
  c.close();
  returning.close();
}

// ── Temporary Space (F14) DO ──────────────────────────────────────────────
// Drives the REAL Space DO under the shim: create/join auth, per-device
// membership, text items, delete/close permissions, 410-on-valid-cred after
// close, and alarm-driven reminder + expiry + cleanup phases.
async function runSpace() {
  console.log('\n── Temporary Space DO ──');
  const uuid = () => crypto.randomUUID();
  const shaHex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
  const bearer = (t) => ({ authorization: `Bearer ${t}`, 'x-device-key': 'wk' + t.slice(0, 4), 'x-device-name': 'W ' + t.slice(0, 3) });

  // F21: create/join-code reach the Registry singleton for the space-code
  // index. Bind a REAL Registry DO (its own FakeCtx storage) through a
  // minimal stub of the binding API, so the harness exercises the same
  // register → lookup → unregister path production uses.
  const regDo = new Registry(new FakeCtx(), {});
  const REGISTRY = { idFromName: (n) => n, get: () => ({ fetch: (req) => regDo.fetch(req) }) };
  const env = { SPACE_TEST_CLOCK: '1', REGISTRY };
  const sid = uuid();
  const doFetch = (p, init) => space.fetch(new Request('https://internal/space/' + sid + p, init));
  const mk = () => new Space(new FakeCtx(), env);

  let space = mk();
  const now0 = Date.now();
  const H = (n) => new Request('https://internal/space/' + sid + '/create', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': 'wk' },
    body: JSON.stringify({ durationMs: 6 * 3600_000 }),
  });

  // create
  const cr = await space.fetch(H());
  const crj = await cr.json();
  check('DO create returns token + manageKey', cr.status === 200 && !!crj.token && !!crj.manageKey);
  const dur = 6 * 3600_000;
  check('DO expiry = now + duration (absolute)', crj.expiresAt - crj.createdAt === dur);
  check('DO 6h reminder = 5h after create', Math.round((crj.reminderAt - crj.createdAt) / 3.6e6) === 5);
  const reCr = await space.fetch(H());
  check('DO re-create is 409', reCr.status === 409);

  const sidMonth = uuid();
  const monthSpace = new Space(new FakeCtx(), env);
  const month = 30 * 24 * 3600_000;
  const monthCreate = await monthSpace.fetch(new Request('https://internal/space/' + sidMonth + '/create', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': 'wk' }, body: JSON.stringify({ durationMs: month }) }));
  const monthJson = await monthCreate.json();
  check('DO accepts a one-month Space lifetime', monthCreate.status === 200 && monthJson.expiresAt - monthJson.createdAt === month, `${monthCreate.status}`);
  const overMonth = await new Space(new FakeCtx(), env).fetch(new Request('https://internal/space/' + uuid() + '/create', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': 'wk' }, body: JSON.stringify({ durationMs: 31 * 24 * 3600_000 }) }));
  check('DO rejects a lifetime beyond one month', overMonth.status === 400, `${overMonth.status}`);

  // Registry collisions are HTTP 200 with { ok:false }, not transport errors.
  // A refused custom code must not create an unreachable second shelf.
  const collisionSpace = mk();
  const collisionId = uuid();
  const collisionCreate = () => collisionSpace.fetch(new Request('https://internal/space/' + collisionId + '/create', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ durationMs: dur, code: crj.code }),
  }));
  const collision = await collisionCreate();
  const collisionBody = await collision.json();
  check('DO taken custom code is 409 even when Registry transport succeeds', collision.status === 409 && collisionBody.codeTaken === true);
  const retry = await collisionSpace.fetch(new Request('https://internal/space/' + collisionId + '/create', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ durationMs: dur }),
  }));
  check('DO rejected custom code leaves the same space id available for retry', retry.status === 200);
  const lookup = await regDo.fetch(new Request('https://internal/space-code/lookup', { method: 'POST', body: JSON.stringify({ code: crj.code }) }));
  check('DO collision preserves the original code owner', (await lookup.json()).spaceId === sid);

  const attempts = [];
  const collisionRegistry = { idFromName: n => n, get: () => ({ fetch: async req => {
    if (new URL(req.url).pathname === '/space-code/register') {
      attempts.push((await req.clone().json()).code);
      if (attempts.length === 1) return Response.json({ ok: false });
    }
    return regDo.fetch(req);
  } }) };
  const generated = new Space(new FakeCtx(), { ...env, REGISTRY: collisionRegistry });
  const generatedResponse = await generated.fetch(new Request('https://internal/space/' + uuid() + '/create', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ durationMs: dur }),
  }));
  const generatedBody = await generatedResponse.json();
  check('DO generated code retries a Registry collision instead of returning an unregistered code', generatedResponse.status === 200 && attempts.length === 2 && generatedBody.code === attempts[1]);
  const T = crj.token, M = crj.manageKey;
  const join = (t) => space.fetch(new Request('https://internal/space/' + sid + '/join', { method: 'POST', headers: { ...bearer(t), 'content-type': 'application/json' }, body: '{}' }));
  const creatorJoin = await join(M);
  const creatorJ = await creatorJoin.json();
  check('DO creator joins once (manage key authorizes, token registers)', creatorJ.memberCount === 1, String(creatorJ.memberCount));
  const d1 = await join(T);
  const d1j = await d1.json();
  check('DO second device joins with own pid', d1j.memberCount === 2 && d1j.participantId !== creatorJ.participantId);

  // text item
  const addT = await space.fetch(new Request('https://internal/space/' + sid + '/items/text', { method: 'POST', headers: { ...bearer(T), 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello from the DO' }) }));
  const addTj = await addT.json();
  check('DO text item READY with attribution', addT.status === 200 && addTj.item.state === 'READY' && addTj.item.addedByName.startsWith('W '));

  // delete permissions
  const delOther = await space.fetch(new Request('https://internal/space/' + sid + '/items/' + addTj.item.id, { method: 'DELETE', headers: bearer(M) }));
  check('DO creator removes any item', delOther.status === 200);

  // close + 410 shape
  const memberClose = await space.fetch(new Request('https://internal/space/' + sid + '/close', { method: 'POST', headers: { ...bearer(T), 'content-type': 'application/json' }, body: '{}' }));
  check('DO member cannot close', memberClose.status === 403);
  const closeRes = await space.fetch(new Request('https://internal/space/' + sid + '/close', { method: 'POST', headers: { ...bearer(M), 'content-type': 'application/json' }, body: '{}' }));
  check('DO creator closes early', closeRes.status === 200);
  const joinClosed = await join(T);
  const joinClosedJ = await joinClosed.json();
  check('DO join after close is 410 {closed}', joinClosed.status === 410 && joinClosedJ.closed === true);

  // expiry via test clock: create, then read with a future x-space-test-now
  const sid2 = uuid();
  const s2 = new Space(new FakeCtx(), { SPACE_TEST_CLOCK: '1', REGISTRY });
  const cr2 = await s2.fetch(new Request('https://internal/space/' + sid2 + '/create', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': 'wk' }, body: JSON.stringify({ durationMs: 6 * 3600_000 }) }));
  const cr2j = await cr2.json();
  const future = cr2j.expiresAt + 1000;
  const late = await s2.fetch(new Request('https://internal/space/' + sid2 + '/info', { headers: { ...bearer(cr2j.token), 'x-space-test-now': String(future) } }));
  check('DO test clock pushes space past expiry (410)', late.status === 410);
  // Cleanup phase: the alarm fires in REAL time (by design), so drive the
  // already-EXPIRED space (closed early above) through its cleanup alarm.
  await space.ctx.storage.setAlarm(Date.now() + 1);
  await space.alarm(); // Phase 3: state EXPIRED → runCleanup → deleteAll
  const afterClean = await join(T);
  check('DO cleanup wipes state after expiry', afterClean.status === 401 || afterClean.status === 404, String(afterClean.status));

  // alarm phase math on the live space: reminder set at create
  check('DO alarm scheduled at reminder time', (await space.ctx.storage.getAlarm()) !== null);
  void SPACE_TTL_CAP;
}

async function runSpaceHibernation() {
  const ctx = new FakeCtx();
  const registry = new Registry(new FakeCtx(), {});
  const env = { REGISTRY: { idFromName: name => name, get: () => ({ fetch: request => registry.fetch(request) }) } };
  let space = new Space(ctx, env);
  const sid = uuid();
  const request = (path, method, credential, body) => space.fetch(new Request(`https://internal/space/${sid}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-device-key': 'creator', ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const { token, manageKey } = await (await request('/create', 'POST', null, { durationMs: 6 * 3600_000 })).json();
  const open = async (name, authorized = true) => {
    await space.fetch(new Request(`https://internal/space-ws?space=${sid}`, { headers: { Upgrade: 'websocket' } }));
    const { client, server } = lastPair;
    const frames = [];
    client.onmessage = event => frames.push(JSON.parse(event.data));
    if (authorized) await space.webSocketMessage(server, JSON.stringify({ v: 1, event: 'join_space', payload: { token, name, deviceKey: name } }));
    return { client, server, frames };
  };
  const a = await open('creator');
  const b = await open('joiner');
  const unauthorized = await open('unauthorized', false);
  const legacy = await open('legacy', false);
  legacy.server.serializeAttachment(null);
  const both = (event, predicate = () => true) => [a, b].every(peer => peer.frames.some(frame => frame.event === event && predicate(frame.payload)));
  check('Space sockets authorize and receive initial sync', both('space_sync'));
  const immediate = await (await request('/items/text', 'POST', token, { text: 'before hibernation' })).json();
  check('Space broadcasts before hibernation', both('item_added', payload => payload.item.id === immediate.item.id));

  space = new Space(ctx, env);
  const added = await request('/items/text', 'POST', token, { text: 'after hibernation' });
  const { item } = await added.json();
  check('Space REST wake persists the item', added.status === 200);
  check('Space REST wake broadcasts item_added to both original sockets', both('item_added', payload => payload.item.id === item.id));
  check('Space wake never authorizes an unjoined socket', unauthorized.frames.length === 0);
  check('Space legacy socket is asked to reauthorize without receiving content', legacy.frames.length === 1 && legacy.frames[0].event === 'space_auth_failed');
  check('Space socket attachments contain no raw credential', [a, b].every(peer => !JSON.stringify(peer.server.deserializeAttachment()).includes(token)));

  space = new Space(ctx, env);
  await space.webSocketMessage(b.server, JSON.stringify({ v: 1, event: 'heartbeat' }));
  check('Space WebSocket wake retains authorization without join_space', b.frames.some(frame => frame.event === 'heartbeat_ack'));
  await space.webSocketMessage(legacy.server, JSON.stringify({ v: 1, event: 'join_space', payload: { token, deviceKey: 'legacy' } }));
  check('Space legacy socket can reauthorize on the same transport', legacy.frames.some(frame => frame.event === 'space_sync'));
  space = new Space(ctx, env);
  const deleted = await request('/items/' + item.id, 'DELETE', manageKey);
  check('Space REST wake broadcasts item_deleted', deleted.status === 200 && both('item_deleted', payload => payload.itemId === item.id));

  await space.webSocketMessage(b.server, JSON.stringify({ v: 1, event: 'join_space', payload: { token: 'wrong' } }));
  check('Space invalid reauthorization closes the socket', b.client.closedCode === 4001);
  space = new Space(ctx, env);
  const last = await (await request('/items/text', 'POST', token, { text: 'only authorized sockets' })).json();
  check('Space wake excludes rejected and unjoined sockets', a.frames.some(frame => frame.event === 'item_added' && frame.payload.item.id === last.item.id)
    && !b.frames.some(frame => frame.event === 'item_added' && frame.payload.item.id === last.item.id) && unauthorized.frames.length === 0);

  space = new Space(ctx, env);
  await request('/close', 'POST', manageKey, {});
  check('Space close after wake broadcasts and closes surviving sockets', a.frames.some(frame => frame.event === 'space_closed') && a.client.closedCode === 1000 && unauthorized.client.closedCode === 1000);
}

async function runCorsPreflight() {
  const clients = [
    ['space', '/space/example/join', 'POST', ['content-type', 'authorization', 'x-device-key', 'x-device-name']],
    ['mailbox', '/circle/example/items/example/0', 'PUT', ['content-type', 'x-st-device', 'x-st-time', 'x-st-nonce', 'x-st-sig', 'x-st-chunks', 'x-st-epoch', 'x-st-size']],
    ['lookup', '/lookup', 'POST', ['content-type', 'x-discovery-proof']],
  ];
  for (const origin of ['https://sharetexts.online', 'http://localhost:3311', 'http://127.0.0.1:49123']) {
    for (const [client, pathname, method, headers] of clients) {
      const res = await worker.fetch(new Request(`https://worker.test${pathname}`, {
        method: 'OPTIONS', headers: { origin, 'access-control-request-method': method, 'access-control-request-headers': headers.join(', ') },
      }), {});
      const allowed = (res.headers.get('access-control-allow-headers') || '').toLowerCase().split(/,\s*/);
      check(`${client} preflight allows all client headers from ${origin}`, res.status === 204 && res.headers.get('access-control-allow-origin') === origin && headers.every(header => allowed.includes(header)));
    }
  }
  const empty = await worker.fetch(new Request('https://worker.test/lookup', { method: 'OPTIONS' }), {});
  check('originless preflight remains available', empty.status === 204);
  const denied = await worker.fetch(new Request('https://worker.test/lookup', { method: 'OPTIONS', headers: { origin: 'https://untrusted.example' } }), {});
  check('preflight still rejects untrusted origins', denied.status === 403 && !denied.headers.has('access-control-allow-origin'));
}

// A Durable Object that throws (the free daily quota ran out, or anything
// else) must still reach the browser as JSON with CORS headers. Without them
// the browser reports a network failure and the app blames the person's
// internet for an outage on our side.
async function runUncaughtErrors() {
  const origin = 'https://sharetexts.online';
  const failing = message => ({
    REGISTRY: { idFromName: name => name, get: () => ({ fetch: async () => { throw new Error(message); } }) },
  });
  const call = (env, ip) => worker.fetch(new Request('https://worker.test/circle/00000000-0000-4000-8000-000000000000/members', {
    headers: { origin, 'cf-connecting-ip': ip },
  }), env);
  const silenced = console.error;
  console.error = () => {};
  try {
    const over = await call(failing('Exceeded allowed volume of requests in Durable Objects free tier.'), '203.0.113.201');
    check('quota exhaustion answers 503 OVER_CAPACITY', over.status === 503 && (await over.json()).error === 'OVER_CAPACITY');
    check('quota exhaustion still carries CORS', over.headers.get('access-control-allow-origin') === origin);
    const other = await call(failing('boom: internal detail'), '203.0.113.202');
    const body = await other.text();
    check('any other uncaught error answers 500 FAILED with CORS', other.status === 500 && JSON.parse(body).error === 'FAILED' && other.headers.get('access-control-allow-origin') === origin);
    check('an uncaught error never echoes its message', !/boom|internal detail/.test(body));
  } finally {
    console.error = silenced;
  }
}

async function runSpaceCors() {
  const registry = new Registry(new FakeCtx(), {});
  const spaces = new Map();
  const env = {
    REGISTRY: { idFromName: name => name, get: () => registry },
    SPACES: { idFromName: name => name, get: id => {
      if (!spaces.has(id)) spaces.set(id, new Space(new FakeCtx(), env));
      return spaces.get(id);
    } },
  };
  const origin = 'https://sharetexts.online';
  const id = uuid();
  const post = (path, body, token, ip) => worker.fetch(new Request(`https://worker.test${path}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-device-key': 'cors-device', 'x-device-name': 'Cors device', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(ip ? { 'cf-connecting-ip': ip } : {}) },
    body: JSON.stringify(body),
  }), env);
  const created = await post(`/space/${id}/create`, { durationMs: 21600000, code: 'ACDE72QK' });
  check('Space create response carries CORS through the router', created.status === 200 && created.headers.get('access-control-allow-origin') === origin);
  const { token, code } = await created.json();
  const joined = await post(`/space/${id}/join`, {}, token);
  check('Space authenticated join response carries CORS', joined.status === 200 && joined.headers.get('access-control-allow-origin') === origin);
  const denied = await post(`/space/${id}/join`, {}, 'wrong');
  check('Space authorization errors carry CORS', denied.status === 401 && denied.headers.get('access-control-allow-origin') === origin);
  const internal = await post(`/space/${id}/code-join`, {});
  check('Space router refuses direct access to the internal code join', internal.status === 404 && !internal.headers.has('x-space-token'));
  for (const variant of ['/CODE-JOIN', '//code-join', '/code-join/', '/code-join//', '/%63ode-%6Aoin']) {
    const refused = await post(`/space/${id}${variant}`, {});
    check(`Space router refuses direct code join path variant ${variant}`, refused.status === 404 && !refused.headers.has('x-space-token'));
  }
  const unknown = await post('/space/join-code', { code: 'ACDE72QM' });
  check('Space router does not issue a credential for an unknown code', unknown.status === 404 && !unknown.headers.has('x-space-token'));
  const codeJoin = await post('/space/join-code', { code }, undefined, '192.0.2.21');
  check('Space code join exposes its credential header to the allowed frontend', codeJoin.status === 200 && codeJoin.headers.get('access-control-allow-origin') === origin && !!codeJoin.headers.get('x-space-token') && codeJoin.headers.get('access-control-expose-headers') === 'x-space-token');
  const formattedJoin = await post('/space/join-code', { code: 'acde-72qk' });
  check('Space router accepts a formatted code and returns the correct Space snapshot', formattedJoin.status === 200 && (await formattedJoin.json()).spaceId === id);
  const rejoined = await post(`/space/${id}/join`, {}, formattedJoin.headers.get('x-space-token'));
  check('Space code join credential authorizes a normal rejoin', rejoined.status === 200);
  let codeLimit;
  for (let i = 0; i < 10; i++) codeLimit = await post('/space/join-code', { code: code.toLowerCase() }, undefined, '192.0.2.21');
  check('Space code quota is shared and withholds the token with CORS', codeLimit.status === 429
    && codeLimit.headers.get('access-control-allow-origin') === origin && !codeLimit.headers.has('x-space-token'));
  const otherRecipient = await post('/space/join-code', { code }, undefined, '192.0.2.22');
  check('Space code still issues a token to another caller', otherRecipient.status === 200 && !!otherRecipient.headers.get('x-space-token'));
}

// Space credential v2: enrolment secrets only enrol. Ongoing authority is a
// per-device ECDSA key, and the server never stores the plaintext invite.
async function runSpaceV2Enrollment() {
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hexOfBytes = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const shaHex = async (data) => hexOfBytes(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));
  const makeDevice = async (name) => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const signPub = b64u(await crypto.subtle.exportKey('spki', pair.publicKey));
    return { name, pair, signPub, deviceId: 'd_' + (await shaHex(signPub)).slice(0, 24) };
  };
  const signedHeaders = async (device, method, path, raw = '') => {
    const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw;
    const time = Date.now();
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(12)));
    const digest = await shaHex(bytes);
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.pair.privateKey,
      new TextEncoder().encode(`${method}\n${path}\n${digest}\n${time}\n${nonce}`));
    return {
      'x-st-device': device.deviceId,
      'x-st-time': String(time),
      'x-st-nonce': nonce,
      'x-st-sig': b64u(sig),
      'x-device-name': device.name,
    };
  };

  const ctx = new FakeCtx();
  const registry = new Registry(new FakeCtx(), {});
  const env = { REGISTRY: { idFromName: name => name, get: () => ({ fetch: request => registry.fetch(request) }) } };
  const space = new Space(ctx, env);
  const sid = uuid();
  const invite = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const inviteHash = await shaHex(invite);
  const creator = await makeDevice('Creator');
  const joiner = await makeDevice('Joiner');
  const stranger = await makeDevice('Stranger');
  const pathFor = tail => `/space/${sid}${tail}`;
  const req = (tail, method, body, device) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    return (async () => new Request('https://internal' + pathFor(tail), {
      method,
      headers: {
        'content-type': 'application/json',
        ...(device ? await signedHeaders(device, method, pathFor(tail), raw) : {}),
      },
      ...(method === 'GET' || method === 'DELETE' ? {} : { body: raw }),
    }))();
  };

  // Validation happens before code registration: a rejected create must not
  // squat a human code in the global Registry.
  const badSid = uuid();
  const badSpace = new Space(new FakeCtx(), env);
  const badCreate = await badSpace.fetch(new Request('https://internal/space/' + badSid + '/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ v: 2, durationMs: 6 * 3600_000, code: 'ACDE73QK', inviteHash, signPub: 'bad' }),
  }));
  check('Space v2 malformed create is rejected before code registration', badCreate.status === 400);
  const squatted = await registry.fetch(new Request('https://internal/space-code/lookup', { method: 'POST', body: JSON.stringify({ code: 'ACDE73QK' }) }));
  check('Space v2 rejected create does not squat its code', squatted.status !== 200);

  const created = await space.fetch(await req('/create', 'POST', {
    v: 2,
    name: 'Signed space',
    durationMs: 6 * 3600_000,
    code: 'ACDE73QK',
    inviteHash,
    signPub: creator.signPub,
  }));
  const createdJson = await created.json();
  check('Space v2 create returns no bearer credential', created.status === 200 && !createdJson.token && !createdJson.manageKey && createdJson.participantId === creator.deviceId);
  check('Space v2 never stores the plaintext enrolment secret', !JSON.stringify([...ctx.storage.map.values()]).includes(invite));

  const badJoin = await space.fetch(await req('/v2/join', 'POST', { inviteSecret: 'wrong', signPub: joiner.signPub }));
  check('Space v2 wrong enrolment secret cannot enrol', badJoin.status === 401);
  const joined = await space.fetch(await req('/v2/join', 'POST', { inviteSecret: invite, signPub: joiner.signPub }));
  const joinedJson = await joined.json();
  check('Space v2 enrolment registers the device key without issuing a token', joined.status === 200 && joinedJson.participantId === joiner.deviceId && !joinedJson.token && joinedJson.memberCount === 2);
  check('Space v2 plaintext enrolment secret is still absent after join', !JSON.stringify([...ctx.storage.map.values()]).includes(invite));

  const textBody = { text: 'signed item' };
  const unsigned = await space.fetch(await req('/items/text', 'POST', textBody));
  check('Space v2 rejects unsigned member writes', unsigned.status === 401);
  const added = await space.fetch(await req('/items/text', 'POST', textBody, joiner));
  const addedJson = await added.json();
  check('Space v2 signed member write succeeds', added.status === 200 && addedJson.item.addedBy === joiner.deviceId);

  const strangerDelete = await space.fetch(await req('/items/' + addedJson.item.id, 'DELETE', undefined, stranger));
  check('Space v2 unknown device key is not a member', strangerDelete.status === 401);
  const joinerClose = await space.fetch(await req('/close', 'POST', {}, joiner));
  check('Space v2 member cannot close the space', joinerClose.status === 403);

  const replayHeaders = await signedHeaders(joiner, 'POST', pathFor('/heartbeat'), '{}');
  const heartbeat = () => space.fetch(new Request('https://internal' + pathFor('/heartbeat'), {
    method: 'POST', headers: { 'content-type': 'application/json', ...replayHeaders }, body: '{}',
  }));
  check('Space v2 signed heartbeat succeeds once', (await heartbeat()).status === 200);
  check('Space v2 replayed nonce is rejected', (await heartbeat()).status === 409);

  const fileBytes = new TextEncoder().encode('signed streaming file');
  const fileDigest = await shaHex(fileBytes);
  const fileInit = await space.fetch(await req('/items/file/init', 'POST', { name: 'signed.txt', mime: 'text/plain', size: fileBytes.byteLength, sha256: fileDigest }, joiner));
  const fileInitJson = await fileInit.json();
  check('Space v2 signed file init succeeds', fileInit.status === 200 && !!fileInitJson.itemId);
  const uploadPath = pathFor('/items/file/direct') + '?itemId=' + fileInitJson.itemId;
  const uploadHeaders = await signedHeaders(joiner, 'PUT', pathFor('/items/file/direct'), '');
  const upload = await space.fetch(new Request('https://internal' + uploadPath, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream', ...uploadHeaders },
    body: fileBytes,
  }));
  check('Space v2 streaming upload authenticates without buffering body bytes', upload.status === 200);

  const memberRotate = await space.fetch(await req('/v2/invite/rotate', 'POST', { inviteHash: await shaHex('new-invite') }, joiner));
  check('Space v2 member cannot rotate enrolment', memberRotate.status === 403);
  const nextInvite = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const rotate = await space.fetch(await req('/v2/invite/rotate', 'POST', { inviteHash: await shaHex(nextInvite) }, creator));
  check('Space v2 creator rotates the enrolment secret', rotate.status === 200);
  const oldInviteJoin = await space.fetch(await req('/v2/join', 'POST', { inviteSecret: invite, signPub: stranger.signPub }));
  check('Space v2 rotated-out enrolment secret dies', oldInviteJoin.status === 401);
  const newInviteJoin = await space.fetch(await req('/v2/join', 'POST', { inviteSecret: nextInvite, signPub: stranger.signPub }));
  check('Space v2 replacement enrolment secret works', newInviteJoin.status === 200);

  const memberRemove = await space.fetch(await req('/v2/members/remove', 'POST', { deviceId: stranger.deviceId }, joiner));
  check('Space v2 member cannot remove another device', memberRemove.status === 403);
  const remove = await space.fetch(await req('/v2/members/remove', 'POST', { deviceId: stranger.deviceId }, creator));
  check('Space v2 creator removes an enrolled device', remove.status === 200);
  const removedHeartbeat = await space.fetch(await req('/heartbeat', 'POST', {}, stranger));
  check('Space v2 removed device loses proof-of-possession access', removedHeartbeat.status === 401);

  const rotateCode = await space.fetch(await req('/v2/code/rotate', 'POST', {}, creator));
  const rotateCodeJson = await rotateCode.json();
  check('Space v2 creator rotates the human enrolment code', rotateCode.status === 200 && typeof rotateCodeJson.code === 'string');
  const oldCodeLookup = await registry.fetch(new Request('https://internal/space-code/lookup', { method: 'POST', body: JSON.stringify({ code: joinedJson.code }) }));
  check('Space v2 old human code leaves discovery', oldCodeLookup.status !== 200);

  await space.fetch(new Request(`https://internal/space-ws?space=${sid}`, { headers: { Upgrade: 'websocket' } }));
  const { client: wsClient, server: wsServer } = lastPair;
  const wsFrames = [];
  wsClient.onmessage = event => wsFrames.push(JSON.parse(event.data));
  const wsProof = await signedHeaders(joiner, 'GET', pathFor('/ws'), '');
  await space.webSocketMessage(wsServer, JSON.stringify({
    v: 1,
    event: 'join_space',
    payload: {
      deviceId: joiner.deviceId,
      time: Number(wsProof['x-st-time']),
      nonce: wsProof['x-st-nonce'],
      sig: wsProof['x-st-sig'],
      name: joiner.name,
    },
  }));
  check('Space v2 WebSocket joins by signed device proof', wsFrames.some(frame => frame.event === 'space_sync'));
  check('Space v2 WebSocket attachment stores no enrolment secret', !JSON.stringify(wsServer.deserializeAttachment()).includes(nextInvite));

  const close = await space.fetch(await req('/close', 'POST', {}, creator));
  check('Space v2 creator closes by device role rather than manage key', close.status === 200);
}

// The edge owns a subtle part of v2: code join must forward only the joining
// public key, and control-body canonicalization must be exact or signatures
// that passed direct-DO tests would fail in production.
async function runSpaceV2Edge() {
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hexOfBytes = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const shaHex = async (data) => hexOfBytes(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));
  const makeDevice = async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const signPub = b64u(await crypto.subtle.exportKey('spki', pair.publicKey));
    return { pair, signPub, deviceId: 'd_' + (await shaHex(signPub)).slice(0, 24) };
  };
  const sign = async (device, method, path, raw) => {
    const time = Date.now();
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(12)));
    const digest = await shaHex(new TextEncoder().encode(raw));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.pair.privateKey,
      new TextEncoder().encode(`${method}\n${path}\n${digest}\n${time}\n${nonce}`));
    return { 'x-st-device': device.deviceId, 'x-st-time': String(time), 'x-st-nonce': nonce, 'x-st-sig': b64u(sig) };
  };
  const registry = new Registry(new FakeCtx(), {});
  const spaces = new Map();
  const env = {
    REGISTRY: { idFromName: name => name, get: () => registry },
    SPACES: { idFromName: name => name, get: id => {
      if (!spaces.has(id)) spaces.set(id, new Space(new FakeCtx(), env));
      return spaces.get(id);
    } },
  };
  const origin = 'https://sharetexts.online';
  const id = uuid();
  const creator = await makeDevice();
  const joiner = await makeDevice();
  const invite = b64u(crypto.getRandomValues(new Uint8Array(24)));
  const post = (path, body, headers = {}) => worker.fetch(new Request(`https://worker.test${path}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), env);
  const created = await post(`/space/${id}/create`, {
    v: 2, durationMs: 6 * 3600_000, inviteHash: await shaHex(invite), signPub: creator.signPub,
  });
  const createdJson = await created.json();
  check('Space v2 edge create mints no bearer credential', created.status === 200 && !createdJson.token && !createdJson.manageKey);
  const codeJoin = await post('/space/join-code', { code: createdJson.code, signPub: joiner.signPub });
  const codeJoinJson = await codeJoin.json();
  check('Space v2 edge code join enrols without x-space-token', codeJoin.status === 200 && codeJoinJson.participantId === joiner.deviceId && !codeJoin.headers.get('x-space-token'));

  const heartbeatPath = `/space/${id}/heartbeat`;
  const heartbeat = await post(heartbeatPath, {}, await sign(joiner, 'POST', heartbeatPath, '{}'));
  check('Space v2 edge canonical control body verifies', heartbeat.status === 200);
  const textPath = `/space/${id}/items/text`;
  const textRaw = JSON.stringify({ text: 'edge signed' });
  const text = await worker.fetch(new Request(`https://worker.test${textPath}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...(await sign(joiner, 'POST', textPath, textRaw)) },
    body: textRaw,
  }), env);
  check('Space v2 edge forwards exact signed JSON bytes', text.status === 200);
}

async function runRatings() {
  const registry = new Registry(new FakeCtx(), {});
  const stats = new Stats(new FakeCtx(), {});
  const env = {
    REGISTRY: { idFromName: name => name, get: () => registry },
    STATS: { idFromName: name => name, get: () => stats },
  };
  const vote = (stars, ip) => worker.fetch(new Request('https://worker.test/rating', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify({ stars }),
  }), env);

  const before = await (await worker.fetch(new Request('https://worker.test/stats'), env)).json();
  check('stats before votes reports a null average and zero count',
    before.rating?.average === null && before.rating?.count === 0,
    JSON.stringify(before.rating));

  const badVotes = [0, 6, 2.5, '5'];
  let badStatuses = [];
  for (let i = 0; i < badVotes.length; i++) {
    const res = await vote(badVotes[i], `198.51.100.${180 + i}`);
    badStatuses.push({ status: res.status, error: (await res.json()).error });
  }
  check('rating rejects zero six fractional and non-number stars',
    badStatuses.every((x) => x.status === 400 && x.error === 'BAD_RATING'),
    JSON.stringify(badStatuses));

  const five = await vote(5, '198.51.100.190');
  const four = await vote(4, '198.51.100.190');
  const out = await four.json();
  check('two rating votes produce their average and count',
    five.status === 200 && four.status === 200 && out.average === 4.5 && out.count === 2,
    JSON.stringify(out));

  const after = await (await worker.fetch(new Request('https://worker.test/stats'), env)).json();
  check('stats carries the same rating', after.rating?.average === 4.5 && after.rating?.count === 2,
    JSON.stringify(after.rating));

  const capabilities = await (await worker.fetch(new Request('https://worker.test/circle/capabilities'), {})).json();
  check('circle capabilities advertise live and the byte budget',
    capabilities.live === true && capabilities.bytesPerCircle === 512 * 1024 * 1024,
    JSON.stringify({ live: capabilities.live, bytesPerCircle: capabilities.bytesPerCircle }));
}

async function runStatsHonesty() {
  const ctx = new FakeCtx();
  const stats = new Stats(ctx, {});
  const event = (roomId, count) => stats.fetch(new Request('https://x/event', {
    method: 'POST',
    body: JSON.stringify({ roomId, count }),
  }));
  const users = async () => (await (await stats.fetch(new Request('https://x/stats'))).json()).users;

  await event('room-a', 3);
  await event('room-b', 2);
  check('stats sums seated rooms honestly', (await users()) === 5, String(await users()));
  await event('room-a', 0);
  check('stats a zero report seats the room at nothing', (await users()) === 2, String(await users()));

  const entry = await ctx.storage.get('room:room-b');
  check('stats entries carry the re-report clock',
    typeof entry === 'object' && typeof entry.at === 'number' && entry.count === 2,
    JSON.stringify(entry));

  // A zombie: the report is fresh-stamped, then time passes beyond the
  // zombie window and the sweep must reap it while the living survive.
  await ctx.storage.put('room:zombie', { count: 4, at: Date.now() - 31 * 60 * 1000 });
  await ctx.storage.put('users', 6); // as if the zombie's count had landed
  await stats.alarm();
  check('stats sweep reaps entries silent for three windows', !(await ctx.storage.get('room:zombie')));
  check('stats sweep recomputes users from the living', (await users()) === 2, String(await users()));
  check('stats sweep keeps the fresh entry', !!(await ctx.storage.get('room:room-b')));

  // Legacy numeric entries — written before the clock existed — must decay
  // out rather than frozen-count forever.
  await ctx.storage.put('room:legacy', 5);
  await ctx.storage.put('users', 7);
  await stats.alarm();
  check('stats legacy entries decay within one window', !(await ctx.storage.get('room:legacy')) && (await users()) === 2,
    'users=' + (await users()));

  // The refresh contract: a room re-reporting inside the window never dies.
  const before = Date.now();
  await event('room-b', 2);
  const renewed = await ctx.storage.get('room:room-b');
  check('stats re-report renews the clock', renewed.at >= before, JSON.stringify(renewed));
  await stats.alarm();
  check('stats refreshed rooms survive every sweep', !!(await ctx.storage.get('room:room-b')));
}

async function runLobbyWithdrawal() {
  const ctx = new FakeCtx();
  const lobby = new Lobby(ctx, {});
  const peer = await connect(lobby, uuid());
  const deviceId = uuid();
  check('Lobby empty withdrawal is ACKed', (await peer.send('presence_withdraw')).success);
  check('Lobby initial announce is ACKed', (await peer.send('presence_announce', { deviceId, name: 'Nearby peer' })).success);
  await peer.waitFor(frame => frame.event === 'presence_list' && frame.payload.devices.some(device => device.name === 'Nearby peer'));
  peer.inbox.length = 0;
  check('Lobby withdrawal is ACKed', (await peer.send('presence_withdraw')).success);
  check('Lobby withdrawal removes membership but retains socket identity',
    !await ctx.storage.get('dev:' + deviceId) && (await ctx.storage.get('conn:' + peer.cid))?.deviceId === null);
  check('Lobby withdrawal stops presence-list delivery to the hidden socket',
    (await peer.waitFor(frame => frame.event === 'presence_list', 350)) === null);
  check('Lobby repeated withdrawal is ACKed', (await peer.send('presence_withdraw')).success);
  const wake = new Lobby(ctx, {});
  peer.inbox.length = 0;
  await wake.webSocketMessage(peer.server, JSON.stringify({ v: 1, id: 'reannounce', event: 'presence_announce', payload: { deviceId, name: 'Nearby again' } }));
  check('Lobby same-socket re-announce after wake is ACKed', peer.inbox.some(frame => frame.id === 'reannounce' && frame.ok && frame.success));
  check('Lobby same-socket re-announce is listed', !!await peer.waitFor(frame => frame.event === 'presence_list' && frame.payload.devices.some(device => device.name === 'Nearby again')));
  check('Lobby Unicode announce is ACKed', (await peer.send('presence_announce', { deviceId, name: ' Ｍｙ　＜ＰＣ＞\u202e\u0085 هاتف ' })).success);
  check('Lobby normalizes lookalikes and strips controls while preserving RTL letters',
    !!await peer.waitFor(frame => frame.event === 'presence_list' && frame.payload.devices.some(device => device.name === 'My PC هاتف')));
  peer.server.close();
  await wake.webSocketClose(peer.server);
  check('Lobby announced socket close removes membership and identity',
    !await ctx.storage.get('dev:' + deviceId) && !await ctx.storage.get('conn:' + peer.cid));
  const withdrawn = await connect(wake, uuid());
  await withdrawn.send('presence_announce', { deviceId, name: 'Withdrawn peer' });
  await withdrawn.send('presence_withdraw');
  withdrawn.server.close();
  await wake.webSocketClose(withdrawn.server);
  check('Lobby withdrawn socket close removes retained identity', !await ctx.storage.get('conn:' + withdrawn.cid));
}

async function runLobbySaltRouting() {
  const failures = {
    exception: () => { throw new Error('private upstream diagnostic'); },
    missing: () => new Response('{}'),
    empty: () => new Response(JSON.stringify({ salt: '  ' })),
    invalid: () => new Response(JSON.stringify({ salt: 123 })),
    http: () => new Response(JSON.stringify({ salt: 'untrusted-error-response' }), { status: 503 }),
    json: () => new Response('private non-JSON response'),
  };
  for (const [kind, fail] of Object.entries(failures)) {
    const { default: isolated } = await import(pathToFileURL(path.join(tmp, 'index.js')).href + `?salt=${kind}`);
    const registry = new Registry(new FakeCtx(), {});
    let lookups = 0;
    const routed = [], errors = [];
    const env = {
      REGISTRY: { idFromName: name => name, get: () => registry },
      STATS: { idFromName: name => name, get: () => ({ fetch: async () => {
        if (++lookups === 1) return fail();
        return new Response(JSON.stringify({ salt: 'persisted-probe-secret' }));
      } }) },
      LOBBY: { idFromName: name => name, get: id => ({ fetch: async () => {
        routed.push(id);
        return new Response(JSON.stringify({ id }));
      } }) },
    };
    const route = (bindings = env) => isolated.fetch(new Request('https://worker.test/lobby', {
      headers: { Upgrade: 'websocket', 'cf-connecting-ip': '203.0.113.71' },
    }), bindings);
    const originalError = console.error;
    const originalNow = Date.now;
    try {
      console.error = (...args) => errors.push(args.join(' '));
      const rejected = await route();
      check(`Lobby salt ${kind}: failed upgrade returns 503 without routing`, rejected.status === 503 && routed.length === 0);
      check(`Lobby salt ${kind}: logs a reason without upstream secrets`, errors.length === 1
        && errors[0].includes('salt') && !/private|untrusted-error-response|persisted-probe-secret/.test(errors[0]));
      const expected = await (await route({ ...env, LOBBY_SALT: 'persisted-probe-secret' })).json();
      const a = await (await route()).json();
      const b = await (await route()).json();
      check(`Lobby salt ${kind}: retries join the expected same lobby`, a.id === expected.id && b.id === expected.id);
      const before = lookups;
      Date.now = () => originalNow() + 61_000;
      const later = await route();
      check(`Lobby salt ${kind}: successful lookup survives the old cache TTL`, later.ok && lookups === before && lookups === 2);
      check(`Lobby salt ${kind}: configured secret bypasses Stats`, (await route({ ...env, LOBBY_SALT: 'configured-probe-secret' })).ok && lookups === before);
    } finally {
      console.error = originalError;
      Date.now = originalNow;
    }
  }
}

async function runLobbyDiscovery() {
  const registry = new Registry(new FakeCtx(), {});
  const env = {
    LOBBY_SALT: 'local-header-regression',
    REGISTRY: { idFromName: name => name, get: () => registry },
    LOBBY: { idFromName: name => name, get: id => ({ fetch: async () => new Response(JSON.stringify({ id })) }) },
  };
  const route = async headers => (await (await worker.fetch(new Request('https://worker.test/lobby', {
    headers: { Upgrade: 'websocket', ...headers },
  }), env)).json()).id;
  const ipv4 = await route({ 'cf-connecting-ip': '203.0.113.71', 'user-agent': 'Chromium' });
  check('Lobby router ignores browser UA on the same Cloudflare IP', (await route({ 'cf-connecting-ip': '203.0.113.71', 'user-agent': 'Firefox' })) === ipv4
    && (await route({ 'cf-connecting-ip': '203.0.113.71', 'user-agent': 'WebKit' })) === ipv4);
  check('Lobby router prefers Cloudflare IP over forwarded headers', (await route({ 'cf-connecting-ip': '203.0.113.71', 'x-forwarded-for': '198.51.100.71' })) === ipv4);
  check('Lobby router groups forwarded and IPv4-mapped representations', (await route({ 'x-forwarded-for': '203.0.113.71, 10.0.0.1' })) === ipv4
    && (await route({ 'cf-connecting-ip': '::ffff:203.0.113.71' })) === ipv4);
  const ipv6 = await route({ 'cf-connecting-ip': '2001:db8:71:42::1' });
  check('Lobby router groups IPv6 hosts in one /64', (await route({ 'cf-connecting-ip': '2001:db8:71:42::2' })) === ipv6);
  check('Lobby router separates distinct IPv4, IPv6 /64 and dual-stack egress', ipv4 !== ipv6
    && (await route({ 'cf-connecting-ip': '2001:db8:71:43::1' })) !== ipv6
    && (await route({ 'cf-connecting-ip': '198.51.100.71' })) !== ipv4);
  check('Lobby router uses local-dev only without IP headers', (await route({})) === 'lobby:local-dev');

  const ctx = new FakeCtx();
  const lobby = new Lobby(ctx, {});
  const a = await connect(lobby, uuid());
  const b = await connect(lobby, uuid());
  for (const peer of [a, b]) {
    await peer.send('presence_withdraw');
    await peer.send('presence_withdraw');
  }
  const deviceA = uuid(), deviceB = uuid();
  b.inbox.length = 0;
  check('Lobby hidden A first opt-in is ACKed', (await a.send('presence_announce', { deviceId: deviceA, name: 'First visible' })).success);
  await a.waitFor(frame => frame.event === 'presence_list' && frame.payload.devices.length === 1);
  check('Lobby hidden B receives no presence list while A is visible',
    (await b.waitFor(frame => frame.event === 'presence_list', 350)) === null);
  a.inbox.length = 0;
  b.inbox.length = 0;
  check('Lobby later B opt-in is ACKed', (await b.send('presence_announce', { deviceId: deviceB, name: 'Later visible' })).success);
  const both = frame => frame.event === 'presence_list' && frame.payload.devices.length === 2;
  check('Lobby later announce broadcasts both devices to existing A and newcomer B', !!await a.waitFor(both) && !!await b.waitFor(both));
  const wake = new Lobby(ctx, {});
  a.inbox.length = 0;
  b.inbox.length = 0;
  await wake.webSocketMessage(b.server, JSON.stringify({ v: 1, id: 'wake-announce', event: 'presence_announce', payload: { deviceId: deviceB, name: 'After wake' } }));
  check('Lobby announce after reconstruction still broadcasts to both open sockets', !!await a.waitFor(both) && !!await b.waitFor(both));
  a.inbox.length = 0;
  await wake.webSocketMessage(b.server, JSON.stringify({ v: 1, id: 'replacement-announce', event: 'presence_announce', payload: { deviceId: uuid(), name: 'Replacement' } }));
  check('Lobby identity replacement does not leave a ghost device', !!await a.waitFor(frame => both(frame)
    && frame.payload.devices.some(device => device.name === 'Replacement')
    && !frame.payload.devices.some(device => device.name === 'After wake')));
  for (const peer of [a, b]) {
    peer.server.close();
    await wake.webSocketClose(peer.server);
  }
}

// Regression for the red-team heatmap high finding "Nearby invite acceptances
// are forgeable": any present device could send presence_invite_result straight
// at a victim and steer it into an attacker's room. The worker now records
// every outstanding invitation (inviter+invitee bound, nonce, 30s expiry) and
// consumes it atomically — forged, replayed, cross-device, wrong-nonce and
// expired answers must all die, while the honest flow keeps working.
async function runLobbyInviteCorrelation() {
  const ctx = new FakeCtx();
  const lobby = new Lobby(ctx, {});
  const a = await connect(lobby, uuid());
  const b = await connect(lobby, uuid());
  const c = await connect(lobby, uuid());
  const devA = uuid(), devB = uuid(), devC = uuid();
  const trustAnnounceA = { salt: '1'.repeat(32), tag: 'a'.repeat(43) };
  const trustAnnounceB = { salt: '2'.repeat(32), tag: 'b'.repeat(43) };
  await a.send('presence_announce', { deviceId: devA, name: 'Inviter', trust: trustAnnounceA });
  await b.send('presence_announce', { deviceId: devB, name: 'Invitee', trust: trustAnnounceB });
  await c.send('presence_announce', { deviceId: devC, name: 'Attacker' });
  const listFrame = await a.waitFor(frame => frame.event === 'presence_list' && frame.payload.devices.length === 3);
  const tokenOf = name => listFrame.devices.find(d => d.name === name)?.id;
  const tokA = tokenOf('Inviter'), tokB = tokenOf('Invitee'), tokC = tokenOf('Attacker');
  check('invite-correlation: all three tokens present', !!(tokA && tokB && tokC));
  const listedA = listFrame.devices.find(d => d.name === 'Inviter');
  const listedB = listFrame.devices.find(d => d.name === 'Invitee');
  check('nearby-trust: presence list forwards exact rotating recognition tags',
    JSON.stringify(listedA?.trust) === JSON.stringify(trustAnnounceA) && JSON.stringify(listedB?.trust) === JSON.stringify(trustAnnounceB),
    JSON.stringify(listFrame.devices.map(d => d.trust || null)));
  const roomId = uuid();
  const secret = 'x'.repeat(32);
  const fakeNonce = () => crypto.randomUUID().replace(/-/g, '');

  // 1. Forged result with NO outstanding invitation at all — the original attack.
  a.inbox.length = 0;
  const forged = await c.send('presence_invite_result', { to: tokA, accepted: true, roomId, secret, nonce: fakeNonce() });
  check('invite-correlation: forged result rejected', forged.success === false, forged.error || '');
  await sleep(50);
  check('invite-correlation: victim receives nothing forged', !a.inbox.some(f => f.event === 'presence_invite_result'));

  // 2. The honest flow still works end to end.
  const trustInvite = { key: 'k'.repeat(88), challenge: '3'.repeat(32), peerTag: 'p'.repeat(43), proof: 's'.repeat(88), automatic: true };
  const inviteAck = await a.send('presence_invite', { deviceId: tokB, trust: trustInvite });
  check('invite-correlation: invite acked with nonce', inviteAck.success === true && typeof inviteAck.nonce === 'string');
  check('invite-correlation: invite ack carries the bounded answer window', inviteAck.expiresIn === 30_000, inviteAck.expiresIn);
  const invitation = await b.waitFor(frame => frame.event === 'presence_invitation');
  check('invite-correlation: invitation carries the same nonce', invitation?.nonce === inviteAck.nonce);
  check('invite-correlation: invitation carries the bounded answer window', invitation?.expiresIn === 30_000, invitation?.expiresIn);
  check('nearby-trust: invitation forwards exact inviter key material', JSON.stringify(invitation?.trust) === JSON.stringify(trustInvite), JSON.stringify(invitation?.trust || null));
  const stored = ctx.storage.map.get('inv:' + tokB + ':' + tokA);
  check('invite-correlation: stored record binds both parties with created-at and expiry', stored?.inviterToken === tokA && stored?.inviteeToken === tokB && typeof stored?.createdAt === 'number' && stored?.expiresAt > stored?.createdAt, stored);
  check('invite-correlation: stored invitation expires inside the bounded answer window', stored?.expiresAt - stored?.createdAt === 30_000, stored?.expiresAt - stored?.createdAt);
  a.inbox.length = 0;
  const trustResult = { key: 'r'.repeat(88), proof: 'v'.repeat(88) };
  const answer = await b.send('presence_invite_result', { to: tokA, accepted: true, roomId, secret, nonce: inviteAck.nonce, trust: trustResult });
  check('invite-correlation: honest accept succeeds', answer.success === true, answer.error || '');
  const delivered = await a.waitFor(frame => frame.event === 'presence_invite_result', 400);
  check('invite-correlation: inviter receives room credentials', delivered?.roomId === roomId && delivered?.nonce === inviteAck.nonce);
  check('nearby-trust: answer forwards exact invitee key material', JSON.stringify(delivered?.trust) === JSON.stringify(trustResult), JSON.stringify(delivered?.trust || null));

  // 2b. A socket write failure is not delivery. The inviter must be told the
  // invitation itself failed, and an answer write failure must be a definite
  // negative acknowledgement so the invitee can close the room it created.
  const realBSend = b.server.send;
  b.server.send = () => { throw new Error('closing socket'); };
  const undeliveredInvite = await a.send('presence_invite', { deviceId: tokB });
  b.server.send = realBSend;
  check('invite-correlation: undeliverable invitation is not acknowledged as sent', undeliveredInvite.success === false, undeliveredInvite.error || '');
  check('invite-correlation: undeliverable invitation leaves no answerable record', !ctx.storage.map.has('inv:' + tokB + ':' + tokA));

  const inviteForFailedRelay = await a.send('presence_invite', { deviceId: tokB });
  await b.waitFor(frame => frame.event === 'presence_invitation');
  const realASend = a.server.send;
  a.server.send = () => { throw new Error('closing socket'); };
  const undeliveredAnswer = await b.send('presence_invite_result', { to: tokA, accepted: true, roomId, secret, nonce: inviteForFailedRelay.nonce });
  a.server.send = realASend;
  check('invite-correlation: undeliverable answer is not acknowledged as relayed', undeliveredAnswer.success === false, undeliveredAnswer.error || '');

  // 3. Replay of the byte-identical honest answer — consumed, must fail.
  a.inbox.length = 0;
  const replay = await b.send('presence_invite_result', { to: tokA, accepted: true, roomId, secret, nonce: inviteAck.nonce });
  check('invite-correlation: replayed result rejected', replay.success === false, replay.error || '');
  await sleep(50);
  check('invite-correlation: replay delivers nothing', !a.inbox.some(f => f.event === 'presence_invite_result'));

  // 4. A wrong-nonce answer must neither validate NOR burn the real invitation.
  const invite2 = await a.send('presence_invite', { deviceId: tokB });
  const wrong = await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: fakeNonce() });
  check('invite-correlation: wrong nonce rejected', wrong.success === false, wrong.error || '');
  const declineTrust = { key: 'd'.repeat(88), proof: 'u'.repeat(88), untrusted: true };
  a.inbox.length = 0;
  const stillValid = await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: invite2.nonce, trust: declineTrust });
  check('invite-correlation: real invitation survives wrong-nonce noise', stillValid.success === true, stillValid.error || '');
  const declineDelivery = await a.waitFor(frame => frame.event === 'presence_invite_result' && frame.payload?.nonce === invite2.nonce, 400);
  check('nearby-trust: decline forwards exact untrusted recovery marker', JSON.stringify(declineDelivery?.trust) === JSON.stringify(declineTrust), JSON.stringify(declineDelivery || null));

  // 5. Cross-device binding: the attacker cannot answer an invitation meant for B.
  const invite3 = await a.send('presence_invite', { deviceId: tokB });
  const cross = await c.send('presence_invite_result', { to: tokA, accepted: true, roomId, secret, nonce: invite3.nonce });
  check('invite-correlation: cross-device answer rejected', cross.success === false, cross.error || '');
  const legit = await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: invite3.nonce });
  check('invite-correlation: intended invitee still answered', legit.success === true, legit.error || '');

  // 6. Expired invitations die even with the correct nonce.
  const invite4 = await a.send('presence_invite', { deviceId: tokB });
  const key = 'inv:' + tokB + ':' + tokA; // invitee first, then inviter
  const rec = ctx.storage.map.get(key);
  ctx.storage.map.set(key, { ...rec, expiresAt: Date.now() - 1000 });
  const expired = await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: invite4.nonce });
  check('invite-correlation: expired invitation rejected', expired.success === false, expired.error || '');

  // 7. Withdrawal ends the offer. Tokens are deterministic for a device in
  // this DO, so re-announcing would resurrect the old pairing without the
  // explicit invitation cleanup — these two answers must stay invalid.
  const invite5 = await a.send('presence_invite', { deviceId: tokB });
  a.inbox.length = 0;
  await b.send('presence_withdraw');
  const inviteeWithdrawnResult = await a.waitFor(frame => frame.event === 'presence_invite_result' && frame.payload?.nonce === invite5.nonce, 400);
  check('invite-correlation: invitee withdrawal notifies the inviter with the exact nonce',
    inviteeWithdrawnResult?.accepted === false && inviteeWithdrawnResult?.nonce === invite5.nonce,
    JSON.stringify(inviteeWithdrawnResult || null));
  await b.send('presence_announce', { deviceId: devB, name: 'Invitee' });
  const afterInviteeReturn = await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: invite5.nonce });
  check('invite-correlation: invitee withdrawal invalidates invitation', afterInviteeReturn.success === false, afterInviteeReturn.error || '');

  const invite6 = await a.send('presence_invite', { deviceId: tokB });
  b.inbox.length = 0;
  await a.send('presence_withdraw');
  const inviterWithdrawnCancel = await b.waitFor(frame => frame.event === 'presence_invite_cancelled' && frame.payload?.nonce === invite6.nonce, 400);
  check('invite-correlation: inviter withdrawal closes the invitee request with the exact nonce',
    inviterWithdrawnCancel?.from === tokA && inviterWithdrawnCancel?.to === tokB && inviterWithdrawnCancel?.nonce === invite6.nonce,
    JSON.stringify(inviterWithdrawnCancel || null));
  await a.send('presence_announce', { deviceId: devA, name: 'Inviter' });
  const afterInviterReturn = await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: invite6.nonce });
  check('invite-correlation: inviter withdrawal invalidates invitation', afterInviterReturn.success === false, afterInviterReturn.error || '');

  // 7b. Withdrawal cleanup is asynchronous in a Durable Object. Here the
  // invitee answered before choosing Nearby off, but cleanup snapshots the
  // invitation before that answer commits. If the overlapping answer is the
  // acknowledged winner, cleanup must observe the consumed record inside a
  // transaction rather than emit a contradictory synthetic decline from its
  // stale list snapshot.
  ctx.storage.map.delete('invrate:' + tokA);
  const racedCloseoutInvite = await a.send('presence_invite', { deviceId: tokB });
  check('invite-closeout-race: fixture invitation created', racedCloseoutInvite.success === true, racedCloseoutInvite.error || '');
  const realList = ctx.storage.list.bind(ctx.storage);
  let releaseAnswerList;
  let releaseWithdrawalList;
  const answerListGate = new Promise((resolve) => { releaseAnswerList = resolve; });
  const withdrawalListGate = new Promise((resolve) => { releaseWithdrawalList = resolve; });
  let answerListHeld = false;
  let withdrawalListHeld = false;
  ctx.storage.list = (opts) => {
    if (opts?.prefix === 'dev:' && !answerListHeld) {
      answerListHeld = true;
      return answerListGate.then(() => realList(opts));
    }
    if (opts?.prefix === 'dev:' && answerListHeld && !withdrawalListHeld) {
      withdrawalListHeld = true;
      return withdrawalListGate.then(() => realList(opts));
    }
    return realList(opts);
  };
  a.inbox.length = 0;
  const answerPromise = b.send('presence_invite_result', { to: tokA, accepted: true, roomId, secret, nonce: racedCloseoutInvite.nonce });
  for (let i = 0; i < 80 && !answerListHeld; i++) await sleep(10);
  const withdrawalPromise = b.send('presence_withdraw');
  for (let i = 0; i < 80 && !withdrawalListHeld; i++) await sleep(10);
  check('invite-closeout-race: overlapping answer and withdrawal reached cleanup', answerListHeld && withdrawalListHeld,
    JSON.stringify({ answerListHeld, withdrawalListHeld }));
  releaseAnswerList();
  const winningAnswer = await answerPromise;
  releaseWithdrawalList();
  const racedWithdrawal = await withdrawalPromise;
  ctx.storage.list = realList;
  const winningDelivery = await a.waitFor(frame => frame.event === 'presence_invite_result' && frame.payload?.nonce === racedCloseoutInvite.nonce && frame.payload?.accepted === true, 400);
  const contradictoryCloseout = await a.waitFor(frame => frame.event === 'presence_invite_result' && frame.payload?.nonce === racedCloseoutInvite.nonce && frame.payload?.accepted === false, 200);
  check('invite-closeout-race: answer-first is acknowledged and relayed', winningAnswer.success === true && winningDelivery?.roomId === roomId, JSON.stringify({ winningAnswer, winningDelivery }));
  check('invite-closeout-race: answer-first prevents a contradictory withdrawal decline', racedWithdrawal.success === true && contradictoryCloseout === null, JSON.stringify({ racedWithdrawal, contradictoryCloseout }));
  await b.send('presence_announce', { deviceId: devB, name: 'Invitee' });

  // 8. Cancellation consumes a still-pending invitation atomically and tells
  // both sides. A wrong nonce must not burn it; when an answer consumes the
  // offer first, the answer wins the race. The earlier forgery matrix has
  // already spent most of the inviter's minute budget; reset that independent
  // abuse control so this state-machine test is not accidentally testing it.
  ctx.storage.map.delete('invrate:' + tokA);
  const cancelInvite = await a.send('presence_invite', { deviceId: tokB });
  check('invite-cancel: fixture invitation created', cancelInvite.success === true, cancelInvite.error || '');
  a.inbox.length = 0;
  b.inbox.length = 0;
  const cancelAck = await a.send('presence_invite_cancel', { deviceId: tokB, nonce: cancelInvite.nonce });
  check('invite-cancel: cancellation acknowledged', cancelAck.success === true, cancelAck.error || '');
  const cancelAtInviter = await a.waitFor(frame => frame.event === 'presence_invite_cancelled', 400);
  const cancelAtInvitee = await b.waitFor(frame => frame.event === 'presence_invite_cancelled', 400);
  check('invite-cancel: both sides receive the exact cancelled nonce',
    cancelAtInviter?.nonce === cancelInvite.nonce && cancelAtInvitee?.nonce === cancelInvite.nonce,
    JSON.stringify({ cancelAtInviter, cancelAtInvitee }));
  check('invite-cancel: cancelled invitation cannot be answered',
    (await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: cancelInvite.nonce })).success === false);
  check('invite-cancel: cancellation is single-use',
    (await a.send('presence_invite_cancel', { deviceId: tokB, nonce: cancelInvite.nonce })).success === false);

  const wrongCancelInvite = await a.send('presence_invite', { deviceId: tokB });
  check('invite-cancel: wrong nonce cannot cancel',
    (await a.send('presence_invite_cancel', { deviceId: tokB, nonce: fakeNonce() })).success === false);
  check('invite-cancel: invitation survives wrong-nonce cancellation',
    (await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: wrongCancelInvite.nonce })).success === true);

  const racedInvite = await a.send('presence_invite', { deviceId: tokB });
  check('invite-cancel: answer-before-cancel consumes first',
    (await b.send('presence_invite_result', { to: tokA, accepted: false, nonce: racedInvite.nonce })).success === true);
  check('invite-cancel: cancellation loses after consumption',
    (await a.send('presence_invite_cancel', { deviceId: tokB, nonce: racedInvite.nonce })).success === false);

  // 8b. Malformed trust metadata is opaque to the worker but must not be
  // forwarded as a blob: shape validation strips it before relay. Reset the
  // independent abuse control so this shape test is not accidentally testing it.
  ctx.storage.map.delete('invrate:' + tokA);
  const malformedInvite = await a.send('presence_invite', { deviceId: tokC, trust: { key: 'not-a-key', challenge: '3'.repeat(32) } });
  if (malformedInvite.success) {
    const malformedDelivered = await c.waitFor(frame => frame.event === 'presence_invitation' && frame.payload?.nonce === malformedInvite.nonce, 400);
    check('nearby-trust: malformed trust metadata is stripped before forwarding', !!malformedDelivered && !('trust' in malformedDelivered), JSON.stringify(malformedDelivered || null));
  } else {
    check('nearby-trust: malformed trust metadata is stripped before forwarding', false, malformedInvite.error || 'fixture invite failed');
  }

  // 9. Rate limit: ten invites a minute per inviter, the eleventh is refused.
  let rateLimited = false;
  for (let i = 0; i < 12; i++) {
    const r = await a.send('presence_invite', { deviceId: tokC });
    if (r.success === false) { rateLimited = true; break; }
  }
  check('invite-correlation: invite spray is rate limited', rateLimited);

  for (const peer of [a, b, c]) peer.close();
}

await runCorsPreflight();
await runSpaceCors();
await runRoomProtocol();
await runInstantInvitation();
await runLinkJoinAuth();
await runRefreshCode();
await runStayConnected();
await runStayEmptySurvival();
await runStayStaggeredGraceSurvival();
await runOrdinaryStaggeredGraceSurvival();
await runStayEmptyExpiry();
await runFreshCidRejoin();
await runPush();
async function runRegistryRevocationAndExpiryGC() {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    // Shared real Registry shards wired into Room + worker entrypoint.
    const shards = new Map();
    const getShard = (name) => {
      if (!shards.has(name)) {
        const ctx = new FakeCtx();
        shards.set(name, { ctx, reg: new Registry(ctx, {}) });
      }
      return shards.get(name);
    };
    let failUnregister = false;
    let holdUnregister = null;
    let onUnregisterEnter = null;
    const makeRegistryEnv = () => ({
      REGISTRY: {
        idFromName: (name) => name,
        get: (name) => ({
          fetch: async (request) => {
            if (new URL(request.url).pathname === '/unregister') {
              if (onUnregisterEnter) onUnregisterEnter();
              if (holdUnregister) await holdUnregister;
              if (failUnregister) return new Response('unavailable', { status: 503 });
            }
            return getShard(String(name)).reg.fetch(request);
          },
        }),
      },
    });

    // 1. Manual close revokes Registry secret, short alias, and TOTP lookup.
    const env = makeRegistryEnv();
    const roomId = uuid();
    const roomCtx = new FakeCtx();
    const room = new Room(roomCtx, env);
    const creator = await connect(room, roomId);
    const created = await creator.send('create_room', { pid: 'pid-close-revocation-000001' });
    check('close-revocation: room created', created.success === true && created.roomId === roomId);
    const secret = created.secret;
    const createdAt = created.createdAt;

    const shortCode = roomId.replace(/-/g, '').slice(0, 8);
    const totpCode = codeFor(secret, createdAt);
    const beforeShort = await worker.fetch(new Request('https://worker.test/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: shortCode }),
    }), env);
    const beforeShortBody = await beforeShort.json();
    check('close-revocation: /resolve-short returns secret before close', beforeShort.status === 200 && beforeShortBody.roomId === roomId && beforeShortBody.secret === secret);
    const beforeLookup = await worker.fetch(new Request('https://worker.test/lookup', {
      method: 'POST', body: JSON.stringify({ code: totpCode }),
    }), env);
    check('close-revocation: /lookup finds room before close', beforeLookup.status === 200 && (await beforeLookup.json()).roomId === roomId);

    await creator.send('close_room', {});
    const closedEvent = creator.server.sent
      .filter((frame) => typeof frame === 'string')
      .map((frame) => JSON.parse(frame))
      .find((m) => m.event === 'room_closed');
    check('close-revocation: creator receives room_closed', !!closedEvent && closedEvent.payload.reason === 'manual_close');

    const afterShort = await worker.fetch(new Request('https://worker.test/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: shortCode }),
    }), env);
    check('close-revocation: /resolve-short returns 404 after close_room', afterShort.status === 404);
    const afterLookup = await worker.fetch(new Request('https://worker.test/lookup', {
      method: 'POST', body: JSON.stringify({ code: totpCode }),
    }), env);
    check('close-revocation: /lookup returns 404 after close_room', afterLookup.status === 404);

    // 2. Idle expiry (live peer AND empty room) revokes Registry entries.
    const liveExpId = uuid();
    const liveExpCtx = new FakeCtx();
    const liveExpRoom = new Room(liveExpCtx, env);
    const liveCreator = await connect(liveExpRoom, liveExpId);
    await liveCreator.send('create_room', { pid: 'pid-live-expiry-0000000001' });
    const liveExpShort = liveExpId.replace(/-/g, '').slice(0, 8);
    now += 5 * 60 * 60 * 1000 + 60_000;
    await liveExpRoom.alarm();
    const afterLiveExp = await worker.fetch(new Request('https://worker.test/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: liveExpShort }),
    }), env);
    check('expiry-revocation: live idle expiry revokes /resolve-short', afterLiveExp.status === 404);

    const emptyExpId = uuid();
    const emptyExpCtx = new FakeCtx();
    const emptyExpRoom = new Room(emptyExpCtx, env);
    const emptyCreator = await connect(emptyExpRoom, emptyExpId);
    await emptyCreator.send('create_room', { pid: 'pid-empty-expiry-000000001' });
    const emptyExpShort = emptyExpId.replace(/-/g, '').slice(0, 8);
    emptyCreator.client.close(1000, 'test');
    await emptyExpRoom.webSocketClose(emptyCreator.server);
    now += 5 * 60 * 60 * 1000 + 60_000;
    await emptyExpRoom.alarm();
    const afterEmptyExp = await worker.fetch(new Request('https://worker.test/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: emptyExpShort }),
    }), env);
    check('expiry-revocation: empty room expiry revokes /resolve-short', afterEmptyExp.status === 404);

    // 3. Transient Registry failure during close_room schedules retryable alarm.
    const retryId = uuid();
    const retryCtx = new FakeCtx();
    const retryRoom = new Room(retryCtx, env);
    const retryCreator = await connect(retryRoom, retryId);
    await retryCreator.send('create_room', { pid: 'pid-retry-unregister-00001' });
    const retryShort = retryId.replace(/-/g, '').slice(0, 8);
    failUnregister = true;
    await retryCreator.send('close_room', {});
    check('retry-unregister: failed immediate unregister arms retry alarm', retryCtx.storage.alarm !== null && retryCtx.storage.map.has('pendingUnregister'));
    failUnregister = false;
    now += 6_000;
    await retryRoom.alarm();
    const afterRetry = await worker.fetch(new Request('https://worker.test/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: retryShort }),
    }), env);
    check('retry-unregister: alarm retry revokes Registry and clears Room storage', afterRetry.status === 404 && retryCtx.storage.map.size === 0);

    // 4. Conditional unregister: wrong secret and colliding short alias are protected.
    const condCtx = new FakeCtx();
    const condReg = new Registry(condCtx, {});
    const condA = '11223344-aaaa-4bbb-8ccc-111111111111';
    const condB = '11223344-dddd-4eee-8fff-222222222222';
    const secretA = new OTPAuth.Secret({ size: 16 }).base32;
    const secretB = new OTPAuth.Secret({ size: 16 }).base32;
    await condReg.fetch(new Request('http://x/register', {
      method: 'POST', body: JSON.stringify({ roomId: condA, secret: secretA, createdAt: now, expiresAt: now + 3600e3 }),
    }));
    const wrongUnreg = await condReg.fetch(new Request('http://x/unregister', {
      method: 'POST', body: JSON.stringify({ roomId: condA, secret: secretB }),
    }));
    check('conditional-unregister: wrong secret is a no-op', wrongUnreg.status === 200 && (await wrongUnreg.json()).removed === false);
    const stillA = await condReg.fetch(new Request('http://x/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: '11223344' }),
    }));
    check('conditional-unregister: room survives wrong-secret unregister', stillA.status === 200 && (await stillA.json()).roomId === condA);

    await condReg.fetch(new Request('http://x/register', {
      method: 'POST', body: JSON.stringify({ roomId: condB, secret: secretB, createdAt: now, expiresAt: now + 3600e3 }),
    }));
    const unregA = await condReg.fetch(new Request('http://x/unregister', {
      method: 'POST', body: JSON.stringify({ roomId: condA, secret: secretA }),
    }));
    check('conditional-unregister: matching secret removes room A', unregA.status === 200 && (await unregA.json()).removed === true && !condCtx.storage.map.has(`room:${condA}`));
    const stillB = await condReg.fetch(new Request('http://x/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: '11223344' }),
    }));
    check('conditional-unregister: unregistering room A preserves colliding short alias owned by room B', stillB.status === 200 && (await stillB.json()).roomId === condB);
    const repeatUnregA = await condReg.fetch(new Request('http://x/unregister', {
      method: 'POST', body: JSON.stringify({ roomId: condA, secret: secretA }),
    }));
    check('conditional-unregister: repeat unregister is idempotent', repeatUnregA.status === 200 && (await repeatUnregA.json()).removed === false);

    // 5. Alarm-driven expiry GC cleans old day shards (including legacy rows without rexp:).
    const gcCtx = new FakeCtx();
    const gcReg = new Registry(gcCtx, {});
    const gcRoom1 = uuid();
    const gcSecret1 = new OTPAuth.Secret({ size: 16 }).base32;
    const gcExpiry1 = now + 60_000;
    await gcReg.fetch(new Request('http://x/register', {
      method: 'POST', body: JSON.stringify({ roomId: gcRoom1, secret: gcSecret1, createdAt: now, expiresAt: gcExpiry1 }),
    }));
    check('expiry-gc: registering room arms shard alarm at expiresAt', gcCtx.storage.alarm === gcExpiry1);
    // Seed a legacy room + short alias written without an rexp: key.
    const legacyId = uuid();
    const legacySecret = new OTPAuth.Secret({ size: 16 }).base32;
    await gcCtx.storage.put(`room:${legacyId}`, { secret: legacySecret, createdAt: now - 120_000, expiresAt: now - 1_000 });
    await gcCtx.storage.put(`short:${legacyId.replace(/-/g, '').slice(0, 8)}`, { roomId: legacyId, expiresAt: now - 1_000 });
    // Advance past expiry (simulating an old UTC day shard that gets no more lookups) and fire alarm.
    now = gcExpiry1 + 1_000;
    await gcReg.alarm();
    check('expiry-gc: old day shard alarm purges expired room, short, rexp, and legacy rows', gcCtx.storage.map.size === 0 && gcCtx.storage.alarm === null);

    // 6. Concurrent refresh_code during close_room cannot re-register a revoked secret.
    const raceCloseId = uuid();
    const raceCloseCtx = new FakeCtx();
    const raceCloseRoom = new Room(raceCloseCtx, env);
    const raceCreator = await connect(raceCloseRoom, raceCloseId);
    const raceCreated = await raceCreator.send('create_room', { pid: 'pid-race-close-0000000001' });
    let releaseCloseUnreg;
    let markCloseUnregEntered;
    const closeUnregEntered = new Promise((resolve) => { markCloseUnregEntered = resolve; });
    onUnregisterEnter = markCloseUnregEntered;
    holdUnregister = new Promise((resolve) => { releaseCloseUnreg = resolve; });
    const closingPromise = raceCreator.send('close_room', {});
    await closeUnregEntered;
    onUnregisterEnter = null;
    const refreshAck = await raceCreator.send('refresh_code', { secret: raceCreated.secret });
    releaseCloseUnreg();
    holdUnregister = null;
    await closingPromise;
    const afterRaceRefresh = await worker.fetch(new Request('https://worker.test/resolve-short', {
      method: 'POST', body: JSON.stringify({ code: raceCloseId.replace(/-/g, '').slice(0, 8) }),
    }), env);
    check('close-race: refresh_code during close_room is rejected and cannot restore Registry', refreshAck.success === false && afterRaceRefresh.status === 404);

    // 7. Concurrent resume_room during empty-room expiry is rejected with SESSION_EXPIRED.
    const raceExpId = uuid();
    const raceExpCtx = new FakeCtx();
    const raceExpRoom = new Room(raceExpCtx, env);
    const raceExpCreator = await connect(raceExpRoom, raceExpId);
    const raceExpCreated = await raceExpCreator.send('create_room', { pid: 'pid-race-expiry-000000001' });
    raceExpCreator.client.close(1000, 'test');
    await raceExpRoom.webSocketClose(raceExpCreator.server);
    now += 5 * 60 * 60 * 1000 + 60_000;
    let releaseExpUnreg;
    let markExpUnregEntered;
    const expUnregEntered = new Promise((resolve) => { markExpUnregEntered = resolve; });
    onUnregisterEnter = markExpUnregEntered;
    holdUnregister = new Promise((resolve) => { releaseExpUnreg = resolve; });
    const expiringPromise = raceExpRoom.alarm();
    await expUnregEntered;
    onUnregisterEnter = null;
    const returningPeer = await connect(raceExpRoom, raceExpId);
    const resumeAck = await returningPeer.send('resume_room', { secret: raceExpCreated.secret, pid: 'pid-race-expiry-000000001' });
    releaseExpUnreg();
    holdUnregister = null;
    await expiringPromise;
    check('expiry-race: resume_room during empty-room expiry is rejected', resumeAck.success === false && resumeAck.code === 'SESSION_EXPIRED');
  } finally {
    Date.now = realNow;
  }
}

await runLiveIdleExpiry();
await runDisconnectedState();
await runGraceHeartbeat();
await runGraceReclaim();
await runConnectionReclaims();
await runGaplessRelay();
await runRoomV2CredentialEnrollment();
await runStickyBinaryTargets();
await runServerIssuedSocketIdentity();
await runGapFanoutStorage();
await runGapEvictionRejoin();
await runRegistry();
await runRegistryIndexedLookup();
await runRegistryColdPagination();
await runRegistryRegistrationRaces();
await runRateLease();
await runRegistryDayRollover();
await runRegistryRevocationAndExpiryGC();
await runRateLeaseIsolates();
await runDiscoveryProofOfWork();
await runDiscoveryEdgeProofOfWork();
await runMetrics();
await runUncaughtErrors();
await runSpace();
await runSpaceHibernation();
await runSpaceV2Enrollment();
await runSpaceV2Edge();
await runRatings();
await runStatsHonesty();
await runLobbyWithdrawal();
await runLobbySaltRouting();
await runLobbyDiscovery();
await runLobbyInviteCorrelation();

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
