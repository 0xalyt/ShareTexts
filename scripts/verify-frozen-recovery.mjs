#!/usr/bin/env node
/**
 * Frozen-tab recovery — a backgrounded phone tab is not the same thing as a
 * closed tab. The sender must not claim a receipt while the receiver's JS is
 * suspended, and exactly one copy may appear when the tab wakes.
 *
 * Run through scripts/verify-browser.mjs so the app uses a private local
 * signaling Worker.
 */
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage, sleep } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 } });
const A = await ctxA.newPage();
const B = await ctxB.newPage();
const errors = [];
for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));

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

  await B.evaluate(() => {
    window.__freezeTicks = 0;
    window.__freezeTimer = setInterval(() => { window.__freezeTicks += 1; }, 50);
  });
  const cdpB = await ctxB.newCDPSession(B);
  // CDP script suspension is the deterministic part of a frozen phone tab:
  // timers and websocket message tasks cannot run until the renderer resumes.
  // Page.setWebLifecycleState is accepted by current headless Chrome without
  // actually stopping those tasks, so it is not a valid proof condition here.
  const frozen = await cdpB.send('Debugger.enable')
    .then(() => cdpB.send('Debugger.pause'))
    .then(() => true).catch(() => false);
  out('frozen receiver: the browser freeze condition can be produced', frozen);

  if (frozen) {
    const text = `frozen receiver ${Date.now()}`;
    await sleep(1100);
    await A.getByTestId('composer').first().fill(text);
    await A.keyboard.press('Enter');
    await sleep(1800);

    const whileFrozen = await A.evaluate(needle => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.text === needle);
      const recipient = msg?.textRecipients?.[0];
      return {
        recipientState: recipient?.state ?? null,
        delivered: msg?.delivered === true,
        seen: msg?.seen === true,
        visibleStates: [...document.querySelectorAll('[data-testid="msg-state"]')].map(el => el.getAttribute('data-state')),
        visibleLabels: [...document.querySelectorAll('[data-testid="msg-state"]')].map(el => el.textContent?.trim() ?? ''),
      };
    }, text);
    out('frozen receiver: no delivery receipt is claimed while suspended',
      whileFrozen.recipientState !== 'sent' && !whileFrozen.delivered && !whileFrozen.seen,
      JSON.stringify(whileFrozen));
    out('frozen receiver: the sender sees waiting or sending, not a false receipt',
      whileFrozen.visibleStates.some(state => state === 'queued' || state === 'sending') &&
      !whileFrozen.visibleStates.some(state => state === 'sent' || state === 'delivered' || state === 'seen'),
      JSON.stringify({ states: whileFrozen.visibleStates, labels: whileFrozen.visibleLabels }));
    out('frozen receiver: the visible sender copy says waiting or sending, not Sent',
      whileFrozen.visibleLabels.some(label => /Waiting|Sending/.test(label)) &&
      !whileFrozen.visibleLabels.some(label => /^(Sent|Delivered|Seen)/.test(label)),
      JSON.stringify(whileFrozen.visibleLabels));

    await cdpB.send('Debugger.resume');
    const freezeTicks = await B.evaluate(() => {
      clearInterval(window.__freezeTimer);
      return window.__freezeTicks ?? -1;
    });
    out('frozen receiver: the freeze really suspended receiver timers', freezeTicks >= 0 && freezeTicks < 8, `${freezeTicks} timer ticks`);
    await B.getByText(text, { exact: true }).waitFor({ timeout: 12000 });
    const arrived = await B.evaluate(needle => (window.__sharetextDebug?.getMessages?.() ?? []).filter(item => item.text === needle).length, text);
    out('frozen receiver: exactly one copy arrives on wake', arrived === 1, `${arrived}`);
    const receipt = await A.waitForFunction(needle => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.text === needle);
      return msg?.textRecipients?.[0]?.state === 'sent' || msg?.delivered === true || msg?.seen === true;
    }, text, { timeout: 10000 }).then(() => true).catch(() => false);
    out('frozen receiver: the sender receives an honest receipt after wake', receipt);
  } else {
    for (const name of [
      'frozen receiver: no delivery receipt is claimed while suspended',
      'frozen receiver: the sender sees waiting or sending, not a false receipt',
      'frozen receiver: the visible sender copy says waiting or sending, not Sent',
      'frozen receiver: the freeze really suspended receiver timers',
      'frozen receiver: exactly one copy arrives on wake',
      'frozen receiver: the sender receives an honest receipt after wake',
    ]) out(name, false, 'freeze unsupported');
  }

  out('frozen receiver: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('frozen receiver: flow completed without throwing', false, error.message.split('\n')[0]);
} finally {
  await browser.close();
}

const passed = results.filter(r => r.ok).length;
console.log(`\nverify-frozen-recovery: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
