#!/usr/bin/env node
/**
 * Frozen file-offer recovery — a suspended receiver has not had the chance
 * to consent, so the sender must keep waiting honestly. Once the receiver
 * wakes, the offer is actionable exactly once; once it is visible, the
 * receiver-side expiry still closes an ignored offer.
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
    error: recipient?.error ?? null,
    visible: [...document.querySelectorAll('[data-transfer-message]')].map(el => el.textContent?.trim() ?? ''),
  };
}, name);

const sendFile = async (name, bytes) => {
  await A.locator('input[multiple]:not([accept])').setInputFiles([{ name, mimeType: 'application/octet-stream', buffer: bytes }]);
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

  const cdpB = await ctxB.newCDPSession(B);
  const frozen = await cdpB.send('Debugger.enable')
    .then(() => cdpB.send('Debugger.pause'))
    .then(() => true).catch(() => false);
  out('frozen file offer: the browser freeze condition can be produced', frozen);

  const fileName = `frozen-offer-${Date.now()}.bin`;
  const bytes = Buffer.alloc(96 * 1024, 7);
  if (frozen) {
    await sendFile(fileName, bytes);
    await A.waitForFunction(file => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === file);
      return msg?.attachment?.recipients?.[0]?.state === 'waiting' || msg?.attachment?.status === 'waiting';
    }, fileName, { timeout: 10000 });

    // The receiver is still suspended here. Time passing on the sender is not
    // a human answer, so this must not become an expiry or cancellation.
    await A.clock.fastForward(121_000);
    await A.clock.resume();
    await sleep(500);
    const afterSenderTime = await senderFileState(A, fileName);
    out('frozen file offer: sender time passing does not cancel consent',
      afterSenderTime.recipientState === 'waiting' || afterSenderTime.status === 'waiting',
      JSON.stringify(afterSenderTime));
    out('frozen file offer: sender copy remains waiting, not cancelled',
      afterSenderTime.visible.some(text => text.includes(fileName) && /Waiting/.test(text)) &&
      !afterSenderTime.visible.some(text => text.includes(fileName) && /Cancelled|Couldn’t send|Couldn't send/.test(text)),
      JSON.stringify(afterSenderTime.visible));
    out('file offer: sender waiting copy names the consent wait',
      afterSenderTime.visible.some(text => text.includes(fileName) && /Waiting for .+ to accept/.test(text)),
      JSON.stringify(afterSenderTime.visible));

    await cdpB.send('Debugger.resume');
    await B.getByTestId('incoming-file-accept').waitFor({ timeout: 10000 }).catch(() => {});
    const offerCount = await B.getByTestId('incoming-file-accept').count();
    out('frozen file offer: exactly one actionable offer appears after wake', offerCount === 1, `${offerCount}`);
    if (offerCount === 1) {
      await B.getByTestId('incoming-file-accept').click();
      const row = B.locator('[data-transfer-message]', { hasText: fileName }).first();
      await row.getByTestId('transfer-download').waitFor({ timeout: 20000 });
      const completed = await senderFileState(A, fileName);
      out('frozen file offer: accepting after wake completes the transfer',
        completed.recipientState === 'sent' || completed.status === 'complete',
        JSON.stringify(completed));
    } else {
      out('frozen file offer: accepting after wake completes the transfer', false, 'offer missing');
    }

    // Consent is still time-bound after a human can actually see it. This is
    // the receiver-side lease that makes the sender-side wait safe to keep.
    const ignoredName = `ignored-offer-${Date.now()}.bin`;
    const hiddenName = `hidden-offer-${Date.now()}.bin`;
    await sendFile(ignoredName, bytes);
    await B.getByTestId('incoming-file-accept').waitFor({ timeout: 10000 });
    await sendFile(hiddenName, bytes);
    await A.waitForFunction(file => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === file);
      return msg?.attachment?.status === 'waiting' || msg?.attachment?.recipients?.[0]?.state === 'waiting';
    }, hiddenName, { timeout: 10000 });
    await B.waitForFunction(file => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'partner' && item.attachment?.name === file);
      return msg?.attachment?.status === 'waiting';
    }, hiddenName, { timeout: 10000 });
    const offerCopy = await B.getByTestId('incoming-file-offer').textContent() || '';
    out('file offer: the visible consent sheet explains its expiry',
      /expires in 2 minutes/.test(offerCopy), JSON.stringify(offerCopy));
    await B.clock.fastForward(121_000);
    await B.clock.resume();
    const sheetClosed = await B.waitForFunction(file => {
      const sheets = [...document.querySelectorAll('[data-testid="incoming-file-offer"]')].filter(el => el.textContent?.includes(file));
      if (!sheets.length) return true;
      return sheets.every(el => {
        const rect = el.getBoundingClientRect();
        const onscreen = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
        return !onscreen || Boolean(el.closest('[inert]'));
      });
    }, ignoredName, { timeout: 5000 }).then(() => true).catch(() => false);
    const sheetDom = sheetClosed ? '' : await B.evaluate(file => {
      const el = [...document.querySelectorAll('[data-testid="incoming-file-offer"]')].find(item => item.textContent?.includes(file));
      if (!el) return 'absent';
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return JSON.stringify({ aria: el.getAttribute('aria-modal'), rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, visibility: style.visibility, opacity: style.opacity, transform: style.transform, parent: el.parentElement?.outerHTML.slice(0, 300) });
    }, ignoredName);
    out('file offer: an ignored visible offer expires on the receiver', sheetClosed, sheetDom);
    const ignored = await senderFileState(A, ignoredName);
    out('file offer: receiver expiry reaches the sender as cancelled',
      ignored.recipientState === 'cancelled' || ignored.status === 'cancelled',
      JSON.stringify(ignored));
    const receiverExpiredText = await B.evaluate(file => {
      const row = [...document.querySelectorAll('[data-transfer-message]')].find(el => el.textContent?.includes(file));
      return row?.textContent?.trim() || '';
    }, ignoredName);
    out('file offer: receiver expiry is explained as expired, not cancelled',
      /Offer expired/.test(receiverExpiredText) && !/Cancelled/.test(receiverExpiredText),
      JSON.stringify(receiverExpiredText));
    out('file offer: sender expiry copy says no answer, not cancelled',
      ignored.visible.some(text => text.includes(ignoredName) && /No answer/.test(text)) &&
      !ignored.visible.some(text => text.includes(ignoredName) && /Cancelled/.test(text)),
      JSON.stringify(ignored.visible));
    const liveText = await A.evaluate(() => [...document.querySelectorAll('[role="status"]')].map(el => el.textContent || '').join(' '));
    out('file offer: expiry is announced truthfully to assistive technology',
      /No answer/.test(liveText), JSON.stringify(liveText));

    // The second offer was hidden behind the first. Only the visible lease may
    // expire: once the first closes, the next offer gets its own actionable
    // lease instead of silently expiring at the same instant.
    const hiddenVisible = await B.waitForFunction(file => {
      const sheet = document.querySelector('[data-testid="incoming-file-offer"]');
      const accept = document.querySelector('[data-testid="incoming-file-accept"]');
      return Boolean(sheet && accept && sheet.textContent?.includes(file));
    }, hiddenName, { timeout: 5000 }).then(() => true).catch(() => false);
    const hiddenState = await senderFileState(A, hiddenName);
    out('file offer: a hidden queued offer does not expire with the visible one',
      hiddenVisible && (hiddenState.recipientState === 'waiting' || hiddenState.status === 'waiting'),
      JSON.stringify({ hiddenVisible, hiddenState }));
    if (hiddenVisible) {
      await B.getByTestId('incoming-file-decline').click();
      await B.waitForFunction(() => !document.querySelector('[data-testid="incoming-file-accept"]'), undefined, { timeout: 5000 }).catch(() => {});
      await A.waitForFunction(file => {
        const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === file);
        return msg?.attachment?.status === 'cancelled' || msg?.attachment?.recipients?.[0]?.state === 'cancelled';
      }, hiddenName, { timeout: 5000 }).catch(() => {});
      const declined = await senderFileState(A, hiddenName);
      const receiverDeclinedText = await B.evaluate(file => {
        const row = [...document.querySelectorAll('[data-transfer-message]')].find(el => el.textContent?.includes(file));
        return row?.textContent?.trim() || '';
      }, hiddenName);
      out('file offer: an active decline is not called cancellation on the sender',
        declined.visible.some(text => text.includes(hiddenName) && /Declined/.test(text)) &&
        !declined.visible.some(text => text.includes(hiddenName) && /Cancelled/.test(text)),
        JSON.stringify(declined.visible));
      out('file offer: an active decline is truthful on the receiver',
        /Declined/.test(receiverDeclinedText) && !/Cancelled/.test(receiverDeclinedText),
        JSON.stringify(receiverDeclinedText));
    }

    // Manual cancellation remains the sender's escape hatch while consent is
    // legitimately pending. The queued cancel must close the not-yet-seen
    // offer instead of leaving a stale consent sheet behind.
    await cdpB.send('Debugger.pause');
    const cancelledName = `cancelled-offer-${Date.now()}.bin`;
    await sendFile(cancelledName, bytes);
    await A.waitForFunction(file => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === file);
      return msg?.attachment?.status === 'waiting' || msg?.attachment?.recipients?.[0]?.state === 'waiting';
    }, cancelledName, { timeout: 10000 });
    const cancelRow = A.locator('[data-transfer-message]', { hasText: cancelledName }).first();
    await cancelRow.scrollIntoViewIfNeeded();
    await cancelRow.getByTestId('cancel-transfer').click();
    await A.waitForFunction(file => {
      const msg = (window.__sharetextDebug?.getMessages?.() ?? []).find(item => item.sender === 'me' && item.attachment?.name === file);
      return msg?.attachment?.status === 'cancelled' || msg?.attachment?.recipients?.[0]?.state === 'cancelled';
    }, cancelledName, { timeout: 5000 });
    await cdpB.send('Debugger.resume');
    await sleep(1500);
    const staleOffers = await B.getByTestId('incoming-file-accept').count();
    const staleOfferTexts = staleOffers ? await B.getByTestId('incoming-file-offer').allTextContents().catch(() => []) : [];
    const offerDiags = await Promise.all([A, B].map(page => page.evaluate(() =>
      (window.__sharetextDiag?.snapshot?.() ?? []).filter(event => event.stage.startsWith('fileoffer.') || event.stage === 'control.send_failed')
    ).catch(() => [])));
    out('frozen file offer: sender cancellation leaves no actionable stale offer', staleOffers === 0, JSON.stringify({ staleOffers, staleOfferTexts, offerDiags }));
  } else {
    for (const name of [
      'frozen file offer: sender time passing does not cancel consent',
      'frozen file offer: sender copy remains waiting, not cancelled',
      'file offer: sender waiting copy names the consent wait',
      'frozen file offer: exactly one actionable offer appears after wake',
      'frozen file offer: accepting after wake completes the transfer',
      'file offer: the visible consent sheet explains its expiry',
      'file offer: an ignored visible offer expires on the receiver',
      'file offer: receiver expiry reaches the sender as cancelled',
      'file offer: receiver expiry is explained as expired, not cancelled',
      'file offer: sender expiry copy says no answer, not cancelled',
      'file offer: expiry is announced truthfully to assistive technology',
      'file offer: a hidden queued offer does not expire with the visible one',
      'file offer: an active decline is not called cancellation on the sender',
      'file offer: an active decline is truthful on the receiver',
      'frozen file offer: sender cancellation leaves no actionable stale offer',
    ]) out(name, false, 'freeze unsupported');
  }

  out('frozen file offer: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('frozen file offer: flow completed without throwing', false, error.message.split('\n')[0]);
} finally {
  try { await cdpB.send('Debugger.resume'); } catch { /* already running */ }
  await browser.close();
}

const passed = results.filter(r => r.ok).length;
console.log(`\nverify-frozen-file-offer: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
