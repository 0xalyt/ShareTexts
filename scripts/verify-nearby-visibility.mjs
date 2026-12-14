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
check('the announce carries a rotating trusted-device recognition tag',
  !!announce && /^[0-9a-f]{32}$/.test(announce.payload?.trust?.salt || '') && /^[A-Za-z0-9_-]{43}$/.test(announce.payload?.trust?.tag || ''),
  announce ? JSON.stringify(announce.payload.trust || null) : 'no announce');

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
// Visibility Off must never announce. The only control closeout is the
// idempotent withdraw: if that dial cannot answer, the client retries so a
// possibly-written stale presence row dies instead of surviving to the TTL.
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

// Automatic pairing can deliver a request while the invitee's React tree is
// still booting after reload. The frame is server-correlated and still open;
// a later UI subscription must receive that pending request instead of the
// inviter waiting for a timeout nobody can see.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const lateSocket = fakeSocket();
nearby.nearbyPresence.attach(lateSocket, 'Late laptop');
await new Promise((r) => setTimeout(r, 20));
lateSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Late phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'f'.repeat(32),
  expiresIn: 30_000,
});
await new Promise((r) => setTimeout(r, 20));
const replayedInvites = [];
const unsubscribeReplayed = nearby.nearbyPresence.onInvitation((inv) => replayedInvites.push(inv));
check('a still-open invitation is replayed to a listener that subscribes after boot',
  replayedInvites.some((inv) => inv.from === otherToken && inv.nonce === 'f'.repeat(32)),
  JSON.stringify(replayedInvites));
unsubscribeReplayed();
const lateAnswer = await nearby.nearbyPresence.answerInvite(otherToken, false, undefined, 'f'.repeat(32));
const lateAnswerFrames = lateSocket.sent.filter((m) => m.event === 'presence_invite_result').length;
const duplicateLateAnswer = await nearby.nearbyPresence.answerInvite(otherToken, false, undefined, 'f'.repeat(32));
check('a consumed invitation cannot be answered twice locally',
  lateAnswer === true && duplicateLateAnswer === false && lateSocket.sent.filter((m) => m.event === 'presence_invite_result').length === lateAnswerFrames,
  JSON.stringify({ lateAnswer, duplicateLateAnswer, frames: lateSocket.sent.filter((m) => m.event === 'presence_invite_result').length }));
nearby.nearbyPresence.stop(lateSocket);
await new Promise((r) => setTimeout(r, 90));

