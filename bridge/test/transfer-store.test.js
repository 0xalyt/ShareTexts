import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { TransferStore, sanitizeFileName } from '../src/transfer/store.js';

test('filename sanitization blocks traversal and Windows-unsafe names', () => {
  assert.equal(sanitizeFileName('../../evil.txt'), 'evil.txt');
  assert.equal(sanitizeFileName('..\\..\\evil.txt'), 'evil.txt');
  assert.equal(sanitizeFileName('CON'), 'CON_');
  assert.equal(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(sanitizeFileName('...'), 'received-file');
});

async function tempStore(options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'transfer-store-test-'));
  const store = new TransferStore({ stagingDir: dir, maxFileBytes: 10, maxTotalBytes: 20, ...options });
  await store.init();
  return { dir, store };
}

test('store refuses writes before consent and removes partial files on cleanup', async () => {
  const { dir, store } = await tempStore();
  store.registerIntroduction({ fileMetadata: [{ name: 'a.bin', payloadId: 1n, size: 6, mimeType: 'application/octet-stream' }] });
  await assert.rejects(() => store.writeFileChunk({ payloadId: 1n, offset: 0, flags: 0, body: Buffer.from('abc'), declaredTotalSize: 6 }), /before consent/);
  store.acceptAll();
  await store.writeFileChunk({ payloadId: 1n, offset: 0, flags: 0, body: Buffer.from('abc'), declaredTotalSize: 6 });
  const namesBefore = await fs.readdir(dir);
  assert.equal(namesBefore.filter((name) => name.endsWith('.part')).length, 1);
  await store.cleanupIncomplete();
  const namesAfter = await fs.readdir(dir);
  assert.equal(namesAfter.filter((name) => name.endsWith('.part')).length, 0);
  await fs.rm(dir, { recursive: true, force: true });
});

test('store enforces exact offsets and total size, then writes byte-exact output', async () => {
  const { dir, store } = await tempStore();
  store.registerIntroduction({ fileMetadata: [{ name: 'a.bin', payloadId: 2n, size: 6, mimeType: 'application/octet-stream' }] });
  store.acceptAll();
  await assert.rejects(() => store.writeFileChunk({ payloadId: 2n, offset: 1, flags: 0, body: Buffer.from('x'), declaredTotalSize: 6 }), /offset/);
  await store.writeFileChunk({ payloadId: 2n, offset: 0, flags: 0, body: Buffer.from('abc'), declaredTotalSize: 6 });
  await assert.rejects(() => store.writeFileChunk({ payloadId: 2n, offset: 3, flags: 0, body: Buffer.from('defg'), declaredTotalSize: 6 }), /exceeds/);
  const complete = await store.writeFileChunk({ payloadId: 2n, offset: 3, flags: 1, body: Buffer.from('def'), declaredTotalSize: 6 });
  assert.equal(complete.type, 'file-complete');
  assert.deepEqual(await fs.readFile(path.join(dir, 'a.bin')), Buffer.from('abcdef'));
  await fs.rm(dir, { recursive: true, force: true });
});

test('store enforces configured caps at introduction time', async () => {
  const { dir, store } = await tempStore();
  assert.throws(() => store.registerIntroduction({ fileMetadata: [{ name: 'big.bin', payloadId: 3n, size: 11, mimeType: 'application/octet-stream' }] }), /cap/);
  await fs.rm(dir, { recursive: true, force: true });
});
