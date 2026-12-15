#!/usr/bin/env node
/**
 * verify-web-share-activation — desktop-Chromium proof for the room's native
 * file-share click path.
 *
 * Desktop Chromium does not ship a real OS share sheet in headless test runs,
 * so this suite installs test doubles for navigator.share/canShare. What it
 * can prove is the part regression-prone code controls:
 *   - canShare({ files }) runs before the tap and gates the action;
 *   - the registered blob path reaches share() within the same gesture burst,
 *     with live activation and without fetching the blob: URL first;
 *   - a rejection that is not user cancellation falls back to a real download;
 *   - a canShare-negative file does not render a Share action at all;
 *   - text sharing reaches share() directly from its action tap.
 *
 * It also measures Chromium's transient-activation lifetime for microtasks,
 * blob: URL reads and a deliberately expired wait. Those measurements are
 * desktop-Chromium facts only, not iOS/Android proof.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { URL as BASE_URL, clickStable, readLiveCode, resolveChrome, showPairingCode } from './lib.mjs';
import { acceptIncomingFile, sendMessage } from './lib/flow.mjs';

const executablePath = resolveChrome();
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {}),
});

function gestureTiming(events, afterIndex = 0) {
  const slice = events.slice(afterIndex);
  const click = slice.find((event) => event.type === 'click');
  const share = slice.find((event) => event.type === 'share');
  return {
    clickAt: click?.at,
    shareAt: share?.at,
    deltaMs: click && share ? Math.round((share.at - click.at) * 100) / 100 : null,
  };
}

async function gotoPatiently(page, base) {
  // verify-browser warms Vite before launching this gate, but a cold dependency
  // re-optimization can still hold the first response for longer than one user-
  // scale navigation timeout on this repository's Freebuff mirror. That is a
  // test-server fact, not room behavior; give the navigation the same patience
  // the warm-up phase already gives the server.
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

/** Same room-create flow as scripts/lib/flow.mjs, with clicks that survive a
 *  cold Vite dependency reload. The generic helper deliberately uses product-
 *  scale timeouts for production smoke tests; this focused diagnostic owns a
 *  private ephemeral server and must not turn optimizer noise into a Web Share
 *  result. */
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

async function waitForChatPatiently(page, label) {
  try {
    await page.getByTestId('composer').first().waitFor({ timeout: 60000 });
  } catch (error) {
    throw new Error(`${label} did not reach chat view in 60s`, { cause: error });
  }
}

async function measureActivation() {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><button id="go">go</button>');
  await page.evaluate(() => {
    window.activationProbe = async (kind) => {
      const before = navigator.userActivation?.isActive;
      const t0 = performance.now();
      if (kind === 'microtask') await Promise.resolve();
      if (kind === 'blob-64mb') {
        const url = URL.createObjectURL(new Blob([new Uint8Array(64 * 1024 * 1024)], { type: 'application/octet-stream' }));
        await (await fetch(url)).blob();
        URL.revokeObjectURL(url);
      }
      if (kind === 'expired') await new Promise((resolve) => setTimeout(resolve, 5500));
      return {
        before,
        after: navigator.userActivation?.isActive,
        ms: Math.round((performance.now() - t0) * 10) / 10,
      };
    };
  });
  const results = {};
  for (const kind of ['microtask', 'blob-64mb', 'expired']) {
    await page.evaluate((kind) => {
      window.activationResult = null;
      document.getElementById('go').onclick = async () => {
        window.activationResult = await window.activationProbe(kind);
      };
    }, kind);
    await page.click('#go');
    await page.waitForFunction(() => window.activationResult !== null, null, { timeout: 8000 });
    results[kind] = await page.evaluate(() => window.activationResult);
    await page.waitForTimeout(150);
  }
  await page.close();
  return results;
}

/** Receive is a client-rendered control: visible does not yet mean its React
 *  listener is attached on a cold Vite graph. Retry the opening tap until the
 *  code entry actually appears, then use the same six-digit flow as the shared
 *  pairing helper. */
