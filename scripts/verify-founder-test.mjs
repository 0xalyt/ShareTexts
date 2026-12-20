#!/usr/bin/env node
/**
 * verify-founder-test — Master Program finish line §1.3 as an executable
 * gate: every capability reachable in ≤2 taps from home by a FRESH stranger
 * (unseeded profile — no localStorage, no device name, nothing). The founder
 * himself couldn't find these features; this gate exists to kill that fact.
 *
 * Stranger rules:
 * - entries are located by ACCESSIBLE NAME as rendered (what a stranger
 *   perceives), never by testid — testids are only allowed to VERIFY arrival
 * - every click is a tap; disclosure expansion costs a tap like any other
 * - a capability already visible on home is 0 taps to discover, and its
 *   surface-opening tap counts normally
 *
 * Ratchet honesty: the baseline file records today's truth per capability.
 * The gate FAILS on any regression (a capability that becomes less reachable
 * than the baseline) and REPORTS gaps the baseline already knows. Closing a
 * gap means tightening the baseline in the same PR — shrink-only, exactly
 * like the line-count ratchets.
 *
 * Run through: node scripts/verify-browser.mjs founder-test
 */
import { readFileSync } from 'node:fs';
import { launchBrowser, URL as APP_URL, gotoPage } from './lib.mjs';

const BASELINE = JSON.parse(readFileSync(new globalThis.URL('./founder-test-baseline.json', import.meta.url)));

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

/** The capability matrix. entryPatterns are matched against accessible
 *  names case-insensitively; arrival is verified structurally. */
const CAPABILITIES = [
  { id: 'send-room', label: 'Send (start a room)', entries: [/\bsend\b/i], arrival: async page => !!(await page.getByTestId('send-screen').isVisible().catch(() => false)) },
  { id: 'receive-room', label: 'Receive (join a room)', entries: [/\breceive\b/i], arrival: async page => !!(await page.getByTestId('join-code-input').isVisible().catch(() => false)) },
  { id: 'spaces', label: 'Temporary Spaces', entries: [/\bspaces\b/i], arrival: async page => !!(await page.getByTestId('space-sheet').isVisible().catch(() => false)) },
  { id: 'hop', label: 'My devices (Hop)', entries: [/\bmy devices\b/i], arrival: async page => !!(await page.getByTestId('hop-sheet').isVisible().catch(() => false)) },
  { id: 'nearby', label: 'Nearby sharing', entries: [/\bnearby\b/i], arrival: async page => !!(await page.getByTestId('nearby-sheet').isVisible().catch(() => false)) },
  { id: 'saved', label: 'Saved items', entries: [/\bsaved items\b/i], arrival: async page => !!(await page.getByTestId('saved-overlay').isVisible().catch(() => false)) },
  { id: 'quickshare-receiving', label: 'Quick Share receiving', entries: [/\bquick share\b/i], arrival: async page => !!(await page.locator('[data-testid="quickshare-panel"], [data-testid="quickshare-incoming"]').first().isVisible().catch(() => false)) },
  { id: 'settings', label: 'Settings', entries: [/\bsettings\b/i], arrival: async page => !!(await page.getByTestId('settings-overlay').isVisible().catch(() => false)) },
  { id: 'share-target', label: 'Share target (OS share sheet)', entries: [/\b(share sheet|share target|add to home|install app)\b/i], arrival: async page => !!(await page.locator('[data-testid="ios-share-activation"], [data-testid="install-nudge"]').first().isVisible().catch(() => false)) },
  { id: 'recovery', label: 'Dead-room recovery', urlPath: '/s/dead00#invalid', entries: [/\b(expired|new room|try again|reconnect|recover|start over)\b/i], arrival: async page => !!(await page.locator('[role="alert"], [data-testid="invalid-link"], [data-testid="room-expired"], [data-testid="stay-rejoin"]').first().isVisible().catch(() => false)) },
  { id: 'circles', label: 'Circles', entries: [/\bcircles?\b/i], arrival: async page => !!(await page.locator('[data-testid="circle-sheet"], [data-testid="circles-panel"]').first().isVisible().catch(() => false)) },
];

/** Scan every visible interactive element a stranger can perceive, with its
 *  accessible name. Buttons, links, disclosure summaries, rows with click
 *  affordance. */
const scanPage = page => page.evaluate(() => {
  const visible = el => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.bottom > 0 && rect.top < innerHeight;
  };
  const items = [];
  const push = (el, role) => {
    const name = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!name) return;
    items.push({ role, name, testid: el.getAttribute('data-testid') || '', tag: el.tagName.toLowerCase() });
  };
  document.querySelectorAll('button, a[href], [role="button"], summary, [data-testid$="-toggle"]').forEach(el => {
    if (visible(el)) push(el, el.tagName === 'A' ? 'link' : el.tagName === 'SUMMARY' ? 'disclosure' : 'button');
  });
  return items;
});

