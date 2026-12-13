#!/usr/bin/env node
/**
 * verify-return-honesty — the dead-room gate, through the real screens.
 *
 * The contract under test:
 *   1. Clicking "Rejoin your room" on a room the server no longer holds must
 *      never swallow the tap: the card mutates into the honest answer (the
 *      room is gone) with a way forward, exactly where the user tapped.
 *   2. A room once declared dead is never offered again — not the rejoin
 *      card, not the stale-resume offer — because every definitive rejection
 *      buries both records.
 *   3. A failed "Resume handoff" tells the user (the expired disconnect
 *      toast) instead of silently re-offering the corpse.
 *   4. On a phone-sized viewport the resume/rejoin affordance is inside the
 *      first viewport — no scrolling required.
 *
 * Death is simulated honestly: the stored roomId is replaced by one the
 * server has never seen, which draws exactly the verdict an expired room
 * draws. The handoff record is removed outright in the rejoin scenario —
 * the real state a user reaches after the session record was consumed or
 * dismissed while the Stay Connected record lives on.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-return-honesty.mjs
 */
import { launchBrowser, gotoPage } from './lib.mjs';
import { pairDevices, sendMessage, waitForText } from './lib/flow.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
const SLOW = 240_000;
const DEAD_ROOM = '00000000-0000-4000-8000-000000000000';

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  return cond;
};

async function until(fn, timeoutMs = 30_000, every = 400) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, every));
  }
  return null;
}

/* Init scripts run before the app reads a byte of storage — no race with
   the boot. All corruption uses ONE fixed dead id: the same room in every
   record, dead everywhere, exactly like an expiry. */
const KILL_STAY_ONLY = () => {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i) || '';
      if (key === 'sharetext.session.v1' || key.startsWith('sharetext.session.v1:')) localStorage.removeItem(key);
    }
    const raw = localStorage.getItem('sharetext.lastStayRoom.v1');
    if (raw) {
      const v = JSON.parse(raw);
      if (v && v.roomId) {
        v.roomId = '00000000-0000-4000-8000-000000000000';
        localStorage.setItem('sharetext.lastStayRoom.v1', JSON.stringify(v));
      }
    }
  } catch { /* nothing stored */ }
};

const KILL_AND_BACKDATE = () => {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i) || '';
      const isSession = key === 'sharetext.session.v1' || key.startsWith('sharetext.session.v1:');
      const isStay = key === 'sharetext.lastStayRoom.v1';
      if (!isSession && !isStay) continue;
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      if (v && v.roomId) {
        v.roomId = '00000000-0000-4000-8000-000000000000';
        if (isSession && typeof v.lastActiveAt === 'number') v.lastActiveAt = Date.now() - 3 * 60 * 60 * 1000;
        localStorage.setItem(key, JSON.stringify(v));
      }
    }
  } catch { /* nothing stored */ }
};

/** A pair with real history, both tabs closed. The last-room credential is
 *  written for every seated room (not only Stay Connected ones), so plain
 *  pairing is all the setup a dead-room walk needs. */
async function stayPair(ctxA, ctxB) {
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  await pairDevices(A, B, BASE);
  const T = `honesty probe ${Date.now()}`;
  await sendMessage(A, T);
  await waitForText(B, T, 20_000);
  // The credential write is debounced behind the room's persist — give the
  // 300ms flush its moment before the tab dies, or the tab takes the write
  // with it and the next visit has nothing to be honest about.
  await A.waitForTimeout(1200);
  await A.close();
  await B.close();
  return T;
}

