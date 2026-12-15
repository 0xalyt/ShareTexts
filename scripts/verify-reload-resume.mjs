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
// The production OPFS threshold is 64 MiB. The transport code exposes a
// dev-only test hook (inert in production) so this gate exercises the real
// OPFS bitmap/worker/checkpoint path without making every matrix run move an
// extra 64 MiB through the intentionally throttled relay.
const OPFS_TEST_THRESHOLD = 1024 * 1024;
// Deterministic non-zero pattern: a corruption or a hole anywhere in the
// transfer shows up in the byte comparison, not just in length.
const makeFile = (name, seed, size = FILE_SIZE) => {
  const buffer = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4096) buffer.writeUInt32LE((i / 4096 + seed) >>> 0, i);
  for (let i = 0; i < size; i++) if (buffer[i] === 0) buffer[i] = (i + seed) & 0xff || 1;
  return { name, buffer };
};

/** Sender-side relay frame witness. Full 128 KiB chunks are fragmented by
 *  relayBinary.ts; both fragmented and unfragmented forms carry the binary
 *  chunk grid header (16-byte transfer id + uint32 sequence). Counting these
 *  frames proves which positions the sender actually put back on the wire. */
const RELAY_MAGIC = Buffer.from('STFRAG01', 'utf8');
const senderChunkFrames = [];
let senderFrameTick = 0;
const asBuffer = payload => {
  if (typeof payload === 'string') return null;
  if (Buffer.isBuffer(payload)) return payload;
  if (payload instanceof ArrayBuffer) return Buffer.from(payload);
  if (ArrayBuffer.isView(payload)) return Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  return null;
};
const parseChunkFrame = payload => {
  const bytes = asBuffer(payload);
  if (!bytes || bytes.length < 20) return null;
  if (bytes.length >= 36 && bytes.subarray(0, 8).equals(RELAY_MAGIC)) {
    return { transferKey: bytes.subarray(8, 24).toString('hex'), sequence: bytes.readUInt32LE(24) };
  }
  return { transferKey: bytes.subarray(0, 16).toString('hex'), sequence: bytes.readUInt32LE(16) };
};
const noteSenderFrame = payload => {
  const parsed = parseChunkFrame(payload);
  if (!parsed) return;
  senderChunkFrames.push({ ...parsed, tick: ++senderFrameTick });
};
const transferKey = transferId => transferId.replaceAll('-', '');
const chunkSequencesAfter = (tick, transferId) => {
  const key = transferKey(transferId);
  // First occurrence in actual wire order. Sorting would prove only presence;
  // this order proves the sender's resumed stream really begins at the floor.
  const seen = new Set();
  const sequences = [];
  for (const frame of senderChunkFrames) {
    if (frame.tick <= tick || frame.transferKey !== key || seen.has(frame.sequence)) continue;
    seen.add(frame.sequence);
    sequences.push(frame.sequence);
  }
  return sequences;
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

/** Read the durable OPFS receive witness for one filename, including the
 *  backing file's physical presence/size. The bitmap itself stays in-page;
 *  the gate only needs its exact count/floor summary. */
const readOpfsWitness = (page, fileName) => page.evaluate(async (name) => {
  try {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('sharetext-transfers'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    if (!db.objectStoreNames.contains('opfsReceives')) { db.close(); return null; }
    const tx = db.transaction('opfsReceives', 'readonly');
    const rows = await new Promise((res) => { const q = tx.objectStore('opfsReceives').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]); });
    db.close();
    const row = (rows || []).filter(r => r && r.name === name).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!row) return null;
    const packed = new Uint8Array(row.bitmap);
    let positions = 0;
    let floor = 0;
    let floorOpen = true;
    for (let i = 0; i < row.totalChunks; i++) {
      const present = (packed[i >> 3] & (1 << (i & 7))) !== 0;
      if (present) positions++;
      if (floorOpen && present) floor++;
      else floorOpen = false;
    }
    let opfsSize = null;
    try {
      const dir = await navigator.storage.getDirectory();
      const handle = await dir.getFileHandle(row.fileName, { create: false });
      opfsSize = (await handle.getFile()).size;
    } catch { /* missing is a valid negative witness for the wipe case */ }
    return {
      transferId: row.transferId,
      totalChunks: row.totalChunks,
      contiguousFloor: row.contiguousFloor,
      computedFloor: floor,
      positions,
      receivedChunks: row.receivedChunks,
      verifiedBytes: row.verifiedBytes,
      fileSize: row.fileSize,
      opfsSize,
      updatedAt: row.updatedAt,
    };
  } catch { return null; }
}, fileName);

/** Wait for a real checkpointed OPFS receive in the reload window. Unlike
 *  the coarse states row, this is the resume authority S6 is meant to prove. */
