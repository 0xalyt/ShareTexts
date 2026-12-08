import { chromium, devices } from 'playwright';
import { readdirSync } from 'node:fs';
const URL = process.env.URL || 'http://localhost:3010';
const browser = await chromium.launch();
// Exit-gating: a FAIL line must fail the run (this suite previously printed
// FAILs and still exited 0 — a red screen, a green gate).
let failures = 0;
const ok = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

// ── Desktop checks ────────────────────────────────────────────────
const D = await browser.newPage();
const errors = [];
D.on('pageerror', e => errors.push('D: ' + e.message));
await D.goto(URL, { waitUntil: 'domcontentloaded' });
await D.waitForTimeout(1500);

// 1. Theme toggle is instant: measure time from click to html class flip.
await D.evaluate(() => localStorage.setItem('sharetext.theme', 'light'));
await D.reload({ waitUntil: 'domcontentloaded' });
await D.waitForTimeout(1200);
const flipMs = await D.evaluate(async () => {
  const btn = document.querySelector('[data-testid="theme-toggle"]');
  if (!btn) return -2;
  const t0 = performance.now();
  // Perceptible moment: the .dark class landing on <html> — the frame the
  // new theme can paint. MutationObserver fires AT the mutation; the old
  // rAF poll sampled a frame later than any user perceives, and its <40ms
  // target predated the blur-fade View Transition (61e4e5e), failing by
  // construction (it printed FAIL at 279ms under load yet exited 0).
  // Budget: 100ms RAIL input response. Breakdown evidence:
  // scripts/probe-flip.mjs — app code 1–9ms, browser capture 12–66ms.
  const flipAt = await new Promise((res) => {
    const mo = new MutationObserver(() => {
      if (document.documentElement.classList.contains('dark')) { mo.disconnect(); res(performance.now()); }
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    setTimeout(() => { mo.disconnect(); res(-1); }, 3000);
  });
  return +(flipAt - t0).toFixed(1);
});
ok(`theme flip perceptible < 100ms (${flipMs}ms)`, flipMs >= 0 && flipMs < 100);

// html background must already be dark (no white frame).
const bgDark = await D.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
ok(`html bg dark after flip (${bgDark})`, bgDark === 'rgb(24, 24, 24)');

// 2. The current landing's secondary action must not relight white on hover.
// Search moved out of the header; dispatching mouseenter on its old chip
// neither found a control nor exercised CSS :hover.
const receive = D.getByTestId('home-receive');
await receive.hover();
const secondaryHover = await receive.evaluate(el => getComputedStyle(el).backgroundColor);
ok(`secondary action stays graphite on hover (${secondaryHover})`, secondaryHover === 'rgb(38, 38, 38)');

// 3. Header control heights on a consistent grid (§18 v1.3: 44px slots).
// Only the controls that are actually painted count — the phone composition
// (sm:hidden) is in the DOM with zero size and is not part of this header.
const headerHeights = await D.evaluate(() => {
  const header = document.querySelector('header');
  const controls = header.querySelectorAll('a[href="/docs"], button[aria-haspopup="listbox"], [role="switch"]');
  return Array.from(controls)
    .filter(c => c.getBoundingClientRect().height > 0)
    .map(c => Math.round(c.getBoundingClientRect().height));
});
ok(`header controls uniform heights (${headerHeights.join(',')})`, headerHeights.length >= 3 && headerHeights.every(h => h === 44));

// 4. The actual page canvas agrees with browser chrome. The old right-pane
// geometry check passed on a -1 sentinel after that pane was removed.
const landingBg = await D.locator('.st-landing').first().evaluate(el => getComputedStyle(el).backgroundColor);
ok(`landing canvas matches dark root (${landingBg})`, landingBg === bgDark);

// 5. Route switch in dark: /docs lazy load never flashes white.
const docsFlash = await D.evaluate(async () => {
  const bg = () => getComputedStyle(document.documentElement).backgroundColor;
  const before = bg();
  // Observe while navigating.
  const obs = [];
  const mo = new MutationObserver(() => obs.push(bg()));
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  history.pushState({}, '', '/docs');
  window.dispatchEvent(new PopStateEvent('popstate'));
  await new Promise(r => setTimeout(r, 1200));
  mo.disconnect();
  // A dark route switch must never paint EITHER pure white or the light
  // canvas (#fbfbfd → rgb(251, 251, 253)) for a frame.
  const sawLight = obs.some(c => c === 'rgb(255, 255, 255)' || c === 'rgb(251, 251, 253)');
  return { before, after: bg(), sawWhite: sawLight };
});
ok(`dark route switch keeps dark bg`, docsFlash.after === 'rgb(24, 24, 24)' && !docsFlash.sawWhite);

// 6. Loading shell follows saved dark theme (index.html path).
await D.evaluate(() => localStorage.setItem('sharetext.theme', 'dark'));
const shellDark = await D.evaluate(() => { location.href = '/'; return true; });
await D.waitForTimeout(1200);
await D.goto(URL, { waitUntil: 'domcontentloaded' });
ok('reload keeps dark', await D.evaluate(() => document.documentElement.classList.contains('dark')));

// Standalone articles share the app's stored choice, even against the OS.
for (const [choice, system, expected] of [
  ['dark', 'light', 'dark'], ['light', 'dark', 'light'], ['system', 'dark', 'dark'],
]) {
  await D.emulateMedia({ colorScheme: system });
  await D.evaluate(value => localStorage.setItem('sharetext.theme', value), choice);
  await D.goto(`${URL}/iphone-to-windows`, { waitUntil: 'networkidle' });
  const state = await D.evaluate(() => ({
    dark: document.documentElement.classList.contains('dark'),
    bg: getComputedStyle(document.body).backgroundColor,
    font: getComputedStyle(document.body).fontFamily,
  }));
  ok(`guide ${choice} overrides system ${system}`, state.dark === (expected === 'dark') && state.bg === (expected === 'dark' ? 'rgb(24, 24, 24)' : 'rgb(251, 251, 253)'));
  ok('guide keeps Allo', state.font.includes('Allo'));
}
await D.emulateMedia({ colorScheme: 'light' });
await D.waitForFunction(() => !document.documentElement.classList.contains('dark'), undefined, { timeout: 1000 }).catch(() => {});
ok('system guide follows a live OS change', await D.evaluate(() => !document.documentElement.classList.contains('dark') && getComputedStyle(document.body).backgroundColor === 'rgb(251, 251, 253)'));

// Follow every standalone article, not only the representative route. A
// missing bootstrap on one older file must not hide behind a green index.
const guides = readdirSync(new globalThis.URL('../public/guides/', import.meta.url)).filter(name => name.endsWith('.html'));
for (const [choice, system, expectedBg] of [
  ['dark', 'light', 'rgb(24, 24, 24)'], ['light', 'dark', 'rgb(251, 251, 253)'],
]) {
  await D.emulateMedia({ colorScheme: system });
  await D.evaluate(value => localStorage.setItem('sharetext.theme', value), choice);
  for (const name of guides) {
    await D.goto(`${URL}/guides/${name}`, { waitUntil: 'load' });
    const matches = await D.evaluate(({ dark, bg }) => document.documentElement.classList.contains('dark') === dark && getComputedStyle(document.body).backgroundColor === bg, { dark: choice === 'dark', bg: expectedBg });
    ok(`${name}: saved ${choice} wins over OS ${system}`, matches);
  }
}

// The rolling character is the only painted glyph. A visible native input
// underneath it doubles the last digit while the roll enters or exits.
for (const choice of ['light', 'dark']) {
  await D.evaluate(value => localStorage.setItem('sharetext.theme', value), choice);
  await D.goto(URL, { waitUntil: 'domcontentloaded' });
  await D.getByTestId('home-receive').click();
  const native = D.locator('[data-slot="otp-input-slot"]').first();
  await native.fill('7');
  const ink = await native.evaluate(el => ({
    native: getComputedStyle(el).color,
    roll: getComputedStyle(el.parentElement.querySelector('[data-slot="otp-input-char"]')).color,
  }));
  ok(`${choice}: native OTP glyph cannot double-paint during a roll`, ink.native === 'rgba(0, 0, 0, 0)' && ink.roll !== ink.native);
  // Hold a real join request at the network boundary: in-flight feedback
  // must stay full-strength rather than fade both its fill and its label.
  await D.routeWebSocket('**', () => {});
  await native.fill('');
  await native.pressSequentially('123456');
  const join = D.getByTestId('receive-paste');
  await D.waitForFunction(() => document.querySelector('[data-testid="receive-paste"]')?.disabled);
  await D.waitForTimeout(100);
  ok(`${choice}: joining is announced and never tinted as unavailable`, await join.evaluate(el => el.disabled && el.getAttribute('aria-busy') === 'true' && getComputedStyle(el).opacity === '1' && !!el.querySelector('[aria-hidden="true"]')));
  // Exercise the stable Room material hooks even before the separate shelf
  // feature lands. Measure actual Allo word gaps, not merely a token value.
  const gaps = await D.evaluate(() => {
    const probe = document.createElement('div');
    probe.className = 'st-room';
    probe.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    probe.setAttribute('aria-hidden', 'true');
    probe.innerHTML = '<div class="st-room-tools"><h2 style="font-size:16px">Shared here</h2></div><div class="st-room-item-header" style="font-size:12px"><span>Linux PC</span></div>';
    document.body.append(probe);
    const widths = [...probe.querySelectorAll('h2, .st-room-item-header span')].map(el => {
      const node = el.firstChild;
      const start = node.textContent.indexOf(' ');
      const range = document.createRange();
      range.setStart(node, start); range.setEnd(node, start + 1);
      return range.getBoundingClientRect().width;
    });
    probe.remove();
    return widths;
  });
  ok(`${choice}: compact Allo heading and metadata retain distinct word gaps (${gaps.map(n => n.toFixed(2)).join(' / ')}px)`, gaps.every(n => n >= 3.5));
}

// Returning readers can have the previous, dark-only guide bootstrap in
// Cache Storage. Exercise the real service worker, not a fresh-profile-only
// matrix: explicit Light on a dark OS must work online and after reloading
// offline. Seed the current URL too, so this catches future unhashed updates.
const returning = await browser.newContext({ colorScheme: 'dark' });
const guide = await returning.newPage();
guide.on('pageerror', e => errors.push('cached guide: ' + e.message));
await guide.goto(URL, { waitUntil: 'domcontentloaded' });
const article = '/guides/iphone-to-windows.html';
const html = await (await returning.request.get(URL + article)).text();
const bootstrap = html.match(/src="([^"<>]*\/guides\/theme\.js[^"<>]*)"/)[1];
ok('guide bootstrap bypasses a previous worker\'s unversioned cache', bootstrap !== '/guides/theme.js');
await guide.evaluate(async (current) => {
  localStorage.setItem('sharetext.theme', 'light');
  await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  }
  const urls = [...new Set(['/guides/theme.js', current])];
  for (const key of await caches.keys()) {
    const cache = await caches.open(key);
    for (const path of urls) await cache.delete(path);
  }
  const fixture = await caches.open('guide-theme-regression');
  const legacy = `(function(){var saved=localStorage.getItem('sharetext.theme');var dark=saved==='dark'||(saved!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);if(dark)document.documentElement.classList.add('dark');document.documentElement.style.colorScheme=dark?'dark':'light';})();`;
  for (const path of urls) await fixture.put(path, new Response(legacy, { headers: { 'Content-Type': 'text/javascript' } }));
}, bootstrap);
await guide.goto(URL + article, { waitUntil: 'networkidle' });
const isLightGuide = () => guide.evaluate(() => document.documentElement.classList.contains('light') && !document.documentElement.classList.contains('dark') && getComputedStyle(document.documentElement).colorScheme === 'light');
ok('cached guide bootstrap refreshes before paint for returning Light readers', await isLightGuide());
await returning.setOffline(true);
await guide.reload({ waitUntil: 'networkidle' });
ok('refreshed guide theme remains Light on offline reload', await isLightGuide());
await returning.close();

console.log('PAGE ERRORS:', errors.length ? errors.join(' | ') : 'none');
if (errors.length) failures++;
await browser.close();
if (failures) {
  console.log(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL THEME CHECKS GREEN');
