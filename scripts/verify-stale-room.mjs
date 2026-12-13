#!/usr/bin/env node
/**
 * verify-stale-room — the re-entry gate, through the real screens.
 *
 * The contract under test:
 *   1. A reload of a LIVE room restores seamlessly — no offer, no flash of
 *      yesterday, the chat is simply there.
 *   2. A fresh visit hours after the room died must NOT drop into the old
 *      chat: the landing shows the stale-room offer with "Resume handoff"
 *      and "Start new" side by side.
 *   3. "Resume handoff" re-enters the room with its history.
 *   4. "Start new" lets the old credential go — no card, no resurrection.
 *
 * Staleness is simulated honestly: the stored session's heartbeat stamp is
 * backdated in an init script BEFORE the app boots, which is exactly the
 * record hours of disconnection would have left behind.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-stale-room.mjs
 */
import { launchBrowser, gotoPage } from './lib.mjs';
import { pairDevices, sendMessage, waitForText } from './lib/flow.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
const SLOW = 240_000;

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

/** Init script: age the stored session's heartbeat by three hours before the
 *  app reads it — the exact record a room abandoned hours ago would carry. */
const BACKDATE = () => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (key !== 'sharetext.session.v1' && !key.startsWith('sharetext.session.v1:')) continue;
      const parsed = JSON.parse(localStorage.getItem(key) || 'null');
      if (parsed && parsed.roomId) {
        parsed.lastActiveAt = Date.now() - 3 * 60 * 60 * 1000;
        localStorage.setItem(key, JSON.stringify(parsed));
      }
    }
  } catch { /* nothing stored */ }
};

try {
  const browser = await launchBrowser();
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en' });
  const ctxD = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en' });
  for (const c of [ctxC, ctxD]) {
    c.setDefaultTimeout(60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  const C = await ctxC.newPage();
  const D = await ctxD.newPage();
  await pairDevices(C, D, BASE);

  // A live room with real history.
  const R1 = `stale probe ${Date.now()}`;
  await sendMessage(C, R1);
  await waitForText(D, R1, 20_000);

  /* ── 1. a quick reload of the live room is seamless ───────────────────── */
  await gotoPage(C, BASE, { waitUntil: 'domcontentloaded' });
  // The offer must never appear — not even for a beat. The composer returning
  // is the seamless-restore witness; the absence check runs AFTER it so a
  // late flash cannot hide behind timing.
  ok(await until(async () => (await C.getByTestId('composer').count()) > 0, 30_000), 'a reload of a live room lands back in the chat');
  ok((await C.getByTestId('stale-room-offer').count()) === 0, 'a live reload never shows the stale-room offer');
  ok(await until(async () => await C.locator('[data-transfer-message], [data-testid="composer"]').first().count() > 0 && (await C.locator('body').textContent()).includes(R1), 10_000), 'the reloaded room still holds its history');

  /* ── 2. hours later, a fresh visit shows the choice ───────────────────── */
  // C leaves (the tab closes); D stays in the room so the resume has a live
  // peer to meet. The next "visit" is a brand-new page in the same profile —
  // same localStorage, exactly what a returning user carries.
  await C.close();
  const C2 = await ctxC.newPage();
  await C2.addInitScript(BACKDATE);
  await gotoPage(C2, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await C2.getByTestId('stale-room-offer').count()) === 1, 30_000), 'hours later, the stale room is behind the resume choice');
  ok(await C2.getByTestId('stale-resume').isVisible().catch(() => false), '"Resume handoff" is present');
  ok(await C2.getByTestId('stale-start-new').isVisible().catch(() => false), '"Start new" is equally available');
  ok((await C2.getByTestId('composer').count()) === 0, 'the visit is NOT dropped into the old chat');

  /* ── 3. resume handoff re-enters with history ─────────────────────────── */
  await C2.getByTestId('stale-resume').click();
  ok(await until(async () => (await C2.getByTestId('composer').count()) > 0, 30_000), 'resume handoff re-enters the room');
  ok(await until(async () => (await C2.locator('body').textContent()).includes(R1), 10_000), 'and the room still holds its history');

  /* ── 4. start new lets the old room go ────────────────────────────────── */
  // Back into staleness: close, backdate, revisit — then choose Start new.
  await C2.close();
  const C3 = await ctxC.newPage();
  await C3.addInitScript(BACKDATE);
  await gotoPage(C3, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await C3.getByTestId('stale-room-offer').count()) === 1, 30_000), 'the offer returns while the credential is still stale');
  await C3.getByTestId('stale-start-new').click();
  ok(await until(async () => (await C3.getByTestId('stale-room-offer').count()) === 0, 5_000), 'start new dismisses the offer');
  ok(await C3.evaluate(() => localStorage.getItem('sharetext.session.v1') === null), 'and the old credential is gone');
  // One more visit must be a plain landing — nothing may resurrect the room.
  const C4 = await ctxC.newPage();
  await gotoPage(C4, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await C4.getByTestId('home-send').waitFor({ timeout: SLOW });
  ok((await C4.getByTestId('stale-room-offer').count()) === 0, 'the next visit is a clean landing');

  await browser.close();
} catch (err) {
  ok(false, 'the stale-room walk ran to completion', String(err?.message ?? err).split('\n')[0]);
}

console.log(`\n[verify-stale-room] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
