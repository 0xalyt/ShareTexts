// Runtime-proof of the polish-audit fixes: copy confirmation on text messages
// (the visible word, not just an icon swap), trust copy reachable in the
// desktop connected rail, and a real action in the saved-items empty state.
import { launchBrowser, URL, readLiveCode, waitForChat, gotoPage } from './lib.mjs';

const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await launchBrowser();
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();

  await gotoPage(A, URL, { waitUntil: 'domcontentloaded' });

  // Saved-items empty state, verified in a fresh browser profile where nothing
  // is saved yet: one clear action exists, and pressing it closes back out.
  const savedOpen = A.locator('[data-testid="open-saved"]').first();
  if (await savedOpen.count()) {
    await savedOpen.click();
    const empty = A.getByTestId('saved-empty');
    let visibleEmpty = false;
    try { await empty.waitFor({ timeout: 8000 }); visibleEmpty = true; } catch { /* below */ }
    if (visibleEmpty) {
      const cta = A.getByTestId('saved-empty-cta');
      out('saved empty state offers one clear action', await cta.count() === 1);
      await cta.click();
      await A.waitForTimeout(600);
      out('the action closes the empty state', !(await empty.isVisible().catch(() => false)));
    } else {
      out('saved empty state offers one clear action', false, 'empty state did not open');
    }
  } else {
    out('saved empty state offers one clear action', false, 'saved-items control not found on landing');
  }

  await A.getByTestId('home-send').click();
  await A.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(A);
  await gotoPage(B, URL, { waitUntil: 'domcontentloaded' });
  await B.getByTestId('home-receive').click();
  await B.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(A, 'A'); await waitForChat(B, 'B');
  out('both devices in the room', true);

  // 1. A text message's copy control confirms with the visible word.
  await A.locator('textarea').first().fill('copy confirmation proof');
  await A.keyboard.press('Enter');
  await B.waitForSelector('text=copy confirmation proof', { timeout: 20000 });
  // The compact copy control on a text message carries the exact
  // copy-message aria-label; attachments use different labels.
  const copyCtl = B.locator('button[aria-label="Copy message"]').first();
  if (await copyCtl.count()) {
    await copyCtl.click();
    // The chip is always in the DOM (it fades, never unmounts), so attachment
    // proves nothing — the assertion is the class flip React applies when the
    // copied state lands. Poll for it; state flush is a microtask-to-frame race.
    let flipped = false;
    try {
      await B.waitForFunction(() => {
        const el = document.querySelector('[data-testid="text-copy-confirm"]');
        return el && el.classList.contains('opacity-100') && el.textContent.trim().length > 0;
      }, { timeout: 5000 });
      flipped = true;
    } catch { /* reported below */ }
    out('text copy shows the visible Copied confirmation', flipped);
  } else {
    out('text copy shows the visible Copied confirmation', false, 'copy control not found');
  }

  // 2. The desktop connected rail carries the plain-language trust note.
  const trust = A.getByTestId('rail-trust-note');
  const trustCount = await trust.count();
  out('desktop connected rail carries the trust copy', trustCount > 0,
    trustCount ? (await trust.textContent()).slice(0, 60) : 'absent');

  // (saved-items empty state was verified on the landing before pairing)
} catch (e) {
  out('suite completed without harness error', false, e.message?.slice(0, 120));
} finally {
  await browser.close();
}
const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed}/${results.length} polish-audit checks passed`);
process.exit(failed ? 1 : 0);
