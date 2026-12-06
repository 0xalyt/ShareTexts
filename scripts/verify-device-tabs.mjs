import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(process.cwd() + '/package.json')});` },
  stdin: { contents: `export * from './src/lib/roomTabs'; export * from './src/lib/roomRoster'; export * from './src/lib/cloudflareSocket'; export * from './src/lib/recipientState'; export * from './src/lib/peerConnections';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm',
  define: { 'import.meta.env': JSON.stringify({ VITE_SIGNALING_URL: 'http://localhost:8787', DEV: true }) },
});
const { messageInDeviceTab: includes, roomDeviceLabel, roomDraftKey, mergeDeviceTabPeers, roomHasReadyRecipient, RoomRoster, CloudflareSocket, withRecipientState, partialFileDelivery, PeerManager, PeerConnectionManager } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const labelPeers = [
  { id: 'self', name: 'Linux PC', joinedAt: 1, isSelf: true },
  { id: 'other', name: 'Linux PC', joinedAt: 2, isSelf: false },
  { id: 'named', name: 'Linux PC 2', joinedAt: 3, isSelf: false },
];
assert.equal(roomDeviceLabel(labelPeers, 'self', 'Unknown'), 'Linux PC · 1');
assert.equal(roomDeviceLabel(labelPeers, 'other', 'Unknown'), 'Linux PC · 2', 'include the local device in duplicate detection');
assert.equal(roomDeviceLabel([...labelPeers].reverse(), 'other', 'Unknown'), 'Linux PC · 2', 'labels must not depend on roster array order');
assert.equal(roomDeviceLabel(labelPeers, 'named', 'Unknown'), 'Linux PC 2', 'a literal numeric name must not collide with an added ordinal');
assert.equal(roomDeviceLabel(labelPeers, 'gone', 'Old phone'), 'Old phone');
assert.equal(labelPeers[1].name, 'Linux PC', 'display labels never rename a peer on the wire');
console.log('PASS device labels include self, stay ordered by joining, and preserve original names');
const genericSelf = { ...labelPeers[0], name: 'Device' };
const renamedPeer = { ...labelPeers[1], name: 'Studio PC' };
const namedSelf = mergeDeviceTabPeers([], [genericSelf, renamedPeer], 'Studio PC');
assert.equal(namedSelf.find(peer => peer.isSelf).name, 'Studio PC', 'local UI name overrides the generic signaling self name');
assert.equal(roomDeviceLabel(namedSelf, 'self', 'Unknown'), 'Studio PC · 1');
assert.equal(roomDeviceLabel(namedSelf, 'other', 'Unknown'), 'Studio PC · 2', 'the renamed device sees the same duplicate suffixes as its peers');
const renamedSelf = mergeDeviceTabPeers(namedSelf, [genericSelf, renamedPeer], 'Desk');
assert.equal(roomDeviceLabel(renamedSelf, 'self', 'Unknown'), 'Desk', 'a second live rename updates the local projection');
assert.equal(roomDeviceLabel(renamedSelf, 'other', 'Unknown'), 'Studio PC');
assert.equal(genericSelf.name, 'Device', 'local naming never mutates authoritative wire membership');
console.log('PASS live self renames update all local duplicate-name labels without changing membership');
const helloReplies = [];
const helloPeer = { peerRelayFragments: true, relayCapabilityWaiters: new Set(), sendHello: reply => helloReplies.push(reply) };
PeerManager.prototype.routeControl.call(helloPeer, { type: 'hello', name: 'Tablet', platform: 'tablet', requestReply: true, features: ['relay-fragments-v1'] });
assert.deepEqual(helloReplies, [false], 'a refreshed peer must receive the existing device name/capabilities again');
PeerManager.prototype.routeControl.call(helloPeer, { type: 'hello', name: 'Tablet', requestReply: false, features: ['relay-fragments-v1'] });
assert.deepEqual(helloReplies, [false], 'hello replies must not ping-pong');
let constructed = 0;
const manager = new PeerConnectionManager('room', 'local-test');
const fakePeer = { isDestroyed: () => false, destroy() {} };
const factory = async () => { constructed++; return fakePeer; };
const pair = await Promise.all([manager.ensure('phone', {}, factory), manager.ensure('phone', {}, factory)]);
assert.equal(constructed, 1, 'concurrent selection and send must not construct competing links for one participant');
assert.equal(pair[0], pair[1]);
let phoneRetries = 0, laptopRetries = 0;
fakePeer.isReady = () => false;
fakePeer.retryConnection = () => { phoneRetries++; };
const healthyLaptop = { ...fakePeer, isReady: () => true, retryConnection: () => { laptopRetries++; } };
await manager.ensure('laptop', {}, async () => healthyLaptop);
assert.equal(typeof manager.retryLink, 'function', 'reconnect must have a participant-scoped path');
manager.retryLink('phone'); manager.retryLink('laptop');
assert.equal(phoneRetries, 1);
assert.equal(laptopRetries, 0, 'reconnecting one peer must leave a healthy upload link untouched');
assert.equal(manager.get('laptop'), healthyLaptop);
manager.destroy();
console.log('PASS refreshed peer hello reply without loops and concurrent link deduplication');
let outgoingFile = { sender: 'me', attachment: { status: 'preparing', recipients: [{ recipientId: 'phone', state: 'pending' }, { recipientId: 'laptop', state: 'pending' }] } };
outgoingFile = withRecipientState(outgoingFile, 'phone', { state: 'sending', progress: .5, startedAt: 10 });
assert.equal(outgoingFile.attachment.status, 'sending');
assert.equal(outgoingFile.attachment.progress, .25);
outgoingFile = withRecipientState(outgoingFile, 'phone', { state: 'sent', progress: 1, completedAt: 20 });
assert.notEqual(outgoingFile.attachment.status, 'complete', 'one completed leg is not whole-share success');
outgoingFile = withRecipientState(outgoingFile, 'laptop', { state: 'failed', completedAt: 30 });
assert.equal(outgoingFile.attachment.status, 'failed');
assert.equal(outgoingFile.attachment.recipients[0].state, 'sent', 'one failed peer must not reset a successful leg');
assert.deepEqual(partialFileDelivery(outgoingFile.attachment.recipients), { sent: 1, total: 2 }, 'one failed leg must not hide the successful copy');
const splitDecision = withRecipientState(outgoingFile, 'laptop', { state: 'cancelled' });
assert.deepEqual(partialFileDelivery(splitDecision.attachment.recipients), { sent: 1, total: 2 }, 'declining one copy must not label the whole send cancelled');
outgoingFile = withRecipientState(outgoingFile, 'laptop', { state: 'waiting', progress: 0, startedAt: 40 });
assert.equal(outgoingFile.attachment.status, 'waiting');
assert.equal(partialFileDelivery(outgoingFile.attachment.recipients), undefined, 'a pending decision is not a final partial result');
outgoingFile = withRecipientState(outgoingFile, 'laptop', { state: 'sent', progress: 1, completedAt: 50 });
assert.equal(outgoingFile.attachment.status, 'complete', 'sender must leave Preparing after delivery');
assert.equal(outgoingFile.attachment.progress, 1);
assert.equal(outgoingFile.attachment.completedAt, 50);
assert.equal(partialFileDelivery(outgoingFile.attachment.recipients), undefined, 'all-success retains the normal completion status');
assert.equal(partialFileDelivery([{ recipientId: 'phone', state: 'cancelled' }, { recipientId: 'laptop', state: 'cancelled' }]), undefined, 'all-declined must not claim delivery');
console.log('PASS independent transfer progress, partial failure, retry and aggregate completion');
const incoming = { id: 'received', sender: 'partner', senderParticipantId: 'phone' };
assert.equal(includes(incoming, 'phone'), true);
assert.equal(includes(incoming, 'laptop'), false);
assert.equal(includes(incoming, null), true);
assert.equal(includes({ sender: 'partner' }, 'phone'), false, 'unattributed legacy messages must not leak into a device thread');
for (const message of [
  { sender: 'me', recipientParticipantIds: ['phone'] },
  { sender: 'me', textRecipients: [{ recipientId: 'phone', state: 'sent' }] },
  { sender: 'me', attachment: { recipients: [{ recipientId: 'phone', state: 'sent' }] } },
]) {
  assert.equal(includes(message, 'phone'), true);
  assert.equal(includes(message, 'laptop'), false);
}
assert.equal(includes({ sender: 'me', recipientParticipantIds: ['phone', 'laptop'] }, 'laptop'), true);
assert.equal(roomDraftKey('room-a', null), 'room-a', 'retain existing all-devices drafts');
assert.notEqual(roomDraftKey('room-a', 'phone'), roomDraftKey('room-a', 'laptop'));
assert.notEqual(roomDraftKey('room-a', 'phone'), roomDraftKey('room-b', 'phone'));
assert.equal(roomDraftKey(null, 'phone'), null);
console.log('PASS device feed isolation, broadcast membership and room/device draft keys');

