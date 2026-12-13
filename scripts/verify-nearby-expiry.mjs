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
      sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000));
    }, { label, run });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    return { context, page };
  };

  const a = await makeContext('Expiry sender');
  const b = await makeContext('Expiry receiver');

  // The local Worker is running with the same bounded protocol but a real,
  // honestly time-compressed invitation TTL (see verify-browser.mjs). Keep the
  // rest of the wire protocol untouched, except for one deliberate corruption
  // below: it forces a definite server refusal so the browser must prove that
  // an acknowledged failure cannot strand the room it just created.
  let corruptAcceptNonce = true;
  await b.context.routeWebSocket(/\/lobby/, route => {
    const server = route.connectToServer();
    route.onMessage(message => {
      if (typeof message === 'string') {
        try {
          const parsed = JSON.parse(message);
          if (corruptAcceptNonce && parsed?.event === 'presence_invite_result' && parsed.payload?.accepted === true) {
            corruptAcceptNonce = false;
            parsed.payload = { ...parsed.payload, nonce: '0'.repeat(32) };
            message = JSON.stringify(parsed);
          }
        } catch { /* malformed frames pass through */ }
      }
      server.send(message);
    });
    server.onMessage(message => route.send(message));
  });

  await Promise.all([a.page.goto(base), b.page.goto(base)]);
  const row = a.page.getByTestId('nearby-device-row').filter({ hasText: `Expiry receiver ${run}` });
  await row.waitFor({ state: 'visible', timeout: 10_000 });
  await row.click();
  const incoming = b.page.getByTestId('nearby-detect-overlay');
  await incoming.waitFor({ state: 'visible', timeout: 10_000 });
  const expiryText = b.page.getByTestId('nearby-invite-expiry');
  await expiryText.waitFor({ state: 'visible', timeout: 2000 });
  const describedBy = (await incoming.getAttribute('aria-describedby'))?.split(/\s+/) || [];
  assert.ok(describedBy.includes(await expiryText.getAttribute('id')), 'the dialog description must include the closing window');
  await incoming.waitFor({ state: 'hidden', timeout: 5000 });
  await a.page.getByTestId('nearby-failure-card').waitFor({ state: 'visible', timeout: 10_000 });

  // Retry the same pairing, accept it, then corrupt the acceptance in flight.
  // The server answers with a definite refusal. That is exactly the case that
  // used to leave the invitee alone in a newly created room: the client must
  // consume the acknowledgement, close the room, and put recovery at the row.
  await a.page.getByTestId('nearby-fail-retry').click();
  await incoming.waitFor({ state: 'visible', timeout: 10_000 });
  await b.page.getByTestId('nearby-detect-primary').click();
  await b.page.getByTestId('nearby-failure-card').waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await b.page.locator('[data-testid="composer"]').count(), 0, 'a rejected acceptance must not leave the invitee inside a room');
  const remembered = await b.page.evaluate(() => localStorage.getItem('sharetext.recentDevices.v1') || '');
  assert.equal(remembered.includes('Expiry sender'), false, 'a rejected acceptance is not a successful pairing memory');
  await a.page.getByTestId('nearby-failure-card').waitFor({ state: 'visible', timeout: 12_000 });
  assert.equal(await a.page.locator('[data-testid="composer"]').count(), 0, 'the inviter must recover outside a room too');
  await delay(300);
  assert.deepEqual(errors, []);
  console.log('PASS Nearby expiry: requests close on time, release the sender, and rejected acceptances strand no room');
} finally {
  await Promise.all(contexts.map(context => context.close().catch(() => {})));
  await browser.close();
}
