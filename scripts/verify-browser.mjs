#!/usr/bin/env node
/**
 * verify-browser — the browser gates, in one command, with the server they
 * need.
 *
 * Every browser gate reads BASE_URL, and every one of them used to fail with
 * ERR_CONNECTION_REFUSED unless a dev server already happened to be running on
 * localhost:3010. That is a trap: the gates are only a gate if a clean checkout
 * can run them with one command.
 *
 * This starts the dev server itself, waits for a 200, runs the list below in
 * order, and always stops the server again.
 *
 *   node scripts/verify-browser.mjs               # all of them
 *   node scripts/verify-browser.mjs sheets,typing # a subset, by name
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort } from './lib/free-port.mjs';

// The pre-push hook calls this without shell configuration. A local app
// must never quietly fall back to production signaling. When the caller did
// not choose a Worker, use a private ephemeral loopback port: this repository
// is often worked on by parallel agents, and a long-running `npm run
// worker:dev` on the documented 8787 must not make the browser gate test (or
// fight over) someone else's mutable Worker state.
const callerChoseWorker = !!process.env.VITE_SIGNALING_URL;
const localWorker = process.env.VITE_SIGNALING_URL || `http://localhost:${await freePort()}`;
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(localWorker)) {
  throw new Error('verify:browser requires a private local Worker; run npm run worker:dev');
}
process.env.VITE_CI_LOCAL_WORKER = '1';
process.env.VITE_SIGNALING_URL = localWorker;
const localWorkerPort = new URL(localWorker).port;
const privateWorkerPidPath = localWorkerPort === '8787' ? 'audit/worker.pid' : `audit/worker-${localWorkerPort}.pid`;
const stopPrivateWorker = () => {
  // A caller-supplied Worker may belong to the developer or another agent;
  // only the ephemeral Worker this gate allocated is ours to stop.
  if (callerChoseWorker || !existsSync(privateWorkerPidPath)) return;
  const pid = Number(readFileSync(privateWorkerPidPath, 'utf8'));
  if (pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
    }
  }
  try { rmSync(privateWorkerPidPath, { force: true }); } catch { /* another gate already cleaned it */ }
};
// Gates that reset their own quota shell out to start-ci-worker directly.
// They inherit this variable, so those nested restarts must target the same
// private worker rather than the documented default port another dev agent
// may be using.
process.env.CI_WORKER_PORT = localWorkerPort;

