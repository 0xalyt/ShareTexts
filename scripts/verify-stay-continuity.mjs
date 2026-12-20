#!/usr/bin/env node
/**
 * verify-stay-continuity — Stay Connected must mean what it says.
 *
 * A room with Stay Connected enabled is not a stale handoff after ten quiet
 * minutes. Both devices may close their tabs, return much later, land back in
 * the room without a manual rejoin step, see their local history, and send in
 * both directions again. An ordinary room keeps the deliberate stale-offer
 * boundary: this test proves the exemption is specific to the explicit Stay
 * Connected promise.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-stay-continuity.mjs
 */
import { launchBrowser, gotoPage } from './lib.mjs';
import { pairDevices, sendMessage, waitForText } from './lib/flow.mjs';

const BASE = process.env.BASE_URL || process.env.URL || 'http://localhost:3010';
const results = [];
const errors = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

async function until(fn, timeoutMs = 20_000, every = 300) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, every));
  }
  return null;
}

const backdateStoredRoom = () => {
  const staleStamp = Date.now() - 11 * 60 * 1000;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i) || '';
    if (!key.startsWith('sharetext.session.v1') && !key.startsWith('sharetext.lastStayRoom.v1')) continue;
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      if (value && typeof value === 'object') {
        value.lastActiveAt = staleStamp;
        localStorage.setItem(key, JSON.stringify(value));
      }
    } catch { /* malformed foreign key */ }
  }
};

const dropMainSessionOnly = () => {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i) || '';
    if (key.startsWith('sharetext.session.v1')) localStorage.removeItem(key);
  }
};

async function device(browser, name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'en' });
  await context.addInitScript(deviceName => localStorage.setItem('sharetext.deviceName', deviceName), name);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
  return { context, page };
}

async function reopen(context, name) {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
  await page.addInitScript(backdateStoredRoom);
  await gotoPage(page, BASE, { waitUntil: 'domcontentloaded' });
  return page;
}

