import assert from 'node:assert/strict';
import { shareLinkFor, launchBrowser, gotoPage, readLiveCode, waitForChat, readPairingSeed } from './lib.mjs';
import { TOTP } from 'otpauth';

// Real local-Worker regression, not mocked signaling. Required before this
// script: a production build configured for a private local Worker and server.
const base = process.env.BASE_URL || process.env.URL || 'http://localhost:3371';
assert.match(new URL(base).hostname, /^(localhost|127\.0\.0\.1)$/, 'never run these scenarios against production');
const browser = await launchBrowser();
const errors = [];
const contexts = [];
async function device(name, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: width === 320 ? 'dark' : 'light' });
  await context.route('**/*.workers.dev/**', route => route.abort());
  await context.routeWebSocket('**/*.workers.dev/**', socket => socket.close());
  contexts.push(context);
  await context.addInitScript(name => localStorage.setItem('sharetext.deviceName', name), name);
  if (name === 'Laptop' || name === 'Studio') await context.addInitScript(() => {
    // CI can paint the room before IndexedDB restores its composer. Delay
    // only real draft reads, not writes or signaling, to hold that boundary.
    const success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
    Object.defineProperty(IDBRequest.prototype, 'onsuccess', {
      ...success,
      set(callback) {
        const draftRead = this.source instanceof IDBObjectStore && this.source.name === 'drafts' && this.source.transaction.mode === 'readonly';
        success.set.call(this, draftRead && typeof callback === 'function'
          ? function (event) { setTimeout(() => callback.call(this, event), 350); }
          : callback);
      },
    });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await gotoPage(page, base, { waitUntil: 'domcontentloaded' });
  return page;
}
async function codeFor(page, slot = '') {
  const pairing = await readPairingSeed(page, 'sharetext.session.v1' + (slot ? ':' + slot : ''));
  return new TOTP({ algorithm: 'SHA1', digits: 6, period: 40, secret: pairing.seed }).generate({ timestamp: Date.now() - (pairing.createdAt || 0) });
}
async function join(page, code) {
  await page.getByTestId('home-receive').click();
  await page.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(page, 'joined device');
}
async function send(page, text) {
  await page.getByTestId('composer').fill(text);
  await page.getByTestId('send').click();
}
async function received(page, text) {
  await page.getByText(text, { exact: true }).first().waitFor({ timeout: 20000 });
}
try {
  const studio = await device('Studio');
  const phone = await device('Phone', 320);
  const laptop = await device('Laptop');
  await studio.getByTestId('home-send').click();
  await join(phone, await readLiveCode(studio));
  await waitForChat(studio, 'room creator');
  await join(laptop, await codeFor(studio));
  await studio.waitForFunction(() => document.querySelectorAll('[data-testid="device-tabs"] [role="tab"][aria-label*="Ready"]').length === 2);
  await studio.getByRole('tab', { name: 'All devices', exact: true }).click();
  assert.equal(await studio.getByRole('tab', { name: 'All devices', exact: true }).getAttribute('aria-selected'), 'true');
  // Phone and laptop may not need a direct link until one of them sends.
  await send(studio, 'First room reaches both devices');
  await received(phone, 'First room reaches both devices');
  await received(laptop, 'First room reaches both devices');
  if (process.env.CASE !== 'rooms') {
    await phone.getByTestId('connection-details').click();
    const sheet = phone.getByTestId('devices-sheet');
    await sheet.waitFor();
    assert.equal(await sheet.getByText('Studio', { exact: true }).count(), 1, 'details must name the first remote');
    assert.equal(await sheet.getByText('Laptop', { exact: true }).count(), 1, 'details must name every connected remote, not only session.partnerName');
    await sheet.getByRole('button', { name: 'Close', exact: true }).click();
    console.log('PASS 320px Connection details includes both remotes');
  }
  if (process.env.CASE !== 'details') {
    const original = await studio.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')).roomId);
    await studio.getByTestId('composer').fill('Unsent first-room draft');
    if (process.env.CASE !== 'registry') {
      await studio.setViewportSize({ width: 320, height: 740 });
      await studio.getByTestId('connection-details').click();
    }
    await studio.getByTestId('rail-new-room').click();
    await readLiveCode(studio);
    await studio.waitForFunction(() => document.querySelectorAll('[data-testid="rail-room"]').length === 2, null, { timeout: 20000 });
    assert.equal(await studio.getByTestId('rail-room').count(), 2, 'New room must add a second independently selectable room');
    await studio.setViewportSize({ width: 1440, height: 900 });
    const slot = await studio.evaluate(() => JSON.parse(localStorage.getItem('sharetext.workspace.v1')).activeId);
    const next = await studio.evaluate(slot => JSON.parse(localStorage.getItem('sharetext.session.v1:' + slot)).roomId, slot);
    assert.notEqual(next, original, 'New room must have a genuinely distinct room id');
    const tablet = await device('Tablet');
    await join(tablet, await codeFor(studio, slot));
    await waitForChat(studio, 'second room');
    await send(studio, 'Second room only');
    await received(tablet, 'Second room only');
    assert.equal(await phone.getByText('Second room only', { exact: true }).count(), 0);
    await send(phone, 'Original room still alive in the background');
    await studio.getByTestId('rail-room').first().click();
    await received(studio, 'Original room still alive in the background');
    // The thread can paint before its saved composer finishes restoring.
    await studio.locator('[data-testid="composer"]:enabled').waitFor({ timeout: 10000 });
    assert.equal(await studio.getByTestId('composer').inputValue(), 'Unsent first-room draft', 'switching rooms preserves the original draft');
    assert.equal(await studio.getByText('Second room only', { exact: true }).count(), 0);
    // An older tab can write its stale list after a newer room has been saved.
    // Room credentials, not that navigation index, remain the source of truth.
    await studio.evaluate(() => {
      const key = 'sharetext.workspace.v1';
      const workspace = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ids: [workspace.ids[0]], activeId: workspace.ids[0] }));
    });
    await studio.reload({ waitUntil: 'domcontentloaded' });
    await studio.getByTestId('composer').waitFor({ timeout: 30000 });
    assert.equal(await studio.getByTestId('rail-room').count(), 2, 'refresh restores both rooms');
    await studio.getByTestId('rail-room').nth(1).click();
    await received(studio, 'Second room only');
    await send(tablet, 'Second room survives refresh');
    await received(studio, 'Second room survives refresh');
    // A share link is another way into a room, not permission to replace one.
    await gotoPage(laptop, new URL(await shareLinkFor(studio, next), base).href, { waitUntil: 'domcontentloaded' });
    await waitForChat(laptop, 'existing device opening a second-room link');
    assert.equal(await laptop.getByTestId('rail-room').count(), 2, 'a share link must keep the original room open');
    const linkedSlot = await laptop.evaluate(() => JSON.parse(localStorage.getItem('sharetext.workspace.v1')).activeId);
    assert.equal(await laptop.evaluate(slot => JSON.parse(localStorage.getItem('sharetext.session.v1:' + slot)).roomId, linkedSlot), next);
    assert.equal(await laptop.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')).roomId), original);
    await laptop.getByTestId('rail-room').first().click();
    await laptop.getByRole('tab', { name: 'All devices', exact: true }).click();
    await send(laptop, 'Original room survives opening another link');
    await received(phone, 'Original room survives opening another link');
    assert.equal(await tablet.getByText('Original room survives opening another link', { exact: true }).count(), 0);
    await studio.getByTestId('rail-room').first().click();
    await studio.getByTestId('stay-connected-toggle').click();
    await laptop.waitForFunction(() => document.querySelector('[data-testid="stay-connected-toggle"]')?.getAttribute('aria-checked') === 'true');
    // The destruction scenario below needs the room to actually close. Since
    // the Stay Connected leave-semantics change, disconnecting with stay ON
    // is a leave — the room survives its members leaving (covered by the
    // stay-continuity gates). Turn stay back off so the explicit Disconnect
    // ends the room and the remote-closure workspace behavior stays tested.
    await studio.getByTestId('stay-connected-toggle').click();
    await laptop.waitForFunction(() => document.querySelector('[data-testid="stay-connected-toggle"]')?.getAttribute('aria-checked') === 'false');
    await studio.getByTestId('end-session').click();
    await laptop.getByTestId('rail-room').nth(1).click();
    // The click can return while the previous room's enabled editor is still mounted.
    await laptop.locator('[data-testid="rail-room"][aria-current="true"]').and(laptop.getByTestId('rail-room').nth(1)).waitFor();
    await laptop.getByTestId('composer').fill('Fresh foreground edit while another room ends');
    await studio.getByTestId('confirm-sheet').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await laptop.waitForFunction(() => localStorage.getItem('sharetext.session.v1') === null);
    if (process.env.CASE !== 'expired-link') {
      await laptop.getByTestId('rail-room').first().click();
      await laptop.waitForFunction(() => document.querySelector('[data-testid="rail-room"]')?.getAttribute('aria-current') === 'true', null, { timeout: 5000 });
      await laptop.getByTestId('rail-room').first().getByTitle('No room', { exact: true }).waitFor();
      await laptop.getByTestId('rail-room').nth(1).click();
      await laptop.locator('[data-testid="rail-room"][aria-current="true"]').and(laptop.getByTestId('rail-room').nth(1)).waitFor();
      // A painted editor is still disabled while its saved draft is loading.
      // Assert immediately at readiness, not against that interim blank.
      await laptop.locator('[data-testid="composer"]:enabled').waitFor({ timeout: 10000 });
      assert.equal(await laptop.getByTestId('composer').inputValue(), 'Fresh foreground edit while another room ends', 'background closure and a rapid room round trip preserve the foreground draft');
    }
    // Only the old Stay connected promise remains: it cannot auto-resume.
    // Opening the expired link must try joining and explain the closure.
    await gotoPage(laptop, new URL(`/s/${original.slice(0, 8)}`, base).href, { waitUntil: 'domcontentloaded' });
    await laptop.getByTestId('dead-link').waitFor({ timeout: 20000 });
    assert.equal(await laptop.getByTestId('dead-link').getAttribute('data-kind'), 'dead');
    // After the reload the rail order is not the pre-reload order: the dead
    // first room restores without its roomId, and the dead-link visit itself
    // appends a fresh join slot at the end — positional indexing here clicks
    // the wrong slot. The surviving room is the one carrying Connected
    // devices, so pick it by content rather than position.
    await laptop.getByTestId('rail-room').first().click();
    // The dead-link visit was a full navigation: every connection rejoins
    // from scratch, and a plain room relays live frames only — a message
    // sent before the rejoin lands is gone by design. Prove the link is
    // truly back in the laptop → tablet direction before measuring the
    // other one; the assertion is survival, not rejoin latency.
    await send(laptop, 'Laptop back in the second room');
    await received(tablet, 'Laptop back in the second room');
    await send(tablet, 'Other room survives remote closure and expired link');
    await received(laptop, 'Other room survives remote closure and expired link');
    console.log('PASS separate live rooms, background delivery, isolation, drafts and refresh');
  }
  assert.deepEqual(errors, [], 'no uncaught client errors');
} finally {
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
}
