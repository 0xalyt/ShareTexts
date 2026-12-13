// Live end-to-end proof for the agent push contract documented in
// docs/agent-push.md, against a real `wrangler dev` Worker:
//
//   npm run worker:dev                    # terminal 1 — local signaling on :8787
//   node scripts/verify-agent-push.mjs    # terminal 2 (WORKER_URL to override)
//
// Uses the REAL wire protocol — a room created over the room WebSocket with
// create_room, exactly like verify-worker-live.mjs — then drives the exact
// HTTP requests the docs tell users to paste:
//
//   text push (JSON)        → 200 + messageId, seated device receives the text
//   file push (JSON base64) → 200, multi-chunk fan-out reassembles byte-identical
//   file push (binary body) → 200, X-File-Name honored, bytes intact
//   300 KiB text            → 200, delivered text truncated to exactly 256 KiB
//   no bearer / wrong bearer → 401; unknown room → 404; malformed roomId → 400
//   empty / oversize binary → 400
//   push with NO seated device → 200 anyway — the honest proof that "ok"
//     means server-processed, never delivered-or-read.
//
// Node 22+ (native WebSocket), no dependencies.

import { randomBytes } from 'node:crypto';

const BASE = (process.env.WORKER_URL || 'http://localhost:8787').replace(/\/+$/, '');
const WS = BASE.replace(/^http/, 'ws');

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

