// Reply threading: a reply carries its quote across the wire, the quote
// renders on both devices, the composer strip tells the truth about what
// you are answering, cancelling it keeps the draft, and ArrowUp in an
// empty composer opens the newest own message's editor.
import { chromium } from 'playwright';
import { shareLinkFor } from './lib.mjs';

const BASE = process.env.URL || 'http://localhost:3010';
const results = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };

const browser = await chromium.launch();
const errors = [];
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  pa.on('pageerror', (e) => errors.push('A:' + e));
  pb.on('pageerror', (e) => errors.push('B:' + e));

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

  // A sends the message that will be quoted.
  await pa.getByTestId('composer').fill('the original words');
  await pa.keyboard.press('Enter');
  await pb.waitForSelector('text=the original words', { timeout: 15000 });
  await pa.waitForTimeout(600);

  // B opens actions on it and picks Reply.
  const bubbleB = pb.locator('[class~="group/msg"]').first();
  await bubbleB.click({ button: 'right' });
  const replyRow = pb.locator('[data-testid="action-reply"]');
  let replyVisible = false;
  try { await replyRow.waitFor({ timeout: 6000 }); replyVisible = true; } catch { /* below */ }
  out('message actions offer Reply', replyVisible);
  await replyRow.click();

  // The strip appears on B carrying the quote.
  const strip = pb.locator('[data-testid="composer-reply-strip"]');
  let stripVisible = false;
  try { await strip.waitFor({ timeout: 5000 }); stripVisible = true; } catch { /* below */ }
  out('composer shows the reply strip', stripVisible);
  const stripText = await strip.textContent().catch(() => '');
  out('strip quotes the original', stripText.includes('the original words'), stripText.slice(0, 60));

  // Cancel keeps the draft; reopen and actually send the reply.
  await pb.getByTestId('composer').fill('draft survives cancel');
  await pb.getByTestId('composer-reply-cancel').click();
  await pb.waitForTimeout(400);
  const draftKept = await pb.getByTestId('composer').inputValue();
  out('cancelling reply keeps the typed draft', draftKept === 'draft survives cancel');
  await pb.getByTestId('composer').fill('');

  await bubbleB.click({ button: 'right' });
  await pb.locator('[data-testid="action-reply"]').click();
  await pb.getByTestId('composer').fill('and this is the reply');
  await pb.keyboard.press('Enter');
  await pb.waitForSelector('text=and this is the reply', { timeout: 15000 });
  await pa.waitForSelector('text=and this is the reply', { timeout: 15000 });
  await pa.waitForTimeout(800);

  // Both devices render the quote inside the reply bubble.
  const quoteB = await pb.locator('[data-testid="reply-quote"]').count();
  const quoteA = await pa.locator('[data-testid="reply-quote"]').count();
  out('reply bubble carries the quote on the replier device', quoteB >= 1, `count=${quoteB}`);
  out('reply bubble carries the quote on the other device', quoteA >= 1, `count=${quoteA}`);
  const quoteText = await pa.locator('[data-testid="reply-quote"]').first().textContent().catch(() => '');
  out('quote text is the original preview', quoteText.includes('the original words'), quoteText.slice(0, 60));

  // The strip cleared itself after sending.
  const stripAfter = await pb.locator('[data-testid="composer-reply-strip"]').count();
  out('reply strip clears after sending', stripAfter === 0);

  // Zero-dive reply: hovering a bubble on a pointer device reveals the
  // quick-reply button in the gutter — no menu dive — and clicking it arms
  // the same composer strip the menu path does.
  const quickTarget = pb.locator('[class~="group/msg"]').first();
  await quickTarget.hover();
  const quick = pb.locator('[data-testid="quick-reply"]').first();
  // opacity is the honest visibility signal here: the gutter trigger is
  // opacity-0 + pointer-events-none until the row hover reveals it, and
  // Playwright's own visible check does not read opacity.
  let quickVisible = false;
  try {
    await pb.waitForFunction(() => {
      const el = document.querySelector('[data-testid="quick-reply"]');
      return el && Number(getComputedStyle(el.closest('.message-reaction-trigger') ?? el).opacity) > 0.9;
    }, null, { timeout: 4000 });
    quickVisible = true;
  } catch { /* below */ }
  out('hover reveals zero-dive quick-reply', quickVisible);
  if (quickVisible) {
    await quick.click();
    let quickStrip = false;
    try { await pb.locator('[data-testid="composer-reply-strip"]').waitFor({ timeout: 5000 }); quickStrip = true; } catch { /* below */ }
    out('quick-reply arms the composer strip', quickStrip);
    await pb.getByTestId('composer-reply-cancel').click().catch(() => {});
    await pb.waitForTimeout(300);
  }

  // ArrowUp in an empty composer opens the newest own message's editor.
  await pb.getByTestId('composer').click();
  await pb.keyboard.press('ArrowUp');
  let editorOpen = false;
  try { await pb.locator('[data-testid="message-editor"]').waitFor({ timeout: 5000 }); editorOpen = true; } catch { /* below */ }
  out('ArrowUp in empty composer edits newest own message', editorOpen);
  await pb.keyboard.press('Escape');

  out('no page errors', errors.length === 0, errors[0] ?? '');
} catch (e) {
  out('suite completed without a harness exception', false, String(e).slice(0, 120));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} assertions green`);
process.exit(results.every(Boolean) ? 0 : 1);
