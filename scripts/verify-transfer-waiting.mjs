#!/usr/bin/env node
/**
 * Transfer waiting clarity — consent waiting and queue waiting are different
 * human situations. While an offer is unanswered both sides need consent copy;
 * after acceptance, a file that is still waiting for a bulk slot must say it
 * is queued instead of pretending the other person has not answered.
 *
 * Run through scripts/verify-browser.mjs so the app uses a private local
 * signaling Worker.
 */
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const forceRelay = () => {
  window.RTCPeerConnection = class {
    constructor() { throw new DOMException('Forced relay regression', 'NotSupportedError'); }
  };
};
const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
await ctxA.addInitScript(forceRelay);
await ctxB.addInitScript(forceRelay);
const A = await ctxA.newPage();
const B = await ctxB.newPage();
const errors = [];
for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));

let fixtureDir;
try {
  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });
  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(A);
  await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(A, 'A');
  await waitForChat(B, 'B');

  const prefix = `waiting-${Date.now()}`;
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-waiting-'));
  const files = Array.from({ length: 4 }, (_, index) => {
    const filePath = path.join(fixtureDir, `${prefix}-${index}.bin`);
    writeFileSync(filePath, '');
    truncateSync(filePath, 64 * 1024 * 1024);
    return filePath;
  });
  await A.locator('input[multiple]:not([accept])').setInputFiles(files);
  await A.getByTestId('staged-attachment').nth(3).waitFor({ timeout: 10000 });
  await A.getByRole('button', { name: 'Send', exact: true }).click();

  await B.getByTestId('incoming-file-accept').waitFor({ timeout: 15000 });
  const firstOfferText = await B.getByTestId('incoming-file-name').textContent() || '';
  const firstName = files.map(file => path.basename(file)).find(name => firstOfferText.includes(name));
  const firstReceiverRow = firstName
    ? await B.locator('[data-transfer-message]', { hasText: firstName }).first().textContent() || ''
    : '';
  out('transfer waiting: receiver copy asks for its own answer',
    /Choose Accept or Decline/.test(firstReceiverRow),
    JSON.stringify({ firstName, firstReceiverRow }));

  // Accept the whole batch. The relay path keeps the first three bulk lanes
  // occupied long enough that the fourth consent answer reaches the real
  // post-consent queue instead of a synthetic test hook.
  const acceptedNames = [];
  for (let index = 0; index < files.length; index++) {
    const before = await B.getByTestId('incoming-file-name').textContent() || '';
    acceptedNames.push(files.map(file => path.basename(file)).find(name => before.includes(name)) ?? before);
    await B.getByTestId('incoming-file-accept').click({ timeout: 10000 });
    if (index < files.length - 1) {
      await B.waitForFunction(previous => document.querySelector('[data-testid="incoming-file-name"]')?.textContent !== previous, before, { timeout: 10000 });
    }
  }

  const foundQueue = await A.waitForFunction(filePrefix => {
    return (window.__sharetextDebug?.getMessages?.() ?? []).some(item =>
      item.sender === 'me' && item.attachment?.name?.startsWith(filePrefix)
      && item.attachment?.status === 'waiting' && item.attachment?.waitingReason === 'queue');
  }, prefix, { timeout: 10000 }).then(() => true).catch(() => false);
  const states = await A.evaluate(filePrefix => (window.__sharetextDebug?.getMessages?.() ?? [])
    .filter(item => item.sender === 'me' && item.attachment?.name?.startsWith(filePrefix))
    .map(item => ({ name: item.attachment.name, status: item.attachment.status, waitingReason: item.attachment.waitingReason ?? null })), prefix);
  out('transfer waiting: accepted bulk wait is internally marked as queued', foundQueue, JSON.stringify(states));

  const queued = states.find(item => item.status === 'waiting' && item.waitingReason === 'queue');
  const queueRow = queued
    ? await A.locator('[data-transfer-message]', { hasText: queued.name }).first().textContent() || ''
    : '';
  out('transfer waiting: queue copy no longer blames consent',
    Boolean(queued) && /Queued behind other transfers…/.test(queueRow) && !/to accept/.test(queueRow),
    JSON.stringify({ queued, queueRow }));

  const lastAccepted = acceptedNames.at(-1);
  const receiverQueuedVisible = lastAccepted ? await B.waitForFunction(name => {
    return [...document.querySelectorAll('[data-transfer-message]')]
      .some(row => row.textContent?.includes(name) && row.textContent.includes('Queued behind other transfers…'));
  }, lastAccepted, { timeout: 10000 }).then(() => true).catch(() => false) : false;
  const receiverQueueRow = lastAccepted
    ? await B.locator('[data-transfer-message]', { hasText: lastAccepted }).first().textContent().catch(() => '') || ''
    : '';
  out('transfer waiting: the receiver sees its accepted file as queued, not already receiving',
    receiverQueuedVisible && !/Receiving/.test(receiverQueueRow),
    JSON.stringify({ lastAccepted, receiverQueueRow }));

  out('transfer waiting: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('transfer waiting: flow completed without throwing', false, error.message.split('\n')[0]);
} finally {
  await browser.close();
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}

const passed = results.filter(r => r.ok).length;
console.log(`\nverify-transfer-waiting: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
