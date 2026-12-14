#!/usr/bin/env node
/**
 * verify-gates-parallel — the full pre-merge gate suite in lanes that do not
 * share mutable state, instead of one serial chain.
 *
 * Measured serial cost on a quiet machine: ~420s end to end. The lanes below
 * are composed from what each gate actually binds:
 *
 *   layout   — verify:layout alone. It is browser automation of real user
 *              flows against ephemeral ports; nothing else may share the
 *              machine's attention with its timing-sensitive assertions.
 *   servers  — worker:test then smoke:local, serialized because both touch
 *              the fixed signaling ports (3311/8787) the in-process emulation
 *              and dev servers bind.
 *   static   — lint, typechecks, deadcode, boundaries, claims, icons, the
 *              circle/lobby/nearby emulation scripts (all sub-second to 5s),
 *              then build + verify:bundle (bundle reads the build output).
 *
 * The floor is the layout lane; everything else fits inside it. Output is
 * buffered per lane and printed whole at the end. Any gate failing or never
 * running fails the suite — lane structure cannot drop coverage.
 *
 *   node scripts/verify-gates-parallel.mjs
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const t0 = Date.now();

const LANES = {
  layout: [
    ['npm', ['run', 'verify:layout']],
  ],
  servers: [
    // smoke:local does not start its own signaling worker — it expects one
    // already answering. The lane brings up the private CI worker on the
    // documented port before anything that needs it and tears it down after.
    ['__start_worker__', []],
    ['npm', ['run', 'worker:test']],
    ['npm', ['run', 'smoke:local']],
    ['__stop_worker__', []],
  ],
  static: [
    ['npm', ['run', 'lint']],
    ['npm', ['run', 'worker:typecheck']],
    ['npm', ['run', 'verify:deadcode']],
    ['npm', ['run', 'verify:import-boundaries']],
    ['npm', ['run', 'lint:connection-truth']],
    ['node', ['scripts/verify-claims-selftest.mjs']],
    ['node', ['scripts/verify-claims.mjs']],
    ['node', ['scripts/verify-value-copy.mjs']],
    ['node', ['scripts/verify-totp-parity.mjs']],
    ['node', ['scripts/verify-circle-crypto.mjs']],
    ['node', ['scripts/verify-circle-worker.mjs']],
    ['node', ['scripts/verify-lobby-shard.mjs']],
    ['node', ['scripts/verify-nearby-visibility.mjs']],
    ['node', ['scripts/verify-icons.mjs']],
    ['npm', ['run', 'build']],
    ['npm', ['run', 'verify:bundle']],
  ],
};

function runStep(cmd, args) {
  if (cmd === '__start_worker__') {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(root, 'scripts', 'start-ci-worker.mjs')], {
        cwd: root,
        env: { ...process.env, CI_WORKER_PORT: '8787' },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => resolve({ step: 'start-ci-worker :8787', code: code ?? 1, out }));
    });
  }
  if (cmd === '__stop_worker__') {
    return (async () => {
      // The pid file names the worker this lane started; SIGTERM its process
      // group. Failure to stop is not a gate failure — the machine reaps it
      // eventually — but it is worth a line in the output.
      try {
        const { readFileSync } = await import('node:fs');
        const pid = Number(readFileSync(path.join(root, 'audit', 'worker.pid'), 'utf8'));
        try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
        return { step: 'stop-ci-worker :8787', code: 0, out: '' };
      } catch {
        return { step: 'stop-ci-worker :8787', code: 0, out: 'no pid file — nothing to stop' };
      }
    })();
  }
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: root, env: process.env, shell: process.platform === 'win32' });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ step: `${cmd} ${args.join(' ')}`, code: code ?? 1, out }));
  });
}

async function runLane(name, steps) {
  const start = Date.now();
  const results = [];
  for (const [cmd, args] of steps) {
    const r = await runStep(cmd, args);
    results.push(r);
    if (r.code !== 0) {
      // A failed step stops its own lane — downstream steps in a serial lane
      // may depend on it — but other lanes finish: their evidence is real either way.
      results.push({ step: `(lane ${name} stopped early)`, code: 1, out: '' });
      break;
    }
  }
  return { name, results, secs: ((Date.now() - start) / 1000).toFixed(1) };
}

const lanes = await Promise.all(Object.entries(LANES).map(([name, steps]) => runLane(name, steps)));

let anyFail = false;
for (const lane of lanes) {
  console.log(`\n===== lane ${lane.name} (${lane.secs}s) =====`);
  for (const r of lane.results) {
    if (r.step.startsWith('(lane')) continue;
    const tag = r.code === 0 ? 'ok  ' : 'FAIL';
    console.log(`  ${tag} ${r.step}`);
    if (r.code !== 0) {
      anyFail = true;
      console.log(`----- output of failing step -----\n${r.out.slice(-4000)}\n----- end -----`);
    }
  }
}
console.log(`\n[verify-gates-parallel] total wall: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(anyFail ? '[verify-gates-parallel] RED' : '[verify-gates-parallel] GREEN');
process.exit(anyFail ? 1 : 0);
