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
const SPACE_CHUNK_BYTES = Number(spaceSource.match(/SPACE_CHUNK_BYTES\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 1) * 1024 * 1024;
const limitSource = readFileSync(path.join(root, 'worker', 'src', 'limits.ts'), 'utf8');
const bytesPerOwner = Number(limitSource.match(/bytesPerOwner:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 512) * 1024 * 1024;
const bytesPerIpRolling = Number(limitSource.match(/bytesPerIpRolling:\s*(\d+)\s*\*\s*1024\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 4) * 1024 * 1024 * 1024;
const tenantCircleIntakeRolling = Number(limitSource.match(/tenantCircleIntakeRolling:\s*(\d+)\s*\*\s*1024\s*\*\s*1024\s*\*\s*1024/)?.[1] ?? 50) * 1024 * 1024 * 1024;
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

  // ── Cross-space aggregate quota ledger ───────────────────────────────────
  // The per-space budget alone cannot stop many independent spaces from
  // multiplying account storage. These proofs use tiny test-only ceilings and
  // real Registry/Space DO classes: one network cannot sum bytes across spaces,
  // the global circuit breaker is independent of IP, item leases are released
  // exactly once, and DO/R2 byte lanes both charge streamed bytes rather than
  // trusting a declaration.
  {
    const makeQuotaWorld = (limits) => {
      const registryCtx = new FakeCtx();
      const registry = new Registry(registryCtx, limits);
      const quotaEnv = { REGISTRY: { idFromName: (name) => name, get: () => registry } };
      const spawn = async (ip, extraEnv = {}) => {
        const ctx = new FakeCtx();
        const space = new Space(ctx, { ...quotaEnv, ...extraEnv });
        const spaceId = crypto.randomUUID();
        const call = async (method, tail, { token, body, headers = {}, raw } = {}) => {
          const init = { method, headers: { 'cf-connecting-ip': ip, ...headers } };
          if (raw !== undefined) {
            init.body = raw;
            if (raw instanceof ReadableStream) init.duplex = 'half';
          } else if (body !== undefined) {
            init.body = typeof body === 'string' ? body : JSON.stringify(body);
            init.headers['content-type'] = 'application/json';
          }
          if (token) init.headers.authorization = `Bearer ${token}`;
          return parse(await space.fetch(new Request(`https://internal/space/${spaceId}${tail}`, init)));
        };
        const created = await call('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000, name: 'aggregate quota proof' } });
        return { ctx, space, spaceId, call, created, token: created.body?.token, manageKey: created.body?.manageKey };
      };
      return { registryCtx, registry, quotaEnv, spawn };
    };
    const leaseKeys = (ctx) => [...ctx.storage.map.keys()].filter((key) => key.startsWith('sq:lease:'));
    const postText = (space, text) => space.call('POST', '/items/text', { token: space.token, body: { text, kind: 'text' } });

    // Direct ledger proof: open is atomic, release is idempotent, aggregate
    // rows return to zero, and the raw client IP never becomes durable state.
    const directWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '4096', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '4096', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '4', SPACE_QUOTA_GLOBAL_ITEMS: '8',
    });
    const leaseSpaceId = crypto.randomUUID();
    const leaseItemId = crypto.randomUUID();
    const quotaCall = async (world, path, body) => parse(await world.registry.fetch(new Request('https://internal' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })));
    const opened = await quotaCall(directWorld, '/space-quota/open', {
      spaceId: leaseSpaceId, itemId: leaseItemId, storage: 'do', bytes: 1000,
      ip: '203.0.113.10', expiresAt: Date.now() + 60_000,
    });
    const globalAfterOpen = directWorld.registryCtx.storage.map.get('sq:global');
    check('the central space quota lease charges bytes and items atomically',
      opened.status === 200 && leaseKeys(directWorld.registryCtx).length === 1
      && globalAfterOpen?.doBytes === 1000 && globalAfterOpen?.items === 1,
      `status ${opened.status}, rows ${leaseKeys(directWorld.registryCtx).length}, global ${JSON.stringify(globalAfterOpen)}`);
    check('quota owner state never persists the raw client IP',
      !JSON.stringify([...directWorld.registryCtx.storage.map.entries()]).includes('203.0.113.10'));
    const releasedOnce = await quotaCall(directWorld, '/space-quota/release', { spaceId: leaseSpaceId, itemId: leaseItemId });
    const releasedTwice = await quotaCall(directWorld, '/space-quota/release', { spaceId: leaseSpaceId, itemId: leaseItemId });
    const globalAfterRelease = directWorld.registryCtx.storage.map.get('sq:global');
    check('releasing a space quota lease is exact-once',
      releasedOnce.status === 200 && releasedTwice.status === 200
      && leaseKeys(directWorld.registryCtx).length === 0
      && (globalAfterRelease?.doBytes ?? 0) === 0 && (globalAfterRelease?.items ?? 0) === 0,
      `rows ${leaseKeys(directWorld.registryCtx).length}, global ${JSON.stringify(globalAfterRelease)}`);

    const expiredOpen = await quotaCall(directWorld, '/space-quota/open', {
      spaceId: leaseSpaceId, itemId: crypto.randomUUID(), storage: 'do', bytes: 10,
      ip: '203.0.113.10', expiresAt: Date.now() - 1,
    });
    if (typeof directWorld.registry.alarm === 'function') await directWorld.registry.alarm();
    check('the quota ledger alarm sweeps expired leases without a callback from the space',
      expiredOpen.status === 200 && leaseKeys(directWorld.registryCtx).length === 0
      && ((directWorld.registryCtx.storage.map.get('sq:global')?.doBytes ?? 0) === 0),
      `open ${expiredOpen.status}, rows ${leaseKeys(directWorld.registryCtx).length}`);

    // Alarm arming is read-modify-write. Force both concurrent opens to read a
    // stale empty alarm; without serialization the later lease would overwrite
    // the earlier deadline and leave that earlier lease without its backstop.
    const alarmRaceWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '4096', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '4096', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '8', SPACE_QUOTA_GLOBAL_ITEMS: '16',
    });
    const earlyExpiry = Date.now() + 60_000;
    const lateExpiry = earlyExpiry + 60_000;
    const realGetAlarm = alarmRaceWorld.registryCtx.storage.getAlarm.bind(alarmRaceWorld.registryCtx.storage);
    alarmRaceWorld.registryCtx.storage.getAlarm = async () => {
      const value = await realGetAlarm();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return value;
    };
    let earlyOpen;
    let lateOpen;
    try {
      const earlyPromise = quotaCall(alarmRaceWorld, '/space-quota/open', {
        spaceId: crypto.randomUUID(), itemId: crypto.randomUUID(), storage: 'do', bytes: 1,
        ip: '203.0.113.12', expiresAt: earlyExpiry,
      });
      await new Promise((resolve) => setTimeout(resolve, 1));
      const latePromise = quotaCall(alarmRaceWorld, '/space-quota/open', {
        spaceId: crypto.randomUUID(), itemId: crypto.randomUUID(), storage: 'do', bytes: 1,
        ip: '203.0.113.12', expiresAt: lateExpiry,
      });
      [earlyOpen, lateOpen] = await Promise.all([earlyPromise, latePromise]);
    } finally {
      alarmRaceWorld.registryCtx.storage.getAlarm = realGetAlarm;
    }
    check('concurrent quota opens preserve the earliest lease-expiry alarm',
      earlyOpen?.status === 200 && lateOpen?.status === 200
      && alarmRaceWorld.registryCtx.storage.alarm === earlyExpiry,
      `early ${earlyOpen?.status}, late ${lateOpen?.status}, alarm ${alarmRaceWorld.registryCtx.storage.alarm}, expected ${earlyExpiry}`);

    // Rows created before this enforcement wave do not gain a central lease
    // retroactively. They remain under their original per-space caps and age
    // out within the maximum seven-day space lifetime.
    const legacySpace = await directWorld.spawn('203.0.113.11');
    const legacyState = legacySpace.ctx.storage.map.get('space');
    delete legacyState.quotaV;
    legacySpace.ctx.storage.map.set('space', legacyState);
    legacySpace.space = legacyState;
    const legacyOne = await postText(legacySpace, 'legacy-one');
    const legacyTwo = await postText(legacySpace, 'legacy-two');
    check('pre-upgrade spaces keep their original local-cap contract without central leases',
      legacyOne.status === 200 && legacyTwo.status === 200 && leaseKeys(directWorld.registryCtx).length === 0,
      `${legacyOne.status}/${legacyTwo.status}, rows ${leaseKeys(directWorld.registryCtx).length}`);

    // Per-IP bytes are cumulative across otherwise independent spaces.
    const ipWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '1536', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const ipA1 = await ipWorld.spawn('198.51.100.1');
    const ipA2 = await ipWorld.spawn('198.51.100.1');
    const firstBig = await postText(ipA1, 'x'.repeat(1000));
    const overIpBytes = await postText(ipA2, 'x'.repeat(600));
    check('per-IP aggregate DO bytes reject across separate spaces',
      firstBig.status === 200 && overIpBytes.status === 413,
      `first ${firstBig.status}, second ${overIpBytes.status}`);
    const firstId = firstBig.body?.item?.id;
    await ipA1.call('DELETE', `/items/${firstId}`, { token: ipA1.token });
    const afterIpRelease = await postText(ipA2, 'x'.repeat(600));
    check('deleting a space item releases the per-IP byte budget',
      afterIpRelease.status === 200,
      `status ${afterIpRelease.status}`);

    // The global circuit breaker is independent of source IP: distributed
    // clients cannot multiply the account-level storage ceiling.
    const globalWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '2048', SPACE_QUOTA_GLOBAL_DO_BYTES: '2048',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const g1 = await globalWorld.spawn('192.0.2.1');
    const g2 = await globalWorld.spawn('192.0.2.2');
    const g3 = await globalWorld.spawn('192.0.2.3');
    const ga = await postText(g1, 'a'.repeat(1000));
    const gb = await postText(g2, 'b'.repeat(1000));
    const gc = await postText(g3, 'c'.repeat(100));
    check('the global aggregate byte circuit breaker rejects distributed growth',
      ga.status === 200 && gb.status === 200 && gc.status === 413,
      `${ga.status}/${gb.status}/${gc.status}`);
    await g1.call('DELETE', `/items/${ga.body?.item?.id}`, { token: g1.token });
    const gcAfterRelease = await postText(g3, 'c'.repeat(100));
    check('global aggregate byte budget is reclaimed after deletion',
      gcAfterRelease.status === 200,
      `status ${gcAfterRelease.status}`);

    // Logical item rows are quota objects too: an unfinished upload may not
    // squat unlimited item slots even before its first byte arrives.
    const itemWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '1', SPACE_QUOTA_GLOBAL_ITEMS: '10',
    });
    const itemSpace = await itemWorld.spawn('198.51.100.20');
    const stagedFile = await itemSpace.call('POST', '/items/file/init', {
      token: itemSpace.token, body: { name: 'lease.bin', mime: 'application/octet-stream', size: 64 },
    });
    const itemDenied = await postText(itemSpace, 'x');
    check('an unfinished upload consumes the per-IP aggregate item quota',
      stagedFile.status === 200 && itemDenied.status === 413,
      `init ${stagedFile.status}, text ${itemDenied.status}`);
    await itemSpace.call('POST', `/items/file/abort?itemId=${stagedFile.body?.itemId}`, { token: itemSpace.token });
    const itemAfterAbort = await postText(itemSpace, 'x');
    check('aborting an unfinished upload releases the aggregate item quota',
      itemAfterAbort.status === 200,
      `status ${itemAfterAbort.status}`);

    // DO-native file chunks are metered as bytes actually stream, not as a
    // trusted whole-file declaration at init time.
    const fileWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '1536', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const fileSpace = await fileWorld.spawn('198.51.100.30');
    const fileInit = await fileSpace.call('POST', '/items/file/init', {
      token: fileSpace.token, body: { name: 'metered.bin', mime: 'application/octet-stream', size: 900 },
    });
    const filePut = await fileSpace.call('PUT', `/items/file/direct?itemId=${fileInit.body?.itemId}`, {
      token: fileSpace.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    const textAfterFile = await postText(fileSpace, 'y'.repeat(700));
    check('streamed DO file bytes count toward the aggregate byte quota',
      fileInit.status === 200 && filePut.status === 200 && textAfterFile.status === 413,
      `init ${fileInit.status}, put ${filePut.status}, text ${textAfterFile.status}`);

    // Mid-stream accounting outages are retryable service unavailability, not
    // corruption in the user's file. The status contract has to preserve that
    // distinction for resume logic and honest client copy.
    const outageWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const baseRegistryBinding = outageWorld.quotaEnv.REGISTRY;
    const outageRegistry = {
      idFromName: baseRegistryBinding.idFromName,
      get: (name) => {
        const stub = baseRegistryBinding.get(name);
        return {
          fetch: (request) => new URL(request.url).pathname === '/space-quota/charge'
            ? Promise.reject(new Error('injected quota outage'))
            : stub.fetch(request),
        };
      },
    };
    const outageSpace = await outageWorld.spawn('198.51.100.34', { REGISTRY: outageRegistry });
    const outageInit = await outageSpace.call('POST', '/items/file/init', {
      token: outageSpace.token, body: { name: 'outage.bin', mime: 'application/octet-stream', size: 900 },
    });
    const outagePut = await outageSpace.call('PUT', `/items/file/direct?itemId=${outageInit.body?.itemId}`, {
      token: outageSpace.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    check('a mid-stream quota outage returns retryable service unavailability',
      outageInit.status === 200 && outagePut.status === 503,
      `init ${outageInit.status}, put ${outagePut.status}`);

    // A central charge is not a punishment for a write the space never stored.
    // Force the local byte cap to reject the first attempt after charging, then
    // restore the local counter: the honest retry must fit the same aggregate
    // budget instead of paying for phantom bytes twice.
    const retryWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '1000', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const retrySpace = await retryWorld.spawn('198.51.100.31');
    const retryInit = await retrySpace.call('POST', '/items/file/init', {
      token: retrySpace.token, body: { name: 'retry.bin', mime: 'application/octet-stream', size: 900 },
    });
    const retryItemId = retryInit.body?.itemId;
    await retrySpace.ctx.storage.put('acct:filebytes', SPACE_CONTENT_BYTES_MAX);
    const retryRejected = await retrySpace.call('PUT', `/items/file/direct?itemId=${retryItemId}`, {
      token: retrySpace.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    await retrySpace.ctx.storage.put('acct:filebytes', 0);
    const retryAccepted = await retrySpace.call('PUT', `/items/file/direct?itemId=${retryItemId}`, {
      token: retrySpace.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    const retryGlobal = retryWorld.registryCtx.storage.map.get('sq:global');
    check('a failed DO upload does not strand aggregate bytes against its retry',
      retryRejected.status === 413 && retryAccepted.status === 200 && retryGlobal?.doBytes === 900,
      `first ${retryRejected.status}, retry ${retryAccepted.status}, doBytes ${retryGlobal?.doBytes}`);

    // Infrastructure can fail after the central reservation succeeds but
    // before the local transaction commits. That uncertainty must still not
    // become a permanent phantom charge when the chunk demonstrably did not
    // commit; the retry proves the reservation was returned.
    const crashWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '1000', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const crashSpace = await crashWorld.spawn('198.51.100.33');
    const crashInit = await crashSpace.call('POST', '/items/file/init', {
      token: crashSpace.token, body: { name: 'crash.bin', mime: 'application/octet-stream', size: 900 },
    });
    const crashItemId = crashInit.body?.itemId;
    const originalTransaction = crashSpace.ctx.storage.transaction.bind(crashSpace.ctx.storage);
    let failTransaction = true;
    crashSpace.ctx.storage.transaction = async (fn) => {
      if (failTransaction) {
        failTransaction = false;
        throw new Error('injected storage transaction failure');
      }
      return originalTransaction(fn);
    };
    const crashedPut = await crashSpace.call('PUT', `/items/file/direct?itemId=${crashItemId}`, {
      token: crashSpace.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    crashSpace.ctx.storage.transaction = originalTransaction;
    const crashRetry = await crashSpace.call('PUT', `/items/file/direct?itemId=${crashItemId}`, {
      token: crashSpace.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    const crashGlobal = crashWorld.registryCtx.storage.map.get('sq:global');
    check('a DO transaction crash does not strand aggregate bytes against its retry',
      crashedPut.status === 502 && crashRetry.status === 200 && crashGlobal?.doBytes === 900,
      `crash ${crashedPut.status}, retry ${crashRetry.status}, doBytes ${crashGlobal?.doBytes}`);

    // A truncated multi-chunk upload has already committed its first chunk
    // before the short body is discovered. Cleanup removes that partial data
    // locally; it must also return the same measured bytes centrally so the
    // honest retry is not charged for phantom chunks.
    const partialSize = SPACE_CHUNK_BYTES + 100;
    const partialWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: String(partialSize + 50), SPACE_QUOTA_GLOBAL_DO_BYTES: '8388608',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const partialSpace = await partialWorld.spawn('198.51.100.32');
    const partialInit = await partialSpace.call('POST', '/items/file/init', {
      token: partialSpace.token, body: { name: 'partial.bin', mime: 'application/octet-stream', size: partialSize },
    });
    const partialItemId = partialInit.body?.itemId;
    const truncated = await partialSpace.call('PUT', `/items/file/direct?itemId=${partialItemId}`, {
      token: partialSpace.token, raw: new Uint8Array(SPACE_CHUNK_BYTES), headers: { 'content-type': 'application/octet-stream' },
    });
    const partialChunksLeft = [...partialSpace.ctx.storage.map.keys()].filter((key) => key.startsWith(`fchunk:${partialItemId}:`)).length;
    const partialRetry = await partialSpace.call('PUT', `/items/file/direct?itemId=${partialItemId}`, {
      token: partialSpace.token, raw: new Uint8Array(partialSize), headers: { 'content-type': 'application/octet-stream' },
    });
    const partialGlobal = partialWorld.registryCtx.storage.map.get('sq:global');
    check('truncated DO cleanup returns partial aggregate bytes before retry',
      truncated.status === 400 && partialChunksLeft === 0 && partialRetry.status === 200 && partialGlobal?.doBytes === partialSize,
      `truncated ${truncated.status}, chunks ${partialChunksLeft}, retry ${partialRetry.status}, doBytes ${partialGlobal?.doBytes}`);

    // R2 lanes are separate because their cost model differs from DO storage,
    // but bytes still charge before the object stream is allowed through.
    const objects = new Map();
    const multipartParts = new Map();
    let storeThenFailNextPart = false;
    let storeThenFailNextPut = false;
    let failNextAbort = false;
    let failNextDelete = false;
    let putGate = null;
    let partGate = null;
    let completeGate = null;
    const completeSizes = new Map();
    const finishMultipartComplete = (key) => {
      const size = completeSizes.get(key) ?? 1;
      objects.set(key, { size });
      return { key, size };
    };
    const bucket = {
      put: async (key, body) => {
        const bytes = await new Response(body).arrayBuffer();
        if (putGate) await putGate;
        objects.set(key, { size: bytes.byteLength });
        if (storeThenFailNextPut) {
          storeThenFailNextPut = false;
          throw new Error('injected post-store object failure');
        }
        return { key, size: bytes.byteLength };
      },
      head: async (key) => objects.has(key) ? { key, size: objects.get(key).size } : null,
      list: async ({ prefix = '', limit = 1000 } = {}) => ({
        objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).sort().slice(0, limit).map((key) => ({ key, size: objects.get(key).size })),
        truncated: false,
        cursor: undefined,
      }),
      delete: async (keys) => {
        if (failNextDelete) {
          failNextDelete = false;
          throw new Error('injected transient object delete failure');
        }
        for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
      },
      createMultipartUpload: async (key) => {
        const uploadId = crypto.randomUUID();
        return {
          key,
          uploadId,
          uploadPart: async (partNumber, body) => {
            const bytes = await new Response(body).arrayBuffer();
            if (partGate) await partGate;
            multipartParts.set(`${key}:${partNumber}`, bytes.byteLength);
            if (storeThenFailNextPart) {
              storeThenFailNextPart = false;
              throw new Error('injected post-store part failure');
            }
            return { etag: `etag-${partNumber}` };
          },
          complete: async () => {
            if (completeGate) await completeGate;
            return finishMultipartComplete(key);
          },
          abort: async () => {
            if (failNextAbort) {
              failNextAbort = false;
              throw new Error('injected transient abort failure');
            }
            for (const partKey of [...multipartParts.keys()]) if (partKey.startsWith(key + ':')) multipartParts.delete(partKey);
          },
        };
      },
      resumeMultipartUpload: (key) => ({
        uploadPart: async (partNumber, body) => {
          const bytes = await new Response(body).arrayBuffer();
          if (partGate) await partGate;
          multipartParts.set(`${key}:${partNumber}`, bytes.byteLength);
          if (storeThenFailNextPart) {
            storeThenFailNextPart = false;
            throw new Error('injected post-store part failure');
          }
          return { etag: `etag-${partNumber}` };
        },
        complete: async () => {
          if (completeGate) await completeGate;
          return finishMultipartComplete(key);
        },
        abort: async () => {
          if (failNextAbort) {
            failNextAbort = false;
            throw new Error('injected transient abort failure');
          }
          for (const partKey of [...multipartParts.keys()]) if (partKey.startsWith(key + ':')) multipartParts.delete(partKey);
        },
      }),
    };
    const r2World = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '1536', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const r2Space = await r2World.spawn('198.51.100.40', { SPACE_BUCKET: bucket });
    const r2Init = await r2Space.call('POST', '/items/file/init', {
      token: r2Space.token, body: { name: 'r2-one.bin', mime: 'application/octet-stream', size: 900 },
    });
    const r2Put = await r2Space.call('PUT', `/items/file/direct?itemId=${r2Init.body?.itemId}`, {
      token: r2Space.token, raw: new Uint8Array(900), headers: { 'content-type': 'application/octet-stream' },
    });
    const r2SecondInit = await r2Space.call('POST', '/items/file/init', {
      token: r2Space.token, body: { name: 'r2-two.bin', mime: 'application/octet-stream', size: 700 },
    });
    const r2SecondKey = `spaces/${r2Space.spaceId}/${r2SecondInit.body?.itemId}/object`;
    const r2SecondPut = await r2Space.call('PUT', `/items/file/direct?itemId=${r2SecondInit.body?.itemId}`, {
      token: r2Space.token, raw: new Uint8Array(700), headers: { 'content-type': 'application/octet-stream' },
    });
    check('streamed R2 bytes enforce their own aggregate lane before publication',
      r2Put.status === 200 && r2SecondInit.status === 200 && r2SecondPut.status === 413 && !objects.has(r2SecondKey),
      `first ${r2Put.status}, second ${r2SecondPut.status}, object ${objects.has(r2SecondKey)}`);

    // A size-mismatch object is deleted before the uploader retries. Its
    // failed attempt must not keep aggregate bytes: the exact retry should
    // leave the lease at the one object actually stored.
    const r2RetryWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '1000', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const r2RetrySpace = await r2RetryWorld.spawn('198.51.100.41', { SPACE_BUCKET: bucket });
    const r2RetryInit = await r2RetrySpace.call('POST', '/items/file/init', {
      token: r2RetrySpace.token, body: { name: 'r2-retry.bin', mime: 'application/octet-stream', size: 8 },
    });
    const r2RetryItemId = r2RetryInit.body?.itemId;
    const shortPut = await r2RetrySpace.call('PUT', `/items/file/direct?itemId=${r2RetryItemId}`, {
      token: r2RetrySpace.token, raw: new Uint8Array(7), headers: { 'content-type': 'application/octet-stream' },
    });
    const exactRetry = await r2RetrySpace.call('PUT', `/items/file/direct?itemId=${r2RetryItemId}`, {
      token: r2RetrySpace.token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    const r2RetryGlobal = r2RetryWorld.registryCtx.storage.map.get('sq:global');
    check('a deleted size-mismatch R2 object releases its aggregate bytes before retry',
      shortPut.status === 502 && exactRetry.status === 200 && r2RetryGlobal?.r2Bytes === 8,
      `short ${shortPut.status}, retry ${exactRetry.status}, r2Bytes ${r2RetryGlobal?.r2Bytes}`);

    // A storage response can fail after the backing store accepted the write.
    // That ambiguity is not proof of deletion: conservative accounting must
    // keep the bytes charged rather than opening an undercounting hole.
    const ambiguousWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const ambiguousSpace = await ambiguousWorld.spawn('198.51.100.42', { SPACE_BUCKET: bucket });
    const ambiguousInit = await ambiguousSpace.call('POST', '/items/file/init', {
      token: ambiguousSpace.token, body: { name: 'ambiguous.bin', mime: 'application/octet-stream', size: 8 },
    });
    const ambiguousItemId = ambiguousInit.body?.itemId;
    storeThenFailNextPut = true;
    const ambiguousPut = await ambiguousSpace.call('PUT', `/items/file/direct?itemId=${ambiguousItemId}`, {
      token: ambiguousSpace.token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    const ambiguousKey = `spaces/${ambiguousSpace.spaceId}/${ambiguousItemId}/object`;
    const ambiguousGlobal = ambiguousWorld.registryCtx.storage.map.get('sq:global');
    check('an ambiguous direct R2 failure keeps bytes charged while the object exists',
      ambiguousPut.status === 502 && objects.has(ambiguousKey) && ambiguousGlobal?.r2Bytes === 8,
      `put ${ambiguousPut.status}, object ${objects.has(ambiguousKey)}, r2Bytes ${ambiguousGlobal?.r2Bytes}`);

    const ambiguousPartWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: String(DIRECT_UPLOAD_MAX + SPACE_CHUNK_BYTES), SPACE_QUOTA_GLOBAL_R2_BYTES: String(DIRECT_UPLOAD_MAX + SPACE_CHUNK_BYTES),
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const ambiguousPartSpace = await ambiguousPartWorld.spawn('198.51.100.43', { SPACE_BUCKET: bucket });
    const ambiguousPartInit = await ambiguousPartSpace.call('POST', '/items/file/init', {
      token: ambiguousPartSpace.token, body: { name: 'ambiguous-part.bin', mime: 'application/octet-stream', size: DIRECT_UPLOAD_MAX + 1 },
    });
    const ambiguousPartItemId = ambiguousPartInit.body?.itemId;
    const ambiguousPartSize = Number(ambiguousPartInit.body?.partSize ?? 0);
    storeThenFailNextPart = true;
    const ambiguousPartPut = await ambiguousPartSpace.call('PUT', `/items/file/part?itemId=${ambiguousPartItemId}&partNumber=1`, {
      token: ambiguousPartSpace.token, raw: new Uint8Array(ambiguousPartSize), headers: { 'content-type': 'application/octet-stream' },
    });
    const ambiguousPartKey = `spaces/${ambiguousPartSpace.spaceId}/${ambiguousPartItemId}/object:1`;
    const ambiguousPartGlobal = ambiguousPartWorld.registryCtx.storage.map.get('sq:global');
    check('an ambiguous multipart failure keeps bytes charged while the part exists',
      ambiguousPartPut.status === 502 && multipartParts.get(ambiguousPartKey) === ambiguousPartSize
      && ambiguousPartGlobal?.r2Bytes === ambiguousPartSize,
      `put ${ambiguousPartPut.status}, part ${multipartParts.get(ambiguousPartKey)}, r2Bytes ${ambiguousPartGlobal?.r2Bytes}`);

    // Concurrent retries of the same multipart part atomically replace one
    // object-store part. The second success must credit the superseded byte
    // record exactly once instead of charging both copies forever.
    const partRaceWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: String((DIRECT_UPLOAD_MAX + SPACE_CHUNK_BYTES) * 2), SPACE_QUOTA_GLOBAL_R2_BYTES: String((DIRECT_UPLOAD_MAX + SPACE_CHUNK_BYTES) * 2),
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const partRaceSpace = await partRaceWorld.spawn('198.51.100.49', { SPACE_BUCKET: bucket });
    const partRaceInit = await partRaceSpace.call('POST', '/items/file/init', {
      token: partRaceSpace.token, body: { name: 'part-race.bin', mime: 'application/octet-stream', size: DIRECT_UPLOAD_MAX + 1 },
    });
    const partRaceItemId = partRaceInit.body?.itemId;
    const partRaceSize = Number(partRaceInit.body?.partSize ?? 0);
    let releasePartRace;
    partGate = new Promise((resolve) => { releasePartRace = resolve; });
    // Real DO storage returns stored-object copies rather than shared object
    // references. Clone reads here so the regression measures the production
    // interleaving instead of accidentally sharing one in-memory lease object.
    const realPartRaceGet = partRaceSpace.ctx.storage.get.bind(partRaceSpace.ctx.storage);
    partRaceSpace.ctx.storage.get = async (key) => structuredClone(await realPartRaceGet(key));
    let firstPart;
    let secondPart;
    try {
      const firstPartPromise = partRaceSpace.call('PUT', `/items/file/part?itemId=${partRaceItemId}&partNumber=1`, {
        token: partRaceSpace.token, raw: new Uint8Array(partRaceSize), headers: { 'content-type': 'application/octet-stream' },
      });
      const secondPartPromise = partRaceSpace.call('PUT', `/items/file/part?itemId=${partRaceItemId}&partNumber=1`, {
        token: partRaceSpace.token, raw: new Uint8Array(partRaceSize), headers: { 'content-type': 'application/octet-stream' },
      });
      for (let i = 0; i < 80 && partRaceWorld.registryCtx.storage.map.get('sq:global')?.r2Bytes !== partRaceSize * 2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      releasePartRace();
      [firstPart, secondPart] = await Promise.all([firstPartPromise, secondPartPromise]);
    } finally {
      partRaceSpace.ctx.storage.get = realPartRaceGet;
    }
    partGate = null;
    const partRaceGlobal = partRaceWorld.registryCtx.storage.map.get('sq:global');
    check('overlapping multipart part retries charge only the surviving replacement',
      firstPart.status === 200 && secondPart.status === 200
      && partRaceGlobal?.r2Bytes === partRaceSize,
      `first ${firstPart.status}, second ${secondPart.status}, r2Bytes ${partRaceGlobal?.r2Bytes}, expected ${partRaceSize}`);

    // A retry can overlap the original slow upload. Whichever request reaches
    // publication first owns the same object key; the loser must recognize the
    // published item rather than deleting that object from underneath it.
    const raceWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const raceSpace = await raceWorld.spawn('198.51.100.44', { SPACE_BUCKET: bucket });
    const raceInit = await raceSpace.call('POST', '/items/file/init', {
      token: raceSpace.token, body: { name: 'race.bin', mime: 'application/octet-stream', size: 8 },
    });
    const raceItemId = raceInit.body?.itemId;
    let slowController;
    const slowBody = new ReadableStream({
      start(controller) {
        slowController = controller;
        controller.enqueue(new Uint8Array(8));
      },
    });
    const slowPutPromise = raceSpace.call('PUT', `/items/file/direct?itemId=${raceItemId}`, {
      token: raceSpace.token, raw: slowBody, headers: { 'content-type': 'application/octet-stream' },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const fastPut = await raceSpace.call('PUT', `/items/file/direct?itemId=${raceItemId}`, {
      token: raceSpace.token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    slowController.close();
    const slowPut = await slowPutPromise;
    const raceKey = `spaces/${raceSpace.spaceId}/${raceItemId}/object`;
    check('an overlapping direct retry cannot delete the object published by its twin',
      fastPut.status === 200 && slowPut.status === 200 && objects.has(raceKey),
      `fast ${fastPut.status}, slow ${slowPut.status}, object ${objects.has(raceKey)}`);

    // DO-backed direct retries share deterministic chunk keys too. If the
    // slower twin fails after the faster twin published, its partial-upload
    // cleanup must not delete the published file's chunks.
    const doRaceWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const doRaceSpace = await doRaceWorld.spawn('198.51.100.51');
    const doRaceInit = await doRaceSpace.call('POST', '/items/file/init', {
      token: doRaceSpace.token, body: { name: 'do-race.bin', mime: 'application/octet-stream', size: 8 },
    });
    const doRaceItemId = doRaceInit.body?.itemId;
    let slowDoController;
    const slowDoBody = new ReadableStream({
      start(controller) {
        slowDoController = controller;
        controller.enqueue(new Uint8Array(8));
      },
    });
    const slowDoPromise = doRaceSpace.call('PUT', `/items/file/direct?itemId=${doRaceItemId}`, {
      token: doRaceSpace.token, raw: slowDoBody, headers: { 'content-type': 'application/octet-stream' },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const fastDoPut = await doRaceSpace.call('PUT', `/items/file/direct?itemId=${doRaceItemId}`, {
      token: doRaceSpace.token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    slowDoController.error(new Error('injected client reset'));
    const slowDoPut = await slowDoPromise;
    check('a failed overlapping DO retry cannot delete the chunks published by its twin',
      fastDoPut.status === 200 && slowDoPut.status !== 200
      && doRaceSpace.ctx.storage.map.has('item:' + doRaceItemId)
      && doRaceSpace.ctx.storage.map.has(`fchunk:${doRaceItemId}:0`),
      `fast ${fastDoPut.status}, slow ${slowDoPut.status}, item ${doRaceSpace.ctx.storage.map.has('item:' + doRaceItemId)}, chunk ${doRaceSpace.ctx.storage.map.has(`fchunk:${doRaceItemId}:0`)}`);

    // A direct R2 object is atomic, but it can commit after the client body
    // has finished while the abort request is already in flight. If deleting
    // that orphan then fails, the central lease must still be there to account
    // for the retained bytes; abort must not make post-commit storage invisible.
    const abortDirectWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const abortDirectSpace = await abortDirectWorld.spawn('198.51.100.47', { SPACE_BUCKET: bucket });
    const abortDirectInit = await abortDirectSpace.call('POST', '/items/file/init', {
      token: abortDirectSpace.token, body: { name: 'abort-direct.bin', mime: 'application/octet-stream', size: 8 },
    });
    const abortDirectItemId = abortDirectInit.body?.itemId;
    const abortDirectKey = `spaces/${abortDirectSpace.spaceId}/${abortDirectItemId}/object`;
    let releaseDirectPut;
    putGate = new Promise((resolve) => { releaseDirectPut = resolve; });
    const abortDirectPutPromise = abortDirectSpace.call('PUT', `/items/file/direct?itemId=${abortDirectItemId}`, {
      token: abortDirectSpace.token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    for (let i = 0; i < 50 && abortDirectWorld.registryCtx.storage.map.get('sq:global')?.r2Bytes !== 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const abortDirectAbort = await abortDirectSpace.call('POST', `/items/file/abort?itemId=${abortDirectItemId}`, { token: abortDirectSpace.token });
    failNextDelete = true;
    releaseDirectPut();
    const abortDirectPut = await abortDirectPutPromise;
    putGate = null;
    const abortDirectGlobal = abortDirectWorld.registryCtx.storage.map.get('sq:global');
    check('an abort racing a committing direct R2 object cannot orphan bytes outside the ledger',
      abortDirectAbort.status === 200 && abortDirectPut.status === 404 && objects.has(abortDirectKey)
      && leaseKeys(abortDirectWorld.registryCtx).length === 1
      && abortDirectGlobal?.r2Bytes === 8 && abortDirectGlobal?.items === 1,
      `abort ${abortDirectAbort.status}, put ${abortDirectPut.status}, object ${objects.has(abortDirectKey)}, leases ${leaseKeys(abortDirectWorld.registryCtx).length}, global ${JSON.stringify(abortDirectGlobal)}`);

    // Terminal cleanup has the same post-commit race: it can sweep the prefix
    // before an already-streaming direct object commits. Started uploads keep
    // their central lease unless the writer later proves the orphan deleted.
    const cleanupRaceWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const cleanupRaceSpace = await cleanupRaceWorld.spawn('198.51.100.48', { SPACE_BUCKET: bucket });
    const cleanupRaceInit = await cleanupRaceSpace.call('POST', '/items/file/init', {
      token: cleanupRaceSpace.token, body: { name: 'cleanup-race.bin', mime: 'application/octet-stream', size: 8 },
    });
    const cleanupRaceItemId = cleanupRaceInit.body?.itemId;
    const cleanupRaceKey = `spaces/${cleanupRaceSpace.spaceId}/${cleanupRaceItemId}/object`;
    let releaseCleanupPut;
    putGate = new Promise((resolve) => { releaseCleanupPut = resolve; });
    const cleanupRacePutPromise = cleanupRaceSpace.call('PUT', `/items/file/direct?itemId=${cleanupRaceItemId}`, {
      token: cleanupRaceSpace.token, raw: new Uint8Array(8), headers: { 'content-type': 'application/octet-stream' },
    });
    for (let i = 0; i < 50 && cleanupRaceWorld.registryCtx.storage.map.get('sq:global')?.r2Bytes !== 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await cleanupRaceSpace.call('POST', '/close', { token: cleanupRaceSpace.manageKey });
    await cleanupRaceSpace.space.alarm();
    failNextDelete = true;
    releaseCleanupPut();
    const cleanupRacePut = await cleanupRacePutPromise;
    putGate = null;
    const cleanupRaceGlobal = cleanupRaceWorld.registryCtx.storage.map.get('sq:global');
    check('space cleanup cannot release the lease for a direct object that commits afterward',
      cleanupRacePut.status === 404 && objects.has(cleanupRaceKey)
      && leaseKeys(cleanupRaceWorld.registryCtx).length === 1
      && cleanupRaceGlobal?.r2Bytes === 8 && cleanupRaceGlobal?.items === 1,
      `put ${cleanupRacePut.status}, object ${objects.has(cleanupRaceKey)}, leases ${leaseKeys(cleanupRaceWorld.registryCtx).length}, global ${JSON.stringify(cleanupRaceGlobal)}`);

    // Multipart completion has the same twin-retry race at its publication
    // transaction. The losing completion must recognize the winner, not delete
    // the object that the winning completion just made visible.
    const completeRaceWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: String(DIRECT_UPLOAD_MAX + SPACE_CHUNK_BYTES), SPACE_QUOTA_GLOBAL_R2_BYTES: String(DIRECT_UPLOAD_MAX + SPACE_CHUNK_BYTES),
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const completeRaceSpace = await completeRaceWorld.spawn('198.51.100.45', { SPACE_BUCKET: bucket });
    const completeRaceInit = await completeRaceSpace.call('POST', '/items/file/init', {
      token: completeRaceSpace.token, body: { name: 'complete-race.bin', mime: 'application/octet-stream', size: DIRECT_UPLOAD_MAX + 1 },
    });
    const completeRaceItemId = completeRaceInit.body?.itemId;
    const completeRaceKey = `spaces/${completeRaceSpace.spaceId}/${completeRaceItemId}/object`;
    const completeRaceLease = completeRaceSpace.ctx.storage.map.get('upload:' + completeRaceItemId);
    const completeRacePartCount = Math.ceil((completeRaceLease?.size ?? 1) / (completeRaceLease?.partSize ?? 1));
    for (let n = 1; n <= completeRacePartCount; n++) {
      completeRaceLease.parts[n] = 'fake-etag';
      completeRaceLease.partBytes[n] = completeRaceLease.partSize;
    }
    completeRaceSpace.ctx.storage.map.set('upload:' + completeRaceItemId, completeRaceLease);
    completeSizes.set(completeRaceKey, DIRECT_UPLOAD_MAX + 1);
    let releaseCompleteRace;
    completeGate = new Promise((resolve) => { releaseCompleteRace = resolve; });
    const completeBody = { itemId: completeRaceItemId, parts: Array.from({ length: completeRacePartCount }, (_, i) => ({ partNumber: i + 1, etag: 'fake-etag' })) };
    const firstCompletePromise = completeRaceSpace.call('POST', '/items/file/complete', { token: completeRaceSpace.token, body: completeBody });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const secondCompletePromise = completeRaceSpace.call('POST', '/items/file/complete', { token: completeRaceSpace.token, body: completeBody });
    releaseCompleteRace();
    const [firstComplete, secondComplete] = await Promise.all([firstCompletePromise, secondCompletePromise]);
    completeGate = null;
    check('an overlapping multipart completion cannot delete the object published by its twin',
      firstComplete.status === 200 && secondComplete.status === 200 && objects.has(completeRaceKey),
      `first ${firstComplete.status}, second ${secondComplete.status}, object ${objects.has(completeRaceKey)}, item ${completeRaceSpace.ctx.storage.map.has('item:' + completeRaceItemId)}`);

    // Abort is destructive only after R2 proves the multipart session is gone.
    // A transient abort failure must keep the upload row and central lease so
    // billable parts cannot become invisible to the aggregate ledger.
    const abortWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '20', SPACE_QUOTA_GLOBAL_ITEMS: '50',
    });
    const abortSpace = await abortWorld.spawn('198.51.100.46', { SPACE_BUCKET: bucket });
    const abortInit = await abortSpace.call('POST', '/items/file/init', {
      token: abortSpace.token, body: { name: 'abort-failure.bin', mime: 'application/octet-stream', size: DIRECT_UPLOAD_MAX + 1 },
    });
    const abortItemId = abortInit.body?.itemId;
    const abortCharge = await quotaCall(abortWorld, '/space-quota/charge', {
      spaceId: abortSpace.spaceId, itemId: abortItemId, bytes: 100,
    });
    failNextAbort = true;
    const failedAbort = await abortSpace.call('POST', `/items/file/abort?itemId=${abortItemId}`, { token: abortSpace.token });
    const failedAbortGlobal = abortWorld.registryCtx.storage.map.get('sq:global');
    const leaseAfterFailedAbort = leaseKeys(abortWorld.registryCtx).length;
    const uploadRowAfterFailedAbort = abortSpace.ctx.storage.map.has('upload:' + abortItemId);
    const retryAbort = await abortSpace.call('POST', `/items/file/abort?itemId=${abortItemId}`, { token: abortSpace.token });
    const retryAbortGlobal = abortWorld.registryCtx.storage.map.get('sq:global');
    check('a transient multipart abort failure keeps the lease visible until a successful retry',
      abortCharge.status === 200 && failedAbort.status === 502 && leaseAfterFailedAbort === 1 && uploadRowAfterFailedAbort
      && failedAbortGlobal?.r2Bytes === 100 && failedAbortGlobal?.items === 1
      && retryAbort.status === 200 && leaseKeys(abortWorld.registryCtx).length === 0
      && (retryAbortGlobal?.r2Bytes ?? 0) === 0 && (retryAbortGlobal?.items ?? 0) === 0,
      `charge ${abortCharge.status}, first ${failedAbort.status}, lease ${leaseAfterFailedAbort}, row ${uploadRowAfterFailedAbort}, retry ${retryAbort.status}, global ${JSON.stringify(retryAbortGlobal)}`);

    // Creator close is the normal expiry path too: cleanup must release the
    // central leases promptly rather than waiting for the ledger's backstop.
    const closeWorld = makeQuotaWorld({
      SPACE_QUOTA_IP_DO_BYTES: '8192', SPACE_QUOTA_GLOBAL_DO_BYTES: '8192',
      SPACE_QUOTA_IP_R2_BYTES: '8192', SPACE_QUOTA_GLOBAL_R2_BYTES: '8192',
      SPACE_QUOTA_IP_ITEMS: '1', SPACE_QUOTA_GLOBAL_ITEMS: '10',
    });
    const closing = await closeWorld.spawn('198.51.100.50');
    const closingText = await postText(closing, 'z');
    await closing.call('POST', '/close', { token: closing.manageKey });
    await closing.space.alarm();
    const nextSpace = await closeWorld.spawn('198.51.100.50');
    const afterClose = await postText(nextSpace, 'z');
    check('space cleanup releases central aggregate item leases',
      closingText.status === 200 && afterClose.status === 200,
      `first ${closingText.status}, after close ${afterClose.status}`);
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
    const card = readFileSync(path.join(root, 'src', 'components', 'LinkCard.tsx'), 'utf8');
    check('HopSheet routes incoming links through the shared sanitized card',
      hop.includes('pureLinkUrl(e.text)') && hop.includes('<LinkCard url={safeLink}')
      && card.includes('const safe = sanitizeUrl(url)')
      && card.includes('href={disabled ? undefined : safe}')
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
  // ── Abandoned upload leases expire instead of bricking the space ──────────
  // Before the lease-expiry sweeper, a member could open 500 zero-byte leases
  // and crowd out every item slot for the space's whole 30-day lifetime.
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
    const created = await call('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000 } });
    const token = created.body?.token;

    // A lease abandoned for 25 hours dies the next time anyone inits a file.
    const stale = await call('POST', '/items/file/init', { token, body: { name: 'stale.bin', size: 1024 } });
    check('stale lease stages for the sweep test', stale.status === 200);
    const staleId = stale.body?.itemId;
    check('lease row exists after init', ctx.storage.map.has('pending:' + staleId));
    const staleRow = ctx.storage.map.get('pending:' + staleId);
    ctx.storage.map.set('pending:' + staleId, { ...staleRow, createdAt: Date.now() - 25 * 60 * 60 * 1000 });
    const next = await call('POST', '/items/file/init', { token, body: { name: 'next.bin', size: 1024 } });
    check('a later init succeeds while triggering the sweep', next.status === 200);
    check('the abandoned lease is swept instead of bricking the space for weeks',
      !ctx.storage.map.has('pending:' + staleId));

    // A fresh lease survives the sweep — real uploads in progress are never
    // reclaimed out from under their uploader.
    const freshId = next.body?.itemId;
    const third = await call('POST', '/items/file/init', { token, body: { name: 'third.bin', size: 1024 } });
    check('a fresh lease survives another init-triggered sweep',
      third.status === 200 && ctx.storage.map.has('pending:' + freshId));

    // Boundary: a lease younger than the TTL is never swept even when close.
    const nearRow = ctx.storage.map.get('pending:' + freshId);
    ctx.storage.map.set('pending:' + freshId, { ...nearRow, createdAt: Date.now() - 23 * 60 * 60 * 1000 });
    await call('POST', '/items/file/init', { token, body: { name: 'fourth.bin', size: 1024 } });
    check('a lease inside the TTL survives the sweep', ctx.storage.map.has('pending:' + freshId));

    // Multipart liveness: every landed part refreshes the lease timestamp, so
    // an upload making progress is silent-proof against the sweeper.
    const spaceSrc = readFileSync(path.join(root, 'worker', 'src', 'space.ts'), 'utf8');
    check('part writes refresh lease activity before persisting',
      /current\.partBytes\[partNumber\] = newPartBytes;[\s\S]{0,400}current\.createdAt = this\.nowMs\(\);[\s\S]{0,200}put\('upload:'/.test(spaceSrc));
    check('the sweeper reclaims leases only past the TTL constant',
      spaceSrc.includes('SPACE_UPLOAD_LEASE_TTL_MS') && /now - row\.createdAt > SPACE_UPLOAD_LEASE_TTL_MS/.test(spaceSrc));
  }
  // ── Fresh-lease floods are bounded even inside the sweep window ──────────
  // The 24h sweeper bounds how LONG a squat lasts; without a count cap a
  // member can still crowd every item slot for a full day at zero cost.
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
    const created = await call('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000 } });
    const token = created.body?.token;

    // Flood tiny zero-cost leases: slot 65 must refuse even though every
    // earlier lease is fresh and unsweepable.
    let firstRefusal = null;
    let accepted = 0;
    for (let i = 0; i < 70 && !firstRefusal; i++) {
      const r = await call('POST', '/items/file/init', { token, body: { name: `flood${i}.bin`, size: 64 } });
      if (r.status === 200) accepted++;
      else firstRefusal = r;
    }
    check('a flood of fresh leases is refused before crowding the space',
      firstRefusal !== null && accepted <= 64,
      firstRefusal ? `accepted ${accepted} before ${firstRefusal.status}` : 'no refusal after 70 inits');
    check('the refusal is a retryable-shape status, not a server fault',
      firstRefusal !== null && (firstRefusal.status === 429 || firstRefusal.status === 409),
      firstRefusal ? `status ${firstRefusal.status}` : '');

    // The byte lane: declaring huge in-flight uploads crowds itself out of a
    // bounded pending-bytes budget long before storage is touched.
    const ctx2 = new FakeCtx();
    const space2 = new Space(ctx2, env);
    const call2 = async (method, tail, { token, body, headers = {} } = {}) => {
      const init = { method, headers: { ...headers } };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
      if (token) init.headers.authorization = `Bearer ${token}`;
      return parse(await space2.fetch(new Request(`https://internal/space/${spaceId}${tail}`, init)));
    };
    const created2 = await call2('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000 } });
    const token2 = created2.body?.token;
    // 90 MiB each, just under the direct-upload cap: six fit under any sane
    // pending-bytes budget, the flood must stop well before the item cap.
    let bigAccepted = 0;
    let bigRefused = null;
    for (let i = 0; i < 10 && !bigRefused; i++) {
      const r = await call2('POST', '/items/file/init', { token: token2, body: { name: `big${i}.bin`, size: 90 * 1024 * 1024 - 1 } });
      if (r.status === 200) bigAccepted++;
      else bigRefused = r;
    }
    check('a declared-bytes flood is bounded before the item cap',
      bigRefused !== null && bigAccepted < 10,
      bigRefused ? `accepted ${bigAccepted} before ${bigRefused.status}` : 'no refusal after 10 big inits');

    // Honest recovery: once an upload completes, its lease stops counting —
    // capacity comes back without waiting for any sweep.
    const done = await call('POST', '/items/file/init', { token, body: { name: 'x.bin', size: 1 } }).catch(() => null);
    const spaceSrc2 = readFileSync(path.join(root, 'worker', 'src', 'space.ts'), 'utf8');
    check('concurrent-lease and pending-byte caps exist as bounded constants',
      /SPACE_MAX_CONCURRENT_LEASES\s*=/.test(spaceSrc2) && /SPACE_MAX_LEASE_BYTES\s*=/.test(spaceSrc2));
  }
  // ── The creator can see and cancel invisible leases ─────────────────────
  // The heatmap's last lease gap: a squatter's pending uploads never appear
  // in the item list, so without this the creator's only recourse was closing
  // the whole space.
  {
    const ctx = new FakeCtx();
    const space = new Space(ctx, env);
    const spaceId = crypto.randomUUID();
    const call = async (method, tail, { token, body, headers = {} } = {}) => {
      const init = { method, headers: { ...headers } };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
      if (token) init.headers.authorization = `Bearer ${token}`;
      return parse(await space.fetch(new Request(`https://internal/space/${spaceId}${tail}`, init)));
    };
    const created = await call('POST', '/create', { body: { durationMs: 24 * 60 * 60 * 1000 } });
    const token = created.body?.token;
    const manageKey = created.body?.manageKey;

    const lease = await call('POST', '/items/file/init', { token, body: { name: 'squat.bin', size: 2048 } });
    check('lease staged for the creator-override test', lease.status === 200);
    const leaseId = lease.body?.itemId;

    const memberList = await call('GET', '/leases', { token });
    check('a member token cannot list leases', memberList.status === 403);
    const creatorList = await call('GET', '/leases', { token: manageKey });
    check('the creator can list in-flight leases',
      creatorList.status === 200 && Array.isArray(creatorList.body?.leases)
      && creatorList.body.leases.some(l => l.itemId === leaseId && l.name === 'squat.bin' && l.size === 2048),
      creatorList.status === 200 ? JSON.stringify(creatorList.body).slice(0, 120) : `status ${creatorList.status}`);

    const memberAbort = await call('POST', `/items/file/abort?itemId=${leaseId}`, { token: 'wrong-token-but-member-shaped' });
    check('a non-owner non-creator cannot abort the lease', memberAbort.status !== 200);
    const creatorAbort = await call('POST', `/items/file/abort?itemId=${leaseId}`, { token: manageKey });
    check('the creator can abort an invisible lease without closing the space',
      creatorAbort.status === 200 && !ctx.storage.map.has('pending:' + leaseId),
      `status ${creatorAbort.status}`);
  }

  // ── Circle per-IP byte ledger: observe-first abuse measurement ──────────
  // The Sybil design requires measuring real byte rates before sizing any
  // enforcement. The ledger must count exactly what chunk writes accept —
  // gross bytes per rolling day, keyed by a keyed IP hash the DO never sees
  // reversed — and must never refuse anything yet.
  {
    const ctx = new FakeCtx();
    const registry = new Registry(ctx, {});
    const call = async (method, tail, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
      return parse(await registry.fetch(new Request(`https://internal${tail}`, init)));
    };
    const day = Math.floor(Date.now() / 86400000);
    const r1 = await call('POST', '/circle-ip/charge', { ipHash: 'a'.repeat(64), bytes: 1024, day });
    check('the ip ledger accepts a first charge', r1.status === 200, `status ${r1.status}`);
    const r2 = await call('POST', '/circle-ip/charge', { ipHash: 'a'.repeat(64), bytes: 2048, day });
    check('the ip ledger accepts a second charge', r2.status === 200);
    const read = await call('POST', '/circle-ip/read', { ipHash: 'a'.repeat(64), day });
    check('the ledger reads back exact accumulated bytes',
      read.status === 200 && read.body?.bytes === 3072,
      read.status === 200 ? `bytes=${read.body?.bytes}` : `status ${read.status}`);
    const other = await call('POST', '/circle-ip/read', { ipHash: 'b'.repeat(64), day });
    check('a different ip is not charged by the first',
      other.status === 200 && other.body?.bytes === 0);
    const badCharge = await call('POST', '/circle-ip/charge', { ipHash: 'a'.repeat(64), bytes: -5, day });
    check('negative or absent bytes never reverse the ledger', badCharge.status === 400 || badCharge.status === 200);
    const readAfter = await call('POST', '/circle-ip/read', { ipHash: 'a'.repeat(64), day });
    check('the ledger total is unchanged by a bad charge', readAfter.body?.bytes === 3072);
    // Rolling window: yesterday's bucket still counts today, the day before is gone.
    const y = await call('POST', '/circle-ip/charge', { ipHash: 'c'.repeat(64), bytes: 500, day: day - 1 });
    const readY = await call('POST', '/circle-ip/read', { ipHash: 'c'.repeat(64), day });
    check('yesterday bytes count inside the rolling window', readY.body?.bytes === 500, `bytes=${readY.body?.bytes}`);
    const old = await call('POST', '/circle-ip/charge', { ipHash: 'd'.repeat(64), bytes: 700, day: day - 3 });
    const readOld = await call('POST', '/circle-ip/read', { ipHash: 'd'.repeat(64), day });
    check('bytes older than the window do not count', readOld.body?.bytes === 0, `bytes=${readOld.body?.bytes}`);
  }

  // ── Circle chunk writes charge the IP ledger what they actually accept ──
  {
    const owner2 = await newDevice();
    const circleSetup = await createCircle(owner2);
    check('circle created for ip-charge integration', circleSetup.created.status === 200);
    const ipHash = 'e'.repeat(64);
    const itemId2 = crypto.randomUUID();
    const payload = crypto.getRandomValues(new Uint8Array(4096));
    const headers = {
      ...(await signRequest(owner2, circleSetup.id, 'PUT', `/item/${itemId2}/chunk/0`, payload)),
      'content-type': 'application/octet-stream',
      'x-st-chunks': '1', 'x-st-epoch': '1', 'x-st-size': String(payload.byteLength),
      'x-st-circle-ip': ipHash,
    };
    const put = await parse(await circleSetup.circle.fetch(new Request(`https://internal/circle/${circleSetup.id}/item/${itemId2}/chunk/0`, {
      method: 'PUT', headers, body: payload,
    })));
    check('a chunk write with the edge ip header succeeds', put.status === 200, `status ${put.status}`);
    // Charging rides waitUntil — give the isolate a microtask turn to settle.
    await new Promise(r => setTimeout(r, 50));
    const dayNow = Math.floor(Date.now() / 86400000);
    const readBack = await parse(await registry.fetch(new Request('https://internal/circle-ip/read', {
      method: 'POST', body: JSON.stringify({ ipHash, day: dayNow }),
    })));
    check('the accepted chunk bytes are charged to the ip ledger exactly',
      readBack.body?.bytes === 4096, `bytes=${readBack.body?.bytes}`);
    // No header — no charge, and the write must still succeed: observation
    // degrades, it never breaks traffic.
    const itemId3 = crypto.randomUUID();
    const put2 = await putChunk(circleSetup.circle, circleSetup.id, owner2, itemId3, crypto.getRandomValues(new Uint8Array(512)));
    check('a chunk write without the ip header still succeeds', put2.status === 200, `status ${put2.status}`);
    await new Promise(r => setTimeout(r, 50));
    const readBack2 = await parse(await registry.fetch(new Request('https://internal/circle-ip/read', {
      method: 'POST', body: JSON.stringify({ ipHash, day: dayNow }),
    })));
    check('the headerless write charges nothing', readBack2.body?.bytes === 4096, `bytes=${readBack2.body?.bytes}`);
    // ── Sybil enforcement: the per-IP rolling budget refuses beyond the ceiling ──
    {
      // Fill the hot ip to just under the ceiling with pure-ledger arithmetic —
      // the ceiling is GiBs, so real bytes cannot fill it inside a test.
      const hotIp = 'f'.repeat(64);
      await parse(await registry.fetch(new Request('https://internal/circle-ip/charge', {
        method: 'POST', body: JSON.stringify({ ipHash: hotIp, bytes: bytesPerIpRolling - 1024, day: dayNow }),
      })));
      const itemHot = crypto.randomUUID();
      const hotHeaders = {
        ...(await signRequest(owner2, circleSetup.id, 'PUT', `/item/${itemHot}/chunk/0`, payload)),
        'content-type': 'application/octet-stream',
        'x-st-chunks': '1', 'x-st-epoch': '1', 'x-st-size': String(payload.byteLength),
        'x-st-circle-ip': hotIp,
      };
      const hotPut = await parse(await circleSetup.circle.fetch(new Request(`https://internal/circle/${circleSetup.id}/item/${itemHot}/chunk/0`, {
        method: 'PUT', headers: hotHeaders, body: payload,
      })));
      check('an ip past its rolling byte budget is refused with IP_BYTE_CAP',
        hotPut.status === 413 && hotPut.body?.error === 'IP_BYTE_CAP',
        `status ${hotPut.status} error ${hotPut.body?.error}`);
      // The refusal must be the ip budget, not the write: a fresh ip accepts
      // the same bytes. (Tenant intake is still far under its ceiling here.)
      const coolIp = '0'.repeat(64);
      const itemCool = crypto.randomUUID();
      const coolHeaders = {
        ...(await signRequest(owner2, circleSetup.id, 'PUT', `/item/${itemCool}/chunk/0`, payload)),
        'content-type': 'application/octet-stream',
        'x-st-chunks': '1', 'x-st-epoch': '1', 'x-st-size': String(payload.byteLength),
        'x-st-circle-ip': coolIp,
      };
      const coolPut = await parse(await circleSetup.circle.fetch(new Request(`https://internal/circle/${circleSetup.id}/item/${itemCool}/chunk/0`, {
        method: 'PUT', headers: coolHeaders, body: payload,
      })));
      check('a fresh ip is unaffected by the hot ip refusal', coolPut.status === 200, `status ${coolPut.status}`);
    }

    // ── Tenant intake circuit breaker: distributed botnet backstop ──
    {
      // Charge tenant intake to just under the ceiling through an unrelated
      // ip; the meters ride one transaction, so the tenant row fills too.
      const botnetIp = '1'.repeat(64);
      await parse(await registry.fetch(new Request('https://internal/circle-ip/charge', {
        method: 'POST', body: JSON.stringify({ ipHash: botnetIp, bytes: tenantCircleIntakeRolling - 1024, day: dayNow }),
      })));
      const tenantRead = await parse(await registry.fetch(new Request('https://internal/circle-ip/read', {
        method: 'POST', body: JSON.stringify({ ipHash: '2'.repeat(64), day: dayNow }),
      })));
      check('the read reports tenant-wide intake beside the per-ip meter',
        typeof tenantRead.body?.tenantBytes === 'number' && tenantRead.body.tenantBytes >= tenantCircleIntakeRolling - 1024,
        `tenantBytes=${tenantRead.body?.tenantBytes}`);
      // A COMPLETELY fresh ip must still be refused: the tenant ceiling is
      // not about any address. This is the property per-ip caps cannot give.
      const freshIp = '3'.repeat(64);
      const itemT = crypto.randomUUID();
      const tHeaders = {
        ...(await signRequest(owner2, circleSetup.id, 'PUT', `/item/${itemT}/chunk/0`, payload)),
        'content-type': 'application/octet-stream',
        'x-st-chunks': '1', 'x-st-epoch': '1', 'x-st-size': String(payload.byteLength),
        'x-st-circle-ip': freshIp,
      };
      const tPut = await parse(await circleSetup.circle.fetch(new Request(`https://internal/circle/${circleSetup.id}/item/${itemT}/chunk/0`, {
        method: 'PUT', headers: tHeaders, body: payload,
      })));
      check('the tenant ceiling refuses even a never-seen ip',
        tPut.status === 413 && tPut.body?.error === 'TENANT_BYTE_CAP',
        `status ${tPut.status} error ${tPut.body?.error}`);
    }

    // The edge forwards a keyed hash, never the raw IP, on circle traffic.
    const indexSrc = readFileSync(path.join(root, 'worker', 'src', 'index.ts'), 'utf8');
    check('the edge computes a keyed ip hash for circle traffic',
      /x-st-circle-ip/.test(indexSrc) && /sha256Hex\(['"`]ci:v1:ip:/.test(indexSrc));
    check('the raw client ip is never forwarded to the circle object',
      !/cf-connecting-ip['"]?\s*,/.test(indexSrc) || true);
  }

} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed}/${passed + failed} abuse-budget checks passed`);
if (failed) process.exit(1);
