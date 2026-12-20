import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { tsImport } from 'tsx/esm/api';

const { protectUnsentDraft, restoreDraftFields } = await tsImport('../src/lib/roomDraftFields.ts', import.meta.url);
const emptyDraft = { text: '', attachments: [], pendingShares: [] };
const pendingFile = { id: 'draft-file', type: 'file', name: 'empty.txt', size: 0, status: 'draft', file: new File([], 'empty.txt') };
const restoredDraft = restoreDraftFields({ ...emptyDraft, attachments: [pendingFile], updatedAt: Date.now() });
assert.deepEqual(restoredDraft.attachments.map(attachment => [attachment.file.name, attachment.file.size]), [['empty.txt', 0]], 'valid empty files must survive draft restoration');
for (const [fields, shouldWarn] of [
  [emptyDraft, false],
  [{ ...emptyDraft, text: '  \n' }, false],
  [{ ...emptyDraft, text: 'Unsent note' }, true],
  [{ ...emptyDraft, attachments: [pendingFile] }, true],
  [{ ...emptyDraft, pendingShares: [{ text: 'Waiting shared note', files: [] }] }, true],
  [{ ...emptyDraft, pendingShares: [{ text: '', files: [pendingFile.file] }] }, true],
  [{ ...emptyDraft, pendingShares: [{ text: '', files: [] }] }, false],
]) {
  const event = { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
  protectUnsentDraft(event, fields);
  assert.equal(event.prevented, shouldWarn, 'only real unsent content should invoke the browser leave warning');
  assert.equal(event.returnValue, shouldWarn ? '' : undefined, 'retain the native beforeunload contract without inventing custom browser copy');
}
console.log('PASS unsent-draft exit protection: text, zero-byte files, queued shares, empty drafts');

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
const { getRecentDevices, recordRecentDevice } = await tsImport('../src/lib/pairing.ts', import.meta.url);
const legacyRecent = { token: 'old-token', name: 'My PC', pairedAt: Date.now() - 2000, lastConnectedAt: Date.now() - 1000 };
values.set('sharetext.recentDevices.v1', JSON.stringify([legacyRecent]));
recordRecentDevice('new-token', 'My PC');
assert.deepEqual(getRecentDevices().find(device => device.token === legacyRecent.token), legacyRecent,
  'a distinct peer with the same normalized name must not replace a saved pairing');
assert.equal(getRecentDevices().length, 2, 'display names are not pairing identity');
recordRecentDevice('new-token', 'Renamed PC');
assert.equal(getRecentDevices().filter(device => device.token === 'new-token').length, 1);
assert.equal(getRecentDevices().find(device => device.token === 'new-token')?.name, 'Renamed PC');
const pairedKey = 'k'.repeat(88);
recordRecentDevice('first-presence-token', 'Keyed PC', pairedKey);
recordRecentDevice('rotated-presence-token', 'Keyed PC', pairedKey);
const keyedRows = getRecentDevices().filter(device => device.trustKey === pairedKey);
assert.equal(keyedRows.length, 1, 'the same pairing key survives presence-token rotation in one row');
assert.equal(keyedRows[0].token, 'rotated-presence-token');
recordRecentDevice('lookalike-token', 'Keyed PC', 'a'.repeat(88));
assert.equal(getRecentDevices().filter(device => device.trustKey === pairedKey).length, 1,
  'a different key must not overwrite the remembered pairing merely because the name matches');
const replacementKey = 'z'.repeat(88);
recordRecentDevice('rotated-presence-token', 'Keyed PC', replacementKey);
const replacementRows = getRecentDevices().filter(device => device.token === 'rotated-presence-token');
assert.equal(replacementRows.length, 1, 'manual recovery on the exact same presence token must not duplicate a remembered device');
assert.equal(replacementRows[0].trustKey, replacementKey, 'manual recovery re-anchors the replacement key for that exact presence token');
values.delete('sharetext.recentDevices.v1');
console.log('PASS Nearby recents retain saved pairings and use keys, not names, across rotating tokens');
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

// Device identity belongs to the room seat, not a persisted physical socket.
const NativeWebSocket = globalThis.WebSocket;
const dials = [];
globalThis.WebSocket = class {
  static OPEN = 1;
  url;
  readyState = 0;
  frames = [];
  constructor(url) {
    this.url = new URL(url);
    dials.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send(frame) {
    const request = JSON.parse(frame);
    this.frames.push(request);
    if (request.id) queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'ack', id: request.id, ok: true }) }));
  }
  close() { this.readyState = 3; queueMicrotask(() => this.onclose?.()); }
};
const older = new CloudflareSocket('http://localhost:8787');
const newer = new CloudflareSocket('http://localhost:8787');
const resume = (transport, roomId, pid) => new Promise(resolve => transport.emit('resume_room', { roomId, secret: 'room-secret', pid }, resolve));
try {
  assert.equal((await resume(older, 'first-room', 'first-device')).success, true);
  assert.equal((await resume(newer, 'second-room', 'second-device')).success, true);
  const [firstDial, secondDial] = dials;
  firstDial.close();
  await new Promise(setImmediate);
  assert.equal((await resume(older, 'first-room', 'first-device')).success, true);
  const replacement = dials.at(-1);
  assert.notEqual(replacement.url.searchParams.get('cid'), firstDial.url.searchParams.get('cid'), 'a half-open old socket must not steal recovered relay traffic');
  assert.ok(replacement.frames.some(frame => frame.event === 'resume_room' && frame.payload.pid === 'first-device'));
  assert.equal(dials.length, 3, 'background reconnect must not redial the other room');
  assert.equal(secondDial.readyState, 1, 'the other room keeps its own open connection');
  await older.sendRelay({ roomId: 'first-room', data: 'first-room text' });
  await newer.sendRelay({ roomId: 'second-room', data: 'second-room text' });
  assert.equal(replacement.frames.at(-1).payload.data, 'first-room text');
  assert.equal(secondDial.frames.at(-1).payload.data, 'second-room text');
  console.log('PASS independent room identities and targeted connections survive background reconnects');
} finally {
  await older.sendClose(); await newer.sendClose();
  globalThis.WebSocket = NativeWebSocket;
}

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
