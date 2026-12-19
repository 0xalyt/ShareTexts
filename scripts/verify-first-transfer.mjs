#!/usr/bin/env node
/**
 * verify-first-transfer — the first-time path the usability report measured.
 *
 * Proves the four promises a new user needs after tapping Send:
 *   · the invitation screen lets them stage what they want to move while the
 *     other device is still joining;
 *   · the staged text and file are waiting in the real composer after pairing;
 *   · an empty connected room explains what to do next instead of blanking;
 *   · the landing privacy copy names the different storage/trust models.
 *
 * Run: URL=http://localhost:3010 node scripts/verify-first-transfer.mjs
 */
import { launchBrowser, URL, gotoPage, readLiveCode, showPairingCode, waitForChat } from './lib.mjs';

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
  // The storage-model comparison lives in the docs, where a visitor looks for
  // it — the landing carries the product, not the spec sheet.
  await gotoPage(A, URL + '/docs#privacy', { waitUntil: 'domcontentloaded' });
  await A.waitForTimeout(1200);
  const trust = (await A.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');
  out('privacy: live rooms, Spaces, linked devices, and Saved Items are distinguished',
    /Live rooms/.test(trust) && /Temporary Spaces/.test(trust) && /linked devices/.test(trust) && /Saved Items/.test(trust),
    trust.slice(0, 120));
  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });
  await A.waitForTimeout(800);

  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  await showPairingCode(A);

  const validity = await A.getByTestId('code-validity').innerText().catch(() => '');
  out('first transfer: the code timer explains that it renews itself', /renews automatically/i.test(validity), validity);

  const draft = A.getByTestId('send-draft-input');
  out('first transfer: the Send screen has a place to prepare content', await draft.count() === 1);
  if (await draft.count()) {
    const box = await draft.boundingBox();
    out('first transfer: content preparation is visible in the first screen', !!box && box.y >= 0 && box.y < 900, box ? `y=${Math.round(box.y)}` : 'not rendered');
    const note = 'Prepared before the other device joined';
    await draft.fill(note);
    await A.getByTestId('send-draft-attach').setInputFiles({ name: 'launch-note.txt', mimeType: 'text/plain', buffer: Buffer.from('launch checklist') });

    const code = await readLiveCode(A);
    await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
    await B.getByTestId('home-receive').click();
    await B.getByTestId('join-code-input').locator('input').first().fill(code);
    await waitForChat(B, 'B');
    await waitForChat(A, 'A');

    const empty = A.getByTestId('room-empty');
    // IndexedDB draft restoration is intentionally asynchronous; wait for the
    // handoff to land rather than racing the first connected frame.
    await A.waitForFunction(expected => {
      const composer = document.querySelector('[data-testid="composer"]');
      const staged = document.querySelector('[data-testid="staged-attachment"]');
      return composer?.value === expected && staged?.textContent?.includes('launch-note.txt');
    }, note, { timeout: 5000 }).catch(() => {});
    const composerValue = await A.getByTestId('composer').first().inputValue();
    out('first transfer: prepared text is waiting in the composer', composerValue === note, JSON.stringify(composerValue));
    const staged = A.getByTestId('staged-attachment');
    out('first transfer: the prepared file is staged in the composer', await staged.count() === 1 && (await staged.first().innerText()).includes('launch-note.txt'));
    const stagedEmptyText = ((await empty.innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
    out('first transfer: the room names its destination', /Send to /.test(stagedEmptyText), stagedEmptyText.slice(0, 160));
    out('first transfer: the empty room acknowledges prepared content', /waiting below/i.test(stagedEmptyText) && /send/i.test(stagedEmptyText), stagedEmptyText.slice(0, 180));
    out('first transfer: the empty room adds no duplicate action buttons', await empty.locator('button').count() === 0);
  }

  // A room with nothing prepared must still explain the first action. This is
  // a separate pair because the prepared handoff intentionally replaces that
  // generic guidance with the "waiting below" state above.
  const ctxC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ctxD = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const C = await ctxC.newPage();
  const D = await ctxD.newPage();
  for (const [tag, page] of [['C', C], ['D', D]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));
  await gotoPage(C, URL, { waitUntil: 'domcontentloaded' });
  await C.getByTestId('home-send').click();
  await C.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const emptyPairCode = await readLiveCode(C);
  await gotoPage(D, URL, { waitUntil: 'domcontentloaded' });
  await D.getByTestId('home-receive').click();
  await D.getByTestId('join-code-input').locator('input').first().fill(emptyPairCode);
  await waitForChat(C, 'C');
  await waitForChat(D, 'D');
  const virginEmptyText = ((await C.getByTestId('room-empty').innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
  out('first transfer: an empty connected room explains the next action',
    /Ready to share/.test(virginEmptyText) && /note|link|file/i.test(virginEmptyText), virginEmptyText.slice(0, 160));
  out('first transfer: the empty room lists the kinds it accepts', /Text · links · photos · files/.test(virginEmptyText), virginEmptyText.slice(0, 180));

  out('first transfer: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('first transfer: flow completed without throwing', false, error.message.split('\n')[0]);
} finally {
  await browser.close();
}

const passed = results.filter(r => r.ok).length;
console.log(`\nverify-first-transfer: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
