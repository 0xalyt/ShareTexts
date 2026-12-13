import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser } from './lib.mjs';
import { acceptIncomingFile, pairDevices } from './lib/flow.mjs';

const base = new URL(process.env.URL || 'http://localhost:3010');
const worker = new URL(process.env.VITE_SIGNALING_URL || 'http://localhost:8787');
for (const url of [base, worker]) {
  assert(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname), 'Private local services only');
}
const tmp = await mkdtemp(join(homedir(), '.sharetexts-zip-test-'));
const browser = await launchBrowser();
const fixtures = { 'folder/root.txt': Buffer.from([0, 42, 255]), 'folder/nested/root.txt': Buffer.from('nested\n') };

async function context(options) {
  const ctx = await browser.newContext({ ...options, locale: 'en', serviceWorkers: 'block' });
  const allowed = new Set([base.host, worker.host]);
  await ctx.route('**/*', route => allowed.has(new URL(route.request().url()).host) ? route.continue() : route.abort());
  await ctx.routeWebSocket('**/*', socket => {
    if (allowed.has(new URL(socket.url()).host)) socket.connectToServer();
    else socket.close();
  });
  await ctx.addInitScript(() => {
    const Peer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer {
      constructor(config) { super({ ...config, iceServers: [] }); }
    };
  });
  return ctx;
}

function checkZip(path, expected) {
  assert.deepEqual(execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' }).trim().split('\n').sort(), Object.keys(expected).sort());
  for (const [name, bytes] of Object.entries(expected)) {
    assert.deepEqual(execFileSync('unzip', ['-p', path, name]), Buffer.from(bytes));
  }
}

async function download(page, click, name, output) {
  const [result] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click()]);
  assert.equal(result.suggestedFilename(), name);
  await result.saveAs(output);
}