for (const [label, response, expected] of [
  ['server refusal', { success: false, error: 'Invitation expired or unknown.' }, false],
  ['transport unreachable', { success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." }, undefined],
]) {
  nearby.startVisibleFor();
  const answerSocket = replySocket(response);
  nearby.nearbyPresence.attach(answerSocket, 'Answer laptop');
  await new Promise((r) => setTimeout(r, 20));
  answerSocket.fire('presence_invitation', {
    from: otherToken,
    name: 'Answer phone',
    kind: 'phone',
    browser: 'Chrome',
    nonce: 'c'.repeat(32),
    expiresIn: 30_000,
  });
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

// An automatic decline can beat the invitation acknowledgement on another
// socket. The nonce is still exact server correlation: hold that early result
// and apply it as soon as the acknowledgement reveals the nonce, never drop it.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const earlyResultSocket = inviteControlledSocket();
nearby.nearbyPresence.attach(earlyResultSocket, 'Early result laptop');
await new Promise((r) => setTimeout(r, 20));
const earlyResultEvents = [];
const unsubscribeEarlyResultEvents = nearby.nearbyPresence.onInviteResult((result) => earlyResultEvents.push(result));
legacyStore.set('sharetext.recentDevices.v1', JSON.stringify([{ token: otherToken, name: 'Early phone', pairedAt: fakeNow, lastConnectedAt: fakeNow, trustKey: 'k'.repeat(88) }]));
nearby.nearbyPresence.trustedMatches.set(otherToken, { key: 'k'.repeat(88), tag: 'x'.repeat(43) });
const earlyResultInvite = nearby.nearbyPresence.invite(otherToken, 10_000, { automatic: true });
await new Promise((r) => setTimeout(r, 20));
earlyResultSocket.fire('presence_invite_result', {
  accepted: false,
  nonce: 'b'.repeat(32),
  trust: { key: 'r'.repeat(88), proof: 'v'.repeat(88), untrusted: true },
});
earlyResultSocket.answerInvite({ success: true, nonce: 'b'.repeat(32), expiresIn: 30_000 });
await earlyResultInvite;
await new Promise((r) => setTimeout(r, 30));
check('an answer that beats the invite acknowledgement still resolves the invitation',
  earlyResultEvents.some((r) => r.deviceToken === otherToken && r.accepted === false),
  JSON.stringify(earlyResultEvents));
check('an early untrusted answer keeps its exact recovery reason',
  earlyResultEvents.some((r) => r.deviceToken === otherToken && r.reason === 'untrusted'),
  JSON.stringify(earlyResultEvents));
unsubscribeEarlyResultEvents();
nearby.nearbyPresence.stop(earlyResultSocket);
await new Promise((r) => setTimeout(r, 90));

// ── 13. hiding or dropping out closes an incoming request honestly ────────
// Turning Nearby off is an answer, not a disappearing overlay: every request
// already on the table is declined BEFORE the withdrawal, so the sender can
// recover immediately instead of waiting for the server TTL. A transport drop
// cannot send that answer, but it still closes local UI instead of leaving a
// dead request accept-able until its local timer.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const hideInviteSocket = fakeSocket();
nearby.nearbyPresence.attach(hideInviteSocket, 'Hidden invite laptop');
await new Promise((r) => setTimeout(r, 20));
hideInviteSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Closing phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'c'.repeat(32),
  expiresIn: 30_000,
});
const hiddenCloseouts = [];
const unsubscribeHiddenCloseouts = nearby.nearbyPresence.onInvitationCancel((cancel) => hiddenCloseouts.push(cancel));
nearby.stopVisible();
nearby.nearbyPresence.stop(hideInviteSocket);
nearby.nearbyPresence.attach(hideInviteSocket, 'Hidden invite laptop');
await new Promise((r) => setTimeout(r, 30));
const closeoutEvents = hideInviteSocket.sent.map((m) => m.event);
const declineIndex = closeoutEvents.indexOf('presence_invite_result');
const withdrawIndex = closeoutEvents.indexOf('presence_withdraw');
const declineFrame = hideInviteSocket.sent[declineIndex];
check('hiding declines an incoming invitation before withdrawing',
  declineIndex !== -1 && withdrawIndex !== -1 && declineIndex < withdrawIndex &&
  declineFrame?.payload?.to === otherToken && declineFrame?.payload?.accepted === false && declineFrame?.payload?.nonce === 'c'.repeat(32),
  closeoutEvents.join(','));
check('hiding closes the incoming invitation in local UI',
  hiddenCloseouts.some((cancel) => cancel.from === otherToken && cancel.nonce === 'c'.repeat(32)),
  JSON.stringify(hiddenCloseouts));
unsubscribeHiddenCloseouts();
nearby.nearbyPresence.stop(hideInviteSocket);
await new Promise((r) => setTimeout(r, 90));

// The server can still hold this device as present for a few milliseconds
// after the person turns Nearby off. An invitation already in flight during
// that closeout is a race, not consent: it must never surface or auto-accept.
// The client answers it as a decline while the withdrawal catches up.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const hiddenRaceSocket = fakeSocket();
nearby.nearbyPresence.attach(hiddenRaceSocket, 'Hidden race laptop');
await new Promise((r) => setTimeout(r, 20));
const hiddenRaceInvites = [];
const unsubscribeHiddenRaceInvites = nearby.nearbyPresence.onInvitation((inv) => hiddenRaceInvites.push(inv));
nearby.stopVisible();
hiddenRaceSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Racing phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'f'.repeat(32),
  expiresIn: 30_000,
});
await new Promise((r) => setTimeout(r, 30));
const hiddenRaceDecline = hiddenRaceSocket.sent.find((m) => m.event === 'presence_invite_result' && m.payload?.nonce === 'f'.repeat(32));
check('an invitation racing the hidden closeout never reaches local UI',
  hiddenRaceInvites.length === 0,
  JSON.stringify(hiddenRaceInvites));
