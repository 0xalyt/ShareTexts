#!/usr/bin/env node
/** Real two-device typing lifecycle. Run through verify-browser.mjs typing. */
import assert from 'node:assert/strict';
import { launchBrowser, gotoPage, readLiveCode } from './lib.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3311';
const local = value => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname);
assert(local(BASE), 'Typing checks must use a private local app');
const browser = await launchBrowser();
const BUBBLE = '[data-testid="typing-bubble"]';
const contexts = [];
async function device() {
  const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
  contexts.push(context);
  // Block all external traffic, including alternate production Workers.
  await context.route('**/*', route => local(route.request().url()) ? route.continue() : route.abort());
  await context.routeWebSocket(/.*/, socket => {
    if (local(socket.url())) socket.connectToServer();
    else socket.close();
  });
  const page = await context.newPage();
  await gotoPage(page, BASE, { waitUntil: 'networkidle' });
  return page;
}
async function visible(page) {
  await page.locator(BUBBLE).waitFor({ state: 'visible', timeout: 3500 });
}
async function absent(page) {
  await page.locator(BUBBLE).waitFor({ state: 'detached', timeout: 2000 });
}
try {
  const a = await device();
  const b = await device();
  await a.getByRole('button', { name: /^send$/i }).first().click();
  const code = await readLiveCode(a);
  await b.getByRole('button', { name: /^receive$/i }).first().click();
  await b.getByTestId('join-code-input').locator('input').first().fill(code);
  const ta = a.getByTestId('composer');
  await ta.waitFor({ timeout: 25000 });
  await b.getByTestId('composer').waitFor({ timeout: 25000 });

  // Do not seed a message: this is the empty-room regression.
  await ta.fill('A first thought');
  await visible(b);
  assert.match(await b.locator(BUBBLE).innerText(), /typing/i);
  const accessible = await b.locator(BUBBLE).ariaSnapshot();
  assert.match(accessible, /typing/i, 'Typing label must not be aria-hidden');
  assert.equal(await b.getByTestId('msg-time').count(), 0);
  assert.doesNotMatch(await b.getByTestId('room-device-count').innerText(), /typing/i,
    'The narrow header should keep its connection status, not repeat typing');
  console.log('PASS readable, accessible typing before the first message');

  // Mobile keyboards shrink the visual viewport, not the CSS vh unit.
  // Exercise the real resize handler while the 720px layout viewport stays put.
  await b.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 360 });
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await b.waitForFunction(() => document.querySelector('.st-room').style.height === '360px');
  const bubble = await b.locator(BUBBLE).boundingBox();
  const feed = await b.locator('.room-scroll').boundingBox();
  assert(bubble.y >= feed.y && bubble.y + bubble.height <= feed.y + feed.height,
    'First typing feedback must stay inside the visible thread with the keyboard open');
  await b.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event('resize'));
  });
  console.log('PASS empty-room typing stays visible above the mobile keyboard');

  await ta.fill('');
  await absent(b);
  await ta.fill('   ');
  await b.waitForTimeout(300);
  assert.equal(await b.locator(BUBBLE).count(), 0);
  console.log('PASS clearing the draft stops typing; whitespace stays quiet');

  await ta.fill('Hello from this device');
  await visible(b);
  await a.getByRole('button', { name: 'Send', exact: true }).click();
  await absent(b);
  await b.getByTestId('msg-time').first().waitFor();
  await b.waitForTimeout(500); // let the existing message's arrival settle
  const message = b.getByTestId('msg-time').first();
  const before = await message.boundingBox();
  await ta.fill('Another thought');
  await visible(b);
  const during = await message.boundingBox();
  assert(Math.abs(before.y - during.y) < 1, 'Typing must not shift the thread');
  await ta.fill('');
  await absent(b);
  const after = await message.boundingBox();
  assert(Math.abs(before.y - after.y) < 1, 'Stopping must not shift the thread');
  console.log('PASS sending stops typing and the next burst never moves history');

  await ta.fill('A short pause');
  await visible(b);
  await ta.press('Tab');
  await absent(b);
  await ta.fill('Still thinking');
  await visible(b);
  await b.locator(BUBBLE).waitFor({ state: 'detached', timeout: 8500 });
  console.log('PASS blur and idle both stop typing');

  await b.emulateMedia({ reducedMotion: 'reduce' });
  await ta.fill('A quiet indicator');
  await visible(b);
  await b.waitForTimeout(200);
  const dotState = () => b.locator(`${BUBBLE} [aria-hidden="true"] > span`).evaluateAll(dots =>
    dots.map(dot => ({ opacity: getComputedStyle(dot).opacity, transform: getComputedStyle(dot).transform })));
  const still = await dotState();
  await b.waitForTimeout(250);
  assert.equal(still.length, 3);
  assert.deepEqual(await dotState(), still);
  assert(still.every(dot => dot.transform === 'none'));
  assert.match(await b.locator(BUBBLE).innerText(), /typing/i);
  console.log('PASS reduced motion keeps the words and freezes all dots');

  await ta.fill('');
  await absent(b);
  await a.evaluate(() => localStorage.setItem('sharetext.typingIndicator', 'off'));
  await ta.fill('This draft stays private');
  await b.waitForTimeout(700);
  assert.equal(await b.locator(BUBBLE).count(), 0);
  assert.equal(await b.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  console.log('PASS typing preference OFF emits no indicator; 320px has no overflow');
} finally {
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
}
