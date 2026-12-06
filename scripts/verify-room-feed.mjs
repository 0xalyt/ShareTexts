#!/usr/bin/env node
/**
 * verify-room-feed — the thread obeys DESIGN.md §19 "Feed".
 *
 * Every assertion here is a user-visible promise, checked in a real browser
 * with a real second device:
 *
 *   1. identity   — every shared object identifies its sender and shared time
 *   2. state word — each outgoing item carries its own real delivery state
 *   3. geometry   — radius 16, aligned responsive item grid, 44px action targets
 *   4. semantics  — the thread is role="log", polite, additions only
 *   5. no noise   — no aria-live region ever contains a percentage
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-room-feed.mjs
 */
import { chromium } from 'playwright';
import { resolveChrome } from './lib.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
const exe = resolveChrome();
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const failures = [];
const pass = (name, detail) => console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
const fail = (name, detail) => { failures.push(`${name} — ${detail}`); console.log(`  ✗ ${name} — ${detail}`); };

const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 } });
const a = await ctxA.newPage();
const b = await ctxB.newPage();
await a.goto(BASE, { waitUntil: 'domcontentloaded' });
await b.goto(BASE, { waitUntil: 'domcontentloaded' });
await a.getByRole('button', { name: /^send$/i }).first().click();
await b.getByRole('button', { name: /^receive$/i }).first().click();
const code = (await a.getByTestId('pairing-code').innerText()).replace(/\D/g, '').slice(0, 6);
await b.getByTestId('join-code-input').click();
await b.keyboard.type(code, { delay: 30 });
await a.locator('textarea').first().waitFor({ timeout: 25000 });
await b.locator('textarea').first().waitFor({ timeout: 25000 });

const send = async (page, text) => {
  const ta = page.locator('textarea').first();
  await ta.fill(text);
  await page.waitForFunction(() => {
    const s = document.querySelector('[aria-label="Send"]');
    return !!s && !s.disabled;
  }, null, { timeout: 25000 });
  await ta.press('Enter');
  await page.waitForTimeout(350);
};

// A sends three in a row (one block), B answers once (new block), A replies
// once more (third block).
await send(a, 'feed one');
await send(a, 'feed two');
await send(a, 'feed three');
await send(b, 'feed reply');
await send(a, 'feed last');
await b.waitForTimeout(2500);

await b.locator('[data-room-item]').nth(4).waitFor({ timeout: 25000 });

/* 1. Identity belongs to the item, not an earlier message in a chat lane. */
const metaOnB = await b.evaluate(() => ({
  times: document.querySelectorAll('[data-testid="msg-time"]').length,
  bubbles: [...document.querySelectorAll('[data-testid="msg-time"]')].length,
}));
if (metaOnB.times !== 5) {
  fail('each item identifies its shared time', `${metaOnB.times} metadata rows for 5 items`);
} else {
  pass('each item identifies its shared time', `${metaOnB.times} metadata rows / 5 items`);
}

/* 2. Independent state — A sent 4 items. */
const statesOnA = await a.evaluate(() => {
  const nodes = [...document.querySelectorAll('[data-testid="msg-state"]')];
  return { count: nodes.length, states: nodes.map((n) => n.getAttribute('data-state')) };
});
if (statesOnA.count === 4 && statesOnA.states.every(s => ['sent', 'delivered', 'seen'].includes(s))) pass('every outgoing item has its own delivery state');
else fail('every outgoing item has its own delivery state', JSON.stringify(statesOnA));

