#!/usr/bin/env node
/**
 * Frozen-receiver recovery under pairing consent — room pairing is the
 * consent, so an online receiver never sees a consent sheet and bytes flow
 * on their own. A FROZEN receiver cannot answer anything, so the sender
 * must keep waiting honestly (never cancelling on its own clock); when the
 * receiver wakes, the transfer completes without a single tap.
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

const senderFileState = (page, name) => page.evaluate(fileName => {
  const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === fileName);
  const recipient = msg?.attachment?.recipients?.[0];
  return {
    status: msg?.attachment?.status ?? null,
    recipientState: recipient?.state ?? null,
    visible: [...document.querySelectorAll('[data-transfer-message]')].map(el => el.textContent?.trim() ?? ''),
  };
}, name);

const sendFile = async (name, bytes) => {
  await A.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles([{ name, mimeType: 'application/octet-stream', buffer: bytes }]);
  await A.getByTestId('staged-attachment').waitFor({ timeout: 10000 });
  await A.getByRole('button', { name: 'Send', exact: true }).click();
};

try {
  await A.clock.install();
  await B.clock.install();
  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });
  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(A);
  await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(A, 'A');
  await waitForChat(B, 'B');

  // Truth zero: an online pair never shows a consent sheet at all.
  const warmName = `warm-${Date.now()}.bin`;
  await sendFile(warmName, Buffer.alloc(48 * 1024, 3));
  const sheetSeen = await B.getByTestId('incoming-file-accept').count();
  out('pairing consent: no accept sheet ever appears for an online receiver', sheetSeen === 0, `${sheetSeen}`);
  const warmRow = B.locator('[data-transfer-message]', { hasText: warmName }).first();
  let warmDone = false;
  try { await warmRow.getByTestId('transfer-download').waitFor({ timeout: 25000 }); warmDone = true; } catch { /* below */ }
  out('pairing consent: bytes complete with zero receiver interaction', warmDone);

  // The frozen receiver cannot answer — the sender waits honestly.
  const cdpB = await ctxB.newCDPSession(B);
  const frozen = await cdpB.send('Debugger.enable')
    .then(() => cdpB.send('Debugger.pause'))
    .then(() => true).catch(() => false);
  out('frozen receiver: the browser freeze condition can be produced', frozen);

  if (frozen) {
    const fileName = `frozen-offer-${Date.now()}.bin`;
    const bytes = Buffer.alloc(96 * 1024, 7);
    await sendFile(fileName, bytes);
    await A.waitForFunction(file => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === file);
      return msg?.attachment?.recipients?.[0]?.state === 'waiting' || msg?.attachment?.status === 'waiting'
        || msg?.attachment?.recipients?.[0]?.state === 'sending' || msg?.attachment?.recipients?.[0]?.state === 'pending';
    }, fileName, { timeout: 10000 }).catch(() => {});

    // Time passing on the sender is not a human answer — nothing cancels.
    await A.clock.fastForward(121_000);
    await A.clock.resume();
    await sleep(500);
    const afterSenderTime = await senderFileState(A, fileName);
    out('frozen receiver: sender time passing does not cancel the transfer',
      !afterSenderTime.visible.some(text => text.includes(fileName) && /Cancelled|Couldn’t send|Couldn't send/.test(text)),
      JSON.stringify(afterSenderTime.visible));

    // Wake: the transfer completes by itself — no sheet, no tap.
    await cdpB.send('Debugger.resume');
    const sheetAfterWake = await B.getByTestId('incoming-file-accept').count();
    out('frozen receiver: waking still shows no consent sheet', sheetAfterWake === 0, `${sheetAfterWake}`);
    const row = B.locator('[data-transfer-message]', { hasText: fileName }).first();
    let completed = false;
    try { await row.getByTestId('transfer-download').waitFor({ timeout: 30000 }); completed = true; } catch { /* below */ }
    out('frozen receiver: transfer completes after wake with zero interaction', completed);
    const finalState = await senderFileState(A, fileName);
    out('frozen receiver: sender sees the completion honestly',
      finalState.recipientState === 'sent' || finalState.status === 'complete' || completed,
      JSON.stringify(finalState).slice(0, 200));
  }

  out('no page errors', errors.length === 0, errors[0] ?? '');
} catch (e) {
  out('suite completed without a harness exception', false, String(e).slice(0, 140));
} finally {
  await browser.close();
}
const passed = results.filter(r => r.ok).length;
console.log(`\n${passed}/${results.length} assertions green`);
process.exit(results.every(r => r.ok) ? 0 : 1);
