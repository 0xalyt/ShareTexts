// Abuse-economics proof for the ownership boundaries added to the Worker.
// Drives the REAL Space, Circle and Registry Durable Object classes in Node
// through the Cloudflare shim. The large budgets are not filled byte-for-byte;
// instead the same authoritative persisted counters are placed near a limit,
// then a small write proves the enforcement and release paths exactly.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'sharetext-abuse-budgets-'));
let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};
const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64');
const sha256Hex = async (value) => Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? enc.encode(value) : value))).toString('hex');

const spaceSource = readFileSync(path.join(root, 'worker', 'src', 'space.ts'), 'utf8');
const SPACE_CONTENT_BYTES_MAX = Number(spaceSource.match(/SPACE_CONTENT_BYTES_MAX\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 256) * 1024 * 1024;
const SPACE_ITEMS_MAX = Number(spaceSource.match(/SPACE_ITEMS_MAX\s*=\s*(\d+)/)?.[1] ?? 500);
const TEXT_MAX = Number(spaceSource.match(/TEXT_MAX\s*=\s*(\d+)\s*\*\s*1024/)?.[1] ?? 512) * 1024;
const DIRECT_UPLOAD_MAX = Number(spaceSource.match(/DIRECT_UPLOAD_MAX\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 90) * 1024 * 1024;
const limitSource = readFileSync(path.join(root, 'worker', 'src', 'limits.ts'), 'utf8');
const bytesPerOwner = Number(limitSource.match(/bytesPerOwner:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 512) * 1024 * 1024;
const idleMs = Number(limitSource.match(/idleMs:\s*(\d+)\s*\*\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/)?.[1] ?? 35) * 24 * 60 * 60 * 1000;

try {
  const shimPath = path.join(root, 'worker', 'test', 'cf-shim.ts');
  const out = await build({
    entryPoints: {
      shim: shimPath,
      space: path.join(root, 'worker', 'src', 'space.ts'),
      circle: path.join(root, 'worker', 'src', 'circle.ts'),
      registry: path.join(root, 'worker', 'src', 'registry.ts'),
      limits: path.join(root, 'worker', 'src', 'limits.ts'),
      utils: path.join(root, 'src', 'lib', 'utils.ts'),
    },
    bundle: true, format: 'esm', platform: 'neutral',
    alias: { 'cloudflare:workers': shimPath }, outdir: tmp, write: false, logLevel: 'silent',
  });
  for (const file of out.outputFiles) writeFileSync(file.path, file.contents);
  const bust = '?t=' + Date.now();
  const { FakeCtx } = await import(pathToFileURL(path.join(tmp, 'shim.js')).href + bust);
  const { Space } = await import(pathToFileURL(path.join(tmp, 'space.js')).href + bust);
  const { Circle } = await import(pathToFileURL(path.join(tmp, 'circle.js')).href + bust);
  const { Registry } = await import(pathToFileURL(path.join(tmp, 'registry.js')).href + bust);
  const { readBodyCapped } = await import(pathToFileURL(path.join(tmp, 'limits.js')).href + bust);
  const { sanitizeUrl } = await import(pathToFileURL(path.join(tmp, 'utils.js')).href + bust);

  const registryCtx = new FakeCtx();
  const registry = new Registry(registryCtx, {});
  const env = { REGISTRY: { idFromName: (name) => name, get: () => registry } };

  async function parse(res) {
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text), text }; }
    catch { return { status: res.status, body: null, text }; }
  }

  // ── Temporary Space cumulative byte and item budgets ─────────────────────
  {
    const ctx = new FakeCtx();
    const space = new Space(ctx, env);
    const spaceId = crypto.randomUUID();
    const call = async (method, tail, { token, body, headers = {}, raw } = {}) => {
      const init = { method, headers: { ...headers } };
      if (raw !== undefined) init.body = raw;
      else if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
      if (token) init.headers.authorization = `Bearer ${token}`;
      return parse(await space.fetch(new Request(`https://internal/space/${spaceId}${tail}`, init)));
    };
    const created = await call('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000, name: 'budget proof' } });
    check('space create succeeds for budget tests', created.status === 200 && typeof created.body?.token === 'string');
    const token = created.body?.token;

    const unicode = 'cumulative bytes: πππ 🚀';
    const textAdded = await call('POST', '/items/text', { token, body: { text: unicode, kind: 'text' } });
    const unicodeBytes = Buffer.byteLength(unicode, 'utf8');
    check('text accounting uses exact UTF-8 bytes',
      textAdded.status === 200 && ctx.storage.map.get('acct:textbytes') === unicodeBytes,
      `${ctx.storage.map.get('acct:textbytes')} vs ${unicodeBytes}`);

    const fileBytes = new Uint8Array(1024 * 1024 + 1);
    for (let i = 0; i < fileBytes.length; i++) fileBytes[i] = (i * 31 + 17) % 251;
    const init = await call('POST', '/items/file/init', { token, body: { name: 'one.bin', mime: 'application/octet-stream', size: fileBytes.byteLength } });
    check('small DO-native file upload can be staged', init.status === 200 && init.body?.mode === 'direct');
    const fileId = init.body?.itemId;
    // Emulate an interrupted first attempt that already wrote chunk zero. The
    // retry must overwrite that key by delta, not charge the same bytes again.
    ctx.storage.map.set(`fchunk:${fileId}:0`, fileBytes.slice(0, 1024 * 1024).buffer);
    ctx.storage.map.set('acct:filebytes', 1024 * 1024);
    const uploaded = await call('PUT', `/items/file/direct?itemId=${fileId}`, {
      token, raw: fileBytes, headers: { 'content-type': 'application/octet-stream' },
    });
    check('a retried streamed DO upload overwrites chunks without double-counting bytes',
      uploaded.status === 200 && ctx.storage.map.get('acct:filebytes') === fileBytes.byteLength && ctx.storage.map.get('acct:items') === 2,
      `filebytes ${ctx.storage.map.get('acct:filebytes')}, items ${ctx.storage.map.get('acct:items')}`);
    const download = await space.fetch(new Request(`https://internal/space/${spaceId}/items/${fileId}/download`, {
      headers: { authorization: `Bearer ${token}` },
    }));
    const roundtrip = new Uint8Array(await download.arrayBuffer());
    check('DO-backed download remains byte exact after accounting',
      download.status === 200 && Buffer.compare(Buffer.from(roundtrip), Buffer.from(fileBytes)) === 0);

    const deleted = await call('DELETE', `/items/${fileId}`, { token });
    const fileKeysLeft = [...ctx.storage.map.keys()].filter((key) => key.startsWith(`fchunk:${fileId}:`));
    check('deleting a file releases counted bytes and item count exactly',
      deleted.status === 200 && ctx.storage.map.get('acct:filebytes') === 0 && ctx.storage.map.get('acct:items') === 1 && fileKeysLeft.length === 0,
      `filebytes ${ctx.storage.map.get('acct:filebytes')}, items ${ctx.storage.map.get('acct:items')}, chunks ${fileKeysLeft.length}`);
    const deletedAgain = await call('DELETE', `/items/${fileId}`, { token });
    check('a repeated file delete cannot reverse the same bytes twice',
      deletedAgain.status === 404 && ctx.storage.map.get('acct:filebytes') === 0 && ctx.storage.map.get('acct:items') === 1,
      `status ${deletedAgain.status}, filebytes ${ctx.storage.map.get('acct:filebytes')}`);

    // Deletion must page byte-bearing rows rather than hydrate them all. More
    // than one 16-row page proves the cursor loop, while the tiny synthetic
    // chunks keep the proof fast.
    const pagedFileId = crypto.randomUUID();
    for (let i = 0; i < 20; i++) ctx.storage.map.set(`fchunk:${pagedFileId}:${i}`, new Uint8Array([i]).buffer);
    ctx.storage.map.set('item:' + pagedFileId, {
      id: pagedFileId, seq: 99, kind: 'file', name: 'paged.bin', mime: 'application/octet-stream',
      size: 20, createdAt: Date.now(), addedBy: textAdded.body?.item?.addedBy,
      addedByName: 'budget proof', state: 'READY', storage: 'do', chunks: 20, bytes: 20,
    });
    ctx.storage.map.set('acct:items', 2);
    ctx.storage.map.set('acct:filebytes', 20);
    const pagedDelete = await call('DELETE', `/items/${pagedFileId}`, { token });
    check('file deletion paginates and removes every chunk beyond the first page',
      pagedDelete.status === 200
      && ![...ctx.storage.map.keys()].some((key) => key.startsWith(`fchunk:${pagedFileId}:`))
      && ctx.storage.map.get('acct:filebytes') === 0 && ctx.storage.map.get('acct:items') === 1,
      `status ${pagedDelete.status}, filebytes ${ctx.storage.map.get('acct:filebytes')}`);

    const staged = await call('POST', '/items/file/init', { token, body: { name: 'abort.bin', mime: 'application/octet-stream', size: 64 } });
    const afterStageCount = ctx.storage.map.get('acct:items');
    const abortId = staged.body?.itemId;
    // Seed more than one pagination page of partial chunks. Abort must close
    // the upload lease and reverse exactly the bytes present, not merely drop
    // the metadata reservation or the first page of chunks.
    for (let i = 0; i < 20; i++) ctx.storage.map.set(`fchunk:${abortId}:${i}`, new Uint8Array([i]).buffer);
    ctx.storage.map.set('acct:filebytes', 20);
    const aborted = await call('POST', `/items/file/abort?itemId=${abortId}`, { token });
    const abortChunksLeft = [...ctx.storage.map.keys()].filter((key) => key.startsWith(`fchunk:${abortId}:`));
    check('aborting a pending upload releases its item reservation and paginated partial bytes',
      staged.status === 200 && afterStageCount === 2 && aborted.status === 200
      && ctx.storage.map.get('acct:items') === 1 && ctx.storage.map.get('acct:filebytes') === 0 && abortChunksLeft.length === 0,
      `${afterStageCount} → ${ctx.storage.map.get('acct:items')}, filebytes ${ctx.storage.map.get('acct:filebytes')}, chunks ${abortChunksLeft.length}`);
    const lateUpload = await call('PUT', `/items/file/direct?itemId=${abortId}`, {
      token, raw: new Uint8Array(64), headers: { 'content-type': 'application/octet-stream' },
    });
    check('a late direct-upload write after abort cannot recreate counted chunks',
      lateUpload.status === 404 && ctx.storage.map.get('acct:filebytes') === 0
      && ![...ctx.storage.map.keys()].some((key) => key.startsWith(`fchunk:${abortId}:`)),
      `status ${lateUpload.status}, filebytes ${ctx.storage.map.get('acct:filebytes')}`);

    // Place the authoritative file counter just below the shared cap. This is
    // exactly the state a near-full space is in; the attempted small text write
    // then proves that text and DO-file bytes share one budget.
    ctx.storage.map.set('acct:filebytes', SPACE_CONTENT_BYTES_MAX - unicodeBytes - 8);
    const deniedByBytes = await call('POST', '/items/text', { token, body: { text: 'sixteen bytes exactly!', kind: 'text' } });
    check('cumulative text plus file bytes reject a small write at the shared cap',
      deniedByBytes.status === 413 && ctx.storage.map.get('acct:textbytes') === unicodeBytes,
      `status ${deniedByBytes.status}`);
    ctx.storage.map.set('acct:filebytes', 0);

    ctx.storage.map.set('acct:items', SPACE_ITEMS_MAX);
    const deniedByCount = await call('POST', '/items/text', { token, body: { text: 'one more', kind: 'text' } });
    check('the space item-count cap rejects the next item',
      deniedByCount.status === 409 && ctx.storage.map.get('acct:items') === SPACE_ITEMS_MAX,
      `status ${deniedByCount.status}`);
    ctx.storage.map.set('acct:items', 1);

    const oversizedJson = JSON.stringify({ text: 'x'.repeat(TEXT_MAX * 2), kind: 'text' });
    const oversized = await call('POST', '/items/text', { token, body: oversizedJson });
    check('oversized JSON text bodies are rejected before parsing into an item',
      oversized.status === 413 && ctx.storage.map.get('acct:items') === 1,
      `status ${oversized.status}`);

    // Simulate a pre-counter legacy space by removing the accounting marker.
    // The next request must rebuild counters from rows and chunks that
    // actually exist — including DO-native file bytes, not only text rows.
    const legacyFileId = crypto.randomUUID();
    ctx.storage.map.set(`fchunk:${legacyFileId}:0`, new Uint8Array(10).buffer);
    ctx.storage.map.set(`fchunk:${legacyFileId}:1`, new Uint8Array(5).buffer);
    ctx.storage.map.set('item:' + legacyFileId, {
      id: legacyFileId, seq: 100, kind: 'file', name: 'legacy.bin', mime: 'application/octet-stream',
      size: 15, createdAt: Date.now(), addedBy: textAdded.body?.item?.addedBy,
      addedByName: 'budget proof', state: 'READY', storage: 'do', chunks: 2, bytes: 15,
    });
    // More than one eight-row measurement page: the migration must count every
    // legacy text row without hydrating the whole namespace in one list().
    for (let i = 0; i < 8; i++) {
      const legacyTextId = crypto.randomUUID();
      ctx.storage.map.set('item:' + legacyTextId, {
        id: legacyTextId, seq: 101 + i, kind: 'text', mime: 'text/plain', size: 1,
        createdAt: Date.now() + i, addedBy: textAdded.body?.item?.addedBy,
        addedByName: 'budget proof', text: 'x', state: 'READY',
      });
    }
    for (const key of ['acct:v', 'acct:textbytes', 'acct:filebytes', 'acct:items', 'acct:itemseq']) ctx.storage.map.delete(key);
    const listed = await call('GET', '/items', { token });
    check('legacy spaces reconcile accounting from stored rows before enforcement',
      listed.status === 200 && ctx.storage.map.get('acct:v') === 1
      && ctx.storage.map.get('acct:textbytes') === unicodeBytes + 8
      && ctx.storage.map.get('acct:filebytes') === 15
      && ctx.storage.map.get('acct:items') === 10
      && ctx.storage.map.get('acct:itemseq') === 108,
      `text ${ctx.storage.map.get('acct:textbytes')}, file ${ctx.storage.map.get('acct:filebytes')}, items ${ctx.storage.map.get('acct:items')}`);
  }

  // ── R2 object length and terminal orphan cleanup ─────────────────────────
  {
    const objects = new Map();
    const mpus = new Map();
    const deletedKeys = [];
    const readPutBytes = async (body) => {
      if (body instanceof ArrayBuffer) return body;
      if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
      if (typeof body === 'string') return enc.encode(body).buffer;
      return await new Response(body).arrayBuffer();
    };
    const bucket = {
      put: async (key, body) => {
        const bytes = await readPutBytes(body);
        objects.set(key, { size: bytes.byteLength });
        return { key, size: bytes.byteLength };
      },
      head: async (key) => objects.has(key) ? { key, size: objects.get(key).size } : null,
      delete: async (keys) => {
        const list = Array.isArray(keys) ? keys : [keys];
        deletedKeys.push(...list);
        for (const key of list) objects.delete(key);
      },
      list: async ({ prefix = '', cursor, limit = 1000 } = {}) => {
        const keys = [...objects.keys()]
          .filter((key) => key.startsWith(prefix) && (cursor === undefined || key > cursor))
          .sort();
        const page = keys.slice(0, limit);
        return {
          objects: page.map((key) => ({ key })),
          truncated: keys.length > page.length,
          cursor: page[page.length - 1],
        };
      },
      createMultipartUpload: async (key) => {
        const uploadId = crypto.randomUUID();
        const mpu = {
          key, uploadId, aborted: false,
          uploadPart: async (_partNumber, body) => {
            // Consume like the real binding does. This makes an overlong
            // chunked body fail inside the upload call rather than letting
            // the proof pass because the fake never looked at the stream.
            await readPutBytes(body);
            return { etag: crypto.randomUUID() };
          },
          complete: async () => {
            objects.set(key, { size: 1 });
            return { key, size: 1 };
          },
          abort: async () => { mpu.aborted = true; },
        };
        mpus.set(`${key}:${uploadId}`, mpu);
        return mpu;
      },
      resumeMultipartUpload: (key, uploadId) => mpus.get(`${key}:${uploadId}`) ?? {
        abort: async () => { throw new Error('unknown upload'); },
      },
    };
    const ctx = new FakeCtx();
    const r2Space = new Space(ctx, { ...env, SPACE_BUCKET: bucket });
    const spaceId = crypto.randomUUID();
    const call = async (method, tail, { token, body, headers = {}, raw } = {}) => {
      const init = { method, headers: { ...headers } };
      if (raw !== undefined) init.body = raw;
      else if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
      if (token) init.headers.authorization = `Bearer ${token}`;
      return parse(await r2Space.fetch(new Request(`https://internal/space/${spaceId}${tail}`, init)));
    };
    const created = await call('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000, name: 'r2 cleanup proof' } });
    const token = created.body?.token;
    check('R2-backed space create succeeds for cleanup tests', created.status === 200 && typeof token === 'string');

    const exactInit = await call('POST', '/items/file/init', { token, body: { name: 'exact.bin', mime: 'application/octet-stream', size: 8 } });
    const exactId = exactInit.body?.itemId;
    const exactKey = `spaces/${spaceId}/${exactId}/object`;
    const mismatch = await call('PUT', `/items/file/direct?itemId=${exactId}`, {
      token, raw: new Uint8Array(7), headers: { 'content-type': 'application/octet-stream' },
    });
    check('an R2 direct upload whose stored length differs from its reservation is deleted',
      exactInit.status === 200 && mismatch.status === 502 && !objects.has(exactKey)
      && !ctx.storage.map.has('item:' + exactId) && ctx.storage.map.has('pending:' + exactId),
      `init ${exactInit.status}, put ${mismatch.status}`);
    const exact = await call('PUT', `/items/file/direct?itemId=${exactId}`, {
      token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    check('an exact-length retry still publishes the R2-backed file',
      exact.status === 200 && objects.get(exactKey)?.size === 8 && ctx.storage.map.has('item:' + exactId),
      `put ${exact.status}`);

    const overlongInit = await call('POST', '/items/file/init', { token, body: { name: 'overlong.bin', mime: 'application/octet-stream', size: 8 } });
    const overlongId = overlongInit.body?.itemId;
    const overlongKey = `spaces/${spaceId}/${overlongId}/object`;
    const overlong = await call('PUT', `/items/file/direct?itemId=${overlongId}`, {
      token, raw: new Uint8Array(16), headers: { 'content-type': 'application/octet-stream' },
    });
    check('an R2 direct stream is cut at its declared byte length before an object can publish',
      overlongInit.status === 200 && overlong.status === 502 && !objects.has(overlongKey)
      && !ctx.storage.map.has('item:' + overlongId),
      `init ${overlongInit.status}, put ${overlong.status}`);

    const pendingInit = await call('POST', '/items/file/init', { token, body: { name: 'pending.bin', mime: 'application/octet-stream', size: 32 } });
    const pendingId = pendingInit.body?.itemId;
    const pendingKey = `spaces/${spaceId}/${pendingId}/object`;
    const multipartInit = await call('POST', '/items/file/init', {
      token, body: { name: 'large.bin', mime: 'application/octet-stream', size: DIRECT_UPLOAD_MAX + 1 },
    });
    const multipartId = multipartInit.body?.itemId;
    const multipartKey = `spaces/${spaceId}/${multipartId}/object`;
    const partSize = Number(multipartInit.body?.partSize ?? 0);
    const overlongPart = await call('PUT', `/items/file/part?itemId=${multipartId}&partNumber=1`, {
      token, raw: new Uint8Array(partSize + 1), headers: { 'content-type': 'application/octet-stream' },
    });
    const leaseAfterOverlong = ctx.storage.map.get('upload:' + multipartId);
    check('a multipart part stream is cut at the reserved slice for that part',
      partSize > 0 && overlongPart.status === 502 && leaseAfterOverlong?.parts?.[1] === undefined,
      `partSize ${partSize}, put ${overlongPart.status}`);
    const exactPart = await call('PUT', `/items/file/part?itemId=${multipartId}&partNumber=1`, {
      token, raw: new Uint8Array(partSize), headers: { 'content-type': 'application/octet-stream' },
    });
    check('an exact-length multipart part still streams successfully',
      exactPart.status === 200 && ctx.storage.map.get('upload:' + multipartId)?.parts?.[1],
      `put ${exactPart.status}`);

    // A multipart object whose real completed length does not match the
    // reservation must not become an unnamed orphan: complete() creates the
    // object before the Worker can compare sizes, so the mismatch path has to
    // delete that object before releasing the lease.
    const mismatchInit = await call('POST', '/items/file/init', {
      token, body: { name: 'mismatch.bin', mime: 'application/octet-stream', size: DIRECT_UPLOAD_MAX + 1 },
    });
    const mismatchId = mismatchInit.body?.itemId;
    const mismatchKey = `spaces/${spaceId}/${mismatchId}/object`;
    const mismatchLease = ctx.storage.map.get('upload:' + mismatchId);
    const expectedParts = Math.ceil((mismatchLease?.size ?? 1) / (mismatchLease?.partSize ?? 1));
    for (let n = 1; n <= expectedParts; n++) mismatchLease.parts[n] = 'fake-etag';
    ctx.storage.map.set('upload:' + mismatchId, mismatchLease);
    const mismatchComplete = await call('POST', '/items/file/complete', {
      token, body: { itemId: mismatchId, parts: Array.from({ length: expectedParts }, (_, i) => ({ partNumber: i + 1, etag: 'fake-etag' })) },
    });
    check('a multipart size mismatch deletes the completed object before releasing its lease',
      mismatchInit.status === 200 && mismatchComplete.status === 502
      && !ctx.storage.map.has('upload:' + mismatchId) && !objects.has(mismatchKey),
      `init ${mismatchInit.status}, complete ${mismatchComplete.status}`);

    // The crash-shaped state being proved: a completed object exists even
    // though the lease is still present and no READY item was ever published.
    objects.set(multipartKey, { size: 1 });
    // Prefix cleanup is the backstop for the narrower race where an object
    // appears after every row that named it has disappeared. Cross one list
    // page with metadata-only fake objects so the cursor loop is proved too.
    for (let i = 0; i < 1001; i++) {
      objects.set(`spaces/${spaceId}/orphan-${String(i).padStart(4, '0')}`, { size: 1 });
    }
    const spaceState = ctx.storage.map.get('space');
    spaceState.state = 'EXPIRED';
    ctx.storage.map.set('space', spaceState);
    await r2Space.alarm();
    const deleted = new Set(deletedKeys);
    const multipartAborted = [...mpus.values()].some((mpu) => mpu.key === multipartKey && mpu.aborted);
    check('terminal space cleanup aborts multipart leases and names every direct, pending and completed R2 object',
      pendingInit.status === 200 && multipartInit.status === 200 && multipartInit.body?.mode === 'multipart'
      && multipartAborted && deleted.has(exactKey) && deleted.has(pendingKey) && deleted.has(multipartKey)
      && deleted.has(`spaces/${spaceId}/orphan-0000`) && deleted.has(`spaces/${spaceId}/orphan-1000`)
      && objects.size === 0,
      `pending ${pendingInit.status}, multipart ${multipartInit.status}/${multipartInit.body?.mode}, aborted ${multipartAborted}`);
    check('terminal space cleanup removes all Durable Object rows after object cleanup',
      ctx.storage.map.size === 0,
      `keys ${ctx.storage.map.size}`);
  }

  // ── Bounded body reader cancels instead of buffering an attack ───────────
  {
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(4096));
      },
      cancel() { cancelled = true; },
    });
    const fakeRequest = { headers: new Headers(), body: stream };
    const result = await readBodyCapped(fakeRequest, 4096);
    check('bounded body reads cancel at the first byte past the cap',
      result.ok === false && result.reason === 'too_large' && cancelled === true && pulls <= 3,
      `pulls ${pulls}, cancelled ${cancelled}`);
  }

  // ── Circle owner aggregate budget and idle cleanup ───────────────────────
  async function newDevice() {
    const sign = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const ecdh = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const spki = await crypto.subtle.exportKey('spki', sign.publicKey);
    return {
      deviceId: b64(await crypto.subtle.digest('SHA-256', spki)).replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase(),
      signPub: b64(spki),
      ecdhPub: b64(await crypto.subtle.exportKey('spki', ecdh.publicKey)),
      privateKey: sign.privateKey,
    };
  }
  async function signRequest(device, circleId, method, tail, body) {
    const raw = body instanceof Uint8Array ? body : enc.encode(body ?? '');
    const time = Date.now();
    const nonce = b64(crypto.getRandomValues(new Uint8Array(12)));
    const digest = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw))).toString('hex');
    const msg = `${method}\n/circle/${circleId}${tail}\n${digest}\n${time}\n${nonce}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.privateKey, enc.encode(msg));
    return {
      'x-st-device': device.deviceId, 'x-st-time': String(time), 'x-st-nonce': nonce,
      'x-st-sig': b64(sig), 'content-type': 'application/json',
    };
  }
  async function createCircle(device) {
    const id = crypto.randomUUID();
    const ctx = new FakeCtx();
    const circle = new Circle(ctx, env);
    const body = JSON.stringify({ deviceId: device.deviceId, signPub: device.signPub, ecdhPub: device.ecdhPub });
    const res = await circle.fetch(new Request(`https://internal/circle/${id}/create`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    }));
    return { id, ctx, circle, created: res };
  }
  async function ownerReserve(ownerKey, circleId, bytes, baselineBytes = 0) {
    return parse(await registry.fetch(new Request('https://internal/circle-owner/reserve', {
      method: 'POST', body: JSON.stringify({ ownerKey, circleId, bytes, baselineBytes }),
    })));
  }
  async function ownerRelease(ownerKey, circleId, bytes) {
    return parse(await registry.fetch(new Request('https://internal/circle-owner/release', {
      method: 'POST', body: JSON.stringify({ ownerKey, circleId, bytes }),
    })));
  }
  async function putChunk(circle, circleId, device, itemId, bytes) {
    const headers = {
      ...(await signRequest(device, circleId, 'PUT', `/item/${itemId}/chunk/0`, bytes)),
      'content-type': 'application/octet-stream',
      'x-st-chunks': '1', 'x-st-epoch': '1', 'x-st-size': String(bytes.byteLength),
    };
    return parse(await circle.fetch(new Request(`https://internal/circle/${circleId}/item/${itemId}/chunk/0`, {
      method: 'PUT', headers, body: bytes,
    })));
  }

  {
    // A legacy circle can already occupy bytes when the ledger first sees it.
    // Even if its next write is refused, the pre-existing bytes must stay
    // counted; a refusal must not make occupied storage invisible.
    const legacyOwner = 'legacy-owner-' + crypto.randomUUID();
    const legacyCircle = crypto.randomUUID();
    const refused = await ownerReserve(legacyOwner, legacyCircle, 1, bytesPerOwner);
    const legacyKey = 'circle-owner:' + await sha256Hex(legacyOwner);
    const adopted = registryCtx.storage.map.get(legacyKey);
    check('a refused first write still adopts legacy circle bytes in the owner ledger',
      refused.status === 413 && adopted?.totalBytes === bytesPerOwner && adopted?.circles?.[legacyCircle] === bytesPerOwner,
      `status ${refused.status}, total ${adopted?.totalBytes}`);
    await ownerRelease(legacyOwner, legacyCircle, bytesPerOwner);
  }

  {
    const owner = await newDevice();
    const first = await createCircle(owner);
    check('owner-key circle creation succeeds for aggregate budget tests', first.created.status === 200);

    const fillerCircle = crypto.randomUUID();
    const fill = await ownerReserve(owner.signPub, fillerCircle, bytesPerOwner - 16);
    const itemId = crypto.randomUUID();
    const sealed = crypto.getRandomValues(new Uint8Array(32));
    const denied = await putChunk(first.circle, first.id, owner, itemId, sealed);
    check('owner aggregate quota is enforced inside the real Circle chunk path',
      fill.status === 200 && denied.status === 413 && denied.body?.error === 'OWNER_FULL',
      `fill ${fill.status}, put ${denied.status}/${denied.body?.error}`);
    check('a denied owner-quota chunk stores neither ciphertext nor item metadata',
      ![...first.ctx.storage.map.keys()].some((key) => key.startsWith(`chunk:${itemId}:`) || key === `item:${itemId}`));

    const unfill = await ownerRelease(owner.signPub, fillerCircle, bytesPerOwner - 16);
    const accepted = await putChunk(first.circle, first.id, owner, itemId, sealed);
    check('releasing owner budget lets the same sealed chunk through',
      unfill.status === 200 && accepted.status === 200,
      `release ${unfill.status}, put ${accepted.status}`);
    const ownerKey = 'circle-owner:' + await sha256Hex(owner.signPub);
    const ledgerAfterPut = registryCtx.storage.map.get(ownerKey);
    check('the ledger attributes stored bytes to the owning circle',
      ledgerAfterPut?.totalBytes === sealed.byteLength && ledgerAfterPut?.circles?.[first.id] === sealed.byteLength,
      JSON.stringify(ledgerAfterPut));

    // Exhaust the remaining owner budget through a second byte-bearing circle,
    // then prove that a third circle is denied even though each individual
    // circle is far below its per-circle ceiling.
    const secondCircleId = crypto.randomUUID();
    const secondFill = await ownerReserve(owner.signPub, secondCircleId, bytesPerOwner - sealed.byteLength);
    const third = await createCircle(owner);
    const thirdItem = crypto.randomUUID();
    const thirdDenied = await putChunk(third.circle, third.id, owner, thirdItem, new Uint8Array(1));
    check('one owner cannot multiply the budget across parallel circles',
      secondFill.status === 200 && third.created.status === 200 && thirdDenied.status === 413 && thirdDenied.body?.error === 'OWNER_FULL',
      `fill ${secondFill.status}, third ${thirdDenied.status}/${thirdDenied.body?.error}`);

    const deleted = await parse(await first.circle.fetch(new Request(`https://internal/circle/${first.id}/item/${itemId}`, {
      method: 'DELETE', headers: await signRequest(owner, first.id, 'DELETE', `/item/${itemId}`, ''),
    })));
    const ledgerAfterDelete = registryCtx.storage.map.get(ownerKey);
    check('deleting the real circle item releases exactly its owner bytes',
      deleted.status === 200 && ledgerAfterDelete?.totalBytes === bytesPerOwner - sealed.byteLength
      && ledgerAfterDelete?.circles?.[first.id] === undefined,
      `total ${ledgerAfterDelete?.totalBytes}`);
    await ownerRelease(owner.signPub, secondCircleId, bytesPerOwner - sealed.byteLength);

    // A chunk write that observed an item before a delete/expire race must
    // not recreate that item behind the delete. The harness simulates the
    // serialization point directly: the delete wins inside storage just
    // before the already-started write transaction runs.
    const raceOwner = await newDevice();
    const race = await createCircle(raceOwner);
    const raceItem = crypto.randomUUID();
    const raceFirst = await putChunk(race.circle, race.id, raceOwner, raceItem, new Uint8Array(16));
    const originalRaceTransaction = race.ctx.storage.transaction.bind(race.ctx.storage);
    let interceptRaceWrite = true;
    race.ctx.storage.transaction = async (fn) => {
      if (interceptRaceWrite) {
        interceptRaceWrite = false;
        race.ctx.storage.map.delete(`item:${raceItem}`);
        race.ctx.storage.map.delete(`chunk:${raceItem}:0`);
      }
      return originalRaceTransaction(fn);
    };
    const racedWrite = await putChunk(race.circle, race.id, raceOwner, raceItem, new Uint8Array(32));
    race.ctx.storage.transaction = originalRaceTransaction;
    check('a chunk write racing item deletion cannot resurrect the item',
      raceFirst.status === 200 && racedWrite.status === 404 && racedWrite.body?.error === 'NO_ITEM'
      && !race.ctx.storage.map.has(`item:${raceItem}`) && !race.ctx.storage.map.has(`chunk:${raceItem}:0`),
      `first ${raceFirst.status}, raced ${racedWrite.status}/${racedWrite.body?.error}`);
    await ownerRelease(raceOwner.signPub, race.id, 16);

    // Circle item deletion must also page chunk keys. Twenty tiny synthetic
    // chunks cross the 16-row storage page without making this proof heavy.
    const pagedItem = crypto.randomUUID();
    for (let i = 0; i < 20; i++) first.ctx.storage.map.set(`chunk:${pagedItem}:${i}`, new Uint8Array([i]).buffer);
    first.ctx.storage.map.set(`item:${pagedItem}`, {
      itemId: pagedItem, fromDevice: owner.deviceId, epoch: 1, size: 20, chunks: 20,
      createdAt: Date.now(), expiresAt: Date.now() + 60_000, acks: [],
      stored: Array.from({ length: 20 }, (_, i) => i),
      sizes: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i, 1])), bytes: 20,
    });
    const firstMeta = first.ctx.storage.map.get('meta');
    first.ctx.storage.map.set('meta', { ...firstMeta, items: firstMeta.items + 1, bytes: (firstMeta.bytes ?? 0) + 20 });
    const pagedCircleDelete = await parse(await first.circle.fetch(new Request(`https://internal/circle/${first.id}/item/${pagedItem}`, {
      method: 'DELETE', headers: await signRequest(owner, first.id, 'DELETE', `/item/${pagedItem}`, ''),
    })));
    check('circle item deletion paginates beyond the first chunk page',
      pagedCircleDelete.status === 200
      && ![...first.ctx.storage.map.keys()].some((key) => key.startsWith(`chunk:${pagedItem}:`)),
      `status ${pagedCircleDelete.status}`);

    // Idle deletion through the real alarm must erase rows and return any owner
    // bytes still attributed to that abandoned circle.
    const idleOwner = await newDevice();
    const idle = await createCircle(idleOwner);
    const idleItem = crypto.randomUUID();
    const idleBytes = crypto.getRandomValues(new Uint8Array(48));
    const idlePut = await putChunk(idle.circle, idle.id, idleOwner, idleItem, idleBytes);
    idle.ctx.storage.map.set('lastActive', Date.now() - idleMs - 1000);
    await idle.circle.alarm();
    const idleLedgerKey = 'circle-owner:' + await sha256Hex(idleOwner.signPub);
    check('the circle alarm deletes an idle mailbox and releases its owner budget',
      idlePut.status === 200 && idle.ctx.storage.map.size === 0 && idle.ctx.storage.alarm === null
      && registryCtx.storage.map.get(idleLedgerKey) === undefined,
      `keys ${idle.ctx.storage.map.size}, ledger ${registryCtx.storage.map.get(idleLedgerKey) === undefined ? 'gone' : 'present'}`);

    const active = await createCircle(owner);
    active.ctx.storage.map.set('lastActive', Date.now() - idleMs + 60_000);
    await active.circle.alarm();
    check('the idle sweep does not delete a circle inside its activity window',
      active.ctx.storage.map.has('meta') && active.ctx.storage.alarm !== null);

    const orphan = await createCircle(owner);
    const orphanItem = crypto.randomUUID();
    for (let i = 0; i < 20; i++) orphan.ctx.storage.map.set(`chunk:${orphanItem}:${i}`, new Uint8Array([i]).buffer);
    orphan.ctx.storage.map.set('lastActive', Date.now());
    await orphan.circle.alarm();
    check('the circle alarm paginates orphan-chunk cleanup beyond the first page',
      ![...orphan.ctx.storage.map.keys()].some((key) => key.startsWith(`chunk:${orphanItem}:`)),
      `left ${[...orphan.ctx.storage.map.keys()].filter((key) => key.startsWith(`chunk:${orphanItem}:`)).length}`);

    // The loophole this ordering closes: a legacy circle already holds bytes
    // in one item, while the first post-upgrade write creates a NEW item. The
    // whole mailbox must be measured before that write reaches the owner
    // ledger, or the sibling bytes would remain outside both byte budgets.
    const firstWriteOwner = await newDevice();
    const firstWriteCircle = await createCircle(firstWriteOwner);
    firstWriteCircle.ctx.storage.map.delete('acct:v');
    const siblingItem = crypto.randomUUID();
    for (let i = 0; i < 7; i++) firstWriteCircle.ctx.storage.map.set(`chunk:${siblingItem}:${i}`, new Uint8Array([i]).buffer);
    firstWriteCircle.ctx.storage.map.set(`item:${siblingItem}`, {
      itemId: siblingItem, fromDevice: firstWriteOwner.deviceId, epoch: 1, size: 7, chunks: 7,
      createdAt: Date.now(), expiresAt: Date.now() + 60_000, acks: [],
    });
    const firstWriteMeta = firstWriteCircle.ctx.storage.map.get('meta');
    firstWriteCircle.ctx.storage.map.set('meta', { ...firstWriteMeta, items: 1, bytes: 0 });
    const firstNewItem = crypto.randomUUID();
    const firstNewWrite = await putChunk(firstWriteCircle.circle, firstWriteCircle.id, firstWriteOwner, firstNewItem, new Uint8Array(5));
    const firstWriteLedger = registryCtx.storage.map.get('circle-owner:' + await sha256Hex(firstWriteOwner.signPub));
    check('the first new write to a legacy circle adopts every sibling byte before reserving',
      firstNewWrite.status === 200 && firstWriteCircle.ctx.storage.map.get('meta')?.bytes === 12
      && firstWriteCircle.ctx.storage.map.get('meta')?.items === 2
      && firstWriteLedger?.circles?.[firstWriteCircle.id] === 12 && firstWriteLedger?.totalBytes === 12,
      `status ${firstNewWrite.status}, meta ${firstWriteCircle.ctx.storage.map.get('meta')?.bytes}, ledger ${firstWriteLedger?.totalBytes}`);

    // A pre-accounting Circle item is measured from the chunks that actually
    // exist, across pages, and the migration is idempotent. The first later
    // replacement write then uses exact per-index deltas while the owner
    // ledger adopts both the migrated baseline and that delta.
    const legacyCircleOwner = await newDevice();
    const legacyCircleLive = await createCircle(legacyCircleOwner);
    legacyCircleLive.ctx.storage.map.delete('acct:v');
    const legacyItem = crypto.randomUUID();
    for (let i = 0; i < 20; i++) legacyCircleLive.ctx.storage.map.set(`chunk:${legacyItem}:${i}`, new Uint8Array([i]).buffer);
    legacyCircleLive.ctx.storage.map.set(`item:${legacyItem}`, {
      itemId: legacyItem, fromDevice: legacyCircleOwner.deviceId, epoch: 1, size: 20, chunks: 20,
      createdAt: Date.now(), expiresAt: Date.now() + 60_000, acks: [],
    });
    const legacyPreMeta = legacyCircleLive.ctx.storage.map.get('meta');
    legacyCircleLive.ctx.storage.map.set('meta', { ...legacyPreMeta, items: 1, bytes: 0 });
    const legacyList = async () => parse(await legacyCircleLive.circle.fetch(new Request(`https://internal/circle/${legacyCircleLive.id}/items`, {
      method: 'GET', headers: await signRequest(legacyCircleOwner, legacyCircleLive.id, 'GET', '/items', ''),
    })));
    const firstLegacyList = await legacyList();
    const migratedMeta = legacyCircleLive.ctx.storage.map.get('meta');
    const secondLegacyList = await legacyList();
    check('legacy circle items are measured from real chunks once and not double-counted',
      firstLegacyList.status === 200 && secondLegacyList.status === 200
      && migratedMeta?.bytes === 20 && legacyCircleLive.ctx.storage.map.get('meta')?.bytes === 20
      && firstLegacyList.body?.items?.[0]?.ready === true,
      `meta ${legacyCircleLive.ctx.storage.map.get('meta')?.bytes}`);
    const replacement = new Uint8Array(3);
    const replaced = await putChunk(legacyCircleLive.circle, legacyCircleLive.id, legacyCircleOwner, legacyItem, replacement);
    const legacyLedger = registryCtx.storage.map.get('circle-owner:' + await sha256Hex(legacyCircleOwner.signPub));
    check('the first write to a migrated legacy circle reserves only the replacement delta',
      replaced.status === 200 && legacyCircleLive.ctx.storage.map.get('meta')?.bytes === 22
      && legacyLedger?.circles?.[legacyCircleLive.id] === 22 && legacyLedger?.totalBytes === 22,
      `status ${replaced.status}, meta ${legacyCircleLive.ctx.storage.map.get('meta')?.bytes}, ledger ${legacyLedger?.circles?.[legacyCircleLive.id]}`);
  }

  // ── Static integration proofs for the small UI and fallback-server surfaces ─
  {
    const hop = readFileSync(path.join(root, 'src', 'components', 'hop', 'HopSheet.tsx'), 'utf8');
    check('HopSheet sanitizes incoming links before rendering anchors',
      hop.includes('sanitizeUrl') && hop.includes('lib/utils')
      && hop.includes('sanitizeUrl(e.text)')
      && !/href=\{e\.text\}/.test(hop));
    check('the URL sanitizer admits HTTP(S) and makes script or data URLs inert',
      sanitizeUrl('https://example.com/a') === 'https://example.com/a'
      && sanitizeUrl('http://example.com') !== null
      && sanitizeUrl('javascript:alert(1)') === null
      && sanitizeUrl('data:text/html,<script>alert(1)</script>') === null
      && sanitizeUrl('vbscript:msgbox(1)') === null);
    const server = readFileSync(path.join(root, 'server.ts'), 'utf8');
    check('Node fallback tracks per-connection frame and byte budgets',
      server.includes('SOCKET_TEXT_FRAMES_MAX') && server.includes('SOCKET_BINARY_FRAMES_MAX')
      && server.includes('SOCKET_TEXT_BYTES_MAX') && server.includes('SOCKET_BINARY_BYTES_MAX')
      && server.includes('allowJoinedSocketFrame(socket, abuseBucket, args)'));
    const index = readFileSync(path.join(root, 'worker', 'src', 'index.ts'), 'utf8');
    check('Worker entrypoint applies bounded reads to Circle and Registry-controlled bodies',
      index.includes('readBodyCapped') && index.includes('readJsonCapped') && index.includes('CIRCLE_LIMITS.bodyBytes') && index.includes('content-length'));
    const registrySource = readFileSync(path.join(root, 'worker', 'src', 'registry.ts'), 'utf8');
    check('unauthenticated Circle creation has a separate tight edge rate limit',
      index.includes("rateLimited(env, 'circle-create'") && registrySource.includes("'circle-create'"));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed}/${passed + failed} abuse-budget checks passed`);
if (failed) process.exit(1);