const browser = await launchBrowser();
try {
  const A = await device(browser, 'Stay Alpha');
  const B = await device(browser, 'Stay Beta');
  await pairDevices(A.page, B.page, BASE);
  const firstText = `stay history ${Date.now()}`;
  await sendMessage(A.page, firstText);
  out('stay continuity: the first message arrives before the tabs close', await waitForText(B.page, firstText, 20_000) !== null);

  await A.page.getByTestId('stay-connected-toggle').click();
  const enabledOnBoth = await until(async () => {
    const a = await A.page.getByTestId('stay-connected-toggle').getAttribute('aria-checked').catch(() => null);
    const b = await B.page.getByTestId('stay-connected-toggle').getAttribute('aria-checked').catch(() => null);
    return a === 'true' && b === 'true';
  }, 10_000);
  out('stay continuity: enabling the promise is echoed to both devices', !!enabledOnBoth);

  // Close as soon as the server-confirmed promise is visible. The pagehide
  // persistence flush is part of the continuity contract, not a race users
  // should have to avoid by waiting inside the product.
  await A.page.close();
  await B.page.close();
  // The browser harness shortens the server's disconnect grace to 3s and
  // passes 6.5s here, so the first return crosses the real eviction boundary:
  // both seats are gone upstream, not merely two sockets inside their grace.
  // Direct runs against a developer's default Worker skip the wait and still
  // cover the client continuity contract.
  const emptyWait = Number(process.env.STAY_TEST_EMPTY_WAIT_MS || 0);
  if (emptyWait > 0) await new Promise(resolve => setTimeout(resolve, emptyWait));

  // Return one device FIRST. This is the important continuity shape: the
  // room is completely empty upstream, one member comes back alone, and the
  // product must already be usable — not a dead connecting screen that only
  // becomes honest if the second device happens to return at the same moment.
  const A2 = await reopen(A.context, 'Stay Alpha return');
  const aComposer = await until(async () => (await A2.getByTestId('composer').count()) > 0, 25_000);
  out('stay continuity: one device can return to the empty room before the other', !!aComposer);
  const B2 = await reopen(B.context, 'Stay Beta return');
  const bComposer = await until(async () => (await B2.getByTestId('composer').count()) > 0, 25_000);
  out('stay continuity: a later visit restores the room without tapping Rejoin', !!aComposer && !!bComposer);
  out('stay continuity: the landing does not reduce the promise to a manual rejoin card',
    (await A2.getByTestId('stay-rejoin').count()) === 0 && (await B2.getByTestId('stay-rejoin').count()) === 0);
  out('stay continuity: history survives closing and returning', await waitForText(A2, firstText, 10_000) !== null && await waitForText(B2, firstText, 10_000) !== null);
  out('stay continuity: the restored room still carries the Stay Connected mark',
    (await A2.getByTestId('stay-badge').count()) > 0 && (await B2.getByTestId('stay-badge').count()) > 0);

  if (aComposer && bComposer) {
    const forward = `stay forward ${Date.now()}`;
    await sendMessage(A2, forward);
    out('stay continuity: sending works after both devices return', await waitForText(B2, forward, 25_000) !== null);
    const backward = `stay backward ${Date.now()}`;
    await sendMessage(B2, backward);
    out('stay continuity: either device can send after reconnection', await waitForText(A2, backward, 25_000) !== null);

    // Explicit Disconnect in a Stay Connected room:
    //  1) Device B disconnects cleanly to Landing and sees the Rejoin card.
    //  2) While Device B is offline, Device A sends BOTH a new text message
    //     AND a new file.
    //  3) Device B clicks Rejoin -> enters the room directly (zero flashes of
    //     receive-screen or connecting-panel), keeps history + Stay Connected
    //     badge, and automatically receives BOTH the offline text AND file.
    await B2.getByTestId('end-session').click();
    await B2.getByRole('dialog').getByRole('button', { name: /^disconnect$/i }).click();
    const bRejoinVisible = await until(async () => (await B2.getByTestId('stay-rejoin').count()) > 0, 15_000);
    out('stay continuity: explicit Disconnect returns cleanly to landing with Rejoin card', !!bRejoinVisible);

    // Wait briefly so Device A observes Device B's departure before async sends.
    await A2.waitForTimeout(800);
    const asyncText = `stay async offline ${Date.now()}`;
    await sendMessage(A2, asyncText);
    const asyncFileName = `stay-async-${Date.now()}.txt`;
    const fileInput = A2.locator('input[type="file"]').nth(3);
    await fileInput.setInputFiles({
      name: asyncFileName,
      mimeType: 'text/plain',
      buffer: Buffer.from(`async payload for ${asyncFileName}`, 'utf8'),
    });
    await A2.getByTestId('send').click();
    const aQueuedFile = await until(async () => (await A2.locator('body').innerText().catch(() => '')).includes(asyncFileName), 10_000);
    out('stay continuity: sending text + file while peer is offline succeeds locally', !!aQueuedFile);

    if (bRejoinVisible) {
      // Record every intermediate panel mounted during Rejoin to verify zero
      // multi-screen flashes (direct landing -> room transition).
      await B2.evaluate(() => {
        const seen = [];
        window.__stRejoinPanels = seen;
        const sample = () => {
          for (const id of ['receive-screen', 'send-screen', 'connecting-panel', 'composer']) {
            if (document.querySelector(`[data-testid="${id}"]`) && seen[seen.length - 1] !== id) seen.push(id);
          }
        };
        sample();
        const obs = new MutationObserver(sample);
        obs.observe(document.body, { childList: true, subtree: true });
        window.__stRejoinObs = obs;
      });
      await B2.getByTestId('stay-rejoin').click();
      const bRejoined = await until(async () => (await B2.getByTestId('composer').count()) > 0, 20_000);
      const rejoinPanels = await B2.evaluate(() => {
        window.__stRejoinObs?.disconnect();
        return window.__stRejoinPanels || [];
      });
      out('stay continuity: Rejoin enters room directly with zero intermediate screen flashes',
        !!bRejoined && !rejoinPanels.includes('receive-screen') && !rejoinPanels.includes('connecting-panel') && !rejoinPanels.includes('send-screen'),
        `panels=${JSON.stringify(rejoinPanels)}`);
      out('stay continuity: Rejoin preserves history and Stay Connected badge',
        await waitForText(B2, firstText, 10_000) !== null && (await B2.getByTestId('stay-badge').count()) > 0);
      out('stay continuity: offline text arrives automatically after peer rejoins',
        await waitForText(B2, asyncText, 25_000) !== null);
      // Accept file offer if consent prompt is shown on the returning peer.
      const acceptOffer = B2.getByRole('button', { name: /^accept$/i }).first();
      const fileAppeared = await until(async () => {
        if (await acceptOffer.isVisible().catch(() => false)) await acceptOffer.click().catch(() => {});
        const text = await B2.locator('body').innerText().catch(() => '');
        return text.includes(asyncFileName);
      }, 25_000);
      out('stay continuity: offline shared file arrives automatically after peer rejoins', !!fileAppeared);
    }
  }

  // Control pair: the stale gate still protects an ordinary room. The Stay
  // exemption must not silently turn every old room into an automatic reopen.
  const C = await device(browser, 'Plain Alpha');
  const D = await device(browser, 'Plain Beta');
  await pairDevices(C.page, D.page, BASE);
  await sendMessage(C.page, `plain history ${Date.now()}`);
  await C.page.waitForTimeout(1200);
  await C.page.close();
  await D.page.close();
  const C2 = await reopen(C.context, 'Plain Alpha return');
  const plainComposerAppeared = await until(async () => (await C2.getByTestId('composer').count()) > 0, 4_000);
  const plainChoice = await until(async () => (await C2.getByTestId('stale-resume').count()) > 0 || (await C2.getByTestId('stay-rejoin').count()) > 0, 8_000);
  out('stay continuity: an ordinary stale room still asks before resuming', !plainComposerAppeared && !!plainChoice);

  // Manual re-entry must preserve the server's truth. Rejoining an ordinary
  // room is a recovery path, not an invisible upgrade to Stay Connected;
  // otherwise every recovered room would later bypass the stale gate locally
  // while the server still expired it as ordinary.
  await C2.close();
  const C3 = await C.context.newPage();
  C3.on('pageerror', error => errors.push(`Plain Alpha manual rejoin: ${error.message}`));
  await C3.addInitScript(dropMainSessionOnly);
  await gotoPage(C3, BASE, { waitUntil: 'domcontentloaded' });
  const manualRejoin = await until(async () => (await C3.getByTestId('stay-rejoin').count()) > 0, 10_000);
  out('stay continuity: a room whose main session is gone still offers manual re-entry', !!manualRejoin);
  if (manualRejoin) {
    await C3.getByTestId('stay-rejoin').click();
    const rejoined = await until(async () => (await C3.getByTestId('composer').count()) > 0, 20_000);
    out('stay continuity: manual re-entry restores the room', !!rejoined);
    if (rejoined) {
      const storedTruth = await C3.evaluate(() => {
        const firstKey = Object.keys(localStorage).filter(key => key.startsWith('sharetext.session.v1')).sort()[0];
        return firstKey ? JSON.parse(localStorage.getItem(firstKey) || 'null')?.stayConnected : null;
      });
      out('stay continuity: ordinary manual re-entry does not masquerade as Stay Connected',
        storedTruth === false && (await C3.getByTestId('stay-badge').count()) === 0,
        `stored stayConnected=${storedTruth}, badges=${await C3.getByTestId('stay-badge').count()}`);
    }
  }

  out('stay continuity: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('stay continuity: flow completed without throwing', false, error.message.split('\n')[0]);
} finally {
  await browser.close();
}

const passed = results.filter(result => result.ok).length;
console.log(`\nverify-stay-continuity: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
