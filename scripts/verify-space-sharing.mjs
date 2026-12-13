#!/usr/bin/env node
/**
 * verify-space-sharing — the Space invite honesty gate, through the real
 * screens.
 *
 *   1. A member who joined by LINK can see and re-share the human code —
 *      the share sheet tells every member to "tell the code to whoever
 *      should join", and a link-joiner who is never given one cannot follow
 *      that instruction. The bearer token and the code are the same access
 *      in two shapes; learning it is not a privilege question.
 *   2. A space link missing its key (the # part lost in transit) and a link
 *      whose key the server refuses are different accidents with different
 *      fixes — the error must say which one happened, not one useless
 *      generic for both.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-space-sharing.mjs
 */
import { launchBrowser, gotoPage } from './lib.mjs';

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

const errors = [];
const watch = (page, name) => {
  page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
};

const browser = await launchBrowser();
try {
  const mkCtx = () => browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en' });
  const ctxA = await mkCtx();
  const ctxB = await mkCtx();
  const ctxC = await mkCtx();
  const ctxD = await mkCtx();
  for (const c of [ctxA, ctxB, ctxC, ctxD]) {
    c.setDefaultTimeout(60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }

  /* ── 1. the link-joiner can see and re-share the code ─────────────────── */
  const A = await ctxA.newPage();
  watch(A, 'A');
  await gotoPage(A, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await A.getByTestId('home-nearby').waitFor({ timeout: SLOW });
  await A.getByTestId('home-tools-toggle').click();
  await A.getByTestId('home-space').click();
  await A.getByTestId('space-sheet-create').click();
  await A.getByTestId('space-create-cta').click();
  await A.waitForURL(/\/space\/[0-9a-f-]{36}/, { timeout: 60_000 });
  await A.getByTestId('space-composer').waitFor({ timeout: 60_000 });

  // The creator's own code, for comparison — and the link exactly as the
  // share sheet would hand it over (the fragment carries the bearer token).
  await A.getByTestId('space-share-btn').click();
  await A.getByTestId('space-share-code').waitFor({ timeout: 15_000 });
  const creatorCode = (await A.getByTestId('space-share-code').textContent())?.replace(/\s/g, '');
  ok(!!creatorCode, 'the creator sees the human code', creatorCode ?? '');
  const shareLink = A.url();
  ok(/#k=/.test(shareLink), 'the share link carries its key in the fragment');
  await A.keyboard.press('Escape');

  // B opens the link cold — a second browser profile, exactly what a person
  // receiving the link carries: no stored credential, no typed code.
  const B = await ctxB.newPage();
  watch(B, 'B');
  await gotoPage(B, shareLink, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await B.getByTestId('space-composer').count()) > 0, 60_000), 'the link-joiner lands in the space');
  await B.getByTestId('space-share-btn').click();
  ok(await until(async () => (await B.getByTestId('space-share-code').count()) === 1, 15_000), 'the link-joiner share sheet shows the human code');
  const joinerCode = (await B.getByTestId('space-share-code').textContent().catch(() => ''))?.replace(/\s/g, '');
  ok(joinerCode && joinerCode === creatorCode, 'and it is the same code the creator shares', `${joinerCode} vs ${creatorCode}`);
  ok(await B.getByTestId('space-share-copy-code').isVisible().catch(() => false), 'the copy-code action is there for them to pass on');
  await B.keyboard.press('Escape');
  ok(await B.getByTestId('space-code-chip').isVisible().catch(() => false), 'the header chip carries the code too');

  /* ── 2. a link without its key says so ────────────────────────────────── */
  const spaceId = shareLink.match(/\/space\/([0-9a-f-]{36})/)?.[1] ?? '00000000-0000-4000-8000-000000000000';
  const C = await ctxC.newPage();
  watch(C, 'C');
  await gotoPage(C, `${BASE}/space/${spaceId}`, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await C.locator('body').textContent()).includes('missing its key'), 30_000), 'a keyless link is answered with the missing-key story');
  ok(await until(async () => (await C.locator('body').textContent()).match(/whole link|space code/i), 5_000), 'and the way forward is named');
  ok((await C.getByTestId('space-composer').count()) === 0, 'a keyless link never enters the space');

  /* ── 3. a refused key tells a different story ─────────────────────────── */
  const D = await ctxD.newPage();
  watch(D, 'D');
  const wrongToken = 'AAAAAAAAAAAAAAAAAAAAAAwrongwrongwrongwrong00';
  await gotoPage(D, `${BASE}/space/${spaceId}#k=${wrongToken}`, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(await until(async () => (await D.locator('body').textContent()).includes('No space opens with this key'), 30_000), 'a refused key is answered with the wrong-key story');
  const missingText = await C.locator('body').textContent();
  const wrongText = await D.locator('body').textContent();
  ok(!wrongText.includes('missing its key') && !missingText.includes('No space opens with this key'), 'the two stories are distinct, not one generic for both');
  ok((await D.getByTestId('space-composer').count()) === 0, 'a refused key never enters the space');

  await browser.close();
} catch (err) {
  ok(false, 'the space-sharing walk ran to completion', String(err?.message ?? err).split('\n')[0]);
}

if (errors.length) console.log(`\npageerrors:\n${errors.join('\n')}`);
console.log(`\n[verify-space-sharing] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
