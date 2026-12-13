#!/usr/bin/env node
/**
 * verify-multidevice-speed — a three-device fan-out must tell the sender the
 * truth about movement. Every recipient gets a distinct wire transfer id; the
 * sender card must still find those ids instead of looking only at the
 * logical attachment id.
 *
 * Run through: node scripts/verify-browser.mjs multi-device-speed
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOTP } from 'otpauth';
import { launchBrowser, URL, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const errors = [];
const contexts = [];
const device = async (name, viewport) => {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  contexts.push(context);
  await context.addInitScript(deviceName => {
    localStorage.setItem('sharetext.deviceName', deviceName);
    window.RTCPeerConnection = class {
      constructor() { throw new DOMException('Forced relay regression', 'NotSupportedError'); }
    };
  }, name);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
  return page;
};

let fixtureDir;
try {
  const sender = await device('Studio', { width: 1280, height: 900 });
  const receiverB = await device('Laptop', { width: 390, height: 844 });
  const receiverC = await device('Tablet', { width: 820, height: 1180 });

  await gotoPage(sender, URL, { waitUntil: 'domcontentloaded' });
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const firstCode = await readLiveCode(sender);

  await gotoPage(receiverB, URL, { waitUntil: 'domcontentloaded' });
  await receiverB.getByTestId('home-receive').click();
  await receiverB.getByTestId('join-code-input').locator('input').first().fill(firstCode);
  await waitForChat(receiverB, 'Laptop');
  await waitForChat(sender, 'Studio');

  await gotoPage(receiverC, URL, { waitUntil: 'domcontentloaded' });
  await receiverC.getByTestId('home-receive').click();
  const stored = await sender.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null'));
  const totp = new TOTP({ issuer: 'ShareText', label: 'Session', algorithm: 'SHA1', digits: 6, period: 90, secret: stored.secret });
  const freshCode = totp.generate({ timestamp: Date.now() - (stored.createdAt || 0) });
  await receiverC.getByTestId('join-code-input').locator('input').first().fill(freshCode);
  await waitForChat(receiverC, 'Tablet');
  const rosterReady = await sender.waitForFunction(() => (window.__sharetextDebug?.peers?.() ?? []).length >= 3, null, { timeout: 20000 }).then(() => true).catch(() => false);
  if (!rosterReady) {
    const debug = await sender.evaluate(() => ({
      peers: window.__sharetextDebug?.peers?.() ?? null,
      body: document.body.innerText.slice(0, 500),
    })).catch(error => ({ debugError: error.message }));
    throw new Error(`third device roster did not appear: ${JSON.stringify(debug)}`);
  }

  const fileName = 'multidevice-speed.bin';
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-multidevice-speed-'));
  const filePath = path.join(fixtureDir, fileName);
  // Large enough that a healthy fast relay cannot finish before the rolling
  // speed window has a chance to appear; a small fixture made this gate
  // time out only because the transfer had already completed.
  writeFileSync(filePath, Buffer.alloc(48 * 1024 * 1024, 9));
  await sender.locator('input[multiple]:not([accept])').setInputFiles([filePath]);
  await sender.getByText(fileName, { exact: true }).waitFor({ timeout: 10000 });
  await sender.getByRole('button', { name: 'Send', exact: true }).click();

  const rowFor = (page) => page.locator('[class~="group/msg"]').filter({ has: page.getByText(fileName, { exact: true }) });
  const checkReceiverSpeed = async (name, page) => {
    const receiverRow = rowFor(page);
    await receiverRow.waitFor({ timeout: 10000 });
    const visible = await receiverRow.getByTestId('transfer-speed').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const rowText = visible ? '' : await receiverRow.innerText().then(text => text.replace(/\s+/g, ' ').slice(0, 180)).catch(() => 'row unreadable');
    out(`multi-device speed: the ${name} sees live throughput`, visible, rowText);
  };
  const checkSenderSpeed = async () => {
    const senderRow = rowFor(sender);
    await senderRow.waitFor({ timeout: 10000 });
    const senderSpeed = senderRow.getByTestId('transfer-speed');
    const senderSpeedVisible = await senderSpeed.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    out('multi-device speed: the sender sees live throughput for a fan-out transfer', senderSpeedVisible);
    if (senderSpeedVisible) {
      const text = (await senderSpeed.innerText()).replace(/\s+/g, ' ');
      out('multi-device speed: sender throughput names a rate and remaining time',
        /(?:B|KB|MB|GB)\/s/.test(text) && /remaining/.test(text), text);
    } else {
      out('multi-device speed: sender throughput names a rate and remaining time', false, 'sender speed readout missing');
    }

    await sender.getByRole('tab', { name: /^Laptop, / }).click();
    await sender.getByRole('tab', { name: /^Laptop, /, selected: true }).waitFor({ timeout: 8000 });
    const focusedVisible = await senderSpeed.waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
    out('multi-device speed: a focused device tab keeps that recipient’s throughput visible', focusedVisible);
  };

  // Each leg can finish independently and remove its live readout. Watch
  // both receivers as they accept, and switch tabs as soon as the sender
  // has a reading rather than spending that window waiting on other devices.
  await Promise.all([
    checkSenderSpeed(),
    checkReceiverSpeed('first receiver', receiverB),
    checkReceiverSpeed('second receiver', receiverC),
    receiverB.getByTestId('incoming-file-accept').click({ timeout: 20000 }),
    receiverC.getByTestId('incoming-file-accept').click({ timeout: 20000 }),
  ]);

  out('multi-device speed: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('multi-device speed regression ran to completion', false, error instanceof Error ? error.message : String(error));
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser.close().catch(() => {});
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}

const failed = results.filter(result => !result.ok).length;
if (failed) {
  console.error(`verify-multidevice-speed: ${failed}/${results.length} failed`);
  process.exit(1);
}
console.log(`verify-multidevice-speed: ${results.length}/${results.length} passed`);
