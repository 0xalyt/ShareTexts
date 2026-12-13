#!/usr/bin/env node
/**
 * verify-font-loading — proves the split is a browser behavior, not merely a
 * pair of CSS files. First paint may use the core and symbol cuts, must not
 * fetch full Allo, and a visibly painted non-core glyph must fetch exactly one
 * copy of the full fallback.
 *
 * Runs against the production build because font loading depends on the real
 * HTML/CSS cache and preload relationships:
 *   npm run build && node scripts/verify-font-loading.mjs
 */
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { resolveChrome } from './lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3600 + Math.floor(Math.random() * 400);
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
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const fonts = [];
  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/fonts/')) fonts.push({ url, file: url.split('/').pop(), status: response.status() });
  });

  await page.goto(BASE, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const initial = await page.evaluate(() => ({
    roman: document.fonts.check('400 16px Allo'),
    bold: document.fonts.check('700 16px Allo'),
    fullLoaded: [...document.fonts].some((face) => face.family === 'Allo Full' && face.style === 'normal' && face.status === 'loaded'),
  }));
  out(initial.roman && initial.bold, 'normal and bold interface text use the loaded core face');
  out(fonts.some((font) => font.file === 'allo-crisp-core.woff2' && font.status === 200), 'the core Allo cut is fetched');
  out(!fonts.some((font) => font.file === 'allo-crisp.woff2'), 'first paint does not fetch the full Allo cut');
  out(!initial.fullLoaded, 'the full Allo fallback stays unloaded before it is needed');

  await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.textContent = '€ Vietnamese ế ™';
    probe.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:white;color:black;font-family:var(--st-font-sans);font-size:30px';
    document.body.appendChild(probe);
    probe.getBoundingClientRect();
  });
  await page.waitForFunction(() => [...document.fonts].some((face) => face.family === 'Allo Full' && face.style === 'normal'
    && face.weight === '100 900' && face.status === 'loaded'), null, { timeout: 5000 });
  const fullRequests = fonts.filter((font) => font.file === 'allo-crisp.woff2');
  out(fullRequests.length === 1 && fullRequests[0].status === 200,
    'painting non-core glyphs fetches exactly one full fallback',
    `${fullRequests.length} request(s)`);
} catch (error) {
  out(false, 'font loading browser proof completes', error instanceof Error ? error.message : String(error));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

console.log(`\n[verify-font-loading] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
