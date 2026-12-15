#!/usr/bin/env node
/**
 * verify-opfs-large-transfer — the >500 MiB byte-verification behind the
 * "no browser-memory size cap" differentiator. A 520 MiB file crosses a real
 * browser-to-browser room; the gate proves three things: the transfer
 * completes, the received bytes are SHA-256-identical to the source, and the
 * bytes physically live in OPFS (browser-managed disk storage), not memory.
 * 520 MiB in a JS ArrayBuffer would not survive a browser tab — completion
 * plus the OPFS witness plus the hash match is the streaming proof.
 *
 * Scope honesty: this runs desktop Chromium. The iOS Safari leg of the claim
 * requires a physical device or cloud-device farm and is tracked separately;
 * marketing copy must not cite iOS specifically until that leg exists.
 *
 * Run through: node scripts/verify-browser.mjs opfs-large
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, URL, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const SIZE = 520 * 1024 * 1024;
const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const errors = [];
const contexts = [];
const device = async (name, viewport) => {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', acceptDownloads: true });
  contexts.push(context);
  await context.addInitScript(deviceName => {
    localStorage.setItem('sharetext.deviceName', deviceName);
  }, name);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
  return page;
};

let fixtureDir;
try {
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-opfs-large-'));
  const fileName = 'opfs-large-520m.bin';
  const filePath = path.join(fixtureDir, fileName);
  // Random content in 4 MiB random blocks repeated with positional mixing is
  // NOT acceptable — the hash must cover every byte position uniquely. Fill
  // with random bytes once; the SHA-256 of the fixture is the ground truth.
  const buf = Buffer.alloc(SIZE);
  for (let off = 0; off < SIZE; off += 4 * 1024 * 1024) {
    randomBytes(Math.min(4 * 1024 * 1024, SIZE - off)).copy(buf, off);
  }
  writeFileSync(filePath, buf);
  const sourceSha = createHash('sha256').update(buf).digest('hex');
  console.log(`opfs-large: fixture ${SIZE / 1024 / 1024} MiB sha256=${sourceSha.slice(0, 16)}…`);

  const sender = await device('OPFS sender', { width: 1280, height: 900 });
  const receiver = await device('OPFS receiver', { width: 390, height: 844 });

  await gotoPage(sender, URL, { waitUntil: 'domcontentloaded' });
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(sender);

  await gotoPage(receiver, URL, { waitUntil: 'domcontentloaded' });
  await receiver.getByTestId('home-receive').click();
  await receiver.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(receiver, 'OPFS receiver');
  await waitForChat(sender, 'OPFS sender');

  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles([filePath]);
  await sender.getByText(fileName, { exact: true }).waitFor({ timeout: 15000 });
  const startedAt = Date.now();
  await sender.getByRole('button', { name: 'Send', exact: true }).click();

  // Witness polling DURING the transfer: the completion path legitimately
  // cleans up witness rows, so streaming proof must be captured in flight.
  const witnessFn = async (name) => {
    try {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('sharetext-transfers'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      if (!db.objectStoreNames.contains('opfsReceives')) { db.close(); return null; }
      const tx = db.transaction('opfsReceives', 'readonly');
      const rows = await new Promise((res) => { const q = tx.objectStore('opfsReceives').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]); });
      db.close();
      const row = (rows || []).filter(r => r && r.name === name).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!row) return null;
      let opfsSize = null;
      try {
        const dir = await navigator.storage.getDirectory();
        const handle = await dir.getFileHandle(row.fileName, { create: false });
        opfsSize = (await handle.getFile()).size;
      } catch { /* opening */ }
      return { opfsSize, positions: row.receivedChunks, totalChunks: row.totalChunks, verifiedBytes: row.verifiedBytes ?? 0, fileName: row.fileName };
    } catch { return null; }
  };
  let witnessPeak = null;
  let witnessDone = false;
  const pollLoop = (async () => {
    while (!witnessDone) {
      const w = await receiver.evaluate(witnessFn, fileName).catch(() => null);
      if (w && (!witnessPeak || (w.positions ?? 0) > (witnessPeak.positions ?? 0))) witnessPeak = w;
      if (w && w.positions >= w.totalChunks) break;
      await new Promise(r => setTimeout(r, 500));
    }
  })();

  const completed = await receiver.getByTestId('transfer-download').waitFor({ timeout: 300000 }).then(() => true).catch(() => false);
  const wallS = (Date.now() - startedAt) / 1000;
  witnessDone = true;
  await pollLoop.catch(() => {});
  out('opfs-large: a 520 MiB file transfers end to end', completed,
    completed ? `${wallS.toFixed(0)}s wall (${(SIZE / 1024 / 1024 / wallS).toFixed(1)} MB/s end-to-end incl. pairing)` : 'completion control missing in 5 minutes');

  out('opfs-large: bytes streamed through OPFS in flight (witness row + backing file)',
    !!witnessPeak && (witnessPeak.positions ?? 0) > 0 && (witnessPeak.opfsSize ?? 0) > 0,
    witnessPeak ? `peak witness: ${witnessPeak.positions}/${witnessPeak.totalChunks} chunks, opfs backing ${(witnessPeak.opfsSize / 1024 / 1024).toFixed(0)} MiB` : 'no witness row ever appeared');

  if (completed) {
    // The user-facing artifact is the download: save it through playwright
    // and hash in Node — byte identity of what the user actually receives,
    // with no in-page memory constraints on the measurement itself.
    const downloadPromise = receiver.waitForEvent('download', { timeout: 120000 }).catch(() => null);
    await receiver.getByTestId('transfer-download').click().catch(() => {});
    const download = await downloadPromise;
    if (download) {
      const downloadPath = await download.path();
      const { createHash } = await import('node:crypto');
      const { createReadStream } = await import('node:fs');
      const sha = createHash('sha256');
      await new Promise((resolve, reject) => {
        const stream = createReadStream(downloadPath);
        stream.on('data', chunk => sha.update(chunk));
        stream.on('end', resolve);
        stream.on('error', reject);
      });
      const hex = sha.digest('hex');
      out('opfs-large: the downloaded artifact is SHA-256-identical to the source',
        hex === sourceSha,
        `source=${sourceSha.slice(0, 16)}… received=${hex.slice(0, 16)}…`);
    } else {
      out('opfs-large: the downloaded artifact is SHA-256-identical to the source', false, 'no download event');
    }
  }

  out('opfs-large: no page errors during the half-gigabyte transfer', errors.length === 0, errors.slice(0, 2).join(' | '));
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser.close().catch(() => {});
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok);
console.log(failed.length ? `opfs-large: ${failed.length} FAILURES` : 'opfs-large: all checks passed');
process.exit(failed.length ? 1 : 0);