const errors = [];
try {
  const browser = await launchBrowser();
  const mkCtx = () => browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en' });
  const watch = (page, name) => {
    page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  };

  /* ── 1. the dead-room rejoin answers instead of vanishing ────────────── */
  const ctxA = await mkCtx();
  const ctxB = await mkCtx();
  for (const c of [ctxA, ctxB]) {
    c.setDefaultTimeout(60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  await stayPair(ctxA, ctxB);

  const R = await ctxA.newPage();
  watch(R, 'R');
  await R.addInitScript(KILL_STAY_ONLY);
  await gotoPage(R, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  const card = R.getByTestId('stay-rejoin');
  ok(await until(async () => card.isVisible().catch(() => false), 30_000), 'the stay-rejoin card is offered for the remembered room');

  // 2.1 — the offer must sit inside the first phone viewport, not past its edge.
  const box = await card.boundingBox().catch(() => null);
  ok(!!box && box.y + box.height <= 844, 'the rejoin offer is fully inside the first 390x844 viewport',
    box ? `y=${Math.round(box.y)} bottom=${Math.round(box.y + box.height)}` : 'no box');

  await card.click();
  ok(await until(async () => (await R.getByTestId('stay-gone').count()) === 1, 30_000), 'clicking rejoin on the dead room produces the honest gone answer, not silence');
  ok(await until(async () => (await R.locator('body').textContent()).includes('That room is gone'), 5_000), 'the answer says the room is gone in words');
  ok((await R.getByTestId('stay-gone-new').count()) === 1, 'the way forward is right there: start a new one');
  ok(await R.evaluate(() => localStorage.getItem('sharetext.lastStayRoom.v1') === null), 'the dead room record is buried — it cannot be re-offered');

  await R.getByTestId('stay-gone-new').click();
  ok(await until(async () => (await R.getByTestId('pairing-code').count()) > 0 || (await R.locator('[data-testid="composer"]').count()) > 0, 30_000),
    'the forward path really does start a fresh room');

  // A fresh visit must never offer the corpse again.
  const R2 = await ctxA.newPage();
  await gotoPage(R2, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await R2.waitForTimeout(4000);
  ok((await R2.getByTestId('stay-rejoin').count()) === 0, 'the next visit never re-offers the dead room');
  await ctxA.close().catch(() => {});
  await ctxB.close().catch(() => {});

  /* ── 2. a failed resume handoff buries the room and says so ──────────── */
  const ctxC = await mkCtx();
  const ctxD = await mkCtx();
  for (const c of [ctxC, ctxD]) {
    c.setDefaultTimeout(60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  await stayPair(ctxC, ctxD);

  const S = await ctxC.newPage();
  watch(S, 'S');
  await S.addInitScript(KILL_AND_BACKDATE);
  await gotoPage(S, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  const offer = S.getByTestId('stale-room-offer');
  ok(await until(async () => offer.isVisible().catch(() => false), 30_000), 'the stale dead room is behind the resume choice');

  const offerBox = await offer.boundingBox().catch(() => null);
  ok(!!offerBox && offerBox.y + offerBox.height <= 844, 'the resume offer is fully inside the first 390x844 viewport',
    offerBox ? `y=${Math.round(offerBox.y)} bottom=${Math.round(offerBox.y + offerBox.height)}` : 'no box');

  await S.getByTestId('stale-resume').click();
  ok(await until(async () => (await S.getByTestId('disconnect-toast').count()) === 1, 30_000), 'the failed handoff is answered in words, not swallowed');
  ok(await until(async () => (await S.locator('body').textContent()).match(/room has ended|ended|expired|no longer/i), 5_000), 'the answer is honest about the ending');
  ok(await S.evaluate(() => localStorage.getItem('sharetext.lastStayRoom.v1') === null), 'the failed resume buries the stay record too');

  const S2 = await ctxC.newPage();
  await gotoPage(S2, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await S2.waitForTimeout(4000);
  ok((await S2.getByTestId('stale-room-offer').count()) === 0, 'the stale offer never comes back for the dead room');
  ok((await S2.getByTestId('stay-rejoin').count()) === 0, 'and the rejoin card never comes back either');
  await ctxC.close().catch(() => {});
  await ctxD.close().catch(() => {});

  await browser.close();
} catch (err) {
  ok(false, 'the return-honesty walk ran to completion', String(err?.message ?? err).split('\n')[0]);
}

if (errors.length) {
  console.log(`\npageerrors:\n${errors.join('\n')}`);
}
console.log(`\n[verify-return-honesty] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
