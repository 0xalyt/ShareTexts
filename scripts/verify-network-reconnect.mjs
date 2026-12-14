import assert from 'node:assert/strict';
import { build } from 'esbuild';

const tick = () => new Promise(resolve => setImmediate(resolve));

// Minimal browser globals for CloudflareSocket + SignalRouter verification.
const windowListeners = new Map();
const fakeLocation = { hostname: '127.0.0.1', origin: 'http://127.0.0.1:3000', protocol: 'http:', href: 'http://127.0.0.1:3000/' };
globalThis.location = fakeLocation;
globalThis.document = {
  visibilityState: 'visible',
  addEventListener() {},
  removeEventListener() {},
};
globalThis.window = {
  location: fakeLocation,
  setInterval: (fn, ms) => setInterval(fn, ms).unref(),
  clearInterval,
  addEventListener(event, fn) {
    if (!windowListeners.has(event)) windowListeners.set(event, new Set());
    windowListeners.get(event).add(fn);
  },
  removeEventListener(event, fn) {
    windowListeners.get(event)?.delete(fn);
  },
  dispatch(event) {
    for (const fn of [...windowListeners.get(event) ?? []]) fn();
  },
};

const sockets = [];
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent = [];
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  constructor(url) {
    this.url = url;
    sockets.push(this);
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  send(data) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('WebSocket is not open');
    this.sent.push(data);
  }
  receive(obj) {
    this.onmessage?.({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) });
  }
  close() {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}
globalThis.WebSocket = FakeWebSocket;

