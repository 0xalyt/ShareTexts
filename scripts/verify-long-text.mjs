#!/usr/bin/env node
/**
 * Long-text sharing — a text of any practical length must travel as ONE
 * message, byte-exact, in real time AND after a reload. The history-sync
 * path must validate with the same budget as the live path: a text that
 * arrives can never vanish because the tab reloaded.
 *
 * Note on method: playwright `fill` wedges on very long strings (chunked
 * insertion replays input events), so the text enters through the same
 * single input event a real paste delivers — that IS the user path.
 *
 * Run through scripts/verify-browser.mjs so the app uses a private local
 * signaling Worker.
 */
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

// 500K chars: beyond the 200K history-sync cap, mixing multiline ASCII,
// accents, CJK, emoji and zero-width joiners so byte-exactness really bites.
const BLOCK = 'Line one — plain ascii 0123456789\n' +
  'Accents: héllo wörld café naïve\n' +
  'CJK: こんにちは世界 漢字テスト\n' +
  'Emoji: 👨‍👩‍👧‍👦 🏳️‍🌈 👍🏽\n' +
  'Symbols: ←↑→↓ ∀x∈ℝ ∃!y\n';
const TEXT_LEN = 500_000;
const bigText = BLOCK.repeat(Math.ceil(TEXT_LEN / BLOCK.length)).slice(0, TEXT_LEN);

const browser = await launchBrowser();
const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
const A = await ctxA.newPage();
const B = await ctxB.newPage();
const errors = [];
for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));

/** Paste-equivalent input: one value set, one input event — what the browser
 *  itself delivers for Ctrl+V of any size. Returns the settled value length. */
