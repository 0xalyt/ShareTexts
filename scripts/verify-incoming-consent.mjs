#!/usr/bin/env node
/**
 * verify-incoming-consent — proves per-sender room file consent in real browsers:
 *   1. First file from an unapproved sender prompts once; no automatic browser download occurs.
 *   2. Accepting once (remember-sender checked by default) approves queued batch items and
 *      later files from that sender in the same room with zero repeat prompts.
 *   3. A second unapproved sender in the same room still prompts.
 *   4. Unchecking "Accept future files from {name} in this room" accepts only that one file
 *      and prompts again on the next file from that sender.
 *   5. Declining a multi-file batch from an unapproved sender dismisses the whole batch in
 *      one click without approving that sender.
 *   6. Reloading the receiver clears in-memory sender trust so the next file asks again.
 *
 * Run: URL=http://localhost:3010 node scripts/verify-incoming-consent.mjs
 */
import { launchBrowser, URL, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const errors = [];
const newDevice = async (viewport = { width: 1280, height: 900 }) => {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    window.RTCPeerConnection = class {
      constructor() { throw new DOMException('Forced relay consent test', 'NotSupportedError'); }
    };
  });
  await context.route(/workers\.dev/, route => route.abort());
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return { context, page };
};

const sendFiles = async (page, files) => {
  await page.locator('input[multiple]:not([accept])').setInputFiles(files);
  await page.getByText(files[files.length - 1].name, { exact: true }).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
};

let ctxA, ctxB, ctxC;
try {
  const devA = await newDevice({ width: 1280, height: 900 });
  const devB = await newDevice({ width: 390, height: 844 });
  const devC = await newDevice({ width: 1280, height: 900 });
  ctxA = devA.context; ctxB = devB.context; ctxC = devC.context;
  const A = devA.page, B = devB.page, C = devC.page;

  let unexpectedDownloads = 0;
  B.on('download', () => { unexpectedDownloads++; });

  await gotoPage(A, URL);
  await A.getByTestId('home-send').click();
  const code = await readLiveCode(A);

  await gotoPage(B, URL);
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(A, 'A');
  await waitForChat(B, 'B');

  // 1. First file from Sender A prompts once with remember-sender checked by default.
  await sendFiles(A, [
    { name: 'alpha-1.txt', mimeType: 'text/plain', buffer: Buffer.from('alpha one') },
    { name: 'alpha-2.txt', mimeType: 'text/plain', buffer: Buffer.from('alpha two') },
  ]);
  await B.getByTestId('incoming-file-offer').waitFor({ timeout: 15000 });
  const rememberChecked = await B.getByTestId('incoming-file-remember').isChecked();
  out('consent: first file from sender A prompts with remember-sender checked by default', rememberChecked);
  await B.getByTestId('incoming-file-accept').click();

  for (const name of ['alpha-1.txt', 'alpha-2.txt']) {
    const row = B.locator('[data-transfer-message]').filter({ hasText: name });
    await row.getByTestId('transfer-download').waitFor({ timeout: 20000 });
  }
  out('consent: one Accept approves a multi-file batch without repeating the prompt',
    (await B.getByTestId('incoming-file-offer').count()) === 0);

  // 2. Subsequent file from Sender A arrives directly without prompting again.
  await sendFiles(A, [
    { name: 'alpha-3.txt', mimeType: 'text/plain', buffer: Buffer.from('alpha three') },
  ]);
  const alpha3Row = B.locator('[data-transfer-message]').filter({ hasText: 'alpha-3.txt' });
  await alpha3Row.getByTestId('transfer-download').waitFor({ timeout: 20000 });
  out('consent: later files from approved sender A arrive without prompting again',
    (await B.getByTestId('incoming-file-offer').count()) === 0);

  // 3. Third device (Sender C, unapproved) joins and sends a file -> MUST prompt!
  await gotoPage(C, URL);
  await C.getByTestId('home-receive').click();
  await C.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(C, 'C');
  await C.waitForTimeout(800);

  await sendFiles(C, [
    { name: 'charlie-1.txt', mimeType: 'text/plain', buffer: Buffer.from('charlie one') },
  ]);
  const cPrompted = await B.getByTestId('incoming-file-offer').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  out('consent: a different unapproved sender in the same room still prompts', cPrompted);

  // 4. Uncheck remember-sender -> accepts only charlie-1.txt, next file from C prompts again.
  await B.getByTestId('incoming-file-remember').uncheck();
  await B.getByTestId('incoming-file-accept').click();
  await B.locator('[data-transfer-message]').filter({ hasText: 'charlie-1.txt' }).getByTestId('transfer-download').waitFor({ timeout: 20000 });

  await sendFiles(C, [
    { name: 'charlie-2.txt', mimeType: 'text/plain', buffer: Buffer.from('charlie two') },
    { name: 'charlie-3.txt', mimeType: 'text/plain', buffer: Buffer.from('charlie three') },
  ]);
  const cPromptedAgain = await B.getByTestId('incoming-file-offer').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  out('consent: unchecking remember-sender keeps prompting for that sender', cPromptedAgain);

  // 5. Declining a 2-file batch from C dismisses both queued offers in one click.
  await B.getByText('+1 more').waitFor({ timeout: 10000 });
  await B.getByTestId('incoming-file-decline').click();
  await B.waitForTimeout(600);
  out('consent: declining a batch from an unapproved sender dismisses all queued offers at once',
    (await B.getByTestId('incoming-file-offer').count()) === 0);

  // Dismiss C's broadcast offers on A before A sends its post-reload file.
  if (await A.getByTestId('incoming-file-decline').isVisible().catch(() => false)) {
    await A.getByTestId('incoming-file-decline').click();
    await A.getByTestId('incoming-file-offer').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }

  // 6. Reloading receiver B clears in-memory sender trust -> next file from A prompts again.
  await B.reload({ waitUntil: 'domcontentloaded' });
  await waitForChat(B, 'B after reload');
  await B.waitForTimeout(800);
  await sendFiles(A, [
    { name: 'alpha-after-reload.txt', mimeType: 'text/plain', buffer: Buffer.from('after reload') },
  ]);
  const promptedAfterReload = await B.getByTestId('incoming-file-offer').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  out('consent: reloading the receiver resets in-memory sender approval', promptedAfterReload);
  if (promptedAfterReload) {
    await B.getByTestId('incoming-file-accept').click();
    await B.locator('[data-transfer-message]').filter({ hasText: 'alpha-after-reload.txt' }).getByTestId('transfer-download').waitFor({ timeout: 20000 });
  }

  out('consent: no automatic browser downloads occurred during any receive', unexpectedDownloads === 0, `downloads=${unexpectedDownloads}`);
  out('consent: zero page errors', errors.length === 0, errors.join(' | '));
} finally {
  await ctxA?.close().catch(() => {});
  await ctxB?.close().catch(() => {});
  await ctxC?.close().catch(() => {});
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
if (failed.length) {
  console.error(`\n${failed.length}/${results.length} incoming consent checks failed`);
  process.exit(1);
}
console.log(`\nALL ${results.length} incoming consent checks passed`);