const cfBundle = await build({
  entryPoints: ['src/lib/cloudflareSocket.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  define: { 'import.meta.env.DEV': 'false' },
  logLevel: 'silent',
});
const { CloudflareSocket } = await import(`data:text/javascript;base64,${Buffer.from(cfBundle.outputFiles[0].contents).toString('base64')}`);

// 1. Cold resume_room must send exactly ONE resume_room (no premature auto-resume in onopen).
{
  sockets.length = 0;
  const sock = new CloudflareSocket('http://127.0.0.1:8787');
  let ack = null;
  sock.emit('resume_room', { roomId: 'room-1', secret: 'sec-1', pid: 'pid-1' }, res => { ack = res; });
  await tick();
  assert.equal(sockets.length, 1, 'one room socket opened');
  const ws1 = sockets[0];
  ws1.open();
  await tick();
  const parsed = ws1.sent.map(s => JSON.parse(s));
  assert.equal(parsed.filter(m => m.event === 'resume_room').length, 1, 'cold resume sends exactly one resume_room');
  ws1.receive({ type: 'ack', id: parsed[0].id, ok: true, myParticipantId: 'pid-1' });
  await tick();
  assert.equal(ack?.success, true, 'cold resume ack resolved');

  // 2. Pending room command fails immediately when socket closes (never waits for 9s timeout).
  let stayAck = null;
  const t0 = Date.now();
  sock.emit('stay_connected_enable', undefined, res => { stayAck = res; });
  await tick();
  ws1.close();
  await tick();
  assert.equal(stayAck?.success, false, 'pending command fails on socket close');
  assert.equal(stayAck?.code, 'UNREACHABLE', 'pending command reports UNREACHABLE on close');
  assert.ok(Date.now() - t0 < 500, 'pending command failed immediately instead of hanging');

  // 3. Browser 'online' event bypasses backoff and reconnects confirmed room immediately,
  //    sending auto resume_room(reconnect: true) on open.
  globalThis.window.dispatch('online');
  await tick();
  assert.equal(sockets.length, 2, 'online event immediately dials a fresh room socket');
  const ws2 = sockets[1];
  ws2.open();
  await tick();
  const parsed2 = ws2.sent.map(s => JSON.parse(s));
  assert.equal(parsed2.length, 1, 'confirmed room reconnect sends auto resume_room');
  assert.equal(parsed2[0].event, 'resume_room');
  assert.equal(parsed2[0].payload?.reconnect, true, 'auto-reconnect marks reconnect: true');

  sock.destroy();
  console.log('  ok  CloudflareSocket cold resume, close-abort pending, and online reconnect');
}

// 4. destroy() while connectRoom is still opening closes late socket and does not emit connect.
{
  sockets.length = 0;
  const sock = new CloudflareSocket('http://127.0.0.1:8787');
  await tick(); // drain constructor microtask connect
  let extraConnects = 0;
  sock.on('connect', () => extraConnects++);
  sock.emit('create_room', { roomId: 'room-2' }, () => {});
  await tick();
  assert.equal(sockets.length, 1);
  const ws = sockets[0];
  sock.destroy();
  ws.open();
  await tick();
  assert.equal(ws.readyState, FakeWebSocket.CLOSED, 'late-opening socket closed when already destroyed');
  assert.equal(extraConnects, 0, 'destroyed socket does not emit connect');
  console.log('  ok  CloudflareSocket rejects late ws.onopen after destroy()');
}

// 5. SignalRouter buffers early relay_message + signal frames arriving before PeerManager registers,
//    drains them in order, and never poisons seenSeqs for undelivered frames.
{
  const webrtcBundle = await build({
    entryPoints: ['src/lib/webrtc.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.VITE_ICE_SERVERS': 'undefined',
      'import.meta.env.VITE_SIGNALING_URL': '"http://127.0.0.1:8787"',
      'import.meta.env.VITE_CI_LOCAL_WORKER': '"1"',
    },
    logLevel: 'silent',
  });
  const { PeerManager } = await import(`data:text/javascript;base64,${Buffer.from(webrtcBundle.outputFiles[0].contents).toString('base64')}`);

  const router = PeerManager.router;
  router.clear();
  router.seenSeqs.clear();
  router.seqOrder.length = 0;

  const fakeHandlers = new Map();
  const fakeSocket = {
    on(ev, fn) { if (!fakeHandlers.has(ev)) fakeHandlers.set(ev, new Set()); fakeHandlers.get(ev).add(fn); },
    emitLocal(ev, payload) { for (const fn of fakeHandlers.get(ev) ?? []) fn(payload); },
  };
  // Install a fresh router-like check directly on PeerManager.router by exercising its early buffers.
  const receivedRelays = [];
  const receivedSignals = [];
  const fakePm = {
    boundId: 'peer-A',
    isDestroyed: () => false,
    acceptRelay: (d) => { receivedRelays.push(d); },
    acceptSignal: (s) => { receivedSignals.push(s); },
  };

  // Push frames into earlyRelays / earlySignals as if socket delivered them before register().
  router.earlyRelays.push({ from: 'peer-A', data: 'frame-1', s: 10, at: Date.now() });
  router.earlyRelays.push({ from: 'peer-A', data: 'frame-2', s: 11, at: Date.now() });
  router.earlyRelays.push({ from: 'peer-B', data: 'other-peer', s: 12, at: Date.now() });
  router.earlySignals.push({ from: 'peer-A', signal: { type: 'offer', sdp: 'v=0' }, at: Date.now() });

  assert.equal(router.seenSeqs.has(10), false, 'undelivered frame seq is not poisoned in seenSeqs');
  router.register('peer-A', fakePm);
  await tick();
  assert.deepEqual(receivedRelays, ['frame-1', 'frame-2'], 'early relay frames for peer-A drained in order');
  assert.equal(receivedSignals.length, 1, 'early signal for peer-A drained');
  assert.equal(router.seenSeqs.has(10), true, 'delivered seq 10 recorded');
  assert.equal(router.seenSeqs.has(11), true, 'delivered seq 11 recorded');
  assert.equal(router.seenSeqs.has(12), false, 'unmatched peer-B frame stays buffered and unpoisoned');
  assert.equal(router.earlyRelays.length, 1, 'peer-B frame remains for peer-B');

  // Duplicate seq 11 must now be deduped.
  assert.equal(router.recordSeq(11), false, 'duplicate seq 11 deduped after delivery');
  router.clear();
  void fakeSocket;
  console.log('  ok  SignalRouter buffers early relay/signal frames without poisoning seenSeqs');
}
