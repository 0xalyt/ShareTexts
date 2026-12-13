#!/usr/bin/env node
/**
 * verify-hop-waiting — the wait for a link confirmation, through the real
 * screens. The contract under test:
 *
 *   1. The wait is honest about itself: a live countdown whose numbers
 *      really fall, because the poll really does stop when they reach zero.
 *   2. Leaving the wait is a visible choice — a button in the wait itself,
 *      not a guess at what closing the sheet might mean.
 *   3. Closing the sheet abandons nothing: reopening it (or reloading the
 *      whole page) shows the same wait with the same four emoji, because the
 *      mailbox still holds the request whether or not anyone is watching.
 *   4. "Stop waiting" ends it for real: the remembered wait is forgotten and
 *      the request is taken back from the mailbox, so the inviter who still
 *      tries to confirm is told the truth instead of linking a ghost.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-hop-waiting.mjs
 */
import { launchBrowser, resolveEngine, gotoPage } from './lib.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
const SLOW = 240_000;

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  return cond;
};
const sink = [];
const watch = (page, name) => {
  page.on('console', (m) => {
    if (m.type() === 'error') sink.push(`[${name}] ${m.text()}`);
  });
  page.on('pageerror', (e) => sink.push(`[${name}] pageerror ${e.message}`));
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

const view = (page) => page.locator('[data-hop-view]').getAttribute('data-hop-view').catch(() => null);
const storedJoining = (page) => page.evaluate(() => localStorage.getItem('sharetext.hop.joining.v1'));

async function openLanding(page) {
  await gotoPage(page, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await page.getByTestId('home-nearby').waitFor({ timeout: SLOW });
}
async function openHop(page) {
  await page.getByTestId('home-nearby').click();
  await page.getByTestId('picker-my-devices').click();
  await page.locator('[data-hop-view]').waitFor({ timeout: 30_000 });
}
/** The countdown line under the waiting word, as "m:ss" remaining. */
async function countdownSeconds(page) {
  const text = await page.locator('[data-hop-view="joining"] p.tabular-nums').textContent().catch(() => null);
  const m = text?.match(/(\d+):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const browser = await launchBrowser();
try {
  const mkCtx = (mobile = false) => browser.newContext(mobile
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en' }
    : { viewport: { width: 1280, height: 860 }, locale: 'en' });
  const ctxA = await mkCtx();
  const ctxB = await mkCtx(true);
  for (const c of [ctxA, ctxB]) {
    c.setDefaultTimeout(60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }

  /* ── 1. the wait is honest about time, and the way out is visible ─────── */
  const A = await ctxA.newPage();
  let B = await ctxB.newPage();
  watch(A, 'A');
  watch(B, 'B');

  await openLanding(A);
  await openHop(A);
  await A.getByTestId('hop-show-code').click();
  await A.getByTestId('hop-qr').waitFor({ timeout: SLOW });
  const link = await A.getByTestId('hop-qr').getAttribute('data-hop-link');
  ok(/#hop=/.test(link ?? ''), 'the inviter has a link to share');

  // The inviter's half of the unfinished business: closing the sheet must
  // not end the wait either — the mailbox honors the invite for its whole
  // life whether or not anyone watches. Reopening shows the SAME code, not
  // a fresh intro (and not a doubled invite, which would split joiners).
  await A.keyboard.press('Escape');
  await until(async () => (await A.locator('[data-hop-view]').count()) === 0, 10_000);
  await openHop(A);
  ok(await until(async () => (await view(A)) === 'invite', 15_000), 'the inviter reopening the sheet finds the same wait, not a blank intro');
  const linkAfterReopen = await A.getByTestId('hop-qr').getAttribute('data-hop-link').catch(() => null);
  ok(linkAfterReopen === link, 'and it is the same code, not a doubled invite');
  // A reloaded page owes the same answer.
  await A.reload({ waitUntil: 'domcontentloaded', timeout: SLOW });
  await A.getByTestId('home-nearby').waitFor({ timeout: SLOW });
  await openHop(A);
  ok(await until(async () => (await view(A)) === 'invite', 15_000), 'the inviter reloading the page finds the wait again');
  const linkAfterReload = await A.getByTestId('hop-qr').getAttribute('data-hop-link').catch(() => null);
  ok(linkAfterReload === link, 'the reloaded invite is the same pairing');

  await openLanding(B);
  await gotoPage(B, link, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await view(B)) === 'joining', SLOW), 'scanning the link puts the joiner into the wait');
  await B.getByTestId('hop-emoji').waitFor({ timeout: 30_000 });
  const firstCount = await until(() => countdownSeconds(B), 10_000);
  ok(typeof firstCount === 'number' && firstCount > 0 && firstCount <= 600, 'the wait says how long it lasts, in numbers', `${firstCount}s left`);
  await B.waitForTimeout(2500);
  const laterCount = await countdownSeconds(B);
  ok(typeof laterCount === 'number' && typeof firstCount === 'number' && laterCount < firstCount, 'the countdown really counts down', `${firstCount}s -> ${laterCount}s`);
  ok(await B.getByTestId('hop-cancel-join').isVisible(), 'the way out is a button in the wait itself');

  /* ── 2. closing the sheet abandons nothing ────────────────────────────── */
  const emojiBefore = await B.getByTestId('hop-emoji').getAttribute('aria-label');
  await B.keyboard.press('Escape');
  await until(async () => (await B.locator('[data-hop-view]').count()) === 0, 10_000);
  ok(await storedJoining(B) !== null, 'a closed sheet still remembers the wait');
  await openHop(B);
  ok(await until(async () => (await view(B)) === 'joining', 15_000), 'reopening the sheet shows the wait again, not a blank intro');
  const emojiAfterReopen = await B.getByTestId('hop-emoji').getAttribute('aria-label').catch(() => null);
  ok(emojiAfterReopen === emojiBefore, 'it is the same wait — the same four emoji', `${emojiBefore}`);

  /* ── 3. a reloaded page picks the wait back up — and linking still lands ─ */
  await B.reload({ waitUntil: 'domcontentloaded', timeout: SLOW });
  await B.getByTestId('home-nearby').waitFor({ timeout: SLOW });
  await openHop(B);
  ok(await until(async () => (await view(B)) === 'joining', 15_000), 'a reloaded page resumes the wait instead of pretending it never began');
  const emojiAfterReload = await B.getByTestId('hop-emoji').getAttribute('aria-label').catch(() => null);
  ok(emojiAfterReload === emojiBefore, 'the reloaded wait is the same pairing');

  // The inviter now confirms; the twice-interrupted join must still complete.
  ok(await until(async () => (await view(A)) === 'confirm', 30_000), 'the inviter is asked to confirm');
  await A.getByTestId('hop-match').click();
  ok(await until(async () => (await view(B)) === 'home', 60_000), 'the resumed wait still completes when the inviter confirms');
  ok(await until(async () => (await view(A)) === 'home', 30_000), 'the inviter lands on My devices');
  ok(await until(async () => (await storedJoining(B)) === null, 10_000), 'a finished wait is forgotten');

  /* ── 4. stop waiting: the choice, the forgetting, the take-back ───────── */
  // Fresh pairing. This time the joiner stops waiting AFTER the inviter has
  // already been asked to confirm — the hardest truth to tell, because the
  // confirm screen is already showing the ghost.
  const A2 = await ctxA.newPage();
  const B2 = await ctxB.newPage();
  watch(A2, 'A2');
  watch(B2, 'B2');
  // A is now linked into a circle; a fresh device must mint its own invite,
  // so use a separate browser profile pair for a clean pairing.
  await A2.close();
  await B2.close();
  const ctxC = await mkCtx();
  const ctxD = await mkCtx(true);
  for (const c of [ctxC, ctxD]) {
    c.setDefaultTimeout(60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  const C = await ctxC.newPage();
  const D = await ctxD.newPage();
  watch(C, 'C');
  watch(D, 'D');

  await C.route('**/circle/capabilities', async (route) => {
    const response = await route.fetch();
    const { hopVersion, ...legacy } = await response.json();
    await route.fulfill({ response, json: legacy });
  });
  await openLanding(C);
  await openHop(C);
  await C.getByTestId('hop-show-code').click();
  await C.getByTestId('hop-qr').waitFor({ timeout: SLOW });
  const link2 = await C.getByTestId('hop-qr').getAttribute('data-hop-link');
  ok(/#hop=[0-9a-f-]{36}\.[\w-]{43}\.[\w-]{80,130}$/.test(link2 ?? ''),
    'a Worker without a Hop capability gets a legacy invite');

  await openLanding(D);
  await gotoPage(D, link2, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await view(D)) === 'joining', SLOW), 'the second joiner enters the wait');
  ok(await until(async () => (await view(C)) === 'confirm', 30_000), 'the second inviter is asked to confirm');

  await D.getByTestId('hop-cancel-join').click();
  ok(await until(async () => (await view(D)) === 'intro', 10_000), 'stop waiting returns the joiner to the start');
  ok((await storedJoining(D)) === null, 'the remembered wait is forgotten at once');

  // The withdrawal is one small request; give it the wire it needs, then the
  // inviter's stale confirm must be answered with the truth, not a link.
  await D.waitForTimeout(4000);
  await C.getByTestId('hop-match').click();
  ok(await until(async () => (await C.getByTestId('hop-problem').count()) === 1, 15_000), 'confirming a joiner who left produces an answer, not a silent nothing');
  const problemText = await C.getByTestId('hop-problem').textContent().catch(() => '');
  ok(/took back|withdrew|no longer waiting|stopped waiting/i.test(problemText ?? ''), 'the answer says the other device took the request back', (problemText ?? '').slice(0, 80));
  ok(await until(async () => (await view(C)) === 'invite', 10_000), 'the sheet returns to the live invite instead of asking about a ghost');

  await browser.close();
} catch (err) {
  ok(false, 'the hop-waiting walk ran to completion', String(err?.message ?? err).split('\n')[0]);
}

if (sink.length) {
  const real = sink.filter((l) => !/favicon|ERR_ABORTED/.test(l));
  if (real.length) console.log(`\nconsole noise:\n${real.slice(0, 12).join('\n')}`);
}
console.log(`\n[verify-hop-waiting] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