// Own an isolated port, rather than silently testing a stale dev server.
const PORT = process.env.VERIFY_BROWSER_PORT || String(await freePort());
const BASE = `http://localhost:${PORT}`;
const GATES = [
  ['transparency', 'verify-theme-transparency.mjs'],
  ['overlay-focus', 'verify-overlay-focus.mjs'],
  ['overlay-machine', 'verify-overlay-machine.mjs'],
  ['keyboard', 'verify-a11y-thread.mjs'],
  ['handoff', 'verify-handoff.mjs'],
  ['first-transfer', 'verify-first-transfer.mjs'],
  ['pairing-recovery', 'verify-pairing-recovery.mjs'],
  ['transfer-status', 'verify-transfer-status.mjs'],
  ['multi-device-speed', 'verify-multidevice-speed.mjs'],
  ['v2-link-join', 'verify-v2-link-join.mjs'],
  ['v2-rotation', 'verify-v2-rotation.mjs'],
  ['v2-keywrap', 'verify-v2-keywrap.mjs'],
  ['v2-memberless-wait', 'verify-v2-memberless-wait.mjs'],
  ['relay-blindness', 'verify-relay-blindness.mjs'],
  ['relay-throughput', 'verify-relay-throughput.mjs'],
  ['opfs-large', 'verify-opfs-large-transfer.mjs'],
  ['founder-test', 'verify-founder-test.mjs'],
  ['background-speed', 'verify-background-speed.mjs'],
  ['hash-offload', 'verify-hash-offload.mjs'],
  ['reload-resume', 'verify-reload-resume.mjs'],
  ['typing', 'verify-typing.mjs'],
  ['sheets', 'verify-sheets.mjs'],
  ['desktop', 'verify-desktop.mjs'],
  ['room-feed', 'verify-room-feed.mjs'],
  ['connection-lifecycle', 'verify-connection-lifecycle.mjs'],
  ['frozen-recovery', 'verify-frozen-recovery.mjs'],
  ['frozen-file-offer', 'verify-frozen-file-offer.mjs'],
  ['transfer-waiting', 'verify-transfer-waiting.mjs'],
  ['transfer-notify', 'verify-transfer-notify.mjs'],
  ['long-text', 'verify-long-text.mjs'],
  ['message-edit', 'verify-message-edit.mjs'],
  ['code-bubbles', 'verify-code-bubbles.mjs'],
  ['reply', 'verify-reply.mjs'],
  ['drag-out', 'verify-drag-out.mjs'],
  ['multi-items', 'verify-multi-items.mjs'],
  ['polish-audit', 'verify-polish-audit.mjs'],
  ['room-trust-note', 'verify-room-trust-note.mjs'],
  ['qr', 'verify-qr.mjs'],
  ['transfer-honesty', 'verify-transfer-honesty.mjs'],
  ['transport-strip', 'verify-transport-strip.mjs'],
  ['no-flash', 'verify-no-flash.mjs'],
  ['room-paint', 'verify-room-paint.mjs'],
  ['web-share', 'verify-web-share-activation.mjs'],
  ['drag-out', 'verify-drag-out.mjs'],
  ['quickshare-bridge', 'verify-quickshare-bridge.mjs'],
  ['basics', 'verify-basics.mjs'],
  ['chaos', 'verify-chaos.mjs'],
  ['key-at-rest', 'verify-key-at-rest.mjs'],
  ['hop', 'verify-hop.mjs'],
  ['stale-room', 'verify-stale-room.mjs'],
  ['stay-continuity', 'verify-stay-continuity.mjs'],
  ['stay-toggle-truth', 'verify-stay-toggle-truth.mjs'],
  ['return-honesty', 'verify-return-honesty.mjs'],
  ['hop-waiting', 'verify-hop-waiting.mjs'],
  ['space-sharing', 'verify-space-sharing.mjs'],
  ['nearby-optin', 'verify-nearby-optin.mjs'],
  ['nearby-accept', 'verify-nearby-accept.mjs'],
  ['nearby-expiry', 'verify-nearby-expiry.mjs'],
  ['nearby-cancel', 'verify-nearby-cancel.mjs'],
  ['nearby-trust', 'verify-nearby-trust.mjs'],
];

const only = (() => {
  const arg = process.argv[2];
  if (!arg) return null;
  return new Set(arg.split(',').map((s) => s.trim()));
})();

const logPath = 'audit/tmp/verify-browser-server.log';
try { mkdirSync('audit/tmp', { recursive: true }); } catch { /* exists */ }
const logFd = openSync(logPath, 'a');

// Plain vite, not `npm run dev`: every gate points the app at the local
// signaling WORKER (VITE_CI_LOCAL_WORKER + VITE_SIGNALING_URL above), so
// the Express/socket.io half of server.ts is dead weight here — and its
// tsx compilation plus the watcher's recursive .freebuff scan are exactly
// what used to starve the server past the 90 s answer window. The app
// calls zero /api routes in every tested flow; vite.config.ts alone
// serves everything the gates drive, plugins and all.
const server = spawn('npx', ['vite', '--port', PORT, '--strictPort', '--host', '127.0.0.1'], {
  shell: process.platform === 'win32',
  // The gate measures the module graph it warmed, not the editor's next
  // keystroke. Vite already honours DISABLE_HMR by disabling both HMR and the
  // file watcher; without that, parallel agents' saves force-reload a browser
  // mid-navigation and look exactly like a product timeout or white flash.
  env: { ...process.env, PORT, DISABLE_HMR: 'true' },
  stdio: ['ignore', logFd, logFd],
  detached: process.platform !== 'win32',
});

