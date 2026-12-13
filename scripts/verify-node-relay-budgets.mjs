// Behavioral proof for the Node fallback's per-connection relay budgets.
// Spawns the real server.ts and uses real Socket.IO clients: text byte cost,
// text frame rate, and binary frame rate are enforced per connection.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { freePort } from './lib/free-port.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};

async function startServer() {
  const scratch = await mkdtemp(resolve(tmpdir(), 'sharetexts-relay-budgets-'));
  const port = await freePort();
  const child = spawn(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), resolve(root, 'server.ts')], {
    cwd: scratch,
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  await new Promise((resolveReady, reject) => {
    const deadline = setTimeout(() => reject(new Error('server startup timed out: ' + log)), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(deadline); reject(new Error('server exited: ' + code + '\n' + log)); });
    child.stdout.on('data', () => {
      if (log.includes('Server running on')) { clearTimeout(deadline); resolveReady(); }
    });
  });
  return { scratch, port, child, log: () => log };
}

async function connect(port, sockets) {
  const socket = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false, autoConnect: false });
  sockets.push(socket);
  const connected = once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
  socket.connect();
  await connected;
  return socket;
}
const ack = (socket, event, payload, timeout = 5000) => socket.timeout(timeout).emitWithAck(event, payload);
async function makeRoom(port, sockets) {
  const a = await connect(port, sockets);
  const b = await connect(port, sockets);
  const room = await ack(a, 'create_room', { pid: crypto.randomUUID() });
  const joined = await ack(b, 'join_with_link', { roomId: room.roomId, secret: room.secret, pid: crypto.randomUUID() });
  return { a, b, room, joined };
}

// Static invariant behind the behavioral proofs below: the structural packet
// walk may be bounded, but payload bytes themselves must be exact. A capped
// estimate would let multi-megabyte emissions rent only a fraction of their
// real cost against the byte budget.
const serverSource = readFileSync(resolve(root, 'server.ts'), 'utf8');
const costSource = serverSource.slice(
  serverSource.indexOf('function frameByteCost'),
  serverSource.indexOf('function allowJoinedSocketFrame'),
);
check('relay byte accounting charges exact payload bytes rather than a capped subset',
  costSource.length > 0
  && !costSource.includes('Math.min(bytes,')
  && !costSource.includes('Math.min(Buffer.byteLength(value)')
  && !costSource.includes('depth >')
  && !costSource.includes('.slice(0, 20)'));

