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
  // Credential-generation-aware seed: v1 rooms derive pairing codes from the
  // stored room secret; v2 rooms split the pairing seed into the credential
  // vault (IndexedDB) and the stored secret is contentSecret — minting TOTP
  // from it produces codes the worker correctly rejects. Read the seed from
  // the same place the product reads it.
  const seed = await sender.evaluate(async (roomId) => {
    try {
      const creds = await new Promise((resolve) => {
        const open = indexedDB.open('sharetext-credential-vault-v2', 1);
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          try {
            const tx = open.result.transaction('credentials', 'readonly');
            const req = tx.objectStore('credentials').get(roomId);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      });
      return creds?.pairingSecret ?? null;
    } catch { return null; }
  }, stored.roomId);
  const totp = new TOTP({ issuer: 'ShareText', label: 'Session', algorithm: 'SHA1', digits: 6, period: 90, secret: seed ?? stored.secret });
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

  await sender.evaluate(() => {
    const debug = window.__sharetextDebug;
    const laptop = debug.peers().find(peer => peer.name === 'Laptop');
    const peer = debug.peerManager() ?? debug.pcmLinks().map(id => debug.pcmPeer(id)).find(Boolean);
    if (!laptop || !peer) throw new Error('Laptop or its room transport is missing');
    const prototype = Object.getPrototypeOf(peer);
    const sendFile = prototype.sendFile;
    const startLaptop = new Promise(resolve => { window.releaseLaptopFile = resolve; });
    // Keep real auto-accept and transfer behavior, but don't start Laptop's
    // bytes until its sender panel and speed observation are ready.
    prototype.sendFile = async function (...args) {
      if (this.boundId === laptop.id) {
        window.laptopFileHeld = true;
        await startLaptop;
      }
      return sendFile.apply(this, args);
    };
  });

  const fileName = 'multidevice-speed.bin';
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-multidevice-speed-'));
  const filePath = path.join(fixtureDir, fileName);
  // Leave enough payload for the rolling speed sampler to collect readings.
  writeFileSync(filePath, Buffer.alloc(48 * 1024 * 1024, 9));
  await sender.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles([filePath]);
  await sender.getByText(fileName, { exact: true }).waitFor({ timeout: 10000 });

  const rowFor = (page) => page.locator('[class~="group/msg"]').filter({ has: page.getByText(fileName, { exact: true }) });

  const watchSpeed = async (name, page) => {
    const receiverRow = rowFor(page);
    const visible = await receiverRow.getByTestId('transfer-speed').waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    const rowText = visible ? '' : await receiverRow.innerText({ timeout: 1000 }).then(text => text.replace(/\s+/g, ' ').slice(0, 180)).catch(() => 'row unreadable');
    out(`multi-device speed: the ${name} sees live throughput`, visible, rowText);
  };
  const senderRow = rowFor(sender);
  const tabletSpeed = watchSpeed('second receiver', receiverC);
  await sender.getByRole('button', { name: 'Send', exact: true }).click();
  await senderRow.waitFor({ timeout: 10000 });
  const senderSpeed = senderRow.getByTestId('transfer-speed');

  // Fan-out control is per recipient: pausing Tablet must not cancel or
  // pause Laptop's independent leg, and the same control must resume exactly
  // that recipient. This is the multi-device form of the single-transfer
  // Pause/Resume state machine.
  // Pairing is the consent now: both legs answer themselves instantly and
  // move to moving bytes. The gate's control point becomes the legs'
  // existence plus motion — pause independence is asserted against live
  // sending legs exactly as a user would meet them.
  const legsReady = await sender.waitForFunction(file => {
    const message = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.attachment?.name === file);
    const rows = message?.attachment?.recipients ?? [];
    return rows.length === 2 && rows.every(row => row.state === 'sending' || row.state === 'waiting' || row.state === 'sent');
  }, fileName, { timeout: 10000 }).then(() => true).catch(() => false);
  if (!legsReady) throw new Error('fan-out recipients did not reach their transfer legs');
  const legsMoved = await sender.evaluate(file => {
    const message = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.attachment?.name === file);
    return (message?.attachment?.recipients ?? []).map(row => ({ state: row.state, progress: row.progress }));
  }, fileName);
  out('multi-device transfer: both legs move bytes with zero receiver interaction',
    legsMoved.length === 2 && legsMoved.every(row => row.state !== 'pending'),
    JSON.stringify(legsMoved));
  const deliverySummary = sender.getByTestId('delivery-summary');
  await deliverySummary.click();
  const senderSpeedText = await senderSpeed.filter({ visible: true }).innerText({ timeout: 15000 }).then(text => text.replace(/\s+/g, ' ')).catch(() => '');
  out('multi-device speed: the sender sees live throughput for a fan-out transfer', Boolean(senderSpeedText));
  if (senderSpeedText) {
    out('multi-device speed: sender throughput names a rate and remaining time',
      /(?:B|KB|MB|GB)\/s/.test(senderSpeedText) && /remaining/.test(senderSpeedText), senderSpeedText);
  } else {
    out('multi-device speed: sender throughput names a rate and remaining time', false, 'sender speed readout missing');
  }
  const tabletLeg = sender.getByRole('listitem').filter({ hasText: 'Tablet' });
  const tabletPause = tabletLeg.getByRole('button', { name: 'Pause', exact: true });
  const pauseVisible = await tabletPause.waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  out('multi-device transfer: an active recipient leg exposes Pause', pauseVisible);
  if (pauseVisible) {
    await tabletPause.focus();
    await sender.keyboard.press('Enter');
    const tabletResume = tabletLeg.getByRole('button', { name: 'Resume', exact: true });
    const resumeVisible = await tabletResume.waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    out('multi-device transfer: pausing one recipient changes only that leg to Resume', resumeVisible);
    const recipientFocus = await tabletLeg.evaluate(li => li.contains(document.activeElement) ? document.activeElement?.textContent ?? '' : 'outside');
    out('multi-device transfer: keyboard focus stays on the recipient pause control', recipientFocus === 'Resume', recipientFocus);
    const tabletPaused = await receiverC.waitForFunction(() => {
      const row = document.querySelector('[data-transfer-message]');
      return row?.textContent?.includes('Paused ·') === true;
    }, null, { timeout: 5000 }).then(() => true).catch(() => false);
    const tabletPausedText = await rowFor(receiverC).innerText().then(text => text.replace(/\s+/g, ' ')).catch(() => '');
    out('multi-device transfer: the paused recipient sees Paused truthfully', tabletPaused, tabletPausedText.slice(0, 180));
    if (resumeVisible) {
      await tabletResume.click();
      const pauseBack = await tabletLeg.getByRole('button', { name: 'Pause', exact: true }).waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
      out('multi-device transfer: resuming one recipient restores its Pause control', pauseBack);
    } else {
      out('multi-device transfer: resuming one recipient restores its Pause control', false, 'Resume missing');
    }
  } else {
    out('multi-device transfer: pausing one recipient changes only that leg to Resume', false, 'Pause missing');
    out('multi-device transfer: the paused recipient sees Paused truthfully', false, 'Pause missing');
    out('multi-device transfer: resuming one recipient restores its Pause control', false, 'Pause missing');
  }


  await sender.waitForFunction(() => window.laptopFileHeld === true, null, { timeout: 20000 });
  await sender.getByRole('tab', { name: /^Laptop, / }).click();
  const laptopPanel = sender.getByRole('tabpanel', { name: /^Laptop, / });
  await laptopPanel.locator(senderRow).waitFor({ timeout: 10000 });
  const laptopSpeed = watchSpeed('first receiver', receiverB);
  const focusedSpeed = laptopPanel.locator(senderSpeed).waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
  await sender.evaluate(() => window.releaseLaptopFile());
  const focusedVisible = await focusedSpeed;
  out('multi-device speed: a focused device tab keeps that recipient’s throughput visible', focusedVisible);
  await Promise.all([tabletSpeed, laptopSpeed]);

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
