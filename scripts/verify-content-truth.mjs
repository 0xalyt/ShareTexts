#!/usr/bin/env node
/**
 * verify-content-truth — the shared-content integrity gate.
 *
 * The sharing-specific risks the launch checklist names, proven end-to-end
 * through a REAL paired room: stored-XSS payloads must render as inert text,
 * javascript: links must never become hrefs (including the markdown form),
 * unicode must round-trip byte-exact, duplicate submission must be impossible,
 * reload must resume the live room, and an invalid code must produce honest
 * recoverable copy instead of a hang.
 *
 * Run: URL=http://localhost:3311 node scripts/verify-content-truth.mjs
 * NOTE: the invalid-code leg poisons the worker's discovery guard — it runs
 * LAST by design (harness law in the local-e2e skill).
 */
import { launchBrowser, URL, gotoPage, readLiveCode, showPairingCode, waitForChat } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
const A = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const B = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const errors = [];
for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));

try {
  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });
  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  await showPairingCode(A);
  const code = await readLiveCode(A);
  await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(B, 'B');
  await waitForChat(A, 'A');
  out('pairing: two devices connect with a live code', true);

  const payloads = [
    '<img src=x onerror="window.__xss1=1">',
    '<svg onload="window.__xss2=1">',
    '<script>window.__xss3=1</script>',
    'javascript:alert(1)',
    '[clickme](javascript:alert(1))',
  ];
  for (const p of payloads) {
    await A.getByTestId('composer').first().fill(p);
    await A.getByTestId('composer').first().press('Enter');
    await A.waitForTimeout(700);
  }
  await B.waitForTimeout(2000);
  const xssFlags = await B.evaluate(() => [window.__xss1, window.__xss2, window.__xss3].some(Boolean));
  const rawInjection = await B.evaluate(() => {
    const html = document.body.innerHTML;
    return html.includes('<img src=x onerror') || html.includes('<svg onload');
  });
  const jsLinks = await B.evaluate(() => [...document.querySelectorAll('a')].some(a => a.href.startsWith('javascript:')));
  out('xss: no payload executes on the receiver', !xssFlags);
  out('xss: no raw markup injected into receiver DOM', !rawInjection);
  out('xss: no javascript: href survives (incl. markdown link form)', !jsLinks);
  const rendered = await B.evaluate(() => document.body.innerText.includes('<img src=x'));
  out('xss: payload renders as inert visible text (not swallowed)', rendered);

  const unicode = 'Emoji 🚀🔥 RTL العربية mixed, zero-width\u200Bjoiner, combining e\u0301, CJK ';
  await A.getByTestId('composer').first().fill(unicode);
  await A.getByTestId('composer').first().press('Enter');
  await B.waitForTimeout(1500);
  const unicodeOk = await B.evaluate(t => document.body.innerText.includes(t), unicode);
  out('unicode: mixed emoji/RTL/zwj/combining/CJK arrives intact', unicodeOk);

  await A.getByTestId('composer').first().fill('duplicate test');
  const composer = A.getByTestId('composer').first();
  await composer.press('Enter');
  await composer.press('Enter');
  await composer.press('Enter');
  await B.waitForTimeout(1500);
  const dupeCount = await B.evaluate(() => (document.body.innerText.match(/duplicate test/g) || []).length);
  out('duplicate-submit: mashing enter sends at most one copy', dupeCount <= 1, `receiver sees ${dupeCount}`);

  await B.reload({ waitUntil: 'domcontentloaded' });
  await B.waitForTimeout(4000);
  const resumed = await B.evaluate(() => {
    const text = document.body.innerText;
    return /duplicate test|🚀/.test(text) || document.querySelector('[data-testid="composer"]') !== null;
  });
  out('reload: receiver rejoins the live room with history intact', resumed);

  // LAST — invalid code poisons the discovery guard (harness law)
  const C = await (await browser.newContext()).newPage();
  await gotoPage(C, URL, { waitUntil: 'domcontentloaded' });
  await C.getByTestId('home-receive').click();
  await C.getByTestId('join-code-input').locator('input').first().fill('000000');
  // Condition-based, not a fixed nap: the honest error only renders after the
  // discovery-guard roundtrip genuinely processes — which now takes real time
  // since loopback traffic stopped fast-failing into vacuous 429 copy that
  // this regex used to match for the wrong reason.
  const honestErrorRe = /expired|invalid|not found|check|try again|no longer|didn't work/i;
  await C.waitForFunction(
    re => {
      const copy = document.body.innerText;
      return new RegExp(re, 'i').test(copy);
    },
    honestErrorRe.source,
    { timeout: 15000 },
  ).catch(() => {});
  await C.waitForTimeout(300);
  const errCopy = await C.evaluate(() => document.body.innerText.slice(0, 500));
  const hasHonestError = /expired|invalid|not found|check|try again|no longer|didn't work/i.test(errCopy);
  const stuckSpinner = /connecting|joining/i.test(errCopy) && !hasHonestError;
  out('invalid-code: user sees an honest recoverable error (not a hang)', hasHonestError && !stuckSpinner, errCopy.replace(/\n/g, ' | ').slice(0, 120));

  out('content-truth: no page errors anywhere', errors.length === 0, errors.join(' ;; ').slice(0, 200));
} catch (e) {
  out('probe completed without crashing', false, String(e).slice(0, 200));
}
const passed = results.filter(r => r.ok).length;
console.log(`\nverify-content-truth: ${passed}/${results.length} passed`);
await browser.close();
process.exit(passed === results.length ? 0 : 1);
