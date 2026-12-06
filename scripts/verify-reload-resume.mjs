/**
 * Reload-resume E2E — the reliability matrix rows S6, S7, S8 as hard gates.
 *
 *   S7  sender reloads mid-transfer   → send resumes from the IndexedDB
 *                                       sendable, receiver still gets every
 *                                       byte, sendable is cleaned after.
 *   S6  receiver reloads mid-transfer → sender re-registers, re-negotiates,
 *                                       receiver still ends with every byte.
 *   S8  both reload together          → the same promise holds when neither
 *                                       side remembers the other.
 *
 * Why forced relay: loopback WebRTC moves 20 MB in about a second, faster
 * than any honest "reload at 40%" trigger. The relay path round-trips every
 * chunk through the signaling worker, which is both slower (a real timing
 * window) and the production-critical path for devices on different networks
 * anyway. RTCPeerConnection is sabotaged in-page, exactly like
 * verify-relay-files.mjs.
 *
 * Every assertion is hard: a scenario that cannot even create its
 * mid-transfer window fails loudly instead of passing vacuously — a green
 * run here means the bytes really survived the reload.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchBrowser, URL, readLiveCode, showPairingCode, sleep } from './lib.mjs';
import { browserDiagnostics } from './browser-diagnostics.mjs';

const browser = await launchBrowser();
const diagnostics = browserDiagnostics(browser, 'reload-resume');

const FILE_SIZE = 20 * 1024 * 1024;
// Deterministic non-zero pattern: a corruption or a hole anywhere in the
// transfer shows up in the byte comparison, not just in length.
const makeFile = (name, seed) => {
  const buffer = Buffer.alloc(FILE_SIZE);
  for (let i = 0; i < FILE_SIZE; i += 4096) buffer.writeUInt32LE((i / 4096 + seed) >>> 0, i);
  for (let i = 0; i < FILE_SIZE; i++) if (buffer[i] === 0) buffer[i] = (i + seed) & 0xff || 1;
  return { name, buffer };
};

/** In-page progress reader: the durable mirror the engine keeps in IDB.
 *  Returns { acked, total } for the one in-flight transfer, or null. */
const readTransferProgress = page => page.evaluate(async () => {
  try {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('sharetext-transfers'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    if (!db.objectStoreNames.contains('states')) return null;
    const tx = db.transaction('states', 'readonly');
    const rows = await new Promise((res) => { const q = tx.objectStore('states').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]); });
    db.close();
    const live = (rows || []).filter(r => r && typeof r.ackedChunks === 'number' && r.totalChunks > 4 && r.ackedChunks < r.totalChunks);
    if (!live.length) return null;
    const row = live.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return { acked: row.ackedChunks, total: row.totalChunks };
  } catch { return null; }
});

/** Wait until the transfer's durable progress enters [minFrac, maxFrac] —
 *  the reload window. Fails loudly if the transfer completes first: the
 *  scenario never happened, and a vacuous pass is worse than a red gate. */
const waitForWindow = async (page, minFrac, maxFrac, timeoutMs, label) => {
  const start = Date.now();
  for (;;) {
    const p = await readTransferProgress(page).catch(() => null);
    if (p && p.acked / p.total >= minFrac && p.acked / p.total <= maxFrac) return p;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`${label}: transfer never entered the ${(minFrac * 100) | 0}-${(maxFrac * 100) | 0}% window — the reload scenario never happened (progress=${JSON.stringify(p)})`);
    }
    await sleep(60);
  }
};

/** Receiver-side completion proof: the row reaches Verified, the download
 *  matches the source byte for byte. */
const assertVerifiedBytes = async (receiver, file) => {
  const row = receiver.locator('[class~="group/msg"]').filter({ has: receiver.getByText(file.name, { exact: true }) });
  await row.getByText('Verified', { exact: true }).waitFor({ timeout: 120000 });
  const downloading = receiver.waitForEvent('download');
  await row.getByTestId('transfer-download').click();
  const download = await downloading;
  assert.equal(await download.failure(), null, 'download must not fail');
  const bytes = await readFile(await download.path());
  assert.deepEqual(bytes, file.buffer, `${file.name} must arrive byte-identical`);
};

const sendablesCount = page => page.evaluate(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('sharetext-transfers'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  if (!db.objectStoreNames.contains('sendables')) return -1;
  const tx = db.transaction('sendables', 'readonly');
  const keys = await new Promise((res) => { const q = tx.objectStore('sendables').getAllKeys(); q.onsuccess = () => res(q.result); });
  db.close();
  return keys.length;
});

