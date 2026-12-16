#!/usr/bin/env node
/**
 * bench-transfer-lag — the decisive probe for the 2x pipeline gap. The
 * competitor-benchmark elimination matrix ruled out every sender-side
 * structural element (crypto, message size, flow control, file reads all
 * reproduce full 34-38 MB/s ceiling in isolation). What remains is
 * app-integration overhead on the shared main thread. This instrument
 * measures exactly that: event-loop blockage on BOTH peers during a real
 * production-build transfer, plus the achieved throughput, so the verdict
 * is a number rather than a suspicion.
 *
 * Method: a timer scheduled every 4ms whose observed delta reveals how long
 * the main thread was monopolized. Deltas above 25ms are 'stalls'. If the
 * receiver stalls hard while its throughput sits at half the transport
 * ceiling, the main-thread-starvation hypothesis is confirmed and the fix
 * targets batching/off-thread work; if neither side stalls, the cost is
 * structural elsewhere and the search reopens.
 *
 * Same boot pattern as bench-transfer-speed. Run:
 *   node scripts/bench-transfer-lag.mjs     (BENCH_SKIP_BUILD=1 to iterate)
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const SIZE = 48 * 1024 * 1024;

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

const workerPort = 8898;
const workerUrl = `http://localhost:${workerPort}`;
const pidPath = `audit/worker-${workerPort}.pid`;
let preview = null;
const cleanup = () => {
  if (preview?.pid) killTree(preview.pid);
  if (existsSync(pidPath)) {
    const pid = Number(readFileSync(pidPath, 'utf8'));
    if (pid) killTree(pid);
    try { rmSync(pidPath, { force: true }); } catch { /* best effort */ }
  }
};
process.on('exit', cleanup);

await run(process.execPath, ['scripts/start-ci-worker.mjs'], { CI_WORKER_PORT: String(workerPort) });
if (process.env.BENCH_SKIP_BUILD !== '1') {
  await run('npm', ['run', 'build'], { VITE_CI_LOCAL_WORKER: '1', VITE_SIGNALING_URL: workerUrl });
}
const appPort = 8899;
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

const browser = await launchBrowser();
const fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-lag-'));
const filePath = path.join(fixtureDir, 'lag-bench.bin');
writeFileSync(filePath, Buffer.alloc(SIZE, 9));

const LAG_PROBE = `(() => {
  window.__lag = [];
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    const delta = now - last;
    if (delta > 25) window.__lag.push(Math.round(delta));
    last = now;
    setTimeout(tick, 4);
  };
  tick();
})()`;

const device = async (name) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(([deviceName]) => {
    localStorage.setItem('sharetext.deviceName', deviceName);
    // Capture every data channel reference so the bench can sample buffer
    // occupancy from outside — the verdict variable the lag probe cannot see.
    window.__dcs = [];
    const origCreate = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const dc = origCreate.apply(this, args);
      window.__dcs.push(dc);
      return dc;
    };
    window.__bufSamples = [];
    window.__bufTimer = setInterval(() => {
      for (const dc of window.__dcs) {
        if (dc.readyState === 'open' && dc.bufferedAmount > 0) {
          window.__bufSamples.push(dc.bufferedAmount);
        }
      }
    }, 5);
  }, [name]);
  const page = await context.newPage();
  return page;
};

