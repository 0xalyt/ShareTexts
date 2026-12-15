#!/usr/bin/env node
/**
 * verify-transfer-status — the transfer micro-details people feel during a
 * real send, proved on the forced-relay transport:
 *
 *   · live speed is visible and testable without becoming a screen-reader
 *     announcement storm;
 *   · byte progress is exact, localizable, and keeps its context when paused;
 *   · destructive disconnect copy admits unfinished transfers;
 *   · transfer-adjacent viewer/preview copy is owned by the locale files.
 *
 * Run: URL=http://localhost:3010 node scripts/verify-transfer-status.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, URL, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const errors = [];
const newDevice = async (viewport) => {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    window.RTCPeerConnection = class {
      constructor() { throw new DOMException('Forced relay regression', 'NotSupportedError'); }
    };
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return { context, page };
};

let senderContext;
let receiverContext;
let fixtureDir;
try {
  // Static ownership checks: identical English output cannot prove whether a
  // string came from the dictionaries, so these exact literals must never live
  // in transport/components again.
  const stripComments = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const messageSource = stripComments(readFileSync(new globalThis.URL('../src/components/MessageCard.tsx', import.meta.url), 'utf8'));
  const speedSource = stripComments(readFileSync(new globalThis.URL('../src/lib/speedEngine.ts', import.meta.url), 'utf8'));
  out('transfer copy: byte progress is locale-owned', !messageSource.includes('} of ${formatBytes'));
  out('transfer copy: speed ETA is locale-owned', !speedSource.includes('a few seconds remaining') && !speedSource.includes(' s remaining') && !speedSource.includes(' min remaining'));
  out('transfer copy: viewer and preview copy is locale-owned',
    !messageSource.includes('`View ${a.name}`')
      && !messageSource.includes('`Viewing ${name}`')
      && !messageSource.includes('File kept — no preview available')
      && !messageSource.includes('scroll or pinch to zoom'));

  const senderDevice = await newDevice({ width: 1280, height: 900 });
  const receiverDevice = await newDevice({ width: 390, height: 844 });
  senderContext = senderDevice.context;
  receiverContext = receiverDevice.context;
  const sender = senderDevice.page;
  const receiver = receiverDevice.page;

  await gotoPage(sender, URL, { waitUntil: 'domcontentloaded' });
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(sender);
  await gotoPage(receiver, URL, { waitUntil: 'domcontentloaded' });
  await receiver.getByTestId('home-receive').click();
  await receiver.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(receiver, 'receiver');
  await waitForChat(sender, 'sender');

  const staySwitchBox = await sender.getByTestId('stay-connected-toggle').boundingBox().catch(() => null);
  out('accessibility: the shared switch hit target is at least 44px tall', !!staySwitchBox && staySwitchBox.height >= 44,
    staySwitchBox ? `${Math.round(staySwitchBox.height)}px tall` : 'switch missing');

  // A real multi-chunk image proves the completed-image viewer path before
  // the long transfer begins. Reuse a shipped PNG so the bytes are certainly
  // valid instead of hand-encoding a fixture.
  const png = {
    name: 'status-viewer.png',
    mimeType: 'image/png',
    buffer: readFileSync(new globalThis.URL('../public/brand/app-icon-glyph.png', import.meta.url)),
  };
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles([png]);
  await sender.getByTestId('staged-attachment').waitFor({ timeout: 10000 });
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  // auto-accept: pairing is the consent — nothing to click
  // Image cards deliberately show the picture rather than a filename row;
  // with only this transfer in the room, the transfer group itself is the
  // stable row. Completion is the Download action, while byte integrity stays
  // covered by the dedicated relay/resume gates.
  const imageRow = receiver.locator('[data-transfer-message]').first();
  await imageRow.getByTestId('transfer-download').waitFor({ timeout: 30000 });
  const testidOpen = imageRow.getByTestId('image-viewer-open');
  const openCount = await testidOpen.count();
  out('image viewer: completed image has a stable opening control', openCount === 1);
  const opener = openCount ? testidOpen : imageRow.locator('button[aria-label^="View "]').first();
  await opener.click({ timeout: 5000 }).catch(() => {});
  const viewer = receiver.locator('[role="dialog"][aria-modal="true"]').last();
  const viewerOpen = await viewer.waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  out('image viewer: the opening control reaches the viewer', viewerOpen);
  if (viewerOpen) {
    const label = await viewer.getAttribute('aria-label') || '';
    out('image viewer: dialog name includes the file', label.includes(png.name), label);
    const describedBy = await viewer.getAttribute('aria-describedby');
    const instructions = describedBy ? await receiver.locator(`[id=${JSON.stringify(describedBy)}]`).textContent().catch(() => '') : '';
    out('image viewer: keyboard instructions are exposed to assistive technology',
      /plus/.test(instructions || '') && /minus/.test(instructions || '') && /arrow keys/.test(instructions || '') && /reset/.test(instructions || ''),
      JSON.stringify({ describedBy, instructions }));
    const transform = async () => viewer.locator('img').evaluate(el => {
      const value = getComputedStyle(el).transform;
      if (value === 'none') return { scale: 1, x: 0, y: 0 };
      const matrix = new DOMMatrixReadOnly(value);
      return { scale: matrix.a, x: matrix.e, y: matrix.f };
    });
    const waitTransform = async predicate => receiver.waitForFunction(predicateName => {
      const img = document.querySelector('[role="dialog"][aria-modal="true"] img');
      if (!img) return false;
      const value = getComputedStyle(img).transform;
      const matrix = value === 'none' ? { a: 1, e: 0, f: 0 } : new DOMMatrixReadOnly(value);
      if (predicateName === 'zoomed') return matrix.a > 1;
      if (predicateName === 'zoomedMore') return matrix.a > 1.5;
      if (predicateName === 'zoomedOut') return matrix.a > 1 && matrix.a < 1.5;
      if (predicateName === 'panned') return matrix.e > 0 && matrix.f > 0;
      return matrix.a === 1 && matrix.e === 0 && matrix.f === 0;
    }, predicate, { timeout: 3000 }).then(() => true).catch(() => false);

    await receiver.keyboard.press('Equal');
    const zoomed = await waitTransform('zoomed');
    out('image viewer: keyboard zoom-in works', zoomed, JSON.stringify(await transform()));
    await receiver.keyboard.press('Equal');
    await waitTransform('zoomedMore');
    await receiver.keyboard.press('Minus');
    const zoomedOut = await waitTransform('zoomedOut');
    out('image viewer: keyboard zoom-out works', zoomedOut, JSON.stringify(await transform()));
    await receiver.keyboard.press('ArrowRight');
    await receiver.keyboard.press('ArrowDown');
    const panned = await waitTransform('panned');
    out('image viewer: arrow keys pan while zoomed', panned, JSON.stringify(await transform()));
    await receiver.keyboard.press('r');
    const reset = await waitTransform('reset');
    out('image viewer: keyboard reset restores scale and position', reset, JSON.stringify(await transform()));
    await receiver.keyboard.press('Escape').catch(() => {});
  }

  // 96 MiB creates a real mid-transfer window even on a fast loopback relay,
  // and crosses the production OPFS receive path rather than staying memory-only.
  const big = { name: 'transfer-status-large.bin', mimeType: 'application/octet-stream' };
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-transfer-status-'));
  const bigPath = path.join(fixtureDir, big.name);
  writeFileSync(bigPath, Buffer.alloc(96 * 1024 * 1024, 7));
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles([bigPath]);
  await sender.getByText(big.name, { exact: true }).waitFor({ timeout: 10000 });
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  // auto-accept: pairing is the consent — nothing to click
  const senderRow = sender.locator('[class~="group/msg"]').filter({ has: sender.getByText(big.name, { exact: true }) });
  await senderRow.getByTestId('pause-transfer').waitFor({ timeout: 20000 });

  // Press feedback is immediate, but commitment follows release inside the
  // control. A finger or pointer that slides away must be able to cancel the
  // press — especially important beside a real Cancel action.
  await senderRow.getByTestId('pause-transfer').scrollIntoViewIfNeeded();
  const pauseBox = await senderRow.getByTestId('pause-transfer').boundingBox();
  if (pauseBox) {
    await sender.mouse.move(pauseBox.x + pauseBox.width / 2, pauseBox.y + pauseBox.height / 2);
    await sender.mouse.down();
    await sender.mouse.move(pauseBox.x + pauseBox.width / 2, pauseBox.y - 48, { steps: 4 });
    await sender.mouse.up();
    await sender.waitForTimeout(250);
  }
  out('transfer control: sliding off a press does not commit Pause', !!pauseBox && await senderRow.getByTestId('resume-transfer').count() === 0 && await senderRow.getByTestId('pause-transfer').isVisible());

  const speed = senderRow.getByTestId('transfer-speed');
  const speedVisible = await speed.waitFor({ timeout: 12000 }).then(() => true).catch(() => false);
  out('transfer speed: live throughput is visible and testable', speedVisible);
  if (speedVisible) {
    out('transfer speed: live throughput is not an aria-live announcement storm', await speed.getAttribute('aria-live') === null, `aria-live=${await speed.getAttribute('aria-live')}`);
    const speedText = (await speed.innerText()).replace(/\s+/g, ' ');
    out('transfer speed: throughput names a rate', /(?:B|KB|MB|GB)\/s/.test(speedText), speedText);
  } else {
    out('transfer speed: live throughput is not an aria-live announcement storm', false, 'speed readout missing');
    out('transfer speed: throughput names a rate', false, 'speed readout missing');
  }

  const movingText = (await senderRow.innerText()).replace(/\s+/g, ' ');
  out('transfer progress: byte progress uses exact localized slash copy', /\d(?:[.,]\d)?\s(?:Bytes|KB|MB|GB) \/ \d/.test(movingText), movingText.slice(0, 240));

  const receiverRow = receiver.locator('[class~="group/msg"]').filter({ has: receiver.getByText(big.name, { exact: true }) });
  await senderRow.getByTestId('pause-transfer').focus();
  await sender.keyboard.press('Enter');
  await senderRow.getByTestId('resume-transfer').waitFor({ timeout: 10000 });
  const pauseFocus = await sender.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName ?? 'none');
  out('paused transfer: keyboard focus stays on the pause/resume control', pauseFocus === 'resume-transfer', pauseFocus);
  const pausedBar = senderRow.locator('[role="progressbar"]').first();
  const pausedBarCount = await pausedBar.count();
  out('paused transfer: progress context remains visible', pausedBarCount === 1);
  if (pausedBarCount) {
    const valueText = await pausedBar.getAttribute('aria-valuetext');
    out('paused transfer: assistive technology hears exact progress', typeof valueText === 'string' && valueText.includes(' / '), JSON.stringify(valueText));
  } else {
    out('paused transfer: assistive technology hears exact progress', false, 'progressbar missing');
  }
  const receiverPaused = await receiver.waitForFunction(name => {
    const row = [...document.querySelectorAll('[data-transfer-message]')].find(el => el.textContent?.includes(name));
    return row?.textContent?.includes('Paused ·') === true;
  }, big.name, { timeout: 5000 }).then(() => true).catch(() => false);
  const receiverPausedText = await receiverRow.innerText().then(text => text.replace(/\s+/g, ' ')).catch(() => '');
  out('paused transfer: receiver sees Paused instead of a false Receiving state', receiverPaused, receiverPausedText.slice(0, 180));
  out('paused transfer: receiver cannot override the sender’s pause', await receiverRow.getByTestId('resume-transfer').count() === 0);
  await senderRow.getByTestId('resume-transfer').click();
  await senderRow.getByTestId('pause-transfer').waitFor({ timeout: 10000 });
  const receiverResumed = await receiver.waitForFunction(name => {
    const row = [...document.querySelectorAll('[data-transfer-message]')].find(el => el.textContent?.includes(name));
    return row?.textContent?.includes('Receiving') === true;
  }, big.name, { timeout: 8000 }).then(() => true).catch(() => false);
  out('paused transfer: receiver returns to Receiving when the sender resumes', receiverResumed);
  await senderRow.getByTestId('pause-transfer').click();
  await senderRow.getByTestId('resume-transfer').waitFor({ timeout: 10000 });

  await sender.getByTestId('end-session').click();
  const sheetText = ((await sender.getByTestId('confirm-sheet').innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
  out('disconnect: unfinished transfers get a specific warning', /Transfers are unfinished/.test(sheetText) && /stops them/.test(sheetText), sheetText);
  await sender.getByRole('button', { name: 'Cancel', exact: true }).click().catch(() => {});

  // In-room exclusivity: the global pill exists ONLY for rooms that are not
  // on screen. While the transfer's own room is the view, the room pill and
  // the card carry the truth — a second fixed pill is duplicate chrome.
  const inRoomGlobalPill = await sender.getByTestId('global-transfer-pill').count();
  out('in-room exclusivity: no global transfer pill while the transfer room is on screen', inRoomGlobalPill === 0, `count=${inRoomGlobalPill}`);

  // Off-room navigation continuity: visiting /docs during an unfinished
  // transfer must stay inside the SPA, surface GlobalTransferPill and the
  // tab title, and return straight to the live room without reloading.
  await sender.evaluate(() => { window.__stAlive = true; });
  await sender.evaluate(() => {
    const a = document.createElement('a');
    a.href = '/docs';
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  await sender.waitForURL('**/docs', { timeout: 5000 });
  const stayedSpa = await sender.evaluate(() => window.__stAlive === true);
  out('off-room continuity: in-app /docs link avoids page reload', stayedSpa);
  const globalPill = sender.getByTestId('global-transfer-pill');
  const pillVisible = await globalPill.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
  out('off-room continuity: GlobalTransferPill is visible on /docs', pillVisible);
  const docsTitle = await sender.title();
  out('off-room continuity: tab title reflects transfer while on /docs', docsTitle === '⏸ Transfer paused · ShareTexts', docsTitle);
  await sender.getByTestId('global-transfer-pill-return').click();
  await sender.waitForURL(u => u.pathname === '/', { timeout: 5000 });
  const returnedSpa = await sender.evaluate(() => window.__stAlive === true);
  const resumeStillThere = await senderRow.getByTestId('resume-transfer').waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  out('off-room continuity: pill returns to live room with transfer intact', returnedSpa && resumeStillThere);

  out('transfer status: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('transfer status: flow completed without throwing', false, String(error.stack || error.message).split('\n').slice(0, 3).join(' | '));
} finally {
  await senderContext?.close().catch(() => {});
  await receiverContext?.close().catch(() => {});
  await browser.close();
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}

const passed = results.filter(result => result.ok).length;
console.log(`\nverify-transfer-status: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