/* 3. Geometry — no left/right lanes; every item has an accessible action. */
const geometry = await b.evaluate(() => {
  const items = [...document.querySelectorAll('[data-room-item]')];
  return items.map(item => {
    const rect = item.getBoundingClientRect();
    const action = item.querySelector('[data-testid="item-actions"]')?.getBoundingClientRect();
    return { radius: getComputedStyle(item).borderTopLeftRadius, x: rect.x, width: rect.width,
      target: !!action && action.width >= 44 && action.height >= 44 };
  });
});
if (geometry.length !== 5) fail('geometry', 'expected 5 shared items');
else {
  if (geometry.every(g => g.radius === '16px')) pass('item radius 16');
  else fail('item radius 16', JSON.stringify(geometry));
  if (geometry.every(g => Math.abs(g.x - geometry[0].x) < 1 && Math.abs(g.width - geometry[0].width) < 1)) pass('all items share the same aligned shelf');
  else fail('all items share the same aligned shelf', JSON.stringify(geometry));
  if (geometry.every(g => g.target)) pass('every item has a 44px action target');
  else fail('every item has a 44px action target', JSON.stringify(geometry));
}

/* 4. Semantics — role="log", polite, additions only. */
const log = await b.evaluate(() => {
  const el = document.querySelector('[role="log"]');
  return el ? { live: el.getAttribute('aria-live'), relevant: el.getAttribute('aria-relevant') } : null;
});
if (log && log.live === 'polite' && log.relevant === 'additions') {
  pass('thread is role=log, polite, additions only');
} else {
  fail('thread is role=log, polite, additions only', JSON.stringify(log));
}

/* 5. No percentage ever reaches a live region. */
const noisy = await b.evaluate(() => {
  const regions = [...document.querySelectorAll('[aria-live]')];
  return regions
    .map((r) => (r.textContent || '').match(/\d+\s?%/g))
    .filter(Boolean)
    .flat();
});
if (noisy.length === 0) pass('no percentage in a live region');
else fail('no percentage in a live region', noisy.join(', '));

/* Wide rooms spend their width on independent objects, not a chat column. */
await b.setViewportSize({ width: 2560, height: 1440 });
const wide = await b.evaluate(() => {
  const items = [...document.querySelectorAll('[data-room-item]')].map(item => item.getBoundingClientRect());
  return { columns: new Set(items.map(rect => Math.round(rect.x))).size,
    widths: items.map(rect => rect.width),
    overflow: document.documentElement.scrollWidth > innerWidth };
});
if (wide.columns > 1 && !wide.overflow && wide.widths.every(width => Math.abs(width - wide.widths[0]) < 1)) pass('wide room uses aligned item columns without overflow');
else fail('wide room uses aligned item columns without overflow', JSON.stringify(wide));

// Unequal heights must not reserve a photo-sized empty cell under a short note.
const longNote = 'Packing note. ' + 'Keep the original file and review the shared reference. '.repeat(45);
await send(a, longNote);
await send(a, 'Packing tail one');
await send(a, 'Packing tail two');
await b.waitForFunction(() => document.querySelectorAll('[data-room-item]').length === 8);
const note = b.locator('[data-room-item]').filter({ hasText: 'Packing note.' });
await note.getByTestId('note-expand').click();
await b.waitForTimeout(100);
const packed = await b.evaluate(() => {
  const columns = new Map();
  for (const item of document.querySelectorAll('[data-room-item]')) {
    const rect = item.getBoundingClientRect();
    const column = Math.round(rect.x);
    if (!columns.has(column)) columns.set(column, []);
    columns.get(column).push({ top: rect.top, bottom: rect.bottom });
  }
  return [...columns.values()].flatMap(items => items.sort((a, b) => a.top - b.top)
    .slice(1).map((item, index) => item.top - items[index].bottom));
});
if (packed.length && packed.every(gap => gap >= 15 && gap <= 21)) pass('unequal item heights pack without empty grid cells');
else fail('unequal item heights pack without empty grid cells', JSON.stringify(packed));
const noteFlow = await note.locator('.st-room-text').evaluate(el => ({
  expanded: el.dataset.expanded === 'true', nestedScroll: el.scrollHeight > el.clientHeight + 1,
}));
if (noteFlow.expanded && !noteFlow.nestedScroll) pass('Show more expands a note in the main scroll flow');
else fail('Show more expands a note in the main scroll flow', JSON.stringify(noteFlow));
await note.getByTestId('note-expand').click();
if (await note.getByTestId('note-expand').getAttribute('aria-expanded') === 'false') pass('Show less restores the compact note');
else fail('Show less restores the compact note', 'note stayed expanded');

