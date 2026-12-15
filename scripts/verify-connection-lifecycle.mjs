#!/usr/bin/env node
/**
 * verify-connection-lifecycle — proves the canonical room connection states
 * with real browsers, real signaling and real WebRTC links.
 *
 * Covered user-visible truth:
 *   idle → waiting for a first join → live
 *   live → temporarily away → active reconnecting → live, with queued text
 *   multi-device presence without a warm direct link
 *   one device's loss not collapsing a room another device keeps live
 *   refresh restoration → terminal offline after the peer is confirmed gone
 *
 * BASE_URL=http://localhost:3010 node scripts/verify-connection-lifecycle.mjs
 */
import assert from 'node:assert/strict';
import { launchBrowser, gotoPage, readLiveCode, sleep } from './lib.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
const browser = await launchBrowser();
const failures = [];
const pass = name => console.log(`  ✓ ${name}`);
const fail = (name, error) => {
  failures.push(`${name} — ${error?.message || error}`);
  console.error(`  ✗ ${name} — ${error?.message || error}`);
};

const until = async (fn, timeout, label, interval = 100) => {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { last = error; }
    await sleep(interval);
  }
  throw new Error(`${label} timed out${last ? ` (${last.message})` : ''}`);
};

const model = async page => page.evaluate(() => window.__sharetextDebug?.roomConnection?.() ?? null);
const state = async page => (await model(page))?.state;
const waitState = (page, wanted, timeout = 15000, label = wanted) =>
  until(async () => (await state(page)) === wanted, timeout, `state ${label}`);

const peers = async page => page.evaluate(() =>
  (window.__sharetextDebug?.peers?.() ?? []).map(p => ({ id: p.id, self: p.isSelf, link: p.link, everConnected: p.everConnected === true, name: p.name }))
);

async function openDevice(viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, locale: 'en', reducedMotion: 'reduce' });
  await context.addInitScript(() => localStorage.setItem('sharetext.locale', 'en'));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await gotoPage(page, BASE, { waitUntil: 'domcontentloaded' });
  return { context, page };
}

async function joinWithCode(page, code) {
  await page.getByRole('button', { name: /^receive$/i }).first().click();
  await page.getByTestId('join-code-input').click();
  await page.keyboard.type(code, { delay: 20 });
}

async function currentCode(page) {
  return page.evaluate(async () => {
    const session = window.__sharetextDebug?.session?.();
    if (!session?.secret) throw new Error('room secret unavailable');
    const totp = await import('/src/lib/totp.ts');
    const types = await import('/src/types.ts');
    const seed = types.pairingSeedFor(session);
    if (!seed) throw new Error('pairing seed unavailable — v2 non-creators hold none');
    return totp.generateTOTP(seed, session.createdAt);
  });
}

async function closeDataChannel(page) {
  // Whichever manager owns the live link (classic in a plain pair, pcm in a
  // mesh episode) is a race the test must not guess: close every open channel.
  const closed = await page.evaluate(() => {
    const dbg = window.__sharetextDebug;
    let count = 0;
    const classic = dbg?.peerManager?.()?.getDataChannel?.();
    if (classic?.readyState === 'open') { classic.close(); count++; }
    for (const pid of dbg?.pcmLinks?.() ?? []) {
      const channel = dbg.pcmPeer?.(pid)?.getDataChannel?.();
      if (channel?.readyState === 'open') { channel.close(); count++; }
    }
    return count;
  });
  if (!closed) throw new Error('live data channel unavailable');
}

async function expectModelTransition(name, page, wanted, timeout = 15000) {
  try {
    await waitState(page, wanted, timeout);
    pass(name);
  } catch (error) { fail(name, error); }
}

