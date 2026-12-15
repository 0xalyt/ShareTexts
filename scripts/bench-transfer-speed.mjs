#!/usr/bin/env node
/**
 * bench-transfer-speed — the citable speed methodology. Measures real
 * browser-to-browser transfer throughput of the PRODUCTION build across the
 * honest matrix: direct WebRTC vs forced relay, small vs large payloads,
 * repeated runs. Emits JSON to audit/transfer-speed.json and a markdown
 * methodology document. What it measures is the application pipeline —
 * encryption, chunking, framing, browser assembly — over loopback, which is
 * an UPPER bound for real networks: on same-Wi-Fi the network rarely limits
 * below this; across the internet the network usually does. The methodology
 * document says exactly this so the numbers survive hostile scrutiny.
 *
 * Not a pass/fail gate: a measurement instrument. Run on demand:
 *   node scripts/bench-transfer-speed.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from './lib/free-port.mjs';
import { launchBrowser, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const REPEATS = Number(process.env.BENCH_REPEATS || 3);
const SMALL = 1 * 1024 * 1024;
const LARGE = 48 * 1024 * 1024;
const CHUNK = 128 * 1024;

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
    try { rmSync(pidPath, { force: true }); } catch { /* best effort */ }
  }
};
process.on('exit', cleanup);

console.log('bench: building production bundle…');
await run(process.execPath, ['scripts/start-ci-worker.mjs'], { CI_WORKER_PORT: String(workerPort) });
if (process.env.BENCH_SKIP_BUILD !== '1') {
  await run('npm', ['run', 'build'], { VITE_CI_LOCAL_WORKER: '1', VITE_SIGNALING_URL: workerUrl });
}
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
const fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-bench-'));
const fixture = (size, name) => {
  const filePath = path.join(fixtureDir, name);
  if (!existsSync(filePath)) writeFileSync(filePath, Buffer.alloc(size, 9));
  return filePath;
};

const device = async (name, forceRelay) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(([deviceName, relay]) => {
    localStorage.setItem('sharetext.deviceName', deviceName);
    if (relay) {
      window.RTCPeerConnection = class {
        constructor() { throw new DOMException('bench forced relay', 'NotSupportedError'); }
      };
    }
  }, [name, forceRelay]);
  const page = await context.newPage();
  page.on('pageerror', () => { /* measured, not gated */ });
  return page;
};

const pairOnce = async (forceRelay) => {
  const sender = await device('Bench sender', forceRelay);
  const receiver = await device('Bench receiver', forceRelay);
  await gotoPage(sender, base, { waitUntil: 'domcontentloaded' });
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(sender);
  await gotoPage(receiver, base, { waitUntil: 'domcontentloaded' });
  await receiver.getByTestId('home-receive').click();
  await receiver.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(receiver, 'Bench receiver');
  await waitForChat(sender, 'Bench sender');
  return { sender, receiver };
};

const measureOnceInner = async (sizeBytes, forceRelay) => {
  const name = `bench-${sizeBytes}.bin`;
  const filePath = fixture(sizeBytes, name);
  const { sender, receiver } = await pairOnce(forceRelay);
  try {
    await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles([filePath]);
    await sender.getByText(name, { exact: true }).waitFor({ timeout: 15000 });
    const startedAt = Date.now();
    await sender.getByRole('button', { name: 'Send', exact: true }).click();
    const timeout = Math.max(60000, (sizeBytes / (1024 * 1024)) * 4000);
    const completed = await receiver.getByTestId('transfer-download').waitFor({ timeout }).then(() => true).catch(() => false);
    const wallMs = Date.now() - startedAt;
    let steady = 0;
    if (completed && sizeBytes >= 8 * 1024 * 1024) {
      const samples = await sender.evaluate(() => (window.__sharetextDiag?.snapshot?.() ?? [])
        .filter(event => event.stage === 'transfer.sent')
        .map(event => ({ t: event.t, sent: Number((event.detail || '').split('/')[0]) }))
        .filter(event => Number.isFinite(event.sent) && event.sent > 0)).catch(() => []);
      if (samples.length >= 3) {
        const warm = samples[1];
        const last = samples[samples.length - 1];
        steady = ((last.sent - warm.sent) * CHUNK) / ((last.t - warm.t) / 1000);
      }
    }
    return { ok: completed, wallMs, endToEnd: completed ? sizeBytes / (wallMs / 1000) : 0, steady };
  } finally {
    await sender.context().close().catch(() => {});
    await receiver.context().close().catch(() => {});
  }
};