const roster = new RoomRoster();
const members = [{ id: 'phone', name: 'Device', platform: 'desktop', joinedAt: 1 }];
roster.reset('self');
roster.applySnapshot({ seq: 1, participants: members });
roster.setDisplayName('phone', 'My phone', 'phone');
roster.applySnapshot({ seq: 2, participants: members });
assert.equal(roster.get('phone').name, 'My phone', 'generic presence snapshots cannot erase a hello name');
assert.equal(roster.get('phone').platform, 'phone', 'signaling cannot replace a truthful device icon with desktop');
assert.equal(roster.entries()[0].name, 'My phone');
roster.setDisplayName('phone', 'Renamed phone');
assert.equal(roster.get('phone').name, 'Renamed phone');
roster.applySnapshot({ seq: 3, participants: [] });
roster.applySnapshot({ seq: 4, participants: members });
assert.equal(roster.get('phone').name, 'Device', 'pruned participants do not retain stale names');
roster.setDisplayName('phone', 'Old room');
roster.reset('self');
roster.applySnapshot({ seq: 1, participants: members });
assert.equal(roster.get('phone').name, 'Device', 'room teardown clears peer names');
console.log('PASS stable peer labels, live rename and room teardown');

const presence = new RoomRoster();
const presentMembers = [...members, { id: 'laptop', name: 'Laptop', platform: 'desktop', joinedAt: 2 }];
presence.reset('self');
presence.applySnapshot({ seq: 1, participants: presentMembers });
presence.setLink('laptop', 'connected');
presence.markOffline('phone');
presence.setLink('phone', 'connecting');
presence.setLink('phone', 'connected');
assert.equal(presence.linkState('phone'), 'offline', 'local relay readiness cannot resurrect a server-confirmed departure');
presence.applySnapshot({ seq: 1, participants: presentMembers });
assert.equal(presence.canConnect('phone'), false, 'a delayed equal-version snapshot cannot undo a confirmed departure');
const liveManager = new PeerConnectionManager('room', 'local-test', id => presence.canConnect(id));
let absentDials = 0;
const absentFactory = async () => { absentDials++; return { ...fakePeer }; };
await assert.rejects(liveManager.ensure('phone', {}, absentFactory), /offline/);
assert.equal(absentDials, 0, 'reselecting an offline tab must not start a relay dial');
await liveManager.ensure('laptop', {}, async () => healthyLaptop);
assert.equal(presence.linkState('laptop'), 'connected');
presence.applySnapshot({ seq: 2, participants: presentMembers });
assert.equal(presence.canConnect('phone'), true, 'only authoritative presence can restore a departed member');
let lateOpen = 0;
const returnedPhone = await liveManager.ensure('phone', { onOpen: () => lateOpen++ }, absentFactory);
presence.markOffline('phone');
returnedPhone.onOpen();
assert.equal(lateOpen, 0, 'a delayed open callback cannot revive a departed device');
assert.equal(liveManager.retryLink('phone'), null, 'manual Reconnect cannot claim an absent receiver is ready');
liveManager.destroyLink('phone');
presence.applySnapshot({ seq: 3, participants: presentMembers });
presence.setLink('phone', 'offline');
assert.equal(presence.canConnect('phone'), true, 'a dropped link is not a server-confirmed departure');
let resolveDial;
let staleDestroyed = false;
const lateDial = liveManager.ensure('phone', {}, () => new Promise(resolve => { resolveDial = resolve; }));
presence.markOffline('phone');
resolveDial({ ...fakePeer, destroy() { staleDestroyed = true; } });
await assert.rejects(lateDial, /offline/);
assert.equal(staleDestroyed, true, 'a factory finishing after departure must retire its link');
assert.equal(liveManager.get('laptop'), healthyLaptop, 'an offline selection must leave the other upload link alone');
liveManager.destroy();
assert.equal(new RoomRoster().canConnect('legacy'), true, 'legacy two-device servers without rosters still connect');
console.log('PASS server presence wins over offline reselection, late relay opens and manual reconnect');

