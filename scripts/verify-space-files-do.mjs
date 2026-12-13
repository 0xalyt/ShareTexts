// Temporary Space DO-file proof — no R2 binding, real wrangler worker.
//
// Boots `wrangler dev` with isolated persistence and proves the DO-native file
// fallback end to end: capability → create → direct chunked upload → byte-exact
// streaming download → aggregate byte cap → delete reclamation → close cleanup.
// The large round-trip uses the real DIRECT_UPLOAD_MAX read from space.ts
// (currently 90 MiB = 94.4 decimal MB), because larger files are deliberately
// multipart/R2-only. A 95 MiB init is also probed and must fail honestly.
//
//   node scripts/verify-space-files-do.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync, readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8866;
const BASE = `http://127.0.0.1:${PORT}`;
const MiB = 1024 * 1024;
const scriptStarted = performance.now();
const fmtMs = (ms) => ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;

let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtMiB = (bytes) => `${(bytes / MiB).toFixed(bytes % MiB ? 2 : 0)} MiB`;

// Read the production caps rather than hard-coding a parallel truth. The
// expressions are deliberately simple constants in space.ts.
const spaceSource = readFileSync(path.join(root, 'worker', 'src', 'space.ts'), 'utf8');
const constMiB = (name, fallback) => {
  const m = spaceSource.match(new RegExp(`${name}\\s*=\\s*(\\d+)\\s*\\*\\s*1024\\s*\\*\\s*1024`));
  return (m ? Number(m[1]) : fallback) * MiB;
};
const DIRECT_MAX = constMiB('DIRECT_UPLOAD_MAX', 90);
const SPACE_MAX = constMiB('SPACE_FILE_BYTES_MAX', 256);
const CHUNK_BYTES = constMiB('SPACE_CHUNK_BYTES', 1);

// A deterministic repeating pattern. It is generated and verified in bounded
// slices; neither the client harness nor (more importantly) the Worker ever
// needs a whole large file in memory.
const PATTERN = Buffer.alloc(4096);
for (let i = 0, x = 0x51f15eed; i < PATTERN.length; i++) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  PATTERN[i] = x >>> 24;
}
function fillPattern(out, offset) {
  for (let i = 0; i < out.length; i++) out[i] = PATTERN[(offset + i) % PATTERN.length];
}
function patternStream(size) {
  let offset = 0;
  // An awkward, non-power-of-two stream slice exercises the server's chunk
  // assembly across boundaries instead of accidentally aligning with 1 MiB.
  const width = 131_071;
  return new Readable({
    read() {
      if (offset >= size) {
        this.push(null);
        return;
      }
      const n = Math.min(width, size - offset);
      const out = Buffer.allocUnsafe(n);
      fillPattern(out, offset);
      offset += n;
      this.push(out);
    },
  });
}
async function hashPattern(size) {
  const hash = createHash('sha256');
  const piece = Buffer.allocUnsafe(256 * 1024);
  let offset = 0;
  while (offset < size) {
    const n = Math.min(piece.length, size - offset);
    const view = piece.subarray(0, n);
    fillPattern(view, offset);
    hash.update(view);
    offset += n;
    // Let the event loop breathe; this is proof code, not a benchmark busy-loop.
    if ((offset & 0x3ffffff) === 0) await new Promise((r) => setImmediate(r));
  }
  return hash.digest('hex');
}
async function verifyPatternStream(body, size, expectedHash) {
  const reader = body.getReader();
  const hash = createHash('sha256');
  let at = 0;
  let firstMismatch = -1;
  let maxSlice = 0;
  let slices = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      slices++;
      maxSlice = Math.max(maxSlice, value.byteLength);
      hash.update(value);
      for (let i = 0; i < value.byteLength; i++) {
        if (firstMismatch < 0 && value[i] !== PATTERN[(at + i) % PATTERN.length]) firstMismatch = at + i;
      }
      at += value.byteLength;
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  const digest = hash.digest('hex');
  return {
    bytes: at,
    hash: digest,
    exact: at === size && firstMismatch < 0 && digest === expectedHash,
    firstMismatch,
    maxSlice,
    slices,
  };
}