try {
  const sender = await device('Lag sender');
  const receiver = await device('Lag receiver');
  await gotoPage(sender, base, { waitUntil: 'domcontentloaded' });
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(sender);
  await gotoPage(receiver, base, { waitUntil: 'domcontentloaded' });
  await receiver.getByTestId('home-receive').click();
  await receiver.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(receiver, 'Lag receiver');
  await waitForChat(sender, 'Lag sender');

  // EXPERIMENT: let the room settle before measuring — tests the startup-task-pressure hypothesis
  await new Promise(res => setTimeout(res, Number(process.env.BENCH_SETTLE_MS || 0)));
  // install the lag probes on both pages before the transfer starts
  await sender.evaluate(LAG_PROBE);
  await receiver.evaluate(LAG_PROBE);

  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles([filePath]);
  await sender.getByText('lag-bench.bin', { exact: true }).waitFor({ timeout: 15000 });
  const startedAt = Date.now();
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  const completed = await receiver.getByTestId('transfer-download').waitFor({ timeout: 90000 }).then(() => true).catch(() => false);
  const wallMs = Date.now() - startedAt;
  const mbs = completed ? (SIZE / (wallMs / 1000) / 1024 / 1024).toFixed(1) : 'incomplete';

  const summarize = (samples) => {
    if (!samples.length) return { stalls: 0, totalMs: 0, max: 0, p90: 0 };
    const sorted = [...samples].sort((a, b) => a - b);
    return {
      stalls: samples.length,
      totalMs: samples.reduce((a, b) => a + b, 0),
      max: sorted[sorted.length - 1],
      p90: sorted[Math.floor(sorted.length * 0.9)],
    };
  };
  // warm-path leg: everything initialized, same room, second transfer
  await sender.evaluate(LAG_PROBE.replace('window.__lag = []', 'window.__lag2 = []'));
  await sender.evaluate('window.__bufSamples = []');
  const warmStart = Date.now();
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles([filePath]);
  await sender.getByRole('button', { name: 'Send', exact: true }).last().click().catch(() => {});
  const warmDone = await receiver.getByTestId('transfer-download').last().waitFor({ timeout: 90000 }).then(() => true).catch(() => false);
  const warmWall = Date.now() - warmStart;
  const warmMbs = warmDone ? (SIZE / (warmWall / 1000) / 1024 / 1024).toFixed(1) : 'incomplete';
  const warmDiag = await sender.evaluate('window.__sharetextDiag ? window.__sharetextDiag.snapshot().filter(e => /transfer.sent/.test(e.stage)).slice(-13) : []');
  const w0 = warmDiag.length ? warmDiag[0].t : 0;
  console.log(`WARM transfer: ${warmMbs} MB/s wall=${warmWall}ms — if no dead zone, one-time receiver init was the cost`);
  console.log('warm emission shape:', JSON.stringify(warmDiag.map(e => `${e.t - w0}ms ${e.detail || ''}`)).slice(0, 700));
  const sLag = summarize(await sender.evaluate('window.__lag'));
  const rLag = summarize(await receiver.evaluate('window.__lag'));
  const bufSamples = await sender.evaluate('window.__bufSamples');
  const bufHist = { empty: 0, low: 0, mid: 0, high: 0 };
  for (const b of bufSamples) {
    if (b < 512 * 1024) bufHist.empty++;
    else if (b < 2 * 1024 * 1024) bufHist.low++;
    else if (b < 6 * 1024 * 1024) bufHist.mid++;
    else bufHist.high++;
  }
  const rDiag = await receiver.evaluate('window.__sharetextDiag ? window.__sharetextDiag.snapshot().filter(e => /transfer|expect|orphan|crypto|metadata/.test(e.stage)).slice(-16) : []');
  const r0 = rDiag.length ? rDiag[0].t : 0;
  console.log('RECEIVER diag shape:', JSON.stringify(rDiag.map(e => `${e.t - r0}ms ${e.stage} ${(e.detail || '').slice(0, 60)}`)).slice(0, 1000));
  const diagDump = await sender.evaluate('window.__sharetextDiag ? window.__sharetextDiag.snapshot().filter(e => /transfer|crypto/.test(e.stage)).slice(-14) : []');
  console.log('sender buffer occupancy (samples>0):', JSON.stringify(bufHist), 'of', bufSamples.length,
    '— high-dominated = receiver/transport-limited; empty-dominated = sender-pump starved');
  const t0 = diagDump.length ? diagDump[0].t : 0;
  console.log('diag emission shape (ms since first event):', JSON.stringify(diagDump.map(e => `${(e.t ?? e.ts ?? 0) - t0}ms ${e.stage} ${e.detail || ''}`)).slice(0, 900));

  console.log(`transfer: ${mbs} MB/s wall=${wallMs}ms completed=${completed}`);
  console.log(`sender   stalls>${'25ms'}: count=${sLag.stalls} totalStallMs=${sLag.totalMs} max=${sLag.max} p90=${sLag.p90}`);
  console.log(`receiver stalls: count=${rLag.stalls} totalStallMs=${rLag.totalMs} max=${rLag.max} p90=${rLag.p90}`);
  const stallShare = ((rLag.totalMs + sLag.totalMs) / wallMs * 100).toFixed(1);
  console.log(`combined stall share of wall time: ${stallShare}%`);
  console.log('verdict input: if receiver totalStallMs is a large share of wallMs, main-thread starvation is confirmed as the throughput ceiling');
} finally {
  await browser.close().catch(() => {});
  rmSync(fixtureDir, { recursive: true, force: true });
  cleanup();
}
process.exit(0);
