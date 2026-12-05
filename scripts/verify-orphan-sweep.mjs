/**
 * verify-orphan-sweep — the dead-download piece reaper, proven honestly.
 *
 * Seeds sharetext-inbox with three piece groups in a real browser:
 *   · orphans   — no parent meta, ancient timestamps  → must be reaped
 *   · in-flight — no parent meta, fresh timestamps    → must survive
 *   · live      — parent meta present, old pieces     → must survive
 * then runs the real sweepOrphanPieces through vite's module graph and
 * checks the store afterwards. Fails loudly on any wrong key surviving
 * or any right key dying.
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';

const PORT = 3399;
const vite = await createServer({
  server: { port: PORT, strictPort: true },
  logLevel: 'silent',
});
await vite.listen();

const browser = await chromium.launch();
const page = await browser.newPage();
const fail = (msg) => { console.error('FAIL ' + msg); process.exitCode = 1; };
const pass = (msg) => console.log('PASS ' + msg);

try {
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 240000 });

  const seeded = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('sharetext-inbox', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('items', { keyPath: 'key' });
        r.result.createObjectStore('payloads', { keyPath: 'key' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const put = (rec) => new Promise((res, rej) => {
      const t = db.transaction('payloads', 'readwrite');
      t.objectStore('payloads').put(rec);
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
    });
    const ancient = Date.now() - 25 * 60 * 60 * 1000; // 25h — past the line
    await put({ key: 'c:orphan/0', bytes: new ArrayBuffer(8), at: ancient });
    await put({ key: 'c:orphan/1', bytes: new ArrayBuffer(8) }); // no timestamp — pre-field corpse
    await put({ key: 'c:fresh/0', bytes: new ArrayBuffer(8), at: Date.now() });
    await put({ key: 'c:live', pieces: 1, type: 'application/octet-stream' });
    await put({ key: 'c:live/0', bytes: new ArrayBuffer(8), at: ancient });
    db.close();
    return true;
  });
  if (!seeded) throw new Error('seeding failed');

  const report = await page.evaluate(async () => {
    const { sweepOrphanPieces } = await import('/src/lib/circle/inbox.ts');
    await sweepOrphanPieces();
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('sharetext-inbox', 1);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const keys = await new Promise((res, rej) => {
      const t = db.transaction('payloads', 'readonly');
      const r = t.objectStore('payloads').getAllKeys();
      r.onsuccess = () => res(r.result.map(String));
      r.onerror = () => rej(r.error);
    });
    db.close();
    return keys;
  });

  const gone = (k) => !report.includes(k);
  const kept = (k) => report.includes(k);
  if (gone('c:orphan/0') && gone('c:orphan/1')) pass('ancient parentless pieces are reaped');
  else fail('orphan pieces survived: ' + report.join(','));
  if (kept('c:fresh/0')) pass('a fresh in-flight piece survives the sweep');
  else fail('the sweep ate an in-flight download');
  if (kept('c:live/0') && kept('c:live')) pass('pieces with a living parent are untouched');
  else fail('the sweep ate live payload pieces');

  if (!process.exitCode) console.log('GREEN orphan-sweep: corpses reaped, the living untouched');
} catch (err) {
  fail('harness: ' + (err?.message ?? err));
} finally {
  await browser.close();
  await vite.close();
}
