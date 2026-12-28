// Nearby trust regression: a first manual pairing exchanges device keys; after
// presence tokens rotate, the SAME two devices must recognize those keys and
// connect automatically with no further tap. Rotating tokens alone must never
// be the trust root.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { launchBrowser } from './lib.mjs';

const base = process.env.BASE_URL || 'http://localhost:3311';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const browser = await launchBrowser();
const run = randomUUID().slice(0, 8);
const contexts = [];
const errors = [];
const joins = [0, 0];
const wires = [[], []];
const names = [`Trust A ${run}`, `Trust B ${run}`];

async function dump(page, index, label) {
  try {
    const state = await page.evaluate(() => {
      const visible = (name) => [...document.querySelectorAll(`[data-testid="${name}"]`)].some(el => el instanceof HTMLElement && el.offsetParent !== null);
      let recents = [];
      try {
        recents = (JSON.parse(localStorage.getItem('sharetext.recentDevices.v1') || '[]') || []).map(row => ({
          name: row.name, token: typeof row.token === 'string' ? row.token.slice(0, 8) : '', key: typeof row.trustKey === 'string' ? row.trustKey.slice(-8) : '',
        }));
      } catch {}
      return {
        url: location.href,
        visible: {
          homeNearby: visible('home-nearby'), composer: visible('composer'), overlay: visible('nearby-detect-overlay'),
          failure: visible('nearby-failure-card'), row: visible('nearby-device-row'), end: visible('end-session'),
          connecting: visible('connecting-panel'), send: visible('send-screen'), pairing: visible('pairing-code'),
          sheet: visible('nearby-sheet'),
        },
        body: document.body.innerText.slice(0, 500),
        auto: localStorage.getItem('sharetext.autoConnect.v1'),
        identity: !!localStorage.getItem('sharetext.nearbyIdentity.v1'),
        recents,
      };
    });
    console.log(`TRUSTDEBUG ${label} page${index}`, JSON.stringify(state));
  } catch (error) { console.log(`TRUSTDEBUG ${label} page${index} evaluate failed`, String(error)); }
  console.log(`TRUSTDEBUG ${label} wire${index}`, JSON.stringify(wires[index]));
}

async function leaveRoom(page) {
  const ends = page.getByTestId('end-session');
  const count = await ends.count();
  const confirm = page.getByTestId('confirm-sheet').getByRole('button', { name: 'Disconnect', exact: true });
  for (let i = 0; i < count; i++) {
    const end = ends.nth(i);
    if (!(await end.isVisible().catch(() => false))) continue;
    // This helper is leaving the room, not testing hit-target geometry. A DOM
    // click avoids the confirmation sheet appearing between Playwright's hit
    // check and mouse-up and then intercepting its own retry.
    await end.evaluate(button => button.click());
    try {
      await confirm.waitFor({ state: 'visible', timeout: 2_500 });
      await confirm.evaluate(button => button.click());
      return;
    } catch {
      // The first visible Disconnect can be the desktop rail while the room
      // header owns the live confirm sheet, or the reverse. Try the next one.
    }
  }
}

