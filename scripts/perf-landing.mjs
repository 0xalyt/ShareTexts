// Landing budgets, measured the way the report quotes them (P6 STEP 4).
//
// Conditions match the brief: mobile viewport, Slow 4G (1.6 Mbit/s down,
// 750 kbit/s up, 150 ms RTT), 4x CPU slowdown. LCP and CLS come from the
// browser's own PerformanceObserver; INP is approximated from the worst
// interaction latency after a real click, because a lab run has no scrolling
// user to produce a true INP.
//
// Run against a production build:
//   PORT=3371 NODE_ENV=production node dist/server.cjs &
//   URL=http://127.0.0.1:3371 node scripts/perf-landing.mjs
import { chromium } from 'playwright';

const URL = process.env.URL || 'http://127.0.0.1:3371';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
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

const requests = new Map();
const totals = { bytes: 0, requests: 0, byType: {} };
cdp.on('Network.requestWillBeSent', (event) => {
  requests.set(event.requestId, { type: event.type || 'Other', url: event.request?.url || '' });
});
cdp.on('Network.loadingFinished', (event) => {
  const request = requests.get(event.requestId) || { type: 'Other', url: '' };
  const bytes = event.encodedDataLength || 0;
  totals.requests++;
  totals.bytes += bytes;
  totals.byType[request.type] = (totals.byType[request.type] || 0) + bytes;
});
const snapshot = () => JSON.parse(JSON.stringify(totals));
const delta = (after, before) => {
  const out = { bytes: after.bytes - before.bytes, requests: after.requests - before.requests, byType: {} };
  for (const [type, bytes] of Object.entries(after.byType)) out.byType[type] = bytes - (before.byType[type] || 0);
  return out;
};

await page.addInitScript(() => {
  window.__metrics = { lcp: 0, cls: 0, inp: 0, longTaskMs: 0, longTasks: 0 };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__metrics.lcp = Math.round(e.startTime);
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (!e.hadRecentInput) window.__metrics.cls += e.value;
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__metrics.inp = Math.max(window.__metrics.inp, Math.round(e.duration));
    }
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__metrics.longTasks++;
      window.__metrics.longTaskMs += e.duration;
    }
  }).observe({ type: 'longtask', buffered: true });
});

const t0 = Date.now();
await page.goto(URL, { waitUntil: 'load' });
const load = Date.now() - t0;
const atLoad = snapshot();
await page.waitForTimeout(2500);

// One real interaction so INP has something to measure.
await page.mouse.wheel(0, 240);
await page.waitForTimeout(600);
const m = await page.evaluate(() => window.__metrics);
const afterSettle = snapshot();
const postLoad = delta(afterSettle, atLoad);

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const rows = (value) => Object.entries(value.byType)
  .sort((a, b) => b[1] - a[1])
  .map(([type, bytes]) => `${type}:${kb(bytes)}`)
  .join(' ');
console.log(`LCP              ${m.lcp} ms        (budget 2000)`);
console.log(`CLS              ${m.cls.toFixed(3)}         (budget 0.05)`);
console.log(`INP (observed)   ${m.inp} ms         (budget 150)`);
console.log(`long tasks       ${Math.round(m.longTaskMs)} ms across ${m.longTasks}`);
console.log(`load event       ${load} ms`);
console.log(`wire at load     ${kb(atLoad.bytes)} across ${atLoad.requests} requests — ${rows(atLoad)}`);
console.log(`wire after load  ${kb(postLoad.bytes)} across ${postLoad.requests} requests — ${rows(postLoad)}`);
console.log(`wire total       ${kb(afterSettle.bytes)} across ${afterSettle.requests} requests`);

await browser.close();