const tabRoster = new RoomRoster();
const tabMembers = [
  { id: 'studio', name: 'Studio', platform: 'desktop', joinedAt: 1 },
  { id: 'laptop', name: 'Laptop', platform: 'desktop', joinedAt: 2 },
  { id: 'tablet', name: 'Tablet', platform: 'tablet', joinedAt: 3 },
];
tabRoster.reset('studio');
tabRoster.applySnapshot({ seq: 1, participants: tabMembers });
tabRoster.setLink('laptop', 'connected');
tabRoster.setLink('tablet', 'connected');
tabRoster.markOffline('tablet');
const beforeGuest = tabRoster.entries();
const guest = { id: 'guest', name: 'Guest', platform: 'phone', joinedAt: 4 };
tabRoster.applySnapshot({ seq: 2, participants: [...tabMembers.slice(0, 2), guest] });
tabRoster.setLink('tablet', 'connected');
assert.notEqual(tabRoster.linkState('tablet'), 'connected', 'a late link callback cannot rearm a participant pruned from authoritative presence');
assert.equal(tabRoster.canConnect('tablet'), false);
assert.equal(tabRoster.get('tablet'), null, 'remembering a tab must not restore wire membership');
const afterGuest = mergeDeviceTabPeers(beforeGuest, tabRoster.entries());
assert.deepEqual(afterGuest.map(peer => peer.id), ['studio', 'laptop', 'tablet', 'guest'], 'new guests do not reorder or erase existing device tabs');
assert.deepEqual(afterGuest.find(peer => peer.id === 'tablet'), beforeGuest.find(peer => peer.id === 'tablet'), 'the selected or unselected offline device keeps its name, platform and offline state');
assert.equal(afterGuest.find(peer => peer.id === 'laptop').link, 'connected');
tabRoster.applySnapshot({ seq: 3, participants: [...tabMembers.map(peer => peer.id === 'tablet' ? { ...peer, name: 'Renamed Tablet' } : peer), guest] });
tabRoster.setLink('tablet', 'connected');
const returnedTabs = mergeDeviceTabPeers(afterGuest, tabRoster.entries());
assert.equal(returnedTabs.find(peer => peer.id === 'tablet').name, 'Renamed Tablet');
assert.equal(returnedTabs.find(peer => peer.id === 'tablet').link, 'connected');
assert.equal(returnedTabs.filter(peer => peer.id === 'tablet').length, 1, 'same-ID return updates the old tab rather than duplicating it');
assert.equal(afterGuest.find(peer => peer.id === 'tablet').name, 'Tablet', 'merging a return must not mutate the previous UI snapshot');
assert.deepEqual(mergeDeviceTabPeers([], [guest]).map(peer => peer.id), ['guest'], 'a new room starts with no previous room tabs');
console.log('PASS shared device tab identity survives unrelated joins without restoring absent membership');

