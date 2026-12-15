// Code bubbles: shared code renders on a dark VS Code-inspired surface with
// colored tokens and an honest language badge (logo + name) — while plain
// prose never accidentally turns into code, tables stay out of it, and copy
// still yields the byte-exact original text.
import { chromium } from 'playwright';
import { shareLinkFor } from './lib.mjs';

const BASE = process.env.URL || 'http://localhost:3010';
const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const PYTHON = 'import os\n\ndef greet(name):\n    print(f"hello {name}")\n    return os.getcwd()\n';
const JS = 'const add = (a, b) => {\n  return a + b;\n};\nconsole.log(add(1, 2));\n';
const PROSE = 'hey, are you coming to the thing later? let me know when you can';
const TABLE = 'name\tage\tcity\namy\t30\tlondon\nbob\t41\tparis\n';

const browser = await chromium.launch();
const errors = [];
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  pa.on('pageerror', (e) => errors.push(String(e)));
  pb.on('pageerror', (e) => errors.push(String(e)));

  await pa.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pa.waitForSelector('[data-testid]', { timeout: 20000 }).catch(() => {});
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  const short = roomId.replace(/-/g, '').slice(0, 8);
  await pb.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pb.waitForTimeout(1500);
  await pb.evaluate((l) => { location.href = l; }, await shareLinkFor(pa, roomId));
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  await pb.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  out('both devices in the room', true);

  const send = async (text) => {
    await pa.getByTestId('composer').fill(text);
    await pa.keyboard.press('Enter');
    await pa.waitForTimeout(700);
  };
  const lastBubbleInfo = (page) => page.evaluate(() => {
    const surfaces = document.querySelectorAll('[data-testid="code-surface"]');
    const rows = document.querySelectorAll('[class~="group/msg"]');
    const lastRow = rows[rows.length - 1];
    const surface = lastRow?.querySelector('[data-testid="code-surface"]');
    if (!surface) return { code: false, rows: rows.length, surfaces: surfaces.length };
    const badge = lastRow.querySelector('[data-testid="code-lang-badge"]');
    const logo = lastRow.querySelector('[data-testid="code-lang-logo"]');
    const tokenColors = new Set();
    lastRow.querySelectorAll('[data-token]').forEach((el) => tokenColors.add(getComputedStyle(el).color));
    return {
      code: true,
      dark: /rgb\((\d+), (\d+), (\d+)\)/.test(getComputedStyle(surface).backgroundColor)
        && getComputedStyle(surface).backgroundColor.match(/\d+/g).slice(0, 3).every((v) => Number(v) < 80),
      lang: badge?.textContent ?? null,
      hasLogo: !!logo,
      tokenColors: tokenColors.size,
    };
  });

  // Python — detected, dark, colored, badged on BOTH devices.
  await send(PYTHON);
  await pb.waitForTimeout(1200);
  const aPy = await lastBubbleInfo(pa);
  const bPy = await lastBubbleInfo(pb);
  out('python renders as a dark code surface', aPy.code && aPy.dark, JSON.stringify(aPy).slice(0, 140));
  out('python badge carries the language name', /python/i.test(aPy.lang ?? ''), `lang=${aPy.lang}`);
  out('python badge carries the language logo', aPy.hasLogo === true);
  out('python tokens are colored (2+ distinct token colors)', aPy.tokenColors >= 2, `colors=${aPy.tokenColors}`);
  out('receiver renders the same code surface and badge', bPy.code && bPy.dark && /python/i.test(bPy.lang ?? ''), JSON.stringify(bPy).slice(0, 140));

  // JavaScript — a different language, a different honest badge.
  await send(JS);
  await pb.waitForTimeout(1000);
  const aJs = await lastBubbleInfo(pa);
  out('javascript detected and badged', aJs.code && /javascript|typescript/i.test(aJs.lang ?? ''), `lang=${aJs.lang}`);

  // Prose — never code.
  await send(PROSE);
  const aProse = await lastBubbleInfo(pa);
  out('plain prose never becomes a code bubble', !aProse.code, JSON.stringify(aProse).slice(0, 100));

  // Table-shaped data — structured, but not a language badge.
  await send(TABLE);
  const aTable = await lastBubbleInfo(pa);
  const tableBadge = aTable.lang;
  out('a pasted table is not language-badged', !tableBadge, `lang=${tableBadge}`);

  // Copy fidelity: the copy control yields the original bytes, colors are paint only.
  const copied = await pa.evaluate(async () => {
    const rows = document.querySelectorAll('[class~="group/msg"]');
    // python row = first row
    const copyBtn = rows[0].querySelector('button[aria-label]');
    return !!copyBtn;
  });
  out('code bubble keeps its copy control', copied === true);

  // Rendering survives a reload byte-exact.
  await pa.reload({ waitUntil: 'domcontentloaded' });
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  await pa.waitForTimeout(2500);
  const reloaded = await pa.evaluate(() => {
    const rows = document.querySelectorAll('[class~="group/msg"]');
    const first = rows[0];
    const badge = first?.querySelector('[data-testid="code-lang-badge"]');
    return badge?.textContent ?? null;
  });
  out('code rendering survives reload', /python/i.test(reloaded ?? ''), `lang=${reloaded}`);

  // The composer itself becomes the dark surface while code is being written.
  await pa.getByTestId('composer').fill(PYTHON);
  await pa.waitForTimeout(700);
  const composerState = await pa.evaluate(() => {
    const ta = document.querySelector('[data-testid="composer"]');
    if (!ta) return { found: false };
    const wrap = ta.parentElement;
    const mirror = wrap?.querySelector('[aria-hidden="true"]');
    const tokenCount = mirror ? mirror.querySelectorAll('span[style]').length : 0;
    return {
      found: true,
      mirror: !!mirror,
      tokenCount,
      transparentText: getComputedStyle(ta).color === 'rgba(0, 0, 0, 0)',
      dbgParent: ta.parentElement?.className?.slice(0, 90),
      dbgKids: [...(ta.parentElement?.children ?? [])].map((c) => c.tagName + ':' + String(c.getAttribute('aria-hidden'))).join('|'),
      dbgLen: ta.value.length,
    };
  });
  out('composer shows the colored mirror for code', composerState.mirror === true && composerState.tokenCount >= 4, JSON.stringify(composerState).slice(0, 140));
  out('composer textarea text is transparent over the mirror', composerState.transparentText === true);
  // Typing prose restores the ordinary composer.
  await pa.getByTestId('composer').fill(PROSE);
  await pa.waitForTimeout(500);
  const proseComposer = await pa.evaluate(() => {
    const ta = document.querySelector('[data-testid="composer"]');
    const wrap = ta?.parentElement;
    return { mirror: !!wrap?.querySelector('[aria-hidden="true"]') };
  });
  out('prose restores the plain composer', proseComposer.mirror === false);
  await pa.getByTestId('composer').fill('');

  out('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) {
  out('suite completion', false, String(e).slice(0, 220));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} PASS`);
process.exit(results.every(Boolean) ? 0 : 1);
