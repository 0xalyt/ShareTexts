#!/usr/bin/env node
/**
 * bench-competitors — the honest head-to-head measurement. Master Program
 * §3.1/§1.6: the published benchmark vs competitors must trace to rows
 * measured with the same methodology on the same machine.
 *
 * Methodology discipline:
 *   - both apps self-hosted on loopback, same VM, same browser, same sizes
 *   - loopback measures the APPLICATION PIPELINE ceiling, never typical
 *     real-network speeds — the comparison is apples-to-apples because both
 *     sides share the ceiling
 *   - PairDrop is measured unmodified, exactly as shipped upstream
 *   - every run emits raw timings; medians across BENCH_REPEATS
 *
 * Run: node scripts/bench-competitors.mjs
 * Expects: pairdrop server already running at PAIRDROP_URL (default
 * http://127.0.0.1:3123) — clone schlagmichdoch/PairDrop, npm install,
 * PORT=3123 node server/index.js. ShareTexts expectation matches
 * bench-core-loop (self-contained boot unless BENCH_SKIP_BUILD=1).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser } from './lib.mjs';

const PAIRDROP = process.env.PAIRDROP_URL || 'http://127.0.0.1:3123';
const REPEATS = Number(process.env.BENCH_REPEATS || 3);
const results = [];
const record = (system, name, ms, extra = '') => {
  results.push({ system, name, ms });
  console.log(`${system}: ${name}: ${ms}ms ${extra}`);
};

const browser = await launchBrowser();
let fixtureDir;
try {
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-xt-'));
  const sizes = [1, 48];
  const files = sizes.map(mib => {
    const p = path.join(fixtureDir, `bench-${mib}m.bin`);
    writeFileSync(p, Buffer.alloc(mib * 1024 * 1024, 7));
    return { mib, path: p };
  });

  // ── PairDrop: cold load under Fast 3G ──
  for (let rep = 0; rep < REPEATS; rep++) {
    const cold = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const page = await cold.newPage();
    const cdp = await cold.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 560,
      downloadThroughput: (1.5 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    const start = Date.now();
    await page.goto(PAIRDROP, { waitUntil: 'domcontentloaded', timeout: 90000 });
    // actionable = the app booted far enough to render its localized UI
    await page.waitForSelector('text=discovered', { timeout: 30000 });
    record('pairdrop', 'cold-load actionable (Fast 3G)', Date.now() - start, `rep ${rep + 1}`);
    await cold.close();
  }

  // ── PairDrop: transfer — send intent to completion, first progress ──
  for (const { mib, path: filePath } of files) {
  for (let rep = 0; rep < REPEATS; rep++) {
    const senderCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const receiverCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const s = await senderCtx.newPage();
    const r = await receiverCtx.newPage();
    await r.goto(PAIRDROP, { waitUntil: 'domcontentloaded' });
    await s.goto(PAIRDROP, { waitUntil: 'domcontentloaded' });
    // mutual discovery
    await s.waitForSelector('x-peer', { timeout: 15000 });
    await r.waitForSelector('x-peer', { timeout: 15000 });
    await new Promise(res => setTimeout(res, 1500)); // mutual discovery settles, as a real user would
    const intentAt = Date.now();
    await s.locator('x-peer input[type="file"]').first().setInputFiles([filePath]);
    // the receiver must accept — as a real user would
    const gotRequest = await r.waitForSelector('#receive-request-dialog[show]', { state: 'attached', timeout: 20000 }).then(() => true).catch(() => false);
    if (!gotRequest) {
      record('pairdrop', `send-intent → receiver download ready (${mib}MiB)`, -1, `rep ${rep + 1} REQUEST NEVER ARRIVED`);
      await senderCtx.close(); await receiverCtx.close();
      continue;
    }
    record('pairdrop', `send-intent → receiver sees request (${mib}MiB)`, Date.now() - intentAt, `rep ${rep + 1}`);
    await r.waitForSelector('#accept-request:not([disabled])', { timeout: 10000 });
    const acceptAt = Date.now();
    await r.click('#accept-request');
    // completion: the receive-file dialog with a live download link
    const done = await r.waitForSelector('#receive-file-dialog[show] #download-btn:not([disabled])', { state: 'attached', timeout: 90000 }).then(() => true).catch(() => false);
    record('pairdrop', `accept → receiver download ready (${mib}MiB)`, done ? Date.now() - acceptAt : -1, `rep ${rep + 1}${done ? '' : ' NEVER COMPLETED'}`);
    record('pairdrop', `intent+accept → download ready (${mib}MiB)`, done ? Date.now() - intentAt : -1, `rep ${rep + 1}`);
    await senderCtx.close();
    await receiverCtx.close();
  }
  }
} finally {
  await browser.close().catch(() => {});
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}
console.log(JSON.stringify(results));
process.exit(0);