let serverUp = false;
const isUp = async () => {
  try {
    const res = await fetch(BASE, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
};

for (let i = 0; i < 90 && !serverUp; i += 1) {
  if (server.exitCode !== null) break;
  serverUp = await isUp();
  if (!serverUp) await sleep(1000);
}

const stopServer = () => {
  try {
    if (process.platform === 'win32') {
      // Synchronous on purpose: a fire-and-forget taskkill can lose the race
      // with process exit and leave the strict-port Vite tree running, which
      // then steals memory from every subsequent browser gate on this machine.
      spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-server.pid, 'SIGTERM');
    }
  } catch { /* already gone */ }
};

if (!serverUp) {
  console.error(`[verify-browser] the dev server never answered on ${BASE} — see ${logPath}`);
  stopServer();
  process.exit(1);
}
console.log(`[verify-browser] dev server up on ${BASE}; log: ${logPath}`);

// Warm the module graph once, before any gate starts. The first compile of
// the app graph is dominated by the Tailwind scan + entry-css transform —
// measured at ~2 minutes on a memory-pressured machine, ~seconds on a quiet
// one. Gates navigate with user-scale timeouts (30 s), which is correct for
// a warm server and a lie for a cold one: without this phase the first gate
// dies inside vite's initial compile and the failure looks like a product
// regression. The transform cache is server-side and shared, so one real
// browser load here warms every gate that follows.
{
  const t0 = Date.now();
  process.stdout.write('[verify-browser] warming the module graph (one patient page load)…');
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 8 * 60 * 1000 });
    await browser.close();
    console.log(` done in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  } catch (e) {
    console.log(` failed after ${((Date.now() - t0) / 1000).toFixed(0)}s: ${e.message}`);
    console.error('[verify-browser] a server that cannot serve one page in 8 minutes cannot run the gates');
    stopServer();
    process.exit(1);
  }
}

const failed = [];
for (const [name, file] of GATES) {
  if (only && !only.has(name)) continue;
  console.log(`\n──── ${name} ────`);
  // Each independent gate simulates many devices on one loopback IP. Give
  // local suites fresh volatile quotas, not weaker production rate limits.
  if (process.env.VITE_CI_LOCAL_WORKER === '1') {
    const ready = await new Promise((resolve) => {
      const worker = spawn(process.execPath, ['scripts/start-ci-worker.mjs', '--restart'], {
        stdio: 'inherit',
        env: {
          ...process.env,
          CI_WORKER_PORT: localWorkerPort,
          // The lifecycle and Stay gates prove the real grace-expiry eviction
          // path. These overrides only exist in the private CI Worker; the
          // production wrangler config never defines them.
          ...(name === 'connection-lifecycle' ? { CI_DISCONNECT_GRACE_MS: '8000' } : {}),
          ...(name === 'stay-continuity' ? { CI_DISCONNECT_GRACE_MS: '3000' } : {}),
          ...(name === 'nearby-expiry' ? { CI_PRESENCE_INVITE_TTL_MS: '2600' } : {}),
        },
      });
      worker.on('exit', (code) => resolve(code ?? 1));
    });
    if (ready !== 0) { failed.push(`${name} (local Worker setup)`); break; }
  }
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [`scripts/${file}`], {
      stdio: 'inherit',
      env: {
        ...process.env,
        BASE_URL: BASE,
        URL: BASE,
        // stay-continuity's CI grace is 3s; waiting past it makes the first
        // return cross the real both-seats-empty eviction boundary.
        ...(name === 'stay-continuity' ? { STAY_TEST_EMPTY_WAIT_MS: '6500' } : {}),
      },
    });
    child.on('exit', (c) => resolve(c ?? 1));
  });
  if (code !== 0) failed.push(name);
}

stopServer();
stopPrivateWorker();
await sleep(500);

if (failed.length) {
  console.error(`\n[verify-browser] FAILED: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('\n[verify-browser] GREEN — every browser gate passed');
process.exit(0);
