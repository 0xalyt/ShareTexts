// The transport strip is credibility in the wordmark manner: quiet marks
// naming only protocols the app verifiably implements, in one row, linking
// to the docs that spell out each claim. It must never invent logos, never
// compete with the primary actions, and never shift the hero layout.
import { launchBrowser, URL, gotoPage } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await launchBrowser();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await gotoPage(page, URL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('home-send').waitFor({ timeout: 25000 });

  const strip = page.getByTestId('transport-strip');
  let visible = false;
  try { await strip.waitFor({ timeout: 8000 }); visible = await strip.isVisible(); } catch { /* below */ }
  out('the transport strip renders on the landing', visible);

  const text = (await strip.textContent().catch(() => '')) || '';
  for (const mark of ['WebRTC', 'SCTP', 'DTLS', 'AES-256-GCM']) {
    out(`the strip carries its honest mark: ${mark}`, text.includes(mark), text.slice(0, 80));
  }
  // No invented imagery: the strip is typographic only.
  out('the strip is typographic — no fake logos', await strip.locator('img, svg').count() === 0);
  // It is one link to the docs, nothing more interactive.
  const href = await strip.getAttribute('href').catch(() => null);
  out('the strip links to the protocol documentation', href === '/docs', String(href));
  // The hero actions outrank it: send/receive buttons exist and the strip
  // sits lower in the visual order.
  const order = await page.evaluate(() => {
    const strip = document.querySelector('[data-testid="transport-strip"]');
    const send = document.querySelector('[data-testid="home-send"]');
    if (!strip || !send) return null;
    return send.getBoundingClientRect().top < strip.getBoundingClientRect().top ? 'send-first' : 'strip-first';
  });
  out('primary actions outrank the strip', order === 'send-first', String(order));

  // Landscape phones keep it out of the way, like the film.
  const ctxLandscape = await browser.newContext({ viewport: { width: 844, height: 390 } });
  const lp = await ctxLandscape.newPage();
  await gotoPage(lp, URL, { waitUntil: 'domcontentloaded' });
  await lp.getByTestId('home-send').waitFor({ timeout: 25000 });
  const hiddenInLandscape = await lp.getByTestId('transport-strip').isVisible().catch(() => null);
  out('small landscape keeps the strip out of the way', hiddenInLandscape === false, String(hiddenInLandscape));
  await ctxLandscape.close();

  out('no page errors', errors.length === 0, errors[0] ?? '');
} catch (e) {
  out('suite completed without a harness exception', false, String(e).slice(0, 140));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} assertions green`);
process.exit(results.every(Boolean) ? 0 : 1);
