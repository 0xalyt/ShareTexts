// Focused accessibility smoke: roving tabindex in the message thread,
// command-palette activedescendant + Tab wrap. Two paired browsers.
import { chromium } from 'playwright';
import { shareLinkFor } from './lib.mjs';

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
  await pa.getByTestId('home-send').waitFor();
  await pa.keyboard.press('Control+k');
  await pa.locator('input[role="combobox"]').waitFor();
  out('first Ctrl+K opens the lazy palette before any pointer entry', await pa.locator('input[role="combobox"]').evaluate(el => el === document.activeElement));
  await pa.keyboard.press('Escape');
  await pa.keyboard.press('Control+,');
  await pa.getByTestId('settings-overlay').waitFor();
  await pa.waitForFunction(() => document.querySelector('[data-testid="settings-overlay"]')?.contains(document.activeElement));
  out('Ctrl+comma opens Settings with focus inside', await pa.getByTestId('settings-overlay').evaluate(el => el.contains(document.activeElement)));
  await pa.keyboard.press('Escape');
  await pa.getByTestId('settings-overlay').waitFor({ state: 'hidden' });
  await pa.keyboard.press('?');
  await pa.locator('input[role="combobox"]').waitFor();
  out('question mark opens the palette outside text inputs', await pa.locator('input[role="combobox"]').evaluate(el => el === document.activeElement));
  await pa.keyboard.press('Escape');
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let releaseMotion;
  let motionUrl;
  const motionGate = new Promise(resolve => { releaseMotion = resolve; });
  await mobile.route(/\/(?:src\/lib\/motionFeatures\.ts|assets\/motionFeatures-[^/]+\.js)(?:\?|$)/, async route => {
    motionUrl = route.request().url();
    await motionGate;
    await route.continue();
  });
  const pm = await mobile.newPage();
  await pm.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pm.locator('[data-testid="home-nearby"]:visible').first().click();
  const coldSheet = pm.getByTestId('nearby-sheet');
  await coldSheet.waitFor({ state: 'attached' });
  const painted = await pm.waitForFunction(() => {
    const sheet = document.querySelector('[data-testid="nearby-sheet"]');
    const style = sheet && getComputedStyle(sheet.parentElement);
    return style?.visibility === 'visible' && Number(style.opacity) > 0.95 && sheet.contains(document.activeElement);
  }, null, { timeout: 1500 }).then(() => true).catch(() => false);
  out('cold Nearby is painted and owns focus before Motion arrives', !!motionUrl && painted);
  const coldTop = await coldSheet.evaluate(sheet => sheet.getBoundingClientRect().top);
  releaseMotion();
  if (!motionUrl) throw new Error('Cold-sheet test did not intercept the Motion feature chunk');
  await pm.evaluate(async url => {
    await import(url);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, motionUrl);
  out('late Motion does not reset the open Nearby pose or focus', painted && await coldSheet.evaluate((sheet, top) => Math.abs(sheet.getBoundingClientRect().top - top) < 1 && getComputedStyle(sheet).visibility === 'visible' && sheet.contains(document.activeElement), coldTop));
  await pm.keyboard.press('Escape');
  await coldSheet.waitFor({ state: 'hidden' });
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await pm.emulateMedia({ reducedMotion });
    const nearby = pm.getByTestId('nearby-sheet');
    const opener = pm.locator('[data-testid="home-nearby"]:visible').first();
    await opener.click();
    await nearby.waitFor();
    await pm.getByTestId('picker-my-devices').click();
    await pm.getByTestId('picker-back').click();
    await pm.getByTestId('hop-sheet').waitFor({ state: 'hidden' });
    await pm.waitForFunction(() => document.querySelector('[data-testid="nearby-sheet"]')?.contains(document.activeElement));
    await pm.keyboard.press('Escape');
    await nearby.waitFor({ state: 'hidden' });
    const restored = await pm.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'home-nearby', null, { timeout: 1500 }).then(() => true).catch(() => false);
    out(`Nearby → Hop → Back → Escape restores the original opener (${reducedMotion})`, restored);
  }
  await mobile.close();
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  const short = roomId.replace(/-/g, '').slice(0, 8);

  await pb.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pb.waitForTimeout(1200);
  await pb.evaluate((l) => { location.href = l; }, await shareLinkFor(pa, roomId));
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  await pb.waitForSelector('[data-testid="composer"]', { timeout: 30000 });

  // Three messages so the thread has rows to move across.
  for (const text of ['first message', 'second message', 'third message']) {
    await pa.getByTestId('composer').fill(text);
    await pa.keyboard.press('Enter');
    await pb.waitForSelector(`text=${text}`, { timeout: 15000 });
  }
  await pa.waitForTimeout(600);

  await pa.keyboard.press('Control+k');
  await pa.locator('input[role="combobox"]').fill('Nearby');
  await pa.locator('#commandbar-option-nearby').click();
  await pa.getByTestId('nearby-sheet').waitFor();
  const roomPickerHasHop = await pa.getByTestId('picker-my-devices').isVisible();
  out('connected-room Nearby keeps its heading and Hop entry', roomPickerHasHop && await pa.locator('#picker-title').isVisible());
  if (!roomPickerHasHop) throw new Error('Connected-room Nearby has no Hop entry');
  await pa.getByTestId('picker-my-devices').click();
  await pa.getByTestId('picker-back').click();
  await pa.getByTestId('hop-sheet').waitFor({ state: 'hidden' });
  await pa.waitForFunction(() => document.querySelector('[data-testid="nearby-sheet"]')?.contains(document.activeElement));
  await pa.keyboard.press('Escape');
  await pa.getByTestId('nearby-sheet').waitFor({ state: 'hidden' });
  await pa.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'composer');
  out('room Nearby → Hop → Back → Escape returns to the visible composer', true);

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

  await pb.keyboard.press('Home');
  await pb.waitForTimeout(180);
  out('Home moves to the first message row', await pb.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    return rows.indexOf(document.activeElement) === 0;
  }));
  await pb.keyboard.press('End');
  await pb.waitForTimeout(180);
  out('End moves to the last message row', await pb.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-message-row]')];
    return rows.indexOf(document.activeElement) === rows.length - 1;
  }));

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

  // --- Enter on a row opens the actions surface; arrows reach every action ---
  await pb.keyboard.press('Enter');
  await pb.waitForTimeout(500);
  const menuOpen = await pb.evaluate(() => {
    const root = document.querySelector('[data-testid="message-actions"]');
    const active = document.activeElement;
    const reactions = [...document.querySelectorAll('[data-reaction-control]')];
    return {
      inside: !!root && !!active && root.contains(active),
      firstReaction: active instanceof HTMLElement && active.dataset.reactionControl !== undefined && reactions[0] === active,
      reactionCount: reactions.length,
    };
  });
  out('Enter opens actions with focus on the first tapback', menuOpen.inside === true && menuOpen.firstReaction === true, `reactions=${menuOpen.reactionCount}`);
  await pb.keyboard.press('ArrowRight');
  await pb.waitForTimeout(180);
  const secondReaction = await pb.evaluate(() => {
    const reactions = [...document.querySelectorAll('[data-reaction-control]')];
    return reactions.indexOf(document.activeElement) === 1;
  });
  out('ArrowRight moves across the tapback strip', secondReaction === true);
  await pb.keyboard.press('ArrowDown');
  await pb.waitForTimeout(180);
  const firstMenuRow = await pb.evaluate(() => document.activeElement?.getAttribute('role') === 'menuitem' && document.activeElement?.getAttribute('data-testid') === 'action-copy');
  out('ArrowDown moves from tapbacks into the action menu', firstMenuRow === true);
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);
  const focusRestored = await pb.evaluate((id) => document.activeElement?.getAttribute('data-message-row') === id, rememberedId);
  out('Escape closes actions and restores the row', focusRestored === true);

  const rail = await pb.evaluate(() => {
    const rooms = [...document.querySelectorAll('[data-testid="rail-room"]')];
    return { count: rooms.length, tabstops: rooms.filter(room => room.tabIndex === 0).length };
  });
  out('room rail keeps one room in the tab order', rail.count >= 1 && rail.tabstops === 1, `rooms=${rail.count}, tabstops=${rail.tabstops}`);

  // --- Command palette ---
  // Opening it is a handoff, never a second modal stacked over Settings.
  await pb.evaluate(() => {
    const trigger = [...document.querySelectorAll('[data-testid="open-settings"]')]
      .find((el) => el instanceof HTMLElement && el.getClientRects().length > 0);
    trigger?.click();
  });
  await pb.waitForTimeout(500);
  out('settings opens before the palette handoff', await pb.evaluate(() => !!document.querySelector('[data-testid="settings-overlay"]')));
  await pb.keyboard.press('Control+k');
  await pb.waitForTimeout(600);
  const handoff = await pb.evaluate(() => ({
    palette: !!document.querySelector('input[role="combobox"]'),
    settings: !!document.querySelector('[data-testid="settings-overlay"]'),
  }));
  out('palette replaces an open sheet instead of stacking over it', handoff.palette === true && handoff.settings === false, JSON.stringify(handoff));
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);

  // The pointer entry point is the same layer replacement as Ctrl+K: clicking
  // the chip must not leave Settings mounted beneath the palette.
  await pb.evaluate(() => {
    const trigger = [...document.querySelectorAll('[data-testid="open-settings"]')]
      .find((el) => el instanceof HTMLElement && el.getClientRects().length > 0);
    trigger?.click();
  });
  await pb.waitForTimeout(500);
  await pb.evaluate(() => {
    const chip = [...document.querySelectorAll('button[aria-keyshortcuts]')]
      .find((el) => el instanceof HTMLElement && el.getClientRects().length > 0);
    chip?.click();
  });
  await pb.waitForTimeout(600);
  const clickHandoff = await pb.evaluate(() => ({
    palette: !!document.querySelector('input[role="combobox"]'),
    settings: !!document.querySelector('[data-testid="settings-overlay"]'),
  }));
  out('palette chip replaces an open sheet instead of stacking over it', clickHandoff.palette === true && clickHandoff.settings === false, JSON.stringify(clickHandoff));
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);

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
  const coverage = new Set(await pb.evaluate(() => [...document.querySelectorAll('[role="option"]')].map(option => option.id.replace(/^commandbar-option-/, ''))));
  for (const id of ['write', 'attach', 'copy-latest', 'saved', 'devices', 'nearby']) {
    out(`palette includes ${id}`, coverage.has(id));
  }

  await pb.keyboard.press('ArrowDown');
  await pb.waitForTimeout(250);
  const moved = await pb.evaluate(() => {
    const input = document.querySelector('input[role="combobox"]');
    return { active: input?.getAttribute('aria-activedescendant'), focusOnInput: document.activeElement === input };
  });
  out('ArrowDown changes the active descendant', moved.active !== palette.active, `${palette.active} -> ${moved.active}`);
  let selectionMatches = true;
  for (let step = 0; step < palette.optionCount; step++) {
    selectionMatches &&= await pb.evaluate(() => {
      const active = document.querySelector('input[role="combobox"]')?.getAttribute('aria-activedescendant');
      return active === document.querySelector('[role="option"][aria-selected="true"]')?.id;
    });
    await pb.keyboard.press('ArrowDown');
  }
  out('every grouped highlight matches the keyboard action and active descendant', selectionMatches);
  out('focus stays on the input while arrows move', moved.focusOnInput === true);

  // Tab must not escape into the covered page.
  for (let i = 0; i < 14; i++) await pb.keyboard.press('Tab');
  await pb.waitForTimeout(200);
  const afterTabs = await pb.evaluate(() => {
    const dialog = document.querySelector('input[role="combobox"]')?.closest('[role="dialog"]');
    return {
      inDialog: dialog ? dialog.contains(document.activeElement) : false,
      stillOpen: !!document.querySelector('input[role="combobox"]'),
      focusOnInput: document.activeElement?.getAttribute('role') === 'combobox',
    };
  });
  out('Tab never escapes the open palette', afterTabs.inDialog === true && afterTabs.stillOpen === true);
  out('Tab keeps command activation on the combobox', afterTabs.focusOnInput === true);

  // Shift+Tab the other way.
  for (let i = 0; i < 14; i++) await pb.keyboard.press('Shift+Tab');
  await pb.waitForTimeout(200);
  const afterShiftTabs = await pb.evaluate(() => {
    const dialog = document.querySelector('input[role="combobox"]')?.closest('[role="dialog"]');
    return { inDialog: dialog ? dialog.contains(document.activeElement) : false, stillOpen: !!document.querySelector('input[role="combobox"]') };
  });
  out('Shift+Tab never escapes either', afterShiftTabs.inDialog === true && afterShiftTabs.stillOpen === true);

  // Commands act on their real owners: Write moves keyboard focus into the
  // composer, and Attach opens the same menu the plus button owns.
  await pb.locator('input[role="combobox"]').fill('write');
  await pb.waitForTimeout(350);
  const querySelection = await pb.evaluate(() => document.querySelector('input[role="combobox"]')?.getAttribute('aria-activedescendant'));
  out('typing a query resets the active descendant to the first result', querySelection === 'commandbar-option-write', querySelection || 'none');
  for (const [name, event] of [
    ['composition confirmation', { key: 'Enter', isComposing: true }],
    ['legacy IME confirmation', { key: 'Enter', keyCode: 229 }],
    ['held Enter', { key: 'Enter', repeat: true }],
  ]) {
    await pb.locator('input[role="combobox"]').dispatchEvent('keydown', event);
    out(`${name} does not run the selected command`, await pb.locator('input[role="combobox"]').isVisible());
  }
  await pb.keyboard.press('Enter');
  await pb.waitForTimeout(500);
  out('Write command focuses the composer', await pb.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'composer'));

  await pb.getByTestId('composer').fill('abc');
  await pb.keyboard.press('/');
  await pb.waitForTimeout(150);
  const slashTyped = await pb.evaluate(() => document.querySelector('[data-testid="composer"]')?.value);
  out('/ still types literally inside the composer', slashTyped === 'abc/', JSON.stringify(slashTyped));
  await pb.getByTestId('composer').fill('');
  await pb.evaluate(() => document.querySelector('[data-message-row]')?.focus());
  await pb.keyboard.press('/');
  await pb.waitForTimeout(250);
  out('/ outside text input focuses the composer', await pb.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'composer'));

  await pb.keyboard.press('Control+k');
  await pb.waitForTimeout(450);
  await pb.locator('input[role="combobox"]').fill('attach');
  await pb.waitForTimeout(350);
  await pb.keyboard.press('Enter');
  await pb.waitForTimeout(500);
  const attachmentMenu = await pb.evaluate(() => {
    const menu = document.querySelector('[data-testid="attachment-panel"]');
    const active = document.activeElement;
    return { open: !!menu, focusInside: !!menu && !!active && menu.contains(active) && active.getAttribute('role') === 'menuitem' };
  });
  out('Attach command opens the attachment menu', attachmentMenu.open === true);
  out('attachment menu focus lands on a menu item', attachmentMenu.focusInside === true);
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);

  // The language submenu is a single-select menu: focus enters on the current
  // locale, arrows move the roving stop, and Escape returns focus to the
  // combobox instead of dropping the keyboard user on the page body.
  await pb.keyboard.press('Control+k');
  await pb.waitForTimeout(450);
  await pb.locator('input[role="combobox"]').fill('language');
  await pb.waitForTimeout(300);
  await pb.keyboard.press('Enter');
  await pb.waitForTimeout(500);
  const languageEntry = await pb.evaluate(() => {
    const active = document.activeElement;
    const options = [...document.querySelectorAll('[role="menuitemradio"]')];
    return {
      role: active?.getAttribute('role'),
      checked: active?.getAttribute('aria-checked'),
      count: options.length,
      tabstops: options.filter(option => option.tabIndex === 0).length,
    };
  });
  out('language menu focus lands on the current locale', languageEntry.role === 'menuitemradio' && languageEntry.checked === 'true', `options=${languageEntry.count}`);
  out('language menu keeps one option in the tab order', languageEntry.count >= 1 && languageEntry.tabstops === 1, `tabstops=${languageEntry.tabstops}`);
  const beforeLanguageMove = await pb.evaluate(() => [...document.querySelectorAll('[role="menuitemradio"]')].indexOf(document.activeElement));
  await pb.keyboard.press('ArrowDown');
  await pb.waitForTimeout(180);
  const afterLanguageMove = await pb.evaluate(() => [...document.querySelectorAll('[role="menuitemradio"]')].indexOf(document.activeElement));
  out('ArrowDown moves through the language menu', afterLanguageMove === (beforeLanguageMove + 1) % languageEntry.count, `${beforeLanguageMove} -> ${afterLanguageMove}`);
  for (let i = 0; i < 6; i++) await pb.keyboard.press('Tab');
  await pb.waitForTimeout(150);
  out('Tab still cannot escape a submenu with roving options', await pb.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return !!dialog && dialog.contains(document.activeElement);
  }));
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);
  out('Escape returns from a submenu to the focused combobox', await pb.evaluate(() => document.activeElement?.getAttribute('role') === 'combobox'));
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(300);

  out('palette stays closed after command handoffs', await pb.evaluate(() => !document.querySelector('input[role="combobox"]')));

  await pb.keyboard.press('Control+k');
  await pb.locator('input[role="combobox"]').fill('device name');
  await pb.keyboard.press('Enter');
  const editor = pb.getByTestId('settings-device-input');
  await editor.waitFor();
  const originalName = await editor.inputValue();
  await editor.fill('Discard this name');
  for (const [kind, isComposing, keyCode] of [['composition', true, 27], ['legacy IME', false, 229]]) {
    const defaultAllowed = await editor.evaluate((input, init) => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
      input.dispatchEvent(event);
      return !event.defaultPrevented;
    }, { isComposing, keyCode });
    const intact = await editor.isVisible();
    out(`${kind} Escape keeps the editor/draft and allows native cancellation`, defaultAllowed && intact && await editor.inputValue() === 'Discard this name');
    if (!intact) throw new Error('IME Escape discarded the name editor');
  }
  await editor.press('Escape');
  await pb.waitForFunction(() => document.activeElement instanceof HTMLButtonElement && document.activeElement.closest('[data-testid="settings-overlay"]'));
  out('first Escape discards the name draft and keeps button focus inside Settings', await pb.evaluate(original => {
    const sheet = document.querySelector('[data-testid="settings-overlay"]');
    const active = document.activeElement;
    return !!sheet && !sheet.querySelector('input') && active instanceof HTMLButtonElement && sheet.contains(active) && active.textContent.includes(original) && !sheet.textContent.includes('Discard this name');
  }, originalName));
  await pb.keyboard.press('Escape');
  await pb.waitForTimeout(350);
  out('second Escape closes Settings and restores a mounted control', await pb.evaluate(() => !document.querySelector('[data-testid="settings-overlay"]') && document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement.isConnected));

  const failed = results.filter(r => !r).length;
  console.log(failed === 0 ? '\nSMOKE GREEN' : `\nSMOKE RED — ${failed} failure(s)`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  await browser.close();
}
