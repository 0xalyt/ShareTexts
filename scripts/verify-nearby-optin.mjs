import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from './lib.mjs';

const base = process.env.BASE_URL || 'http://localhost:3311';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname), 'Nearby regression must use a local app');
const deadlineKey = 'sharetext.presenceVisibleUntil.v1';
const optOutKey = 'sharetext.presenceOptOut.v1';
const browser = await launchBrowser();
const errors = [];
const sent = [[], []];
const received = [[], []];
const contexts = [];
const pages = [];
async function until(check, message, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await delay(100); }
  assert.fail(message);
}
const count = (index, event) => sent[index].filter(e => e === event).length;
try {
  {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route(/workers\.dev/, route => route.abort());
    await context.routeWebSocket(/workers\.dev/, route => route.close());
    await context.addInitScript(key => {
      if (location.protocol !== 'http:') return;
      localStorage.setItem('sharetext.deviceName', 'Optin Hidden');
      localStorage.setItem(key, '1');
    }, optOutKey);
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(base);
    await page.getByTestId('home-nearby-visibility').waitFor({ state: 'visible' });
    await page.clock.fastForward(13_000);
    await page.getByTestId('home-nearby-visibility').click();
    await until(async () => await page.getByTestId('home-nearby-visibility').getAttribute('aria-checked') === 'true', 'the hidden-device switch must turn Nearby on');
    const homeDiscovery = page.getByTestId('home-discovery');
    await homeDiscovery.getByText('Open ShareTexts on your other device.').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await homeDiscovery.getByText("Can't see your device?").count(), 0, 'turning Nearby on must restart the search grace');
    await context.close();
    console.log('PASS Nearby search grace: time spent hidden does not consume the first visible search');
  }
  for (let index = 0; index < 2; index++) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    contexts.push(context);
    await context.route(/workers\.dev/, route => route.abort());
    await context.routeWebSocket(/workers\.dev/, route => route.close());
    await context.addInitScript(({ index }) => {
      if (location.protocol !== 'http:') return;
      localStorage.setItem('sharetext.deviceName', `Optin ${index === 0 ? 'A' : 'B'}`);
    }, { index, deadlineKey });
    const page = await context.newPage();
    pages.push(page);
    page.on('pageerror', error => errors.push(error.message));
    page.on('websocket', ws => {
      assert(['localhost', '127.0.0.1'].includes(new URL(ws.url()).hostname), `unexpected socket ${ws.url()}`);
      ws.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string') return;
        try {
          const message = JSON.parse(payload.replace(/^42\d*/, ''));
          sent[index].push(Array.isArray(message) ? message[0] : message.event);
        } catch { /* transport heartbeat */ }
      });
      ws.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string') return;
        try {
          const message = JSON.parse(payload.replace(/^42\d*/, ''));
          if (Array.isArray(message) ? message[0] === 'presence_list' : message.event === 'presence_list' || message.type === 'ack') received[index].push(Array.isArray(message) ? message[0] : message.event || message.type);
        } catch { /* transport heartbeat */ }
      });
    });
    await page.goto(base);
    await page.getByTestId('home-nearby-visibility').waitFor({ state: 'visible' });
    if (index === 0) {
      const homeDiscovery = page.getByTestId('home-discovery');
      await homeDiscovery.getByText('Open ShareTexts on your other device.').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await homeDiscovery.getByText("Can't see your device?").count(), 0, 'the network fallback must wait for the search grace');
      await page.getByTestId('home-nearby').click();
      await page.getByTestId('nearby-why-toggle').click();
      assert.match((await page.getByTestId('nearby-sheet').textContent()) || '', /VPN/, 'the network help must name VPNs as a discovery constraint');
      await page.getByTestId('nearby-sheet').getByRole('button', { name: 'Close', exact: true }).click();
      await page.getByTestId('nearby-sheet').waitFor({ state: 'hidden', timeout: 5000 });
    }
    // The desktop QR invitation opens a separate room socket and legitimately
    // emits connect. Settle it before counting Nearby-only announce events.
    await page.getByTestId('landing-room-qr').scrollIntoViewIfNeeded();
    await page.locator('[data-testid="landing-room-qr"][data-registered="true"]').waitFor();
  }
  const [a, b] = pages;
  await until(() => count(0, 'presence_announce') === 1, 'fresh A must announce once automatically');
  await until(() => count(1, 'presence_announce') === 1, 'fresh B must announce once automatically');
  const deadline = await b.evaluate(key => Number(sessionStorage.getItem(key)), deadlineKey);
  assert(Math.abs(deadline - Date.now() - 600_000) < 5000, 'automatic visibility keeps the ten-minute absolute deadline');
  assert.equal(await b.evaluate(key => localStorage.getItem(key), optOutKey), null, 'automatic visibility is not a durable opt-out');
  await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).waitFor({ state: 'visible', timeout: 10_000 });
  await b.getByTestId('nearby-device-row').filter({ hasText: 'Optin A' }).waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await a.getByTestId('nearby-sheet').isVisible(), false, 'peers appear on home without opening a sheet');
  console.log('PASS Nearby home: B announces immediately and appears on A without reload or opening discovery');
  // Home and the expanded view share one discovery engine and deadline.
  await a.getByTestId('home-nearby').click();
  await b.getByTestId('home-nearby').click();
  console.log('PASS Nearby ordering: both fresh devices announce once and list each other without a click');
  await a.getByTestId('nearby-visibility-toggle').waitFor({ state: 'visible', timeout: 2000 });
  await b.getByTestId('nearby-visibility-toggle').waitFor({ state: 'visible', timeout: 2000 });
  console.log('PASS Nearby controls: both visibility switches remain available with a discovered peer');
  await delay(2200);
  assert.equal(count(1, 'presence_announce'), 1, 'countdown re-renders must not announce again');
  await b.reload();
  await b.getByTestId('home-nearby').click();
  await until(() => count(1, 'presence_announce') === 2, 'reload must announce exactly once');
  await delay(1500);
  assert.equal(count(1, 'presence_announce'), 2, 'reload must not double-announce');
  assert.equal(await b.evaluate(key => Number(sessionStorage.getItem(key)), deadlineKey), deadline, 'reload must not extend the deadline');
  console.log('PASS Nearby reload and re-render: one announce per load, deadline unchanged, no countdown spam');
  await b.getByTestId('nearby-visibility-toggle').waitFor({ state: 'visible', timeout: 10_000 });
  const withdrawals = count(1, 'presence_withdraw');
  await b.getByTestId('nearby-visibility-toggle').click();
  await until(() => count(1, 'presence_withdraw') > withdrawals, 'opting out must withdraw');
  assert.equal(await b.evaluate(key => sessionStorage.getItem(key), deadlineKey), null);
  await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).waitFor({ state: 'hidden', timeout: 10_000 });
  assert.equal(await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).count(), 0);
  console.log('PASS Nearby opt-out: immediate withdrawal and deadline removed');
  assert.equal(await b.evaluate(key => localStorage.getItem(key), optOutKey), '1', 'turning Nearby off is remembered durably');
  const announcesBeforeHiddenReload = count(1, 'presence_announce');
  await b.reload();
  await b.getByTestId('home-nearby-visibility').waitFor({ state: 'visible' });
  await b.getByTestId('home-nearby').click();
  await delay(1500);
  assert.equal(count(1, 'presence_announce'), announcesBeforeHiddenReload, 'a remembered opt-out must not auto-announce after reload');
  assert.equal(await b.getByTestId('nearby-visibility-toggle').getAttribute('aria-checked'), 'false', 'the reloaded switch remembers Nearby off');
  console.log('PASS Nearby remembered opt-out: reload stays silent and hidden');
  await b.getByTestId('nearby-visibility-toggle').click();
  await until(() => count(1, 'presence_announce') === 3, 'turning Nearby back on must announce');
  await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).waitFor({ state: 'visible', timeout: 10_000 });
  console.log('PASS Nearby re-enable: same open socket announces again and B reappears on A');
  const visibility = b.getByTestId('nearby-visibility-toggle');
  const tap = () => visibility.click();
  await b.evaluate(key => {
    window.__visibilityChanges = [];
    for (const method of ['setItem', 'removeItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (...args) {
        const result = original.apply(this, args);
        if (this === sessionStorage && args[0] === key) window.__visibilityChanges.push(method === 'setItem');
        return result;
      };
    }
  }, deadlineKey);
  const assertVisibleOnce = async (action, label) => {
    await delay(600);
    await b.evaluate(() => { window.__visibilityChanges = []; });
    const start = sent[1].length;
    await action();
    await delay(700);
    assert.deepEqual(await b.evaluate(() => window.__visibilityChanges), [false, true], `${label}: exactly one change per gesture`);
    assert.equal(await visibility.getAttribute('aria-checked'), 'true', `${label}: ends visible`);
    const events = sent[1].slice(start);
    assert.equal(events.filter(event => event === 'presence_announce').length, 1, `${label}: exactly one re-announce`);
    assert(!events.slice(events.indexOf('presence_announce') + 1).includes('presence_withdraw'), `${label}: no trailing withdrawal`);
    await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).waitFor({ state: 'visible', timeout: 10_000 });
    console.log(`PASS Nearby switch: ${label}; one change per gesture, visible and announced, no trailing withdraw`);
  };
  await assertVisibleOnce(async () => {
    await tap();
    await delay(60);
    await tap();
  }, 'rapid off/on clicks');
  for (const key of ['Space', 'Enter']) {
    await assertVisibleOnce(async () => {
      await visibility.focus();
      await b.keyboard.press(key);
      await delay(60);
      await tap();
    }, `${key} then quick tap during animation`);
  }
  for (const dx of [-18, 18]) {
    await delay(600);
    await b.evaluate(() => { window.__visibilityChanges = []; });
    // The unified picker scrolls: pointer coordinates must target the
    // switch itself, not a clipped part of its box over the scrim.
    await visibility.scrollIntoViewIfNeeded();
    const box = await visibility.boundingBox();
    assert(await visibility.evaluate(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return hit !== null && el.contains(hit);
    }), 'the drag starts on the visible switch, inside the scrolling picker');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await b.mouse.move(x, y);
    await b.mouse.down();
    await b.mouse.move(x + dx, y, { steps: 4 });
    await b.mouse.up();
    await delay(600);
    assert.equal(await visibility.getAttribute('aria-checked'), String(dx > 0), 'drag settles by midpoint');
    assert.deepEqual(await b.evaluate(() => window.__visibilityChanges), [dx > 0], 'drag changes once; following click is suppressed');
  }
  console.log('PASS Nearby switch: drags settle off/on by position without a second click toggle');
  const announcesBeforeExpiry = count(1, 'presence_announce');
  const beforeExpiry = count(1, 'presence_withdraw');
  // Keep the native animation clock for gestures and pairing. A short future
  // deadline exercises real expiry without skewing performance vs WAAPI time.
  await b.evaluate(key => sessionStorage.setItem(key, String(Date.now() + 250)), deadlineKey);
  await until(() => count(1, 'presence_withdraw') > beforeExpiry, 'expired deadline must withdraw');
  await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).waitFor({ state: 'hidden', timeout: 10_000 });
  assert.equal(await b.evaluate(key => sessionStorage.getItem(key), deadlineKey), null);
  await delay(1500);
  assert.equal(count(1, 'presence_announce'), announcesBeforeExpiry, 'expiry must not announce again');
  assert.deepEqual(errors, []);
  console.log('PASS Nearby expiry: elapsed deadline withdraws and stays hidden; no page errors');
  await b.getByTestId('nearby-visibility-toggle').click();
  await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).waitFor({ state: 'visible', timeout: 10_000 });
  await b.keyboard.press('Escape');
  await a.getByTestId('nearby-device-row').filter({ hasText: 'Optin B' }).click();
  await b.getByTestId('nearby-detect-primary').click();
  await b.getByTestId('nearby-detect-primary').waitFor({ state: 'hidden' });
  assert.equal(count(1, 'presence_invite'), 0, 'accepting an invitation must not start a reciprocal automatic invite');
  for (const page of [a, b]) {
    await page.getByTestId('nearby-sheet').waitFor({ state: 'hidden', timeout: 10_000 });
    assert.equal(await page.locator('#main-content').evaluate(el => el.closest('[inert]') === null), true, 'pairing must release the discovery sheet input lock');
  }
  console.log('PASS Nearby accepted handoff: both discovery sheets close and release input before the room takes over');
} finally {
  console.log(`Nearby sent events: ${JSON.stringify(sent)}`);
  console.log(`Nearby received: ${JSON.stringify(received)}`);
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
}