check('an invitation racing the hidden closeout is declined with its exact nonce',
  hiddenRaceDecline?.payload?.to === otherToken && hiddenRaceDecline?.payload?.accepted === false,
  JSON.stringify({ sent: hiddenRaceSocket.sent.map((m) => `${m.event}:${m.payload?.nonce || ''}`), hiddenRaceDecline }));
unsubscribeHiddenRaceInvites();
nearby.nearbyPresence.stop(hiddenRaceSocket);
await new Promise((r) => setTimeout(r, 90));

// The first visible announce performs WebCrypto work before it is written.
// Turning Nearby off in that same instant must not let the withdrawal jump
// ahead on the ordered socket; if it did, the server would apply withdraw →
// announce and leave the supposedly hidden device visible.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const orderSocket = controlledSocket();
nearby.nearbyPresence.attach(orderSocket, 'Ordering laptop');
nearby.stopVisible();
nearby.nearbyPresence.stop(orderSocket);
nearby.nearbyPresence.attach(orderSocket, 'Ordering laptop');
await new Promise((r) => setTimeout(r, 20));
orderSocket.answerAnnounce({ success: true, token: selfToken });
await new Promise((r) => setTimeout(r, 40));
const orderedEvents = orderSocket.sent.map((m) => m.event);
check('a hidden closeout cannot overtake the announce it is closing',
  orderedEvents.indexOf('presence_announce') !== -1 && orderedEvents.indexOf('presence_withdraw') !== -1 &&
  orderedEvents.indexOf('presence_announce') < orderedEvents.indexOf('presence_withdraw'),
  orderedEvents.join(','));
nearby.nearbyPresence.stop(orderSocket);
await new Promise((r) => setTimeout(r, 90));

// Automatic expiry is the same privacy decision as the Off control. If a
// request is still open when the ten-minute window ends, the invitee must
// decline it before the withdrawal instead of leaving a dead overlay behind.
store.clear();
legacyStore.clear();
nearby.startVisibleFor(120);
const expiryCloseoutSocket = fakeSocket();
nearby.nearbyPresence.attach(expiryCloseoutSocket, 'Expiry closeout laptop');
await new Promise((r) => setTimeout(r, 20));
expiryCloseoutSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Expiring phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: '0'.repeat(32),
  expiresIn: 30_000,
});
const expiryCloseouts = [];
const unsubscribeExpiryCloseouts = nearby.nearbyPresence.onInvitationCancel((cancel) => expiryCloseouts.push(cancel));
await new Promise((r) => setTimeout(r, 500));
const expiryEvents = expiryCloseoutSocket.sent.map((m) => m.event);
const expiryDeclineIndex = expiryEvents.indexOf('presence_invite_result');
const expiryWithdrawIndex = expiryEvents.indexOf('presence_withdraw');
const expiryDecline = expiryCloseoutSocket.sent[expiryDeclineIndex];
check('automatic expiry declines an open invitation before withdrawing',
  expiryDeclineIndex !== -1 && expiryWithdrawIndex !== -1 && expiryDeclineIndex < expiryWithdrawIndex &&
  expiryDecline?.payload?.to === otherToken && expiryDecline?.payload?.accepted === false && expiryDecline?.payload?.nonce === '0'.repeat(32),
  expiryEvents.join(','));
check('automatic expiry closes the incoming invitation in local UI',
  expiryCloseouts.some((cancel) => cancel.from === otherToken && cancel.nonce === '0'.repeat(32)),
  JSON.stringify(expiryCloseouts));
unsubscribeExpiryCloseouts();
nearby.nearbyPresence.stop(expiryCloseoutSocket);
await new Promise((r) => setTimeout(r, 90));