async function joinRoomPatiently(page, base, code) {
  await gotoPatiently(page, base);
  const receive = page.getByTestId('home-receive');
  await receive.waitFor({ timeout: 20000 });
  const otpInputs = page.locator('[data-testid="join-code-input"] input');
  const deadline = Date.now() + 20000;
  for (;;) {
    if (await otpInputs.first().isVisible().catch(() => false)) break;
    if (Date.now() > deadline) {
      const diagnostic = await page.evaluate(() => ({
        receiveVisible: Boolean(document.querySelector('[data-testid="home-receive"]')?.checkVisibility()),
        receiveScreen: Boolean(document.querySelector('[data-testid="receive-screen"]')),
        otpCells: document.querySelectorAll('[data-testid="join-code-input"] input').length,
        body: document.body.innerText.slice(0, 400),
      })).catch((error) => ({ evaluateError: error.message }));
      throw new Error(`Receive tap never produced the six-digit code input; ${JSON.stringify(diagnostic)}`);
    }
    if (await receive.isVisible().catch(() => false)) await clickStable(page, receive, 3);
    await page.waitForTimeout(400);
  }
  await otpInputs.first().click();
  await page.keyboard.type(code, { delay: 60 });
  try {
    await page.waitForSelector('[data-testid="room-panel"], [data-testid="send"]', { timeout: 30000 });
  } catch {
    const values = await page.locator('[data-testid="join-code-input"] input').evaluateAll((els) => els.map((el) => el.value)).catch(() => []);
    const body = await page.locator('body').innerText().catch(() => '');
    throw new Error(`join did not complete; cells=${JSON.stringify(values)}; body=${body.slice(0, 500).replace(/\n/g, ' | ')}`);
  }
}

// Playwright serializes this function into each device context. The two room
// participants need separate storage partitions; sharing one context makes the
// second tab auto-resume the first tab's room before it can show Receive.
function installWebShareProbe() {
  window.__webShareProbe = {
    calls: [],
    canShareCalls: [],
    events: [],
    blobFetches: [],
    shareMode: 'resolve',
  };
  const nativeFetch = window.fetch?.bind(window);
  if (nativeFetch) {
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.startsWith('blob:')) window.__webShareProbe.blobFetches.push(url);
      return nativeFetch(input, init);
    };
  }
  Object.defineProperty(Navigator.prototype, 'canShare', {
    configurable: true,
    value(data) {
      const file = data?.files?.[0];
      window.__webShareProbe.canShareCalls.push({
        active: navigator.userActivation?.isActive ?? null,
        file: file ? { name: file.name, type: file.type, size: file.size } : null,
      });
      return Boolean(file && file.type === 'text/plain');
    },
  });
  Object.defineProperty(Navigator.prototype, 'share', {
    configurable: true,
    value(data) {
      window.__webShareProbe.events.push({ type: 'share', at: performance.now() });
      const file = data?.files?.[0];
      window.__webShareProbe.calls.push({
        active: navigator.userActivation?.isActive ?? null,
        title: data?.title ?? null,
        text: data?.text ?? null,
        file: file ? { name: file.name, type: file.type, size: file.size } : null,
      });
      if (window.__webShareProbe.shareMode === 'not-allowed') {
        return Promise.reject(new DOMException('activation expired', 'NotAllowedError'));
      }
      if (window.__webShareProbe.shareMode === 'abort') {
        return Promise.reject(new DOMException('sheet dismissed', 'AbortError'));
      }
      return Promise.resolve();
    },
  });
  const instrumentGesture = (event) => {
    const target = event.target instanceof Element
      ? event.target.closest('[data-testid="transfer-share"], [data-testid="action-share"]')
      : null;
    if (!target) return;
    if (event.type === 'pointerdown' && target.getAttribute('data-testid') !== 'transfer-share') return;
    window.__webShareProbe.events.push({ type: 'click', at: performance.now() });
  };
  // Attachment keycaps deliberately invoke on pointerdown for immediate
  // press response; the actions-menu Share item is an ordinary click. Timings
  // plus the blob-fetch log are the useful browser proof here: microtasks can
  // legally run between capture and bubble listeners, so a naive microtask
  // ordering probe cannot distinguish React's root listener from an await.
  document.addEventListener('pointerdown', instrumentGesture, true);
  document.addEventListener('click', instrumentGesture, true);
}