const results = [];
try {
  const mkContext = async () => {
    const context = await diagnostics.newContext({ serviceWorkers: 'block', acceptDownloads: true, reducedMotion: 'reduce' });
    await context.route(/workers\.dev/, route => route.abort());
    await context.addInitScript(() => {
      window.RTCPeerConnection = class { constructor() { throw new DOMException('Forced relay regression', 'NotSupportedError'); } };
    });
    return context;
  };
  const ctxA = await mkContext();
  const ctxB = await mkContext();
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();

  await A.goto(process.env.URL || URL, { waitUntil: 'domcontentloaded' });
  await A.getByTestId('home-send').click();
  await showPairingCode(A);
  await A.getByTestId('pairing-code').waitFor({ timeout: 45000 });
  const code = await readLiveCode(A);
  await B.goto(process.env.URL || URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await B.getByTestId('composer').first().waitFor({ timeout: 30000 });
  await A.getByTestId('composer').first().waitFor({ timeout: 30000 });
  console.log('paired over forced relay');

  const sendFile = async (file) => {
    await A.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles([{ name: file.name, mimeType: 'application/octet-stream', buffer: file.buffer }]);
    await A.getByText(file.name, { exact: true }).waitFor();
    await A.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const acceptOnB = async (file) => {
    // The accept affordance appears when the metadata lands; click it once.
    await B.getByTestId('incoming-file-accept').first().click({ timeout: 60000 });
  };
  const rejoined = async (page, label) => {
    await page.getByTestId('composer').first().waitFor({ timeout: 45000 });
    console.log(`${label} rejoined the room after reload`);
  };

  // ── S7: the SENDER reloads mid-transfer ────────────────────────────────
  {
    const file = makeFile('s7-sender-reload.bin', 7);
    await sendFile(file);
    await acceptOnB(file);
    // The receiver durable floor is the progress truth in every
    // scenario: the sender writes its own row once at 0 and never again.
    const p = await waitForWindow(B, 0.15, 0.85, 60000, 'S7');
    console.log(`S7: sender at ${((p.acked / p.total) * 100) | 0}% — reloading`);
    await A.reload({ waitUntil: 'domcontentloaded' });
    await rejoined(A, 'S7 sender');
    await assertVerifiedBytes(B, file);
    // Completion must retire the durable sendable — nothing may leak.
    await sleep(2500);
    assert.equal(await sendablesCount(A), 0, 'S7: sendable must be cleaned after completion');
    console.log(`PASS S7 sender reload: byte-identical after resume, sendable cleaned (${file.buffer.length} bytes)`);
    results.push('S7');
  }

  // ── S6: the RECEIVER reloads mid-transfer ──────────────────────────────
  {
    const file = makeFile('s6-receiver-reload.bin', 13);
    await sendFile(file);
    await acceptOnB(file);
    const p = await waitForWindow(B, 0.15, 0.85, 60000, 'S6');
    console.log(`S6: receiver at ${((p.acked / p.total) * 100) | 0}% — reloading`);
    await B.reload({ waitUntil: 'domcontentloaded' });
    await rejoined(B, 'S6 receiver');
    // The receiver reloaded — its consent memory died with the page, so
    // the resumed offer honestly asks once more. (S7 must NOT ask: the
    // receiver's page never reloaded there, and the transfer completing
    // without a click is itself the regression proof.)
    await acceptOnB(file);
    await assertVerifiedBytes(B, file);
    console.log(`PASS S6 receiver reload: byte-identical after renegotiation (${file.buffer.length} bytes)`);
    results.push('S6');
  }

  // ── S8: BOTH reload together mid-transfer ──────────────────────────────
  {
    const file = makeFile('s8-both-reload.bin', 29);
    await sendFile(file);
    await acceptOnB(file);
    const p = await waitForWindow(B, 0.15, 0.85, 60000, 'S8');
    console.log(`S8: sender at ${((p.acked / p.total) * 100) | 0}% — reloading both`);
    await Promise.all([
      A.reload({ waitUntil: 'domcontentloaded' }),
      B.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    await rejoined(A, 'S8 sender');
    await rejoined(B, 'S8 receiver');
    await acceptOnB(file);
    await assertVerifiedBytes(B, file);
    await sleep(2500);
    assert.equal(await sendablesCount(A), 0, 'S8: sendable must be cleaned after completion');
    console.log(`PASS S8 both reload: byte-identical after dual recovery (${file.buffer.length} bytes)`);
    results.push('S8');
  }

  console.log(`\nGREEN reload-resume: ${results.join(', ')} — every scenario byte-verified`);
} catch (error) {
  await diagnostics.captureFailure(error);
  console.error('\nRED reload-resume:', error.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
