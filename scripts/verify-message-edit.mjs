// In-place message editing: editing your own sent message must reformat it
// right inside the bubble (never dragged back into the composer), the edit
// must reach the other device byte-exact, carry the honest "edited" marker,
// survive a reload, and be what a late-joining device syncs. Formatting
// markers render as formatting — bold is bold, never literal asterisks.
import { chromium } from 'playwright';
import { shareLinkFor } from './lib.mjs';

const BASE = process.env.URL || 'http://localhost:3010';
const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await chromium.launch();
const errors = { a: [], b: [] };
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  pa.on('pageerror', (e) => errors.a.push(String(e)));
  pb.on('pageerror', (e) => errors.b.push(String(e)));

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

  await pa.getByTestId('composer').fill('edit me please');
  await pa.keyboard.press('Enter');
  await pb.waitForSelector('text=edit me please', { timeout: 15000 });
  await pa.waitForTimeout(600);

  // Open the actions menu on A's own message with a right-click.
  const bubble = pa.locator('[class~="group/msg"]').first();
  await bubble.click({ button: 'right' });
  const editRow = pa.locator('[data-testid="action-edit"]');
  let editVisible = false;
  try { await editRow.waitFor({ timeout: 6000 }); editVisible = true; } catch { /* reported below */ }
  out('own message offers an Edit action', editVisible);

  // The partner's copy must NOT offer edit (not theirs to change).
  const bubbleB = pb.locator('[class~="group/msg"]').first();
  await bubbleB.click({ button: 'right' });
  await pb.waitForTimeout(900);
  const bEditCount = await pb.locator('[data-testid="action-edit"]').count();
  out('partner message does not offer Edit', bEditCount === 0, `count=${bEditCount}`);
  await pb.keyboard.press('Escape');

  // Enter the in-place editor: the textarea carries the exact current text.
  await editRow.click();
  const editor = pa.locator('[data-testid="message-editor"]');
  let editorOpen = false;
  try { await editor.waitFor({ timeout: 6000 }); editorOpen = true; } catch { /* reported below */ }
  out('in-place editor opens inside the bubble', editorOpen);
  const initial = editorOpen ? await editor.inputValue() : '';
  out('editor starts from the exact message text', initial === 'edit me please', JSON.stringify(initial));

  // Cancel path first: type junk, cancel, nothing changes anywhere.
  await editor.fill('junk that must never ship');
  await pa.locator('[data-testid="message-edit-cancel"]').click();
  await pa.waitForTimeout(500);
  const afterCancel = await pa.locator('[class~="group/msg"]').first().textContent();
  out('cancel leaves the message untouched', (afterCancel || '').includes('edit me please') && !(afterCancel || '').includes('junk'), '');

  // Real edit: add formatting markers, save inside the bubble.
  await bubble.click({ button: 'right' });
  await pa.locator('[data-testid="action-edit"]').click();
  await pa.locator('[data-testid="message-editor"]').fill('edit me **brave** please');
  await pa.locator('[data-testid="message-edit-save"]').click();
  await pa.waitForTimeout(900);

  const aStrong = await pa.evaluate(() => {
    const b = document.querySelector('[class~="group/msg"] strong');
    return b ? b.textContent : null;
  });
  out('saved edit renders formatting — bold is bold', aStrong === 'brave', `strong=${aStrong}`);
  const aRaw = await pa.locator('[class~="group/msg"]').first().textContent();
  out('no literal asterisks in the bubble', !(aRaw || '').includes('**'), '');

  // The edit reaches B byte-exact, rendered, with the honest marker.
  let bStrong = null;
  try {
    await pb.waitForFunction(() => {
      const s = document.querySelector('[class~="group/msg"] strong');
      return s && s.textContent === 'brave';
    }, null, { timeout: 10000 });
    bStrong = 'brave';
  } catch { /* reported below */ }
  out('edit arrives on the other device rendered', bStrong === 'brave', `strong=${bStrong}`);
  const bText = await pb.locator('[class~="group/msg"]').first().textContent();
  out('other device shows no literal markers', !(bText || '').includes('**'), '');
  const aMarked = await pa.locator('[data-testid="message-edited-marker"]').count();
  const bMarked = await pb.locator('[data-testid="message-edited-marker"]').count();
  out('both sides carry the edited marker', aMarked >= 1 && bMarked >= 1, `a=${aMarked} b=${bMarked}`);

  // Persistence: reload A — the edited text is what comes back.
  await pa.reload({ waitUntil: 'domcontentloaded' });
  await pa.waitForSelector('[data-testid="composer"]', { timeout: 30000 });
  await pa.waitForTimeout(2500);
  const aAfterReload = await pa.evaluate(() => {
    const s = document.querySelector('[class~="group/msg"] strong');
    return s ? s.textContent : null;
  });
  out('edit survives a reload', aAfterReload === 'brave', `strong=${aAfterReload}`);

  // Late joiner: a third device syncs the EDITED version.
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pc = await ctxC.newPage();
  await pc.goto(BASE, { waitUntil: 'domcontentloaded' });
  await pc.waitForTimeout(1500);
  await pc.evaluate((l) => { location.href = l; }, await shareLinkFor(pa, roomId));
  await pc.waitForSelector('[data-testid="composer"]', { timeout: 30000 }).catch(() => {});
  let cStrong = null;
  try {
    await pc.waitForFunction(() => {
      const s = document.querySelector('[class~="group/msg"] strong');
      return s && s.textContent === 'brave';
    }, null, { timeout: 15000 });
    cStrong = 'brave';
  } catch { /* reported below */ }
  out('late-joining device syncs the edited message', cStrong === 'brave', `strong=${cStrong}`);

  out('no page errors', errors.a.length + errors.b.length === 0, JSON.stringify([...errors.a, ...errors.b]).slice(0, 200));
} catch (e) {
  out('suite completion', false, String(e).slice(0, 220));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} PASS`);
process.exit(results.every(Boolean) ? 0 : 1);
