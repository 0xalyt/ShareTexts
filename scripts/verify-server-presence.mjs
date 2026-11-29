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
const child = spawn(resolve(root, 'node_modules/.bin/tsx'), [resolve(root, 'server.ts')], {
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
try {
  await ready;
  for (let i = 0; i < 3; i++) {
    const socket = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false, autoConnect: false });
    sockets.push(socket);
    const connected = once(socket, 'connect');
    socket.connect();
    await connected;
  }
  const [studio, tablet, laptop] = sockets;
  const tabletId = crypto.randomUUID();
  const room = await ack(studio, 'create_room', { pid: crypto.randomUUID() });
  assert.equal(room.success, true);
  const joined = await ack(tablet, 'join_with_link', { roomId: room.roomId, pid: tabletId });
  assert.equal(joined.success, true);
  assert.ok(joined.roster.seq > room.roster.seq, 'a link join must advance authoritative presence');
  const third = await ack(laptop, 'join_with_link', { roomId: room.roomId, pid: crypto.randomUUID() });
  assert.equal(third.success, true);
  assert.ok(third.roster.seq > joined.roster.seq, 'each new member advances the clock');

  // A real seat eviction, without waiting a minute: joining a second room
  // frees this socket's old seat through the same removal path as grace.
  const other = await ack(laptop, 'create_room', { pid: crypto.randomUUID() });
  const departed = once(studio, 'peer_disconnected');
  await ack(tablet, 'join_with_link', { roomId: other.roomId, pid: tabletId });
  assert.equal((await departed)[0].peerId, tabletId);
  const absent = await ack(studio, 'resume_room', { roomId: room.roomId, secret: room.secret, pid: room.myParticipantId });
  assert.equal(absent.roster.participants.some(peer => peer.id === tabletId), false);
  const returnedEvent = once(studio, 'peer_joined');
  const returned = await ack(tablet, 'join_with_link', { roomId: room.roomId, pid: tabletId });
  const announced = (await returnedEvent)[0];
  assert.equal(returned.success, true);
  assert.equal(returned.myParticipantId, tabletId);
  assert.ok(returned.roster.seq > absent.roster.seq, 'an evicted device returning by link must beat the offline snapshot');
  assert.equal(announced.roster.seq, returned.roster.seq);
  assert.equal(announced.peerId, tabletId);
  console.log('PASS real Socket.IO link joins and same-ID evicted returns advance authoritative presence');
} finally {
  for (const socket of sockets) socket.disconnect();
  if (child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }
  await rm(scratch, { recursive: true, force: true });
}
