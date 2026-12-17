#!/usr/bin/env node
/**
 * verify-quickshare-bridge — browser-control proof for native Quick Share
 * receiving. A real loopback Quick Share sender performs the UKEY2/protocol
 * transfer against the companion; the browser must expose the sender, PIN,
 * consent, progress completion, and received payload without a terminal.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-quickshare-bridge.mjs
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { QuickShareBridgeRuntime } from '../bridge/src/control/runtime.js';
import { QuickShareLoopbackSender } from '../bridge/src/sender.js';
import { chromium } from 'playwright';

import { launchBrowser, resolveChrome } from './lib.mjs';

const BASE = process.env.BASE_URL || process.env.URL || 'http://localhost:3010';
const BASE_PORT = new URL(BASE).port || '80';
const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

async function until(fn, timeoutMs = 10_000, every = 180) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, every));
  }
  return null;
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-quickshare-ui-'));
const inputDir = path.join(root, 'input');
const stagingDir = path.join(root, 'received');
await fs.mkdir(inputDir, { recursive: true });
const source = Buffer.from(`browser consent quick share ${'y'.repeat(8191)}`);
await fs.writeFile(path.join(inputDir, 'browser-note.txt'), source);

const runtime = new QuickShareBridgeRuntime({
  deviceName: 'ShareTexts Test Laptop',
  receiver: {
    host: '127.0.0.1',
    port: 0,
    stagingDir,
    advertise: false,
  },
  control: {
    host: '127.0.0.1',
    port: 47653,
    allowedOrigins: ['https://sharetexts.online', `http://sharetexts-lna.test:${BASE_PORT}`],
    allowLocalhostOrigins: true,
  },
});

const browser = await launchBrowser();
const errors = [];
let page;
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'en' });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByTestId('home-receive').click();
  await page.getByTestId('quickshare-card').waitFor({ timeout: 15000 });
  out('quickshare card: Receive explains native Quick Share receiving', await page.getByTestId('quickshare-card').isVisible());
  out('quickshare card: helper download is offered before any probing or permission prompt', await page.getByTestId('quickshare-download-helper').isVisible());
  await page.getByTestId('quickshare-download-helper').click();
  const downloadInstructions = await until(async () => {
    const text = await page.getByTestId('quickshare-card').innerText().catch(() => '');
    return text.includes('Open the Start file in the zip') && text.includes('this page connects itself');
  }, 3000);
  out('quickshare card: downloading the helper immediately reveals commandless setup instructions', !!downloadInstructions,
    await page.getByTestId('quickshare-card').innerText().catch(() => 'missing'));

  await runtime.start();
  // Auto-connect is the design: the card should connect itself the moment the
  // helper appears. The connect click is only a fallback for slow probes.
  await page.waitForTimeout(2500);
  const connectButton = page.getByTestId('quickshare-connect');
  if (await connectButton.isVisible().catch(() => false)) await connectButton.click().catch(() => {});
  const connected = await until(async () => {
    const name = await page.getByTestId('quickshare-visible-name').textContent().catch(() => null);
    return name?.includes('ShareTexts Test Laptop');
  }, 8000);
  out('quickshare card: browser discovers the loopback companion without commands', !!connected,
    await page.getByTestId('quickshare-card').innerText().catch(() => 'missing'));
  const connectedText = await page.getByTestId('quickshare-card').innerText().catch(() => '');
  out('quickshare card: the visible switch is labeled for sighted users', connectedText.includes('Visible in Quick Share'), connectedText);
  out('quickshare card: connected guidance includes choosing this computer', connectedText.includes('then this computer'), connectedText);

  const visibility = page.getByTestId('quickshare-visibility');
  await visibility.click();
  const hidden = await until(async () => (await visibility.getAttribute('aria-checked')) === 'false', 4000);
  out('quickshare card: visibility can be switched off from the browser', !!hidden);
  await visibility.click();
  const visibleAgain = await until(async () => (await visibility.getAttribute('aria-checked')) === 'true', 4000);
  out('quickshare card: visibility can be switched back on from the browser', !!visibleAgain);

  await runtime.stop();
  const missing = await until(async () => {
    const text = await page.getByTestId('quickshare-card').innerText().catch(() => '');
    return text.includes('not running') || text.includes('Try again');
  }, 8000);
  out('quickshare card: helper loss is visible honestly', !!missing,
    await page.getByTestId('quickshare-card').innerText().catch(() => 'missing'));
  await runtime.start();
  const reconnected = await until(async () => {
    const name = await page.getByTestId('quickshare-visible-name').textContent().catch(() => null);
    return name?.includes('ShareTexts Test Laptop');
  }, 9000);
  out('quickshare card: browser reconnects automatically when the helper returns', !!reconnected,
    await page.getByTestId('quickshare-card').innerText().catch(() => 'missing'));

  const sendOnce = () => new QuickShareLoopbackSender({
    host: '127.0.0.1',
    port: runtime.receiverPort,
    timeoutMs: 10000,
    deviceName: 'Pixel Quick Share',
  }).sendFiles([path.join(inputDir, 'browser-note.txt')], {
    textPayloads: [{ title: 'Quick note', text: 'hello from native quick share' }],
  });

  const declinedSend = sendOnce();
  const declinedOutcome = declinedSend.then(() => false).catch(() => true);
  await page.getByTestId('quickshare-incoming').waitFor({ timeout: 10000 });
  const pin = await page.getByTestId('quickshare-pin').innerText();
  out('quickshare consent: sender, PIN, file, and text are visible before acceptance',
    (await page.getByTestId('quickshare-incoming').innerText()).includes('Pixel Quick Share')
      && /^\D*\d{4}\D*$/.test(pin.trim())
      && (await page.getByTestId('quickshare-incoming').innerText()).includes('browser-note.txt')
      && (await page.getByTestId('quickshare-incoming').innerText()).includes('Quick note'));
  await page.getByTestId('quickshare-decline').click();
  const declined = await declinedOutcome;
  out('quickshare consent: browser decline reaches the native sender', declined);
  const sheetClosed = await page.getByTestId('quickshare-incoming').waitFor({ state: 'detached', timeout: 3000 }).then(() => true).catch(() => false);
  out('quickshare consent: sheet closes after decline', sheetClosed);

  const acceptedSend = sendOnce();
  await page.getByTestId('quickshare-incoming').waitFor({ timeout: 10000 });
  await page.getByTestId('quickshare-accept').click();
  const completed = await until(async () => page.getByTestId('quickshare-complete').isVisible().catch(() => false), 10000);
  out('quickshare receiving: accepted transfer reaches a clear completed state', !!completed,
    await page.getByTestId('quickshare-incoming').innerText().catch(() => 'missing'));
  const senderResult = await acceptedSend;
  out('quickshare receiving: native sender sees acceptance', senderResult.accepted === true);
  const href = await page.getByTestId('quickshare-download-file').getAttribute('href').catch(() => null);
  out('quickshare receiving: completed file is downloadable from the local companion', typeof href === 'string' && href.includes('/v1/files/'));
  const downloadProof = async (url) => url ? await page.evaluate(async (fileUrl) => {
    const response = await fetch(new Request(fileUrl, { mode: 'cors', targetAddressSpace: 'loopback' }));
    const bytes = await response.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return {
      ok: response.ok,
      bytes: bytes.byteLength,
      sha256: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join(''),
    };
  }, url).catch(() => null) : null;
  const expectedHash = createHash('sha256').update(source).digest('hex');
  const downloadResponse = await downloadProof(href);
  out('quickshare receiving: downloaded bytes are exact', downloadResponse?.ok === true && downloadResponse.bytes === source.length && downloadResponse.sha256 === expectedHash,
    JSON.stringify(downloadResponse));
  out('quickshare receiving: received text is available in the sheet',
    (await page.getByTestId('quickshare-incoming').innerText()).includes('hello from native quick share'));

  await page.reload({ waitUntil: 'domcontentloaded' });
  const restored = await until(async () => page.getByTestId('quickshare-complete').isVisible().catch(() => false), 9000);
  out('quickshare receiving: a just-completed transfer survives page reload until dismissed', !!restored);
  const restoredHref = restored ? await page.getByTestId('quickshare-download-file').getAttribute('href').catch(() => null) : null;
  const restoredDownload = await downloadProof(restoredHref);
  out('quickshare receiving: the reloaded download is still byte-exact', restoredDownload?.ok === true && restoredDownload.bytes === source.length && restoredDownload.sha256 === expectedHash,
    JSON.stringify(restoredDownload));

  // Production-shaped Local Network Access proof. The app is HTTPS in
  // production; here Chrome is told to classify the loopback dev origin as
  // public while also treating it as secure, which exercises the real
  // loopback-network permission path instead of localhost's test exemption.
  const port = BASE_PORT;
  const lnaHost = 'sharetexts-lna.test';
  const publicOrigin = `http://${lnaHost}:${port}`;
  const lnaContext = await chromium.launchPersistentContext(path.join(root, 'lna-profile'), {
    headless: true,
    executablePath: resolveChrome(),
    viewport: { width: 1100, height: 760 },
    locale: 'en',
    args: [
      `--host-resolver-rules=MAP ${lnaHost} 127.0.0.1`,
      `--ip-address-space-overrides=127.0.0.1:${port}=public`,
      `--unsafely-treat-insecure-origin-as-secure=${publicOrigin}`,
    ],
  });
  const lnaBrowser = lnaContext.browser();
  try {
    const lnaPage = lnaContext.pages()[0] ?? await lnaContext.newPage();
    await lnaPage.goto(publicOrigin, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const capability = await lnaPage.evaluate(async () => {
      let permission = 'unavailable';
      try { permission = (await navigator.permissions.query({ name: 'loopback-network' })).state; } catch { /* unsupported */ }
      let target = 'unknown';
      try { target = new Request('http://127.0.0.1/', { targetAddressSpace: 'loopback' }).targetAddressSpace; } catch { /* unsupported */ }
      return { secure: window.isSecureContext, permission, target };
    });
    out('quickshare permission: production-shaped browser exposes loopback access honestly',
      capability.secure === true && capability.target === 'loopback' && ['prompt', 'granted', 'denied'].includes(capability.permission),
      JSON.stringify(capability));

    const browserSession = await lnaBrowser.newBrowserCDPSession();
    const targets = await browserSession.send('Target.getTargets');
    const browserContextId = targets.targetInfos.find(target => target.type === 'page' && target.url.startsWith(publicOrigin))?.browserContextId;
    await browserSession.send('Browser.setPermission', {
      permission: { name: 'loopback-network' },
      setting: 'granted',
      origin: publicOrigin,
      ...(browserContextId ? { browserContextId } : {}),
    });
    const granted = await until(() => lnaPage.evaluate(async () => (await navigator.permissions.query({ name: 'loopback-network' })).state === 'granted').catch(() => false), 4000);
    out('quickshare permission: browser grant is visible to ShareTexts', !!granted);

    await lnaPage.getByTestId('home-receive').click();
    await lnaPage.getByTestId('quickshare-connect').click();
    const lnaConnected = await until(async () => (await lnaPage.getByTestId('quickshare-visible-name').textContent().catch(() => null))?.includes('ShareTexts Test Laptop'), 8000);
    out('quickshare permission: granted loopback access connects to the companion', !!lnaConnected,
      await lnaPage.getByTestId('quickshare-card').innerText().catch(() => 'missing'));

    await browserSession.send('Browser.setPermission', {
      permission: { name: 'loopback-network' },
      setting: 'denied',
      origin: publicOrigin,
      ...(browserContextId ? { browserContextId } : {}),
    });
    const denied = await until(() => lnaPage.evaluate(async () => (await navigator.permissions.query({ name: 'loopback-network' })).state === 'denied').catch(() => false), 4000);
    out('quickshare permission: browser denial is visible to ShareTexts', !!denied);
    await lnaPage.reload({ waitUntil: 'domcontentloaded' });
    await lnaPage.getByTestId('home-receive').click();
    const deniedHelp = await until(async () => {
      const text = await lnaPage.getByTestId('quickshare-card').innerText().catch(() => '');
      return text.includes('Network access is off') && text.includes('site settings');
    }, 8000);
    out('quickshare permission: denied loopback access gets actionable remediation', !!deniedHelp,
      await lnaPage.getByTestId('quickshare-card').innerText().catch(() => 'missing'));
  } finally {
    await lnaContext.close().catch(() => {});
  }

  out('quickshare bridge: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('quickshare bridge: flow completed without throwing', false, `${error.message.split('\n')[0]} ${String(error.stack ?? '').split('\n').find(line => line.includes('verify-quickshare-bridge')) ?? ''}`);
} finally {
  await browser.close().catch(() => {});
  await runtime.stop().catch(() => {});
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
}

const passed = results.filter(result => result.ok).length;
console.log(`\nverify-quickshare-bridge: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
