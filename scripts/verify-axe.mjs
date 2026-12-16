#!/usr/bin/env node
/**
 * verify-axe — the automated accessibility gate.
 *
 * Runs axe-core against the primary journey surfaces — home, send, receive —
 * at phone and desktop widths and fails on ANY violation. The app reached
 * zero in the accessibility wave (#223); this gate keeps it there. A regression
 * in landmarks, heading order, names, contrast, or labels fails CI instead of
 * shipping silently.
 *
 * Run: URL=http://localhost:3311 node scripts/verify-axe.mjs
 */
import { createRequire } from 'node:module';
import { launchBrowser, URL, gotoPage } from './lib.mjs';

const require = createRequire(import.meta.url);
const axeSrc = require.resolve('axe-core/axe.min.js');
import { readFileSync } from 'node:fs';
const AXE = readFileSync(axeSrc, 'utf8');

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

const SURFACES = [
  { width: 390, height: 844, tag: 'mobile' },
  { width: 1440, height: 900, tag: 'desktop' },
];

const browser = await launchBrowser();
for (const vp of SURFACES) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();
  await gotoPage(page, URL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('home-send').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);

  const audit = async (surface) => {
    // inject via CDP evaluation, not addScriptTag: the production CSP blocks
    // inline <script> execution, while evaluate() is debugger-driven and CSP-
    // exempt. (local dev servers omit CSP, so addScriptTag passes locally and
    // fails in CI — the parity trap ledgered in docs/failure-ledger.md)
    await page.evaluate(AXE);
    return page.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ['violations'] });
      return r.violations.map(v => `${v.id}(${v.impact})[${v.nodes.length}]`);
    });
  };

  const homeViolations = await audit('home');
  out(`axe home-${vp.tag}: zero violations`, homeViolations.length === 0, homeViolations.join(' '));

  await page.getByTestId('home-send').click();
  await page.getByTestId('send-screen').waitFor({ timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const sendViolations = await audit('send');
  out(`axe send-${vp.tag}: zero violations`, sendViolations.length === 0, sendViolations.join(' '));
  await ctx.close();
}

// receive surface (one viewport is enough — same tree both widths)
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await gotoPage(page, URL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('home-receive').click();
  await page.waitForTimeout(1500);
  await page.evaluate(AXE);
  const recViolations = await page.evaluate(async () => {
    const r = await window.axe.run(document, { resultTypes: ['violations'] });
    return r.violations.map(v => `${v.id}(${v.impact})[${v.nodes.length}]`);
  });
  out('axe receive-mobile: zero violations', recViolations.length === 0, recViolations.join(' '));
  await ctx.close();
}

await browser.close();
const passed = results.filter(r => r.ok).length;
console.log(`\nverify-axe: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