const pasteIntoComposer = (page, text) => page.evaluate(async (t) => {
  const ta = document.querySelector('[data-testid="composer"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(ta, t);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return ta.value.length;
}, text);

const lastMessageText = async (page) => {
  // Long messages render collapsed by design — expand before reading, so the
  // assertion measures the message, not the preview.
  const expander = page.locator('[data-message-row] button', { hasText: /./ }).last();
  const expandBtn = page.locator('[data-message-row]').last().locator('button').filter({ hasText: /.+/ }).first();
  try {
    await page.locator('[data-message-row]').last().getByText(/show full/i).first().click({ timeout: 4000 });
  } catch { /* not collapsed or already expanded */ }
  return page.evaluate(() => {
    const row = document.querySelector('[data-latest-message="true"]') ?? [...document.querySelectorAll('[data-message-row]')].pop();
    if (!row) return null;
    // The bubble text container is the largest whitespace-pre-wrap block.
    const blocks = [...row.querySelectorAll('div')].filter(d => /pre/.test(getComputedStyle(d).whiteSpace));
    const host = blocks.sort((a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0))[0] ?? row;
    // Exclude the expand/collapse button label from the measurement.
    const clone = host.cloneNode(true);
    for (const btn of clone.querySelectorAll('button')) btn.remove();
    return clone.textContent;
  });
};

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

  // Baseline: a small text, so the late-joiner test distinguishes
  // 'sync does not happen' from 'sync drops long texts'.
  const composer = A.getByTestId('composer').first();
  await composer.click();
  await pasteIntoComposer(A, 'small-baseline-note');
  await A.getByRole('button', { name: 'Send', exact: true }).click();
  await B.getByText('small-baseline-note').first().waitFor({ timeout: 20000 });

  const injectLen = await pasteIntoComposer(A, bigText);
  out('long text: composer accepts a 500K-char paste', injectLen === TEXT_LEN, `len=${injectLen}`);

  await A.getByRole('button', { name: 'Send', exact: true }).click();

  // Real-time: the receiver renders the FULL text byte-exact.
  const arrived = await B.waitForFunction(() => {
    return document.querySelector('[data-message-row]');
  }, null, { timeout: 90000 }).then(() => true).catch(() => false);
  if (!arrived) {
    const aDiag = await A.evaluate(() => (window.__sharetextDiag ?? []).slice(-30).map(e => JSON.stringify(e))).catch(() => ['unavailable']);
    const bDiag = await B.evaluate(() => (window.__sharetextDiag ?? []).slice(-30).map(e => JSON.stringify(e))).catch(() => ['unavailable']);
    const aLogLen = await A.evaluate(() => document.querySelector('[role="log"]')?.textContent?.length ?? -1);
    const bLogLen = await B.evaluate(() => document.querySelector('[role="log"]')?.textContent?.length ?? -1);
    console.log('DIAG A-log-len', aLogLen, 'B-log-len', bLogLen);
    console.log('DIAG A-log-content: ' + JSON.stringify(await A.evaluate(() => document.querySelector('[role="log"]')?.textContent?.slice(0, 400))));
    console.log('DIAG B-log-content: ' + JSON.stringify(await B.evaluate(() => document.querySelector('[role="log"]')?.textContent?.slice(0, 400))));
    console.log('DIAG A-html: ' + JSON.stringify(await A.evaluate(() => document.querySelector('[role="log"]')?.innerHTML?.slice(0, 800))));
    console.log('DIAG A tail:\n' + aDiag.join('\n'));
    console.log('DIAG B tail:\n' + bDiag.join('\n'));
  }
  const liveText = await lastMessageText(B);
  if (liveText !== bigText && liveText) {
    let firstDiff = -1;
    for (let i = 0; i < Math.min(liveText.length, bigText.length); i++) {
      if (liveText[i] !== bigText[i]) { firstDiff = i; break; }
    }
    console.log('DIAG first-diff', firstDiff, JSON.stringify({ got: liveText.slice(Math.max(0, firstDiff - 20), firstDiff + 40), want: bigText.slice(Math.max(0, firstDiff - 20), firstDiff + 40) }));
  }
  out('long text: arrives byte-exact in real time', liveText === bigText,
    JSON.stringify({ expected: TEXT_LEN, got: liveText?.length, match: liveText === bigText }));

  // The truth test: reload the receiver — history sync must deliver the same
  // text byte-exact. A message that arrived can never vanish.
  await B.reload({ waitUntil: 'domcontentloaded' });
  await waitForChat(B, 'B-reload');
  await B.waitForFunction(() => {
    return document.querySelector('[data-message-row]');
  }, null, { timeout: 90000 }).catch(() => null);
  const syncedText = await lastMessageText(B);
  out('long text: survives reload byte-exact', syncedText === bigText,
    JSON.stringify({ expected: TEXT_LEN, got: syncedText?.length }));

  // The consistency contract: a device that was NOT present must receive the
  // same text through history sync — validation on the sync path can never be
  // stricter than the live path, or reloads/rosters silently drop content.
  const ctxC = await browser.newContext({ viewport: { width: 800, height: 700 }, reducedMotion: 'reduce' });
  const C = await ctxC.newPage();
  await gotoPage(C, URL, { waitUntil: 'domcontentloaded' });
  await C.getByTestId('home-receive').click();
  await C.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(C, 'C');
  await C.waitForFunction(() => document.querySelector('[data-message-row]'), null, { timeout: 45000 }).catch(() => null);
  const smallOnC = await C.getByText('small-baseline-note').first().isVisible().catch(() => false);
  console.log('DIAG small-on-C visible:', smallOnC);
  const syncedC = await lastMessageText(C);
  out('long text: late-joining device receives it byte-exact', syncedC === bigText,
    JSON.stringify({ expected: TEXT_LEN, got: syncedC?.length, smallArrived: smallOnC }));
  await ctxC.close().catch(() => null);

  const composerAfter = await composer.inputValue().catch(() => null);
  out('long text: composer clears after send and stays usable', composerAfter === '', JSON.stringify({ len: composerAfter?.length }));

  // Over-budget honesty: beyond one message's budget the composer says so,
  // in plain words, and the send does not fire — a text that cannot arrive
  // whole must never pretend it left.
  const overText = 'y'.repeat(3_300_000);
  await pasteIntoComposer(A, overText);
  await A.waitForTimeout(600);
  const warningVisible = await A.getByText(/too long for one message/i).first().isVisible().catch(() => false);
  const sendDisabled = await A.getByRole('button', { name: 'Send', exact: true }).isDisabled();
  out('long text: over-budget input is explained and cannot send',
    warningVisible && sendDisabled,
    JSON.stringify({ warningVisible, sendDisabled }));
  await A.evaluate(() => {
    const ta = document.querySelector('[data-testid="composer"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, '');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  out('long text: no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} catch (error) {
  out('long text: regression completed without harness error', false, String(error).slice(0, 300));
} finally {
  await browser.close().catch(() => null);
}
const failed = results.filter(r => !r.ok);
console.log(`---\n${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