const contexts = [];
try {
  const A = await openDevice();
  const B = await openDevice();
  contexts.push(A.context, B.context);
  const a = A.page;
  const b = B.page;

  assert.equal(await state(a), 'idle', 'fresh browser starts idle');
  pass('idle is explicit before any room exists');

  await a.getByRole('button', { name: /^send$/i }).first().click();
  await expectModelTransition('a room nobody joined waits for the first device', a, 'waiting-first-join');
  const firstCode = await readLiveCode(a);
  await joinWithCode(b, firstCode);

  await expectModelTransition('the first open data channel is live on the creator', a, 'live', 25000);
  await expectModelTransition('the first open data channel is live on the joiner', b, 'live', 25000);
  await a.getByTestId('composer').waitFor({ timeout: 15000 });
  await b.getByTestId('composer').waitFor({ timeout: 15000 });
  try {
    assert.equal((await a.getByTestId('room-device-count').innerText()).trim(), 'Connected');
    assert.equal(await a.getByTestId('disconnect-banner').count(), 0);
    pass('live room header uses the canonical connected state without alarm');
  } catch (error) { fail('live room header uses the canonical connected state without alarm', error); }

  // Drop only the WebRTC channel. The room seat remains occupied: this is a
  // recoverable absence inside the grace window, not a terminal departure.
  //
  // OBSERVATION TRUTH: loopback self-healing collapses the away window to a
  // few hundred milliseconds (measured 0.3–1.5 s across runs). Playwright
  // roundtrips cannot reliably sample inside that window, so the away arc is
  // recorded IN THE PAGE at 25 ms and validated retroactively. Every
  // assertion is the same as before — only the observation is honest about
  // how fast a healthy recovery actually is.
  const composer = a.getByTestId('composer');
  const composerBefore = await composer.boundingBox();
  await a.evaluate(() => {
    const obs = [];
    window.__awayObs = obs;
    const t0 = performance.now();
    const sample = () => {
      const m = window.__sharetextDebug?.roomConnection?.() ?? {};
      const hintEl = document.querySelector('[data-testid="composer-connection-hint"]');
      const header = document.querySelector('[data-testid="room-device-count"]');
      const composerEl = document.querySelector('[data-testid="composer"]');
      const rect = composerEl?.getBoundingClientRect();
      const beat = {
        t: Math.round(performance.now() - t0),
        state: m.state ?? null,
        q: m.queueDepth ?? 0,
        hint: hintEl ? hintEl.textContent : null,
        header: header ? header.textContent.trim() : null,
        banner: document.querySelectorAll('[data-testid="disconnect-banner"]').length,
        dis: composerEl ? composerEl.disabled : null,
        cy: rect ? Math.round(rect.y) : null,
        ch: rect ? Math.round(rect.height) : null,
      };
      const last = obs[obs.length - 1];
      const unchanged = last && last.state === beat.state && last.q === beat.q && last.hint === beat.hint &&
        last.header === beat.header && last.banner === beat.banner && last.dis === beat.dis && last.cy === beat.cy && last.ch === beat.ch;
      if (!unchanged) obs.push(beat);
    };
    window.__awayObsTimer = setInterval(sample, 25);
    sample();
  });
  await closeDataChannel(a);
  await expectModelTransition('a dropped previously-live link becomes calm away state', a, 'away-returning');
  // Queue writing immediately: each roundtrip spent asserting first is time
  // the loopback self-heal uses to skip the narrative this gate exists to
  // prove. The fill succeeding is itself evidence the composer accepted input.
  const queuedText = `queued while away ${Date.now()}`;
  await composer.fill(queuedText);
  await composer.press('Enter');
  // Hold the peer's network offline for a beat so loopback ICE cannot skip
  // the active-repair state faster than a person (or the gate) can perceive it,
  // and fire the explicit repair while the room is still away — a live room
  // has nothing to repair and the reconnecting evidence would never exist.
  await b.context().setOffline(true);
  await sleep(600);
  await a.evaluate(() => { void window.__sharetextDebug?.requestReconnect?.(); });
  try {
    await until(async () => {
      const obs = await a.evaluate(() => window.__awayObs ?? []);
      return obs.some(s => s.state === 'reconnecting');
    }, 8000, 'active reconnecting');
    pass('active reconnecting is distinct from the calm away state');
  } catch (error) { fail('active reconnecting is distinct from the calm away state', error); }
  await b.context().setOffline(false);
  try {
    await waitState(a, 'live', 25000, 'live after network repair');
    pass('reconnecting recovers to live');
  } catch (error) { fail('reconnecting recovers to live', error); }
  try {
    const obs = await a.evaluate(() => {
      clearInterval(window.__awayObsTimer);
      return window.__awayObs ?? [];
    });
    const awayBeats = obs.filter(s => s.state === 'away-returning');
    assert.ok(awayBeats.length > 0, 'no away beat recorded');
    const calm = awayBeats.find(s => s.header === 'Away for a moment' && s.banner === 0);
    assert.ok(calm, `away never rendered calm+textual without the terminal banner: ${JSON.stringify(awayBeats.slice(0, 6))}`);
    const geo = awayBeats.find(s => s.cy !== null);
    assert.ok(composerBefore && geo, 'composer geometry exists');
    assert.ok(Math.abs(composerBefore.y - geo.cy) <= 1 && Math.abs(composerBefore.height - geo.ch) <= 1,
      `composer moved from y=${composerBefore?.y}/h=${composerBefore?.height} to y=${geo?.cy}/h=${geo?.ch}`);
    assert.ok(awayBeats.every(s => s.dis === false), 'composer must stay enabled through every away beat');
    pass('away state stays calm, textual in reduced motion, and layout-stable');
  } catch (error) { fail('away state stays calm, textual in reduced motion, and layout-stable', error); }
  try {
    const obs = await a.evaluate(() => window.__awayObs ?? []);
    const queued = obs.find(s => s.q >= 1 && s.hint && /will send when/i.test(s.hint));
    assert.ok(queued, `no recorded beat queues the item with return-delivery copy: ${JSON.stringify(obs.filter(s => s.q >= 1 || s.hint).slice(0, 8))}`);
    pass('writing while away is intentionally queued with explanatory copy');
  } catch (error) { fail('writing while away is intentionally queued with explanatory copy', error); }
  try {
    await b.getByText(queuedText, { exact: true }).waitFor({ timeout: 10000 });
    await until(async () => ((await model(a))?.queueDepth ?? 1) === 0, 8000, 'queue flush');
    pass('the queued message flushed after return without being falsely delivered');
  } catch (error) { fail('the queued message flushed after return without being falsely delivered', error); }

  // Add a third device. Membership is visible before any direct link is
  // needed: present is truthful and must not become fake "connecting" work.
  const C = await openDevice();
  contexts.push(C.context);
  const c = C.page;
  await joinWithCode(c, await currentCode(a));
  try {
    await until(async () => (await peers(a)).filter(p => !p.self).length >= 2, 15000, 'three-member roster on creator');
    const rows = await peers(a);
    assert.ok(rows.some(p => !p.self && p.link === 'connected'), 'existing live device remains live');
    assert.ok(rows.some(p => !p.self && p.link === 'none'), `expected a present/no-link row, got ${JSON.stringify(rows)}`);
    pass('multi-device membership can be present without masquerading as a direct link');
  } catch (error) { fail('multi-device membership can be present without masquerading as a direct link', error); }
  try {
    await a.locator('[data-testid="recipient-row"] button').first().click();
    await a.getByText('In the room', { exact: true }).waitFor({ timeout: 5000 });
    pass('device picker exposes the present state in plain language');
    await a.keyboard.press('Escape').catch(() => {});
  } catch (error) { fail('device picker exposes the present state in plain language', error); }

  // A departed third device must not make the whole room terminal while the
  // original peer is still usable. Reloading the creator is also the real
  // refresh-restoration path: the server evicts only the truly stale seat.
  await C.context.close().catch(() => {});
  await sleep(1500); // let the room socket close become server-visible
  await a.reload({ waitUntil: 'domcontentloaded' });
  try {
    await waitState(a, 'live', 30000, 'live after refresh with one remaining peer');
    assert.equal(await a.getByTestId('disconnect-banner').count(), 0);
    pass('one device loss stays scoped while another destination is live');
  } catch (error) { fail('one device loss stays scoped while another destination is live', error); }

  // Now the only remaining peer disappears. Closing the PAGE first fires a
  // real pagehide (the intentional-goodbye path) before the context teardown;
  // the grace expiry then confirms the departure server-side. The refresh/
  // resume handshake must never resurrect the dead seat as a live link.
  await b.close().catch(() => {});
  await B.context.close().catch(() => {});
  await sleep(1500); // let the peer's socket close become server-visible
  await a.reload({ waitUntil: 'domcontentloaded' });
  try {
    await waitState(a, 'offline-terminal', 30000, 'offline-terminal after confirmed departure');
    pass('confirmed peer departure becomes terminal offline after restoration');
  } catch (error) {
    const debug = await a.evaluate(() => ({
      model: window.__sharetextDebug?.roomConnection?.() ?? null,
      session: window.__sharetextDebug?.session?.() ? {
        partnerConnected: window.__sharetextDebug.session().partnerConnected,
        connectionType: window.__sharetextDebug.session().connectionType,
        peerEverJoined: window.__sharetextDebug.session().peerEverJoined,
        linkEverConnected: window.__sharetextDebug.session().linkEverConnected,
        peers: window.__sharetextDebug.session().peers,
      } : null,
    })).catch(() => null);
    fail('confirmed peer departure becomes terminal offline after restoration', `${error instanceof Error ? error.message : String(error)} | debug: ${JSON.stringify(debug)}`);
  }
  try {
    assert.equal((await a.getByTestId('room-device-count').innerText()).trim(), 'Offline');
    await a.getByTestId('disconnect-banner').waitFor({ timeout: 5000 });
    const bannerClass = await a.getByTestId('disconnect-banner').getAttribute('class');
    assert.ok(bannerClass?.includes('text-status-warning'), `terminal banner is not warning-toned: ${bannerClass}`);
    assert.equal(await a.getByTestId('composer').isDisabled(), false, 'a known destination still accepts intentional queued writing');
    pass('terminal offline is visually distinct and keeps queueing honest');
  } catch (error) { fail('terminal offline is visually distinct and keeps queueing honest', error); }

  await A.context.close().catch(() => {});
} catch (error) {
  fail('lifecycle orchestration', error);
} finally {
  await Promise.all(contexts.map(context => context.close().catch(() => {})));
  await browser.close().catch(() => {});
}

if (failures.length) {
  console.error(`\n[verify-connection-lifecycle] ${failures.length} failure(s):`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log('\n[verify-connection-lifecycle] GREEN');