class Client {
  constructor() {
    this.ws = null;
    this.waiters = [];
    this.inbox = [];
    this.seq = 0;
  }
  open(roomId) {
    const cid = uuid();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${WS}/ws?room=${roomId}&cid=${cid}`);
      const timer = setTimeout(() => reject(new Error('open timeout')), 8000);
      ws.onopen = () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve({ cid });
      };
      ws.onerror = () => reject(new Error('ws error'));
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        this.inbox.push(msg);
        if (msg.type === 'ack') {
          const w = this.waiters.find((x) => x.event === `ack:${msg.id}`);
          if (w) {
            this.waiters = this.waiters.filter((x) => x !== w);
            w.resolve(msg.ok ? { success: true, ...msg } : { success: false, error: msg.message || msg.error, code: msg.code });
          }
        } else if (msg.type === 'event') {
          for (const w of this.waiters.filter((x) => x.event === msg.event)) w.resolve(msg.payload);
        }
      };
    });
  }
  send(event, payload) {
    const id = `${Date.now().toString(36)}-${this.seq++}`;
    this.ws.send(JSON.stringify({ v: 1, id, event, payload }));
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.event !== `ack:${id}`);
        resolve({ success: false, error: 'ack timeout' });
      }, 8000);
      this.waiters.push({
        event: `ack:${id}`,
        resolve: (r) => { clearTimeout(timer); resolve(r); },
      });
    });
  }
  waitFor(event, pred, timeoutMs = 6000) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      this.waiters.push({
        event,
        resolve: (p) => {
          if (pred && !pred(p)) return; // keep waiting for the matching one
          clearTimeout(timer);
          resolve(p);
        },
      });
    });
  }
  close() {
    try { this.ws.close(); } catch { /* noop */ }
  }
}

/** The exact request shape the docs give users. */
async function pushJson({ roomId, secret, body }) {
  const res = await fetch(`${BASE}/api/push`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ roomId, ...body }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function pushBinary({ roomId, secret, bytes, name, mime }) {
  const url = `${BASE}/api/push?roomId=${encodeURIComponent(roomId)}`;
  const headers = { 'content-type': 'application/octet-stream' };
  if (secret !== null) headers.authorization = `Bearer ${secret}`;
  if (name) headers['x-file-name'] = name;
  if (mime) headers['x-file-mime'] = mime;
  const res = await fetch(url, { method: 'POST', headers, body: bytes });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  console.log(`Worker under test: ${BASE}`);

  // 0. The worker is up.
  const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
  check('GET /health', health?.ok === true, JSON.stringify(health));
  if (!health?.ok) {
    console.error('No worker answering — start one with: npm run worker:dev');
    process.exit(1);
  }

  // 1. Create a real room through the wire protocol, creator seated.
  const roomId = uuid();
  const creator = new Client();
  await creator.open(roomId);
  const created = await creator.send('create_room');
  check('create_room ack carries secret', created.success === true && typeof created.secret === 'string' && /^[A-Z2-7]{26}$/.test(created.secret));
  const secret = created.secret;

  // 2. Text push — the exact JSON shape from docs/agent-push.md example 1.
  const textHit = creator.waitFor('push_message', (p) => p?.kind === 'text');
  const textRes = await pushJson({ roomId, secret, body: { text: 'Hello from curl — check the receiving device.' } });
  check('text push → 200', textRes.status === 200, `status ${textRes.status}`);
  check('text push → ok + uuid messageId', textRes.body?.ok === true && UUID_SHAPE.test(textRes.body?.messageId || ''), JSON.stringify(textRes.body));
  const textMsg = await textHit;
  check('seated device receives the exact text', textMsg?.text === 'Hello from curl — check the receiving device.');
  check('delivered id matches the response messageId', textMsg?.id === textRes.body?.messageId);

  // 3. File push as JSON base64 — docs example 2, multi-chunk (100 KiB → 3 chunks).
  const raw = randomBytes(100 * 1024);
  const dataBase64 = Buffer.from(raw).toString('base64');
  const fileHit = creator.waitFor('push_message', (p) => p?.kind === 'file' && p?.chunkIndex === p?.chunkCount - 1);
  const fileRes = await pushJson({
    roomId,
    secret,
    body: { name: 'notes.bin', mimeType: 'application/octet-stream', dataBase64 },
  });
  check('file push (JSON base64) → 200', fileRes.status === 200, `status ${fileRes.status}`);
  const lastChunk = await fileHit;
  const expectChunks = Math.ceil(raw.length / (45 * 1024));
  check('file fan-out is chunked per the docs', lastChunk?.chunkCount === expectChunks, `chunkCount ${lastChunk?.chunkCount}, expect ${expectChunks}`);
  const parts = creator.inbox
    .filter((m) => m.type === 'event' && m.event === 'push_message' && m.payload?.kind === 'file' && m.payload?.id === fileRes.body?.messageId)
    .sort((a, b) => a.payload.chunkIndex - b.payload.chunkIndex)
    .map((m) => m.payload.dataBase64);
  const joined = Buffer.from(parts.join(''), 'base64');
  check('file reassembles byte-identical', parts.length === expectChunks && joined.length === raw.length && joined.equals(Buffer.from(raw)), `${joined.length} bytes in ${parts.length} chunks`);
  check('file keeps its name', lastChunk?.name === 'notes.bin');

  // 4. Binary body push — the curl --data-binary form.
  const small = new TextEncoder().encode('binary body bytes');
  const binHit = creator.waitFor('push_message', (p) => p?.kind === 'file' && p?.name === 'bin-notes.txt');
  const binRes = await pushBinary({ roomId, secret, bytes: small, name: 'bin-notes.txt', mime: 'text/plain' });
  check('binary push → 200', binRes.status === 200, `status ${binRes.status}`);
  const binChunk = await binHit;
  const binBytes = Buffer.from(binChunk?.dataBase64 || '', 'base64');
  check('binary push bytes arrive intact with X-File-Name', binChunk?.name === 'bin-notes.txt' && binBytes.equals(Buffer.from(small)), `${binBytes.length} bytes`);

  // 5. Text cap honesty: 300 KiB in, exactly 256 KiB delivered, still 200.
  const big = 'x'.repeat(300 * 1024);
  const truncHit = creator.waitFor('push_message', (p) => p?.kind === 'text' && typeof p?.text === 'string' && p.text.length > 1000);
  const truncRes = await pushJson({ roomId, secret, body: { text: big } });
  const truncMsg = await truncHit;
  check('oversize text → 200, not an error', truncRes.status === 200);
  check('delivered text truncated to exactly 256 KiB', truncMsg?.text?.length === 256 * 1024, `${truncMsg?.text?.length} chars`);

  // 6. Auth and shape failures.
  const noAuth = await fetch(`${BASE}/api/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ roomId, text: 'hi' }),
  });
  check('push without bearer → 401', noAuth.status === 401, `status ${noAuth.status}`);
  const wrongAuth = await pushJson({ roomId, secret: 'A'.repeat(26), body: { text: 'hi' } });
  check('push with wrong secret → 401', wrongAuth.status === 401, `status ${wrongAuth.status}`);
  const unknownRoom = await pushJson({ roomId: uuid(), secret, body: { text: 'hi' } });
  check('push to a well-formed but unknown room → 404', unknownRoom.status === 404, `status ${unknownRoom.status}`);
  const malformed = await pushJson({ roomId: 'not-a-uuid', secret, body: { text: 'hi' } });
  check('push with malformed roomId → 400', malformed.status === 400, `status ${malformed.status}`);

  // 7. File size boundaries (binary path — the check is on raw bytes).
  const emptyRes = await pushBinary({ roomId, secret, bytes: new Uint8Array(0), name: 'empty.bin' });
  check('empty file → 400', emptyRes.status === 400, `status ${emptyRes.status}`);
  const oversizeRes = await pushBinary({ roomId, secret, bytes: new Uint8Array(8 * 1024 * 1024 + 1), name: 'big.bin' });
  check('file over 8 MiB → 400', oversizeRes.status === 400, `status ${oversizeRes.status}`);

  // 8. The honesty proof: a push with NO seated device still answers 200.
  //    "ok" means server-processed, never delivered. Room B is created,
  //    then its only socket closes — the room persists as a rejoinable
  //    tombstone with zero live seats.
  const roomB = uuid();
  const alone = new Client();
  await alone.open(roomB);
  const createdB = await alone.send('create_room');
  check('second room created', createdB.success === true);
  alone.close();
  await sleep(1500); // let the close land in the Durable Object
  const dropRes = await pushJson({ roomId: roomB, secret: createdB.secret, body: { text: 'nobody is listening' } });
  check('push with no seated device → 200 anyway (server-processed, not delivered)', dropRes.status === 200 && dropRes.body?.ok === true, `status ${dropRes.status}`);

  creator.close();
  await sleep(200);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error('verify-agent-push crashed:', error?.message || error);
  process.exit(1);
});