const strangerReach = async (page, capability, maxSteps = 3) => {
  /** Returns { taps, reached, path, visibleAtHome } — taps counts clicks to
   *  REACH THE SURFACE, path records what the stranger clicked. */
  const path = [];
  for (let step = 0; step < maxSteps; step++) {
    if (await capability.arrival(page)) return { taps: step, reached: true, path };
    let items = await scanPage(page);
    const dwellUntil = Date.now() + 2500;
    while (!items.some(item => capability.entries.some(pattern => pattern.test(item.name)) && !path.includes(item.name)) && Date.now() < dwellUntil) {
      await page.waitForTimeout(500);
      items = await scanPage(page);
    }
    // A stranger never clicks the same element twice expecting a different
    // result — exclude anything already in the click path. Among the rest,
    // the most specific (shortest) label wins: the dedicated row beats the
    // section header that merely mentions the capability.
    const candidates = items.filter(item => capability.entries.some(pattern => pattern.test(item.name)) && !path.includes(item.name));
    candidates.sort((a, b) => a.name.length - b.name.length);
    const match = candidates[0];
    if (!match) return { taps: step, reached: false, path, strangerSees: items.map(i => i.name).slice(0, 30) };
    // Click by testid when available, else by role+name — the LOCATE was
    // stranger-truthful; the click mechanism is just instrumentation.
    let clicked = false;
    if (match.testid) {
      const locs = page.locator(`[data-testid="${match.testid}"]`);
      const count = await locs.count().catch(() => 0);
      for (let i = 0; i < count && !clicked; i++) {
        if (await locs.nth(i).isVisible().catch(() => false)) {
          clicked = await locs.nth(i).click({ timeout: 3000 }).then(() => true).catch(() => false);
        }
      }
    }
    if (!clicked) {
      clicked = await page.getByRole('button', { name: match.name }).first().click({ timeout: 3000 }).then(() => true).catch(() => false)
        || await page.getByText(match.name, { exact: false }).first().click({ timeout: 3000 }).then(() => true).catch(() => false);
    }
    if (!clicked) return { taps: step, reached: false, path, note: `found "${match.name}" but could not click it` };
    path.push(match.name);
    await page.waitForTimeout(1000);
  }
  return { taps: maxSteps, reached: await capability.arrival(page), path };
};

const browser = await launchBrowser();
const contexts = [];
const errors = [];
let failures = 0;

try {
  for (const [viewportName, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    for (const capability of CAPABILITIES) {
      // Every capability gets its own truly-fresh stranger profile — CLOSED
      // immediately after its drive: leaving contexts open makes every page
      // advertise nearby presence simultaneously, and later strangers see a
      // home full of phantom devices instead of the canonical cold home.
      const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(`${capability.id}: ${error.message}`));
      const startedAt = Date.now();
      const targetUrl = capability.urlPath ? `${APP_URL.replace(/\/$/, '')}${capability.urlPath}` : APP_URL;
      await gotoPage(page, targetUrl, { waitUntil: 'domcontentloaded' });
      // A stranger waits for the page to become usable — measure honestly.
      await page.getByTestId('home-send').waitFor({ timeout: 25000 }).catch(() => {});
      const homeReadyMs = Date.now() - startedAt;
      // Stranger orientation time: a human reads the page for a couple of
      // seconds before acting — which also covers honest hydration time.
      // Clicking faster than a human ever would tests nothing real.
      await page.waitForTimeout(2000);
      const result = await strangerReach(page, capability);
      const key = `${viewportName}/${capability.id}`;
      const baseline = BASELINE.capabilities[key] ?? null;
      const detail = `${result.reached ? `reached in ${result.taps} tap(s)` : 'NOT reachable'} path=[${(result.path || []).join(' → ')}] home-ready=${homeReadyMs}ms${result.strangerSees ? ' sees=[' + result.strangerSees.slice(0, 12).join(' | ') + ']' : ''}${result.note ? ' note=' + result.note : ''}`;
      if (!baseline) {
        out(`founder ${key}: ${capability.label} — no baseline (first run records it)`, true, detail + ' UNBASELINED');
        continue;
      }
      const wasReachable = baseline.reached;
      const regression = wasReachable && (!result.reached || result.taps > baseline.taps);
      const improved = result.reached && (!wasReachable || result.taps < baseline.taps);
      const gap = !result.reached || result.taps > 2;
      if (regression) failures++;
      out(`founder ${key}: ${capability.label} — ${regression ? 'REGRESSION' : improved ? 'improved (tighten the baseline!)' : gap ? 'known gap, no regression' : 'reachable within budget'}`,
        !regression,
        `${detail} baseline=${wasReachable ? `${baseline.taps}tap` : 'unreachable'}`);
      if (improved) console.log(`  ↳ IMPROVEMENT — update scripts/founder-test-baseline.json for ${key} in the same PR`);
      await context.close().catch(() => {});
      // Nearby presence lingers briefly after the socket closes; a short gap
      // keeps the next stranger's home canonical.
      await new Promise(resolve => setTimeout(resolve, 800));
    }
  }

  out('founder-test: no page errors during stranger drives', errors.length === 0, errors.slice(0, 2).join(' | '));
  if (errors.length) failures++;
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

const failed = results.filter(r => !r.ok);
console.log(failed.length ? `founder-test: ${failed.length} FAILURES` : 'founder-test: no regressions vs baseline');
process.exit(failed.length ? 1 : 0);
