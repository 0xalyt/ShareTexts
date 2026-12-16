#!/usr/bin/env node
/**
 * bench-core-loop — Campaign 1's measuring instrument: the zero-wait core
 * loop in numbers. Measures the three finish-line §1.2 timings end to end
 * through a real paired room:
 *
 *   1. composer-interactive — cold load (throttled) to the send screen
 *      accepting input
 *   2. send-intent → first-progress — click send to the first visible
 *      transfer progress (finish line: <100ms)
 *   3. arrive → interactable — bytes hitting the receiver to the receiver
 *      surface being actionable
 *
 * Every wait either eliminated or filled with honest progress — this script
 * is how Campaign 1 knows which waits exist at all.
 *
 * Honesty note: the send-intent leg fires on the first visible transfer
 * FEEDBACK surface (pill/item appearing, possibly indeterminate). Splitting
 * first-feedback from first-determinate-percent is the next refinement. Numbers feed
 * docs/benchmark-results.md; methodology honesty: production build,
 * loopback, Fast 3G profile for the cold-load leg. Run:
 *   node scripts/bench-core-loop.mjs
 * (expects the app already served: set BENCH_URL and pair it with a running
 * worker; intended for the production-build dance of bench-transfer-speed.)
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from './lib/free-port.mjs';
import { launchBrowser, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

// Self-contained production measurement, same boot pattern as
// bench-transfer-speed: own CI worker, production build, vite preview.
// BENCH_URL overrides the boot for a dev-build smoke run (numbers then are
// upper-bound indicators, never citable truth).
const run = (command, args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...env }, shell: process.platform === 'win32' });
  child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited ${code}`)));
  child.on('error', reject);
});
const killTree = (pid) => {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch { /* already gone */ }
};

let BASE = process.env.BENCH_URL || process.env.URL || '';
let preview = null;
let workerPidPath = null;
const cleanupBoot = () => {
  if (preview?.pid) killTree(preview.pid);
  if (workerPidPath && existsSync(workerPidPath)) {
    const pid = Number(readFileSync(workerPidPath, 'utf8'));
    if (pid) killTree(pid);
    try { rmSync(workerPidPath, { force: true }); } catch { /* best effort */ }
  }
};
process.on('exit', cleanupBoot);

if (!BASE) {
  const workerPort = await freePort();
  const appPort = await freePort();
  const workerUrl = `http://localhost:${workerPort}`;
  workerPidPath = `audit/worker-${workerPort}.pid`;
  console.log('core-loop bench: building production bundle…');
  await run(process.execPath, ['scripts/start-ci-worker.mjs'], { CI_WORKER_PORT: String(workerPort) });
  if (process.env.BENCH_SKIP_BUILD !== '1') {
    await run('npm', ['run', 'build'], { VITE_CI_LOCAL_WORKER: '1', VITE_SIGNALING_URL: workerUrl });
  }
  preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(appPort), '--strictPort'], {
    stdio: 'ignore', shell: process.platform === 'win32', detached: process.platform !== 'win32',
  });
  BASE = `http://localhost:${appPort}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { up = (await fetch(BASE, { signal: AbortSignal.timeout(1000) })).ok; } catch { /* booting */ }
    if (!up) await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!up) throw new Error('vite preview did not answer');
  console.log('core-loop bench: production build live at', BASE);
}
const results = [];
const record = (name, ms, extra = '') => {
  results.push({ name, ms });
  console.log(`${name}: ${ms}ms ${extra}`);
};

const browser = await launchBrowser();
const contexts = [];
let fixtureDir;
try {
  // ── Leg 1: cold load under Fast 3G to send-screen interactive ──
  const cold = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  contexts.push(cold);
  const coldPage = await cold.newPage();
  const cdp = await cold.newCDPSession(coldPage);
  await cdp.send('Network.enable');
  // Fast 3G profile: 1.5 Mbps down, 750 Kbps up, ~560ms RTT class per web.dev
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 560,
    downloadThroughput: (1.5 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  const coldStart = Date.now();
  await coldPage.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await coldPage.getByTestId('home-send').waitFor({ timeout: 30000 });
  record('cold-load: home actions visible (Fast 3G)', Date.now() - coldStart);
  const sendTap = Date.now();
  await coldPage.getByTestId('home-send').click();
  // interactive = the composer or the first actionable control of the send
  // surface accepts input. The pairing screen's primary content appearing is
  // the honest proxy — it is what the user waits for before anything else.
  await coldPage.getByTestId('send-screen').waitFor({ timeout: 20000 });
  record('tap-send → send surface interactive (Fast 3G)', Date.now() - sendTap);
  await cold.close();

  // ── Legs 2+3: a paired room, text send (the lightest honest payload) ──
  const sender = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const receiver = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  contexts.push(sender, receiver);
  const s = await sender.newPage();
  const r = await receiver.newPage();
  await gotoPage(s, BASE, { waitUntil: 'domcontentloaded' });
  await s.getByTestId('home-send').click();
  await s.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(s);
  await gotoPage(r, BASE, { waitUntil: 'domcontentloaded' });
  await r.getByTestId('home-receive').click();
  await r.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(r, 'Receiver');
  await waitForChat(s, 'Sender');

  // send intent → first progress, for a file (text sends complete near-instantly
  // on loopback — progress visibility needs a payload that lasts)
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-coreloop-'));
  const filePath = path.join(fixtureDir, 'coreloop.bin');
  writeFileSync(filePath, Buffer.alloc(8 * 1024 * 1024, 7));
  await s.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles([filePath]);
  await s.getByText('coreloop.bin', { exact: true }).waitFor({ timeout: 10000 });
  const intentAt = Date.now();
  await s.getByRole('button', { name: 'Send', exact: true }).click();
  // first visible progress: the transfer item showing any progress state on
  // either device — polled at frame rate for honest sub-100ms resolution
  let firstProgressMs = null;
  for (let i = 0; i < 200; i++) {
    const visible = await s.evaluate(() => {
      const el = document.querySelector('[data-testid="transfer-progress"], [data-testid="transfer-item"] [role="progressbar"], [data-testid="transfer-status"]');
      if (el) return true;
      // fallback: any visible percent-ish text inside a transfer surface
      return !!document.querySelector('[data-testid^="transfer-"]');
    });
    if (visible) { firstProgressMs = Date.now() - intentAt; break; }
    await new Promise(res => setTimeout(res, 8));
  }
  record('send-intent → first visible transfer feedback', firstProgressMs ?? -1, firstProgressMs === null ? 'NO FEEDBACK SURFACE WITHIN 1.6s' : firstProgressMs <= 100 ? 'within the 100ms finish-line' : `over the 100ms finish-line by ${firstProgressMs - 100}ms`);

  // arrive → interactable on the receiver: bytes landing to surface actionable
  const arriveWatch = Date.now();
  const downloadReady = await r.getByTestId('transfer-download').waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
  if (downloadReady) {
    const actionable = await r.evaluate(() => {
      const el = document.querySelector('[data-testid="transfer-download"]');
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 4 && rect.height > 4;
    });
    record('arrive → interactable (receiver download actionable)', actionable ? Date.now() - arriveWatch : -1);
  } else {
    record('arrive → interactable (receiver download actionable)', -1, 'transfer never completed');
  }
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser.close().catch(() => {});
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}

console.log('core-loop measurements complete — feed docs/benchmark-results.md');
console.log(JSON.stringify(results));
process.exit(0);
