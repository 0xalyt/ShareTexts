#!/usr/bin/env node
/**
 * verify-hop — linked devices, through the real screens.
 *
 * Two browser profiles drive the shipped UI against the deployed mailbox:
 * link by code, compare the four emoji, send, receive on a device whose tab
 * was closed, queue while offline, send a file, copy, auto-copy, unlink.
 * Nothing here calls a module directly; if a person could not do it with
 * taps, this gate cannot do it either.
 *
 *   BASE_URL=http://localhost:3010 node scripts/verify-hop.mjs
 */
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { launchBrowser, resolveEngine, gotoPage } from './lib.mjs';
import { pairDevices, sendMessage, waitForText } from './lib/flow.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3010';
const SLOW = 240_000; // a cold dev server compiles the whole graph on first load

let failures = 0;
// Per-step timing: the webkit CI leg intermittently runs this walk so slowly
// that individual steps take minutes and the walk dies at whatever locator the
// timeout horizon happens to land on. Logging elapsed time per step turns the
// next failure into evidence — which steps eat the budget — instead of a
// guessing game. Instrument-the-runner beats theory when CI and local diverge.
let stepStartedAt = Date.now();
const ok = (cond, label, detail = '') => {
  if (!cond) failures += 1;
  const now = Date.now();
  const elapsed = now - stepStartedAt;
  stepStartedAt = now;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''} [+${(elapsed / 1000).toFixed(1)}s]`);
  return cond;
};
const sink = [];
const iceHints = [];
/* Page assets (the landing film behind the sheet) that could not load while
   the test had the network off. Not Hop, and not something a person sees. */
const offlineAssets = [];
let offline = false;
/* Hop requests A had in the air when this gate pulled its network, or that
   the browser gave up on while it came back. WebKit reports each one as an
   "internal error"; they are the test's doing, not the product's. */
const cutByTest = [];
let cutting = false;
// Every run costs the mailbox a few hundred requests, and the deployed Worker
// lives on a free daily quota that real people share. So this gate runs
// against a local Worker (`npm run worker:dev`, with the dev server started
// under VITE_SIGNALING_URL=http://localhost:8787) unless HOP_LIVE=1 says the
// production mailbox is really what is being checked.
let usedProduction = false;
const watch = (page, name) => {
  page.on('request', (r) => {
    if (process.env.HOP_LIVE === '1' || usedProduction || !/\.workers\.dev\/circle\//.test(r.url())) return;
    usedProduction = true;
    console.log('FAIL  this run is talking to the production mailbox — start a local Worker, or set HOP_LIVE=1 on purpose');
    process.exit(1);
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const path = (m.location()?.url ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<id>');
    const line = `[${name}] ${m.text()} ${path}`;
    // Firefox calls this native configuration hint an error, even for a
    // closed peer with no offer. It is not an application exception.
    if (ENGINE === 'firefox' && /^(?:\[JavaScript Error: ")?WebRTC: Using five or more STUN\/TURN servers slows down discovery/.test(m.text())) {
      iceHints.push(line);
      return;
    }
    if (offline && /^Failed to load resource/.test(m.text()) && path.startsWith('/') && !path.startsWith('/circle/')) offlineAssets.push(line);
    // A reply from the server ("status of 500") is never the cut; only a request that got no answer.
    if (cutting && name === 'A' && /^Failed to load resource/.test(m.text()) && !/status of \d/.test(m.text()) && path.startsWith('/circle/')) cutByTest.push(line);
    sink.push(line);
  });
  page.on('pageerror', (e) => sink.push(`[${name}] pageerror ${e.message}`));
};

/** Poll until `fn` returns something truthy; resolves to that value or null. */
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
const emojiOf = (page) => page.getByTestId('hop-emoji').getAttribute('aria-label');
// A rich link's label is remote metadata; delivery/order checks need its destination.
const texts = (page, testId) => page.getByTestId(testId).evaluateAll((els) => els.map((el) => {
  const content = el.querySelector('p, a');
  return content?.tagName === 'A' ? content.getAttribute('href') ?? '' : content?.textContent ?? '';
}));
const stateOf = (page, text) => page.getByTestId('hop-out').evaluateAll(
  (els, t) => els.find((el) => el.textContent.includes(t))?.getAttribute('data-state') ?? null, text);

async function openLanding(page) {
  await gotoPage(page, BASE, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await page.getByTestId('home-nearby').waitFor({ timeout: SLOW });
}
/* What is on the clipboard now. Chromium reads it with the permission granted
   below; Firefox and WebKit refuse a script's readText(), so there it is what
   a real paste into a text field gives. */
async function pasted(page) {
  if (ENGINE === 'chromium') return page.evaluate(() => navigator.clipboard.readText());
  return page.evaluate(() => {
    const ta = document.createElement('textarea');
    ta.id = '__hop_paste';
    ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0';
    // Inside the open sheet, or its focus trap pulls focus straight back.
    const dialogs = document.querySelectorAll('[role="dialog"], dialog[open]');
    (dialogs[dialogs.length - 1] ?? document.body).append(ta);
    ta.focus();
  }).then(() => page.keyboard.press('ControlOrMeta+V'))
    .then(() => page.evaluate(() => {
      const ta = document.getElementById('__hop_paste');
      const v = ta?.value ?? '';
      ta?.remove();
      return v;
    }));
}
async function send(page, text) {
  await page.getByTestId('hop-input').fill(text);
  await page.getByTestId('hop-send').click();
}

const ENGINE = resolveEngine().name;
const browser = await launchBrowser();
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en' });
  const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en' });
  // Only Chromium knows these permission names; the others reject the call.
  if (ENGINE === 'chromium') await ctxB.grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const c of [ctxA, ctxB]) {
    // Timeout budget, correctness untouched: the CI runner's webkit build is
    // empirically 2-3x slower under parallel load (the same test passes
    // locally and in some CI runs — documented flake). The budget prices in
    // the loaded runner; every assertion itself is unchanged.
    c.setDefaultTimeout(ENGINE === 'webkit' ? 120_000 : 60_000);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  const A = await ctxA.newPage();
  let B = await ctxB.newPage();
  watch(A, 'A');
  watch(B, 'B');

  /* ── link ─────────────────────────────────────────────────────────────── */
  await openLanding(A);
  await A.getByTestId('home-tools-toggle').click();
  await A.getByTestId('home-hop').click();
  await A.locator('.hop-privacy summary').waitFor();
  await A.getByTestId('picker-back').waitFor({ state: 'hidden', timeout: 5000 });
  await A.keyboard.press('Escape');
  await A.getByTestId('home-hop').waitFor({ state: 'visible' });
  ok(!await A.getByTestId('nearby-sheet').isVisible(), 'direct My devices closes to home, not an unopened picker');
  ok(await A.getByTestId('home-hop').evaluate(el => el === document.activeElement), 'direct My devices restores its home trigger');
  await A.getByTestId('home-nearby').click();
  ok((await A.getByTestId('picker-my-devices').textContent()).includes('Link once'), 'an unlinked device is told what linking is for');
  await A.getByTestId('picker-my-devices').click();
  await A.getByTestId('picker-back').click();
  await A.getByTestId('nearby-sheet').waitFor({ state: 'visible' });
  ok(true, 'picker My devices keeps Back to the picker');
  await A.getByTestId('picker-my-devices').click();
  const privacy = A.locator('.hop-privacy summary');
  await privacy.waitFor();
  await A.getByTestId('hop-scan').focus();
  await A.keyboard.press('Tab');
  const privacyFocused = await privacy.evaluate((el) => el === document.activeElement);
  ok(privacyFocused, 'Privacy is reachable in the sheet keyboard cycle');
  if (privacyFocused) {
    await A.keyboard.press('Space');
    ok(await A.locator('.hop-privacy').evaluate((el) => el.open), 'Space expands the privacy disclosure');
    await A.keyboard.press('Enter');
    ok(!(await A.locator('.hop-privacy').evaluate((el) => el.open)), 'Enter closes the privacy disclosure');
  }
  await A.getByTestId('hop-show-code').click();
  const qr = A.getByTestId('hop-qr');
  await qr.waitFor({ timeout: SLOW });
  const link = await qr.getAttribute('data-hop-link');
  ok(/#hop=v3\.[0-9a-f-]{36}\.[\w-]{43}\.[\w-]{43}\.[\w-]{43}$/.test(link ?? ''), 'the versioned code is a link whose secret stays in the fragment', `${link?.length} chars`);

  await A.waitForTimeout(600); // the sheet's entrance must settle before a camera could read it
  const png = PNG.sync.read(await qr.screenshot());
  const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
  ok(decoded === link, 'a camera reading the code gets exactly that link');

  const membersRoute = /\/circle\/[0-9a-f-]+\/members$/i;
  await B.route(membersRoute, route => route.fulfill({
    status: 403, headers: { 'access-control-allow-origin': new URL(BASE).origin }, json: { error: 'NOT_A_MEMBER' },
  }));
  const tJoin = Date.now();
  // A copied link may target an already-open landing tab. That is a hash
  // navigation, not a new document; it must still start linking.
  await openLanding(B);
  const previousContext = await browser.newContext({ locale: 'en' });
  await previousContext.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
  await previousContext.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  const previousInviter = await previousContext.newPage();
  await openLanding(previousInviter);
  await previousInviter.getByTestId('home-nearby').click();
  await previousInviter.getByTestId('picker-my-devices').click();
  await previousInviter.getByTestId('hop-show-code').click();
  const previousLink = await previousInviter.getByTestId('hop-qr').getAttribute('data-hop-link');
  await gotoPage(B, previousLink, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await B.getByTestId('hop-emoji').waitFor({ timeout: SLOW });
  const circleId = link.split('#hop=v3.')[1].split('.')[0];
  const replacementPoll = B.waitForRequest(request => new URL(request.url()).pathname === `/circle/${circleId}/members`, { timeout: 15000 }).catch(() => null);
  await gotoPage(B, link, { waitUntil: 'domcontentloaded', timeout: SLOW });
  ok(Boolean(await replacementPoll) && await view(B) === 'joining', 'a replacement Hop link keeps waiting while the previous wait is retired');
  await previousContext.close();
  await B.getByTestId('hop-emoji').waitFor({ timeout: SLOW });
  ok(!(await B.evaluate(() => location.hash)), 'the secret is removed from the address bar once read');
  await A.getByTestId('hop-emoji').waitFor({ timeout: 30_000 });
  const [ea, eb] = [await emojiOf(A), await emojiOf(B)];
  ok(ea === eb && ea.split(' ').length === 4, 'both screens show the same four emoji', `${ea} | ${eb}`);
  ok((await view(B)) === 'joining', 'the scanning device is not linked before the other one confirms');

  await A.getByTestId('hop-match').click();
  ok(await until(async () => (await view(A)) === 'home'), 'the confirming device lands on My devices');
  await B.close();
  B = await ctxB.newPage();
  watch(B, 'B');
  await A.getByTestId('hop-add').click();
  await qr.waitFor();
  const retryLink = await qr.getAttribute('data-hop-link');
  await openLanding(B);
  const oldApproval = response => membersRoute.test(response.url()) && response.ok();
  const firstPoll = B.waitForResponse(oldApproval, { timeout: 10000 });
  await gotoPage(B, retryLink, { waitUntil: 'domcontentloaded', timeout: SLOW });
  const oldState = await (await firstPoll).json();
  ok(oldState.wraps.some(wrap => wrap.wrapped.startsWith('v3.')), 'the retry reads the previous approval before the inviter confirms again');
  const keepsPolling = await B.waitForResponse(oldApproval, { timeout: 8000 }).catch(() => null);
  ok(keepsPolling && await view(B) === 'joining', 'a previous approval does not terminate a new pairing');
  await A.getByTestId('hop-match').click();
  ok(await until(async () => (await view(B)) === 'home'), 'the scanning device lands on My devices', `${Date.now() - tJoin} ms from opening the link`);
  ok(await B.getByTestId('hop-linked').isVisible(), 'linking is confirmed in words, not only by a screen change');

  const named = (page) => until(async () => {
    const t = (await page.getByTestId('hop-devices').textContent()) ?? '';
    return /Other device/.test(t) || !/\S/.test(t.replace('Link another', '')) ? null : t.replace('Link another', '').trim();
  }, 40_000);
  const [nameOnA, nameOnB] = [await named(A), await named(B)];
  ok(nameOnA && nameOnB, 'each device learns the other one\'s name', `A sees "${nameOnA}", B sees "${nameOnB}"`);
  // Same browser, same platform, same default name: the later device is numbered.
  ok(nameOnA && nameOnB && nameOnA === `${nameOnB} 2`, 'two devices of the same kind get told apart', `A sees "${nameOnA}", B sees "${nameOnB}"`);

  /* ── both open ────────────────────────────────────────────────────────── */
  const T1 = `hop one ${Date.now()}`;
  const tSend = Date.now();
  await send(A, T1);
  ok(await until(async () => (await texts(A, 'hop-out')).includes(T1), 5_000), 'the sender sees its own item at once');
  ok(await until(async () => (await texts(B, 'hop-in')).includes(T1), 40_000), 'text reaches the other device while both are open', `${Date.now() - tSend} ms`);
  ok(await until(async () => (await stateOf(A, T1)) === 'delivered', 40_000), 'the sender is told Delivered only after the receipt');

  /* ── the other device is closed ───────────────────────────────────────── */
  await B.close();
  const T2 = `hop while closed ${Date.now()}`;
  const L2 = `https://example.com/hop-${Date.now()}`;
  await send(A, T2);
  await send(A, L2);
  ok(await until(async () => (await stateOf(A, T2)) === 'sent', 30_000), 'an item for a closed device says it is waiting, not delivered');
  const waitingWords = await A.getByTestId('hop-out').evaluateAll((els, t) => els.find((el) => el.textContent.includes(t))?.textContent ?? '', T2);
  ok(/Waiting for your other device/.test(waitingWords), 'the waiting state is a sentence', waitingWords.replace(T2, '').trim().slice(0, 60));

  B = await ctxB.newPage();
  watch(B, 'B');
  const tOpen = Date.now();
  await openLanding(B);
  ok(await until(async () => (await B.getByTestId('home-hop-new').count()) > 0, 40_000), 'reopening shows what arrived, on the landing, before any tap', `${Date.now() - tOpen} ms after the page opened`);
  await B.getByTestId('home-nearby').click();
  await B.getByTestId('picker-my-devices').click();
  ok(await until(async () => (await texts(B, 'hop-in')).includes(T2), 20_000), 'the text sent while it was closed is there');
  await until(async () => (await texts(B, 'hop-in')).includes(L2), 20_000);
  const order = await texts(B, 'hop-in');
  ok(order.indexOf(T1) < order.indexOf(T2) && order.indexOf(T2) < order.indexOf(L2), 'items arrive in the order they were sent');
  ok(await B.getByTestId('hop-in').locator(`a[href="${L2}"]`).count() === 1, 'a link arrives as a link');
  ok(await until(async () => (await stateOf(A, T2)) === 'delivered', 40_000), 'the sender learns it was delivered');

  /* ── copy, and the one-time auto-copy offer ───────────────────────────── */
  await B.getByTestId('hop-in').filter({ hasText: T2 }).getByTestId('hop-copy').click();
  ok((await pasted(B)) === T2, 'Copy puts the received text on the clipboard');
  ok(await B.getByTestId('hop-autocopy-ask').isVisible(), 'auto-copy is offered only after a person copied something');
  await B.getByTestId('hop-autocopy-yes').click();
  const T3 = `hop auto ${Date.now()}`;
  await send(A, T3);
  ok(await until(async () => (await texts(B, 'hop-in')).includes(T3), 40_000), 'the next text arrives');
  ok(await until(async () => (await pasted(B)) === T3, 10_000), 'with auto-copy on, new text is already on the clipboard');

  /* ── offline ──────────────────────────────────────────────────────────── */
  offline = true;
  cutting = true;
  await ctxA.setOffline(true);
  const T4 = `hop offline ${Date.now()}`;
  await send(A, T4);
  ok(await until(async () => (await stateOf(A, T4)) === 'queued', 10_000), 'offline, the item is kept and says it is waiting for a connection',
    `${await stateOf(A, T4)} | ${await A.getByTestId('hop-problem').textContent().catch(() => 'no problem shown')}`);
  await A.waitForTimeout(2500);
  ok((await stateOf(A, T4)) === 'queued', 'it does not pretend to have been sent');
  await ctxA.setOffline(false);
  offline = false;
  ok(await until(async () => (await texts(B, 'hop-in')).includes(T4), 60_000), 'it goes by itself when the connection returns');
  cutting = false;
  ok((await texts(B, 'hop-in')).filter((t) => t === T4).length === 1, 'and it arrives once');

  /* ── a file ───────────────────────────────────────────────────────────── */
  const bytes = Buffer.alloc(180 * 1024, 7);
  await A.getByTestId('hop-file').setInputFiles({ name: 'hop-report.bin', mimeType: 'application/octet-stream', buffer: bytes });
  ok(await until(async () => (await B.getByTestId('hop-save').count()) > 0, 60_000), 'a file arrives with a Save action');
  const [download] = await Promise.all([B.waitForEvent('download'), B.getByTestId('hop-save').first().click()]);
  const stream = await download.createReadStream();
  const got = [];
  for await (const chunk of stream) got.push(chunk);
  ok(download.suggestedFilename() === 'hop-report.bin' && Buffer.concat(got).equals(bytes), 'the saved file is the same bytes under the same name');

  // The streaming pipeline moved the wall to 190 MiB (the protocol's own
  // arithmetic: 200 chunks x ~1 MiB minus the header). The refusal must be
  // exercised ABOVE that — a ~200 MB buffer is past playwright's 50 MB
  // in-memory cap, so the file lives on disk and goes in by path.
  const tooBigPath = 'scripts/tmp-too-big.bin';
  {
    const { writeFileSync, unlinkSync } = await import('node:fs');
    writeFileSync(tooBigPath, Buffer.alloc(191 * 1024 * 1024, 1));
    await A.getByTestId('hop-file').setInputFiles(tooBigPath);
    const refused = await until(async () => /over 190 MB/.test((await A.getByTestId('hop-problem').textContent()) ?? ''), 10_000);
    ok(refused, 'an oversized file is refused in words, with the way that does work');
    try { unlinkSync(tooBigPath); } catch { /* ignore */ }
    // The refused file must not squat in the composer: reselecting nothing
    // leaves the input empty for the rest of the gate.
    await A.getByTestId('hop-file').setInputFiles([]);
  }

  /* ── text handed over by the OS share sheet ───────────────────────────── */
  const S = `shared from another app ${Date.now()}`;
  await A.goto(`${BASE}/?share_title=Note&share_text=${encodeURIComponent(S)}`, { waitUntil: 'domcontentloaded', timeout: SLOW });
  await A.getByTestId('hop-input').waitFor({ timeout: SLOW });
  ok((await A.getByTestId('hop-input').inputValue()) === `Note\n${S}`, 'shared text opens My devices with the text ready to send');
  ok(!(await A.evaluate(() => location.search)), 'and is removed from the address bar');

  /* ── it survives a reload, and unlink is local ────────────────────────── */
  await B.reload({ waitUntil: 'domcontentloaded', timeout: SLOW });
  await B.getByTestId('home-nearby').waitFor({ timeout: SLOW });
  await B.getByTestId('home-nearby').click();
  ok(!(await B.getByTestId('picker-my-devices').textContent()).includes('Link once'), 'the link is still there after a reload');
  await B.getByTestId('picker-my-devices').click();
  ok(await until(async () => (await texts(B, 'hop-in')).includes(T1), 20_000), 'and so is what was received');
  await B.setViewportSize({ width: 640, height: 380 });
  const unsent = 'A draft to keep\nwith several lines\nwhile checking devices\nand the unlink controls.';
  await B.getByTestId('hop-input').fill(unsent);
  {
    const { writeFileSync, unlinkSync } = await import('node:fs');
    writeFileSync(tooBigPath, Buffer.alloc(191 * 1024 * 1024, 1));
    await B.getByTestId('hop-file').setInputFiles(tooBigPath);
    const refusedSmall = await until(async () => /over 190 MB/.test((await B.getByTestId('hop-problem').textContent()) ?? ''), 10_000);
    ok(refusedSmall, 'the attachment error is available in the short-screen timeline');
    try { unlinkSync(tooBigPath); } catch { /* ignore */ }
    await B.getByTestId('hop-file').setInputFiles([]);
  }
  for (const [selector, name] of [['.hop-composer > button', 'Add file'], ['[data-testid="hop-send"]', 'Send']]) {
    const reachable = await B.locator(selector).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return x > 0 && x < innerWidth && y > 0 && y < innerHeight && el.contains(document.elementFromPoint(x, y));
    });
    ok(reachable, `${name} stays reachable with a multiline draft on a short screen`);
  }
  await B.getByTestId('hop-unlink').click();
  const confirmation = B.getByTestId('confirm-sheet');
  await confirmation.waitFor();
  const fullyVisible = (el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  };
  ok(await until(() => confirmation.locator('p').evaluate(fullyVisible), 3000), 'the entire unlink consequence is visible on a short screen');
  for (const button of await confirmation.getByRole('button').all()) {
    ok(await button.evaluate(fullyVisible), `short-screen confirmation action is reachable: ${await button.textContent()}`);
  }
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmation.waitFor({ state: 'hidden' });
  ok(await B.getByTestId('hop-input').inputValue() === unsent, 'canceling unlink preserves the multiline draft');
  ok(await until(() => B.getByTestId('hop-unlink').evaluate((el) => el === document.activeElement), 3000), 'canceling returns keyboard focus to Unlink');
  ok(await B.getByTestId('hop-unlink').evaluate(fullyVisible), 'the restored Unlink focus is fully visible');
  await B.getByTestId('hop-unlink').click();
  await confirmation.getByRole('button', { name: 'Unlink this device', exact: true }).click();
  ok(await until(async () => (await view(B)) === 'intro'), 'unlinking returns this device to the start');
  ok(await B.evaluate(() => localStorage.getItem('sharetext.hop.v1') === null), 'and leaves no link behind on it');

  /* ── "keep these devices linked", offered inside a live room ──────────── */
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en' });
  const ctxD = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en' });
  for (const c of [ctxC, ctxD]) {
    // Timeout budget, correctness untouched: the CI runner's webkit build is
    // empirically 2-3x slower under parallel load (the same test passes
    // locally and in some CI runs — documented flake). The budget prices in
    // the loaded runner; every assertion itself is unchanged.
    c.setDefaultTimeout(ENGINE === 'webkit' ? 120_000 : 60_000);
    c.setDefaultNavigationTimeout(SLOW);
    await c.route(/https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
    await c.routeWebSocket(/wss?:\/\/[^/]*\.workers\.dev\//, ws => ws.close());
  }
  const C = await ctxC.newPage();
  const D = await ctxD.newPage();
  watch(C, 'C');
  watch(D, 'D');
  await pairDevices(C, D, BASE);
  ok((await C.getByTestId('hop-room-offer').count()) === 0, 'a room that has carried nothing does not ask to be kept');
  const R1 = `room first ${Date.now()}`;
  await sendMessage(C, R1);
  // A composed message is a LOCAL fact — it proves nothing about the other
  // device. The offer must stay quiet until the arrival receipt comes back.
  ok((await C.getByTestId('hop-room-offer').count()) === 0, 'a message that has only been sent locally does not ask to be kept yet');
  await waitForText(D, R1, 20_000);
  ok(await until(async () => (await C.getByTestId('hop-room-offer').count()) === 1, 10_000), 'once the arrival receipt returns, the room offers to keep the devices linked');
  await C.getByTestId('hop-room-keep').click();
  ok(await until(async () => (await D.getByTestId('hop-room-incoming').count()) === 1, 30_000), 'the other device is asked, over the room, without scanning anything');
  ok((await view(D)) === null, 'and nothing links until that device agrees');
  await D.getByTestId('hop-room-accept').click();
  await D.getByTestId('hop-emoji').waitFor({ timeout: 40_000 });
  await C.getByTestId('hop-emoji').waitFor({ timeout: 40_000 });
  ok((await emojiOf(C)) === (await emojiOf(D)), 'the four emoji still have to match', `${await emojiOf(C)}`);
  await C.getByTestId('hop-match').click();
  ok(await until(async () => (await view(C)) === 'home' && (await view(D)) === 'home', 40_000), 'both devices end up linked');
  const R2 = `after the room ${Date.now()}`;
  await send(C, R2);
  ok(await until(async () => (await texts(D, 'hop-in')).includes(R2), 40_000), 'and the link carries an item with no room involved');
  await C.keyboard.press('Escape');
  ok(await until(async () => (await C.getByTestId('hop-room-offer').count()) === 0, 5_000), 'linked devices are not asked again');
  ok(await C.getByTestId('composer').first().isVisible(), 'the room is still there underneath');
  for (const l of sink.filter((x) => /^\[[CD]\]/.test(x) && /status of 40[13]/.test(x))) sink.splice(sink.indexOf(l), 1);

  // A device whose clock is more than a minute off is told the time by a 401
  // and retries; the browser logs that response and nothing can silence it.
  // One per device is the protocol. A second one is a bug.
  const clock = sink.filter((l) => /status of 401/.test(l));
  // The device that scanned asks "am I in yet?" and the deployed mailbox can
  // only answer a device that is not in with 403. Expected on B, before
  // approval, on that one path. Removing it needs a Worker route for a
  // waiting device, which is a Worker deploy.
  const waiting = sink.filter((l) => l.startsWith('[B]') && /status of 403/.test(l) && /\/circle\/<id>\/members$/.test(l));
  // This gate cuts A's network itself; a request already in the air at that
  // moment fails, and that failure is the test's doing, not the product's.
  const cut = sink.filter((l) => cutByTest.includes(l) || (l.startsWith('[A]') && /ERR_INTERNET_DISCONNECTED|\/circle\/.* due to access control checks/.test(l)));
  ok(cut.length <= 3, 'going offline breaks only the few requests already in flight', `${cut.length}`);
  const others = sink.filter((l) => !clock.includes(l) && !waiting.includes(l) && !cut.includes(l) && !offlineAssets.includes(l));
  console.log(`note  ${waiting.length} "not linked yet" answer(s) while B waited for approval`);
  if (iceHints.length) console.log(`note  ${iceHints.length} native Firefox ICE server-count performance hint(s)`);
  for (const name of ['A', 'B']) {
    const n = clock.filter((l) => l.startsWith(`[${name}]`)).length;
    ok(n <= 1, `device ${name} needed at most one clock correction`, `${n}`);
  }
  ok(others.length === 0, 'no console errors on either device', others.slice(0, 3).join(' | ').slice(0, 300));
} catch (err) {
  ok(false, 'the walk ran to completion', String(err?.message ?? err).split('\n')[0]);
  if (sink.length) console.log(sink.slice(0, 5).join('\n'));
} finally {
  await browser.close().catch(() => {});
}

console.log(`\n[verify-hop] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
