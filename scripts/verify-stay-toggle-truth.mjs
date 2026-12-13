#!/usr/bin/env node
/**
 * verify-stay-toggle-truth — the Stay Connected switch is a promise, not a
 * hopeful pixel. When the room command never reaches the service, the switch
 * must come back to OFF and say the change failed instead of persisting a
 * promise the server never accepted.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-stay-toggle-truth.mjs
 */
import { launchBrowser } from './lib.mjs';
import { pairDevices } from './lib/flow.mjs';

const BASE = process.env.BASE_URL || process.env.URL || 'http://localhost:3010';
const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

async function until(fn, timeoutMs = 10_000, every = 250) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, every));
  }
  return null;
}

const browser = await launchBrowser();
const errors = [];
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'en' });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'en' });

  // Drop only the Stay Connected command after it leaves the page. Pairing,
  // WebRTC signaling and every other room frame continue normally, so the
  // failure is exactly the one under test: the service never accepts the promise.
  await ctxA.routeWebSocket(url => url.searchParams.has('room'), socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      let drop = false;
      try { drop = JSON.parse(String(raw)).event === 'stay_connected_enable'; } catch { /* binary/foreign frame */ }
      if (!drop) server.send(raw);
    });
    server.onMessage(raw => socket.send(raw));
  });

  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  for (const [tag, page] of [['A', A], ['B', B]]) page.on('pageerror', error => errors.push(`${tag}: ${error.message}`));
  await pairDevices(A, B, BASE);

  await A.getByTestId('stay-connected-toggle').click();
  const failureShown = await until(async () => {
    const checked = await A.getByTestId('stay-connected-toggle').getAttribute('aria-checked').catch(() => null);
    const errorVisible = await A.getByTestId('stay-error').isVisible().catch(() => false);
    return checked === 'false' && errorVisible;
  }, 9_000);
  out('stay toggle: a command the service never receives falls back honestly', !!failureShown,
    `checked=${await A.getByTestId('stay-connected-toggle').getAttribute('aria-checked').catch(() => 'missing')}`);
  out('stay toggle: no phantom Stay Connected badge appears', (await A.getByTestId('stay-badge').count()) === 0);

  // The other device can still make the promise. Its server echo is newer
  // truth than A's earlier local failure, so the failure copy must clear
  // instead of contradicting the confirmed ON switch.
  await B.getByTestId('stay-connected-toggle').click();
  const echoHealsFailure = await until(async () => {
    const checked = await A.getByTestId('stay-connected-toggle').getAttribute('aria-checked').catch(() => null);
    const errorVisible = await A.getByTestId('stay-error').isVisible().catch(() => false);
    return checked === 'true' && !errorVisible;
  }, 9_000);
  out('stay toggle: a server echo clears an earlier local failure', !!echoHealsFailure,
    `checked=${await A.getByTestId('stay-connected-toggle').getAttribute('aria-checked').catch(() => 'missing')} error=${await A.getByTestId('stay-error').isVisible().catch(() => 'missing')}`);
  out('stay toggle: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  out('stay toggle: flow completed without throwing', false, error.message.split('\n')[0]);
} finally {
  await browser.close();
}

const passed = results.filter(result => result.ok).length;
console.log(`\nverify-stay-toggle-truth: ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
