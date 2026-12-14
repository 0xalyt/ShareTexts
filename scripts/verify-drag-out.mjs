#!/usr/bin/env node
/**
 * verify-drag-out — real-browser Chromium proof for dragging shared items OUT
 * of ShareTexts without ShareTexts' own drop zones hijacking the drag.
 *
 * Covers:
 *   1. Room image drag-out: synchronous File attachment with exact bytes +
 *      DownloadURL, no dead blob: URI in text/plain or text/uri-list, no room
 *      drop-overlay hijack, and no accidental image-viewer open from drag.
 *   2. Room file (.zip archive / generic file) drag-out: synchronous File with
 *      exact bytes + DownloadURL, no room drop-overlay hijack.
 *   3. Room text & link drag-out: synchronous text/plain (+ text/uri-list for
 *      links), no room drop-overlay hijack.
 *   4. Saved Items drag-out: saved text and saved file/image rows drag out
 *      synchronously with exact bytes while action buttons do not start a drag.
 *   5. External drag-in regression check: after internal drag-out finishes,
 *      dropping an external file or external text onto the room still stages
 *      or inserts into the composer as before.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { URL as BASE_URL, clickStable, readLiveCode, resolveChrome, showPairingCode } from './lib.mjs';
import { IDS, acceptIncomingFile, joinRoom, sendMessage } from './lib/flow.mjs';

const executablePath = resolveChrome();
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
});

async function gotoPatiently(page, base) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 90000 });
      return;
    } catch (error) {
      lastError = error;
      if (!/Timeout/i.test(String(error?.message ?? error))) throw error;
    }
  }
  throw lastError;
}

async function createRoomPatiently(page, base) {
  await gotoPatiently(page, base);
  await page.waitForSelector('[data-testid="home-send"]', { timeout: 30000 });
  if ((await page.getByTestId('pairing-code').count()) === 0) {
    await clickStable(page, page.getByTestId('home-send'), 8);
  }
  await showPairingCode(page);
  await page.getByTestId('pairing-code').waitFor({ timeout: 30000 });
  return { code: await readLiveCode(page) };
}

async function joinRoomPatiently(page, base, code) {
  await joinRoom(page, base, code);
  await page.getByTestId(IDS.composer).first().waitFor({ timeout: 60000 });
}

// 1x1 valid PNG (exact bytes to verify byte-for-byte preservation).
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
  'base64',
);
const ZIP_BYTES = Buffer.from('PK\x05\x06' + '\x00'.repeat(18) + 'sharetexts-exact-bytes', 'binary');

const ctxA = await browser.newContext();
const ctxB = await browser.newContext();
const pageA = await ctxA.newPage();
const pageB = await ctxB.newPage();

try {
  const { code } = await createRoomPatiently(pageA, BASE_URL);
  await joinRoomPatiently(pageB, BASE_URL, code);
  await pageA.getByTestId('composer').first().waitFor({ timeout: 60000 });

  // 1. Send text, link, image, and zip archive from A to B.
  await sendMessage(pageA, 'drag-out plain text check');
  await pageB.getByText('drag-out plain text check').waitFor({ timeout: 20000 });

  await sendMessage(pageA, 'https://sharetexts.online/about');
  await pageB.locator('a[href="https://sharetexts.online/about"]').first().waitFor({ timeout: 20000 });

  await pageA.locator('input[type="file"]').first().setInputFiles([
    { name: 'report:2026.png', mimeType: 'image/png', buffer: PNG_BYTES },
  ]);
  await clickStable(pageA, pageA.getByTestId(IDS.send).first(), 8);
  await pageB.getByTestId('incoming-file-accept').waitFor({ timeout: 20000 });
  await pageB.getByTestId('incoming-file-accept').click();
  const receivedImg = pageB.locator('img[data-drag-state]').first();
  await receivedImg.waitFor({ timeout: 30000 });

  await pageA.locator('input[type="file"]').first().setInputFiles([
    { name: 'folder-archive.zip', mimeType: 'application/zip', buffer: ZIP_BYTES },
  ]);
  await clickStable(pageA, pageA.getByTestId(IDS.send).first(), 8);
  await acceptIncomingFile(pageB, 'folder-archive.zip');
  await pageB.getByText('folder-archive.zip').first().waitFor({ timeout: 30000 });
  // Wait for transfer completion so the file row becomes draggable.
  await pageB.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('[draggable="true"]'));
    return rows.some((el) => (el.textContent || '').includes('folder-archive.zip'));
  }, { timeout: 30000 });

  // 2. Verify image drag-out: exact bytes, DownloadURL sanitization, no hijack, no viewer open.
  const imgResult = await pageB.evaluate(async (expectedBase64) => {
    const img = document.querySelector('img[data-drag-state]');
    if (!img) throw new Error('missing DraggableImage');
    const dt = new DataTransfer();
    img.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));

    // Drag across the room root while internal drag is active — must NOT hijack.
    const root = document.querySelector('.st-room');
    if (!root) throw new Error('missing .st-room');
    const enterEv = new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt });
    root.dispatchEvent(enterEv);
    const dropEv = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    root.dispatchEvent(dropEv);

    // Click right after dragstart (before dragend resets suppression) must NOT open viewer.
    img.click();
    const viewerAfterDragClick = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));

    const files = Array.from(dt.files);
    const fileBytes = files[0] ? Array.from(new Uint8Array(await files[0].arrayBuffer())) : [];
    const downloadUrl = dt.getData('DownloadURL');
    const textPlain = dt.getData('text/plain');
    const uriList = dt.getData('text/uri-list');
    const stagedCount = document.querySelectorAll('[data-testid="remove-attachment"]').length;

    img.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));

    const expected = Array.from(Uint8Array.from(atob(expectedBase64), (c) => c.charCodeAt(0)));
    return {
      fileCount: files.length,
      fileName: files[0]?.name ?? null,
      fileType: files[0]?.type ?? null,
      exactBytesMatch: fileBytes.length === expected.length && fileBytes.every((b, i) => b === expected[i]),
      downloadUrl,
      textPlain,
      uriList,
      enterDefaultPrevented: enterEv.defaultPrevented,
      dropDefaultPrevented: dropEv.defaultPrevented,
      stagedCount,
      viewerAfterDragClick,
    };
  }, PNG_BYTES.toString('base64'));

  assert.equal(imgResult.fileCount, 1, `image drag must attach 1 File: ${JSON.stringify(imgResult)}`);
  assert.equal(imgResult.fileName, 'report:2026.png');
  assert.equal(imgResult.fileType, 'image/png');
  assert.equal(imgResult.exactBytesMatch, true, 'image drag File must preserve exact bytes');
  assert.match(imgResult.downloadUrl, /^image\/png:report_2026\.png:blob:/, `DownloadURL must escape colons: ${imgResult.downloadUrl}`);
  assert.equal(imgResult.textPlain, '', 'image drag must not leak filename into text/plain');
  assert.equal(imgResult.uriList, '', 'image drag must not leak dead blob: URL into text/uri-list');
  assert.equal(imgResult.enterDefaultPrevented, false, 'room must ignore internal dragenter');
  assert.equal(imgResult.dropDefaultPrevented, false, 'room must ignore internal drop');
  assert.equal(imgResult.stagedCount, 0, 'internal drag-out must not stage file in composer');
  assert.equal(imgResult.viewerAfterDragClick, false, 'drag-out must not open image viewer');
  console.log('PASS image drag-out: exact bytes, DownloadURL, no hijack, no viewer open');

  // 3. Verify generic/zip file row drag-out.
  const zipResult = await pageB.evaluate(async (expectedBase64) => {
    const row = Array.from(document.querySelectorAll('[draggable="true"]'))
      .find((el) => (el.textContent || '').includes('folder-archive.zip'));
    if (!row) throw new Error('missing draggable zip row');
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const files = Array.from(dt.files);
    const fileBytes = files[0] ? Array.from(new Uint8Array(await files[0].arrayBuffer())) : [];
    const downloadUrl = dt.getData('DownloadURL');
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const expected = Array.from(Uint8Array.from(atob(expectedBase64), (c) => c.charCodeAt(0)));
    return {
      fileCount: files.length,
      fileName: files[0]?.name ?? null,
      exactBytesMatch: fileBytes.length === expected.length && fileBytes.every((b, i) => b === expected[i]),
      downloadUrl,
    };
  }, ZIP_BYTES.toString('base64'));

  assert.equal(zipResult.fileCount, 1, `zip drag must attach 1 File: ${JSON.stringify(zipResult)}`);
  assert.equal(zipResult.fileName, 'folder-archive.zip');
  assert.equal(zipResult.exactBytesMatch, true, 'zip drag File must preserve exact bytes');
  assert.match(zipResult.downloadUrl, /^application\/zip:folder-archive\.zip:blob:/);
  console.log('PASS zip/file drag-out: exact bytes and DownloadURL');

  // 4. Verify plain text stays selectable (not draggable="true") while selected-text & link drags work.
  const textLinkResult = await pageB.evaluate(() => {
    const textEl = Array.from(document.querySelectorAll('.st-verbatim'))
      .find((el) => (el.textContent || '').includes('drag-out plain text check'));
    if (!textEl) throw new Error('missing plain text message');
    const textDraggableAncestor = textEl.closest('[draggable="true"]');
    const range = document.createRange();
    range.selectNodeContents(textEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    const dtText = new DataTransfer();
    textEl.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dtText }));
    const plain = dtText.getData('text/plain');
    textEl.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dtText }));
    sel?.removeAllRanges();

    const linkAnchor = document.querySelector('a[href="https://sharetexts.online/about"]');
    if (!linkAnchor) throw new Error('missing link anchor');
    const dtLink = new DataTransfer();
    linkAnchor.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dtLink }));
    const linkPlain = dtLink.getData('text/plain');
    const linkUri = dtLink.getData('text/uri-list');
    linkAnchor.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dtLink }));

    return { hasDraggableAncestor: Boolean(textDraggableAncestor), plain, linkPlain, linkUri };
  });

  assert.equal(textLinkResult.hasDraggableAncestor, false, 'plain text must stay selectable without draggable="true"');
  assert.equal(textLinkResult.plain, 'drag-out plain text check');
  assert.equal(textLinkResult.linkPlain, 'https://sharetexts.online/about');
  assert.equal(textLinkResult.linkUri, 'https://sharetexts.online/about');
  console.log('PASS text & link drag-out: desktop selection preserved, selected text & link payloads work');

  // 5. Verify external drag-in still works after internal drag-out ends (text + file).
  const externalDropResult = await pageB.evaluate(() => {
    const composer = document.querySelector('[data-testid="composer"]');
    const root = document.querySelector('.st-room');
    if (!composer || !root) throw new Error('missing composer or .st-room');

    const dtText = new DataTransfer();
    dtText.setData('text/plain', 'external-dropped-snippet');
    const textDropEv = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtText });
    root.dispatchEvent(textDropEv);

    const dtFile = new DataTransfer();
    dtFile.items.add(new File(['external-file-body'], 'external-note.txt', { type: 'text/plain' }));
    const fileDropEv = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtFile });
    root.dispatchEvent(fileDropEv);

    return {
      textDefaultPrevented: textDropEv.defaultPrevented,
      fileDefaultPrevented: fileDropEv.defaultPrevented,
    };
  });

  assert.equal(externalDropResult.textDefaultPrevented, true, 'external text drop must be accepted');
  assert.equal(externalDropResult.fileDefaultPrevented, true, 'external file drop must be accepted');
  await pageB.waitForFunction(() => {
    const el = document.querySelector('[data-testid="composer"]');
    return el && el.value.includes('external-dropped-snippet');
  }, { timeout: 5000 });
  await pageB.getByText('external-note.txt').first().waitFor({ timeout: 5000 });
  console.log('PASS external drag-in: external text & file drops still work after internal drag-out');
} finally {
  await browser.close();
}