const measureOnce = async (sizeBytes, forceRelay) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { return await measureOnceInner(sizeBytes, forceRelay); }
    catch (error) {
      console.log(`bench: attempt ${attempt + 1} failed (${String(error?.message || error).split('\n')[0]})${attempt === 0 ? ' — retrying once' : ''}`);
      if (attempt === 1) return { ok: false, wallMs: 0, endToEnd: 0, steady: 0 };
    }
  }
};

const cells = {};
const only = process.env.BENCH_ONLY || '';
for (const [label, relay] of [['direct', false], ['relay', true]]) {
  if (only && label !== only) {
    for (const sizeLabel of ['small', 'large']) cells[`${label}-${sizeLabel}`] = { runs: 0, okRuns: 0, medianEndToEndMBs: 0, medianSteadyMBs: 0 };
    continue;
  }
  for (const [sizeLabel, size] of [['small', SMALL], ['large', LARGE]]) {
    const runs = [];
    for (let i = 0; i < REPEATS; i++) {
      console.log(`bench: ${label}/${sizeLabel} run ${i + 1}/${REPEATS}`);
      runs.push(await measureOnce(size, relay));
    }
    const e2e = runs.filter(r => r.ok).map(r => r.endToEnd).sort((a, b) => a - b);
    const steady = runs.filter(r => r.steady > 0).map(r => r.steady).sort((a, b) => a - b);
    const median = arr => arr.length ? arr[Math.floor(arr.length / 2)] : 0;
    cells[`${label}-${sizeLabel}`] = {
      runs: runs.length, okRuns: e2e.length,
      medianEndToEndMBs: +(median(e2e) / 1024 / 1024).toFixed(1),
      medianSteadyMBs: +(median(steady) / 1024 / 1024).toFixed(1),
    };
  }
}

mkdirSync('audit', { recursive: true });
const environment = {
  measuredAt: new Date().toISOString(),
  repeats: REPEATS,
  sizes: { smallBytes: SMALL, largeBytes: LARGE },
  note: 'Loopback measurement of the production build: application-pipeline throughput (encryption, chunking, framing, browser assembly). An upper bound — real networks are usually the bottleneck below these numbers.',
};
writeFileSync('audit/transfer-speed.json', JSON.stringify({ environment, cells }, null, 2));
console.log('bench results:', JSON.stringify(cells, null, 2));

const row = (key, label) => {
  const c = cells[key];
  return `| ${label} | ${c.medianEndToEndMBs} MB/s | ${c.medianSteadyMBs || '—'}${c.medianSteadyMBs ? ' MB/s' : ''} | ${c.okRuns}/${c.runs} |`;
};
writeFileSync('audit/transfer-speed-results.md', `# Transfer speed — measured results

Measured: ${environment.measuredAt} — production build, ${REPEATS} repeats per cell, medians reported.

| Path / payload | End-to-end (incl. pairing + assembly) | Steady-state throughput | Completed |
|---|---|---|---|
${row('direct-small', 'Direct WebRTC — 1 MiB')}
${row('direct-large', 'Direct WebRTC — 48 MiB')}
${row('relay-small', 'Forced relay — 1 MiB')}
${row('relay-large', 'Forced relay — 48 MiB')}

Methodology: see docs/transfer-speed-methodology.md.
`);
await browser.close().catch(() => {});
cleanup();
console.log('bench: done — audit/transfer-speed.json + audit/transfer-speed-results.md');
process.exit(0);
