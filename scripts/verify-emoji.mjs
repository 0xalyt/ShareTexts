// Native emoji rendering regression. Run against a private local Worker build.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { launchBrowser, gotoPage } from './lib.mjs';

const BASE = process.env.URL || 'http://localhost:3012';
assert(['localhost', '127.0.0.1'].includes(new URL(BASE).hostname), 'Use a local app');
assert(!existsSync('public/emoji-apple'), 'No bundled Apple artwork');
const emojis = ['❤️', '👍', '😂', '😮', '🔥', '🙏'];
const browser = await launchBrowser();
try {
  const a = await browser.newContext();
  const b = await browser.newContext();
  // Backstop: even a misconfigured build must never spend production quota.
  for (const ctx of [a, b]) {
    await ctx.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await ctx.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  const pa = await a.newPage();
  const pb = await b.newPage();
  await gotoPage(pa, BASE, { waitUntil: 'domcontentloaded' });
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'));
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  await gotoPage(pb, BASE + '/s/' + roomId.replace(/-/g, '').slice(0, 8), { waitUntil: 'domcontentloaded' });
  for (const page of [pa, pb]) await page.getByTestId('composer').waitFor({ timeout: 60000 });
  await pa.getByTestId('composer').fill('Emoji rendering check');
  await pa.keyboard.press('Enter');
  await pb.getByText('Emoji rendering check', { exact: true }).waitFor();

  for (const theme of ['light', 'dark']) {
    await pb.evaluate(theme => {
      localStorage.setItem('theme', theme);
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }, theme);
    await pb.getByRole('button', { name: 'React', exact: true }).first().click();
    for (const emoji of emojis) {
      const button = pb.getByRole('button', { name: 'React with ' + emoji, exact: true }).last();
      assert.equal(await button.locator('img').count(), 0, 'No reaction images');
      const glyph = button.getByRole('img');
      assert.equal(await glyph.textContent(), emoji);
      const box = await glyph.boundingBox();
      assert(box && box.width > 0 && box.height > 0, 'Visible fixed emoji box');
    }
    await pb.getByRole('button', { name: 'React with ❤️', exact: true }).last().click();
    const chip = pa.locator('[data-testid^="reaction-chip-"]').first();
    await chip.waitFor();
    assert((await chip.textContent()).includes('❤️'), 'Unicode reaction arrived on other device');
    assert.equal(await chip.locator('img').count(), 0);
    await pb.locator('[data-testid^="reaction-chip-"]').first().click();
    await chip.waitFor({ state: 'detached' });
    console.log('PASS native picker and cross-device reaction in ' + theme);
  }
  await a.close();
  await b.close();
} finally {
  await browser.close();
}
