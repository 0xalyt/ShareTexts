import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Regressions: another live room must not overwrite this room's history,
// and closing either room must not clear the other's restore credentials.
const values = new Map();
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: key => values.delete(key),
  key: index => [...values.keys()][index] ?? null,
  get length() { return values.size; },
};
const bundle = await build({
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(process.cwd() + '/package.json')});` },
  stdin: { contents: `export * from './src/lib/session/persistence'; export * from './src/lib/cloudflareSocket'; export * from './src/lib/webrtc'; export * from './src/lib/composerIntent'; export * from './src/lib/roomRoster';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm',
  define: { 'import.meta.env': JSON.stringify({ VITE_SIGNALING_URL: 'http://localhost:8787', DEV: true }) },
});
const { saveStoredSession, loadStoredSession, saveLastStayRoom, loadLastStayRoom, storedRoomScopes, CloudflareSocket, PeerManager, discardComposerIntent, composerIntentGeneration, RoomRoster } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const first = { roomId: 'first-room', secret: 'first-secret', isCreator: true, messages: [{ id: 'first-message', text: 'Only first room' }] };
const second = { roomId: 'second-room', secret: 'second-secret', isCreator: true, messages: [{ id: 'second-message', text: 'Only second room' }] };
saveStoredSession(first);
saveStoredSession(second, 'second-slot');
assert.equal(loadStoredSession()?.roomId, 'first-room', 'creating a second room must not replace the first saved room');
assert.equal(loadStoredSession('second-slot')?.messages[0].text, 'Only second room');
saveLastStayRoom({ roomId: 'first-room', secret: 'first-secret' });
saveLastStayRoom({ roomId: 'second-room', secret: 'second-secret' }, 'second-slot');
saveStoredSession(null, 'second-slot');
assert.equal(loadStoredSession()?.messages[0].text, 'Only first room', 'closing the second room must preserve first-room history');
assert.equal(loadLastStayRoom()?.roomId, 'first-room', 'Stay connected promises belong to their own room');
assert.equal(loadLastStayRoom('second-slot')?.roomId, 'second-room');
saveStoredSession(second, 'second-slot');
saveStoredSession(null);
assert.equal(loadStoredSession('second-slot')?.roomId, 'second-room', 'closing the original room must leave the second restorable');
console.log('PASS independent room history, restore credentials and Stay connected promises');
assert.deepEqual(storedRoomScopes().sort(), ['default', 'second-slot'], 'saved rooms remain discoverable without a navigation index, including Stay connected-only credentials');

function socket() {
  const listeners = new Map();
  return { connected: true, on: (name, fn) => listeners.set(name, fn), emit() {}, off() {}, dispatch: (name, data) => listeners.get(name)?.(data) };
}
const firstSocket = socket(), secondSocket = socket();
const firstLink = new PeerManager('first-room', 'first-secret', false, {}, () => firstSocket);
const secondLink = new PeerManager('second-room', 'second-secret', false, {}, () => secondSocket);
try {
  const received = [];
  firstLink.acceptRelay = data => received.push(['first', data]);
  secondLink.acceptRelay = data => received.push(['second', data]);
  // The same device may be in both rooms; its link must not steal the other.
  firstLink.attach('same-device');
  secondLink.attach('same-device');
  firstSocket.dispatch('relay_message', { from: 'same-device', data: 'one' });
  secondSocket.dispatch('relay_message', { from: 'same-device', data: 'two' });
  firstLink.destroy();
  secondSocket.dispatch('relay_message', { from: 'same-device', data: 'still open' });
  assert.deepEqual(received, [['first', 'one'], ['second', 'two'], ['second', 'still open']]);
  console.log('PASS room-scoped signaling, including identical participant IDs and independent teardown');
} finally { firstLink.destroy(); secondLink.destroy(); }

const older = Object.create(CloudflareSocket.prototype);
older.roomCids = { 'first-room': 'first-client' };
older.saveRoomCids('first-room');
const newer = Object.create(CloudflareSocket.prototype);
newer.roomCids = { 'first-room': 'first-client', 'second-room': 'second-client' };
newer.saveRoomCids('second-room');
older.saveRoomCids('first-room');
assert.equal(JSON.parse(localStorage.getItem('sharetext.roomCids'))['second-room'], 'second-client', 'a background reconnect must not erase another live room identity');
console.log('PASS independent room identities survive background reconnects');

globalThis.window = { __stHomeDropFiles: ['foreground-file'], __stPendingIntentText: 'foreground text' };
const draftGeneration = composerIntentGeneration();
discardComposerIntent('background-room', false);
assert.equal(composerIntentGeneration(), draftGeneration, 'background teardown must not invalidate the foreground final draft flush');
assert.equal(window.__stPendingIntentText, 'foreground text', 'background teardown must not clear a foreground handoff');
discardComposerIntent('foreground-room');
assert.equal(composerIntentGeneration(), draftGeneration + 1);
assert.equal(window.__stPendingIntentText, undefined);
console.log('PASS background closure preserves foreground draft and handoff intent');

const roster = new RoomRoster();
roster.reset('self');
roster.upsert({ id: 'peer', name: 'Studio', platform: 'desktop', joinedAt: 1 }, { link: 'connected' });
let mirrored = roster.entries();
roster.subscribe(() => { mirrored = roster.entries(); });
roster.reset(null);
assert.deepEqual(mirrored, [], 'room closure must notify mounted background views, not leave a stale Connected rail row');
console.log('PASS room closure clears subscribed device and rail state');
