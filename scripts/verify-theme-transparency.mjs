import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

// Probe the shared recipes in the running app's real compiled stylesheet.
// Settings persistence and screen composition are outside these CSS probes.
export async function verifyThemeTransparency(browser, ok, url) {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    try {
      await context.addInitScript(theme => {
        localStorage.setItem('sharetext.theme', theme);
        localStorage.setItem('sharetext.noGlass', '0');
      }, theme);
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.st-landing');
      await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.id = 'transparency-probe';
        const recipes = ['glass', 'glass-capsule', 'st-lens', 'st-lens st-lens-quiet',
          'bg-apple-canvas/85 dark:bg-night-900/85 backdrop-blur-xl',
          'bg-apple-canvas/85 dark:bg-night-800/85 backdrop-blur-sm'];
        for (const recipe of recipes) {
          const surface = document.createElement('div');
          surface.className = recipe;
          surface.innerHTML = '<span style="color:var(--color-apple-ink-muted)">Readable surface</span>';
          surface.style.cssText = 'width:160px;height:44px';
          probe.append(surface);
        }
        document.body.append(probe);
      });
      const read = () => page.locator('#transparency-probe > div').evaluateAll(elements => elements.map(el => {
        const css = getComputedStyle(el);
        const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(v => {
          const channel = Number(v) / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
        const ink = luminance(getComputedStyle(el.firstElementChild).color);
        const fill = luminance(css.backgroundColor);
        return { recipe: el.className, filter: css.backdropFilter, image: css.backgroundImage,
          contrast: (Math.max(ink, fill) + .05) / (Math.min(ink, fill) + .05),
          solid: /^rgb\(/.test(css.backgroundColor) || /[, /]1\)$/.test(css.backgroundColor),
          size: [el.offsetWidth, el.offsetHeight] };
      }));
      const baseline = await read();
      ok(`${theme}: normal glass keeps its material`, baseline[0].filter !== 'none' && baseline[2].image !== 'none');
      const cdp = await context.newCDPSession(page);
      for (const preference of ['manual', 'system', 'both']) {
        await cdp.send('Emulation.setEmulatedMedia', { features: [
          { name: 'prefers-reduced-transparency', value: preference === 'manual' ? 'no-preference' : 'reduce' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ] });
        await page.evaluate(manual => document.documentElement.classList.toggle('no-glass', manual), preference !== 'system');
        const surfaces = await read();
        ok(`${theme}, ${preference}: every material is opaque and blur-free`, surfaces.every(s => s.filter === 'none' && s.image === 'none' && s.solid));
        ok(`${theme}, ${preference}: muted text stays above 4.5:1`, surfaces.every(s => s.contrast >= 4.5));
        ok(`${theme}, ${preference}: material changes keep geometry`, surfaces.every((s, i) => s.size.join() === baseline[i].size.join()));
      }
      await cdp.send('Emulation.setEmulatedMedia', { features: [
        { name: 'forced-colors', value: 'active' },
        { name: 'prefers-reduced-transparency', value: 'reduce' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ] });
      const forced = await page.locator('#transparency-probe > div').evaluateAll(elements => {
        const reference = document.createElement('div');
        reference.style.background = 'Canvas';
        document.body.append(reference);
        const canvas = getComputedStyle(reference).backgroundColor;
        reference.remove();
        return elements.every(el => getComputedStyle(el).backgroundColor === canvas && getComputedStyle(el).backdropFilter === 'none');
      });
      ok(`${theme}: forced colors wins over reduced transparency`, forced);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page.evaluate(() => document.documentElement.classList.remove('no-glass'));
      const restored = await read();
      ok(`${theme}: clearing both preferences restores normal materials`, restored.every((s, i) => s.filter === baseline[i].filter && s.image === baseline[i].image));
    } finally { await context.close(); }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await chromium.launch();
  let failures = 0;
  try {
    await verifyThemeTransparency(browser, (label, passed) => {
      console.log(`${passed ? 'PASS' : 'FAIL'} ${label}`);
      if (!passed) failures++;
    }, process.env.URL || 'http://localhost:3010');
  } finally { await browser.close(); }
  process.exitCode = failures ? 1 : 0;
}