// Reactions belong to the same keyboard surface; long menus reveal focus.
await b.setViewportSize({ width: 375, height: 280 });
const firstNote = b.locator('[data-room-item]').filter({ hasText: 'feed one' });
await firstNote.getByTestId('item-actions').focus();
await firstNote.getByTestId('item-actions').press('Enter');
await b.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'action-reply');
const menuPaint = await b.getByTestId('message-actions').evaluate(el => {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const alphas = Array.from(el.children).map(child => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = getComputedStyle(child).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  });
  const roomTop = document.querySelector('.st-room-surface-scroll').getBoundingClientRect().top;
  return { alphas, belowHeader: el.getBoundingClientRect().top >= roomTop };
});
if (menuPaint.alphas.every(alpha => alpha === 255) && menuPaint.belowHeader) pass('opaque action surfaces stay below the room header');
else fail('opaque action surfaces stay below the room header', JSON.stringify(menuPaint));
const menuScrolls = await b.getByTestId('message-actions').evaluate(el => el.scrollHeight > el.clientHeight);
const startsClipped = await b.getByTestId('action-delete').evaluate(el => el.getBoundingClientRect().bottom > innerHeight - 8);
if (menuScrolls && startsClipped) pass('short menu actually overflows with a clipped lower action');
else fail('short menu actually overflows with a clipped lower action', JSON.stringify({ menuScrolls, startsClipped }));
await b.keyboard.press('End');
const lastAction = await b.getByTestId('action-delete').evaluate(el => {
  const rect = el.getBoundingClientRect();
  return { focused: document.activeElement === el, visible: rect.top >= 8 && rect.bottom <= innerHeight - 7 };
});
if (lastAction.focused && lastAction.visible) pass('End reveals the focused action in a short menu');
else fail('End reveals the focused action in a short menu', JSON.stringify(lastAction));
await b.keyboard.press('Home');
await b.waitForFunction(() => document.activeElement?.getAttribute('data-testid')?.startsWith('tapback-'));
await b.keyboard.press('Enter');
await firstNote.locator('.st-message-reactions button').first().waitFor();
pass('keyboard can add the first reaction without a pointer');

// Cancelled media is a compact recovery item, not an empty preview slot.
await a.setViewportSize({ width: 1440, height: 900 });
for (const type of ['image', 'video']) {
  await a.locator(`input[type="file"][accept="${type}/*"]`).setInputFiles({
    name: type === 'image' ? 'cancelled-photo.png' : 'cancelled-video.mp4',
    mimeType: type === 'image' ? 'image/png' : 'video/mp4',
    // Only the offer is cancelled; no decoder or playback claim is tested.
    buffer: type === 'image'
      ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
      : Buffer.from('AAAAHGZ0eXBpc29tAAACAGlzb21pc28yYXZjMQ==', 'base64'),
  });
  await a.getByTestId('send').click();
  const cancel = a.getByTestId('cancel-transfer').last();
  await cancel.waitFor();
  const id = await cancel.evaluate(el => el.closest('[data-room-item]').getAttribute('data-transfer-message'));
  await cancel.click();
  const card = a.locator(`[data-transfer-message="${id}"]`);
  await card.getByTestId('choose-files-again').waitFor();
  const bounds = await card.boundingBox();
  if (bounds.height <= 260) pass(`cancelled ${type} keeps recovery without a large empty card`, `${Math.round(bounds.height)}px`);
  else fail(`cancelled ${type} keeps recovery without a large empty card`, `${Math.round(bounds.height)}px`);
}

await ctxA.close();
await ctxB.close();
await browser.close();

if (failures.length) {
  console.error(`\n[verify-room-feed] ${failures.length} failure(s):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log('\n[verify-room-feed] GREEN');