// Trust metadata makes decline construction asynchronous. Hiding must still
// finish those exact answers before the withdraw frame: ordering, not hope,
// is what makes the closeout intelligible to the sender.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const hideTrustedSocket = fakeSocket();
nearby.nearbyPresence.attach(hideTrustedSocket, 'Trusted hiding laptop');
await new Promise((r) => setTimeout(r, 20));
hideTrustedSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Trusted closing phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'e'.repeat(32),
  expiresIn: 30_000,
  trust: { key: 'k'.repeat(88), challenge: '4'.repeat(32) },
});
await new Promise((r) => setTimeout(r, 20));
nearby.stopVisible();
nearby.nearbyPresence.stop(hideTrustedSocket);
nearby.nearbyPresence.attach(hideTrustedSocket, 'Trusted hiding laptop');
await new Promise((r) => setTimeout(r, 40));
const trustedCloseoutEvents = hideTrustedSocket.sent.map((m) => m.event);
const trustedDeclineIndex = trustedCloseoutEvents.indexOf('presence_invite_result');
const trustedWithdrawIndex = trustedCloseoutEvents.indexOf('presence_withdraw');
const trustedDecline = hideTrustedSocket.sent[trustedDeclineIndex];
check('hiding completes a trust-carrying decline before withdrawing',
  trustedDeclineIndex !== -1 && trustedWithdrawIndex !== -1 && trustedDeclineIndex < trustedWithdrawIndex &&
  trustedDecline?.payload?.nonce === 'e'.repeat(32) && typeof trustedDecline?.payload?.trust?.proof === 'string',
  JSON.stringify({ events: trustedCloseoutEvents, decline: trustedDecline?.payload }));
nearby.nearbyPresence.stop(hideTrustedSocket);
await new Promise((r) => setTimeout(r, 90));

// Accepting is also asynchronous because the answer carries a fresh ECDSA
// proof. A room transition withdraws presence 80ms later; that control frame
// must wait for the already-initiated answer emission. Otherwise withdrawal
// cleanup can burn the invitation first and strand the invitee in a room the
// inviter was told had declined.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const acceptRaceSocket = fakeSocket();
nearby.nearbyPresence.attach(acceptRaceSocket, 'Accept race laptop');
await new Promise((r) => setTimeout(r, 20));
acceptRaceSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Accept race phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'a'.repeat(32),
  expiresIn: 30_000,
  trust: { key: 'k'.repeat(88), challenge: '5'.repeat(32) },
});
await new Promise((r) => setTimeout(r, 20));
const realSign = crypto.subtle.sign.bind(crypto.subtle);
let releaseSign = null;
let gateOpen = false;
crypto.subtle.sign = (...args) => new Promise((resolve, reject) => {
  releaseSign = () => {
    gateOpen = true;
    realSign(...args).then(resolve, reject);
  };
});
const answerPromise = nearby.nearbyPresence.answerInvite(otherToken, true, { roomId: 'accept-race', secret: 'accept-secret' }, 'a'.repeat(32));
await new Promise((r) => setTimeout(r, 10));
nearby.nearbyPresence.stop(acceptRaceSocket);
await new Promise((r) => setTimeout(r, 130));
const eventsBeforeSignRelease = acceptRaceSocket.sent.map((m) => m.event);
check('a withdrawal waits for an answer whose signature is still being made',
  !eventsBeforeSignRelease.includes('presence_withdraw'),
  eventsBeforeSignRelease.join(','));
if (releaseSign) releaseSign();
crypto.subtle.sign = realSign;
await answerPromise;
await new Promise((r) => setTimeout(r, 30));
const raceEvents = acceptRaceSocket.sent.map((m) => m.event);
check('an accepted answer is emitted before the room-presence withdrawal',
  raceEvents.indexOf('presence_invite_result') !== -1 && raceEvents.indexOf('presence_withdraw') !== -1 &&
  raceEvents.indexOf('presence_invite_result') < raceEvents.indexOf('presence_withdraw') && gateOpen,
  raceEvents.join(','));
nearby.nearbyPresence.stop(acceptRaceSocket);
await new Promise((r) => setTimeout(r, 90));

store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const dropInviteSocket = fakeSocket();
nearby.nearbyPresence.attach(dropInviteSocket, 'Dropped invite laptop');
await new Promise((r) => setTimeout(r, 20));
dropInviteSocket.fire('presence_invitation', {
  from: otherToken,
  name: 'Dropped phone',
  kind: 'phone',
  browser: 'Chrome',
  nonce: 'd'.repeat(32),
  expiresIn: 30_000,
});
const dropCloseouts = [];
const unsubscribeDropCloseouts = nearby.nearbyPresence.onInvitationCancel((cancel) => dropCloseouts.push(cancel));
dropInviteSocket.fire('disconnect', 'transport close');
await new Promise((r) => setTimeout(r, 20));
check('a dropped connection closes the incoming invitation in local UI',
  dropCloseouts.some((cancel) => cancel.from === otherToken && cancel.nonce === 'd'.repeat(32)),
  JSON.stringify(dropCloseouts));
