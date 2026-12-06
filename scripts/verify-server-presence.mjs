// Real Socket.IO membership clock: fresh joins and evicted-device returns
// must advance presence, so a remembered offline tab can become available.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = await mkdtemp(resolve(tmpdir(), 'sharetexts-presence-'));
const portPicker = createServer();
portPicker.listen(0, '127.0.0.1');
await once(portPicker, 'listening');
const port = portPicker.address().port;
await new Promise(resolveClose => portPicker.close(resolveClose));
const child = spawn(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), resolve(root, 'server.ts')], {
  cwd: scratch,
  env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const sockets = [];
let log = '';
child.stdout.on('data', data => { log += data; });
child.stderr.on('data', data => { log += data; });
const ready = new Promise((resolveReady, reject) => {
  const deadline = setTimeout(() => reject(new Error('server startup timed out: ' + log)), 15000);
  child.once('error', reject);
  child.once('exit', code => { clearTimeout(deadline); reject(new Error('server exited: ' + code + '\n' + log)); });
  child.stdout.on('data', () => {
    if (log.includes('Server running on')) { clearTimeout(deadline); resolveReady(); }
  });
});
const ack = (socket, event, payload) => socket.timeout(5000).emitWithAck(event, payload);
const event = (socket, name, timeout = 10000) => once(socket, name, { signal: AbortSignal.timeout(timeout) });
const connect = async () => {
  const socket = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false, autoConnect: false });
  sockets.push(socket);
  const connected = event(socket, 'connect');
  socket.connect();
  await connected;
  return socket;
};
try {
  await ready;
  const studio = await connect();
  const tablet = await connect();
  const laptop = await connect();
  const studioId = crypto.randomUUID();
  const tabletId = crypto.randomUUID();
  const room = await ack(studio, 'create_room', { pid: studioId });
  assert.equal(room.success, true);
  const stranger = await connect();
  const noSecret = await ack(stranger, 'join_with_link', { roomId: room.roomId, pid: crypto.randomUUID() });
  assert.equal(noSecret.success, false, 'a room UUID alone must not join the room');
  assert.equal(noSecret.secret, undefined, 'a refused link join must not reveal the room secret');
  const wrongSecret = await ack(stranger, 'join_with_link', { roomId: room.roomId, secret: 'A'.repeat(room.secret.length), pid: crypto.randomUUID() });
  assert.equal(wrongSecret.success, false, 'a wrong secret must not join the room');
  assert.equal(wrongSecret.secret, undefined);
  const joined = await ack(tablet, 'join_with_link', { roomId: room.roomId, secret: room.secret, pid: tabletId });
  assert.equal(joined.success, true);
  assert.ok(joined.roster.seq > room.roster.seq, 'a link join must advance authoritative presence');
  const third = await ack(laptop, 'join_with_link', { roomId: room.roomId, secret: room.secret, pid: crypto.randomUUID() });
  assert.equal(third.success, true);
  assert.ok(third.roster.seq > joined.roster.seq, 'each new member advances the clock');

  // Use real disconnect grace: unlike switching rooms, this retains the
  // historical participant record. A different join must not revive it.
  const newcomer = await connect();
  const departed = event(tablet, 'peer_disconnected', 75000);
  studio.disconnect();
  assert.equal((await departed)[0].peerId, studioId);
  const newJoinEvent = event(tablet, 'peer_joined');
  const absent = await ack(newcomer, 'join_with_link', { roomId: room.roomId, secret: room.secret, pid: crypto.randomUUID() });
  const newJoin = (await newJoinEvent)[0];
  assert.equal(absent.success, true);
  assert.equal(absent.roster.participants.some(peer => peer.id === studioId), false, 'an unrelated join must not announce a confirmed departed device as present');
  assert.equal(absent.roster.participants.some(peer => peer.id === third.myParticipantId), true, 'the healthy laptop stays present');
  assert.notEqual(newJoin.initiatorId, studioId, 'a remembered offline creator must not be elected to initiate new links');
  assert.ok([tabletId, third.myParticipantId, absent.myParticipantId].includes(newJoin.initiatorId));
  const returning = await connect();
  const returnedEvent = event(tablet, 'peer_joined');
  const returned = await ack(returning, 'join_with_link', { roomId: room.roomId, secret: room.secret, pid: studioId });
  const announced = (await returnedEvent)[0];
  assert.equal(returned.success, true);
  assert.equal(returned.myParticipantId, studioId);
  assert.equal(returned.roster.participants.find(peer => peer.id === studioId).joinedAt, room.roster.participants.find(peer => peer.id === studioId).joinedAt, 'real return preserves remembered device identity');
  assert.ok(returned.roster.seq > absent.roster.seq, 'an evicted device returning by link must beat the offline snapshot');
  assert.equal(announced.roster.seq, returned.roster.seq);
  assert.equal(announced.peerId, studioId);
  console.log('PASS real Socket.IO grace, unrelated joins and same-ID return preserve honest presence');
} finally {
  for (const socket of sockets) socket.disconnect();
  if (child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }
  // Windows releases a dead child's directory handles a beat late; rm without
  // retries turns 317 passing assertions into a red exit code.
  await rm(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