const contextOptions = { acceptDownloads: true, reducedMotion: 'reduce', locale: 'en' };
// Phone-sized contexts keep the landing page's desktop-only QR preview out of
// the pairing race. That preview creates a real temporary room on wide
// viewports; whether the probe reaches Receive before or after it is timing,
// not the Web Share behavior under test. The browser engine is still desktop
// Chromium — only the layout width is phone-sized.
const phoneViewport = { viewport: { width: 390, height: 844 } };
const senderContext = await browser.newContext({ ...contextOptions, ...phoneViewport });
const receiverContext = await browser.newContext({ ...contextOptions, ...phoneViewport });
await senderContext.addInitScript(installWebShareProbe);
await receiverContext.addInitScript(installWebShareProbe);

try {
  const sender = await senderContext.newPage();
  const receiver = await receiverContext.newPage();
  const { code } = await createRoomPatiently(sender, BASE_URL);
  await joinRoomPatiently(receiver, BASE_URL, code);
  await waitForChatPatiently(sender, 'A');
  await waitForChatPatiently(receiver, 'B');

  const shareableFile = {
    name: 'share-probe.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('bytes already held by the object URL'),
  };
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles(shareableFile);
  await sender.getByText(shareableFile.name, { exact: true }).waitFor();
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  await acceptIncomingFile(receiver, shareableFile.name);

  const row = receiver.locator('[data-transfer-message]').filter({ hasText: shareableFile.name }).last();
  await row.getByTestId('transfer-share').waitFor();
  const gatedBeforeClick = await receiver.evaluate(() => window.__webShareProbe.canShareCalls.some((call) =>
    call.file?.name === 'share-probe.txt' && call.file.type === 'text/plain' && call.file.size > 0));
  assert.equal(gatedBeforeClick, true, 'canShare({ files }) did not run before the share tap');

  const eventsBefore = await receiver.evaluate(() => window.__webShareProbe.events.length);
  const blobFetchesBefore = await receiver.evaluate(() => window.__webShareProbe.blobFetches.length);
  let sawDownload = false;
  receiver.on('download', () => { sawDownload = true; });
  await row.getByTestId('transfer-share').click();
  await receiver.waitForFunction(() => window.__webShareProbe.calls.length > 0);
  const firstCall = await receiver.evaluate(() => window.__webShareProbe.calls[0]);
  assert.equal(firstCall.active, true, 'share() was called without transient activation');
  assert.deepEqual(firstCall.file, {
    name: 'share-probe.txt',
    type: 'text/plain',
    size: shareableFile.buffer.length,
  });
  assert.equal(firstCall.title, 'share-probe.txt');
  const firstGesture = gestureTiming(await receiver.evaluate(() => window.__webShareProbe.events), eventsBefore);
  assert.notEqual(firstGesture.deltaMs, null, 'the share tap did not reach the navigator.share test double');
  assert.ok(firstGesture.deltaMs < 20, `share() was too far from the gesture (${firstGesture.deltaMs}ms)`);
  assert.equal(
    await receiver.evaluate(() => window.__webShareProbe.blobFetches.length),
    blobFetchesBefore,
    'the prepared share path fetched the blob URL before calling navigator.share',
  );
  await row.getByText('Shared', { exact: true }).waitFor({ timeout: 1500 });
  assert.equal(sawDownload, false, 'the successful synchronous share unexpectedly fell back to download');
  console.log(`PASS file share: canShare pre-gated; share() ran ${firstGesture.deltaMs}ms from the gesture with live activation, no blob fetch, and real file metadata`);

  const unsupportedFile = {
    name: 'share-probe.bin',
    mimeType: 'application/x-share-probe',
    buffer: Buffer.from('unsupported share type'),
  };
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles(unsupportedFile);
  await sender.getByText(unsupportedFile.name, { exact: true }).waitFor();
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  await acceptIncomingFile(receiver, unsupportedFile.name);
  const unsupportedRow = receiver.locator('[data-transfer-message]').filter({ hasText: unsupportedFile.name }).last();
  await unsupportedRow.getByTestId('transfer-download').waitFor();
  assert.equal(await unsupportedRow.getByTestId('transfer-share').count(), 0, 'canShare-negative file still rendered a Share action');
  console.log('PASS canShare gate: unsupported file keeps Download as the action and hides Share');

  const fallbackFile = {
    name: 'share-fallback.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('fallback bytes'),
  };
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory])').setInputFiles(fallbackFile);
  await sender.getByText(fallbackFile.name, { exact: true }).waitFor();
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  await acceptIncomingFile(receiver, fallbackFile.name);
  const fallbackRow = receiver.locator('[data-transfer-message]').filter({ hasText: fallbackFile.name }).last();
  await fallbackRow.getByTestId('transfer-share').waitFor();
  await receiver.evaluate(() => { window.__webShareProbe.shareMode = 'not-allowed'; });
  const downloadPromise = receiver.waitForEvent('download', { timeout: 5000 });
  await fallbackRow.getByTestId('transfer-share').click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), fallbackFile.name);
  await receiver.waitForTimeout(150);
  assert.equal(await fallbackRow.getByText('Shared', { exact: true }).count(), 0, 'a rejected share claimed success');
  console.log('PASS fallback: a non-cancellation share rejection produced the real download and no success state');

  await receiver.evaluate(() => { window.__webShareProbe.shareMode = 'abort'; });
  const abortCallsBefore = await receiver.evaluate(() => window.__webShareProbe.calls.length);
  let abortDownload = false;
  const markAbortDownload = () => { abortDownload = true; };
  receiver.on('download', markAbortDownload);
  await fallbackRow.getByTestId('transfer-share').click();
  await receiver.waitForFunction((count) => window.__webShareProbe.calls.length > count, abortCallsBefore);
  await receiver.waitForTimeout(400);
  receiver.off('download', markAbortDownload);
  assert.equal(abortDownload, false, 'a dismissed share sheet unexpectedly fell back to download');
  assert.equal(await fallbackRow.getByText('Shared', { exact: true }).count(), 0, 'a dismissed share sheet claimed success');
  console.log('PASS cancellation: AbortError neither downloaded nor claimed Shared');

  await receiver.evaluate(() => { window.__webShareProbe.shareMode = 'resolve'; });
  const text = 'text share activation probe';
  await sendMessage(sender, text);
  const textRow = receiver.locator('[data-message-row]').filter({ hasText: text }).last();
  await textRow.waitFor();
  const textEventsBefore = await receiver.evaluate(() => window.__webShareProbe.events.length);
  const textCallsBefore = await receiver.evaluate(() => window.__webShareProbe.calls.length);
  await textRow.click({ button: 'right' });
  await receiver.getByTestId('action-share').click();
  await receiver.waitForFunction((count) => window.__webShareProbe.calls.length > count, textCallsBefore);
  const textGesture = gestureTiming(await receiver.evaluate(() => window.__webShareProbe.events), textEventsBefore);
  assert.notEqual(textGesture.deltaMs, null, 'the text Share action did not reach the navigator.share test double');
  assert.ok(textGesture.deltaMs < 20, `text share was too far from the gesture (${textGesture.deltaMs}ms)`);
  const textCall = await receiver.evaluate((count) => window.__webShareProbe.calls[count], textCallsBefore);
  assert.equal(textCall.text, text);
  assert.equal(textCall.active, true);
  console.log(`PASS text share: invokes navigator.share ${textGesture.deltaMs}ms from the action tap`);

  const activation = await measureActivation();
  assert.equal(activation.microtask.after, true);
  assert.equal(activation['blob-64mb'].after, true);
  assert.equal(activation.expired.after, false);
  console.log(`PASS activation measurement: microtask ${activation.microtask.ms}ms active=${activation.microtask.after}; blob64 ${activation['blob-64mb'].ms}ms active=${activation['blob-64mb'].after}; 5.5s ${activation.expired.ms}ms active=${activation.expired.after}`);
  console.log('PASS web-share activation probe (desktop Chromium; native mobile sheets still need physical-device verification)');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await senderContext.close().catch(() => {});
  await receiverContext.close().catch(() => {});
  await browser.close();
}