unsubscribeDropCloseouts();
nearby.nearbyPresence.stop(dropInviteSocket);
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

// ── trusted-device cryptography: positive proof and negative controls ─────
// The browser regression proves the product flow. These controls prove the
// cryptographic boundary itself: copied recognition tags are ambiguous, a
// proof bound to the wrong token is not trusted, and an answer proof is bound
// to the exact server nonce.
const identityA = await nearby.getNearbyIdentity();
legacyStore.delete('sharetext.nearbyIdentity.v1');
const nearbyB = await import(pathToFileURL(path.join(tmp, 'nearby.js')).href + '?trust-peer=' + realNow());
const identityB = await nearbyB.getNearbyIdentity();
check('trust regression fixture creates two distinct device keys',
  !!identityA && !!identityB && identityA.publicKey !== identityB.publicKey);
if (identityA && identityB) {
  const tokenA2 = 'a'.repeat(32);
  const tokenB2 = 'e'.repeat(32);
  const salt = '1'.repeat(32);
  const nonce = '2'.repeat(32);
  const tagB = await nearbyB.trustTagForKey(identityB.publicKey, salt);
  const matched = await nearbyB.matchTrustedAnnouncements(
    [{ id: tokenB2, trust: { salt, tag: tagB } }],
    [{ trustKey: identityB.publicKey }],
  );
  check('a remembered key recognizes exactly the rotating tag', matched.get(tokenB2)?.key === identityB.publicKey);
  const duplicated = await nearbyB.matchTrustedAnnouncements(
    [{ id: tokenB2, trust: { salt, tag: tagB } }, { id: 'f'.repeat(32), trust: { salt, tag: tagB } }],
    [{ trustKey: identityB.publicKey }],
  );
  check('a copied duplicated tag is ambiguous and matches nothing', duplicated.size === 0);

  const firstInvite = await nearby.createInviteTrust({
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
  });
  check('a first manual invitation proves possession of its presented key', typeof firstInvite?.proof === 'string',
    JSON.stringify(firstInvite));
  const firstManualInvite = firstInvite && await nearbyB.validateInviteTrust({
    wire: firstInvite,
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
    ownTag: tagB,
    recents: [],
  });
  check('a valid first manual proof may be anchored after human approval',
    firstManualInvite?.trusted === false && firstManualInvite?.rememberKey === true,
    JSON.stringify(firstManualInvite));
  const prooflessFirstInvite = firstInvite ? { ...firstInvite } : null;
  if (prooflessFirstInvite) delete prooflessFirstInvite.proof;
  const prooflessManualInvite = prooflessFirstInvite && await nearbyB.validateInviteTrust({
    wire: prooflessFirstInvite,
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
    ownTag: tagB,
    recents: [],
  });
  check('a proofless key never re-anchors remembered trust', prooflessManualInvite?.rememberKey === false,
    JSON.stringify(prooflessManualInvite));

  const invite = await nearby.createInviteTrust({
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
    inviteeKey: identityB.publicKey,
    peerTag: tagB,
  });
  const validInvite = invite && await nearbyB.validateInviteTrust({
    wire: invite,
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
    ownTag: tagB,
    recents: [{ trustKey: identityA.publicKey }],
  });
  check('a valid inviter proof is trusted', validInvite?.trusted === true);
  const wrongTokenInvite = invite && await nearbyB.validateInviteTrust({
    wire: invite,
    inviterToken: '9'.repeat(32),
    inviteeToken: tokenB2,
    ownTag: tagB,
    recents: [{ trustKey: identityA.publicKey }],
  });
  check('the same proof is rejected for a different rotating token', wrongTokenInvite?.trusted === false);
  check('a cryptographically invalid proof never re-anchors a remembered key', wrongTokenInvite?.rememberKey === false,
    JSON.stringify(wrongTokenInvite));
  const unknownManualInvite = invite && await nearbyB.validateInviteTrust({
    wire: invite,
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
    ownTag: tagB,
    recents: [],
  });
  check('a manual invitation may re-anchor an unverified replacement key',
    unknownManualInvite?.trusted === false && unknownManualInvite?.rememberKey === true,
    JSON.stringify(unknownManualInvite));

  // An automatic recovery attempt is machine-to-machine only. If its proof
  // cannot be verified, it must decline itself before any consent prompt or
  // room exists; the inviter can then recover through an explicitly manual retry.
  legacyStore.delete('sharetext.recentDevices.v1');
  store.clear();
  nearby.startVisibleFor();
  const autoSocket = fakeSocket();
  nearby.nearbyPresence.attach(autoSocket, 'Automatic recovery laptop');
  await new Promise((r) => setTimeout(r, 20));
  const automaticWire = await nearbyB.createInviteTrust({
    inviterToken: otherToken,
    inviteeToken: 'a'.repeat(32),
    inviteeKey: identityA.publicKey,
    peerTag: 'x'.repeat(43),
  });
  automaticWire.automatic = true;
  const automaticIncoming = [];
  const unsubscribeAutomaticIncoming = nearby.nearbyPresence.onInvitation((inv) => automaticIncoming.push(inv));
  autoSocket.fire('presence_invitation', {
    from: otherToken,
    name: 'Recovered phone',
    kind: 'phone',
    browser: 'Chrome',
    nonce: 'f'.repeat(32),
    expiresIn: 30_000,
    trust: automaticWire,
  });
  await new Promise((r) => setTimeout(r, 80));
  const automaticDecline = autoSocket.sent.find((m) => m.event === 'presence_invite_result' && m.payload?.nonce === 'f'.repeat(32));
  check('an unverifiable automatic invitation never reaches the consent UI', automaticIncoming.length === 0, JSON.stringify(automaticIncoming));
  check('an unverifiable automatic invitation declines itself before room creation',
    automaticDecline?.payload?.accepted === false && automaticDecline?.payload?.trust?.untrusted === true,
    JSON.stringify(automaticDecline));
  unsubscribeAutomaticIncoming();
  nearby.nearbyPresence.stop(autoSocket);
  await new Promise((r) => setTimeout(r, 90));

  const answer = invite && await nearbyB.createAnswerTrust({
    invite,
    nonce,
    inviterToken: tokenA2,
    inviteeToken: tokenB2,
  });
  check('a valid answer proof verifies for the inviter',
    !!answer && await nearby.validateAnswerTrust({
      invite,
      result: answer,
      nonce,
      inviterToken: tokenA2,
      inviteeToken: tokenB2,
      expectedInviteeKey: identityB.publicKey,
    }));
  check('the same answer proof is rejected for a different server nonce',
    !!answer && !(await nearby.validateAnswerTrust({
      invite,
      result: answer,
      nonce: '3'.repeat(32),
      inviterToken: tokenA2,
      inviteeToken: tokenB2,
      expectedInviteeKey: identityB.publicKey,
    })));
}

