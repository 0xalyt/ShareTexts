#!/usr/bin/env node
/**
 * Transfer completion notifications — when the tab is open but the user is
 * somewhere else, a finished transfer must surface as a browser notification;
 * when the user is already watching the room it must never double up. The
 * permission ask happens once, inside the first send gesture, and never nags.
 *
 * Run through scripts/verify-browser.mjs so the app uses a private local
 * signaling Worker.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

// Recording Notification stand-in: records construction and permission
// requests, forwards the static permission to the native implementation so
// granted/denied behaviour stays real.
const recorder = () => {
  const Native = window.Notification;
  window.__notices = [];
  window.__permRequests = 0;
  window.__forceHidden = false;
  function Rec(title, opts) {
    window.__notices.push({ title: String(title), body: String(opts?.body ?? ''), tag: opts?.tag });
  }
  Object.defineProperty(Rec, 'permission', { get: () => window.__permState ?? Native.permission });
  Rec.requestPermission = () => {
    window.__permRequests += 1;
    return Promise.resolve(window.__permState ?? Native.permission);
  };
  window.Notification = Rec;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__forceHidden === true });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (window.__forceHidden ? 'hidden' : 'visible'),
  });
};

const browser = await launchBrowser();
const base = { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', permissions: ['notifications'] };
const ctxA = await browser.newContext({ ...base });
const ctxB = await browser.newContext({ ...base, viewport: { width: 390, height: 844 } });
await ctxA.addInitScript(recorder);
await ctxB.addInitScript(recorder);
const A = await ctxA.newPage();
const B = await ctxB.newPage();
const errors = [];
for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));

let fixtureDir;
const notices = (page) => page.evaluate(() => window.__notices.slice());
const permRequests = (page) => page.evaluate(() => window.__permRequests);
const hide = (page, on) => page.evaluate(flag => { window.__forceHidden = flag; }, on);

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

  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-notify-'));
  const fileOne = path.join(fixtureDir, 'notify-one.txt');
  const fileTwo = path.join(fixtureDir, 'notify-two.txt');
  writeFileSync(fileOne, 'one-'.repeat(40000));
  writeFileSync(fileTwo, 'two-'.repeat(40000));

  // Transfer one: both tabs visible. Completion must stay silent — the user
  // is watching the room, a notification would be noise.
  await A.evaluate(() => { window.__permState = 'default'; });
  await A.locator('input[multiple]:not([accept])').setInputFiles(fileOne);
  await A.getByTestId('staged-attachment').first().waitFor({ timeout: 10000 });
  const beforePermA = await permRequests(A);
  await A.getByRole('button', { name: 'Send', exact: true }).click();
  await B.getByTestId('incoming-file-accept').waitFor({ timeout: 15000 });
  await B.getByTestId('incoming-file-accept').click();
  await B.getByTestId('transfer-download').first().waitFor({ timeout: 30000 });
  await A.waitForTimeout(500);
  out('notify: first send asks permission exactly once',
    (await permRequests(A)) === beforePermA + 1,
    JSON.stringify({ before: beforePermA, after: await permRequests(A) }));
  out('notify: visible completion stays silent on both sides',
    (await notices(A)).length === 0 && (await notices(B)).length === 0,
    JSON.stringify({ a: await notices(A), b: await notices(B) }));

  // Transfer two: both tabs hidden — the user is in another app. Both sides
  // must hear about their completion exactly once, with the file name.
  // The ask must NOT repeat on the second send even though permission is
  // still 'default' — once ever means once ever.
  const permBeforeSecond = await permRequests(A);
  await hide(A, true);
  await hide(B, true);
  await A.locator('input[multiple]:not([accept])').setInputFiles(fileTwo);
  await A.getByTestId('staged-attachment').first().waitFor({ timeout: 10000 });
  await A.getByRole('button', { name: 'Send', exact: true }).click();
  await A.waitForTimeout(400);
  out('notify: the ask never repeats on later sends',
    (await permRequests(A)) === permBeforeSecond,
    JSON.stringify({ before: permBeforeSecond, after: await permRequests(A) }));
  // Permission granted (the user said yes when asked): notifications fire.
  await A.evaluate(() => { window.__permState = undefined; });
  await B.getByTestId('incoming-file-accept').waitFor({ timeout: 15000 });
  await B.getByTestId('incoming-file-accept').click();
  await B.getByTestId('transfer-download').first().waitFor({ timeout: 30000 });
  await B.waitForFunction(() => window.__notices.length > 0, null, { timeout: 10000 }).catch(() => null);
  await A.waitForFunction(() => window.__notices.length > 0, null, { timeout: 10000 }).catch(() => null);
  const aNotices = await notices(A);
  const bNotices = await notices(B);
  out('notify: hidden sender gets exactly one completion notice',
    aNotices.length === 1 && aNotices[0].body.includes('notify-two.txt'),
    JSON.stringify(aNotices));
  out('notify: hidden receiver gets exactly one completion notice',
    bNotices.length === 1 && bNotices[0].body.includes('notify-two.txt'),
    JSON.stringify(bNotices));
  out('notify: receiver notice says it was received, sender notice says sent',
    aNotices.length === 1 && bNotices.length === 1 && aNotices[0].title !== bNotices[0].title,
    JSON.stringify({ a: aNotices[0]?.title, b: bNotices[0]?.title }));
  out('notify: no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} catch (error) {
  out('notify: regression completed without harness error', false, String(error).slice(0, 300));
} finally {
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
  await browser.close().catch(() => null);
}

const failed = results.filter(r => !ok(r));
function ok(r) { return r.ok; }
console.log(`---\n${results.filter(ok).length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
