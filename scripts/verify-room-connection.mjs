#!/usr/bin/env node
/** Pure-model gate for the canonical room connection projection. */
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const bundle = buildSync({
  entryPoints: ['src/lib/roomConnection.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  external: ['react', 'motion/react'],
});
const { deriveRoomConnection, deriveDeviceConnection, roomConnectionLabelKey, countQueuedOutgoing } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const peer = (id, link, extra = {}) => ({
  id,
  name: id,
  platform: 'desktop',
  joinedAt: 1,
  link,
  isSelf: false,
  ...extra,
});
const base = {
  roomSeated: true,
  peers: [],
  legacyConnected: false,
  legacyConnecting: false,
  legacyType: 'waiting',
  peerEverJoined: false,
  linkEverConnected: false,
  signalingConnected: true,
  deviceOnline: true,
  queueDepth: 0,
};
const state = input => deriveRoomConnection({ ...base, ...input }).state;

assert.equal(state({}), 'waiting-first-join', 'a room nobody joined is the first-join wait');
assert.equal(state({ peers: [peer('a', 'connecting')], peerEverJoined: true }), 'connecting', 'first handshake is connecting, not reconnecting');
assert.equal(state({ peers: [peer('a', 'connecting')], peerEverJoined: true, linkEverConnected: true }), 'reconnecting', "a restored classic room treats its one peer's renewed handshake as repair");
assert.equal(state({ peers: [peer('a', 'connecting'), peer('b', 'connecting')], peerEverJoined: true, linkEverConnected: true }), 'connecting', 'aggregate link history must never relabel never-connected multi-device rows as repair');
assert.equal(state({ peers: [peer('a', 'connected', { everConnected: true })], peerEverJoined: true, linkEverConnected: true }), 'live', 'an open usable link is live');
assert.equal(state({ peers: [peer('a', 'reconnecting', { everConnected: true })], peerEverJoined: true, linkEverConnected: true }), 'away-returning', 'a dropped link inside grace is the calm away state');
assert.equal(state({ peers: [peer('a', 'connecting', { everConnected: true })], peerEverJoined: true, linkEverConnected: true }), 'reconnecting', 'a renewed handshake after a previous link is reconnection');
assert.equal(state({ peers: [peer('a', 'none')], peerEverJoined: true }), 'present', 'a seated multi-device member without a warm direct link is present, not offline');
assert.equal(state({ peers: [peer('a', 'offline', { everConnected: true })], peerEverJoined: true, linkEverConnected: true }), 'offline-terminal', 'a confirmed departure ends the old connection episode');
assert.equal(state({ peers: [peer('a', 'reconnecting', { everConnected: true })], peerEverJoined: true, linkEverConnected: true, signalingConnected: false }), 'reconnecting', 'local transport repair outranks peer-away ambiguity');
assert.equal(state({ peers: [peer('a', 'connected', { everConnected: true }), peer('b', 'offline')], peerEverJoined: true, linkEverConnected: true }), 'live', 'one live recipient keeps the room aggregate live');
assert.equal(state({ peers: [peer('a', 'offline'), peer('b', 'failed')], peerEverJoined: true, linkEverConnected: true }), 'offline-terminal', 'all scoped rows terminal means offline');
assert.equal(state({ peers: [peer('a', 'none'), peer('b', 'offline')], peerEverJoined: true }), 'present', 'one current member keeps the room out of terminal offline');

const legacyLive = deriveRoomConnection({
  ...base,
  peerEverJoined: true,
  linkEverConnected: true,
  legacyConnected: true,
  legacyType: 'direct',
});
assert.equal(legacyLive.state, 'live', 'legacy direct transport evidence is live');

const legacyAway = deriveRoomConnection({
  ...base,
  peerEverJoined: true,
  linkEverConnected: true,
  legacyConnected: true,
  legacyType: 'connecting',
});
assert.equal(legacyAway.state, 'away-returning', 'legacy calm-window drop is away');

const legacyRepair = deriveRoomConnection({
  ...base,
  peerEverJoined: true,
  linkEverConnected: true,
  legacyConnected: false,
  legacyConnecting: true,
  legacyType: 'connecting',
});
assert.equal(legacyRepair.state, 'reconnecting', 'legacy recovery signaling is reconnecting');

const scoped = deriveRoomConnection({
  ...base,
  peers: [peer('a', 'connected', { everConnected: true }), peer('b', 'reconnecting', { everConnected: true })],
  peerEverJoined: true,
  linkEverConnected: true,
  targetIds: ['b'],
});
assert.equal(scoped.state, 'away-returning', 'target scope can truthfully differ from the room aggregate');
assert.equal(scoped.hasDestination, true);

const queued = deriveRoomConnection({
  ...base,
  peers: [peer('a', 'reconnecting', { everConnected: true })],
  peerEverJoined: true,
  linkEverConnected: true,
  queueDepth: 3,
});
assert.equal(queued.queueDepth, 3, 'durable queue depth is preserved as a fact');
assert.equal(queued.hasLiveDestination, false, 'away queueing must not masquerade as a live link');

assert.equal(state({ peerEverJoined: true, linkEverConnected: true, signalingConnected: false }), 'reconnecting', 'an empty pre-snapshot restore mirror is repair uncertainty, not terminal proof');
assert.equal(state({ peers: [{ ...peer('me', 'connected'), isSelf: true }], peerEverJoined: true, linkEverConnected: true }), 'offline-terminal', 'an answered roster seating nobody else after a linked episode is terminal evidence');
assert.equal(countQueuedOutgoing([
  { id: 'm1', sender: 'me', text: 'a', timestamp: 1, textRecipients: [{ recipientId: 'a', state: 'waiting' }] },
  { id: 'm2', sender: 'me', text: 'b', timestamp: 2, textRecipients: [{ recipientId: 'b', state: 'waiting' }] },
  { id: 'm3', sender: 'partner', text: 'c', timestamp: 3, textRecipients: [{ recipientId: 'a', state: 'waiting' }] },
], ['a']), 1, 'scoped queue depth counts only the selected recipient lane');

assert.equal(deriveDeviceConnection(peer('x', 'connected')), 'live');
assert.equal(deriveDeviceConnection(peer('x', 'connecting', { everConnected: true })), 'reconnecting');
assert.equal(deriveDeviceConnection(peer('x', 'connecting')), 'connecting');
assert.equal(deriveDeviceConnection(peer('x', 'reconnecting')), 'away-returning');
assert.equal(deriveDeviceConnection(peer('x', 'none')), 'present');
assert.equal(deriveDeviceConnection(peer('x', 'failed')), 'offline-terminal');
for (const value of Object.values(roomConnectionLabelKey)) assert.ok(value.startsWith('conn.state.'), 'every state has localized copy');

console.log('PASS room connection canonical model');
