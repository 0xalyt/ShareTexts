#!/usr/bin/env node
/**
 * bench-relay-production — diagnostic, not a launch gate. Builds the real
 * production JavaScript against a private loopback signaling Worker, serves
 * `dist`, and runs the forced-relay browser transfer against that build. The
 * standard relay gate intentionally runs the dev graph; this answers the
 * user-facing question without React's development jsxDEV overhead.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { freePort } from './lib/free-port.mjs';

const run = (command, args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...env }, shell: process.platform === 'win32' });
  child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited ${code}`)));
  child.on('error', reject);
});

const workerPort = await freePort();
const appPort = await freePort();
const workerUrl = `http://localhost:${workerPort}`;
const pidPath = `audit/worker-${workerPort}.pid`;
let preview = null;
const killTree = (pid) => {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch { /* already gone */ }
};

const cleanup = () => {
  if (preview?.pid) killTree(preview.pid);
  if (existsSync(pidPath)) {
    const pid = Number(readFileSync(pidPath, 'utf8'));
    if (pid) killTree(pid);
    try { rmSync(pidPath, { force: true }); } catch { /* cleanup best-effort */ }
  }
};

try {
  await run(process.execPath, ['scripts/start-ci-worker.mjs'], { CI_WORKER_PORT: String(workerPort) });
  // Build through the package script, not bare Vite: the browser proofs and
  // production server also need server.cjs, helper artifacts, SEO routes and
  // CSP pinning in dist.
  await run('npm', ['run', 'build'], {
    VITE_CI_LOCAL_WORKER: '1',
    VITE_SIGNALING_URL: workerUrl,
  });
  preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(appPort), '--strictPort'], {
    stdio: 'ignore', shell: process.platform === 'win32', detached: process.platform !== 'win32',
  });
  const base = `http://localhost:${appPort}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { up = (await fetch(base, { signal: AbortSignal.timeout(1000) })).ok; } catch { /* booting */ }
    if (!up) await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!up) throw new Error('vite preview did not answer');
  await run(process.execPath, ['scripts/verify-relay-throughput.mjs'], {
    BASE_URL: base,
    URL: base,
    CI_WORKER_PORT: String(workerPort),
  });
  console.log('bench-relay-production: complete');
} finally {
  cleanup();
}