// Forgetting a remembered device is an immediate revocation decision. Even
// if its live row was recognized before the forget, a later automatic attempt
// must re-read local memory instead of using the stale recognition hint.
store.clear();
legacyStore.clear();
nearby.startVisibleFor();
const forgottenSocket = fakeSocket();
nearby.nearbyPresence.attach(forgottenSocket, 'Forgetting laptop');
await new Promise((r) => setTimeout(r, 20));
legacyStore.set('sharetext.recentDevices.v1', JSON.stringify([{ token: otherToken, name: 'Forgotten phone', pairedAt: fakeNow, lastConnectedAt: fakeNow, trustKey: 'k'.repeat(88) }]));
nearby.nearbyPresence.trustedMatches.set(otherToken, { key: 'k'.repeat(88), tag: 'x'.repeat(43) });
legacyStore.delete('sharetext.recentDevices.v1');
const forgottenInvite = nearby.nearbyPresence.invite(otherToken, 10_000, { automatic: true });
const forgottenDelivered = await forgottenInvite;
check('a forgotten trusted key cannot authorize a later automatic invite',
  forgottenDelivered === false && !forgottenSocket.sent.some((m) => m.event === 'presence_invite'),
  JSON.stringify({ forgottenDelivered, sent: forgottenSocket.sent.map((m) => m.event) }));
nearby.nearbyPresence.stop(forgottenSocket);
await new Promise((r) => setTimeout(r, 90));

Date.now = realNow;
console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