const server = await startServer();
const sockets = [];
try {
  // Text byte budget: seventeen 480 KiB relay strings fit below 8 MiB; the
  // eighteenth crosses it while remaining far below the 60-frame text budget.
  {
    const { a, room, joined } = await makeRoom(server.port, sockets);
    const data = 'x'.repeat(480 * 1024);
    const outcomes = [];
    for (let i = 0; i < 18; i++) {
      outcomes.push(await ack(a, 'relay_message', { roomId: room.roomId, to: joined.myParticipantId, data }));
    }
    const accepted = outcomes.filter((r) => r?.success === true).length;
    const refused = outcomes.find((r) => r?.success === false);
    check('text relay bytes are capped per connection before the frame cap',
      accepted === 17 && typeof refused?.error === 'string' && refused.error.includes('too much data'),
      `accepted ${accepted}, refusal ${refused?.error ?? 'none'}`);
    a.disconnect();
  }

  // Structurally hidden payload bytes are still payload bytes. The data field
  // of relay_message deliberately rejects non-scalars, so use an otherwise
  // valid seated control emit and bury a large string eight objects deep in
  // an ignored padding property. A depth/property-capped estimator would wave
  // every one of these through; exact accounting crosses the byte budget long
  // before the frame budget.
  {
    const { a, room } = await makeRoom(server.port, sockets);
    let padding = 'x'.repeat(460 * 1024);
    for (let i = 0; i < 8; i++) padding = { nested: padding };
    const outcomes = [];
    for (let i = 0; i < 18; i++) {
      outcomes.push(await ack(a, 'stay_connected_enable', { roomId: room.roomId, padding }));
    }
    const accepted = outcomes.filter((r) => r?.success === true).length;
    const refused = outcomes.find((r) => typeof r?.error === 'string' && r.error.includes('too much data'));
    check('deeply nested control-payload bytes cannot evade the text byte budget',
      accepted > 0 && accepted < outcomes.length && !!refused,
      `accepted ${accepted}, refusal ${refused?.error ?? 'none'}`);
    a.disconnect();
  }

  // Text/control frame budget: tiny valid relay frames spend frames, not bytes.
  // The 61st is refused and repeated over-budget attempts terminate only that
  // connection; the peer remains connected.
  {
    const { a, b, room, joined } = await makeRoom(server.port, sockets);
    const outcomes = [];
    for (let i = 0; i < 63; i++) {
      try {
        outcomes.push(await ack(a, 'relay_message', { roomId: room.roomId, to: joined.myParticipantId, data: 'm' }, 1200));
      } catch {
        outcomes.push({ transport: true });
      }
    }
    const accepted = outcomes.filter((r) => r?.success === true).length;
    const refused = outcomes.filter((r) => typeof r?.error === 'string' && r.error.includes('too much data')).length;
    const ended = outcomes.some((r) => r?.transport === true) || a.connected === false;
    check('text/control frames are capped at sixty per ten-second window',
      accepted === 60 && refused >= 2,
      `accepted ${accepted}, explicit refusals ${refused}`);
    check('repeated over-budget frames terminate only the abusive connection',
      ended && b.connected === true,
      `sender ${a.connected}, peer ${b.connected}`);
    a.disconnect();
    b.disconnect();
  }

  // Binary relay frames use the separate high-throughput budget. Tiny binary
  // frames prove frame counting independently of byte volume; emissions are
  // pipelined so the whole burst stays inside one ten-second window.
  {
    const { a, room, joined } = await makeRoom(server.port, sockets);
    const attempts = [];
    for (let i = 0; i < 1205; i++) {
      attempts.push(
        ack(a, 'relay_message', { roomId: room.roomId, to: joined.myParticipantId, data: Buffer.alloc(8, i % 251) }, 5000)
          .then((r) => r)
          .catch(() => ({ transport: true })),
      );
    }
    const outcomes = await Promise.all(attempts);
    const accepted = outcomes.filter((r) => r?.success === true).length;
    const refused = outcomes.filter((r) => typeof r?.error === 'string' && r.error.includes('too much data')).length;
    const dropped = outcomes.filter((r) => r?.transport === true).length;
    check('binary relay frames are capped at twelve hundred per window',
      accepted === 1200 && refused + dropped >= 5,
      `accepted ${accepted}, refused ${refused}, disconnected ${dropped}`);
    a.disconnect();
  }

  // Binary bytes have their own 160 MiB/window budget. Maximum-size chunks
  // are pipelined in bounded batches; the crossing happens around chunk 640,
  // far below the 1200-frame ceiling, so only the byte budget can explain the
  // refusal. This is intentionally a large localhost-only proof.
  {
    const { a, room, joined } = await makeRoom(server.port, sockets);
    const chunk = Buffer.alloc(256 * 1024, 9);
    let accepted = 0;
    let refused = null;
    let transport = 0;
    for (let at = 0; at < 645 && !refused; at += 25) {
      const batch = [];
      for (let i = at; i < Math.min(at + 25, 645); i++) {
        batch.push(
          ack(a, 'relay_message', { roomId: room.roomId, to: joined.myParticipantId, data: chunk }, 8000)
            .then((r) => r)
            .catch(() => ({ transport: true })),
        );
      }
      for (const outcome of await Promise.all(batch)) {
        if (outcome?.success === true) accepted += 1;
        else if (typeof outcome?.error === 'string' && outcome.error.includes('too much data') && !refused) refused = outcome.error;
        else if (outcome?.transport) transport += 1;
      }
    }
    check('binary relay bytes are capped independently of the binary frame count',
      accepted >= 630 && accepted < 645 && typeof refused === 'string',
      `accepted ${accepted}, refusal ${refused ?? 'none'}, disconnected ${transport}`);
    a.disconnect();
  }

  // A 256 KiB binary relay frame is the maximum individual chunk; the
  // implementation must classify it as binary rather than hiding it inside
  // JSON/text cost. These ordinary chunks must remain valid relay traffic.
  {
    const { a, b, room, joined } = await makeRoom(server.port, sockets);
    let received = 0;
    b.on('relay_message', (msg) => { if (Buffer.isBuffer(msg?.data) || msg?.data instanceof ArrayBuffer) received += 1; });
    const chunk = Buffer.alloc(256 * 1024, 7);
    const first = await ack(a, 'relay_message', { roomId: room.roomId, to: joined.myParticipantId, data: chunk });
    const second = await ack(a, 'relay_message', { roomId: room.roomId, to: joined.myParticipantId, data: chunk });
    check('maximum-size binary chunks remain valid relay traffic under the budget',
      first?.success === true && second?.success === true,
      `${first?.success},${second?.success}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    check('binary chunks are still relayed as binary to the peer', received >= 1, `received ${received}`);
    a.disconnect();
    b.disconnect();
  }
} finally {
  for (const socket of sockets) socket.disconnect();
  if (server.child.exitCode === null) {
    const exited = once(server.child, 'exit');
    server.child.kill('SIGTERM');
    await exited;
  }
  await rm(server.scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}

console.log(`\n${passed}/${passed + failed} Node relay-budget checks passed`);
if (failed) {
  console.error(server.log().slice(-4000));
  process.exit(1);
}