// ── durable-state scanner ───────────────────────────────────────────────────
function scanPersisted(persistDir) {
  const doRoot = path.join(persistDir, 'v3', 'do');
  const out = { files: 0, dbs: 0, chunkKeys: [], keys: [], errors: [] };
  if (!existsSync(doRoot)) return out;
  const walk = (dir) => {
    let entries = [];
    try { entries = readdirSync(dir); } catch { return; }
    for (const entry of entries) {
      const p = path.join(dir, entry);
      let isDirectory = false;
      try { isDirectory = statSync(p).isDirectory(); } catch { continue; } // live cleanup may unlink between readdir and stat
      if (isDirectory) walk(p);
      else if (entry.endsWith('.sqlite')) {
        out.files++;
        let db = null;
        try {
          db = new DatabaseSync(p, { readOnly: true });
          out.dbs++;
          const tables = db.prepare("select name from sqlite_master where type='table'").all().map((r) => r.name);
          if (tables.includes('_cf_KV')) {
            const rows = db.prepare('select key, length(value) as len from _cf_KV').all();
            for (const row of rows) {
              out.keys.push({ key: row.key, len: row.len, file: p });
              if (row.key.startsWith('fchunk:')) out.chunkKeys.push({ key: row.key, len: row.len, file: p });
            }
          }
        } catch (e) {
          out.errors.push(`${p}: ${e instanceof Error ? e.message : e}`);
        } finally {
          try { db?.close(); } catch { /* already closed */ }
        }
      }
    }
  };
  walk(doRoot);
  return out;
}

// ── workerd memory sampler (Windows proof environment) ─────────────────────
async function workerdMemoryByPid() {
  const empty = new Map();
  if (process.platform !== 'win32') return empty;
  try {
    const { stdout } = await execFileAsync('tasklist', ['/FI', 'IMAGENAME eq workerd.exe', '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 4000,
      maxBuffer: 1024 * 1024,
    });
    const map = new Map();
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/^"workerd\.exe","(\d+)","[^"]*","[^"]*","([\d,]+) K"/i);
      if (m) map.set(Number(m[1]), Number(m[2].replace(/,/g, '')) * 1024);
    }
    return map;
  } catch {
    return empty;
  }
}
const preExistingWorkerd = await workerdMemoryByPid();
const memory = {
  peak: 0,
  current: 0,
  samples: 0,
  sampling: false,
  timer: null,
};
async function sampleMemory() {
  if (memory.sampling) return;
  memory.sampling = true;
  try {
    const all = await workerdMemoryByPid();
    let bytes = 0;
    for (const [pid, rss] of all) {
      if (!preExistingWorkerd.has(pid)) bytes += rss;
    }
    if (bytes > 0) {
      memory.current = bytes;
      memory.peak = Math.max(memory.peak, bytes);
      memory.samples++;
    }
  } finally {
    memory.sampling = false;
  }
}
function startMemorySampler() {
  void sampleMemory();
  memory.timer = setInterval(() => void sampleMemory(), 500);
  memory.timer.unref?.();
}
function stopMemorySampler() {
  if (memory.timer) clearInterval(memory.timer);
}

// ── boot a hermetic Worker ──────────────────────────────────────────────────
const persist = mkdtempSync(path.join(os.tmpdir(), 'sharetext-spacedo-'));
const wranglerBin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.CMD' : 'wrangler');
const worker = spawn(wranglerBin, [
  'dev', '--config', 'worker/wrangler.toml', '--port', String(PORT), '--persist-to', persist.replace(/\\/g, '/'),
], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: process.platform === 'win32',
});
let workerLog = '';
const rememberLog = (chunk) => {
  workerLog = (workerLog + chunk.toString()).slice(-16_000);
};
worker.stdout?.on('data', rememberLog);
worker.stderr?.on('data', rememberLog);
const killWorker = () => {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(worker.pid), '/f', '/t'], { stdio: 'ignore' });
    else worker.kill('SIGTERM');
  } catch { /* already gone */ }
};
process.on('exit', () => {
  stopMemorySampler();
  killWorker();
});

