// Native emoji rendering regression. Run against a private local Worker build.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { shareLinkFor, launchBrowser, gotoPage } from './lib.mjs';
import { blockProductionWorker } from './lib/browser-fixtures.mjs';

const BASE = process.env.URL || 'http://localhost:3012';
assert(['localhost', '127.0.0.1'].includes(new URL(BASE).hostname), 'Use a local app');
assert(!existsSync('public/emoji-apple'), 'No bundled Apple artwork');
const emojis = ['❤️', '👍', '😂', '😮', '🔥', '🙏'];
async function verifyPalette(page) {
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-reaction-palette]');
    if (!node) return false;
    const style = getComputedStyle(node);
    const matrix = new DOMMatrix(style.transform);
    return Number(style.opacity) === 1 && Math.abs(matrix.a - 1) < .001 && Math.abs(matrix.f) < .5;
  });
  const menu = await page.locator('[data-reaction-palette] [role="menu"]').boundingBox();
  // Measure the same box the placement anchors to: the palette positions
  // against [data-reaction-anchor] (see MessageCard openActions), so measuring
  // the inner text wrapper here compared two different boxes — the geometric
  // mismatch that made this assertion flaky under CI font-timing races.
  const message = await page.locator('.st-verbatim').filter({ hasText: 'Emoji rendering check' }).evaluate(node => {
    const anchor = node.closest('[data-reaction-anchor]') ?? node.parentElement;
    const r = anchor.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  const outgoing = await page.locator('[data-slot="emoji-reaction"]').first().evaluate(node =>
    node.closest('[class~="group/msg"]').classList.contains('flex-row-reverse'));
  const preferredLeft = outgoing ? message.x + message.width - menu.width : message.x;
  const expectedLeft = Math.max(16, Math.min(page.viewportSize().width - menu.width - 16, preferredLeft));
  assert(Math.abs(menu.x - expectedLeft) < 1, 'Picker stays on the same side as its message, not at the far-away trigger');
  if (!(menu.y + menu.height <= message.y - 15 || menu.y >= message.y + message.height + 15)) {
    console.error('PLACEMENT GEOMETRY', JSON.stringify({ menu, message, viewport: page.viewportSize() }));
    assert.fail('Picker never covers its own message');
  }
  for (const emoji of emojis) {
    const button = page.getByRole('menuitem', { name: 'React with ' + emoji, exact: true });
    await button.waitFor({ state: 'visible' });
    assert.equal(await button.locator('img').count(), 0, 'No reaction images');
    const glyph = button.locator('[role="img"]');
    assert.equal(await glyph.textContent(), emoji);
    assert.deepEqual(await glyph.evaluate(node => [node.offsetWidth, node.offsetHeight]), [30, 30], 'Fixed emoji box before hover transforms');
    assert(await button.evaluate(node => {
      const r = node.querySelector('[role="img"]').getBoundingClientRect();
      return [r.left + 2, r.right - 2].every(x =>
        [r.top + 2, r.bottom - 2].every(y => node.contains(document.elementFromPoint(x, y))));
    }), 'Every option is fully visible and clickable, including beside the sidebar');
  }
}
const browser = await launchBrowser();
try {
  const a = await browser.newContext({ viewport: { width: 1463, height: 1011 } });
  const b = await browser.newContext({ viewport: { width: 1463, height: 1011 } });
  // Backstop: even a misconfigured build must never spend production quota.
  for (const ctx of [a, b]) {
    await blockProductionWorker(ctx, { hostOnly: true });
  }
  const pa = await a.newPage();
  const pb = await b.newPage();
  await gotoPage(pa, BASE, { waitUntil: 'domcontentloaded' });
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'));
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  await gotoPage(pb, BASE + (await shareLinkFor(pa, roomId)), { waitUntil: 'domcontentloaded' });
  // The composer mounts before its saved draft is interactive.
  for (const page of [pa, pb]) await page.locator('form[aria-busy="false"] [data-testid="composer"]').waitFor({ timeout: 60000 });
  await pa.getByTestId('composer').fill('Emoji rendering check');
  await pa.locator('[data-testid="send"]:enabled').waitFor({ timeout: 30000 });
  await pa.keyboard.press('Enter');
  await pb.getByText('Emoji rendering check', { exact: true }).waitFor();

  for (const width of [1463, 320]) {
    for (const page of [pa, pb]) await page.setViewportSize({ width, height: width === 320 ? 760 : 1011 });
    for (const theme of ['light', 'dark']) {
      for (const page of [pa, pb]) await page.evaluate(theme => {
        localStorage.setItem('theme', theme);
        document.documentElement.classList.toggle('dark', theme === 'dark');
      }, theme);
      // Both sides, before and after a chip changes the trigger's position.
      for (const page of [pa, pb]) {
        await page.locator('[class~="group/msg"]').first().hover();
        await page.getByRole('button', { name: 'React', exact: true }).first().click();
        await verifyPalette(page);
        await page.keyboard.press('Escape');
        await page.locator('[data-reaction-palette]').waitFor({ state: 'detached' });
      }
      await pb.locator('[class~="group/msg"]').first().hover();
      await pb.getByRole('button', { name: 'React', exact: true }).first().click();
      await verifyPalette(pb);
      await pb.getByRole('menuitem', { name: 'React with ❤️', exact: true }).click();
      const chip = pa.locator('[data-testid^="reaction-chip-"]').first();
      try {
        await chip.waitFor();
      } catch (error) {
        const local = await pb.locator('[data-testid^="reaction-chip-"]').count();
        const remote = await pa.locator('[data-testid^="reaction-chip-"]').count();
        console.error(`Reaction did not arrive: local chips=${local}, remote chips=${remote}`);
        throw error;
      }
      assert((await chip.textContent()).includes('❤️'), 'Unicode reaction arrived on other device');
      assert.equal(await chip.locator('img').count(), 0);
      await verifyPalette(pb);
      await pb.locator('[data-testid^="reaction-chip-"]').first().click();
      await pb.keyboard.press('Escape');
      await pb.locator('[data-reaction-palette]').waitFor({ state: 'detached' });
      await chip.waitFor({ state: 'detached' });
      console.log(`PASS ${width}px native picker placement and cross-device reaction in ${theme}`);
    }
  }
  await a.close();
  await b.close();
} finally {
  await browser.close();
}