try {
  await mkdir(join(tmp, 'folder/nested'), { recursive: true });
  for (const [name, bytes] of Object.entries(fixtures)) await writeFile(join(tmp, name), bytes);
  await mkdir(join(tmp, 'single'));
  await writeFile(join(tmp, 'single/only.txt'), 'only');
  const senderContext = await context({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await senderContext.addInitScript(() => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }); });
  const sender = await senderContext.newPage();
  const receiver = await (await context({ viewport: { width: 1440, height: 900 } })).newPage();
  await pairDevices(sender, receiver, base.href);

  await sender.evaluate(async () => {
    const { createArchive, MAX_ARCHIVE_ENTRIES, ArchiveEntryLimitError } = await import('/src/lib/fileArchive.ts');
    try {
      await createArchive(Array(MAX_ARCHIVE_ENTRIES + 1).fill(null), Infinity);
    } catch (error) {
      if (error instanceof ArchiveEntryLimitError) return;
      throw error;
    }
    throw new Error('Expected oversized file count to be rejected before ZIP creation');
  });
  console.log('PASS archive entry cap rejects before reading files');

  const plus = sender.getByTestId('add-attachment').first();
  const folder = sender.getByRole('menuitem', { name: 'Folder' });
  const review = sender.getByRole('dialog', { name: 'Send folder as one zip?' });
  async function chooseFolder(name) {
    await plus.press('Enter');
    const [chooser] = await Promise.all([sender.waitForEvent('filechooser'), folder.press('Enter')]);
    await chooser.setFiles(join(tmp, name));
    await review.waitFor();
  }
  const waitForTriggerFocus = () => sender.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'add-attachment');
  const composer = sender.getByTestId('composer').first();
  await composer.fill('Draft before drop');
  await sender.waitForFunction(() => [...document.querySelectorAll('[data-testid="send"]')].some(button => !button.disabled));
  const dropFolder = focused => composer.evaluate((element, focused) => {
    if (focused) element.focus();
    else document.activeElement?.blur();
    const file = new File(['drop'], 'only.txt');
    const child = { name: file.name, isFile: true, file: resolve => queueMicrotask(() => resolve(file)) };
    const item = { webkitGetAsEntry: () => ({
      name: 'dropped', isDirectory: true,
      createReader() {
        let entries = [child];
        return { readEntries(resolve) {
          const batch = entries;
          entries = [];
          queueMicrotask(() => resolve(batch));
        } };
      },
    }) };
    const drop = new DragEvent('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { items: [item], files: [file] } });
    element.dispatchEvent(drop);
  }, focused);
  await dropFolder(true);
  await review.getByText('dropped.zip · 1 file · 4 Bytes before archiving', { exact: true }).waitFor();
  await review.getByRole('button', { name: 'Cancel' }).click();
  await sender.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'composer');
  await composer.clear();
  await dropFolder(false);
  await review.getByText('dropped.zip · 1 file · 4 Bytes before archiving', { exact: true }).waitFor();
  await review.getByRole('button', { name: 'Cancel' }).click();
  await waitForTriggerFocus();
  console.log('PASS closing a dropped-folder review restores focus to the composer');
  console.log('PASS closing a dropped-folder review with no opener focuses the attachment trigger');
  await chooseFolder('single');
  assert.match(await review.innerText(), /single\.zip · 1 file · 4 Bytes/);
  await review.getByRole('button', { name: 'Cancel' }).click();
  await waitForTriggerFocus();
  await chooseFolder('folder');
  assert.match(await review.innerText(), /folder\.zip · 2 files · 10 Bytes/);
  assert((await review.boundingBox()).width <= 390);
  if (process.env.ARCHIVE_SCREENSHOTS) await sender.screenshot({ path: join(process.env.ARCHIVE_SCREENSHOTS, 'folder-review-390.png') });
  await review.getByRole('button', { name: 'Create zip' }).click();
  await waitForTriggerFocus();
  console.log('PASS singular folder count; Cancel and Attach return focus to the attachment trigger');
  await sender.getByText('folder.zip', { exact: true }).waitFor();
  await sender.getByTestId('send').first().click();
  await acceptIncomingFile(receiver, 'folder.zip');
  const folderSave = receiver.locator('[data-transfer-message]').filter({ hasText: 'folder.zip' }).getByTestId('transfer-download');
  await download(receiver, () => folderSave.click(), 'folder.zip', join(tmp, 'folder.zip'));
  checkZip(join(tmp, 'folder.zip'), fixtures);
  console.log('PASS folder picker at 390px/reduced motion: review before ZIP; received archive retains nested paths and exact bytes');

  const ordinaryInput = sender.locator('input[type=file]:not([accept]):not([webkitdirectory])');
  await ordinaryInput.setInputFiles([
    { name: 'same.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([11, 0, 255]) },
    { name: 'same.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('second') },
  ]);
  await sender.getByTestId('send').first().click();
  for (let i = 0; i < 2; i += 1) {
    const incoming = receiver.getByTestId('incoming-file-accept');
    await incoming.waitFor({ timeout: 15000 });
    await incoming.click();
  }
  const group = receiver.getByTestId('room-file-group').filter({ hasText: 'same.bin' }).last();
  const saveAll = group.getByTestId('save-all-files');
  await receiver.waitForFunction(() => [...document.querySelectorAll('[data-testid="save-all-files"]')].some(button => !button.disabled));
  if (process.env.ARCHIVE_SCREENSHOTS) await receiver.screenshot({ path: join(process.env.ARCHIVE_SCREENSHOTS, 'save-all-desktop.png') });
  const events = [];
  receiver.on('download', event => events.push(event));
  await download(receiver, () => saveAll.click(), 'ShareTexts.zip', join(tmp, 'batch.zip'));
  const expected = { 'same.bin': [11, 0, 255], 'same (2).bin': Buffer.from('second') };
  if (await group.getByText('folder.zip', { exact: true }).count()) expected['folder.zip'] = await readFile(join(tmp, 'folder.zip'));
  checkZip(join(tmp, 'batch.zip'), expected);
  assert.equal(events.length, 1);
  console.log('PASS receiver Save All on desktop: one ZIP, duplicate names distinct, exact contents; individual download still works');
} finally {
  await browser.close();
  await rm(tmp, { recursive: true, force: true });
}