let up = false;
for (let i = 0; i < 120; i++) {
  const health = await fetch(`${BASE}/health`).catch(() => null);
  if (health?.ok) { up = true; break; }
  await sleep(1000);
}
if (!up) {
  console.log('FAIL  the hermetic Worker never booted');
  if (workerLog.trim()) console.log('\nworker log tail:\n' + workerLog.trim().split('\n').slice(-30).join('\n'));
  killWorker();
  rmSync(persist, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
  process.exit(1);
}
startMemorySampler();
await sleep(700); // let the sampler establish a post-boot baseline
check('hermetic Worker booted with isolated persistence', true, `port ${PORT}`);

const toml = readFileSync(path.join(root, 'worker', 'wrangler.toml'), 'utf8');
const activeR2 = /^\s*\[\[r2_buckets\]\]/m.test(toml);
check('proof configuration really has no R2 binding', !activeR2, activeR2 ? 'an r2_buckets table is active' : 'SPACE_BUCKET absent');

// ── HTTP helpers ────────────────────────────────────────────────────────────
const deviceHeaders = (token) => ({
  ...(token ? { authorization: `Bearer ${token}` } : {}),
  'x-device-key': 'space-file-verifier',
  'x-device-name': 'Space file verifier',
});
async function postJson(pathname, body, token) {
  return fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...deviceHeaders(token) },
    body: JSON.stringify(body),
  });
}
async function initUpload(spaceId, token, size, name, sha256) {
  const res = await postJson(`/space/${spaceId}/items/file/init`, {
    name,
    mime: 'application/octet-stream',
    size,
    ...(sha256 ? { sha256 } : {}),
  }, token);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
async function uploadPattern(spaceId, token, itemId, size) {
  const res = await fetch(`${BASE}/space/${spaceId}/items/file/direct?itemId=${encodeURIComponent(itemId)}`, {
    method: 'PUT',
    headers: { ...deviceHeaders(token), 'content-type': 'application/octet-stream' },
    body: patternStream(size),
    duplex: 'half',
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
async function downloadItem(spaceId, token, itemId) {
  return fetch(`${BASE}/space/${spaceId}/items/${itemId}/download`, { headers: deviceHeaders(token) });
}

try {
  // ── capabilities and creation ─────────────────────────────────────────────
  const caps = await (await fetch(`${BASE}/space/capabilities`)).json();
  check('capabilities reports files:true without R2', caps.files === true, JSON.stringify(caps));

  const spaceId = crypto.randomUUID();
  const createdRes = await postJson(`/space/${spaceId}/create`, { name: 'DO file proof', durationMs: 6 * 3600_000 }, null);
  const created = await createdRes.json().catch(() => ({}));
  check('space creates without R2', createdRes.status === 200 && typeof created.token === 'string' && typeof created.manageKey === 'string');
  if (!created.token) throw new Error('space creation failed; cannot continue');
  const token = created.token;
  const manageKey = created.manageKey;

  // ── small patterned file ─────────────────────────────────────────────────
  const smallSize = Math.floor(2.7 * MiB);
  const smallHash = await hashPattern(smallSize);
  const smallInit = await initUpload(spaceId, token, smallSize, 'small-pattern.bin', smallHash);
  check('2.7 MiB init chooses direct DO storage', smallInit.status === 200 && smallInit.body.mode === 'direct' && smallInit.body.item?.storage === 'do', JSON.stringify({ status: smallInit.status, error: smallInit.body.error }));
  const smallId = smallInit.body.itemId;
  const smallUploadStarted = performance.now();
  const smallUpload = await uploadPattern(spaceId, token, smallId, smallSize);
  const smallUploadMs = performance.now() - smallUploadStarted;
  check('2.7 MiB upload succeeds into DO chunks', smallUpload.status === 200 && smallUpload.body.item?.storage === 'do' && smallUpload.body.item?.bytes === smallSize, JSON.stringify({ status: smallUpload.status, chunks: smallUpload.body.item?.chunks, ms: Math.round(smallUploadMs), error: smallUpload.body.error }));
  check('2.7 MiB chunk count is exact', smallUpload.body.item?.chunks === Math.ceil(smallSize / CHUNK_BYTES), `${smallUpload.body.item?.chunks} chunks`);

  const smallDownload = await downloadItem(spaceId, token, smallId);
  check('2.7 MiB download is available', smallDownload.status === 200);
  const smallLength = smallDownload.headers.get('content-length');
  check('download headers match the R2 response contract', smallDownload.headers.get('content-type') === 'application/octet-stream'
    && (smallDownload.headers.get('content-disposition') || '').startsWith('attachment;')
    && smallDownload.headers.get('x-content-type-options') === 'nosniff'
    && smallDownload.headers.get('cache-control') === 'private, no-store'
    // The DO sets content-length exactly like the R2 path, but the local
    // workerd loopback proxy legitimately replaces it with chunked streaming.
    // If a proxy does preserve it, it must be right.
    && (!smallLength || smallLength === String(smallSize)), `content-length ${smallLength ?? 'elided by local streaming proxy'}`);
  const smallDownloadStarted = performance.now();
  const smallVerify = await verifyPatternStream(smallDownload.body, smallSize, smallHash);
  const smallDownloadMs = performance.now() - smallDownloadStarted;
  check('2.7 MiB download is byte-exact', smallVerify.exact, `${smallVerify.bytes} bytes in ${fmtMs(smallDownloadMs)}, sha256 ${smallVerify.hash.slice(0, 16)}…, ${smallVerify.slices} network slices`);

  await sleep(1200); // let miniflare flush writes before the positive-control scan
  const beforeLargeScan = scanPersisted(persist);
  const smallKeys = beforeLargeScan.chunkKeys.filter((row) => row.key.startsWith(`fchunk:${smallId}:`));
  check('fchunk rows are really in durable DO state', smallKeys.length === Math.ceil(smallSize / CHUNK_BYTES), `${smallKeys.length} rows across ${beforeLargeScan.dbs} sqlite databases`);

  // ── large streaming round-trip at the actual direct cap ──────────────────
  const memoryBeforeLarge = memory.current;
  const peakBeforeLarge = memory.peak;
  const largeSize = DIRECT_MAX;
  const largeHash = await hashPattern(largeSize);
  const largeInit = await initUpload(spaceId, token, largeSize, 'large-pattern.bin', largeHash);
  check(`${fmtMiB(largeSize)} init chooses direct at DIRECT_UPLOAD_MAX`, largeInit.status === 200 && largeInit.body.mode === 'direct' && largeInit.body.item?.storage === 'do', JSON.stringify({ status: largeInit.status, error: largeInit.body.error }));
  const largeId = largeInit.body.itemId;
  const largeUploadStarted = performance.now();
  const largeUpload = await uploadPattern(spaceId, token, largeId, largeSize);
  const largeUploadMs = performance.now() - largeUploadStarted;
  check(`${fmtMiB(largeSize)} upload succeeds through streaming chunks`, largeUpload.status === 200 && largeUpload.body.item?.bytes === largeSize, JSON.stringify({ status: largeUpload.status, chunks: largeUpload.body.item?.chunks, ms: Math.round(largeUploadMs), error: largeUpload.body.error }));
  check(`${fmtMiB(largeSize)} chunk count is exact`, largeUpload.body.item?.chunks === Math.ceil(largeSize / CHUNK_BYTES), `${largeUpload.body.item?.chunks} chunks`);

  const largeDownload = await downloadItem(spaceId, token, largeId);
  check(`${fmtMiB(largeSize)} download is available`, largeDownload.status === 200);
  const largeDownloadStarted = performance.now();
  const largeVerify = await verifyPatternStream(largeDownload.body, largeSize, largeHash);
  const largeDownloadMs = performance.now() - largeDownloadStarted;
  check(`${fmtMiB(largeSize)} download is byte-exact`, largeVerify.exact, `${largeVerify.bytes} bytes in ${fmtMs(largeDownloadMs)}, max network slice ${fmtMiB(largeVerify.maxSlice)}, ${largeVerify.slices} slices`);

  const memoryAfterLarge = memory.current;
  const memoryPeakLarge = memory.peak;
  const largeRise = memoryPeakLarge - memoryBeforeLarge;
  if (memory.samples > 0 && memoryBeforeLarge > 0) {
    // RSS is a conservative outer bound, not a heap snapshot: workerd also
    // charges SQLite/page-cache growth to the process. The hard proof therefore
    // pairs "less than the whole 90 MiB file" with evidence that the network
    // itself delivered only small slices.
    check(
      `${fmtMiB(largeSize)} transfer does not materialize in workerd memory`,
      largeRise < largeSize && largeVerify.maxSlice < CHUNK_BYTES,
      `new workerd RSS before ${fmtMiB(memoryBeforeLarge)}, peak ${fmtMiB(memoryPeakLarge)}, rise ${fmtMiB(Math.max(0, largeRise))} vs file ${fmtMiB(largeSize)}; max network slice ${fmtMiB(largeVerify.maxSlice)}; pre-large peak ${fmtMiB(peakBeforeLarge)}, after ${fmtMiB(memoryAfterLarge)}`,
    );
  } else {
    console.log('  --  workerd memory sampling unavailable on this host (informational only)');
  }

  // ── fill toward, then beyond, the per-space aggregate budget ─────────────
  // Stage the victim while it still fits. The filler below then consumes the
  // headroom, so this upload must be stopped by the DURING-stream cap check —
  // not by the init-time projection, which already happened honestly earlier.
  const victimInit = await initUpload(spaceId, token, DIRECT_MAX, 'cap-victim.bin', largeHash);
  check('cap victim init is accepted while headroom exists', victimInit.status === 200 && victimInit.body.mode === 'direct', JSON.stringify({ status: victimInit.status, error: victimInit.body.error }));
  const victimId = victimInit.body.itemId;

  const fillerSize = DIRECT_MAX;
  const fillerInit = await initUpload(spaceId, token, fillerSize, 'filler-pattern.bin', largeHash);
  check('second large file init is accepted below the space cap', fillerInit.status === 200 && fillerInit.body.mode === 'direct', JSON.stringify({ status: fillerInit.status, error: fillerInit.body.error }));
  const fillerId = fillerInit.body.itemId;
  const fillerUploadStarted = performance.now();
  const fillerUpload = await uploadPattern(spaceId, token, fillerId, fillerSize);
  const fillerUploadMs = performance.now() - fillerUploadStarted;
  check('second large file upload succeeds', fillerUpload.status === 200 && fillerUpload.body.item?.bytes === fillerSize, JSON.stringify({ status: fillerUpload.status, ms: Math.round(fillerUploadMs), error: fillerUpload.body.error }));

  const victimStarted = performance.now();
  let victimUpload;
  try {
    victimUpload = await uploadPattern(spaceId, token, victimId, DIRECT_MAX);
  } catch (e) {
    victimUpload = { status: 0, body: { error: e instanceof Error ? e.message : String(e) } };
  }
  const victimMs = performance.now() - victimStarted;
  // When the server rejects an in-flight request body, the local streaming
  // proxy can deliver the 507 status before the JSON body survives the reset.
  // Accept that transport artifact, but if a body does arrive it must still be
  // the honest cap explanation rather than a generic storage failure.
  const victimError = String(victimUpload.body.error || '');
  const victimHonest = victimUpload.status === 507 && (!victimError || /filled while the upload was arriving|full/i.test(victimError));
  check('streaming cap aborts an upload whose init predated the fill', victimHonest, JSON.stringify({ status: victimUpload.status, ms: Math.round(victimMs), error: victimUpload.body.error }));
  await sleep(500);
  const victimScan = scanPersisted(persist);
  const victimChunks = victimScan.chunkKeys.filter((row) => row.key.startsWith(`fchunk:${victimId}:`));
  check('streaming-cap abort removes every partial victim chunk', victimChunks.length === 0, `${victimChunks.length} rows remain`);

  const retained = smallSize + largeSize + fillerSize;
  const excessInit = await initUpload(spaceId, token, DIRECT_MAX, 'would-exceed.bin');
  const wouldExceed = retained + DIRECT_MAX > SPACE_MAX;
  check('aggregate cap math makes the next max file excessive', wouldExceed, `${fmtMiB(retained)} retained + ${fmtMiB(DIRECT_MAX)} requested vs ${fmtMiB(SPACE_MAX)} cap`);
  check('aggregate cap refuses the upload at init', excessInit.status === 507 && /full/i.test(String(excessInit.body.error || '')), JSON.stringify({ status: excessInit.status, error: excessInit.body.error }));

  // A file over DIRECT_UPLOAD_MAX must not be silently smuggled into DO chunks.
  const tooBigSize = 95 * MiB;
  if (tooBigSize > DIRECT_MAX) {
    const tooBig = await initUpload(spaceId, token, tooBigSize, 'too-large.bin');
    check('95 MiB multipart-only file fails honestly without R2', tooBig.status === 413 && /larger object store|not configured/i.test(String(tooBig.body.error || '')), JSON.stringify({ status: tooBig.status, error: tooBig.body.error }));
  }

  // ── delete reclaims the exact bytes ───────────────────────────────────────
  const del = await fetch(`${BASE}/space/${spaceId}/items/${fillerId}`, {
    method: 'DELETE',
    headers: deviceHeaders(token), // access token = member credential; this is a member deleting its own item
  });
  check('member delete removes the second large file', del.status === 200, `HTTP ${del.status}`);
  const afterDeleteInit = await initUpload(spaceId, token, DIRECT_MAX, 'fits-after-delete.bin');
  check('member delete reclaims bytes from the aggregate budget', afterDeleteInit.status === 200 && afterDeleteInit.body.mode === 'direct', JSON.stringify({ status: afterDeleteInit.status, error: afterDeleteInit.body.error }));
  if (afterDeleteInit.body.itemId) {
    await postJson(`/space/${spaceId}/items/file/abort?itemId=${encodeURIComponent(afterDeleteInit.body.itemId)}`, {}, token).catch(() => null);
  }

  // Failure hygiene probe: initialize one size, send one byte too many. The
  // server must refuse it and enumerate away every partial fchunk key.
  const mismatchSize = Math.floor(1.5 * MiB);
  const mismatchInit = await initUpload(spaceId, token, mismatchSize, 'size-mismatch.bin');
  const mismatchId = mismatchInit.body.itemId;
  const mismatchRes = await uploadPattern(spaceId, token, mismatchId, mismatchSize + 1);
  check('declared-size mismatch is rejected', mismatchRes.status === 400 && /More bytes|didn't match|didn't upload completely/i.test(String(mismatchRes.body.error || '')), JSON.stringify({ status: mismatchRes.status, error: mismatchRes.body.error }));
  await sleep(500);
  const mismatchScan = scanPersisted(persist);
  const mismatchChunks = mismatchScan.chunkKeys.filter((row) => row.key.startsWith(`fchunk:${mismatchId}:`));
  check('partial chunks are deleted after the failed upload', mismatchChunks.length === 0, `${mismatchChunks.length} rows remain`);

  // ── close, alarm cleanup, and durable proof ───────────────────────────────
  const beforeCloseScan = scanPersisted(persist);
  check('positive control: persisted state has file chunks before close', beforeCloseScan.chunkKeys.length >= Math.ceil((smallSize + largeSize) / CHUNK_BYTES), `${beforeCloseScan.chunkKeys.length} chunk rows`);

  const close = await postJson(`/space/${spaceId}/close`, {}, manageKey);
  check('creator close succeeds', close.status === 200, `HTTP ${close.status}`);

  let liveCleanupScan = null;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    liveCleanupScan = scanPersisted(persist);
    const remainingForSpace = liveCleanupScan.chunkKeys.filter((row) => row.key.includes(':'));
    if (liveCleanupScan.chunkKeys.length === 0 && remainingForSpace.length === 0) break;
  }
  check('expiry/close cleanup deletes every fchunk row while running', liveCleanupScan.chunkKeys.length === 0, `${liveCleanupScan.chunkKeys.length} rows remain`);

  stopMemorySampler();
  killWorker();
  await sleep(2500);
  const finalScan = scanPersisted(persist);
  const finalItemRows = finalScan.keys.filter((row) => row.key === `item:${smallId}` || row.key === `item:${largeId}` || row.key === `item:${fillerId}`);
  check('persisted state has no fchunk rows after worker shutdown', finalScan.chunkKeys.length === 0, `${finalScan.chunkKeys.length} rows`);
  check('persisted state has no file item rows after cleanup', finalItemRows.length === 0, `${finalItemRows.length} rows`);
  check('durable scan is not vacuous', finalScan.files > 0 && beforeCloseScan.chunkKeys.length > 0, `${finalScan.files} sqlite files, positive control ${beforeCloseScan.chunkKeys.length} rows`);
  check('durable scanner read every sqlite database cleanly', finalScan.errors.length === 0 && beforeCloseScan.errors.length === 0, finalScan.errors.concat(beforeCloseScan.errors).join('; ') || 'no scan errors');
} catch (e) {
  failed++;
  console.log(`FAIL  verifier aborted — ${e instanceof Error ? e.message : e}`);
  if (workerLog.trim()) console.log('\nworker log tail:\n' + workerLog.trim().split('\n').slice(-30).join('\n'));
} finally {
  stopMemorySampler();
  killWorker();
  await sleep(1200);
  rmSync(persist, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
}

console.log(failed === 0
  ? `\nSPACE DO FILES PROVEN — ${passed} checks in ${fmtMs(performance.now() - scriptStarted)}`
  : `\nSPACE DO FILES FAILED — ${failed} failures, ${passed} checks passed in ${fmtMs(performance.now() - scriptStarted)}`);
process.exit(failed === 0 ? 0 : 1);
