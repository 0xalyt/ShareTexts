// Focused accessibility smoke: roving tabindex in the message thread,
// command-palette activedescendant + Tab wrap. Two paired browsers.
import { chromium } from 'playwright';

const BASE = process.env.URL || 'http://localhost:3010';
const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await chromium.launch();
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  pa.on('pageerror', e => console.log('PAGEERR A', e.message));
  pb.on('pageerror', e => console.log('PAGEERR B', e.message));

  await pa.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pa.waitForSelector('[data-testid]', { timeout: 20000 }).catch(() => {});
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  const short = roomId.replace(/-/g, '').slice(0, 8);

  await pb.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pb.waitForTimeout(1200);
  await pb.evaluate((code) => { location.href = '/s/' + code; }, short);
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  await pb.waitForSelector('[data-testid="composer"]', { timeout: 30000 });

  // Three messages so the thread has rows to move across.
  for (const text of ['first message', 'second message', 'third message']) {
    await pa.getByTestId('composer').fill(text);
    await pa.keyboard.press('Enter');
    await pb.waitForSelector(`text=${text}`, { timeout: 15000 });
  }
  await pa.waitForTimeout(600);

  // --- Roving tabindex shape on B ---
  const shape = await pb.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    return {
      count: rows.length,
      tabstops: rows.filter(r => r.tabIndex === 0).length,
      lastIsStop: rows.length ? rows[rows.length - 1].tabIndex === 0 : false,
      roles: rows.every(r => r.getAttribute('role') === 'group'),
      labels: rows.every(r => (r.getAttribute('aria-label') || '').length > 8),
    };
  });
  out('thread rows exist (>=3)', shape.count >= 3, `count=${shape.count}`);
  out('exactly one row in the tab order', shape.tabstops === 1, `tabstops=${shape.tabstops}`);
  out('latest row is the default tab stop', shape.lastIsStop);
  out('every row is role=group', shape.roles);
  out('every row carries an authored aria-label', shape.labels);

  // --- Arrow navigation moves the stop ---
  await pb.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    rows[rows.length - 1].focus();
  });
  await pb.keyboard.press('ArrowUp');
  await pb.waitForTimeout(250);
  const afterUp = await pb.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    const active = document.activeElement;
    const idx = rows.indexOf(active);
    return {
      idx,
      count: rows.length,
      tabstops: rows.filter(r => r.tabIndex === 0).length,
    };
  });
  out('ArrowUp moves focus to the previous row', afterUp.idx === afterUp.count - 2, `idx=${afterUp.idx} of ${afterUp.count}`);
  out('still exactly one tab stop after moving', afterUp.tabstops === 1, `tabstops=${afterUp.tabstops}`);

  await pb.keyboard.press('ArrowDown');
  await pb.waitForTimeout(250);
  const afterDown = await pb.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    return { idx: rows.indexOf(document.activeElement), count: rows.length };
  });
  out('ArrowDown moves focus back down', afterDown.idx === afterDown.count - 1, `idx=${afterDown.idx}`);

  // --- Focus position is remembered across new messages ---
  await pb.keyboard.press('ArrowUp');
  await pb.waitForTimeout(250);
  const rememberedId = await pb.evaluate(() => document.activeElement?.getAttribute('data-message-row'));
  await pa.getByTestId('composer').fill('fourth message');
  await pa.keyboard.press('Enter');
  await pb.waitForSelector('text=fourth message', { timeout: 15000 });
  await pb.waitForTimeout(400);
  const memory = await pb.evaluate((id) => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    const stop = rows.find(r => r.tabIndex === 0);
    return {
      stopId: stop?.getAttribute('data-message-row'),
      tabstops: rows.filter(r => r.tabIndex === 0).length,
      focusKept: document.activeElement?.getAttribute('data-message-row') === id,
    };
  }, rememberedId);
  out('new message does not steal the tab stop', memory.stopId === rememberedId && memory.tabstops === 1, `stop=${memory.stopId} want=${rememberedId}`);
  out('focus stays on the row it was on', memory.focusKept);

  // --- Enter on a row opens the actions menu ---
  await pb.keyboard.press('Enter');
  await pb.waitForTimeout(500);
  const menuOpen = await pb.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    return !!menu && document.activeElement && menu.contains(document.activeElement);
  });
  out('Enter opens the row actions menu with focus inside', menuOpen === true);
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);

  // --- Command palette ---
  await pb.keyboard.press('Control+k');
  await pb.waitForTimeout(600);
  const palette = await pb.evaluate(() => {
    const input = document.querySelector('input[role="combobox"]');
    if (!input) return { open: false };
    const list = document.getElementById('commandbar-list');
    const options = list ? [...list.querySelectorAll('[role="option"]')] : [];
    return {
      open: true,
      hasActive: !!input.getAttribute('aria-activedescendant'),
      active: input.getAttribute('aria-activedescendant'),
      idsStable: options.length > 0 && options.every(o => /^commandbar-option-.+/.test(o.id)),
      optionCount: options.length,
      activeMatches: options.some(o => o.id === input.getAttribute('aria-activedescendant')),
      focusOnInput: document.activeElement === input,
    };
  });
  out('palette opens with the combobox focused', palette.open && palette.focusOnInput);
  out('input exposes aria-activedescendant', !!palette.hasActive, palette.active || 'none');
  out('activedescendant points at a real option', palette.activeMatches === true);
  out('every option carries a stable id', palette.idsStable === true, `options=${palette.optionCount}`);

  await pb.keyboard.press('ArrowDown');
  await pb.waitForTimeout(250);
  const moved = await pb.evaluate(() => {
    const input = document.querySelector('input[role="combobox"]');
    return { active: input?.getAttribute('aria-activedescendant'), focusOnInput: document.activeElement === input };
  });
  out('ArrowDown changes the active descendant', moved.active !== palette.active, `${palette.active} -> ${moved.active}`);
  out('focus stays on the input while arrows move', moved.focusOnInput === true);

  // Tab must not escape into the covered page.
  for (let i = 0; i < 14; i++) await pb.keyboard.press('Tab');
  await pb.waitForTimeout(200);
  const afterTabs = await pb.evaluate(() => {
    const dialog = document.querySelector('input[role="combobox"]')?.closest('[role="dialog"]');
    return {
      inDialog: dialog ? dialog.contains(document.activeElement) : false,
      stillOpen: !!document.querySelector('input[role="combobox"]'),
    };
  });
  out('Tab never escapes the open palette', afterTabs.inDialog === true && afterTabs.stillOpen === true);

  // Shift+Tab the other way.
  for (let i = 0; i < 14; i++) await pb.keyboard.press('Shift+Tab');
  await pb.waitForTimeout(200);
  const afterShiftTabs = await pb.evaluate(() => {
    const dialog = document.querySelector('input[role="combobox"]')?.closest('[role="dialog"]');
    return { inDialog: dialog ? dialog.contains(document.activeElement) : false, stillOpen: !!document.querySelector('input[role="combobox"]') };
  });
  out('Shift+Tab never escapes either', afterShiftTabs.inDialog === true && afterShiftTabs.stillOpen === true);

  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(400);
  out('Escape closes the palette', await pb.evaluate(() => !document.querySelector('input[role="combobox"]')));

  const failed = results.filter(r => !r).length;
  console.log(failed === 0 ? '\nSMOKE GREEN' : `\nSMOKE RED — ${failed} failure(s)`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  await browser.close();
}
