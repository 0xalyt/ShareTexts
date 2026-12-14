#!/usr/bin/env node
/**
 * verify-worker-parallel — the worker test suite, run in collision-aware
 * lanes instead of one serial chain.
 *
 * Why this exists: the serial chain measured 226s wall-clock while every
 * script inside it is independent. The catch is ports: several scripts drive
 * a real dev server on fixed ports (8787, 3311, 9998/9999), so naive
 * parallelism would make them fight. The lanes below are derived from the
 * actual port usage of each script:
 *
 *   PORT-SERIAL lane — scripts that bind fixed ports must not overlap:
 *     verify-worker (3311) → relay-protocol (3311+8787) → network-reconnect
 *     (8787) → device-tabs (8787) → room-workspace-state (8787) →
 *     device-recovery (8787) → deferred-socket (9998/9999, serialized here
 *     anyway because ordering is free)
 *   FREE lane — in-process emulation, no fixed ports: everything else,
 *     all at once.
 *
 * Every script still runs with every assertion intact — the only change is
 * WHEN they run relative to each other. Output is buffered per script and
 * printed whole on completion, so lanes never interleave lines.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PORT_SERIAL = [
  'verify-worker.mjs',
  'verify-relay-protocol.mjs',
  'verify-network-reconnect.mjs',
  'verify-device-tabs.mjs',
  'verify-room-workspace-state.mjs',
  'verify-device-recovery.mjs',
  'verify-deferred-socket.mjs',
];
const FREE_PARALLEL = [
  'verify-space-v2-client.mjs',
  'verify-invitation.mjs',
  'verify-room-groups.mjs',
  'verify-quickshare-client.mjs',
  'verify-server-presence.mjs',
  'verify-abuse-budgets.mjs',
];

const t0 = Date.now();
const timings = [];

function runOne(script) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(process.execPath, [path.join(root, 'scripts', script)], {
      cwd: root,
      env: process.env,
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      const secs = ((Date.now() - start) / 1000).toFixed(1);
      timings.push({ script, secs });
      console.log(`\n===== ${script} (${secs}s, exit ${code}) =====`);
      process.stdout.write(out.endsWith('\n') ? out : out + '\n');
      resolve({ script, code: code ?? 1 });
    });
  });
}

async function serialLane(scripts) {
  const results = [];
  for (const s of scripts) results.push(await runOne(s));
  return results;
}

const [portResults, freeResults] = await Promise.all([
  serialLane(PORT_SERIAL),
  Promise.all(FREE_PARALLEL.map(runOne)),
]);

const all = [...portResults, ...freeResults];
const failed = all.filter((r) => r.code !== 0);
const missing = [...PORT_SERIAL, ...FREE_PARALLEL].filter((s) => !all.some((r) => r.script === s));

console.log('\n===== lane summary =====');
for (const t of timings.sort((a, b) => b.secs - a.secs)) console.log(`  ${t.secs}s  ${t.script}`);
console.log(`  total wall: ${((Date.now() - t0) / 1000).toFixed(1)}s for ${all.length} scripts`);

if (missing.length) {
  console.log(`[verify-worker-parallel] RED — scripts never ran: ${missing.join(', ')}`);
  process.exit(1);
}
if (failed.length) {
  console.log(`[verify-worker-parallel] RED — ${failed.length} script(s) failed: ${failed.map((f) => f.script).join(', ')}`);
  process.exit(1);
}
console.log('[verify-worker-parallel] GREEN');
