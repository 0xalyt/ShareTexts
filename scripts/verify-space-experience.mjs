// Space experience suite (§12) — the redesigned journey through the REAL UI.
//
// Needs the dev server (default :3010):
//   URL=http://localhost:3010 node scripts/verify-space-experience.mjs
//
// Covers what the brief asks and verify-space-ui doesn't already own:
//   create (generated code + advanced options collapsed) → collision
//   feedback → share sheet order (code → copy → optional QR, copy state) →
//   2nd device joins → device roster + count → refresh → reopen from the
//   landing (no token in the URL) → mobile viewport → dark theme → RTL →
//   close (creator AND joiner see the closed screen) → invalid code with
//   one-gesture recovery. Expiry/collision/rate-limit are owned by the
//   server suites (verify-space, verify-space-code) under the test clock.
import { launchBrowser, URL } from './lib.mjs';
import crypto from 'node:crypto';

const ALPHA = 'ACDEFGHJKMNPQRTUVWXYZ234679';
const freshCode = () => Array.from(crypto.randomBytes(8)).map(b => ALPHA[b % ALPHA.length]).join('');
const UNKNOWN = freshCode(); // random 8 — never created

let pass = 0, fail = 0;
const ok = (n, c, x = '') => {
  if (c) { pass++; console.log(`  ok  ${n}${x ? ' — ' + x : ''}`); }
  else { fail++; console.log(`FAIL  ${n}${x ? ' — ' + x : ''}`); }
};

const browser = await launchBrowser();
const errors = [];
const mk = async ({ viewport = { width: 1366, height: 900 }, theme, locale } = {}) => {
  const ctx = await browser.newContext({ viewport });
  await ctx.route('https://*.workers.dev/**', route => route.abort());
  await ctx.routeWebSocket('wss://*.workers.dev/**', socket => socket.close());
  try { await ctx.grantPermissions(['clipboard-read', 'clipboard-write']); } catch { /* best effort */ }
  if (theme) await ctx.addInitScript(k => { try { localStorage.setItem('sharetext.theme', k); } catch { /* private mode */ } }, theme);
  if (locale) await ctx.addInitScript(l => { try { localStorage.setItem('sharetext.locale', l); } catch { /* private mode */ } }, locale);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const url = (m.location && m.location()?.url) || '';
    // The invalid-code journey provokes a DELIBERATE no-oracle 404 from
    // /space/join-code — Chromium logs every 4xx resource to the console,
    // but that response IS the designed behaviour under test.
    if (/\/space\/join-code/.test(url)) return;
    errors.push(`[console] ${url || '?'} ${m.text().slice(0, 120)}`);
  });
  return { ctx, page };
};