const waitForOpfsWindow = async (page, file, minFrac, maxFrac, timeoutMs, label) => {
  const start = Date.now();
  for (;;) {
    const w = await readOpfsWitness(page, file.name).catch(() => null);
    if (w && w.opfsSize !== null && w.contiguousFloor / w.totalChunks >= minFrac && w.contiguousFloor / w.totalChunks <= maxFrac) return w;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`${label}: OPFS witness never entered the ${(minFrac * 100) | 0}-${(maxFrac * 100) | 0}% window — the disk-backed reload scenario never happened (witness=${JSON.stringify(w)})`);
    }
    await sleep(60);
  }
};

/** Remove OPFS backing files while deliberately leaving the IndexedDB witness
 *  in place. Restore must notice the mismatch and restart from zero. */
const wipeSharetextOpfsFiles = page => page.evaluate(async () => {
  const dir = await navigator.storage.getDirectory();
  let removed = 0;
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === 'file' && /^sharetext-[0-9a-f-]+\.bin$/i.test(name)) {
      await dir.removeEntry(name, { recursive: false });
      removed++;
    }
  }
  return removed;
});

/** Seed an abandoned witness older than the 24h receive TTL, with a real
 *  backing file. The boot sweep must retire both halves of the pair. */
const seedExpiredOpfsWitness = page => page.evaluate(async () => {
  const transferId = crypto.randomUUID();
  const fileName = `sharetext-${transferId}.bin`;
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(new Uint8Array(128 * 1024).fill(7));
  await writable.close();
  const bitmap = new Uint8Array(1);
  bitmap[0] = 1;
  const db = await new Promise((res, rej) => { const r = indexedDB.open('sharetext-transfers'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = db.transaction('opfsReceives', 'readwrite');
  await new Promise((res, rej) => {
    const q = tx.objectStore('opfsReceives').put({
      version: 1,
      transferId,
      name: 'expired-abandoned.bin',
      size: 2 * 128 * 1024,
      mimeType: 'application/octet-stream',
      totalChunks: 2,
      bitmap: bitmap.buffer,
      contiguousFloor: 1,
      receivedChunks: 1,
      verifiedBytes: 128 * 1024,
      fileName,
      fileSize: 128 * 1024,
      updatedAt: Date.now() - 25 * 60 * 60 * 1000,
    });
    q.onsuccess = () => res();
    q.onerror = () => rej(q.error);
  });
  db.close();
  return { transferId, fileName };
});

const expiredWitnessPresent = (page, seeded) => page.evaluate(async ({ transferId, fileName }) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('sharetext-transfers'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = db.transaction('opfsReceives', 'readonly');
  const row = await new Promise((res) => { const q = tx.objectStore('opfsReceives').get(transferId); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
  db.close();
  let fileExists = false;
  try {
    const dir = await navigator.storage.getDirectory();
    await dir.getFileHandle(fileName, { create: false });
    fileExists = true;
  } catch { /* absent */ }
  return { rowExists: !!row, fileExists };
}, seeded);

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
    await context.addInitScript((threshold) => {
      window.RTCPeerConnection = class { constructor() { throw new DOMException('Forced relay regression', 'NotSupportedError'); } };
      window.__SHARETEXT_OPFS_THRESHOLD_BYTES__ = threshold;
    }, OPFS_TEST_THRESHOLD);
    return context;
  };
  const ctxA = await mkContext();
  const ctxB = await mkContext();
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  A.on('websocket', socket => socket.on('framesent', ({ payload }) => noteSenderFrame(payload)));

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
    // Pairing-is-consent: no consent UI exists — the harness waits for the
    // transfer itself to arrive, which is what the click used to gate on.
    await B.locator('[data-transfer-message]').filter({ hasText: file.name }).first().waitFor({ timeout: 60000 });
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

  // ── S6: the RECEIVER reloads mid-transfer (OPFS resume proof) ──────────
  {
    const file = makeFile('s6-receiver-reload.bin', 13);
    await sendFile(file);
    await acceptOnB(file);
    const early = await waitForOpfsWindow(B, file, 0.15, 0.85, 60000, 'S6');
    console.log(`S6: receiver OPFS floor ${early.contiguousFloor}/${early.totalChunks} — reloading`);
    await B.reload({ waitUntil: 'domcontentloaded' });
    await rejoined(B, 'S6 receiver');

    // The reload boundary itself must have left a coherent witness: metadata,
    // a nonzero contiguous floor, and a physical OPFS file compatible with the
    // checkpoint. The restore path deliberately moves one boundary chunk back
    // before answering, so the expected wire floor is floor - 1.
    const durable = await readOpfsWitness(B, file.name);
    assert.ok(durable, 'S6: OPFS receive witness must survive the reload');
    assert.ok(durable.opfsSize !== null, 'S6: OPFS backing file must survive the reload');
    assert.ok(durable.contiguousFloor > 0, 'S6: checkpoint floor must be nonzero');
    assert.ok(durable.contiguousFloor >= early.contiguousFloor, 'S6: durable floor must never move backwards');
    assert.equal(durable.computedFloor, durable.contiguousFloor, 'S6: bitmap and stored contiguous floor must agree');
    assert.ok(durable.opfsSize >= durable.fileSize, 'S6: physical OPFS size must cover the checkpoint high-water');
    const expectedFloor = Math.max(0, durable.contiguousFloor - 1);
    assert.ok(expectedFloor > 0, 'S6: reload window must produce a nonzero honest resume floor');

    // The receiver reloaded — its consent memory died with the page, so
    // the resumed offer honestly asks once more. (S7 must NOT ask: the
    // receiver's page never reloaded there, and the transfer completing
    // without a click is itself the regression proof.)
    const wireMark = senderFrameTick;
    await acceptOnB(file);
    await assertVerifiedBytes(B, file);
    const sentAfter = chunkSequencesAfter(wireMark, durable.transferId);
    assert.ok(sentAfter.length > 0, 'S6: sender must emit chunk frames after re-acceptance');
    const preFloor = sentAfter.filter(sequence => sequence < expectedFloor);
    assert.deepEqual(preFloor, [], `S6: chunks below the resumed floor ${expectedFloor} must not be retransmitted`);
    assert.equal(sentAfter[0], expectedFloor, `S6: minimum resumed wire chunk must be the honest floor ${expectedFloor}`);
    assert.ok(sentAfter.length < durable.totalChunks, 'S6: resume must not degenerate into a whole-file retransmission');
    console.log(`PASS S6 receiver reload: floor ${durable.contiguousFloor}/${durable.totalChunks}, first wire chunk ${sentAfter[0]}, no pre-floor retransmission, bytes identical (${file.buffer.length} bytes)`);
    results.push('S6');
  }

  // ── S6 wipe: a missing OPFS backing file must invalidate the witness ───
  {
    const file = makeFile('s6-opfs-wiped.bin', 17);
    await sendFile(file);
    await acceptOnB(file);
    const early = await waitForOpfsWindow(B, file, 0.15, 0.85, 60000, 'S6 wipe');
    console.log(`S6 wipe: receiver OPFS floor ${early.contiguousFloor}/${early.totalChunks} — reloading`);
    await B.reload({ waitUntil: 'domcontentloaded' });
    await rejoined(B, 'S6 wipe receiver');
    const durable = await readOpfsWitness(B, file.name);
    assert.ok(durable, 'S6 wipe: witness must exist before the simulated OPFS loss');
    assert.ok(durable.opfsSize !== null, 'S6 wipe: backing file must exist before the wipe');
    const removed = await wipeSharetextOpfsFiles(B);
    assert.ok(removed > 0, 'S6 wipe: test must actually remove an OPFS backing file');
    const wiped = await readOpfsWitness(B, file.name);
    assert.ok(wiped, 'S6 wipe: IndexedDB witness intentionally remains while OPFS is gone');
    assert.equal(wiped.opfsSize, null, 'S6 wipe: backing file must really be gone');

    const wireMark = senderFrameTick;
    await acceptOnB(file);
    await assertVerifiedBytes(B, file);
    const sentAfter = chunkSequencesAfter(wireMark, durable.transferId);
    assert.equal(sentAfter[0], 0, 'S6 wipe: missing OPFS bytes must force an honest restart from chunk zero');
    assert.equal(sentAfter.length, durable.totalChunks, 'S6 wipe: every chunk position must be retransmitted after the wipe');
    assert.equal(await readOpfsWitness(B, file.name), null, 'S6 wipe: completion must retire the durable receive witness');
    console.log(`PASS S6 OPFS wipe fallback: witness discarded, full restart from zero, bytes identical (${file.buffer.length} bytes)`);
    results.push('S6-wipe');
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

  // ── Abandoned receive reaping: an expired witness and its backing file ──
  {
    const seeded = await seedExpiredOpfsWitness(B);
    await B.reload({ waitUntil: 'domcontentloaded' });
    await rejoined(B, 'abandoned-receive reaper');
    let state = await expiredWitnessPresent(B, seeded);
    const deadline = Date.now() + 8000;
    while ((state.rowExists || state.fileExists) && Date.now() < deadline) {
      await sleep(250);
      state = await expiredWitnessPresent(B, seeded);
    }
    assert.deepEqual(state, { rowExists: false, fileExists: false },
      'abandoned receives older than 24h must lose both the witness and OPFS backing file');
    console.log('PASS abandoned-receive reaping: expired witness and backing file removed');
    results.push('abandoned-reap');
  }

  console.log(`\nGREEN reload-resume: ${results.join(', ')} — every scenario byte-verified`);
} catch (error) {
  await diagnostics.captureFailure(error);
  console.error('\nRED reload-resume:', error.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
