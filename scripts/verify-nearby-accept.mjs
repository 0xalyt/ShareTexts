import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from './lib.mjs';
import { blockProductionWorker, recordPageErrors } from './lib/browser-fixtures.mjs';

const base = process.env.BASE_URL || 'http://localhost:3311';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const browser = await launchBrowser();
try {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const run = randomUUID().slice(0, 8);
    const contexts = [];
    const pages = [];
    const joins = [0, 0];
    const errors = [];
    try {
      for (let index = 0; index < 2; index++) {
        const context = await browser.newContext({ reducedMotion });
        contexts.push(context);
        await blockProductionWorker(context);
        await context.addInitScript(({ index, run }) => {
          if (location.protocol !== 'http:') return;
          localStorage.setItem('sharetext.deviceName', `Accept ${index === 0 ? 'A' : 'B'} ${run}`);
          sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000));
        }, { index, run });
        const page = await context.newPage();
        pages.push(page);
        recordPageErrors(page, errors);
        page.on('websocket', ws => {
          assert(['localhost', '127.0.0.1'].includes(new URL(ws.url()).hostname));
          ws.on('framesent', ({ payload }) => {
            try { if (JSON.parse(payload).event === 'join_with_link') joins[index]++; } catch {}
          });
        });
        await page.goto(base);
        await page.getByTestId('home-nearby').click();
      }
      const [a, b] = pages;
      const row = a.getByTestId('nearby-device-row').filter({ hasText: `Accept B ${run}` });
      await row.waitFor({ state: 'visible' });
      assert.deepEqual(joins, [0, 0], 'discovery without acceptance must not join');
      assert.equal(await a.getByTestId('nearby-suggest').count(), 0, 'the passive suggestion must not duplicate the open sheet');
      // A landing invitation must surface its recovery even with Nearby shut.
      await a.getByTestId('nearby-sheet').getByRole('button', { name: 'Close', exact: true }).click();
      const suggestion = a.getByTestId('nearby-suggest');
      await suggestion.waitFor({ state: 'visible', timeout: 10_000 });
      assert.match((await suggestion.textContent()) || '', new RegExp(`Accept B ${run}`), 'the passive suggestion names the discovered device');
      assert.equal((await a.getByTestId('nearby-suggest-connect').textContent())?.trim(), 'Connect', 'the outgoing suggestion must say Connect, not Accept');
      const homeDevice = a.getByTestId('home-discovery').getByTestId('nearby-device-row').filter({ hasText: `Accept B ${run}` });
      await homeDevice.waitFor({ state: 'visible' });
      await homeDevice.click();
      const incoming = b.getByTestId('nearby-detect-overlay');
      await incoming.waitFor({ state: 'visible' });
      await incoming.locator('..').click({ position: { x: 8, y: 8 }, button: 'right' });
      await delay(250);
      assert.equal(await incoming.isVisible(), true, 'opening the backdrop context menu must not decline');
      assert.equal(await homeDevice.getAttribute('aria-busy'), 'true', 'sender remains pending after a secondary click');
      await b.getByTestId('nearby-detect-decline').click();
      const failure = a.getByTestId('nearby-failure-card');
      await failure.waitFor({ state: 'visible' });
      assert.match((await failure.textContent()) || '', /ShareTexts is open and Nearby is on/, 'failure recovery must say exactly what to check on the other device');
      assert.deepEqual(joins, [0, 0], 'declining must not join');
      await delay(12_500);
      assert.equal(await a.getByTestId('nearby-fail-retry').isVisible(), true, 'recovery must not expire while the person reads it');
      // A declined target needs explicit Retry, but must not prevent the
      // auto-connect suggestion for a different device appearing later.
      const newcomer = await browser.newContext({ reducedMotion, serviceWorkers: 'block' });
      contexts.push(newcomer);
      await blockProductionWorker(newcomer);
      await newcomer.addInitScript(({ run }) => {
        localStorage.setItem('sharetext.deviceName', `New device ${run}`);
        sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000));
      }, { run });
      const fresh = await newcomer.newPage();
      fresh.on('websocket', ws => assert(['localhost', '127.0.0.1'].includes(new URL(ws.url()).hostname)));
      await fresh.goto(base);
      await fresh.getByTestId('home-nearby').click();
      await a.getByTestId('nearby-device-row').filter({ hasText: `New device ${run}` }).waitFor({ state: 'visible' });
      await a.getByTestId('nearby-sheet').getByRole('button', { name: 'Close', exact: true }).click();
      await a.getByTestId('home-discovery').getByTestId('nearby-device-row').filter({ hasText: `New device ${run}` }).waitFor({ state: 'visible', timeout: 8000 });
      assert.equal(await b.getByTestId('nearby-detect-overlay').count(), 0, 'declined target must not be auto-invited again');
      await newcomer.close();
      await a.getByTestId('home-nearby').click();
      await a.getByTestId('nearby-fail-retry').click();
      await b.getByTestId('nearby-detect-primary').click();
      for (const page of pages) {
        await page.getByTestId('nearby-sheet').waitFor({ state: 'hidden', timeout: 25_000 });
        const composer = page.getByTestId('composer').first();
        await composer.waitFor({ state: 'visible', timeout: 25_000 });
        // Draft hydration intentionally keeps the new form inert. Visibility
        // alone can beat that IndexedDB read, especially with reduced motion.
        await page.waitForFunction(() => document.querySelector('[data-testid="composer"]')?.closest('form')?.getAttribute('aria-busy') === 'false', null, { timeout: 5000 });
        assert.equal(await composer.evaluate(el => el.closest('[inert]') === null), true, 'accepted room composer must be released by discovery');
      }
      for (const [from, to, text] of [[a, b, 'Nearby A to B'], [b, a, 'Nearby B to A']]) {
        await from.getByTestId('composer').first().fill(text);
        try {
          await from.getByRole('button', { name: 'Send', exact: true }).click();
        } catch (error) {
          try {
            const snapshot = await from.evaluate(() => {
              const send = document.querySelector('[data-testid="send"]');
              const rect = send?.getBoundingClientRect();
              const hit = rect && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
              const hitSheet = hit?.closest('.fixed.inset-0.flex.items-end.justify-center');
              return {
                hitClass: hit?.getAttribute('class') ?? null,
                dialogs: Array.from(document.querySelectorAll('[role="dialog"]'), dialog => ({
                  testId: dialog.getAttribute('data-testid'),
                  ariaLabel: dialog.getAttribute('aria-label'),
                  heading: dialog.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]')?.textContent?.trim() ?? null,
                  modal: dialog.getAttribute('aria-modal'),
                  held: dialog.closest('[data-held]')?.getAttribute('data-held') ?? null,
                  inert: Boolean(dialog.closest('[inert]')),
                  hitSheet: hitSheet?.contains(dialog) ?? false,
                })),
              };
            });
            console.error('Nearby Send failure:', JSON.stringify({ reducedMotion, from: from === a ? 'A' : 'B', ...snapshot }));
          } catch (diagnosticError) {
            console.error('Could not inspect Nearby Send failure:', diagnosticError);
          }
          throw error;
        }
        await to.locator('[class~="group/msg"]').getByText(text, { exact: true }).waitFor({ timeout: 20_000 });
      }
      await delay(1500);
      console.log(`Nearby accept ${browser.browserType().name()} ${reducedMotion}: joins=${JSON.stringify(joins)}, two-way text delivered`);
      // The handoff must leave the next sheet's keyboard path usable too.
      await a.locator('[data-testid="open-settings"]:visible').first().click();
      await a.getByTestId('settings-language-row').click();
      await a.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'settings-language-back', null, { timeout: 5000 });
      await a.getByTestId('settings-language-back').click();
      await a.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'settings-language-row', null, { timeout: 5000 });
      await a.getByTestId('settings-language-row').click();
      await a.getByTestId('language-en').click();
      await a.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'settings-language-row', null, { timeout: 5000 });
      await a.keyboard.press('Escape');
      await a.getByTestId('settings-overlay').waitFor({ state: 'hidden' });

      assert.equal(joins[0], 1, 'one inviter join per acceptance');
      assert.equal(joins[1], 0, 'invitee creates rather than joins the room');

      // Keep the same mounted discovery engine: reload would conceal a stale
      // busy flag. A fresh third context is deliberately not a trusted peer.
      await a.evaluate(() => { window.__nearbySameDocument = true; });
      await a.getByTestId('end-session').click();
      await a.getByTestId('confirm-sheet').getByRole('button', { name: 'Disconnect', exact: true }).click();
      await a.getByTestId('home-nearby').waitFor({ state: 'visible' });
      assert.equal(await a.evaluate(() => window.__nearbySameDocument), true, 'leave must not reload');
      await contexts[1].close();
      const third = await browser.newContext({ reducedMotion });
      contexts.push(third);
      await blockProductionWorker(third);
      await third.addInitScript(({ run }) => {
        localStorage.setItem('sharetext.deviceName', `Accept C ${run}`);
        sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000));
        sessionStorage.setItem('sharetext.sendSegment', 'qr');
        // Explicit recovery intent must also survive denied preference writes.
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
          if (key === 'sharetext.sendSegment') throw new DOMException('Full', 'QuotaExceededError');
          return set.call(this, key, value);
        };
      }, { run });
      const c = await third.newPage();
      recordPageErrors(c, errors);
      c.on('websocket', ws => assert(['localhost', '127.0.0.1'].includes(new URL(ws.url()).hostname)));
      await c.goto(base);
      await c.getByTestId('home-nearby').click();
      const followup = c.getByTestId('nearby-device-row').filter({ hasText: `Accept A ${run}` });
      await followup.click();
      const request = a.getByTestId('nearby-detect-overlay');
      await request.waitFor({ state: 'visible' });
      assert.match(await request.innerText(), new RegExp(`Accept C ${run}`));
      assert.equal(await a.getByTestId('nearby-detect-primary').isEnabled(), true, 'next request can be accepted after suggestion pairing');
      assert.equal(await a.getByTestId('nearby-detect-decline').isEnabled(), true, 'next request can be declined after suggestion pairing');
      await a.getByTestId('nearby-detect-decline').click();
      await c.getByTestId('nearby-failure-card').waitFor({ state: 'visible' });
      await c.getByTestId('nearby-fail-code').click();
      await c.getByTestId('nearby-sheet').waitFor({ state: 'hidden' });
      await c.getByTestId('send-screen').waitFor({ state: 'visible', timeout: 20_000 });
      assert.equal(await c.getByRole('tab', { name: 'Code', exact: true }).getAttribute('aria-selected'), 'true', 'the code recovery action overrides the desktop QR preference');
      await c.getByTestId('pairing-code').waitFor({ state: 'visible', timeout: 20_000 });
      await c.waitForFunction(() => document.querySelector('[data-testid="pairing-code"]')?.textContent?.replace(/\D/g, '').length === 6);
      assert.deepEqual(errors, []);
      console.log(`PASS Nearby accept ${browser.browserType().name()} ${reducedMotion}: decline never joins; composers usable, two-way delivery, one inviter join; Settings Language focus in/back/select`);
    } finally {
      console.log(`Nearby join counts: ${JSON.stringify(joins)}`);
      await Promise.all(contexts.map(context => context.close()));
    }
  }
} finally {
  await browser.close();
}
