// Nearby visibility gate — AirDrop/PairDrop-style discovery while ShareTexts
// is open, bounded to ten minutes per fresh visit unless the user turned it off.
//
// Runs the REAL src/lib/nearby.ts in Node against a fake sessionStorage, a fake
// socket and a controllable clock, because the interesting behaviour is all in
// the guards: what happens before the window opens, when it closes, and after
// the tab has been asleep.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sharetext-vis-'));
// The two modules nearby.ts imports for logging are noise in a gate; socket is
// a type-only import and disappears at build time.
writeFileSync(path.join(tmp, 'stub.ts'), 'export const devLog = () => {};\nexport const diag = () => {};\n');
// Exercise the production modules through one harness entry without making
// nearby.ts re-export the lightweight visibility API for the app bundle.
const out = await build({
  entryPoints: { nearby: path.join(root, 'scripts', 'verify-nearby-visibility-harness.ts') },
  bundle: true, format: 'esm', platform: 'neutral', outdir: tmp, write: false, logLevel: 'silent',
  plugins: [{
    name: 'stub-logging',
    setup(b) {
      b.onResolve({ filter: /(devlog|diag)$/ }, () => ({ path: path.join(tmp, 'stub.ts') }));
    },
  }],
});
for (const f of out.outputFiles) writeFileSync(f.path, f.contents);

// ── fake browser ───────────────────────────────────────────────────────────
let fakeNow = Date.UTC(2026, 10, 15, 12, 0, 0);
const realNow = Date.now;
Date.now = () => fakeNow;

const store = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
const legacyStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (legacyStore.has(k) ? legacyStore.get(k) : null),
  setItem: (k, v) => { legacyStore.set(k, String(v)); },
  removeItem: (k) => { legacyStore.delete(k); },
  clear: () => legacyStore.clear(),
};
// Node 21+ defines navigator as a getter-only global, so redefine it.
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36' },
  configurable: true,
});
globalThis.window = { dispatchEvent: () => true };

const nearby = await import(pathToFileURL(path.join(tmp, 'nearby.js')).href + '?t=' + realNow());

