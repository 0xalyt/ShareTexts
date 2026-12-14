import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from './lib.mjs';

const base = process.env.BASE_URL || 'http://localhost:3311';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const browser = await launchBrowser();
const contexts = [];
const errors = [];
try {
  const run = randomUUID().slice(0, 8);
  const makeContext = async (label) => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    contexts.push(context);
    await context.route(/workers\.dev/, route => route.abort());
    await context.routeWebSocket(/workers\.dev/, route => route.close());
    await context.addInitScript(({ label, run }) => {
      if (location.protocol !== 'http:') return;
      localStorage.setItem('sharetext.deviceName', `${label} ${run}`);
    }, { label, run });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    return { context, page };
  };

  const a = await makeContext('Cancel sender');
  const b = await makeContext('Cancel receiver');
  await Promise.all([a.page.goto(base), b.page.goto(base)]);

  const row = a.page.getByTestId('nearby-device-row').filter({ hasText: `Cancel receiver ${run}` });
  await row.waitFor({ state: 'visible', timeout: 10_000 });
  await row.click();
  const incoming = b.page.getByTestId('nearby-detect-overlay');
  await incoming.waitFor({ state: 'visible', timeout: 10_000 });

  const cancel = a.page.getByTestId('nearby-cancel-invite');
  await cancel.waitFor({ state: 'visible', timeout: 3000 });
  await cancel.click();

  await incoming.waitFor({ state: 'hidden', timeout: 5000 });
  await a.page.getByTestId('nearby-card-connect').filter({ hasText: 'Connect' }).waitFor({ state: 'visible', timeout: 5000 });
  await delay(400);
  assert.equal(await a.page.getByTestId('nearby-failure-card').count(), 0, 'a cancelled request is not a decline or failure');
  assert.equal(await a.page.locator('[data-testid="composer"]').count(), 0, 'the inviter must not enter a room after cancellation wins');
  assert.equal(await b.page.locator('[data-testid="composer"]').count(), 0, 'the invitee must not enter a room after cancellation wins');
  assert.deepEqual(errors, []);
  console.log('PASS Nearby cancel: the sender can withdraw a pending request; both sides stay roomless and unblocked');
} finally {
  await Promise.all(contexts.map(context => context.close().catch(() => {})));
  await browser.close();
}
