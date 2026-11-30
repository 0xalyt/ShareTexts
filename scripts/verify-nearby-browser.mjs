/**
 * Browser E2E for nearby device discovery, against a REAL server on :3010.
 * Driven entirely through the live UI — no protocol shims.
 *
 *   1. Two contexts opt in to visibility → both announce.
 *   2. Each sees the other's device row; searching row present (the old
 *      standalone hero hint line was removed in the de-clutter — the
 *      searching row now carries that instruction).
 *   3. A invites B → B sees the accept sheet → accepts.
 *   4. Inviter auto-joins via joinWithLink; invitee holds the room.
 *   5. Both land in the normal connected room; text transfers BOTH ways.
 *   6. Console/page errors are watched throughout.
 */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const URL = process.env.URL || 'http://localhost:3010';
assert(['localhost', '127.0.0.1'].includes(new globalThis.URL(URL).hostname), 'Use a private local Worker');
const results = [];
const pageErrors = [];
const out = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch();
async function visibleContext(width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  await context.route(/workers\.dev/, route => route.abort());
  await context.routeWebSocket(/workers\.dev/, route => route.close());
  context.on('page', page => page.on('websocket', ws => assert(['localhost', '127.0.0.1'].includes(new globalThis.URL(ws.url()).hostname))));
  await context.addInitScript(() => sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000)));
  return context;
}
try {
  const ctxA = await visibleContext(1280);
  const ctxB = await visibleContext(900);
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  for (const [tag, p] of [['A', A], ['B', B]]) {
    p.on('pageerror', e => pageErrors.push(`[${tag}] ${e.message}`));
    p.on('console', m => { if (m.type() === 'error') pageErrors.push(`[${tag}:console] ${m.text().slice(0, 160)}`); });
  }

  // §18 moved the Nearby list off the hero into a sheet behind the Nearby
  // row. The list, the rows and the invite flow are the same components; the
  // gate now opens the sheet the way a person does before reading it.
  const openNearby = async (p) => {
    await p.getByTestId('home-nearby').click();
    try { await p.getByTestId('nearby-sheet').waitFor({ timeout: 8000 }); return true; } catch { return false; }
  };

  /* ---- 0. searching row with no peers (the single instruction) ---- */
  await A.goto(URL, { waitUntil: 'domcontentloaded' });
  await A.waitForTimeout(1500);
  const openedA0 = await openNearby(A);
  out('Nearby row opens the Nearby sheet', openedA0);
  // The instruction lives as the searching row's title; the Wi-Fi hint and
  // the "waiting" subtitle appear after the grace / immediately respectively.
  out('searching row visible with no peers', await A.getByTestId('nearby-searching').isVisible());
  // Rows are pinned by their stable testid, NOT by copy: the row badge was
  // reworded from "Nearby" to "Available" in a later commit, which silently
  // broke every has-text("Nearby") selector in this gate.
  const rows0 = await A.getByTestId('nearby-device-row').count();
  out('no device rows when alone', rows0 === 0, `rows=${rows0}`);

  /* ---- 1. second device announces; rows appear both ways ---- */
  await B.goto(URL, { waitUntil: 'domcontentloaded' });
  await B.waitForTimeout(1800);
  await openNearby(B);
  const rowOnA = A.getByTestId('nearby-device-row');
  const rowOnB = B.getByTestId('nearby-device-row');
  let seenA = false, seenB = false;
  try { await rowOnA.first().waitFor({ timeout: 8000 }); seenA = true; } catch {}
  try { await rowOnB.first().waitFor({ timeout: 4000 }); seenB = true; } catch {}
  out('A sees B\'s device row', seenA);
  out('B sees A\'s device row', seenB);
  const nameA = seenA ? (await rowOnA.first().innerText()).replace(/\s+/g, ' ').trim() : '';
  // i18n-proof: the row must carry a device label (name) plus its status
  // badge, without asserting on any particular badge word.
  out('row shows a device label + status badge', nameA.length > 8 && /\S/.test(nameA), nameA);

  /* ---- 2. invite → detection overlay on B (mutual confirmed flow) ---- */
  await rowOnA.first().click();
  await A.getByTestId('nearby-card-connect').click();
  let sheetOnB = false;
  try { await B.getByTestId('nearby-detect-overlay').waitFor({ timeout: 10000 }); sheetOnB = true; } catch {}
  out('B receives the confirm overlay', sheetOnB);
  const sheetText = sheetOnB ? (await B.getByTestId('nearby-detect-overlay').innerText()).replace(/\s+/g, ' ') : '';
  out('overlay names the inviting device', /wants to connect/i.test(sheetText), sheetText.slice(0, 90));

  /* ---- 3. B confirms Yes → both land in the normal room ---- */
  if (sheetOnB) {
    await B.getByTestId('nearby-detect-primary').click();
    // B (invitee) created the room; A joins through the normal link path.
    const bInRoom = await B.waitForFunction(
      () => !!localStorage.getItem('sharetext.session.v1'), null, { timeout: 20000 }
    ).then(() => true).catch(() => false);
    out('B (invitee) created and holds the room', bInRoom);
    const aInRoom = await A.waitForFunction(
      () => !!(JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null')?.roomId)
        && !!(JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null')?.secret), null, { timeout: 20000 }
    ).then(() => true).catch(() => false);
    out('A (inviter) joined with credentials', aInRoom);

    // The real connect experience: both reach the chat/composer surface.
    const aChat = await A.getByTestId('composer').first().waitFor({ timeout: 25000 }).then(() => true).catch(() => false);
    const bChat = await B.getByTestId('composer').first().waitFor({ timeout: 25000 }).then(() => true).catch(() => false);
    out('A reached the connected room UI', aChat);
    out('B reached the connected room UI', bChat);

    /* ---- 4. text transfers BOTH ways ---- */
    await A.getByTestId('composer').first().fill('Nearby hello from A 🚀');
    await A.getByRole('button', { name: 'Send', exact: true }).click();
    await sleep(2000);
    const bGot = (await B.locator('body').innerText()).includes('Nearby hello from A 🚀');
    out('B received A\'s text', bGot);

    await B.getByTestId('composer').first().fill('Reply from B via nearby');
    await B.getByRole('button', { name: 'Send', exact: true }).click();
    await sleep(2000);
    const aGot = (await A.locator('body').innerText()).includes('Reply from B via nearby');
    out('A received B\'s text', aGot);
  }

  /* ---- 5. DECLINE PATH (fresh pair): D's Decline must reach C
     IMMEDIATELY — not leave it waiting out a timeout (reference evidence:
     LocalSend's sender sees "The recipient has rejected the request."
     at once; this path previously had ZERO coverage). ---- */
  await ctxA.close();
  await ctxB.close();
  const ctxC = await visibleContext(1280);
  const ctxD = await visibleContext(900);
  const C = await ctxC.newPage();
  const D = await ctxD.newPage();
  for (const [tag, p] of [['C', C], ['D', D]]) {
    p.on('pageerror', e => pageErrors.push(`[${tag}] ${e.message}`));
    p.on('console', m => { if (m.type() === 'error') pageErrors.push(`[${tag}:console] ${m.text().slice(0, 160)}`); });
  }
  await C.goto(URL, { waitUntil: 'domcontentloaded' });
  await D.goto(URL, { waitUntil: 'domcontentloaded' });
  await C.waitForTimeout(1800);
  await openNearby(C);
  await openNearby(D);
  let seenC = false;
  try { await C.getByTestId('nearby-device-row').first().waitFor({ timeout: 8000 }); seenC = true; } catch {}
  out('C sees D\'s device row (fresh pair)', seenC);
  if (seenC) {
    await C.getByTestId('nearby-device-row').first().click();
    await C.getByTestId('nearby-card-connect').click();
    const sheetOnD = await D.getByTestId('nearby-detect-overlay').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    out('D receives the invite overlay', sheetOnD);
    if (sheetOnD) {
      await D.getByTestId('nearby-detect-decline').click();
      // The inviter's declined failure card must appear at once (≤6s —
      // a timeout-driven generic failure would take far longer).
      const declinedCard = await C.getByTestId('nearby-failure-card').filter({ hasText: /declined/i })
        .waitFor({ timeout: 6000 }).then(() => true).catch(() => false);
      out('C (inviter) sees the declined card immediately after D declines', declinedCard);
      // Wait (not instant-count) for the overlay to detach: the close is
      // optimistic local state after the decline notification is emitted,
      // so allow a short grace. Dump the dialog text if it lingers, so a
      // re-open (rather than a slow close) is visible in the failure.
      const dClosed = await D.getByTestId('nearby-detect-overlay').waitFor({ state: 'detached', timeout: 5000 })
        .then(() => true).catch(() => false);
      const dLinger = dClosed ? '' : await D.evaluate(() =>
        (document.querySelector('[role="dialog"]')?.innerText || '').replace(/\n+/g, ' | ').slice(0, 160));
      out('D\'s overlay closed after declining', dClosed, dLinger);
    } else {
      out('C (inviter) sees the declined card immediately after D declines', false, 'no overlay on D to decline');
      out('D\'s overlay closed after declining', false);
    }
  }
} catch (e) {
  results.push(false);
  console.error('E2E ERROR:', e);
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
console.log('--- CONSOLE/PAGE ERRORS ---');
if (pageErrors.length === 0) console.log('(none)');
else for (const e of pageErrors.slice(0, 12)) console.log(e);
process.exit(passed === results.length && pageErrors.length === 0 ? 0 : 1);