assert.equal(roomHasReadyRecipient(afterGuest, [], true), true, 'All devices can use connected Laptop while Tablet is offline');
assert.equal(roomHasReadyRecipient(afterGuest, ['tablet'], true), false, 'another healthy link cannot enable an offline destination');
assert.equal(roomHasReadyRecipient(afterGuest, ['laptop'], false), true);
const allOffline = afterGuest.map(peer => peer.isSelf ? peer : { ...peer, link: 'offline' });
assert.equal(roomHasReadyRecipient(allOffline, [], true), false, 'known offline peers beat the stale legacy connected flag; self never counts as a recipient');
assert.equal(roomHasReadyRecipient(afterGuest.filter(peer => peer.isSelf), [], true), false, 'a self-only authoritative restore cannot inherit a stale legacy Ready flag or relay badge');
assert.equal(roomHasReadyRecipient(afterGuest.map(peer => ({ ...peer, link: 'connecting' })), [], true), false);
assert.equal(roomHasReadyRecipient([], [], true), true, 'classic servers without a roster retain their ready-link fallback');
assert.equal(roomHasReadyRecipient([], [], false), false);
assert.equal(roomHasReadyRecipient([], ['tablet'], true), false, 'missing explicit recipients never become broadcast');
console.log('PASS one readiness predicate for offline, partial, focused and legacy destinations');

const socket = new CloudflareSocket('http://localhost:8787');
const requests = [];
socket.request = async (...args) => { requests.push(args); return { success: true, secret: 'test-secret', myParticipantId: 'stable-device' }; };
const fetchBefore = globalThis.fetch;
globalThis.fetch = async () => ({ ok: true, json: async () => ({ roomId: 'room' }) });
try {
  await new Promise(resolve => socket.emit('join_with_code', { code: '123456', pid: 'stable-device' }, resolve));
  assert.equal(requests.pop()[2].pid, 'stable-device');
  await new Promise(resolve => socket.emit('join_with_link', { roomId: 'room', secret: 'test-secret', pid: 'stable-device' }, resolve));
  assert.equal(requests.pop()[2].pid, 'stable-device');
  await new Promise(resolve => socket.emit('resume_room', { roomId: 'room', secret: 'test-secret', pid: 'stable-device', reconnect: true }, resolve));
  assert.deepEqual(requests.pop(), ['room', 'resume_room', { roomId: 'room', secret: 'test-secret', pid: 'stable-device', reconnect: true }]);
  // Exercise the transport's automatic recovery too, not just manual refresh.
  const sent = [];
  const previousWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    constructor() { queueMicrotask(() => this.onopen?.()); }
    send(frame) { sent.push(JSON.parse(frame)); }
    close() {}
  };
  try {
    await socket.openRoom('room');
    assert.equal(sent[0].event, 'resume_room');
    assert.equal(sent[0].payload.pid, 'stable-device', 'automatic recovery must reclaim the same device tab');
    socket.closeWs();
  } finally { globalThis.WebSocket = previousWebSocket; }
} finally { globalThis.fetch = fetchBefore; }
console.log('PASS participant identity survives code/link joins, refresh and transport recovery');