function socketShell(sent) {
  const listeners = new Map();
  return {
    sent,
    connected: true,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    fire(event, ...args) {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

function fakeSocket() {
  const sent = [];
  return {
    ...socketShell(sent),
    emit(event, payload, cb) {
      if (typeof payload === 'function' && cb === undefined) { cb = payload; payload = undefined; }
      sent.push({ event, payload });
      if (event === 'presence_announce') cb?.({ success: true, token: 'a'.repeat(32) });
      else if (event === 'presence_invite') cb?.({ success: true, nonce: 'b'.repeat(32) });
      else cb?.({ success: true });
    },
  };
}

function replySocket(answerResponse) {
  const sent = [];
  return {
    ...socketShell(sent),
    emit(event, payload, cb) {
      if (typeof payload === 'function' && cb === undefined) { cb = payload; payload = undefined; }
      sent.push({ event, payload });
      if (event === 'presence_announce') cb?.({ success: true, token: 'a'.repeat(32) });
      else if (event === 'presence_invite_result') cb?.(answerResponse);
      else cb?.({ success: true });
    },
  };
}

function inviteControlledSocket() {
  const sent = [];
  let inviteAck = null;
  return {
    ...socketShell(sent),
    emit(event, payload, cb) {
      if (typeof payload === 'function' && cb === undefined) { cb = payload; payload = undefined; }
      sent.push({ event, payload });
      if (event === 'presence_announce') cb?.({ success: true, token: 'a'.repeat(32) });
      else if (event === 'presence_invite') inviteAck = cb;
      else cb?.({ success: true });
    },
    answerInvite(res) {
      inviteAck?.(res);
    },
  };
}

function controlledSocket() {
  const sent = [];
  let announceAck = null;
  let withdrawAck = null;
  return {
    ...socketShell(sent),
    emit(event, payload, cb) {
      if (typeof payload === 'function' && cb === undefined) { cb = payload; payload = undefined; }
      sent.push({ event, payload });
      if (event === 'presence_announce') announceAck = cb;
      else if (event === 'presence_withdraw') withdrawAck = cb;
      else cb?.({ success: true });
    },
    answerAnnounce(res) {
      announceAck?.(res);
    },
    answerWithdraw(res) {
      withdrawAck?.(res);
    },
  };
}

console.log('nearby visibility gate — 10-minute window');
console.log('  target: src/lib/nearby.ts (real module, fake storage/socket/clock)\n');

// ── 1. automatic visibility, bounded once per fresh visit ─────────────────
check('a fresh device has not started visibility before the UI asks', nearby.isPresenceVisible() === false);
check('the old "hidden" accessor agrees', nearby.isPresenceHidden() === true);
check('the window is ten minutes', nearby.NEARBY_VISIBLE_MS === 600_000);
check('the automatic visibility API exists', typeof nearby.ensureAutomaticVisibility === 'function');
if (typeof nearby.ensureAutomaticVisibility === 'function') {
  check('opening ShareTexts starts one ten-minute visibility window', nearby.ensureAutomaticVisibility() === true);
  const automaticDeadline = nearby.visibleUntil();
  check('the automatic window sets a deadline ten minutes out', automaticDeadline === fakeNow + 600_000);
  check('the automatic window makes this device visible', nearby.isPresenceVisible() === true);
  check('the automatic window is not restarted or extended by a second open effect',
    nearby.ensureAutomaticVisibility() === false && nearby.visibleUntil() === automaticDeadline);

  fakeNow = automaticDeadline + 1;
  check('an expired automatic window closes', nearby.isPresenceVisible() === false);
  check('an expired automatic window does not restart within the same tab session', nearby.ensureAutomaticVisibility() === false);

  // A fresh tab session may auto-start again; a durable opt-out may not.
  store.clear();
  legacyStore.clear();
  check('a fresh tab session can start automatic visibility again', nearby.ensureAutomaticVisibility() === true);
  nearby.setPresenceHidden(true);
  check('turning Nearby off stores a durable opt-out', legacyStore.get('sharetext.presenceOptOut.v1') === '1');
  check('a durable opt-out prevents automatic visibility', nearby.ensureAutomaticVisibility() === false && nearby.isPresenceVisible() === false);
  nearby.setPresenceHidden(false);
  check('turning Nearby back on clears the durable opt-out',
    localStorage.getItem('sharetext.presenceOptOut.v1') === null && nearby.isPresenceVisible() === true,
    `optOut=${localStorage.getItem('sharetext.presenceOptOut.v1')} visible=${nearby.isPresenceVisible()} until=${nearby.visibleUntil()} now=${fakeNow}`);
  nearby.stopVisible();
}

// ── 2. explicit visibility ─────────────────────────────────────────────────
store.clear();
legacyStore.clear();
const deadline = nearby.startVisibleFor();
check('turning it on explicitly sets a deadline ten minutes out', deadline === fakeNow + 600_000);
check('the deadline is what the UI reads', nearby.visibleUntil() === deadline);
check('and the device is now visible', nearby.isPresenceVisible() === true);

const onSocket = fakeSocket();
nearby.nearbyPresence.attach(onSocket, 'Garv’s laptop');
await new Promise((r) => setTimeout(r, 20));
const announce = onSocket.sent.find((m) => m.event === 'presence_announce');
check('now it announces', !!announce);
check('the announce carries no GPU hint',
  !!announce && !('gpu' in (announce.payload || {})),
  announce ? Object.keys(announce.payload).sort().join(',') : '');
check('the announce keeps the coarse display hints',
  !!announce && ['kind', 'browser', 'model'].every((k) => k in announce.payload));
check('the server token is adopted', nearby.nearbyPresence.getSelfToken() === 'a'.repeat(32));

// ── 3. the window closes by itself ─────────────────────────────────────────
fakeNow = deadline + 1;
check('past the deadline the device is not visible', nearby.isPresenceVisible() === false);
check('visibleUntil() clears the expired deadline', nearby.visibleUntil() === 0 && !store.has('sharetext.presenceVisibleUntil.v1'));
nearby.nearbyPresence.stop(onSocket);

// The next keepalive (45s) is what notices a closed window in the wild; here
// we trigger the same code path directly instead of waiting 45 real seconds.
const afterWindow = fakeSocket();
await new Promise((resolve) => {
  nearby.nearbyPresence.attach(afterWindow, 'Garv’s laptop');
  setTimeout(resolve, 30);
});
check('after the window it withdraws instead of re-announcing',
  afterWindow.sent.some((m) => m.event === 'presence_withdraw')
  && !afterWindow.sent.some((m) => m.event === 'presence_announce'),
  afterWindow.sent.map((m) => m.event).join(',') || 'no frames');
nearby.nearbyPresence.stop(afterWindow);

// And the timer itself: a window short enough to watch close.
store.clear();
nearby.startVisibleFor(80);
const shortSocket = fakeSocket();
nearby.nearbyPresence.attach(shortSocket, 'Garv’s laptop');
await new Promise((r) => setTimeout(r, 30));
const announcedInWindow = shortSocket.sent.some((m) => m.event === 'presence_announce');
await new Promise((r) => setTimeout(r, 400));
check('a window that closes while open withdraws on its own timer',
  announcedInWindow && shortSocket.sent.some((m) => m.event === 'presence_withdraw'),
  shortSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(shortSocket);

// ── 4. an early list must survive the announce acknowledgement ─────────────
// Another device's broadcast can reach this socket before its own announce ack.
// The list is already parsed when it is parked; replaying it must not depend on
// the wire payload shape a second time.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const raceSocket = controlledSocket();
let latestDevices = [];
const unsubscribeDevices = nearby.nearbyPresence.subscribe((devices) => { latestDevices = devices; });
nearby.nearbyPresence.attach(raceSocket, 'Race laptop');
await new Promise((r) => setTimeout(r, 20));
const selfToken = 'd'.repeat(32);
const otherToken = 'e'.repeat(32);
raceSocket.fire('presence_list', { devices: [{ id: selfToken, name: 'Race laptop' }, { id: otherToken, name: 'Race phone' }] });
raceSocket.answerAnnounce({ success: true, token: selfToken });
await new Promise((r) => setTimeout(r, 30));
check('a presence list received before the announce ack still appears',
  latestDevices.some((d) => d.id === otherToken && d.name === 'Race phone'),
  latestDevices.map((d) => `${d.name}:${d.id.slice(0, 4)}`).join(',') || 'empty list');
unsubscribeDevices();
nearby.nearbyPresence.stop(raceSocket);

// ── 5. an unexpected presence-socket drop heals itself ─────────────────────
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const dropSocket = fakeSocket();
nearby.nearbyPresence.attach(dropSocket, 'Drop laptop');
await new Promise((r) => setTimeout(r, 20));
const announcesBeforeDrop = dropSocket.sent.filter((m) => m.event === 'presence_announce').length;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 1000 && ms < 45_000 ? 5 : ms, ...args);
try {
  dropSocket.fire('disconnect', 'transport close');
  await new Promise((r) => realSetTimeout(r, 80));
} finally {
  globalThis.setTimeout = realSetTimeout;
}
check('a dropped presence connection retries the announce instead of dying silently',
  dropSocket.sent.filter((m) => m.event === 'presence_announce').length > announcesBeforeDrop,
  `${dropSocket.sent.map((m) => m.event).join(',')}; listeners=${dropSocket.listenerCount('disconnect')}`);
nearby.nearbyPresence.stop(dropSocket);

// ── 5b. a redundant connect event must not duplicate a fresh announce ──────
// Cloudflare presence uses a small lobby socket while room signaling connects
// later. That later connect is not evidence that the server lost a presence
// entry it acknowledged moments ago.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const duplicateConnectSocket = fakeSocket();
nearby.nearbyPresence.attach(duplicateConnectSocket, 'Fresh laptop');
await new Promise((r) => setTimeout(r, 20));
const announcesBeforeDuplicateConnect = duplicateConnectSocket.sent.filter((m) => m.event === 'presence_announce').length;
duplicateConnectSocket.fire('connect');
await new Promise((r) => setTimeout(r, 20));
check('a connect event immediately after a successful announce does not duplicate it',
  duplicateConnectSocket.sent.filter((m) => m.event === 'presence_announce').length === announcesBeforeDuplicateConnect,
  duplicateConnectSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(duplicateConnectSocket);

// ── 6. a hidden observer still reconnects its presence socket ──────────────
// Visibility Off must never announce, but it still needs the lobby socket for
// the device list. `presence_withdraw` is the idempotent observer attach; if
// that dial cannot answer, discovery must retry instead of staying empty.
store.clear();
legacyStore.clear();
const hiddenSocket = controlledSocket();
const hiddenRealSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => hiddenRealSetTimeout(fn, ms >= 1000 && ms < 45_000 ? 5 : ms, ...args);
let withdrawsBeforeRetry = 0;
try {
  nearby.nearbyPresence.attach(hiddenSocket, 'Hidden laptop');
  await new Promise((r) => hiddenRealSetTimeout(r, 20));
  withdrawsBeforeRetry = hiddenSocket.sent.filter((m) => m.event === 'presence_withdraw').length;
  await new Promise((r) => hiddenRealSetTimeout(r, 80));
} finally {
  globalThis.setTimeout = hiddenRealSetTimeout;
}
check('a hidden observer retries an unacknowledged withdraw without announcing',
  hiddenSocket.sent.filter((m) => m.event === 'presence_withdraw').length > withdrawsBeforeRetry
    && !hiddenSocket.sent.some((m) => m.event === 'presence_announce'),
  hiddenSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(hiddenSocket);

// ── 7. an unacknowledged visible announce retries too ──────────────────────
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const lostSocket = controlledSocket();
const lostRealSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => lostRealSetTimeout(fn, ms >= 1000 && ms < 45_000 ? 5 : ms, ...args);
try {
  nearby.nearbyPresence.attach(lostSocket, 'Lost laptop');
  await new Promise((r) => lostRealSetTimeout(r, 100));
} finally {
  globalThis.setTimeout = lostRealSetTimeout;
}
check('an unacknowledged visible announce retries instead of abandoning discovery',
  lostSocket.sent.filter((m) => m.event === 'presence_announce').length > 1,
  lostSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(lostSocket);

// ── 8. a strict-mode remount must not flap presence ────────────────────────
// React development strict mode runs cleanup and the identical effect back to
// back. That is not a visibility decision: it must neither withdraw nor burn a
// second announce frame.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const strictSocket = fakeSocket();
nearby.nearbyPresence.attach(strictSocket, 'Strict laptop');
await new Promise((r) => setTimeout(r, 20));
const strictAnnounces = strictSocket.sent.filter((m) => m.event === 'presence_announce').length;
const strictWithdraws = strictSocket.sent.filter((m) => m.event === 'presence_withdraw').length;
nearby.nearbyPresence.stop(strictSocket);
nearby.nearbyPresence.attach(strictSocket, 'Strict laptop');
await new Promise((r) => setTimeout(r, 90));
check('a same-socket remount keeps one continuous presence',
  strictSocket.sent.filter((m) => m.event === 'presence_announce').length === strictAnnounces
    && strictSocket.sent.filter((m) => m.event === 'presence_withdraw').length === strictWithdraws,
  strictSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(strictSocket);
await new Promise((r) => setTimeout(r, 90));

// Hidden → visible is a real visibility transition even though socket and
// display name are unchanged. The strict-mode guard must not swallow it.
store.clear();
legacyStore.clear();
const transitionSocket = fakeSocket();
nearby.nearbyPresence.attach(transitionSocket, 'Transition laptop');
nearby.nearbyPresence.stop(transitionSocket);
nearby.nearbyPresence.attach(transitionSocket, 'Transition laptop');
await new Promise((r) => setTimeout(r, 20));
nearby.startVisibleFor();
nearby.nearbyPresence.stop(transitionSocket);
nearby.nearbyPresence.attach(transitionSocket, 'Transition laptop');
await new Promise((r) => setTimeout(r, 20));
check('turning visibility on still announces after a same-socket effect cycle',
  transitionSocket.sent.filter((m) => m.event === 'presence_announce').length === 1,
  transitionSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(transitionSocket);
await new Promise((r) => setTimeout(r, 90));

// A completed room withdrawal is final. The sheet's cleanup calls stop() once
// more while returning to the landing page; that idempotent cleanup must not
// cancel the re-attach or leave discovery permanently detached.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const returnSocket = fakeSocket();
nearby.nearbyPresence.attach(returnSocket, 'Return laptop');
await new Promise((r) => setTimeout(r, 20));
nearby.nearbyPresence.stop(returnSocket);
await new Promise((r) => setTimeout(r, 90));
const returnAnnounces = returnSocket.sent.filter((m) => m.event === 'presence_announce').length;
nearby.nearbyPresence.stop(returnSocket);
nearby.nearbyPresence.attach(returnSocket, 'Return laptop');
await new Promise((r) => setTimeout(r, 20));
check('returning to the landing page re-announces after a completed withdrawal',
  returnSocket.sent.filter((m) => m.event === 'presence_announce').length === returnAnnounces + 1,
  returnSocket.sent.map((m) => m.event).join(','));
nearby.nearbyPresence.stop(returnSocket);
await new Promise((r) => setTimeout(r, 90));

// A visible acknowledgement that arrives after the person turned visibility
// off belongs to a superseded control frame. It must not resurrect a token or
// keepalive after the withdraw that the user just asked for.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const staleSocket = controlledSocket();
nearby.nearbyPresence.attach(staleSocket, 'Stale laptop');
await new Promise((r) => setTimeout(r, 20));
nearby.stopVisible();
nearby.nearbyPresence.stop(staleSocket);
nearby.nearbyPresence.attach(staleSocket, 'Stale laptop');
await new Promise((r) => setTimeout(r, 20));
staleSocket.answerAnnounce({ success: true, token: selfToken });
await new Promise((r) => setTimeout(r, 20));
check('a superseded announce acknowledgement cannot resurrect presence',
  nearby.nearbyPresence.getSelfToken() === null,
  `token=${nearby.nearbyPresence.getSelfToken()}; sent=${staleSocket.sent.map((m) => m.event).join(',')}`);
nearby.nearbyPresence.stop(staleSocket);
await new Promise((r) => setTimeout(r, 90));

// ── 9. an early tap must wait for the ordered announce ─────────────────────
// Presence lists are broadcast to observer sockets, so a fast person can tap a
// row before their own announce acknowledgement returns. The lobby socket is
// ordered, but only if the client sends announce first; inviting before that
// frame makes the server answer Not present for a race the user cannot see.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const earlySocket = controlledSocket();
nearby.nearbyPresence.attach(earlySocket, 'Early laptop');
await new Promise((r) => setTimeout(r, 20));
const earlyInvite = nearby.nearbyPresence.invite(otherToken, 30);
await new Promise((r) => setTimeout(r, 20));
check('an invitation waits behind an unacknowledged announce',
  !earlySocket.sent.some((m) => m.event === 'presence_invite'),
  earlySocket.sent.map((m) => m.event).join(','));
earlySocket.answerAnnounce({ success: true, token: selfToken });
await new Promise((r) => setTimeout(r, 20));
check('the queued invitation sends once presence exists',
  earlySocket.sent.some((m) => m.event === 'presence_invite'),
  earlySocket.sent.map((m) => m.event).join(','));
await earlyInvite;
nearby.nearbyPresence.stop(earlySocket);
await new Promise((r) => setTimeout(r, 90));

// ── 10. an unanswered invitation cannot spin forever ───────────────────────
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const inviteSocket = fakeSocket();
nearby.nearbyPresence.attach(inviteSocket, 'Invite laptop');
await new Promise((r) => setTimeout(r, 20));
const inviteResults = [];
const unsubscribeResults = nearby.nearbyPresence.onInviteResult((result) => inviteResults.push(result));
const delivered = await nearby.nearbyPresence.invite(otherToken, 30);
await new Promise((r) => setTimeout(r, 80));
check('a delivered invitation starts as delivered', delivered === true);
check('an unanswered invitation resolves as a timeout',
  inviteResults.some((r) => r.deviceToken === otherToken && r.accepted === false && r.reason === 'timeout'),
  JSON.stringify(inviteResults));

const disconnectedResults = [];
const unsubscribeDisconnectResults = nearby.nearbyPresence.onInviteResult((result) => disconnectedResults.push(result));
await nearby.nearbyPresence.invite(otherToken, 65_000);
inviteSocket.fire('disconnect', 'transport close');
await new Promise((r) => setTimeout(r, 20));
check('a dropped connection answers a pending invitation instead of leaving it busy',
  disconnectedResults.some((r) => r.deviceToken === otherToken && r.accepted === false && r.reason === 'unavailable'),
  JSON.stringify(disconnectedResults));
unsubscribeDisconnectResults();
unsubscribeResults();
nearby.nearbyPresence.stop(inviteSocket);
await new Promise((r) => setTimeout(r, 90));

// ── 11. invitations carry their expiry and answers are acknowledged ───────
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const expirySocket = fakeSocket();
nearby.nearbyPresence.attach(expirySocket, 'Expiry laptop');
await new Promise((r) => setTimeout(r, 20));
const incomingInvites = [];
const unsubscribeIncoming = nearby.nearbyPresence.onInvitation((inv) => incomingInvites.push(inv));
expirySocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Expiry phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'c'.repeat(32),
  expiresIn: 30_000,
});
check('an incoming invitation exposes a local expiry deadline',
  incomingInvites.length === 1 && Math.abs(incomingInvites[0].expiresAt - (fakeNow + 30_000)) < 100,
  JSON.stringify(incomingInvites));
unsubscribeIncoming();
const acceptedAck = await nearby.nearbyPresence.answerInvite(otherToken, true, { roomId: '123e4567-e89b-42d3-a456-426614174000', secret: 'x'.repeat(32) }, 'c'.repeat(32));
check('a successful answer acknowledgement resolves true', acceptedAck === true, String(acceptedAck));
nearby.nearbyPresence.stop(expirySocket);
await new Promise((r) => setTimeout(r, 90));

for (const [label, response, expected] of [
  ['server refusal', { success: false, error: 'Invitation expired or unknown.' }, false],
  ['transport unreachable', { success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." }, undefined],
]) {
  nearby.startVisibleFor();
  const answerSocket = replySocket(response);
  nearby.nearbyPresence.attach(answerSocket, 'Answer laptop');
  await new Promise((r) => setTimeout(r, 20));
  const ack = await nearby.nearbyPresence.answerInvite(otherToken, true, { roomId: '123e4567-e89b-42d3-a456-426614174000', secret: 'x'.repeat(32) }, 'c'.repeat(32));
  check(`an answer acknowledgement distinguishes ${label}`, ack === expected, String(ack));
  nearby.nearbyPresence.stop(answerSocket);
  await new Promise((r) => setTimeout(r, 90));
}

// ── 12. cancellation is a server-correlated invitation state ─────────────
// The sender's close button must do more than hide local UI. While the offer
// is pending the client sends its exact nonce; only the server's cancellation
// echo resolves the outgoing invitation, because an acceptance may already
// have won the race on the server.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const cancelSocket = fakeSocket();
nearby.nearbyPresence.attach(cancelSocket, 'Cancel laptop');
await new Promise((r) => setTimeout(r, 20));
const cancelResults = [];
const unsubscribeCancelResults = nearby.nearbyPresence.onInviteResult((result) => cancelResults.push(result));
const cancelDelivered = await nearby.nearbyPresence.invite(otherToken, 10_000);
check('cancellation fixture invitation is delivered', cancelDelivered === true);
check('the cancellation API exists', typeof nearby.nearbyPresence.cancelInvite === 'function');
const cancelRequested = typeof nearby.nearbyPresence.cancelInvite === 'function'
  ? nearby.nearbyPresence.cancelInvite(otherToken)
  : false;
check('a pending invitation accepts a cancellation request', cancelRequested === true, String(cancelRequested));
const cancelFrame = cancelSocket.sent.find((m) => m.event === 'presence_invite_cancel');
check('cancellation sends the exact invitation nonce to the server',
  cancelFrame?.payload?.deviceId === otherToken && cancelFrame?.payload?.nonce === 'b'.repeat(32),
  JSON.stringify(cancelFrame));
cancelSocket.fire('presence_invite_cancelled', { from: 'a'.repeat(32), to: otherToken, nonce: 'b'.repeat(32) });
check('the server cancellation echo resolves the outgoing invitation as cancelled',
  cancelResults.some((r) => r.deviceToken === otherToken && r.accepted === false && r.reason === 'cancelled'),
  JSON.stringify(cancelResults));
check('local state alone did not resolve the invitation before the echo',
  cancelResults.length === 1,
  JSON.stringify(cancelResults));
unsubscribeCancelResults();

const incomingCancels = [];
const unsubscribeIncomingCancels = typeof nearby.nearbyPresence.onInvitationCancel === 'function'
  ? nearby.nearbyPresence.onInvitationCancel((cancel) => incomingCancels.push(cancel))
  : () => {};
check('the incoming-cancellation subscription API exists', typeof nearby.nearbyPresence.onInvitationCancel === 'function');
cancelSocket.fire('presence_invite_cancelled', { from: otherToken, to: 'a'.repeat(32), nonce: 'c'.repeat(32) });
check('a valid incoming cancellation reaches the invitation UI',
  incomingCancels.length === 1 && incomingCancels[0].from === otherToken && incomingCancels[0].nonce === 'c'.repeat(32),
  JSON.stringify(incomingCancels));
cancelSocket.fire('presence_invite_cancelled', { from: otherToken, to: 'f'.repeat(32), nonce: 'd'.repeat(32) });
cancelSocket.fire('presence_invite_cancelled', { from: 'not-a-token', to: 'a'.repeat(32), nonce: 'e'.repeat(32) });
check('foreign or malformed cancellations are ignored', incomingCancels.length === 1, JSON.stringify(incomingCancels));
unsubscribeIncomingCancels();
nearby.nearbyPresence.stop(cancelSocket);
await new Promise((r) => setTimeout(r, 90));

// Cancellation can happen before the invite acknowledgement has supplied the
// server nonce. Remembering that intent is part of the race contract: the
// cancel frame goes out the moment the nonce exists, never with a guessed one.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const preAckSocket = inviteControlledSocket();
nearby.nearbyPresence.attach(preAckSocket, 'Pre-ack laptop');
await new Promise((r) => setTimeout(r, 20));
const preAckResults = [];
const unsubscribePreAckResults = nearby.nearbyPresence.onInviteResult((result) => preAckResults.push(result));
const preAckInvite = nearby.nearbyPresence.invite(otherToken, 10_000);
await new Promise((r) => setTimeout(r, 20));
check('a cancellation requested before the nonce is still accepted',
  nearby.nearbyPresence.cancelInvite(otherToken) === true);
check('a cancellation before the nonce sends nothing guessed',
  !preAckSocket.sent.some((m) => m.event === 'presence_invite_cancel'),
  preAckSocket.sent.map((m) => `${m.event}:${m.payload?.nonce || 'none'}`).join(','));
preAckSocket.answerInvite({ success: true, nonce: 'b'.repeat(32), expiresIn: 30_000 });
await preAckInvite;
await new Promise((r) => setTimeout(r, 20));
const preAckCancelFrame = preAckSocket.sent.find((m) => m.event === 'presence_invite_cancel');
check('the remembered cancellation sends once the exact nonce arrives',
  preAckCancelFrame?.payload?.deviceId === otherToken && preAckCancelFrame?.payload?.nonce === 'b'.repeat(32),
  JSON.stringify(preAckCancelFrame));
preAckSocket.fire('presence_invite_cancelled', { from: 'a'.repeat(32), to: otherToken, nonce: 'b'.repeat(32) });
check('the remembered cancellation resolves only from the server echo',
  preAckResults.some((r) => r.deviceToken === otherToken && r.accepted === false && r.reason === 'cancelled'),
  JSON.stringify(preAckResults));
unsubscribePreAckResults();
nearby.nearbyPresence.stop(preAckSocket);
await new Promise((r) => setTimeout(r, 90));

// ── 7. token rotation between sessions ─────────────────────────────────────
store.clear();
legacyStore.clear();
globalThis.localStorage.setItem('sharetext.deviceId.v1', '123e4567-e89b-42d3-a456-426614174000');
nearby.startVisibleFor();
const firstId = nearby.getOrCreateDeviceId();
check('a legacy device id is migrated once for continuity', firstId === '123e4567-e89b-42d3-a456-426614174000');
nearby.stopVisible();
check('turning it off drops the session device id', !store.has('sharetext.deviceId.v1'));
nearby.startVisibleFor();
const secondId = nearby.getOrCreateDeviceId();
check('a new visibility session is a new presence id', firstId !== secondId,
  `${firstId.slice(0, 8)}… → ${secondId.slice(0, 8)}…`);
check('the legacy id is removed so it cannot resurrect after rotation', globalThis.localStorage.getItem('sharetext.deviceId.v1') === null);

// ── 5. the deadline survives a reload ──────────────────────────────────────
const stored = Number(store.get('sharetext.presenceVisibleUntil.v1'));
check('the deadline is stored, not a countdown', stored > fakeNow && stored === fakeNow + 600_000);
fakeNow += 4 * 60_000;
check('four minutes later, six remain', nearby.visibleUntil() - fakeNow === 360_000);

// ── 6. a tab that slept through the window ─────────────────────────────────
fakeNow += 7 * 60_000; // total 11 minutes: window closed while asleep
check('a tab that slept past the deadline reports Off', nearby.isPresenceVisible() === false);
check('an expired visibility session drops its presence id', !store.has('sharetext.deviceId.v1'));
nearby.startVisibleFor();
const afterExpiryId = nearby.getOrCreateDeviceId();
check('a window started after expiry is a new presence id', afterExpiryId !== secondId,
  `${secondId.slice(0, 8)}… → ${afterExpiryId.slice(0, 8)}…`);

Date.now = realNow;
console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
