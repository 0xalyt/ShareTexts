#!/usr/bin/env node
/**
 * verify-first-paint — the landing's largest paint must not wait for React.
 *
 * The document shell has exactly the hero film's geometry, so it can paint the
 * real selected poster while the JavaScript is still arriving. When React
 * replaces the shell with the same-sized picture, the browser has no larger
 * paint to report. This is a browser proof, not a static HTML string check.
 *
 * Run against a production build:
 *   npm run build && node scripts/verify-first-paint.mjs
 */
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { resolveChrome } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const server = spawn(process.execPath, [join(ROOT, 'dist/server.cjs')], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' },
  stdio: 'ignore',
});
let browser;
try {
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    up = await fetch(BASE, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok).catch(() => false);
    if (!up) await new Promise((resolve) => setTimeout(resolve, 125));
  }
  if (!up) throw new Error('production test server did not start');

  const exe = resolveChrome();
  browser = await chromium.launch(exe ? { executablePath: exe } : {});
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  await page.addInitScript(() => {
    window.__firstPaint = { lcp: 0, element: '', entries: [], shellFilmRect: null };
    const captureShellRect = () => {
      const el = document.querySelector('.st-sk--picture');
      if (el && !window.__firstPaint.shellFilmRect) {
        const r = el.getBoundingClientRect();
        window.__firstPaint.shellFilmRect = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
    };
    captureShellRect();
    new MutationObserver(captureShellRect).observe(document, { childList: true, subtree: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__firstPaint.lcp = Math.round(entry.startTime);
        const el = entry.element;
        window.__firstPaint.element = el ? `${el.tagName}.${String(el.className)}` : 'none';
        window.__firstPaint.entries.push({ t: Math.round(entry.startTime), el: window.__firstPaint.element, size: entry.size, url: entry.url || '' });
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  });

  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(2000);
  const m = await page.evaluate(() => window.__firstPaint);
  const firstLarge = m.entries[0] || { t: 0, el: 'none' };
  out(firstLarge.el.includes('st-sk--picture') || firstLarge.el.includes('st-skel__poster'),
    'the first largest paint is the document shell hero picture',
    `${firstLarge.el} at ${firstLarge.t} ms; browser LCP after hydration: ${m.element || 'none'} at ${m.lcp} ms`);
  out(firstLarge.t > 0 && firstLarge.t <= 2000, 'the real hero poster is large-painted within 2.0s on Slow 4G with 4x CPU', `${firstLarge.t} ms`);
  const liveFilmRect = await page.evaluate(() => {
    const el = document.querySelector('.hero-film-picture');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const shellRect = m.shellFilmRect;
  const geometryDelta = shellRect && liveFilmRect ? Math.max(
    Math.abs(shellRect.x - liveFilmRect.x), Math.abs(shellRect.y - liveFilmRect.y),
    Math.abs(shellRect.width - liveFilmRect.width), Math.abs(shellRect.height - liveFilmRect.height),
  ) : 999;
  out(geometryDelta <= 1, 'the document shell hero geometry matches the live hero within 1px on a phone',
    shellRect && liveFilmRect ? `max delta ${geometryDelta.toFixed(3)}px` : 'missing shell or live film');
  const largerHydratedPaint = firstLarge.size ? m.entries.slice(1).find((entry) => entry.size > firstLarge.size) : null;
  out(!largerHydratedPaint, 'hydration does not replace the shell with a larger hero paint',
    largerHydratedPaint ? `${largerHydratedPaint.el} grew ${firstLarge.size} → ${largerHydratedPaint.size} at ${largerHydratedPaint.t} ms` : 'the first paint remains the largest');
  await ctx.close();

  // Geometry is responsive, not one mobile rectangle. Probe the breakpoints
  // where the lede becomes one line, the desktop QR joins the action row, and
  // the wide layout settles. These are fast loads; the Slow-4G budget above is
  // measured once on the phone-sized first visit.
  const geometryFailures = [];
  for (const width of [639, 1024, 1440]) {
    const geoCtx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const geoPage = await geoCtx.newPage();
    await geoPage.addInitScript(() => {
      window.__shellFilmRect = null;
      const capture = () => {
        const el = document.querySelector('.st-sk--picture');
        if (el && !window.__shellFilmRect) {
          const r = el.getBoundingClientRect();
          window.__shellFilmRect = { x: r.x, y: r.y, width: r.width, height: r.height };
        }
      };
      capture();
      new MutationObserver(capture).observe(document, { childList: true, subtree: true });
    });
    await geoPage.goto(BASE, { waitUntil: 'load' });
    await geoPage.waitForTimeout(250);
    const shell = await geoPage.evaluate(() => window.__shellFilmRect);
    const live = await geoPage.evaluate(() => {
      const el = document.querySelector('.hero-film-picture');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    const delta = shell && live ? Math.max(
      Math.abs(shell.x - live.x), Math.abs(shell.y - live.y),
      Math.abs(shell.width - live.width), Math.abs(shell.height - live.height),
    ) : 999;
    if (delta > 1) geometryFailures.push(`${width}px delta ${delta.toFixed(3)}`);
    await geoCtx.close();
  }
  out(geometryFailures.length === 0, 'the document shell hero geometry matches the live hero across breakpoints',
    geometryFailures.length ? geometryFailures.join('; ') : 'phone, lede-breakpoint, and desktop widths within 1px');

  // A linked-room reload shows the room skeleton, never the landing film.
  // Preloading a poster there would steal exactly the bandwidth the room is
  // waiting for. Seed storage before the document script, as a reload does.
  const roomCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await roomCtx.addInitScript(() => {
    localStorage.setItem('sharetext.session.v1', JSON.stringify({ roomId: 'room-resume', partnerName: 'Linux PC', messages: [{ id: 'm1' }] }));
  });
  const roomPage = await roomCtx.newPage();
  // Keep React out of this probe: the assertion is about the document boot
  // preload, not about where an invalid tiny fixture later sends the app.
  await roomPage.route('**/assets/index-*.js', (route) => route.abort());
  const posterRequests = [];
  roomPage.on('request', (request) => {
    if (request.url().includes('/film/') && request.url().includes('poster')) posterRequests.push(request.url());
  });
  await roomPage.goto(BASE, { waitUntil: 'domcontentloaded' });
  await roomPage.waitForTimeout(300);
  out(posterRequests.length === 0, 'a linked-room reload does not preload the landing film poster', `${posterRequests.length} request(s)`);
  await roomCtx.close();
} catch (error) {
  out(false, 'first-paint browser proof completes', error instanceof Error ? error.message : String(error));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

console.log(`\n[verify-first-paint] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
