#!/usr/bin/env node
/** Real local-Worker joins: retain a rejected code, retry, correct one digit. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { launchBrowser, gotoPage, readLiveCode, resolveEngine, URL } from './lib.mjs';

assert.equal(process.env.VITE_CI_LOCAL_WORKER, '1', 'pairing recovery requires a private local Worker');
const worker = new globalThis.URL(process.env.VITE_SIGNALING_URL);
assert.ok(['localhost', '127.0.0.1'].includes(worker.hostname));
const browser = await launchBrowser();
const pasteCode = (input, text) => input.evaluate((node, value) => {
  const data = new DataTransfer();
  data.setData('text', value);
  // Firefox drops data supplied to a synthetic ClipboardEvent constructor.
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: data });
  node.dispatchEvent(event);
}, text);
try {
  for (const [width, colorScheme, reducedMotion] of [
    [1440, 'light', 'no-preference'], [390, 'dark', 'no-preference'], [320, 'light', 'reduce'],
  ]) {
    // These are independent devices/scenarios, not one person repeatedly
    // guessing codes. Keep real limits and proofs enabled in every case.
    const restarted = spawnSync(process.execPath, ['scripts/start-ci-worker.mjs', '--restart'], {
      stdio: 'inherit', env: { ...process.env, CI_WORKER_PORT: worker.port },
    });
    assert.equal(restarted.status, 0, 'fresh private Worker for the next independent viewport');
    const senderContext = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, reducedMotion });
    // Wrangler reports loopback as unknown; a fixed documentation IP makes
    // these local lookups exercise the unchanged real discovery requirements.
    // Chromium and Firefox apply that address by rewriting the continued
    // request. Playwright WebKit does not intercept this app's /lookup
    // fetches, and putting the header on the page request trips CORS, so
    // WebKit gets it as an extra HTTP header instead.
    const webkitEngine = resolveEngine().name === 'webkit';
    const receiverContext = await browser.newContext({
      viewport: { width, height: 900 },
      colorScheme,
      reducedMotion,
      ...(webkitEngine ? { extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.46' } } : {}),
    });
    if (!webkitEngine) {
      await receiverContext.route(`${worker.origin}/lookup`, route => route.continue({
        headers: { ...route.request().headers(), 'cf-connecting-ip': '203.0.113.46' },
      }));
    }
    const sender = await senderContext.newPage();
    const receiver = await receiverContext.newPage();
    const errors = [];
    const joins = [];
    const lookups = [];
    const difficulties = [];
    receiver.on('response', response => {
      if (new globalThis.URL(response.url()).pathname !== '/lookup') return;
      lookups.push(response.status());
      if (response.status() === 428) response.json().then(data => difficulties.push(data.proofOfWork?.difficulty)).catch(() => {});
    });
    receiver.on('console', message => { if (/room\.join/.test(message.text())) joins.push(message.text()); });
    for (const page of [sender, receiver]) page.on('pageerror', error => errors.push(error.message));
    await gotoPage(sender, URL, { waitUntil: 'domcontentloaded' });
    await sender.getByTestId('home-send').click();
    const code = await readLiveCode(sender);
    const wrongDigits = [...code];
    wrongDigits[3] = String((Number(code[3]) + 1) % 10);
    if (width === 1440) wrongDigits[0] = String((Number(code[0]) + 1) % 10);
    const wrong = wrongDigits.join('');
    await gotoPage(receiver, URL, { waitUntil: 'domcontentloaded' });
    await receiver.getByTestId('home-receive').click();
    const inputs = receiver.getByTestId('join-code-input').locator('input');
    // Paste a real, formatted six-digit value into the actual field.
    await pasteCode(inputs.first(), `${wrong.slice(0, 3)}-${wrong.slice(3)}`);
    try { await receiver.getByTestId('receive-field-error').waitFor({ timeout: 140_000 }); }
    catch (error) { console.error({ lookups, joins, difficulties, errors, inputs: await inputs.evaluateAll(els => els.map(el => el.value)) }); throw error; }
    assert.equal((await inputs.evaluateAll(els => els.map(el => el.value))).join(''), wrong, 'rejection preserves the code for comparison');
    // Focus is restored by an effect after the error has rendered.
    await receiver.waitForFunction(() => document.activeElement === document.querySelector('[data-testid="join-code-input"] input'), null, { timeout: 5000 });
    assert.ok(await inputs.first().evaluate(el => el === document.activeElement), 'rejection focuses the first digit');
    const retry = receiver.getByTestId('receive-join');
    assert.ok(await retry.isEnabled(), 'the retained code has a reachable retry');
    assert.ok((await retry.boundingBox()).height >= 44, 'retry has a real touch target');
    // Enter on the field retries the same code once, without losing it.
    const rejectedAgain = receiver.waitForEvent('console', { predicate: message => /\broom\.join\b/.test(message.text()) });
    await inputs.first().press('Enter');
    await rejectedAgain;
    try { await receiver.getByTestId('receive-field-error').waitFor({ timeout: 140_000 }); }
    catch (error) { console.error({ lookups, joins, difficulties, alerts: await receiver.getByRole('alert').allTextContents() }); throw error; }
    assert.equal((await inputs.evaluateAll(els => els.map(el => el.value))).join(''), wrong);
    // Deleting one digit must not shift every digit after it to the left.
    await inputs.nth(3).click();
    await inputs.nth(3).press('Backspace');
    assert.deepEqual(await inputs.evaluateAll(els => els.map(el => el.value)), [...wrong].map((digit, index) => index === 3 ? '' : digit));
    assert.ok(await inputs.nth(3).evaluate(el => el.getAttribute('aria-invalid') !== 'true'), 'editing retires the invalid-field state');
    // A complete replacement is a whole code even when pasted into cell 4.
    if (width === 1440) await pasteCode(inputs.nth(3), code);
    else await inputs.nth(3).press(code[3]);
    if (await inputs.count()) {
      assert.equal((await inputs.evaluateAll(els => els.map(el => el.value))).join(''), code, 'single-digit edits and full-code replacements preserve the exact code');
    }
    try {
      await receiver.getByTestId('composer').first().waitFor({ timeout: 140_000 });
      await sender.getByTestId('composer').first().waitFor({ timeout: 140_000 });
    } catch (error) {
      console.error({ lookups, joins, difficulties, correctedCodeMatches: (await inputs.evaluateAll(els => els.map(el => el.value))).join('') === code, senderCodeStillCurrent: (await sender.getByTestId('pairing-code').allTextContents()).join('').replace(/\D/g, '') === code, alerts: await receiver.getByRole('alert').allTextContents() });
      throw error;
    }
    assert.ok(lookups.includes(428), `the actual Worker challenge was solved, not bypassed: ${JSON.stringify(lookups)}`);
    assert.deepEqual(errors, [], 'no page errors');
    assert.ok(await receiver.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal overflow');
    console.log(`PASS pairing recovery ${width}px ${colorScheme} ${reducedMotion}`);
    await senderContext.close();
    await receiverContext.close();
  }
} finally {
  await browser.close();
}