try {
  const pages = [];
  for (let index = 0; index < 2; index++) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    contexts.push(context);
    await context.route(/workers\.dev/, route => route.abort());
    await context.routeWebSocket(/workers\.dev/, route => route.close());
    await context.addInitScript(({ index, run }) => {
      localStorage.setItem('sharetext.deviceName', `Trust ${index === 0 ? 'A' : 'B'} ${run}`);
      sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000));
    }, { index, run });
    const page = await context.newPage();
    pages.push(page);
    page.on('pageerror', e => errors.push(e.message));
    page.on('websocket', ws => {
      assert(['localhost', '127.0.0.1'].includes(new URL(ws.url()).hostname));
      const remember = (direction) => ({ payload }) => {
        try {
          const frame = JSON.parse(payload);
          if (!/presence|join_with_link|create_room|close_room/.test(frame.event || '')) return;
          const data = frame.payload || frame.data || {};
          wires[index].push({
            direction,
            event: frame.event,
            nonce: typeof data.nonce === 'string' ? data.nonce.slice(0, 8) : undefined,
            from: typeof data.from === 'string' ? data.from.slice(0, 8) : undefined,
            to: typeof data.to === 'string' ? data.to.slice(0, 8) : undefined,
            deviceId: typeof data.deviceId === 'string' ? data.deviceId.slice(0, 8) : undefined,
            accepted: typeof data.accepted === 'boolean' ? data.accepted : undefined,
            trust: data.trust ? { automatic: data.trust.automatic, untrusted: data.trust.untrusted, proof: typeof data.trust.proof === 'string' } : undefined,
          });
          if (wires[index].length > 80) wires[index].shift();
          if (frame.event === 'join_with_link') joins[index]++;
        } catch {}
      };
      ws.on('framesent', remember('sent'));
      ws.on('framereceived', remember('recv'));
    });
    await page.goto(base);
    await page.getByTestId('home-nearby').click();
  }
  const [a, b] = pages;

  // First contact is deliberately manual: a human on the invitee side accepts.
  await a.getByTestId('nearby-device-row').filter({ hasText: names[1] }).click();
  await b.getByTestId('nearby-detect-overlay').waitFor({ state: 'visible', timeout: 10_000 });
  await b.getByTestId('nearby-detect-primary').click();
  try {
    for (const page of pages) {
      await page.getByTestId('composer').first().waitFor({ state: 'visible', timeout: 25_000 });
    }
  } catch (error) {
    await dump(a, 0, 'manual-accept-timeout');
    await dump(b, 1, 'manual-accept-timeout');
    throw error;
  }
  assert.deepEqual(joins, [1, 0], 'the first manual pairing uses exactly one inviter join');
  const manualJoins = [...joins];

  // End the room, rotate both presence ids, and only THEN enable Auto Connect.
  // Reloading after clearing the visibility session gives each device a fresh
  // rotating token while localStorage keeps the paired device keys.
  try {
    await leaveRoom(a);
    await leaveRoom(b);
    for (const page of pages) {
      await page.getByTestId('home-nearby').waitFor({ state: 'visible', timeout: 10_000 });
    }
  } catch (error) {
    await dump(a, 0, 'leave-after-manual');
    await dump(b, 1, 'leave-after-manual');
    throw error;
  }
  for (const page of pages) {
    await page.evaluate(() => {
      sessionStorage.removeItem('sharetext.presenceVisibleUntil.v1');
      sessionStorage.removeItem('sharetext.deviceId.v1');
      localStorage.setItem('sharetext.autoConnect.v1', '1');
    });
  }
  // Reload both before waiting: a trusted pair can reconnect as soon as the
  // first page is back, and requiring the landing Nearby button after that
  // treats a successful zero-tap as a failure.
  for (const page of pages) await page.reload();
  try {
    for (const page of pages) {
      await Promise.race([
        page.getByTestId('home-nearby').waitFor({ state: 'visible', timeout: 10_000 }),
        page.getByTestId('composer').first().waitFor({ state: 'visible', timeout: 10_000 }),
      ]);
    }
  } catch (error) {
    await dump(a, 0, 'zero-tap-reload');
    await dump(b, 1, 'zero-tap-reload');
    throw error;
  }

  // No clicks after this point: recognition plus both direction proofs must
  // complete the pairing by itself. Exactly one side may create/join the room.
  try {
    for (const page of pages) {
      await page.getByTestId('composer').first().waitFor({ state: 'visible', timeout: 25_000 });
    }
  } catch (error) {
    await dump(a, 0, 'zero-tap-timeout');
    await dump(b, 1, 'zero-tap-timeout');
    throw error;
  }
  const trustedJoins = joins.map((count, index) => count - manualJoins[index]);
  assert.equal(trustedJoins[0] + trustedJoins[1], 1, 'the trusted reconnect adds exactly one inviter join');
  assert.equal(trustedJoins.filter(Boolean).length, 1, 'only one side invites in the trusted reconnect');

  // Trust recovery is part of the pairing contract. Corrupt ONLY the larger
  // token side's signing identity while leaving its remembered peer keys in
  // place: recognition becomes deliberately asymmetric. The broken product
  // either waits forever behind the smaller-token election or strands the
  // accepting device in a room. Correct behavior is exact: the recognizing
  // side may try, the unverifiable automatic attempt dies before room entry,
  // and one manual retry re-anchors both keys.
  await leaveRoom(a);
  await leaveRoom(b);
  for (const page of pages) {
    await page.getByTestId('home-nearby').waitFor({ state: 'visible', timeout: 10_000 });
  }
  const trustedInviter = trustedJoins[0] === 1 ? 0 : 1;
  const rekeyedIndex = 1 - trustedInviter;
  const otherIndex = trustedInviter;
  const rekeyed = pages[rekeyedIndex];
  const other = pages[otherIndex];
  const beforeRecoveryJoins = [...joins];
  await rekeyed.evaluate(() => {
    localStorage.removeItem('sharetext.nearbyIdentity.v1');
  });
  await rekeyed.reload();
  await rekeyed.getByTestId('home-nearby').waitFor({ state: 'visible', timeout: 10_000 });
  const recoveryError = rekeyed.getByTestId('nearby-failure-card');
  try {
    await recoveryError.waitFor({ state: 'visible', timeout: 12_000 });
  } catch (error) {
    await dump(a, 0, 'recovery-timeout');
    await dump(b, 1, 'recovery-timeout');
    throw error;
  }
  const recoveryCopy = (await recoveryError.textContent()) || '';
  if (!/couldn't prove|recognize/.test(recoveryCopy)) {
    await dump(a, 0, 'recovery-copy');
    await dump(b, 1, 'recovery-copy');
  }
  assert.match(recoveryCopy, /couldn't prove|recognize/, 'the recovery copy must warn that proof failed and manual recognition is the trust decision');
  assert.equal(await other.getByTestId('nearby-detect-overlay').count(), 0, 'an unverifiable automatic invitation must not surface as an ordinary consent prompt');
  for (const page of pages) {
    assert.equal(await page.locator('[data-testid="composer"]').count(), 0, 'an unverifiable automatic invitation must not enter or strand a room');
  }

  await rekeyed.getByTestId('nearby-fail-retry').click();
  await other.getByTestId('nearby-detect-overlay').waitFor({ state: 'visible', timeout: 10_000 });
  await other.getByTestId('nearby-detect-primary').click();
  for (const page of pages) {
    await page.getByTestId('composer').first().waitFor({ state: 'visible', timeout: 25_000 });
  }
  const recoveryJoins = joins.map((count, index) => count - beforeRecoveryJoins[index]);
  assert.equal(recoveryJoins[rekeyedIndex], 1, 'the manual recovery inviter joins exactly one room');
  assert.equal(recoveryJoins[otherIndex], 0, 'the manual recovery invitee only creates its room');

  // The manual approval must have re-anchored the replacement key. Rotate
  // presence ids once more: no further manual decision should be necessary.
  await leaveRoom(a);
  await leaveRoom(b);
  const beforeRejoined = [...joins];
  for (const page of pages) {
    await page.getByTestId('home-nearby').waitFor({ state: 'visible', timeout: 10_000 });
    await page.evaluate(() => {
      sessionStorage.removeItem('sharetext.presenceVisibleUntil.v1');
      sessionStorage.removeItem('sharetext.deviceId.v1');
      localStorage.setItem('sharetext.autoConnect.v1', '1');
    });
  }
  for (const page of pages) await page.reload();
  try {
    for (const page of pages) {
      await Promise.race([
        page.getByTestId('home-nearby').waitFor({ state: 'visible', timeout: 10_000 }),
        page.getByTestId('composer').first().waitFor({ state: 'visible', timeout: 10_000 }),
      ]);
    }
  } catch (error) {
    await dump(a, 0, 'rejoin-reload');
    await dump(b, 1, 'rejoin-reload');
    throw error;
  }
  for (const page of pages) {
    await page.getByTestId('composer').first().waitFor({ state: 'visible', timeout: 25_000 });
  }
  const rejoined = joins.map((count, index) => count - beforeRejoined[index]);
  assert.equal(rejoined[0] + rejoined[1], 1, 'the recovered trusted pair reconnects with exactly one inviter join');
  assert.deepEqual(errors, []);
  console.log(`PASS Nearby trust: manual pairing, rotating-token zero-tap reconnect, key-recovery reconnect joins=${JSON.stringify(joins)}`);
} finally {
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
}