try {
  // ── creator: generated-code path + progressive disclosure ─────────────
  const A = await mk();
  await A.page.goto(URL + '/space/create', { waitUntil: 'domcontentloaded' });
  await A.page.waitForSelector('[data-testid="space-code-input"]', { timeout: 15000 });

  const optOpen = await A.page.locator('[data-testid="space-create-optional"]').evaluate(el => el.open);
  ok('create: advanced options collapsed by default', optOpen === false);

  const slider = A.page.locator('[data-testid="space-duration-slider"]');
  ok('create: duration selection is a slider', await slider.isVisible());
  const durationOutput = () => A.page.locator('[data-testid="space-create-duration"] output').textContent();
  ok('create: one day remains the default lifetime', /1 day/.test((await durationOutput()) || ''), await durationOutput());
  await slider.focus();
  await A.page.keyboard.press('End');
  ok('create: slider reaches the one-month maximum', /30 days/.test((await durationOutput()) || ''), await durationOutput());
  const monthCloseText = (await A.page.locator('[data-testid="space-create-duration"] p').first().textContent()) || '';
  ok('create: month closing time includes the calendar date', /[A-Z][a-z]{2}\s+\d{1,2}/.test(monthCloseText), monthCloseText);
  await A.page.keyboard.press('Home');
  await A.page.keyboard.press('ArrowRight');
  await A.page.keyboard.press('ArrowRight');
  ok('create: slider returns precisely to one day', /1 day/.test((await durationOutput()) || ''), await durationOutput());

  await A.page.locator('[data-testid="space-code-generate"]').click();
  const gen = await A.page.inputValue('[data-testid="space-code-input"]');
  ok('create: generate fills a 4+4 formatted code', /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(gen), gen);
  await A.page.waitForFunction(
    () => /available/i.test(document.querySelector('[data-testid="space-code-status"]')?.textContent || ''),
    { timeout: 10000 },
  ).catch(() => {});
  const genStatus = (await A.page.locator('[data-testid="space-code-status"]').textContent() || '').trim();
  ok('create: generated code availability resolves', /available/i.test(genStatus), genStatus);

  await A.page.locator('[data-testid="space-create-cta"]').click();
  await A.page.waitForURL(/\/space\/[0-9a-f-]{36}#k=/, { timeout: 15000 });
  const spaceUrl = A.page.url();
  const spaceId = spaceUrl.match(/\/space\/([0-9a-f-]{36})/)[1];
  await A.page.waitForSelector('[data-testid="space-code-chip"]', { timeout: 15000 });
  const chip0 = (await A.page.locator('[data-testid="space-code-chip"]').textContent()).trim();
  ok('create lands in the space with the code in the header', chip0 === gen, chip0);
  ok('space is empty and honest about it', await A.page.locator('[data-testid="space-empty"]').isVisible());
  const emptyShare = ((await A.page.locator('.st-space-empty-share').textContent()) || '').replace(/\s+/g, ' ').trim();
  ok('empty space says how people join', emptyShare === 'People join with the code or invite link. Both are in Share above.', emptyShare);

  // ── share sheet: CODE first, then copy → optional QR ─────────────────
  await A.page.locator('[data-testid="space-share-btn"]').click();
  await A.page.waitForSelector('[data-testid="space-share"]', { timeout: 10000 });
  const shareCode = (await A.page.locator('[data-testid="space-share-code"]').textContent()).trim();
  ok('share sheet leads with the human code', shareCode === gen, shareCode);
  const order = await A.page.evaluate(() => {
    const sheet = document.querySelector('[data-testid="space-share"]');
    const q = s => (sheet ? sheet.querySelector(s) : null);
    const code = q('[data-testid="space-share-code"]'), qr = q('[data-testid="space-share-qr"]'), copy = q('[data-testid="space-share-copy-code"]');
    if (!code || !qr || !copy) return 'missing';
    const codeFirst = !!(code.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING);
    const copyFirst = !!(copy.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING);
    return codeFirst && copyFirst;
  });
  ok('share order: code → copy → optional QR', order === true, String(order));

  await A.page.locator('[data-testid="space-share-qr"]').click();
  await A.page.waitForSelector('[data-testid="space-share"] svg[width="208"]', { timeout: 10000 }).catch(() => {});
  ok('QR toggle renders a real QR', await A.page.locator('[data-testid="space-share"] svg[width="208"]').count() >= 1);

  await A.page.locator('[data-testid="space-share-copy-code"]').click();
  await A.page.waitForTimeout(500);
  // Both labels live in the DOM (stable-width crossfading swap) — the truth
  // is which one is visible, and visibility is aria-hidden state.
  const copyStates = A.page.locator('[data-testid="space-share-copy-code"] .inline-grid > span');
  const doneHidden = await copyStates.nth(1).getAttribute('aria-hidden');
  ok('copy code flips to copied', doneHidden !== 'true', `done-state aria-hidden=${doneHidden}`);
  await A.page.keyboard.press('Escape');
  await A.page.waitForSelector('[data-testid="space-share"]', { state: 'hidden', timeout: 5000 }).catch(() => {});

  // ── collision feedback in the create sheet (2nd device) ──────────────
  const B = await mk();
  await B.page.goto(URL + '/space/create', { waitUntil: 'domcontentloaded' });
  await B.page.waitForSelector('[data-testid="space-code-input"]', { timeout: 15000 });
  await B.page.fill('[data-testid="space-code-input"]', gen.toLowerCase());
  await B.page.waitForFunction(
    () => /already in use/i.test(document.querySelector('[data-testid="space-code-status"]')?.textContent || ''),
    { timeout: 10000 },
  ).catch(() => {});
  const taken = (await B.page.locator('[data-testid="space-code-status"]').textContent() || '').trim();
  ok('collision: taken code says so inline', /already in use/i.test(taken), taken);

  // ── join by typing the code (auto-submit on the 8th char) ────────────
  await B.page.goto(URL + '/space/join', { waitUntil: 'domcontentloaded' });
  await B.page.waitForSelector('[data-testid="space-join-code-input"]', { timeout: 15000 });
  await B.page.type('[data-testid="space-join-code-input"]', gen.replace('-', ''));
  await B.page.waitForURL(new RegExp(spaceId.replace(/-/g, '-')), { timeout: 15000 });
  ok('join lands in the same space', B.page.url().includes(spaceId), B.page.url().slice(0, 60));

  // ── connected-devices roster (§6) ────────────────────────────────────
  await A.page.waitForSelector('[data-testid="space-devices"]', { timeout: 20000 });
  const rowsA = await A.page.locator('[data-testid="space-devices"] li').count();
  ok('creator sees the device roster', rowsA === 2, `rows=${rowsA}`);
  const countA = (await A.page.locator('[data-testid="space-members"]').textContent() || '').trim();
  ok('count agrees with the roster', /2\s*devices/i.test(countA), countA);

  await B.page.waitForSelector('[data-testid="space-devices"]', { timeout: 20000 });
  const selfRows = await B.page.locator('[data-testid="space-devices"] li:has-text("This device")').count();
  ok('joiner roster marks this device', selfRows === 1, `self=${selfRows}`);

  // ── refresh keeps the space (fragment token) ─────────────────────────
  await A.page.reload({ waitUntil: 'domcontentloaded' });
  await A.page.waitForSelector('[data-testid="space-code-chip"]', { timeout: 15000 });
  ok('refresh keeps you in the space', A.page.url().includes(spaceId));
  await A.page.waitForSelector('[data-testid="space-devices"]', { timeout: 20000 });
  const rowsRefresh = await A.page.locator('[data-testid="space-devices"] li').count();
  ok('roster survives the refresh', rowsRefresh === 2, `rows=${rowsRefresh}`);

  // ── reopen from the landing recent list (no token in the URL) ────────
  // The row is identified by the space's own name (it appears in h1 and in
  // the recent row); the action label itself is `space.reopen` ("Open").
  const spaceName = (await A.page.locator('h1').first().textContent() || '').trim();
  // §18 moved the Temporary Space block off the hero: the recents now live
  // inside the Space sheet, one level down behind the Home row. Same check,
  // one extra tap — the sheet is the new "landing offers the space".
  await A.page.goto(URL + '/', { waitUntil: 'domcontentloaded' });
  await A.page.getByTestId('home-tools-toggle').click();
  await A.page.getByTestId('home-space').click();
  await A.page.waitForSelector('[data-testid="space-sheet"]', { timeout: 15000 });
  const reopenBtn = A.page.locator('[data-testid="space-sheet"] button').filter({ has: A.page.getByText(spaceName, { exact: true }) }).first();
  ok('landing offers the recent space', await reopenBtn.isVisible());
  await reopenBtn.click();
  await A.page.waitForURL(/\/space\/[0-9a-f-]{36}/, { timeout: 15000 });
  await A.page.waitForSelector('[data-testid="space-code-chip"]', { timeout: 15000 });
  ok('reopen re-enters without a token in the URL',
    A.page.url().includes(spaceId) && !A.page.url().includes('#k='),
    A.page.url().replace(URL, ''));

  // ── mobile viewport ──────────────────────────────────────────────────
  await A.page.setViewportSize({ width: 390, height: 844 });
  await A.page.waitForTimeout(300);
  const mob = await A.page.evaluate(() => {
    const send = document.querySelector('[data-testid="space-send"]')?.getBoundingClientRect();
    return {
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      sendRight: send ? send.right : null,
      sendBottom: send ? send.bottom : null,
      vh: window.innerHeight, vw: window.innerWidth,
    };
  });
  ok('mobile: composer + share + send visible',
    await A.page.locator('[data-testid="space-composer"]').isVisible()
    && await A.page.locator('[data-testid="space-share-btn"]').isVisible()
    && await A.page.locator('[data-testid="space-send"]').isVisible());
  ok('mobile: no horizontal overflow', mob.overflowX === 0, `ox=${mob.overflowX}`);
  ok('mobile: send button inside the viewport',
    mob.sendRight !== null && mob.sendRight <= mob.vw + 1 && mob.sendBottom <= mob.vh + 1,
    `right=${mob.sendRight} bottom=${mob.sendBottom} vp=${mob.vw}x${mob.vh}`);
  await A.page.setViewportSize({ width: 320, height: 844 });
  const narrow = await A.page.getByTestId('space-share-btn').evaluate(button => ({
    width: button.getBoundingClientRect().width,
    iconWidth: button.querySelector('svg')?.getBoundingClientRect().width ?? 0,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  }));
  ok('320px: Share has room for its label and icon', narrow.width > 70 && narrow.iconWidth >= 13 && narrow.overflow === 0, JSON.stringify(narrow));
  await A.page.setViewportSize({ width: 1366, height: 900 });

  // ── dark theme (fresh device, seeded before paint) ───────────────────
  // NOTE: a link joiner never sees the code chip — the server stores only
  // sha256(code) (F21 no-plaintext rule), so readiness = the members count.
  const D = await mk({ theme: 'dark' });
  await D.page.goto(spaceUrl, { waitUntil: 'domcontentloaded' });
  await D.page.waitForSelector('[data-testid="space-members"]', { timeout: 15000 });
  ok('link joiner lands in the space', await D.page.locator('[data-testid="space-composer"]').isVisible());
  const dark = await D.page.evaluate(() => ({
    cls: document.documentElement.classList.contains('dark'),
    composerBg: getComputedStyle(document.querySelector('[data-testid="space-composer"]')).backgroundColor,
  }));
  ok('dark: html.dark applied before paint', dark.cls === true);
  ok('dark: composer switches to the dark surface',
    dark.composerBg.includes('0.05') && !dark.composerBg.startsWith('rgb(255, 255, 255)'), dark.composerBg);

  // ── RTL (Arabic device on the space view) ────────────────────────────
  const R = await mk({ locale: 'ar' });
  await R.page.goto(spaceUrl, { waitUntil: 'domcontentloaded' });
  await R.page.waitForSelector('[data-testid="space-members"]', { timeout: 15000 });
  const rt = await R.page.evaluate(() => ({
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  ok('RTL: space view is dir=rtl lang=ar', rt.dir === 'rtl' && rt.lang === 'ar', `${rt.dir}/${rt.lang}`);
  ok('RTL: no sideways scroll', rt.overflowX === 0, `ox=${rt.overflowX}`);

  // Closing is destructive and irreversible. A short press must be harmless;
  // only a completed hold closes the space, and both devices see the authoritative result.
  await A.page.getByTestId('space-actions').click();
  const hold = A.page.getByTestId('space-hold-close');
  await hold.click();
  await A.page.waitForTimeout(1000);
  ok('short close press keeps the space open', await A.page.getByTestId('space-composer').isVisible());
  await hold.focus();
  await A.page.keyboard.down('Space');
  await A.page.waitForTimeout(200);
  await A.page.keyboard.up('Space');
  await A.page.waitForTimeout(1000);
  ok('released keyboard hold does not close the space', await A.page.getByTestId('space-composer').isVisible());
  // Assistive activation has no sustained press. Offer the explicit
  // confirmation instead of leaving those users unable to close it.
  await hold.evaluate(button => button.click());
  const closeConfirm = A.page.getByRole('dialog', { name: 'Close this space?', exact: true });
  await closeConfirm.waitFor();
  ok('assistive activation has an explicit confirmation', await closeConfirm.isVisible());
  await closeConfirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await closeConfirm.waitFor({ state: 'detached' });
  ok('cancelled assistive close keeps the space', await A.page.getByTestId('space-composer').isVisible());
  await A.page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'space-hold-close', null, { timeout: 1500 }).catch(() => {});
  ok('cancelled assistive close restores focus to its menu action', await hold.evaluateAll(buttons => buttons.some(button => button === document.activeElement)), await A.page.evaluate(() => document.activeElement?.outerHTML.slice(0, 180)));
  if (await A.page.getByTestId('space-actions-sheet').isVisible()) {
    await A.page.keyboard.press('Escape');
    await A.page.getByTestId('space-actions-sheet').waitFor({ state: 'detached' });
  }
  await A.page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'space-actions', null, { timeout: 1500 }).catch(() => {});
  ok('closing the returned menu restores focus to More', await A.page.getByTestId('space-actions').evaluate(button => button === document.activeElement));
  await A.page.getByTestId('space-actions').click();
  const holdBox = await hold.boundingBox();
  await A.page.mouse.move(holdBox.x + holdBox.width / 2, holdBox.y + holdBox.height / 2);
  await A.page.mouse.down();
  await A.page.waitForTimeout(1000);
  await A.page.mouse.up();
  await A.page.waitForSelector('text=/this space is closed/i', { timeout: 15000 });
  ok('creator lands on the closed screen', true);
  const homeBtn = await A.page.getByRole('button', { name: /home|back|start/i }).first().isVisible().catch(() => false);
  ok('closed screen offers a way back', homeBtn);
  await B.page.waitForSelector('text=/this space is closed/i', { timeout: 20000 });
  ok('joiner is told the space closed', true);
  await A.page.waitForFunction(id => !JSON.parse(localStorage.getItem('sharetext.space.creds.v1') || '{}')[id], spaceId);
  await A.page.waitForTimeout(1100); // The next countdown tick reads credentials again.
  ok('a space opened from Recent stays closed after its credential is removed',
    await A.page.getByText(/this space is closed/i).isVisible());

  // ── invalid code: no-oracle message + one-gesture recovery ───────────
  const C = await mk();
  await C.page.goto(URL + '/space/join', { waitUntil: 'domcontentloaded' });
  await C.page.waitForSelector('[data-testid="space-join-code-input"]', { timeout: 15000 });
  await C.page.type('[data-testid="space-join-code-input"]', UNKNOWN);
  await C.page.waitForSelector('text=/no space with that code/i', { timeout: 15000 });
  ok('invalid code: one no-oracle message', true);
  const rec = await C.page.evaluate(() => {
    const el = document.querySelector('[data-testid="space-join-code-input"]');
    return { focused: document.activeElement === el, sel: el.selectionEnd - el.selectionStart, len: el.value.length };
  });
  ok('invalid code: failed code selected for a one-gesture retry',
    rec.focused && rec.len > 0 && rec.sel === rec.len, JSON.stringify(rec));
  ok('invalid code: join stays available for retry',
    await C.page.locator('[data-testid="space-join-cta"]').isEnabled());

  // Touch implicit capture delivers outside movement to the held button,
  // without pointerleave. That motion must cancel the close hold, not finish it.
  const T = await mk({ viewport: { width: 390, height: 844 } });
  await T.page.goto(URL + '/space/create', { waitUntil: 'domcontentloaded' });
  await T.page.getByTestId('space-code-generate').click();
  await T.page.getByTestId('space-create-cta').click();
  await T.page.waitForURL(/\/space\/[0-9a-f-]{36}#k=/, { timeout: 15000 });
  await T.page.getByTestId('space-actions').click();
  const touchHold = T.page.getByTestId('space-hold-close');
  const touchBox = await touchHold.boundingBox();
  const touchPointer = { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, clientX: touchBox.x + touchBox.width / 2, clientY: touchBox.y + touchBox.height / 2 };
  await touchHold.dispatchEvent('pointerdown', touchPointer);
  await touchHold.dispatchEvent('pointermove', { ...touchPointer, clientY: touchBox.y - 40 });
  await T.page.waitForTimeout(1100);
  ok('sliding outside a captured touch hold does not close the space', await T.page.getByTestId('space-composer').isVisible());
  if (await touchHold.isVisible()) {
    await touchHold.dispatchEvent('pointerup', { ...touchPointer, buttons: 0, clientY: touchBox.y - 40 });
  }

  // ── nothing anywhere should have crashed ─────────────────────────────
  ok('zero page/console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  fail++;
  console.log('FAIL  suite aborted —', e && e.message ? e.message : e);
  if (errors.length) console.log('  errors:', errors.slice(0, 5).join(' | '));
} finally {
  await browser.close().catch(() => {});
}

console.log(`\nspace-experience: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
