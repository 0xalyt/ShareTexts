#!/usr/bin/env node
/**
 * verify-production-smoke — the live deployment, proven end to end.
 *
 * Everything else in the gate suite runs against local builds. This one
 * answers the only question that matters after a merge: does PRODUCTION
 * actually work? Two real browsers load sharetexts.online, pair through the
 * real Cloudflare worker, and exchange one real message — checking load
 * speed, code minting, pairing, delivery, and the receipt.
 *
 * It creates one ephemeral live room (gone when it closes, like every room)
 * and sends one small text message. Read-only otherwise.
 * Both browsers opt out of first-party insights so the canary does not
 * inflate page views, joins, or transfer counts.
 *
 * Run: node scripts/verify-production-smoke.mjs
 * Env: PROD_URL overrides the target (default https://sharetexts.online).
 */
import { launchBrowser, readLiveCode, waitForChat } from './lib.mjs';

const PROD = process.env.PROD_URL || 'https://sharetexts.online';

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const browser = await launchBrowser();
let failed = false;
const optOutInsights = (context) => context.addInitScript(() => {
  localStorage.setItem('sharetext.insights.optout.v1', '1');
});
try {
  const contextA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await optOutInsights(contextA);
  const A = await contextA.newPage();
  const t0 = Date.now();
  await A.goto(PROD, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await A.getByTestId('home-send').waitFor({ timeout: 20000 });
  const loadMs = Date.now() - t0;
  out('production loads actionable', true, `${loadMs}ms`);
  if (loadMs > 5000) out('production load within 5s', false, `${loadMs}ms`);

  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  await A.waitForTimeout(1500);
  const code = await readLiveCode(A).catch(() => null);
  out('production mints a pairing code', Boolean(code));

  if (code) {
    const contextB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await optOutInsights(contextB);
    const B = await contextB.newPage();
    await B.goto(PROD, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await B.getByTestId('home-receive').click();
    await B.getByTestId('join-code-input').locator('input').first().fill(code);
    const pairedB = await waitForChat(B, 'B').then(() => true).catch(() => false);
    const pairedA = await waitForChat(A, 'A').then(() => true).catch(() => false);
    out('production pairs two devices through the real worker', pairedA && pairedB);

    if (pairedA && pairedB) {
      const probe = `production smoke ${new Date().toISOString()}`;
      await A.getByTestId('composer').first().fill(probe);
      await A.getByTestId('composer').first().press('Enter');
      await A.waitForTimeout(4000);
      const delivered = await B.evaluate((p) => document.body.innerText.includes(p), probe);
      out('production delivers a message', delivered);
      const receipt = await A.evaluate(() => /seen|✓|✔/i.test(document.body.innerText));
      out('production shows the honest receipt', receipt);
    }
  }
} catch (e) {
  failed = true;
  console.log('FAIL production smoke errored —', String(e).slice(0, 200));
} finally {
  await browser.close();
}

const passed = results.filter(r => r.ok).length;
console.log(`\nverify-production-smoke: ${passed}/${results.length} passed`);
process.exit(!failed && passed === results.length ? 0 : 1);
