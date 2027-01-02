import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { gotoPage } from './lib.mjs';

const directory = mkdtempSync(path.join(tmpdir(), 'sharetexts-relay-'));
try {
  const stub = 'export const getSocket=()=>globalThis.__relaySocket??({connected:globalThis.__socketConnected!==false,on(){},off(){},emit:(...args)=>{globalThis.__relayFrames?.push(args);if(args[1]?.data instanceof ArrayBuffer)globalThis.__relayTimes?.push(performance.now())}}); export const signalingConfigIssue=()=>null; export const probeSignalingHealth=async()=>"ok"; export const diag=(...args)=>globalThis.__peerDiags?.push(args); export const devLog=()=>{}; export const beginTransferRecord=()=>{}; export const finishTransferRecord=()=>{}; export const recordTransferProgress=()=>{}; export const setCurrentTransport=()=>{}; export const productEvent=()=>{}; export const setDataChannel=()=>{};';
  await build({
    entryPoints: ['src/lib/webrtc.ts', 'src/lib/cloudflareSocket.ts', 'src/lib/crypto.ts', 'src/lib/binaryUtils.ts', 'src/lib/relayBinary.ts', 'src/lib/connectionState.ts', 'src/lib/deferredSocket.ts', 'src/lib/session/socketReady.ts', 'src/lib/fileOffers.ts', 'src/lib/transferMetrics.ts'],
    bundle: true, platform: 'node', format: 'esm', outdir: directory,
    define: { 'import.meta.env': '{}' }, logLevel: 'silent',
    plugins: [{ name: 'browser-services', setup(builder) {
      builder.onResolve({ filter: /^\.{1,2}\/(socket|diag|devlog|transferMetrics|telemetry|netStats)$/ }, args => ({ path: args.path, namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stub }));
    } }],
  });
  writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
  const load = name => import(pathToFileURL(path.join(directory, `${name}.js`)).href);
  const { CloudflareSocket } = await load('cloudflareSocket');
  const { DeferredSocket } = await load('deferredSocket');
  const { ensureSocketConnected } = await load('session/socketReady');
  const { PeerManager, clearTransferState, clearAllTransferState, getPartialInfo } = await load('webrtc');
  const { generateKey, encryptBinaryChunk, encryptText } = await load('crypto');
  const { uuidToBytes, bytesToUuid, hexOf } = await load('binaryUtils');
  const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.equal(hexOf(allBytes), Buffer.from(allBytes).toString('hex'));
  assert.equal(hexOf(allBytes.subarray(17, 29)), '1112131415161718191a1b1c');
  const uuid = '00112233-4455-6677-8899-aabbccddeeff';
  assert.equal(bytesToUuid(uuidToBytes(uuid)), uuid);
  assert.equal(bytesToUuid(Uint8Array.of(...uuidToBytes(uuid), 1)), uuid);
  assert.throws(() => bytesToUuid(allBytes.subarray(0, 15)), TypeError);
  console.log('PASS hex encoding: all byte values, subviews and UUID framing');
  const { relayBinaryFrames, RelayBinaryAssembler, createRelayPacer } = await load('relayBinary');
  assert.equal(typeof createRelayPacer, 'function', 'relay pacing exposes a testable shared-lane scheduler');
  // Token-budget lane pacing: the first frames go immediately, sustained
  // pacing keeps the same 100 fps long-run lane as the old metronome, and a
  // sleeper — the hidden tab Chrome clamps to one wake a second — bursts the
  // budget that accumulated while it was away instead of collapsing to one
  // frame per wake.
  const paced = createRelayPacer();
  assert.equal(paced(0), 0, 'the first relay frame starts immediately');
  assert.equal(paced(1), 0, 'the small initial credit keeps the opening burst free');
  assert.equal(paced(2), 0, 'the initial credit is three frames');
  assert.ok(paced(3) > 0, 'beyond the credit the 100 fps lane rate applies');
  const steady = createRelayPacer();
  assert.equal(steady(0), 0);
  assert.equal(steady(1), 0);
  assert.equal(steady(2), 0);
  const fourthDelay = steady(3);
  assert.ok(fourthDelay > 0 && fourthDelay <= 10, `the lane rate-limits inside one 10 ms frame slot (got ${fourthDelay})`);
  const stalledPacer = createRelayPacer();
  stalledPacer(0); stalledPacer(0); stalledPacer(0);
  stalledPacer(10); stalledPacer(20); stalledPacer(30); stalledPacer(40);
  // One clamped second passes with no frames sent. The budget that
  // accumulated over it — one hundred tokens at the lane rate — must come
  // back as immediate frames, or a backgrounded tab's throughput collapses.
  let burst = 0;
  while (stalledPacer(1030) === 0) burst++;
  assert.ok(burst >= 90 && burst <= 130, `a clamped second returns as a burst inside the Worker budget (got ${burst})`);
  assert.ok(stalledPacer(1030) > 0, 'the burst is bounded — the lane rate resumes once budget is spent');
  const neverNegative = createRelayPacer();
  neverNegative(500);
  assert.ok(neverNegative(100) >= 0, 'a rewound clock can never erode the budget');
  const transport = new CloudflareSocket('http://localhost:8787');
  const received = [];
  transport.on('relay_message', frame => received.push(frame));
  const label = from => transport.handleMessage(JSON.stringify({ type: 'event', event: 'relay_binary', payload: { from } }));
  const raw = new Uint8Array(20).buffer;
  transport.handleMessage(raw);
  assert.equal(received.at(-1).from, undefined);
  label('sender-a'); transport.handleMessage(raw);
  assert.equal(received.at(-1).from, 'sender-a');
  transport.handleMessage(raw);
  assert.equal(received.at(-1).from, undefined);
  label(null); transport.handleMessage(raw);
  assert.equal(received.at(-1).from, undefined);
  let unrelated = 0;
  transport.on('other_event', () => unrelated++);
  label('preserved');
  transport.handleMessage('malformed JSON');
  transport.handleMessage(JSON.stringify({ type: 'event', event: 'other_event', payload: {} }));
  transport.handleMessage(raw);
  assert.equal(unrelated, 1);
  assert.equal(received.at(-1).from, 'preserved');
  label('stale'); transport.closeWs(); transport.handleMessage(raw);
  assert.equal(received.at(-1).from, undefined);
  label('blob-sender'); transport.handleMessage(new Blob([raw]));
  label('next-sender'); transport.handleMessage(raw);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received.at(-1).from, 'blob-sender');
  assert.equal(received.at(-2).from, 'next-sender');
  console.log('PASS relay labels: attributed, legacy raw, malformed, one-shot, reconnect reset, asynchronous Blob');
  const sent = [];
  transport.openRoom = async () => ({ readyState: 1, send: data => sent.push(data) });
  await transport.sendRelay({ roomId: 'room', to: 'selected-peer', data: 'enc:AAAA' });
  assert.equal(JSON.parse(sent[0]).payload.to, 'selected-peer');
  await transport.sendRelay({ roomId: 'room', to: 'selected-peer', data: raw });
  assert.equal(sent.pop(), raw);
  assert.equal(sent.length, 1, 'old Worker receives no target hints');
  assert.equal(await transport.relayBinaryFrameLimit(), 126 * 1024, 'an uncapable Worker keeps the legacy fragment budget');
  transport.handleMessage(JSON.stringify({ type: 'event', event: 'relay_capabilities', payload: { binaryTargets: true, binaryFrameBytes: 132 * 1024 } }));
  assert.equal(await transport.relayBinaryFrameLimit(), 132 * 1024, 'the Worker frame budget reaches the client');
  await transport.sendRelay({ roomId: 'room', to: 'selected-peer', data: raw });
  assert.equal(JSON.parse(sent[1]).event, 'relay_binary_target');
  assert.equal(JSON.parse(sent[1]).payload.to, 'selected-peer');
  assert.equal(sent[2], raw);
  await transport.sendRelay({ roomId: 'room', data: raw });
  assert.equal(sent[3], raw);
  transport.closeWs();
  assert.equal(await transport.relayBinaryFrameLimit(), 126 * 1024, 'the frame budget resets with the connection');
  transport.handleMessage(JSON.stringify({ type: 'event', event: 'relay_capabilities', payload: { binaryTargets: true } }));
  assert.equal(await transport.relayBinaryFrameLimit(), 132 * 1024, 'binary-target Workers already accept the current encrypted chunk whole');
  transport.closeWs();
  await transport.sendRelay({ roomId: 'room', to: 'selected-peer', data: raw });
  assert.equal(sent[4], raw);
  assert.equal(sent.length, 5, 'target capability must reset on reconnect');
  console.log('PASS relay recipient: targeted text, adjacent binary target hint, unchanged legacy bytes');

  const stickyTransport = new CloudflareSocket('http://localhost:8787');
  const stickySent = [];
  stickyTransport.openRoom = async () => ({ readyState: 1, bufferedAmount: 0, send: data => stickySent.push(data) });
  const hintCount = (fromIndex) => stickySent.slice(fromIndex).filter(frame => {
    if (typeof frame !== 'string') return false;
    try { return JSON.parse(frame).event === 'relay_binary_target'; } catch { return false; }
  }).length;
  stickyTransport.handleMessage(JSON.stringify({ type: 'event', event: 'relay_capabilities', payload: { binaryTargets: true } }));
  let sentFrom = stickySent.length;
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-one', data: raw });
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-one', data: raw });
  assert.equal(hintCount(sentFrom), 2, 'a Worker without sticky capability still gets one hint per frame');
  stickyTransport.handleMessage(JSON.stringify({ type: 'event', event: 'relay_capabilities', payload: { binaryTargets: true, stickyBinaryTargets: true } }));
  sentFrom = stickySent.length;
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-one', data: raw });
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-one', data: raw });
  assert.equal(hintCount(sentFrom), 1, 'sticky-capable relay sends one hint for a contiguous recipient run');
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-two', data: raw });
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-two', data: raw });
  assert.equal(hintCount(sentFrom), 2, 'switching sticky recipients sends exactly one new hint');
  await stickyTransport.sendRelay({ roomId: 'room', data: raw });
  await stickyTransport.sendRelay({ roomId: 'room', data: raw });
  assert.equal(hintCount(sentFrom), 3, 'returning to broadcast sends exactly one explicit empty target');
  const broadcastHints = stickySent.slice(sentFrom).filter(frame => typeof frame === 'string').map(frame => JSON.parse(frame));
  assert.equal(broadcastHints.at(-1).payload.to, null, 'the broadcast transition clears the sticky recipient');
  stickyTransport.closeWs();
  stickyTransport.handleMessage(JSON.stringify({ type: 'event', event: 'relay_capabilities', payload: { binaryTargets: true, stickyBinaryTargets: true } }));
  sentFrom = stickySent.length;
  await stickyTransport.sendRelay({ roomId: 'room', to: 'peer-one', data: raw });
  assert.equal(hintCount(sentFrom), 1, 'sticky target memory resets with the room socket');
  stickyTransport.destroy();
  console.log('PASS sticky relay recipient: capability-compatible transition hints');

  const NativeWebSocket = globalThis.WebSocket;
  const roomSockets = [];
  let failedRoomDials = 0;
  const RoomWebSocket = class {
    static OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    frames = [];
    constructor(url) {
      this.url = url;
      roomSockets.push(this);
      queueMicrotask(() => {
        if (failedRoomDials > 0) { failedRoomDials--; this.readyState = 3; this.onclose?.(); }
        else { this.readyState = 1; this.onopen?.(); }
      });
    }
    send(frame) {
      this.frames.push(frame);
      if (typeof frame !== 'string') return;
      const request = JSON.parse(frame);
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'ack', id: request.id, ok: true, secret: 'test-secret' }) }));
    }
    close() { this.readyState = 3; queueMicrotask(() => this.onclose?.()); }
  };
  globalThis.WebSocket = RoomWebSocket;
  const reused = new CloudflareSocket('http://localhost:8787');
  try {
    const create = roomId => new Promise(resolve => reused.emit('create_room', { roomId, pid: 'same-logical-device' }, resolve));
    assert.equal((await create('first-room')).success, true);
    await reused.sendClose();
    assert.equal((await create('second-room')).success, true);
    await assert.doesNotReject(reused.sendRelay({ roomId: 'second-room', data: 'new room text' }),
      'explicitly opening another room must restore relay sends after an intentional close');
    const secondRoom = roomSockets.at(-1);
    assert.ok(secondRoom.frames.some(frame => JSON.parse(frame).payload?.data === 'new room text'));
    secondRoom.close();
    await new Promise(resolve => setTimeout(resolve, 1050));
    assert.equal(roomSockets.length, 3, 'a new room also restores automatic reconnect after its own unexpected disconnect');
    assert.equal(new URL(roomSockets.at(-1).url).searchParams.get('cid'), null,
      'client WebSocket handshakes must not send a client-chosen connection ID');
    assert.equal(new URL(roomSockets.at(-1).url).searchParams.get('room'), 'second-room');
    assert.ok(roomSockets.at(-1).frames.some(frame => {
      const request = JSON.parse(frame);
      return request.event === 'resume_room' && request.payload?.reconnect === true && request.payload?.pid === 'same-logical-device';
    }), 'automatic socket replacement must request peer recovery even when the old Worker seat has not entered grace');
    await reused.sendRelay({ roomId: 'second-room', data: raw });
    assert.equal(roomSockets.at(-1).frames.at(-1), raw);
  } finally {
    await reused.sendClose();
    globalThis.WebSocket = NativeWebSocket;
  }
  console.log('PASS room reuse: close, create another room, relay text/file and reconnect without page reload');

  const NativeDocument = globalThis.document;
  let restoreVisibility;
  globalThis.document = { visibilityState: 'visible', addEventListener: (_event, callback) => { restoreVisibility = callback; }, removeEventListener() {} };
  globalThis.WebSocket = RoomWebSocket;
  const failedRestore = new CloudflareSocket('http://localhost:8787');
  failedRestore.classifyFailure = async () => 'offline';
  const restoredFacade = new DeferredSocket(async () => () => failedRestore);
  globalThis.__relaySocket = restoredFacade;
  try {
    await new Promise(setImmediate);
    await ensureSocketConnected(50);
    const beforeRestore = roomSockets.length;
    failedRoomDials = 1;
    const result = await new Promise(resolve => failedRestore.emit('resume_room', { roomId: 'forgotten-room', secret: 'old-secret', pid: 'old-device' }, resolve));
    assert.equal(result.success, false, 'the restore owner is told to clear its rejected stored session');
    await new Promise(resolve => setTimeout(resolve, 1050));
    assert.equal(roomSockets.length, beforeRestore + 1,
      'a failed initial restore must not reclaim a phantom seat after the UI discarded its saved session');
    restoreVisibility();
    await new Promise(setImmediate);
    assert.equal(roomSockets.length, beforeRestore + 1, 'returning to the tab must not resurrect an unconfirmed room');
    await ensureSocketConnected(50);
    const created = await new Promise(resolve => restoredFacade.emit('create_room', { roomId: 'deliberate-new-room' }, resolve));
    assert.equal(created.success, true, 'a new user command must reconnect after the rejected initial restore');
    restoredFacade.emit('close_room');
    await new Promise(setImmediate);
    await ensureSocketConnected(50);
    const joined = await new Promise(resolve => restoredFacade.emit('join_with_link', { roomId: 'another-room', secret: 'another-secret' }, resolve));
    assert.equal(joined.success, true, 'pairing must also work after intentionally leaving the previous room');
  } finally {
    restoredFacade.destroy();
    delete globalThis.__relaySocket;
    globalThis.document = NativeDocument;
    globalThis.WebSocket = NativeWebSocket;
  }
  console.log('PASS failed initial restore: no phantom rejoin, but explicit create/join works through the real readiness gate and lazy facade');

  const legacySocket = Object.assign(new EventEmitter(), { connected: false });
  let finishLoading;
  const legacyFacade = new DeferredSocket(() => new Promise(resolve => { finishLoading = () => resolve(() => legacySocket); }));
  globalThis.__relaySocket = legacyFacade;
  try {
    let ready = false;
    const waiting = ensureSocketConnected(1000).then(() => { ready = true; });
    await new Promise(setImmediate);
    assert.equal(ready, false, 'an unloaded transport must not claim command readiness');
    finishLoading();
    await new Promise(setImmediate);
    assert.equal(ready, false, 'a non-lazy transport must still await its native connection');
    legacySocket.connected = true;
    legacySocket.emit('connect');
    await waiting;
  } finally {
    legacyFacade.destroy();
    delete globalThis.__relaySocket;
  }
  console.log('PASS readiness boundary: unloaded and non-lazy transports retain their real connection gate');

  const capableTransport = {
    connected: true,
    on() {}, off() {}, emit() {},
    relayBinaryFrameLimit: () => 132 * 1024,
  };
  const capableFacade = new DeferredSocket(async () => () => capableTransport);
  assert.equal(await capableFacade.relayBinaryFrameLimit(), 132 * 1024, 'the lazy facade forwards the Worker frame budget');
  capableFacade.destroy();
  console.log('PASS relay frame budget: lazy transport forwarding');

  globalThis.WebSocket = RoomWebSocket;
  const recovery = new CloudflareSocket('http://localhost:8787');
  recovery.classifyFailure = async () => 'offline';
  try {
    await new Promise(resolve => recovery.emit('create_room', { roomId: 'dial-recovery' }, resolve));
    const beforeFailure = roomSockets.length;
    recovery.closeWs();
    recovery.scheduleReconnect(); // The native-flush watchdog schedules this retry.
    failedRoomDials = 1;
    await assert.rejects(recovery.sendRelay({ roomId: 'dial-recovery', data: 'queued behind stalled frame' }), /offline/);
    await new Promise(resolve => setTimeout(resolve, 2150)); // Second attempt uses the existing 2s backoff.
    assert.equal(roomSockets.length, beforeFailure + 2,
      'a queued relay dial that consumes the scheduled retry must restore automatic retry when its own handshake fails');
    assert.equal(recovery.connected, true);
    recovery.closeWs();
    const beforeConcurrent = roomSockets.length;
    await Promise.all([
      recovery.sendSignal({ roomId: 'dial-recovery', signal: { candidate: 'one' } }),
      recovery.sendSignal({ roomId: 'dial-recovery', signal: { candidate: 'two' } }),
      recovery.sendRelay({ roomId: 'dial-recovery', data: 'after recovery' }),
    ]);
    assert.equal(roomSockets.length, beforeConcurrent + 1, 'concurrent recovery sends must share one native room dial');
    recovery.closeWs();
    const beforeClose = roomSockets.length;
    failedRoomDials = 1;
    await recovery.sendClose();
    await new Promise(resolve => setTimeout(resolve, 1050));
    assert.equal(roomSockets.length, beforeClose + 1, 'an intentional close that cannot dial must not reopen its abandoned room');
    assert.equal(recovery.currentRoom, null, 'leaving forgets the room even while its transport is unavailable');
  } finally {
    await recovery.sendClose();
    globalThis.WebSocket = NativeWebSocket;
  }
  console.log('PASS queued relay recovery: failed opportunistic dial cannot cancel automatic retry; concurrent sends share one dial');

  const stalled = new CloudflareSocket('http://localhost:8787');
  let stalledError;
  let afterStallError;
  let afterStallDelivered = false;
  let disconnected = false;
  const stalledWs = { readyState: 1, bufferedAmount: 0, send() { this.bufferedAmount = 1200 * 1024; }, close() { this.readyState = 3; this.bufferedAmount = 0; } };
  const replacementWs = { readyState: 1, bufferedAmount: 0, send() { afterStallDelivered = true; }, close() {} };
  stalled.currentRoom = 'stalled'; stalled.ws = stalledWs;
  stalled.openRoom = async () => stalled.ws ?? (stalled.ws = replacementWs);
  stalled.on('disconnect', () => { disconnected = true; });
  let flushClock = 0;
  const realNow = performance.now;
  performance.now = () => flushClock;
  try {
    const stuckFlush = stalled.sendRelay({ roomId: 'stalled', data: raw }).catch(error => { stalledError = error; });
    const followingFlush = stalled.sendRelay({ roomId: 'stalled', data: 'next recipient' }).catch(error => { afterStallError = error; });
    await new Promise(resolve => setImmediate(resolve));
    flushClock = 20000; stalledWs.bufferedAmount = 1190 * 1024;
    await new Promise(resolve => setTimeout(resolve, 15));
    flushClock = 40000; stalledWs.bufferedAmount = 1180 * 1024;
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(stalledError, undefined, 'a slow but draining upload is not limited by a total flush deadline');
    flushClock = 71000;
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.ok(stalledError instanceof Error, 'a native socket making no progress for 30 seconds must release the relay queue');
    await stuckFlush; await followingFlush;
    assert.equal(disconnected, true, 'a wedged socket is retired so the room can reconnect');
    assert.equal(stalledWs.readyState, 3);
    assert.equal(afterStallError, undefined);
    assert.equal(afterStallDelivered, true, 'another recipient can send through a replacement socket instead of hanging forever');
  } finally {
    stalled.destroy(); stalledWs.bufferedAmount = 0;
    performance.now = realNow;
  }
  console.log('PASS relay stall recovery: progress extends flush, inactivity replaces socket and unblocks following recipients');

  const burstPressure = new CloudflareSocket('http://localhost:8787');
  const burstWs = { readyState: 1, bufferedAmount: 0, send() { this.bufferedAmount = 4 * 132 * 1024; } };
  burstPressure.currentRoom = 'pressure';
  burstPressure.ws = burstWs;
  burstPressure.openRoom = async () => burstWs;
  let burstFlushed = false;
  const burstFlush = burstPressure.sendRelay({ roomId: 'pressure', data: raw }).then(() => { burstFlushed = true; });
  await new Promise(resolve => setImmediate(resolve));
  const burstFlushedImmediately = burstFlushed;
  burstWs.bufferedAmount = 0;
  await burstFlush;
  assert.equal(burstFlushedImmediately, true, 'four maximum relay frames must fit inside the bounded native high water');
  burstPressure.destroy();

  const pressure = new CloudflareSocket('http://localhost:8787');
  const pressureFrames = [];
  const pressureWs = { readyState: 1, bufferedAmount: 0, send(data) { pressureFrames.push(data); this.bufferedAmount = 1200 * 1024; } };
  pressure.currentRoom = 'pressure';
  pressure.ws = pressureWs;
  pressure.openRoom = async () => pressureWs;
  let flushed = false;
  const firstFlush = pressure.sendRelay({ roomId: 'pressure', data: raw }).then(() => { flushed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(flushed, false, 'a relay frame is not flushed while the browser WebSocket queue exceeds the bounded relay high water');
  const queuedCancel = new AbortController();
  const cancelledFlush = pressure.sendRelay({ roomId: 'pressure', data: raw }, queuedCancel.signal).catch(error => error);
  const lastFlush = pressure.sendRelay({ roomId: 'pressure', data: raw });
  const cancelReason = new Error('cancel queued relay');
  queuedCancel.abort(cancelReason);
  assert.equal(await cancelledFlush, cancelReason, 'Cancel must reject immediately, even behind another slow recipient');
  assert.equal(pressureFrames.length, 1, 'cancelling a queued recipient must not release a later frame past the still-buffered head');
  pressureWs.bufferedAmount = 0;
  await firstFlush;
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(pressureFrames.length, 2, 'the cancelled recipient must never put its bytes on the wire');
  pressureWs.bufferedAmount = 0;
  await lastFlush;

  const pressureKey = await generateKey('pressure-secret');
  // Encryption + relay queue setup is asynchronous: on a loaded machine the
  // first frame reaches the fake socket after more than a fixed 25ms sleep.
  // Poll for the backpressure state instead of racing it.
  const waitForNativeBuffered = async () => {
    const deadline = Date.now() + 5000;
    while (pressureWs.bufferedAmount <= 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  const pressurePeer = new PeerManager('pressure', 'secret', false, pressureKey);
  pressurePeer.peerFileAcks = true;
  pressurePeer.peerRelayFragments = false;
  const pressureControls = [];
  pressurePeer.sendControl = async packet => { pressureControls.push(packet); };
  globalThis.__relaySocket = pressure;
  const pressureId = crypto.randomUUID();
  const pressureSend = pressurePeer.sendFile(new File(['slow uplink'], 'slow.txt'), pressureId);
  await waitForNativeBuffered();
  assert.ok(pressureWs.bufferedAmount > 0);
  assert.equal(pressureControls.some(packet => packet.type === 'resume_query'), false,
    'the receiver-confirmation deadline must not start behind file bytes still queued on a slow WebSocket');
  pressureWs.bufferedAmount = 256 * 1024;
  await new Promise(resolve => setTimeout(resolve, 25));
  const pressureQuery = pressureControls.find(packet => packet.type === 'resume_query');
  assert.ok(pressureQuery, 'EOF proof starts once the transport drains inside the bounded relay high water');
  pressurePeer.routeControl({ type: 'ack', transferId: pressureId, received: 1, complete: true, requestId: pressureQuery.requestId });
  await pressureSend;
  pressurePeer.destroy();
  delete globalThis.__relaySocket;
  console.log('PASS slow relay: native-buffer backpressure, immediate queued Cancel, FIFO isolation and receiver proof after drain');

  globalThis.__relaySocket = pressure;
  const interruptedPeer = new PeerManager('pressure', 'secret', false, pressureKey);
  interruptedPeer.peerFileAcks = false;
  interruptedPeer.peerRelayFragments = false;
  interruptedPeer.sendControl = async () => {};
  const droppedSend = interruptedPeer.sendFile(new File(['socket closes during native flush'], 'drop.txt'), crypto.randomUUID()).catch(error => error);
  await waitForNativeBuffered();
  assert.ok(pressureWs.bufferedAmount > 0, 'precondition: file frame is waiting on the native socket');
  pressureWs.readyState = 3;
  assert.equal((await droppedSend)?.name, 'TransferInterruptedError', 'a relay disconnect must remain automatically resumable, not become a permanent failure');
  interruptedPeer.destroy();
  pressureWs.readyState = 1; pressureWs.bufferedAmount = 0;

  const cancelledPeer = new PeerManager('pressure', 'secret', false, pressureKey);
  cancelledPeer.peerFileAcks = false;
  cancelledPeer.peerRelayFragments = false;
  cancelledPeer.sendControl = async () => {};
  const cancelId = crypto.randomUUID();
  const activeCancel = cancelledPeer.sendFile(new File(['cancel native flush'], 'cancel-native.txt'), cancelId).catch(error => error);
  await waitForNativeBuffered();
  assert.ok(pressureWs.bufferedAmount > 0);
  const beforeCancel = pressureFrames.length;
  cancelledPeer.cancelTransfer(cancelId);
  assert.equal((await activeCancel)?.name, 'TransferCancelledError', 'native AbortError must preserve the engine Cancelled state and saved-source cleanup');
  const afterCancel = pressure.sendRelay({ roomId: 'pressure', data: raw });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pressureFrames.length, beforeCancel, 'an already-queued cancelled frame keeps its native FIFO place until it drains');
  pressureWs.bufferedAmount = 0;
  await new Promise(resolve => setTimeout(resolve, 15));
  pressureWs.bufferedAmount = 0;
  await afterCancel;
  cancelledPeer.destroy();
  delete globalThis.__relaySocket;
  console.log('PASS native relay file outcomes: disconnect is Interrupted, active Cancel is Cancelled, later recipients keep FIFO isolation');

  const clockPeer = new PeerManager('proof-clock', 'secret', false, pressureKey);
  clockPeer.peerFileAcks = true;
  clockPeer.dc = { readyState: 'open', bufferedAmount: 0, send() {}, close() {} };
  let releaseQuery;
  let heldQuery;
  clockPeer.sendControl = async packet => {
    if (packet.type === 'resume_query') {
      heldQuery = packet;
      await new Promise(resolve => { releaseQuery = resolve; });
    }
  };
  const realTimeout = globalThis.setTimeout;
  let proofDeadlines = 0;
  globalThis.setTimeout = (fn, delay, ...args) => { if (delay === 30000) proofDeadlines++; return realTimeout(fn, delay, ...args); };
  const clockId = crypto.randomUUID();
  const clockSend = clockPeer.sendFile(new File(['proof request waiting for transport'], 'clock.txt'), clockId);
  await new Promise(resolve => realTimeout(resolve, 25));
  assert.ok(heldQuery);
  assert.equal(proofDeadlines, 0, 'receiver deadline excludes time the confirmation request spends queued behind other relay traffic');
  releaseQuery();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(proofDeadlines, 1, 'receiver response timeout starts only after the query actually flushes');
  clockPeer.routeControl({ type: 'ack', transferId: clockId, received: 1, complete: true, requestId: heldQuery.requestId });
  await clockSend;
  clockPeer.destroy();
  globalThis.setTimeout = realTimeout;

  const batch = new CloudflareSocket('http://localhost:8787');
  const textTimes = [];
  const batchWs = { readyState: 1, bufferedAmount: 0, send(data) { textTimes.push(performance.now()); } };
  batch.currentRoom = 'batch'; batch.ws = batchWs; batch.openRoom = async () => batchWs;
  await Promise.all(Array.from({ length: 150 }, (_, i) => batch.sendRelay({ roomId: 'batch',
    to: i % 2 ? 'tablet' : 'laptop', data: JSON.stringify({ type: i % 2 ? 'resume_query' : 'metadata', i }) })));
  assert.equal(textTimes.length, 150, 'every metadata/control frame is flushed');
  for (const begin of textTimes) assert.ok(textTimes.filter(time => time >= begin && time < begin + 10000).length <= 120,
    'metadata and confirmation requests across recipients must share the Worker 120-text-frames/10s bucket');
  globalThis.__relaySocket = batch;
  const ackPeer = new PeerManager('batch', 'secret', false, pressureKey);
  const beforeAcks = textTimes.length;
  const ack = { type: 'ack', transferId: crypto.randomUUID(), received: 1, complete: true, requestId: 'same-proof-request' };
  await Promise.all(Array.from({ length: 20 }, () => ackPeer.sendControl(ack)));
  assert.equal(textTimes.length - beforeAcks, 1, 'duplicate proof polls must not amplify the receiver ACK queue under text backpressure');
  ackPeer.destroy();
  delete globalThis.__relaySocket;
  console.log('PASS relay text budget: mixed metadata/confirmation fan-out, post-flush deadline and coalesced proof replies');

  const key = await generateKey('relay-regression-secret');
  const cancelling = new PeerManager('cancel-recovery', 'secret', false, key);
  let beganQuery;
  const queried = new Promise(resolve => { beganQuery = resolve; });
  cancelling.send = async () => {};
  cancelling.sendControl = async packet => { if (packet.type === 'resume_query') beganQuery(); };
  let startedBytes = 0;
  cancelling.onLocalQueueStart = () => startedBytes++;
  const cancelledId = crypto.randomUUID();
  const recovered = cancelling.resumeTransfer('{}', new File(['retained bytes'], 'cancel.txt'), cancelledId);
  const outcome = recovered.then(() => null, error => error);
  await queried;
  cancelling.cancelTransfer(cancelledId);
  const cancelledError = await outcome;
  assert.equal(cancelledError?.name, 'TransferCancelledError', 'Cancel during the resume query must reject recovery');
  assert.equal(startedBytes, 0, 'a cancelled recovery must never start a new byte send loop');
  cancelling.destroy();
  console.log('PASS recovery cancellation: Cancel during offset negotiation prevents byte sends');
  const complete = [];
  let progress = 0;
  const peer = Object.assign(new PeerManager('relay-test', 'secret', false, key), {
    cryptoKey: key, onFileComplete: (id, blob) => complete.push({ id, blob }), onFileProgress: () => progress++,
  });
  const controls = [], contents = [];
  peer.sendControl = async frame => { controls.push(frame); };
  peer.onMessage = frame => contents.push(frame);
  const incomingText = async value => peer.handleIncomingData(JSON.stringify({ version: 1, type: 'chunk',
    transferId: crypto.randomUUID(), sequence: 0, total: 1, payload: await encryptText(JSON.stringify(value), key) }));
  for (const type of ['resume_query', 'bye', 'future_control']) await incomingText({ type, transferId: 'control-only' });
  assert.equal(contents.length, 0, 'encrypted relay controls, including resume_query, must never reach the chat handler');
  assert.ok(controls.some(frame => frame.type === 'ack' && frame.transferId === 'control-only'));
  const typedJson = { id: crypto.randomUUID(), sender: 'partner', text: '{"type":"resume_query"}' };
  await incomingText(typedJson);
  assert.deepEqual(JSON.parse(contents.at(-1)), typedJson, 'actual user-authored JSON remains ordinary content');
  console.log('PASS relay control demux: resume query, bye and unknown controls stay out of chat; user JSON is preserved');
  const fullPacket = new Uint8Array(131120);
  fullPacket.set(uuidToBytes(crypto.randomUUID()));
  for (let i = 20; i < fullPacket.length; i++) fullPacket[i] = i % 251;
  const fragments = relayBinaryFrames(fullPacket.buffer);
  assert.ok(fragments.length > 1);
  assert.ok(fragments.every(frame => frame.byteLength <= 126 * 1024));
  const assembly = new RelayBinaryAssembler();
  assert.equal(assembly.push(fragments[1]), null);
  assert.equal(assembly.push(fragments[1]), null);
  assert.equal(assembly.push(fragments[0]), null);
  assert.deepEqual(new Uint8Array(assembly.push(fragments[2])), fullPacket);
  assert.equal(assembly.push(raw), raw);
  assert.equal(assembly.push(new ArrayBuffer(0)).byteLength, 0);
  const malformed = fragments[0].slice(0);
  new DataView(malformed).setUint32(32, 1, true);
  assert.equal(assembly.push(malformed), null);
  new DataView(malformed).setUint32(28, 0xffffffff, true);
  assert.equal(assembly.push(malformed), null);
  assert.equal(assembly.push(fragments[0].slice(0, 12)), null);
  assembly.push(fragments[0]); assembly.clear();
  assert.equal(assembly.push(fragments[1]), null);
  assert.equal(assembly.push(fragments[2]), null);
  // A chunk just over 132 KiB is still a legal fragmentable packet. A relay
  // batch is larger still: it flushes at 512 KiB and includes the chunk that
  // crossed that line, so reassembly must accept the whole batch.
  const overChunk = new Uint8Array(132 * 1024 + 1);
  overChunk.set(uuidToBytes(crypto.randomUUID()));
  const overChunkFrames = relayBinaryFrames(overChunk.buffer);
  assert.ok(overChunkFrames.length > 1);
  const batchSized = new Uint8Array(616110);
  batchSized.set(uuidToBytes(crypto.randomUUID()));
  for (let i = 20; i < batchSized.length; i++) batchSized[i] = i % 251;
  const batchFrames = relayBinaryFrames(batchSized.buffer, 520 * 1024);
  assert.ok(batchFrames.length > 1);
  assert.ok(batchFrames.every(frame => frame.byteLength <= 520 * 1024));
  const batchAssembly = new RelayBinaryAssembler();
  let rebuilt = null;
  for (const frame of batchFrames) rebuilt = batchAssembly.push(frame) ?? rebuilt;
  assert.deepEqual(new Uint8Array(rebuilt), batchSized);
  assert.throws(() => relayBinaryFrames(new ArrayBuffer(512 * 1024 + 132 * 1024 + 4096 + 1)), RangeError);
  peer.relayCapabilityWaiters = new Set();
  peer.routeControl({ type: 'hello', features: ['relay-fragments-v1'] });
  assert.equal(peer.peerRelayFragments, true);
  peer.routeControl({ type: 'hello', features: ['resume'] });
  assert.equal(peer.peerRelayFragments, false);
  globalThis.__relayFrames = [];
  await peer.sendRelayBinary(fullPacket.buffer);
  assert.equal(globalThis.__relayFrames.length, 1);
  assert.equal(globalThis.__relayFrames[0][1].data, fullPacket.buffer);
  globalThis.__relayFrames = [];
  peer.peerRelayFragments = null;
  const waitingForHello = peer.sendRelayBinary(fullPacket.buffer);
  assert.equal(globalThis.__relayFrames.length, 0);
  peer.routeControl({ type: 'hello', features: ['relay-fragments-v1'] });
  await waitingForHello;
  assert.equal(globalThis.__relayFrames.length, 3);
  assert.ok(globalThis.__relayFrames.every(([, frame]) => frame.data.byteLength <= 126 * 1024));
  delete globalThis.__relayFrames;
  console.log('PASS relay fragmentation: bounded frames, exact out-of-order reassembly, duplicates, empty/legacy, malformed bounds, reset, legacy capability fallback');

  // Direct DataChannel SCTP maxMessageSize (RFC 8831 §6.6) fragmentation
  const sctp64k = 64 * 1024;
  const dcFrames = relayBinaryFrames(fullPacket.buffer, sctp64k);
  assert.ok(dcFrames.length >= 3, '64 KiB SCTP limit splits 128 KiB chunk into >= 3 frames');
  assert.ok(dcFrames.every(frame => frame.byteLength <= sctp64k), 'every direct fragment fits within maxMessageSize');
  const dcAssembly = new RelayBinaryAssembler();
  for (let i = dcFrames.length - 1; i >= 1; i--) assert.equal(dcAssembly.push(dcFrames[i]), null);
  assert.deepEqual(new Uint8Array(dcAssembly.push(dcFrames[0])), fullPacket, 'direct SCTP fragments reassemble byte-identically out of order');
  assert.throws(() => relayBinaryFrames(fullPacket.buffer, 512), RangeError, 'frame limit below header + min slice rejects cleanly');

  peer.routeControl({ type: 'hello', features: ['relay-fragments-v1', 'dc-fragments-v1'] });
  assert.equal(peer.peerDcFragments, true);
  peer.routeControl({ type: 'hello', features: ['relay-fragments-v1'] });
  assert.equal(peer.peerDcFragments, false);

  // End-to-end direct DataChannel fragmented receive + legacy fallback
  const dcSent = [];
  const dcPeer = Object.assign(new PeerManager('dc-sctp', 'secret', true, key), {
    pc: { sctp: { maxMessageSize: sctp64k } },
    peerDcFragments: true,
    peerFileAcks: false,
    peerFileOffers: false,
    linkTransport: 'direct',
    isRelayFallback: false,
  });
  const fakeDc = {
    readyState: 'open',
    bufferedAmount: 0,
    binaryType: 'arraybuffer',
    send(data) { dcSent.push(data); },
  };
  dcPeer.dc = fakeDc;
  const dcRx = new PeerManager('dc-sctp', 'secret', false, key);
  const rxCompleted = new Promise(resolve => { dcRx.onFileComplete = (_id, blob) => resolve(blob); });
  const fakeRxDc = { readyState: 'open', binaryType: 'arraybuffer', bufferedAmountLowThreshold: 0, send() {} };
  dcRx.dc = fakeRxDc;
  dcRx.setupDataChannel(fakeRxDc);
  const directBytes = new Uint8Array(128 * 1024 + 4096);
  for (let i = 0; i < directBytes.length; i++) directBytes[i] = (i * 29) & 0xff;
  const directFile = new File([directBytes], 'sctp-64k.bin', { type: 'application/octet-stream' });
  const directTransferId = crypto.randomUUID();
  dcRx.expectBinaryTransfer(directTransferId, 2);
  const relayCallsDuringDirect = [];
  dcPeer.sendRelayBinary = async () => { relayCallsDuringDirect.push(1); };
  dcPeer.sendControl = async () => {};
  await dcPeer.sendFile(directFile, directTransferId, 0, new AbortController(), true);
  assert.equal(relayCallsDuringDirect.length, 0, 'capable peer stays on direct DataChannel when SCTP maxMessageSize is 64 KiB');
  const binaryDcFrames = dcSent.filter(x => x instanceof ArrayBuffer);
  assert.ok(binaryDcFrames.length >= 4, 'oversized chunks were fragmented over direct DataChannel');
  assert.ok(binaryDcFrames.every(f => f.byteLength <= sctp64k), 'every direct DataChannel binary frame respects SCTP maxMessageSize');
  for (const frame of dcSent) fakeRxDc.onmessage({ data: frame });
  const receivedDirect = new Uint8Array(await (await rxCompleted).arrayBuffer());
  assert.deepEqual(receivedDirect, directBytes, 'direct DataChannel reassembled file matches original bytes');

  // Legacy peer without dc-fragments-v1 falls back to relay instead of sending STFRAG01 over dc
  const legacyDcSent = [];
  const legacyRelaySent = [];
  const legacyPeer = Object.assign(new PeerManager('dc-legacy', 'secret', true, key), {
    pc: { sctp: { maxMessageSize: sctp64k } },
    peerDcFragments: false,
    peerFileAcks: false,
    peerFileOffers: false,
    isRelayFallback: false,
    dc: { readyState: 'open', bufferedAmount: 0, send(data) { legacyDcSent.push(data); } },
  });
  legacyPeer.sendControl = async () => {};
  legacyPeer.sendRelayBinary = async (buf) => { legacyRelaySent.push(buf); };
  await legacyPeer.sendFile(directFile, crypto.randomUUID(), 0, new AbortController(), true);
  assert.equal(legacyDcSent.filter(x => x instanceof ArrayBuffer).length, 1, 'legacy peer only sends the small <= 64 KiB trailing chunk directly and never sends STFRAG01 over dc');
  assert.equal(legacyRelaySent.length, 1, 'legacy peer falls back cleanly to relay for the chunk exceeding SCTP maxMessageSize');
  dcPeer.destroy();
  dcRx.destroy();
  legacyPeer.destroy();
  console.log('PASS direct DataChannel SCTP maxMessageSize: dc-fragments-v1 negotiation, bounded direct framing, reassembly, legacy relay fallback');

  // Transfer metrics: finalDepth, maxDepth, chunks, and per-link transport isolation
  const metricsStore = new Map();
  const prevLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: k => metricsStore.get(k) ?? null,
    setItem: (k, v) => { metricsStore.set(k, String(v)); },
    removeItem: k => { metricsStore.delete(k); },
  };
  try {
    const metrics = await load('transferMetrics');
    metrics.setCurrentTransport('local');
    metrics.beginTransferRecord({ transferId: 'm-1', kind: 'file', direction: 'sent', name: 'a.bin', bytes: 256 * 1024, chunks: 2 });
    metrics.recordTransferProgress('m-1', 12 * 1024 * 1024, 64);
    metrics.recordTransferProgress('m-1', 1 * 1024 * 1024, 56);
    metrics.setCurrentTransport('relay'); // another link flips global transport
    metrics.finishTransferRecord('m-1', 'sent', 256 * 1024, 'ok', { transport: 'direct', finalDepth: 52, chunks: 2 });
    const latestMetric = metrics.getTransferRing().find(r => r.transferId === 'm-1');
    assert.ok(latestMetric, 'transfer metric record was persisted');
    assert.equal(latestMetric.finalDepth, 52);
    assert.equal(latestMetric.maxDepth, 64);
    assert.equal(latestMetric.chunks, 2);
    assert.equal(latestMetric.transport, 'direct');
  } finally {
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
  }
  console.log('PASS transfer metrics: finalDepth, maxDepth, chunks and per-link transport');

  const capableFrames = [];
  const capableRelaySocket = {
    connected: true,
    on() {}, off() {},
    emit(...args) { capableFrames.push(args); },
    sendRelay: async payload => { capableFrames.push(['relay_message', payload]); },
    relayBinaryFrameLimit: () => 132 * 1024,
  };
  globalThis.__relaySocket = capableRelaySocket;
  try {
    peer.peerRelayFragments = true;
    await peer.sendRelayBinary(fullPacket.buffer);
    assert.equal(capableFrames.length, 1, 'a Worker with a large enough frame budget receives the encrypted chunk whole');
    assert.equal(capableFrames[0][1].data, fullPacket.buffer);
    capableFrames.length = 0;
    capableRelaySocket.relayBinaryFrameLimit = () => 126 * 1024;
    await peer.sendRelayBinary(fullPacket.buffer);
    assert.equal(capableFrames.length, 3, 'a legacy frame budget still fragments the same packet');
    assert.ok(capableFrames.every(([, frame]) => frame.data.byteLength <= 126 * 1024));
  } finally {
    delete globalThis.__relaySocket;
  }
  console.log('PASS relay frame budget: whole encrypted chunks when the Worker allows them, fragmentation preserved for legacy Workers');

  const otherSender = new PeerManager('relay-test', 'secret', false, key);
  otherSender.peerRelayFragments = true;
  peer.peerRelayFragments = true;
  globalThis.__relayTimes = [];
  await Promise.all([peer, otherSender].map(async sender => {
    for (let i = 0; i < 250; i++) await sender.sendRelayBinary(fullPacket.buffer);
  }));
  const times = globalThis.__relayTimes;
  delete globalThis.__relayTimes;
  assert.equal(times.length, 1500, 'both recipients get every fragment of all 500 chunks');
  for (const begin of times) assert.ok(times.filter(time => time >= begin && time < begin + 10000).length <= 1200,
    'concurrent recipient relays must stay within the Worker 1200-binary-frames/10s bucket');
  otherSender.destroy();
  console.log('PASS relay pacing: concurrent recipients share the Worker frame budget, including all three fragments per chunk');
  const confirmedSender = new PeerManager('confirmed-send', 'secret', false, key);
  confirmedSender.routeControl({ type: 'hello', features: ['file-ack-v1'] });
  confirmedSender.dc = { readyState: 'open', bufferedAmount: 0, send() {}, close() {} };
  const confirmationQueries = [];
  confirmedSender.sendControl = async frame => { confirmationQueries.push(frame); };
  const confirmationId = crypto.randomUUID();
  let sentSuccessfully = false;
  const confirmedSend = confirmedSender.sendFile(new File(['bytes requiring confirmation'], 'confirmed.txt'), confirmationId)
    .then(() => { sentSuccessfully = true; });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(sentSuccessfully, false, 'locally queued bytes must not resolve sendFile before receiver confirmation');
  confirmedSender.routeControl({ type: 'ack', transferId: confirmationId, received: 1, complete: true, requestId: 'old-attempt' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sentSuccessfully, false, 'a delayed ACK from an old attempt is not completion proof for this send');
  confirmedSender.routeControl({ type: 'ack', transferId: confirmationId, received: 1, complete: true,
    requestId: confirmationQueries.at(-1).requestId });
  await confirmedSend;
  assert.equal(sentSuccessfully, true);
  const cancelledConfirmationId = crypto.randomUUID();
  const cancelledConfirmation = confirmedSender.sendFile(new File(['waiting for recipient'], 'cancel-confirmation.txt'), cancelledConfirmationId)
    .then(() => null, error => error);
  await new Promise(resolve => setTimeout(resolve, 30));
  confirmedSender.cancelTransfer(cancelledConfirmationId);
  assert.equal((await cancelledConfirmation)?.name, 'TransferCancelledError', 'Cancel still aborts confirmation waiting');
  confirmedSender.destroy();
  console.log('PASS completion truth: sendFile waits for receiver ACK and remains cancellable while confirming');
  const proofSender = new PeerManager('proof-link', 'secret', false, key);
  const proofReceiver = new PeerManager('proof-link', 'secret', false, key);
  let heldPacket, actualBlob, proofSucceeded = false;
  proofSender.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send(data) {
    if (data instanceof ArrayBuffer) heldPacket = data;
    else if (ArrayBuffer.isView(data)) heldPacket = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    else void proofReceiver.handleIncomingData(data);
  } };
  proofReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send(data) { void proofSender.handleIncomingData(data); } };
  proofSender.routeControl({ type: 'hello', features: ['file-ack-v1'] });
  proofReceiver.onFileComplete = (_id, blob) => { actualBlob = blob; };
  const proofId = crypto.randomUUID();
  proofReceiver.expectBinaryTransfer(proofId, 1);
  const proofSend = proofSender.sendFile(new File(['receiver-confirmed bytes'], 'proof.txt'), proofId).then(() => { proofSucceeded = true; });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(heldPacket, 'the source has queued every binary byte locally');
  assert.equal(proofSucceeded, false, 'real encrypted receiver responses must not certify a missing chunk');
  await proofReceiver.handleIncomingData(heldPacket);
  await proofSend;
  assert.equal(await actualBlob.text(), 'receiver-confirmed bytes');
  assert.equal(proofSucceeded, true, 'the assembled receiver Blob unlocks sender completion');
  proofSender.destroy(); proofReceiver.destroy();
  console.log('PASS encrypted completion proof: a withheld chunk blocks Sent until the actual receiver assembles the file');
  {
  const { safeFilePreview } = await load('fileOffers');
  // The app's consent store is gone (pairing is consent); the harness keeps
  // a plain local queue purely to drive multi-offer protocol scenarios.
  const offerQueue = [];
  const addFileOffer = offer => { offerQueue.push(offer); };
  const removeFileOffer = id => { const i = offerQueue.findIndex(o => o.transferId === id); if (i >= 0) offerQueue.splice(i, 1); };
  const pendingFileOffers = () => offerQueue;
  assert.equal(safeFilePreview('https://example.com/photo.jpg'), undefined);
  assert.equal(safeFilePreview('data:image/svg+xml;base64,PHN2Zz4='), undefined);
  assert.equal(safeFilePreview('data:image/jpeg;base64,' + 'A'.repeat(32000)), undefined);
  assert.equal(safeFilePreview('data:image/jpeg;base64,YQ=='), 'data:image/jpeg;base64,YQ==');
  const consentSender = new PeerManager('consent', 'secret', false, key);
  const consentReceiver = new PeerManager('consent', 'secret', false, key);
  let binaryPackets = 0, pendingOffer, respondToOffer, receivedConsentFile;
  const endedOffers = [];
  consentSender.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send(data) {
    if (typeof data !== 'string') binaryPackets++;
    void consentReceiver.handleIncomingData(data);
  } };
  consentReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send(data) { void consentSender.handleIncomingData(data); } };
  consentReceiver.onFileOffer = (offer, respond) => { pendingOffer = offer; respondToOffer = respond; };
  consentReceiver.onFileOfferEnd = (id, accepted) => endedOffers.push([id, accepted]);
  consentReceiver.onFileComplete = (_id, blob) => { receivedConsentFile = blob; };
  consentSender.routeControl({ type: 'hello', features: ['file-ack-v1', 'file-offer-v1'] });
  consentReceiver.routeControl({ type: 'hello', features: ['file-ack-v1', 'file-offer-v1'] });
  const waitForOffer = async id => {
    const deadline = Date.now() + 3000;
    while (pendingOffer?.transferId !== id && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(pendingOffer?.transferId, id);
  };
  const consentFile = new File(['consent before bytes'], 'design.txt', { type: 'text/plain' });
  const guarded = new PeerManager('guarded', 'secret', false, key);
  const guardedId = crypto.randomUUID();
  let guardedComplete = false, acceptGuarded;
  guarded.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
  guarded.onFileComplete = () => { guardedComplete = true; };
  guarded.onFileOffer = (_offer, respond) => { acceptGuarded = respond; };
  guarded.routeControl({ type: 'hello', features: ['file-offer-v1'] });
  guarded.expectBinaryTransfer(guardedId, 1);
  assert.equal(getPartialInfo(guardedId), null, 'unaccepted metadata must not allocate a receive sink');
  const guardedPacket = await packet(guardedId, 0, new Uint8Array([7, 8]));
  await guarded.handleIncomingData(guardedPacket);
  guarded.routeControl({ type: 'file_offer', transferId: guardedId, name: 'guard.txt', size: 2 });
  acceptGuarded(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(guardedComplete, false, 'pre-consent bytes must be dropped, not replayed after acceptance');
  await guarded.handleIncomingData(guardedPacket);
  assert.equal(guardedComplete, true, 'only post-consent bytes can complete the registered file');
  guarded.destroy(); clearTransferState(guardedId);
  const batchReceiver = new PeerManager('batch', 'secret', false, key);
  batchReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
  batchReceiver.onFileOffer = (offer, respond) => addFileOffer({ ...offer, sender: 'Batch sender', respond });
  batchReceiver.onFileOfferEnd = id => removeFileOffer(id);
  for (let i = 0; i < 20; i++) batchReceiver.routeControl({ type: 'file_offer', transferId: crypto.randomUUID(), name: `batch-${i}.txt`, size: 3 });
  assert.equal(pendingFileOffers().length, 20, 'a valid full composer batch must not silently decline its ninth file');
  for (let i = 20; i < 40; i++) batchReceiver.routeControl({ type: 'file_offer', transferId: crypto.randomUUID(), name: `batch-${i}.txt`, size: 3 });
  const acceptedBatch = [...pendingFileOffers()];
  const completedBatch = [];
  batchReceiver.onFileComplete = (id, blob) => { completedBatch.push({ id, blob }); };
  batchReceiver.routeControl({ type: 'hello', features: ['file-offer-v1'] });
  for (const offer of acceptedBatch) {
    batchReceiver.expectBinaryTransfer(offer.transferId, 1);
    offer.respond(true);
  }
  assert.equal(pendingFileOffers().length, 0);
  assert.equal(batchReceiver.incomingFileOffers.size, 0);
  assert(acceptedBatch.every(offer => getPartialInfo(offer.transferId) === null), 'accepting queued files must not allocate and evict sinks before their first bytes');
  for (const offer of acceptedBatch) await batchReceiver.handleIncomingData(await packet(offer.transferId, 0, new Uint8Array([1, 2, 3])));
  assert.equal(completedBatch.length, 40, 'every file in two accepted batches must finish, including the oldest');
  for (const { id, blob } of completedBatch) {
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([1, 2, 3]));
    clearTransferState(id);
  }
  batchReceiver.destroy();
  {
    const reordered = new PeerManager('offer-reorder', 'secret', false, key);
    reordered.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    const presented = [];
    const ended = [];
    reordered.onFileOffer = offer => presented.push(offer.transferId);
    reordered.onFileOfferEnd = (id, accepted) => ended.push([id, accepted]);
    const reorderedId = crypto.randomUUID();
    reordered.routeControl({ type: 'cancel', transferId: reorderedId, offerNonce: 'stale-offer' });
    reordered.routeControl({ type: 'file_offer', transferId: reorderedId, name: 'late.bin', size: 1, offerNonce: 'stale-offer' });
    assert.deepEqual(presented, [], 'a cancel that overtakes its file offer must not present stale consent');
    assert.deepEqual(ended, [[reorderedId, false]], 'the overtaken offer still closes its metadata bubble honestly');
    reordered.routeControl({ type: 'file_offer', transferId: reorderedId, name: 'retry.bin', size: 1, offerNonce: 'fresh-offer' });
    assert.deepEqual(presented, [reorderedId], 'a later retry of the same transfer uses a fresh offer and remains actionable');
    reordered.destroy();
  }
  {
    const retry = new PeerManager('offer-retry-overtake', 'secret', false, key);
    retry.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    const presented = [];
    const responders = [];
    const ended = [];
    const answers = [];
    retry.sendControl = async payload => { answers.push(payload); return true; };
    retry.onFileOffer = (offer, respond) => { presented.push(offer.name); responders.push(respond); };
    retry.onFileOfferEnd = (id, accepted, reason) => ended.push([id, accepted, reason]);
    const retryId = crypto.randomUUID();
    retry.routeControl({ type: 'file_offer', transferId: retryId, name: 'old.bin', size: 1, offerNonce: 'old-attempt', offerAttempt: 1 });
    retry.routeControl({ type: 'file_offer', transferId: retryId, name: 'fresh.bin', size: 1, offerNonce: 'fresh-attempt', offerAttempt: 2 });
    assert.deepEqual(presented, ['old.bin', 'fresh.bin'], 'a fresh consent retry must replace the stale pending attempt even when it overtakes the cancel');
    assert.deepEqual(ended, [[retryId, false, 'cancelled']], 'the replaced attempt closes honestly exactly once');
    retry.routeControl({ type: 'file_offer', transferId: retryId, name: 'old.bin', size: 1, offerNonce: 'old-attempt', offerAttempt: 1 });
    assert.equal(presented.filter(name => name === 'old.bin').length, 1, 'a lower-attempt offer cannot replace the fresh retry');
    retry.routeControl({ type: 'cancel', transferId: retryId, offerNonce: 'old-attempt' });
    assert.equal(ended.length, 1, 'the overtaken cancel must not close the fresh retry');
    assert.equal(retry.incomingFileOffers.size, 1, 'the fresh retry remains actionable');
    responders[1](true);
    await new Promise(resolve => setImmediate(resolve));
    const positive = answers.filter(payload => payload.type === 'file_offer_result' && payload.accepted).at(-1);
    assert.equal(positive?.offerNonce, 'fresh-attempt', 'answering the retry names the fresh attempt, not the replaced one');
    retry.destroy();
  }
  {
    // A frozen tab can process a relayed cancel on the old link, replace that
    // link while draining queued socket events, then process the matching
    // offer on the replacement. Cancellation identity is transfer truth, not
    // a property of one transport object.
    const first = new PeerManager('offer-reorder-old', 'secret', false, key);
    first.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    const replacement = new PeerManager('offer-reorder-new', 'secret', false, key);
    replacement.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    const presented = [];
    replacement.onFileOffer = offer => presented.push(offer.transferId);
    const splitId = crypto.randomUUID();
    first.routeControl({ type: 'cancel', transferId: splitId, offerNonce: 'split-offer' });
    first.destroy();
    replacement.routeControl({ type: 'file_offer', transferId: splitId, name: 'late.bin', size: 1, offerNonce: 'split-offer' });
    assert.deepEqual(presented, [], 'a cancel must still suppress its exact offer when a frozen link is replaced between frames');
    replacement.destroy();
  }
  {
    const firstReceiver = new PeerManager('offer-attempt-old-link', 'secret', false, key);
    firstReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    const firstAnswers = [];
    firstReceiver.sendControl = async payload => { firstAnswers.push(payload); return true; };
    let acceptFresh;
    firstReceiver.onFileOffer = (_offer, respond) => { acceptFresh = respond; };
    let staleCancels = 0;
    firstReceiver.onCancel = () => { staleCancels++; };
    const attemptId = crypto.randomUUID();
    firstReceiver.routeControl({ type: 'file_offer', transferId: attemptId, name: 'fresh.bin', size: 1, offerNonce: 'fresh-link-attempt', offerAttempt: 2 });
    acceptFresh(true);
    firstReceiver.destroy();
    const replacementReceiver = new PeerManager('offer-attempt-new-link', 'secret', false, key);
    replacementReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    replacementReceiver.onCancel = () => { staleCancels++; };
    replacementReceiver.routeControl({ type: 'cancel', transferId: attemptId, offerNonce: 'older-link-attempt' });
    assert.equal(staleCancels, 0, 'an older-attempt cancel must not close a fresh consent attempt after link replacement');
    replacementReceiver.destroy();
  }
  {
    // A device may serve bytes it originally received under the same wire id.
    // Direction-scoped consent ordering is therefore required: the outgoing
    // serve's newer attempt must not make the original incoming cancel look stale.
    const inbound = new PeerManager('offer-direction-inbound', 'secret', false, key);
    inbound.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    let inboundCancels = 0;
    inbound.onCancel = () => { inboundCancels++; };
    inbound.onFileOffer = () => {};
    const sharedWireId = crypto.randomUUID();
    inbound.routeControl({ type: 'file_offer', transferId: sharedWireId, name: 'shared.bin', size: 1, offerNonce: 'incoming-shared-attempt', offerAttempt: 1 });
    const serving = new PeerManager('offer-direction-serving', 'secret', false, key);
    serving.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    serving.routeControl({ type: 'hello', features: ['file-offer-v1'] });
    const servingControls = [];
    serving.sendControl = async payload => { servingControls.push(payload); return true; };
    const servingController = new AbortController();
    const servingConsent = serving.requestFileAcceptance(new File(['x'], 'shared.bin'), sharedWireId, servingController.signal);
    const servingDeadline = Date.now() + 3000;
    while (!servingControls.some(payload => payload.type === 'file_offer') && Date.now() < servingDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    const servingOffer = servingControls.find(payload => payload.type === 'file_offer');
    assert(servingOffer, 'the outgoing serve must really publish its consent offer before the collision is tested');
    serving.routeControl({ type: 'file_offer_result', transferId: sharedWireId, accepted: true, offerNonce: servingOffer.offerNonce });
    await servingConsent;
    serving.destroy();
    inbound.routeControl({ type: 'cancel', transferId: sharedWireId, offerNonce: 'incoming-shared-attempt' });
    assert.equal(inboundCancels, 1, 'an outgoing serve of the same wire id must not shield the original incoming transfer from its own cancel');
    inbound.destroy();
  }
  {
    const wireSender = new PeerManager('offer-cancel-wire', 'secret', false, key);
    wireSender.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    wireSender.routeControl({ type: 'hello', features: ['file-ack-v1', 'file-offer-v1'] });
    const controls = [];
    wireSender.sendControl = async payload => { controls.push(payload); return true; };
    const wireId = crypto.randomUUID();
    const send = wireSender.sendFile(new File(['x'], 'cancel.txt'), wireId).catch(error => error);
    const deadline = Date.now() + 3000;
    while (!controls.some(payload => payload.type === 'file_offer') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    wireSender.cancelTransfer(wireId);
    await send;
    const offer = controls.find(payload => payload.type === 'file_offer');
    const cancel = controls.find(payload => payload.type === 'cancel');
    assert.equal(typeof offer?.offerNonce, 'string', 'a consent offer carries a unique identity');
    assert.equal(cancel?.offerNonce, offer?.offerNonce, 'cancelling a pending consent wait names the exact offer it cancels');
    wireSender.destroy();
  }
  {
    const clockFile = new File(['x'], 'clock.txt');
    const clockId = crypto.randomUUID();
    const requestOn = async manager => {
      manager.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
      manager.routeControl({ type: 'hello', features: ['file-offer-v1'] });
      const controls = [];
      manager.sendControl = async payload => { controls.push(payload); return true; };
      const controller = new AbortController();
      const request = manager.requestFileAcceptance(clockFile, clockId, controller.signal);
      const deadline = Date.now() + 3000;
      while (!controls.some(payload => payload.type === 'file_offer') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      const offer = controls.find(payload => payload.type === 'file_offer');
      manager.routeControl({ type: 'file_offer_result', transferId: clockId, accepted: true, offerNonce: offer?.offerNonce });
      await request;
      return offer;
    };
    const firstClock = new PeerManager('offer-clock-old-link', 'secret', false, key);
    const firstOffer = await requestOn(firstClock);
    firstClock.destroy();
    const replacementClock = new PeerManager('offer-clock-new-link', 'secret', false, key);
    const replacementOffer = await requestOn(replacementClock);
    assert((replacementOffer?.offerAttempt ?? 0) > (firstOffer?.offerAttempt ?? 0), 'link replacement must not reset the consent attempt order');
    replacementClock.destroy();
  }
  {
    const resultReceiver = new PeerManager('offer-result-echo', 'secret', false, key);
    resultReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    const answers = [];
    resultReceiver.sendControl = async payload => { answers.push(payload); return true; };
    let answerOffer;
    resultReceiver.onFileOffer = (_offer, respond) => { answerOffer = respond; };
    const resultEchoId = crypto.randomUUID();
    resultReceiver.routeControl({ type: 'file_offer', transferId: resultEchoId, name: 'answer.bin', size: 1, offerNonce: 'exact-offer' });
    answerOffer(false);
    const negative = answers.find(payload => payload.type === 'file_offer_result');
    assert.equal(negative?.offerNonce, 'exact-offer', 'a consent answer names the exact offer it answers');
    resultReceiver.destroy();
  }
  {
    const resultSender = new PeerManager('offer-result-match', 'secret', false, key);
    resultSender.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    resultSender.routeControl({ type: 'hello', features: ['file-ack-v1', 'file-offer-v1'] });
    const resultControls = [];
    resultSender.sendControl = async payload => { resultControls.push(payload); return true; };
    const resultId = crypto.randomUUID();
    const controller = new AbortController();
    let settled = false;
    let consentError;
    const consent = resultSender.requestFileAcceptance(new File(['x'], 'retry.txt'), resultId, controller.signal)
      .then(result => { settled = true; return result; }, error => { settled = true; consentError = error; });
    const resultDeadline = Date.now() + 3000;
    while (!resultControls.some(payload => payload.type === 'file_offer') && Date.now() < resultDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    const resultOffer = resultControls.find(payload => payload.type === 'file_offer');
    resultSender.routeControl({ type: 'file_offer_result', transferId: resultId, accepted: false, offerNonce: 'stale-offer' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'an answer to an older offer must not settle a fresh retry');
    resultSender.routeControl({ type: 'file_offer_result', transferId: resultId, accepted: true, offerNonce: resultOffer?.offerNonce });
    await consent;
    assert.equal(consentError, undefined, 'the matching answer must not become a cancellation');
    assert.equal(settled, true, 'the matching answer settles its own offer');
    const retryConsent = resultSender.requestFileAcceptance(new File(['x'], 'retry.txt'), resultId, controller.signal);
    const retryDeadline = Date.now() + 3000;
    while (resultControls.filter(payload => payload.type === 'file_offer').length < 2 && Date.now() < retryDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    const retryOffer = resultControls.filter(payload => payload.type === 'file_offer').at(-1);
    assert((retryOffer?.offerAttempt ?? 0) > (resultOffer?.offerAttempt ?? 0), 'a consent retry must carry a strictly newer attempt number');
    resultSender.routeControl({ type: 'file_offer_result', transferId: resultId, accepted: true, offerNonce: retryOffer?.offerNonce });
    await retryConsent;
    resultSender.destroy();
  }
  {
    const abortSender = new PeerManager('offer-abort-capability', 'secret', false, key);
    abortSender.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    let offerWaits = 0;
    abortSender.onFileOfferWait = () => { offerWaits++; };
    const abortController = new AbortController();
    const abortId = crypto.randomUUID();
    const abortedSend = abortSender.sendFile(new File(['x'], 'abort.txt'), abortId, 0, abortController).catch(error => error);
    await new Promise(resolve => setImmediate(resolve));
    abortController.abort();
    abortSender.routeControl({ type: 'hello', features: ['file-offer-v1'] });
    await abortedSend;
    assert.equal(offerWaits, 0, 'a consent wait must not be published after its transfer was cancelled');
    abortSender.destroy();
  }
  {
    const queueSender = new PeerManager('queue-cancel-start', 'secret', false, key);
    queueSender.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    queueSender.routeControl({ type: 'hello', features: [] });
    const queueControls = [];
    queueSender.sendControl = async payload => { queueControls.push(payload); return true; };
    const queueStarts = [];
    queueSender.onLocalQueueStart = transferId => { queueStarts.push(transferId); };
    const occupantIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const occupants = occupantIds.map(id => {
      const send = queueSender.sendFile(new File(['x'], `${id}.txt`), id).catch(error => error);
      queueSender.pauseTransfer(id);
      return send;
    });
    const occupiedDeadline = Date.now() + 3000;
    while (!occupantIds.every(id => queueStarts.includes(id)) && Date.now() < occupiedDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert(occupantIds.every(id => queueStarts.includes(id)), 'the three bulk slots must really be occupied before queue cancellation is tested');
    const queuedId = crypto.randomUUID();
    const queuedSend = queueSender.sendFile(new File(['x'], 'queued-cancel.txt'), queuedId).catch(error => error);
    const queueProofDeadline = Date.now() + 3000;
    while (!queueControls.some(payload => payload.type === 'queue_wait' && payload.transferId === queuedId) && Date.now() < queueProofDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert(queueControls.some(payload => payload.type === 'queue_wait' && payload.transferId === queuedId), 'the cancelled transfer must really have been behind occupied bulk lanes');
    queueSender.cancelTransfer(queuedId);
    queueSender.resumeTransferById(occupantIds[0]);
    await Promise.all([occupants[0], queuedSend]);
    assert(!queueStarts.includes(queuedId), 'a cancelled queued transfer must not claim a bulk-lane start');
    assert(!queueControls.some(payload => payload.type === 'queued_start' && payload.transferId === queuedId), 'a cancelled queued transfer must not tell the receiver it started');
    queueSender.cancelTransfer(occupantIds[1]);
    queueSender.cancelTransfer(occupantIds[2]);
    await Promise.all(occupants.slice(1));
    queueSender.destroy();
  }
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const remotelyCancelled of [false, true]) {
      let releaseOpen, closed = 0, removed = 0;
      const diskHandle = { createWritable: () => new Promise(resolve => { releaseOpen = () => resolve({ close: async () => { closed++; } }); }), remove: async () => { removed++; } };
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: { getDirectory: async () => ({ getFileHandle: async () => diskHandle, removeEntry: async () => { removed++; } }) } } });
      const diskReceiver = new PeerManager('disk', 'secret', false, key);
      diskReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
      const diskId = crypto.randomUUID();
      // Legacy peer (no file-offer consent): without the capability handshake
      // the expectation is parked in offeredBinaryTransfers forever and the
      // receive sink never opens — the test would wait on createWritable
      // indefinitely. A real receiver always learns capabilities first.
      diskReceiver.routeControl({ type: 'hello', features: [] });
      diskReceiver.expectBinaryTransfer(diskId, 512);
      while (!releaseOpen) await new Promise(resolve => setImmediate(resolve));
      if (remotelyCancelled) diskReceiver.routeControl({ type: 'cancel', transferId: diskId });
      else diskReceiver.cancelTransfer(diskId);
      releaseOpen();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(closed, 1, 'cancellation must close even a disk writer whose asynchronous open completes late');
      assert.equal(removed, 1, 'cancellation must remove the unused disk staging file');
      diskReceiver.destroy();
    }
    const writerReleases = [], writtenOffsets = [];
    const writable = { close: async () => {}, write: async command => { writtenOffsets.push(command.position); } };
    const pendingDiskHandle = { createWritable: () => new Promise(resolve => { writerReleases.push(() => resolve(writable)); }) };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: { getDirectory: async () => ({ getFileHandle: async () => pendingDiskHandle, removeEntry: async () => {} }) } } });
    const initializingReceiver = new PeerManager('initializing-disk', 'secret', false, key);
    initializingReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send() {} };
    initializingReceiver.routeControl({ type: 'hello', features: ['file-offer-v1'] });
    const initializingId = crypto.randomUUID();
    initializingReceiver.onFileOffer = (_offer, respond) => respond(true);
    initializingReceiver.expectBinaryTransfer(initializingId, 512);
    initializingReceiver.routeControl({ type: 'file_offer', transferId: initializingId, name: 'large.bin', size: 67108864 });
    const firstDiskChunk = initializingReceiver.handleIncomingData(await packet(initializingId, 0, new Uint8Array([7])));
    while (!writerReleases.length) await new Promise(resolve => setImmediate(resolve));
    initializingReceiver.expectBinaryTransfer(initializingId, 512); // checksum metadata repeats the same expectation
    const secondDiskChunk = initializingReceiver.handleIncomingData(await packet(initializingId, 1, new Uint8Array([8])));
    await new Promise(resolve => setImmediate(resolve));
    for (const release of writerReleases) release();
    await Promise.all([firstDiskChunk, secondDiskChunk]);
    assert.equal(getPartialInfo(initializingId)?.received, 2, 'repeated metadata during disk initialization must not replace the sink and discard its first chunk');
    assert.deepEqual(writtenOffsets.sort((a, b) => a - b), [0, 131072]);
    assert.equal(writerReleases.length, 1, 'one file opens one disk writer even when checksum metadata repeats');
    initializingReceiver.cancelTransfer(initializingId); initializingReceiver.destroy();
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  }
  const declinedId = crypto.randomUUID();
  const declined = consentSender.sendFile(consentFile, declinedId).catch(error => error);
  await waitForOffer(declinedId);
  assert.equal(pendingOffer.name, 'design.txt');
  assert.equal(pendingOffer.size, consentFile.size);
  assert.equal(binaryPackets, 0, 'only metadata and a small safe preview may precede consent');
  respondToOffer(false);
  assert.equal((await declined).name, 'TransferCancelledError');
  assert.equal(binaryPackets, 0, 'declining sends no file chunks');
  assert.deepEqual(endedOffers.at(-1), [declinedId, false]);
  const resumeOfferId = crypto.randomUUID();
  const resumedOffer = consentSender.sendFile(new File(['x'.repeat(128 * 1024 + 1)], 'resume.txt'), resumeOfferId, 1).catch(error => error);
  await waitForOffer(resumeOfferId);
  assert.equal(binaryPackets, 0, 'resuming at a nonzero offset still needs consent on a fresh link');
  consentSender.cancelTransfer(resumeOfferId);
  assert.equal((await resumedOffer).name, 'TransferCancelledError');
  const acceptedId = crypto.randomUUID();
  consentReceiver.expectBinaryTransfer(acceptedId, 1);
  const accepted = consentSender.sendFile(consentFile, acceptedId);
  await waitForOffer(acceptedId);
  respondToOffer(true);
  await accepted;
  assert.equal(binaryPackets, 1);
  assert.equal(await receivedConsentFile.text(), 'consent before bytes');
  const reconnectedReceiver = new PeerManager('consent', 'secret', false, key);
  let duplicatePrompts = 0;
  reconnectedReceiver.onFileOffer = (_offer, respond) => { duplicatePrompts++; respond(false); };
  reconnectedReceiver.dc = { readyState: 'open', bufferedAmount: 0, close() {}, send(data) { void consentSender.handleIncomingData(data); } };
  reconnectedReceiver.routeControl({ type: 'hello', features: ['file-ack-v1', 'file-offer-v1'] });
  const previousSend = consentSender.dc.send;
  consentSender.dc.send = data => { if (typeof data !== 'string') binaryPackets++; void reconnectedReceiver.handleIncomingData(data); };
  const repeatedCompletion = await consentSender.sendFile(consentFile, acceptedId, 1).then(() => 'sent', error => error.name);
  assert.equal(repeatedCompletion, 'sent', 'a lost final acknowledgement must recover without offering an already received file again');
  assert.equal(duplicatePrompts, 0, 'completed downloads must not be replaced by a new waiting/cancelled prompt');
  assert.equal(binaryPackets, 1, 'confirming an already assembled file sends no duplicate bytes');
  assert.equal(await receivedConsentFile.text(), 'consent before bytes');
  consentSender.dc.send = previousSend;
  reconnectedReceiver.destroy();
  const cancelledId = crypto.randomUUID();
  const cancelledOffer = consentSender.sendFile(consentFile, cancelledId).catch(error => error);
  await waitForOffer(cancelledId);
  consentSender.cancelTransfer(cancelledId);
  assert.equal((await cancelledOffer).name, 'TransferCancelledError');
  for (let i = 0; i < 100 && consentReceiver.incomingFileOffers.size; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(consentReceiver.incomingFileOffers.size, 0, 'sender cancellation dismisses the pending preview');
  assert.equal(binaryPackets, 1);
  consentSender.destroy(); consentReceiver.destroy();
  console.log('PASS file consent: preview validation, zero bytes before accept/on decline, byte-identical accepted file, pending cancellation; legacy completion covered above');
  }
  async function packet(id, sequence, bytes) {
    const encrypted = await encryptBinaryChunk(bytes.buffer, key);
    const result = new Uint8Array(20 + encrypted.byteLength);
    result.set(uuidToBytes(id)); new DataView(result.buffer).setUint32(16, sequence, true);
    result.set(new Uint8Array(encrypted), 20);
    return result.buffer;
  }
  const id = crypto.randomUUID();
  const first = await packet(id, 0, new Uint8Array([1, 2]));
  const second = await packet(id, 1, new Uint8Array([3, 4]));
  peer.expectBinaryTransfer(id, 2);
  const otherCopy = await packet(id, 0, new Uint8Array([1, 2]));
  assert.notDeepEqual(new Uint8Array(first), new Uint8Array(otherCopy));
  await Promise.all([peer.handleIncomingData(first), peer.handleIncomingData(otherCopy)]);
  await Promise.all([peer.handleIncomingData(second), peer.handleIncomingData(await packet(id, 1, new Uint8Array([3, 4])))]);
  peer.expectBinaryTransfer(id, 2);
  await peer.handleIncomingData(first); await peer.handleIncomingData(second);
  assert.equal(complete.length, 1); assert.equal(progress, 2);
  assert.deepEqual(new Uint8Array(await complete[0].blob.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
  const earlyId = crypto.randomUUID();
  const early = await packet(earlyId, 0, new Uint8Array([5]));
  await peer.handleIncomingData(early); await peer.handleIncomingData(early);
  peer.expectBinaryTransfer(earlyId, 1);
  for (let i = 0; i < 100 && complete.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(complete.length, 2);
  const emptyId = crypto.randomUUID(); peer.expectBinaryTransfer(emptyId, 0);
  await peer.handleIncomingData(new ArrayBuffer(0));
  assert.equal(complete.length, 2);
  const retryId = crypto.randomUUID(); peer.expectBinaryTransfer(retryId, 1);
  const retry = await packet(retryId, 0, new Uint8Array([9]));
  const damaged = retry.slice(0); new Uint8Array(damaged)[20] ^= 255;
  const originalError = console.error;
  try { console.error = () => {}; await peer.handleIncomingData(damaged); } finally { console.error = originalError; }
  await peer.handleIncomingData(new ArrayBuffer(0));
  await peer.handleIncomingData(await packet(retryId, 2, new Uint8Array([8])));
  await peer.handleIncomingData(retry);
  assert.equal(complete.length, 3);
  assert.deepEqual(new Uint8Array(await complete.at(-1).blob.arrayBuffer()), new Uint8Array([9]));
  const largeId = crypto.randomUUID();
  const largeBytes = new Uint8Array(128 * 1024).fill(73);
  const largeFrames = relayBinaryFrames(await packet(largeId, 0, largeBytes));
  peer.relayAssembly = new RelayBinaryAssembler();
  for (const frame of largeFrames.toReversed()) peer.acceptRelay(frame);
  await new Promise(resolve => setImmediate(resolve));
  peer.expectBinaryTransfer(largeId, 1);
  for (let i = 0; i < 100 && complete.length < 4; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(complete.length, 4);
  assert.deepEqual(new Uint8Array(await complete.at(-1).blob.arrayBuffer()), largeBytes);
  for (const frame of largeFrames) peer.acceptRelay(frame);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(complete.length, 4);
  const checksumId = crypto.randomUUID();
  const correct = new Uint8Array([10, 20, 30]);
  const digest = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const expected = await digest(correct);
  peer.expectBinaryTransfer(checksumId, 1);
  await peer.handleIncomingData(await packet(checksumId, 0, new Uint8Array([10, 20, 31])));
  assert.equal(complete.length, 5);
  assert.notDeepEqual(await digest(await complete.at(-1).blob.arrayBuffer()), expected);
  clearTransferState(checksumId);
  peer.expectBinaryTransfer(checksumId, 1);
  await peer.handleIncomingData(await packet(checksumId, 0, correct));
  assert.equal(complete.length, 6);
  assert.deepEqual(await digest(await complete.at(-1).blob.arrayBuffer()), expected);
  peer.expectBinaryTransfer(checksumId, 1);
  await peer.handleIncomingData(await packet(checksumId, 0, correct));
  assert.equal(complete.length, 6);
  console.log('PASS checksum mismatch retry: clearTransferState reopens the same transfer ID, resend verifies once');
  peer.destroy();
  console.log('PASS full encrypted 128-KiB chunk: fragmented relay arrives before metadata, decrypts intact, completes once');
  clearAllTransferState();
  console.log('PASS binary receive: concurrent/late duplicates complete once, early metadata race, empty frame, malformed/decryption retry');

  const { connMachine } = await load('connectionState');
  const originals = { setInterval, clearInterval, setTimeout, clearTimeout, now: Date.now, pc: globalThis.RTCPeerConnection };
  let now = 100_000;
  let timerId = 0;
  const intervals = new Map();
  const timeouts = new Map();
  class FakeChannel {
    readyState = 'connecting';
    bufferedAmount = 0;
    close() { this.readyState = 'closed'; this.onclose?.(); }
    send() {}
  }
  class FakePeerConnection {
    connectionState = 'connecting';
    iceConnectionState = 'checking';
    remoteDescription = null;
    channels = [];
    createDataChannel() { const channel = new FakeChannel(); this.channels.push(channel); return channel; }
    async createOffer() { return { type: 'offer', sdp: 'test' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async getStats() { return new Map(); }
    close() {
      this.connectionState = 'closed';
      this.channels.forEach(channel => channel.close());
      this.onconnectionstatechange?.();
    }
  }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  let lifecycle;
  let disconnects;
  const startLifecycle = async () => {
    intervals.clear(); timeouts.clear(); now = 100_000;
    globalThis.__peerDiags = [];
    connMachine.reset(); connMachine.to('PAIRING'); connMachine.to('ICE_CHECKING');
    lifecycle = new PeerManager('ice-lifecycle', 'secret', true, key);
    disconnects = 0;
    lifecycle.onDisconnect = () => { disconnects++; connMachine.to('RECONNECTING'); };
    lifecycle.initiateConnection('peer');
    await settle();
  };
  const tick = async elapsed => {
    now = 100_000 + elapsed;
    intervals.get(lifecycle.retryTimer)?.();
    await settle();
  };
  const assertQuiet = () => {
    assert.equal(disconnects, 0, 'intentional close must not disconnect');
    assert.equal(lifecycle.lastFailureCode, null);
    assert.equal(globalThis.__peerDiags.some(([stage]) => stage === 'conn.state.rejected'), false);
  };
  try {
    globalThis.RTCPeerConnection = FakePeerConnection;
    Date.now = () => now;
    globalThis.setInterval = fn => { const id = ++timerId; intervals.set(id, fn); return id; };
    globalThis.clearInterval = id => intervals.delete(id);
    globalThis.setTimeout = (fn, delay) => { const id = ++timerId; timeouts.set(id, { fn, delay }); return id; };
    globalThis.clearTimeout = id => timeouts.delete(id);
    for (const state of ['connecting', 'connected']) {
      await startLifecycle();
      const pc = lifecycle.getPc();
      const channel = lifecycle.getDataChannel();
      const oldClose = channel.onclose;
      const oldOpen = channel.onopen;
      const oldControlClose = lifecycle.cc.onclose;
      const oldPcState = pc.onconnectionstatechange;
      pc.remoteDescription = { type: 'answer' };
      pc.connectionState = state;
      for (let elapsed = 2500; elapsed < 20000; elapsed += 2500) {
        await tick(elapsed);
        assert.equal(lifecycle.getPc(), pc, 'answered ICE must survive normal retry ticks');
      }
      if (state === 'connecting') pc.iceConnectionState = 'failed';
      await tick(state === 'connecting' ? 18000 : 20000);
      assert.notEqual(lifecycle.getPc(), pc, 'failed ICE or the ceiling permits retry');
      assert.equal(pc.connectionState, 'closed');
      lifecycle.ccOpen = true;
      oldClose(); oldOpen(); oldControlClose(); oldPcState();
      assert.equal(lifecycle.ccOpen, true, 'retired control channel cannot reset its replacement');
      assert.equal(lifecycle.getDataChannel().readyState, 'connecting');
      assertQuiet();
      lifecycle.destroy(); assertQuiet();
    }
    await startLifecycle();
    const unanswered = lifecycle.getPc();
    await tick(2500);
    assert.notEqual(lifecycle.getPc(), unanswered, 'an unanswered offer retains the quick retry');
    await tick(5000); await tick(7500);
    assert.equal(intervals.size, 0, 'retry budget stays bounded');
    lifecycle.retryConnection();
    await settle(); assertQuiet();
    lifecycle.destroy(); assertQuiet();

    await startLifecycle();
    timeouts.get(lifecycle.relayFallbackTimer).fn();
    let negotiations = 0;
    lifecycle.onNegotiating = () => { negotiations++; };
    lifecycle.sendOffer();
    await settle();
    assert.equal(negotiations, 0, 'a direct upgrade probe must not downgrade a usable relay to Connecting');
    const probing = lifecycle.getPc();
    probing.connectionState = 'failed'; probing.onconnectionstatechange();
    assert.equal(disconnects, 0, 'failed direct ICE must not disconnect a usable relay');
    assert.equal(lifecycle.isReady(), true);
    globalThis.__socketConnected = false;
    assert.equal(lifecycle.isReady(), false, 'a disconnected relay socket is not ready');
    probing.onconnectionstatechange();
    assert.equal(disconnects, 1, 'loss of both routes still disconnects honestly');
    delete globalThis.__socketConnected;
    lifecycle.destroy();

    await startLifecycle();
    const slow = lifecycle.getPc();
    slow.remoteDescription = { type: 'answer' };
    lifecycle.onConnectionTypeChange = type => assert.equal(type, 'relay');
    lifecycle.onOpen = () => connMachine.to('CONNECTED');
    await tick(5000);
    assert.equal(lifecycle.getPc(), slow);
    timeouts.get(lifecycle.relayFallbackTimer).fn();
    await settle();
    assert.equal(lifecycle.isRelayFallback, true, 'five-second relay remains usable');
    const channel = lifecycle.getDataChannel();
    slow.connectionState = 'connected';
    channel.readyState = 'open';
    channel.onopen();
    await settle();
    assert.equal(lifecycle.isRelayFallback, false, 'a late direct channel replaces relay');
    await tick(7500);
    assert.equal(intervals.size, 0);
    assertQuiet();
    channel.readyState = 'closed'; channel.onclose();
    assert.equal(disconnects, 1, 'a real active-channel close still disconnects');
    assert.equal(lifecycle.lastFailureCode, 'DATA_CHANNEL_FAILED');
    const consumedFallback = lifecycle.relayFallbackTimer;
    timeouts.delete(consumedFallback); // The original one-shot timer already fired.
    lifecycle.retryConnection();
    await settle();
    assert.notEqual(lifecycle.relayFallbackTimer, consumedFallback, 'a user reconnect must get a fresh relay fallback window');
    timeouts.get(lifecycle.relayFallbackTimer).fn();
    await settle();
    assert.equal(lifecycle.isReady(), true, 'manual reconnect must recover over signaling when direct ICE stays unavailable');
    lifecycle.destroy();
  } finally {
    lifecycle?.destroy();
    Object.assign(globalThis, { setInterval: originals.setInterval, clearInterval: originals.clearInterval, setTimeout: originals.setTimeout, clearTimeout: originals.clearTimeout, RTCPeerConnection: originals.pc });
    Date.now = originals.now;
    delete globalThis.__peerDiags;
    delete globalThis.__socketConnected;
    connMachine.reset();
  }
  console.log('PASS ICE lifecycle: answered checking/connected waits, failure/20s ceiling retries, bounded unanswered/manual retries, stale teardown stays quiet, relay and late direct upgrade, genuine disconnect');

  const timeout = Object.assign(new Error('navigation timeout'), { name: 'TimeoutError' });
  for (const scenario of ['success', 'recover', 'chromium', 'real-url', 'wrong-document', 'incomplete', 'non-timeout', 'retry-fails']) {
    let calls = 0;
    const page = {
      goto: async () => { calls++; if (scenario === 'success') return 'ok'; if (calls === 1) throw scenario === 'non-timeout' ? new Error('fatal') : timeout; if (scenario === 'retry-fails') throw timeout; return 'ok'; },
      context: () => ({ browser: () => ({ browserType: () => ({ name: () => scenario === 'chromium' ? 'chromium' : 'firefox' }) }) }),
      url: () => scenario === 'real-url' ? 'http://localhost:3311/' : 'about:blank',
      evaluate: async (fn, target) => {
        globalThis.location = { href: scenario === 'wrong-document' ? 'http://localhost:3311/other' : target };
        globalThis.document = { readyState: scenario === 'incomplete' ? 'loading' : 'complete' };
        try { return fn(target); } finally { delete globalThis.location; delete globalThis.document; }
      },
    };
    if (['success', 'recover'].includes(scenario)) assert.equal(await gotoPage(page, 'http://localhost:3311/'), 'ok');
    else await assert.rejects(gotoPage(page, 'http://localhost:3311/'));
    assert.equal(calls, ['recover', 'retry-fails'].includes(scenario) ? 2 : 1, scenario);
  }
  console.log('PASS Firefox navigation: all recovery guards, successful navigation, fatal errors, exactly one retry');
} finally { rmSync(directory, { recursive: true, force: true }); }
