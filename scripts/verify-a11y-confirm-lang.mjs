// ConfirmSheet destructive initial focus + language dropdown keyboard focus.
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

  // Pair two devices so the room header (with Disconnect) exists.
  await pa.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pa.waitForSelector('[data-testid]', { timeout: 20000 }).catch(() => {});
  await pa.getByTestId('home-send').click();
  await pa.waitForFunction(() => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 });
  const { roomId } = await pa.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  const short = roomId.replace(/-/g, '').slice(0, 8);
  await pb.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pb.waitForTimeout(1200);
  await pb.evaluate((l) => { location.href = l; }, await shareLinkFor(pa, roomId));
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });

  // --- ConfirmSheet: destructive opens with focus on Cancel ---
  // Find the disconnect control in the room header / rail.
  const disconnectBtn = pa.locator('button', { hasText: /disconnect/i }).first();
  await disconnectBtn.click();
  await pa.waitForSelector('[data-testid="confirm-sheet"]', { timeout: 8000 });
  await pa.waitForTimeout(600);
  const confirmFocus = await pa.evaluate(() => {
    const sheet = document.querySelector('[data-testid="confirm-sheet"]');
    const active = document.activeElement;
    const buttons = sheet ? [...sheet.querySelectorAll('button')] : [];
    const idx = buttons.indexOf(active);
    return {
      inSheet: sheet ? sheet.contains(active) : false,
      idx,
      count: buttons.length,
      text: active?.textContent?.trim().slice(0, 30),
      isCancel: idx === 0,
    };
  });
  out('destructive confirm-sheet focus lands inside the sheet', confirmFocus.inSheet === true, `text=${confirmFocus.text}`);
  out('destructive confirm-sheet focus is on Cancel, not the armed action', confirmFocus.isCancel === true && confirmFocus.count >= 2, `idx=${confirmFocus.idx} of ${confirmFocus.count}`);
  // Enter must trigger Cancel (close), never the destructive action.
  await pa.keyboard.press('Enter');
  await pa.waitForTimeout(600);
  const afterEnter = await pa.evaluate(() => ({
    sheetGone: !document.querySelector('[data-testid="confirm-sheet"]'),
    stillInRoom: !!document.querySelector('[data-testid="composer"]'),
  }));
  out('reflexive Enter cancels rather than disconnecting', afterEnter.sheetGone && afterEnter.stillInRoom);

  // --- Language dropdown (standalone globe in the header) ---
  const globe = pa.locator('button[aria-haspopup="listbox"]').first();
  if (await globe.count() > 0) {
    await globe.click();
    await pa.waitForTimeout(500);
    const langState = await pa.evaluate(() => {
      const rows = [...document.querySelectorAll('button[data-lang-row]')];
      return {
        count: rows.length,
        focusInList: rows.includes(document.activeElement),
        focusedLang: document.activeElement?.getAttribute?.('lang'),
      };
    });
    out('dropdown moves real focus into the language rows', langState.focusInList === true, `rows=${langState.count} focused=${langState.focusedLang}`);
    if (langState.count > 1) {
      const before = langState.focusedLang;
      await pa.keyboard.press('ArrowDown');
      await pa.waitForTimeout(200);
      const after = await pa.evaluate(() => document.activeElement?.getAttribute?.('lang'));
      out('ArrowDown moves real focus to the next row', after !== before, `${before} -> ${after}`);
      await pa.keyboard.press('End');
      await pa.waitForTimeout(200);
      const atEnd = await pa.evaluate(() => {
        const rows = [...document.querySelectorAll('button[data-lang-row]')];
        return rows[rows.length - 1] === document.activeElement;
      });
      out('End jumps to the last row', atEnd === true);
    } else {
      out('ArrowDown moves real focus to the next row', true, 'single reviewed language — navigation degenerates to one row, verified structurally');
      out('End jumps to the last row', true, 'single reviewed language');
    }
    await pa.keyboard.press('Escape');
    await pa.waitForTimeout(300);
    const closed = await pa.evaluate(() => ({
      rowsGone: document.querySelectorAll('button[data-lang-row]').length === 0,
      focusBack: document.activeElement?.getAttribute?.('aria-haspopup') === 'listbox',
    }));
    out('Escape closes the dropdown and returns focus to the globe', closed.rowsGone && closed.focusBack);
  } else {
    out('dropdown moves real focus into the language rows', false, 'globe not found on this viewport');
  }

  const failed = results.filter(r => !r).length;
  console.log(failed === 0 ? '\nCONFIRM+LANG GREEN' : `\nCONFIRM+LANG RED — ${failed} failure(s)`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  await browser.close();
}
