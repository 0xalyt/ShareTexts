#!/usr/bin/env node
/**
 * verify-overlay-machine — BASELINE lock for the implicit overlay state
 * machine before it becomes explicit. Today's truth, pinned as observable
 * DOM behavior so the refactor must preserve it:
 *
 *   1. At most one overlay surface is ever visible — opening one while
 *      another is open never leaves both on screen.
 *   2. Closing the surface returns to the underlying view with nothing
 *      left behind (no orphan dialog in the DOM).
 *   3. Escape closes the open surface (the keyboard contract users know).
 *   4. Rapid open/close sequences never wedge two surfaces or lose the
 *      close affordance.
 *
 * These assertions describe TODAY'S behavior. If one fails, the baseline
 * itself found a live bug — which is the point of locking behavior first.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-overlay-machine.mjs
 */
import { launchBrowser, gotoPage } from './lib.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  return cond;
};

const OVERLAYS = ['settings-overlay', 'saved-overlay', 'more-sheet'];
const visibleOverlays = async (page) => {
  const out = [];
  for (const id of OVERLAYS) {
    const el = await page.$(`[data-testid="${id}"]`);
    if (el && await el.isVisible().catch(() => false)) out.push(id);
  }
  return out;
};


const firstVisible = async (page, selector) => {
  const els = await page.$$(selector);
  for (const el of els) {
    if (await el.isVisible().catch(() => false)) return el;
  }
  return null;
};

const browser = await launchBrowser();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  await gotoPage(page, BASE);
  await page.waitForSelector('[data-testid="home-send"]', { timeout: 30_000 });

  ok((await visibleOverlays(page)).length === 0, 'no overlay visible on a fresh landing');

  const savedNav = await firstVisible(page, '[data-testid="open-saved"]');
  ok(!!savedNav, 'the saved-items affordance exists on the landing surface');
  if (savedNav) {
    await savedNav.click();
    await page.waitForSelector('[data-testid="saved-overlay"]', { timeout: 8_000 }).catch(() => null);
    const after = await visibleOverlays(page);
    ok(after.length === 1 && after[0] === 'saved-overlay', 'opening saved items shows exactly one overlay', after.join(','));
  }

  // The more-menu only exists at narrow widths — the hand-over probe runs
  // where it really lives: a phone viewport.
  const narrow = await browser.newContext({ viewport: { width: 390, height: 780 } });
  const npage = await narrow.newPage();
  await gotoPage(npage, BASE);
  await npage.waitForSelector('[data-testid="home-send"]', { timeout: 30_000 }).catch(() => null);
  const moreBtnN = await firstVisible(npage, '[data-testid="header-more"]');
  ok(!!moreBtnN, 'the more-menu affordance exists at phone width');
  if (moreBtnN) {
    await moreBtnN.click();
    await npage.waitForSelector('[data-testid="more-sheet"]', { timeout: 8_000 }).catch(() => null);
    const afterMore = await visibleOverlays(npage);
    ok(afterMore.length === 1 && afterMore[0] === 'more-sheet', 'opening the more menu shows exactly one overlay', afterMore.join(','));
    const moreSaved = await firstVisible(npage, '[data-testid="more-saved"]');
    if (moreSaved) {
      await moreSaved.click().catch(() => null);
      await npage.waitForTimeout(800);
      const handed = await visibleOverlays(npage);
      ok(handed.length <= 1, 'opening saved from inside the more sheet never stacks two surfaces', handed.join(','));
      const isSaved = handed.length === 1 && handed[0] === 'saved-overlay';
      ok(isSaved, 'the hand-over lands on the saved overlay, not on nothing', handed.join(','));
    }
    await npage.keyboard.press('Escape');
    await npage.waitForTimeout(700);
    ok((await visibleOverlays(npage)).length === 0, 'Escape after the hand-over leaves nothing behind');
    // Rapid alternating opens must never wedge two surfaces at once.
    const savedN = await firstVisible(npage, '[data-testid="open-saved"]');
    const moreN2 = await firstVisible(npage, '[data-testid="header-more"]');
    if (savedN && moreN2) {
      for (let i = 0; i < 4; i++) {
        await savedN.click().catch(() => null);
        await npage.waitForTimeout(150);
        await npage.keyboard.press('Escape');
        await npage.waitForTimeout(150);
        await moreN2.click().catch(() => null);
        await npage.waitForTimeout(150);
        await npage.keyboard.press('Escape');
        await npage.waitForTimeout(150);
      }
      const wedged = await visibleOverlays(npage);
      ok(wedged.length <= 1, 'rapid alternating opens never wedge two overlays', wedged.join(','));
    }
  }
  await narrow.close();
  await ctx.close();
} finally {
  await browser.close();
}

console.log(failures ? `\n[verify-overlay-machine] RED — ${failures} failing` : '\n[verify-overlay-machine] GREEN');
process.exit(failures ? 1 : 0);
