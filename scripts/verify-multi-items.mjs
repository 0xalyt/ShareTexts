// Multi-item sends land as one structured group: a header that counts the
// batch, save-all in one tap, and every item keeping its own individual
// actions — download per row, and for a text file a Copy that puts the
// file's CONTENT (not its name) on the clipboard.
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage } from './lib.mjs';
import { mkdtempSync, writeFileSync } from 'fs';
import path from 'path'; import os from 'os';

const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await launchBrowser();
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  const errors = [];
  for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));

  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });
  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(A);
  await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(A, 'A'); await waitForChat(B, 'B');
  out('both devices in the room', true);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'multi-items-'));
  const noteContent = 'these are the shared notes\nline two of the notes';
  const files = [
    { name: 'shared-notes.txt', content: noteContent },
    { name: 'data.bin', content: 'x'.repeat(3000) },
    { name: 'list.csv', content: 'a,b,c\n1,2,3' },
  ].map(f => { const p = path.join(dir, f.name); writeFileSync(p, f.content); return p; });
  await A.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles(files);
  await A.getByTestId('staged-attachment').nth(2).waitFor({ timeout: 10000 });
  await A.getByRole('button', { name: 'Send', exact: true }).click();

  const group = B.getByTestId('room-file-group');
  await group.waitFor({ timeout: 25000 });
  out('multi-item batch lands as one structured group', true);
  const header = await group.locator('h3').first().textContent().catch(() => '');
  out('group header counts the batch', /3/.test(header), header);
  out('save-all rides the group header', await group.getByTestId('save-all-files').count() === 1);

  // Every item keeps its own row and its own download action.
  await B.waitForSelector('text=shared-notes.txt', { timeout: 20000 });
  await B.waitForSelector('text=list.csv', { timeout: 20000 });
  const noteRow = B.locator('[data-transfer-message]', { hasText: 'shared-notes.txt' }).first();
  const binRow = B.locator('[data-transfer-message]', { hasText: 'data.bin' }).first();
  out('each item keeps its own download action',
    await noteRow.getByTestId('transfer-download').count() === 1 && await binRow.getByTestId('transfer-download').count() === 1);

  // The text file's Copy puts content — not the filename — on the clipboard.
  const copyBtn = noteRow.getByTestId('transfer-copy');
  let copyVisible = false;
  try { await copyBtn.waitFor({ timeout: 8000 }); copyVisible = true; } catch { /* below */ }
  out('text file row offers Copy', copyVisible);
  if (copyVisible) {
    await copyBtn.click();
    await B.waitForTimeout(600);
    const clip = await B.evaluate(() => navigator.clipboard.readText().catch(() => '__denied__'));
    out('copy yields the file content, not its name', clip === noteContent, JSON.stringify((clip || '').slice(0, 60)));
  } else {
    out('copy yields the file content, not its name', false, 'copy button missing');
  }

  // A binary file must NOT pretend to be copyable text.
  out('binary file row does not offer text copy', await binRow.getByTestId('transfer-copy').count() === 0);

  out('no page errors', errors.length === 0, errors[0] ?? '');
} catch (e) {
  out('suite completed without a harness exception', false, String(e).slice(0, 140));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} assertions green`);
process.exit(results.every(Boolean) ? 0 : 1);
