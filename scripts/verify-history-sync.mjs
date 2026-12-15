#!/usr/bin/env node
/**
 * verify-history-sync — the permanent peer-to-peer history sync gate.
 *
 * Real app, real browser profiles, real local Cloudflare Worker/DO:
 *   1. A and B exchange ordered probe texts (+unicode/newlines/tabs), large
 *      filler texts, and one real file (consent accepted, transfer completed).
 *   2. A fresh third browser context C joins the same room blind: history
 *      arrives exactly once, in original order, byte-identical; the file
 *      appears as a metadata bubble in honest lazy state — no bytes move
 *      without the recipient acting.
 *   3. The join is interrupted mid-sync (page closed while batches are still
 *      streaming); the rejoin resumes the delta and converges exactly-once —
 *      no duplicates, no restart gaps.
 *   4. Live traffic is never blocked: a text sent while history is streaming
 *      arrives promptly on the joiner.
 *   5. Legacy proof: when the room peers' hello omits history-sync-v1 (the
 *      exact runtime shape of a pre-sync build), a joiner sees the same empty
 *      room it always did — no frames, no crash.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';
import { launchBrowser, sleep } from './lib.mjs';
import { pairDevices, joinRoom, sendMessage, waitForText, acceptIncomingFile, watchConsole } from './lib/flow.mjs';

const PORT = process.env.HISTORY_SYNC_PORT || String(3400 + Math.floor(Math.random() * 4200));
const WORKER = 'http://localhost:8787';
let failures = 0;
const pass = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const info = (line) => console.log(`INFO  ${line}`);

async function workerHealthy() {
  try { return (await fetch(`${WORKER}/health`, { signal: AbortSignal.timeout(3000) })).ok; }
  catch { return false; }
}
if (!(await workerHealthy())) {
  const started = spawnSync(process.execPath, ['scripts/start-ci-worker.mjs', '--restart'], { stdio: 'inherit' });
  if (started.status !== 0) throw new Error('local Worker failed to start');
}
process.env.VITE_CI_LOCAL_WORKER = '1';
process.env.VITE_SIGNALING_URL = WORKER;
process.env.DISABLE_HMR = 'true';
async function startVite() {
  mkdirSync('audit/tmp', { recursive: true });
  const logFd = openSync('audit/tmp/verify-history-sync-server.log', 'a');
  const viteBin = `${process.cwd()}/node_modules/vite/bin/vite.js`;
  const server = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', PORT, '--strictPort'], {
    env: { ...process.env, PORT },
    stdio: ['ignore', logFd, logFd],
  });
  const BASE = `http://127.0.0.1:${PORT}`;
  const stop = () => {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      else server.kill('SIGTERM');
    } catch { /* already gone */ }
  };
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE, { signal: AbortSignal.timeout(1500) })).ok) return { BASE, stop }; }
    catch { /* still starting */ }
    await sleep(500);
  }
  stop();
  throw new Error(`vite never answered on ${BASE}`);
}
const { BASE, stop } = await startVite();

async function storedMessages(page) {
  return page.evaluate(() => {
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (!key.startsWith('sharetext.session.v1')) continue;
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || 'null');
        if (Array.isArray(parsed?.messages)) out.push(...parsed.messages);
      } catch { /* ignore malformed */ }
    }
    return out;
  });
}

async function renderedCount(page, text) {
  return page.evaluate((needle) => [...document.querySelectorAll('[data-message-row]')]
    .filter((row) => (row.textContent || '').includes(needle)).length, text);
}

const errorsA = [];
const errorsB = [];
const errorsC = [];
let browser;
try {
  browser = await launchBrowser();
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const A = await contextA.newPage();
  const B = await contextB.newPage();
  const configurePage = (page) => {
    page.setDefaultTimeout(90_000);
    page.setDefaultNavigationTimeout(90_000);
  };
  for (const page of [A, B]) configurePage(page);
  watchConsole(A, errorsA, 'A');
  watchConsole(B, errorsB, 'B');

  info(`pairing two real browser profiles against ${BASE}`);
  const { code } = await pairDevices(A, B, BASE);
  pass('pairing completes', /^\d{6}$/.test(code), code);
  await sleep(1200);

  // ------------------------------------------------------------------
  // 1. Build real history: ordered probes + large fillers + one file.
  // ------------------------------------------------------------------
  const run = Date.now().toString(36);
  const probes = [
    `probe-0-${run} héllo 😀 مرحبا`,
    `probe-1-${run}\taligned column`,
    `probe-2-${run}\nsecond line — byte fidelity`,
    `probe-3-${run} https://example.com/link-ähnlich?x=1`,
  ];
  // Large fillers stretch the sync across many batches so the interruption
  // test can close the joiner genuinely mid-stream rather than racily.
  const fillerPad = 'FILLER-šžüäöé--\n'.repeat(140); // ~4KB per filler
  const fillers = [];
  for (let i = 0; i < 30; i++) fillers.push(`filler-${i}-${run}\n${fillerPad}`);
  const ordered = [];
  for (let i = 0; i < probes.length; i++) ordered.push(probes[i]);
  for (const f of fillers) ordered.push(f);

  info('A sends probe + filler history (live reliable lane)');
  for (const text of ordered) {
    await sendMessage(A, text);
    await sleep(120);
  }
  // B answers two of them — history must carry BOTH directions with correct
  // authorship, not just one side.
  const bReplies = [`b-reply-0-${run}`, `b-reply-1-${run}\nnested\nlines`];
  for (const text of bReplies) {
    await sendMessage(B, text);
    await sleep(150);
  }
  ordered.push(...bReplies);

  info('A sends a real file; B accepts; transfer completes on both sides');
  mkdirSync('audit/tmp', { recursive: true });
  const fileName = `syncprobe-${run}.txt`;
  const filePath = `audit/tmp/${fileName}`;
  writeFileSync(filePath, `history-sync file payload ${run}\n`.repeat(200));
  await A.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles(filePath);
  // Files are staged into the composer strip, never auto-sent — the send
  // button commits them, exactly like a person picking then sending.
  await sleep(600);
  await A.getByTestId('send').first().click();
  await acceptIncomingFile(B, fileName);
  // Wait until B's stored copy is verifiably complete before continuing —
  // the sync scope decision depends on a real completed transfer.
  {
    // The LIVE mirror is the truth here: the persistence layer deliberately
    // rewrites completed received files to 'restoring' in storage (a reload
    // must re-prove the bytes), so localStorage can never witness completion.
    const liveMessages = (page) => page.evaluate(() =>
      window.__sharetextDebug?.getMessages?.() ?? []).catch(() => []);
    const started = Date.now();
    let done = false;
    while (Date.now() - started < 30_000) {
      const live = await liveMessages(B);
      const fileMsg = live.find((m) => m.attachment?.name === fileName);
      if (fileMsg?.attachment?.status === 'complete') { done = true; break; }
      await sleep(400);
    }
    pass('file transfer completes on B before the join', done);
  }
  // Give the sender-side completion its own moment to settle.
  await sleep(1500);

  // A second file, also completed on both sides: the terminal-honesty test
  // at the end needs a synced placeholder whose bytes genuinely cannot be
  // reached (every holder closed), without sacrificing the first file's
  // happy-path retrieve.
  const file2Name = `syncprobe-gone-${run}.txt`;
  const file2Path = `audit/tmp/${file2Name}`;
  writeFileSync(file2Path, `history-sync unreachable payload ${run}\n`.repeat(100));
  await A.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles(file2Path);
  await sleep(600);
  await A.getByTestId('send').first().click();
  await acceptIncomingFile(B, file2Name);
  {
    const liveMessages = (page) => page.evaluate(() =>
      window.__sharetextDebug?.getMessages?.() ?? []).catch(() => []);
    const started = Date.now();
    let done = false;
    while (Date.now() - started < 30_000) {
      const live = await liveMessages(B);
      const fileMsg = live.find((m) => m.attachment?.name === file2Name);
      if (fileMsg?.attachment?.status === 'complete') { done = true; break; }
      await sleep(400);
    }
    pass('second file transfer completes on B before the join', done);
  }
  await sleep(1500);

  // ------------------------------------------------------------------
  // 2. Fresh blind context C joins: history must arrive — interrupted
  //    mid-sync first, then resumed exactly once.
  // ------------------------------------------------------------------
  info('fresh blind browser context C joins the room');
  const contextC = await browser.newContext();
  let C = await contextC.newPage();
  configurePage(C);
  watchConsole(C, errorsC, 'C');
  try {
    await joinRoom(C, BASE, code);
  } catch (first) {
    // A contended dev-transform machine can leave the first navigation half
    // rendered; one honest retry distinguishes load noise from product failure.
    info(`first join navigation struggled (${String(first).slice(0, 80)}) — retrying once`);
    await joinRoom(C, BASE, code);
  }

  // While the sync is streaming, prove live traffic is not blocked: a text
  // sent now must arrive promptly even though ~150KB of history is moving.
  const liveDuringSync = `live-during-sync-${run}`;
  const liveSentAt = Date.now();
  await sendMessage(A, liveDuringSync);

  // Close C as soon as ANY filler renders — at that point at most the first
  // batch or two of a many-batch stream has landed: genuinely mid-sync.
  let interruptedPartial = 0;
  let sawSyncIndicator = false;
  let syncIndicatorText = '';
  {
    const started = Date.now();
    let sawFiller = false;
    while (Date.now() - started < 25_000) {
      // The syncing affordance is the whole point of this window: while
      // batches are still streaming it must be visible, calm, and counting.
      if (!sawSyncIndicator) {
        const probe = await C.evaluate(() => {
          const el = document.querySelector('[data-testid="history-sync-indicator"]');
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          return { visible: rect.width > 0 && rect.height > 0, text: el.textContent || '' };
        }).catch(() => null);
        if (probe?.visible) { sawSyncIndicator = true; syncIndicatorText = probe.text; }
      }
      const count = await renderedCount(C, `filler-0-${run}`).catch(() => 0);
      if (count > 0) { sawFiller = true; break; }
      await sleep(150);
    }
    pass('sync begins streaming to the blind joiner', sawFiller);
    pass('syncing affordance is visible while history streams', sawSyncIndicator,
      syncIndicatorText ? `text="${syncIndicatorText}"` : 'never appeared mid-stream');
    pass('syncing affordance counts honestly (received of total)',
      sawSyncIndicator && /syncing history/i.test(syncIndicatorText) && /\d+\s*of\s*\d+/.test(syncIndicatorText),
      `text="${syncIndicatorText}"`);
    if (sawFiller) {
      interruptedPartial = await C.evaluate(() =>
        document.querySelectorAll('[data-message-row]').length).catch(() => 0);
    }
  }
  info(`closing the joiner mid-sync (rendered rows at close: ${interruptedPartial})`);
  await C.close({ runBeforeUnload: true }).catch(() => {});
  await sleep(800);

  info('reopening the joiner — the sync must resume, not restart');
  C = await contextC.newPage();
  configurePage(C);
  watchConsole(C, errorsC, 'C-2');
  // The rejoin uses the SAME browser profile: partial history is already in
  // its localStorage, so its haveIds resume set is real. A reload of the
  // app restores the stored session into the room by itself — pairing again
  // would be a different device story, not a rejoin.
  await C.goto(BASE, { waitUntil: 'domcontentloaded' });
  await C.getByTestId('composer').first().waitFor({ timeout: 60_000 });

  const liveMs = await waitForText(C, liveDuringSync, 20_000);
  pass('live text sent during sync arrives promptly', liveMs !== null,
    liveMs === null ? 'timeout' : `${liveMs}ms after send (sync streaming in parallel)`);

  // Every probe, filler and reply arrives exactly once.
  info('waiting for full history convergence on the rejoin');
  const allExpected = [...ordered];
  const convergenceStarted = Date.now();
  let converged = false;
  while (Date.now() - convergenceStarted < 60_000) {
    const stored = await storedMessages(C);
    const missing = allExpected.filter((text) => !stored.some((m) => m.text === text));
    if (missing.length === 0) { converged = true; break; }
    await sleep(500);
  }
  pass('full history converges after resume', converged,
    converged ? `${allExpected.length} messages` : 'timeout');

  // The affordance is a syncing-only truth: once the sync resolves it must
  // be gone — never a permanent banner, never a leftover "syncing" claim.
  {
    const started = Date.now();
    let gone = false;
    while (Date.now() - started < 10_000) {
      const present = await C.evaluate(() => !!document.querySelector('[data-testid="history-sync-indicator"]')).catch(() => false);
      if (!present) { gone = true; break; }
      await sleep(300);
    }
    pass('syncing affordance disappears once syncing completes', gone);
  }

  await sleep(1200);
  const storedC = await storedMessages(C);

  // Exactly once — stored copies.
  let dupes = 0;
  let missingStored = 0;
  for (const text of allExpected) {
    const count = storedC.filter((m) => m.text === text).length;
    if (count === 0) missingStored++;
    if (count > 1) dupes++;
  }
  pass('every synced message persisted exactly once', dupes === 0 && missingStored === 0,
    `dupes=${dupes} missing=${missingStored} total=${storedC.length}`);

  // Exactly once — rendered bubbles (spot-check the probes and two fillers).
  let renderBad = 0;
  for (const text of [probes[0], probes[2], bReplies[0], `filler-7-${run}`]) {
    const needle = text.split('\n')[0];
    const count = await renderedCount(C, needle);
    if (count !== 1) renderBad++;
  }
  pass('synced messages render exactly once', renderBad === 0, `bad=${renderBad}`);

  // Byte fidelity on the unicode/tab/newline probes.
  pass('synced probes are byte-identical',
    probes.every((text) => storedC.some((m) => m.text === text)),
    'exact UTF-8/newline/tab comparison in localStorage');

  // Original order: probes then fillers then replies, by storage position.
  const idx = (text) => storedC.findIndex((m) => m.text === text);
  const orderIdx = [idx(probes[0]), idx(probes[3]), idx(fillers[0]), idx(fillers[29]), idx(bReplies[0]), idx(bReplies[1])];
  pass('synced history preserves original order',
    orderIdx.every((i) => i >= 0) && orderIdx.every((v, i) => i === 0 || orderIdx[i - 1] < v),
    `indexes=${orderIdx.join(',')}`);

  // The interruption really bit mid-stream, or honestly report otherwise.
  pass('interruption caught the sync mid-stream', interruptedPartial > 0 && interruptedPartial < allExpected.length,
    `partial=${interruptedPartial} of ${allExpected.length}`);

  // Synced messages carry the local marker; authorship is correct.
  const syncedMarked = storedC.filter((m) => m.synced === true).length;
  pass('synced messages carry the internal synced marker', syncedMarked >= allExpected.length - 2,
    `marked=${syncedMarked}`);
  const ownReply = storedC.find((m) => m.text === bReplies[0]);
  // C is a THIRD device: everything is partner content from its perspective.
  pass('authorship is honest on the third device (no false own messages)',
    storedC.filter((m) => allExpected.includes(m.text)).every((m) => m.sender === 'partner'),
    `probe-0 sender=${storedC.find((m) => m.text === probes[0])?.sender}`);

  // ------------------------------------------------------------------
  // 3. The file bubble: metadata present, bytes honestly lazy.
  // ------------------------------------------------------------------
  const fileOnC = storedC.find((m) => m.attachment?.name === fileName);
  pass('file bubble syncs as metadata', !!fileOnC?.attachment,
    fileOnC ? `status=${fileOnC.attachment.status}` : 'absent');
  pass('synced file bubble is in honest lazy state (restoring, no bytes)',
    fileOnC?.attachment?.status === 'restoring' && !fileOnC.attachment.url,
    `status=${fileOnC?.attachment?.status} url=${fileOnC?.attachment?.url ? 'present' : 'none'}`);
  pass('synced file bubble keeps size + checksum for honest re-fetch',
    typeof fileOnC?.attachment?.size === 'number' && fileOnC.attachment.size > 0
    && typeof fileOnC?.attachment?.checksum === 'string' && fileOnC.attachment.checksum.length === 64,
    `size=${fileOnC?.attachment?.size}`);
  // Laziness proof: seconds after sync completion the bubble STILL has not
  // silently become a transfer — no automatic bulk re-transfer on join.
  await sleep(2500);
  const fileLater = (await storedMessages(C)).find((m) => m.attachment?.name === fileName);
  pass('no byte movement without the recipient acting',
    fileLater?.attachment?.status === 'restoring' && !fileLater.attachment.url,
    `status=${fileLater?.attachment?.status}`);

  // ------------------------------------------------------------------
  // 3b. The retrieve UI: the placeholder offers an explicit Retrieve
  //     action; tapping it — and only tapping it — brings the bytes.
  // ------------------------------------------------------------------
  {
    // Locate the bubble by its file name, then the action inside it.
    const bubble = C.locator('[data-message-row]', { hasText: fileName }).first();
    const retrieveBtn = bubble.getByTestId('retrieve-transfer');
    let retrieveVisible = false;
    try {
      await retrieveBtn.waitFor({ state: 'visible', timeout: 8_000 });
      retrieveVisible = true;
    } catch { /* assertion below reports it */ }
    pass('synced file bubble offers an explicit retrieve action', retrieveVisible);

    if (retrieveVisible) {
      await retrieveBtn.click();
      // The bytes must now actually arrive — served by a room peer through
      // the existing resend machinery, consent already given by the tap.
      const started = Date.now();
      let arrived = false;
      let endStatus = '';
      while (Date.now() - started < 45_000) {
        const live = await C.evaluate(() => window.__sharetextDebug?.getMessages?.() ?? []).catch(() => []);
        const fm = live.find((m) => m.attachment?.name === fileName);
        endStatus = fm?.attachment?.status ?? 'absent';
        if (endStatus === 'complete' && fm.attachment.url) { arrived = true; break; }
        await sleep(500);
      }
      pass('explicit retrieve brings the bytes (no sheet, no second question)', arrived, `end status=${endStatus}`);
      // The completed bubble must offer the normal download path now.
      let downloadVisible = false;
      try {
        await bubble.getByTestId('transfer-download').waitFor({ state: 'visible', timeout: 8_000 });
        downloadVisible = true;
      } catch { /* reported below */ }
      pass('retrieved file shows the completed-file download action', downloadVisible);
    }
  }

  // ------------------------------------------------------------------
  // 4. Legacy peers: no feature in the hello → the exact pre-sync behavior.
  //    Strip history-sync-v1 from the runtime feature list of BOTH room
  //    peers (private statics are TypeScript-only; the runtime class field
  //    is the same object the real hello reads). A joiner must then see the
  //    empty room it always saw — no frames, no crash.
  // ------------------------------------------------------------------
  // Isolation: C is now a history-holding room member with the feature
  // intact — a joining device would sync from C even with A and B stripped
  // (correct mesh behavior, wrong test). The legacy question is only
  // answerable in a room where NO peer advertises the feature, so C is
  // stripped along with them — closing it would work too, but C must stay
  // alive for the terminal-honesty retrieve test after the legacy phase.
  info('stripping history-sync-v1 from all three peers to simulate legacy builds');
  const strip = async (page) => page.evaluate(() => {
    // FEATURES is static on the class — one instance is enough, from any
    // link. A mesh-only page (the blind joiner) has no classic manager, so
    // reach into the mesh links when the classic ref is empty.
    const pm = window.__sharetextDebug?.peerManager?.()
      ?? (window.__sharetextDebug?.pcmLinks?.() ?? []).map((pid) => window.__sharetextDebug?.pcmPeer?.(pid)).find(Boolean);
    if (!pm) return 'no-pm';
    const ctor = pm.constructor;
    if (!Array.isArray(ctor.FEATURES)) return 'no-features';
    if (!ctor.FEATURES.includes('history-sync-v1')) return 'already-absent';
    ctor.FEATURES = ctor.FEATURES.filter((f) => f !== 'history-sync-v1');
    return 'stripped';
  });
  const stripA = await strip(A);
  const stripB = await strip(B);
  const stripC = await strip(C);
  info(`feature strip results: A=${stripA} B=${stripB} C=${stripC}`);

  const contextD = await browser.newContext();
  const D = await contextD.newPage();
  configurePage(D);
  await joinRoom(D, BASE, code);
  await sleep(8000);
  const storedD = await storedMessages(D);
  const legacyLeak = storedD.filter((m) => allExpected.some((text) => m.text === text)).length;
  pass('legacy-peer join receives no history (pre-sync behavior exactly)',
    stripA === 'stripped' && stripB === 'stripped' && stripC === 'stripped' && legacyLeak === 0,
    `leaked=${legacyLeak} stripA=${stripA} stripB=${stripB} stripC=${stripC}`);
  const dRender = await renderedCount(D, probes[0].split('\n')[0]);
  pass('legacy-peer room renders empty of history', dRender === 0, `rows=${dRender}`);
  await contextD.close().catch(() => {});

  // Live traffic still works on the legacy-shaped links: the feature strip
  // must not have broken anything else.
  const legacyLive = `legacy-live-${run}`;
  await sendMessage(A, legacyLive);
  const legacyLiveMs = await waitForText(B, legacyLive, 15_000);
  pass('live traffic unaffected on feature-stripped links', legacyLiveMs !== null,
    legacyLiveMs === null ? 'timeout' : `${legacyLiveMs}ms`);

  // ------------------------------------------------------------------
  // 5. Terminal honesty: every byte-holder is gone. Tapping Retrieve on
  //    the second file's placeholder must END — never spin forever — with
  //    words that do not claim the bytes are gone when they are merely
  //    unreachable, and a way to try again when a device returns.
  // ------------------------------------------------------------------
  info('closing both byte-holding devices; the room behind C is empty');
  await contextA.close().catch(() => {});
  await contextB.close().catch(() => {});
  await sleep(2500);
  {
    const bubble = C.locator('[data-message-row]', { hasText: file2Name }).first();
    const retrieveBtn = bubble.getByTestId('retrieve-transfer');
    let retrieveVisible = false;
    try {
      await retrieveBtn.waitFor({ state: 'visible', timeout: 8_000 });
      retrieveVisible = true;
    } catch { /* reported below */ }
    pass('unreachable file placeholder still offers the explicit retrieve action', retrieveVisible);
    if (retrieveVisible) {
      await retrieveBtn.click();
      // Worst case is the bounded answer-wait per candidate: send-failures
      // advance fast, silent voids cost the honest timeout each. Either way
      // the chain must END inside this budget.
      const started = Date.now();
      let terminal = '';
      let note = '';
      while (Date.now() - started < 60_000) {
        const live = await C.evaluate(() => window.__sharetextDebug?.getMessages?.() ?? []).catch(() => []);
        const fm = live.find((m) => m.attachment?.name === file2Name);
        terminal = fm?.attachment?.status ?? 'absent';
        note = fm?.attachment?.note ?? '';
        if (terminal === 'complete' || terminal === 'failed') break;
        await sleep(500);
      }
      pass('retrieve with no byte-holders terminates (never spins forever)',
        terminal === 'failed' && ['resend-unavailable', 'resend-unreachable', 'resend-no-answer'].includes(note),
        `end status=${terminal} note=${note}`);
      // The words on the bubble must be the honest kind: unreachable or
      // unanswered — or definitively unavailable — never a success claim.
      const bubbleText = (await bubble.textContent().catch(() => '')) || '';
      pass('terminal retrieve wording is honest',
        /couldn't reach the other device|no answer from the other device|no longer has this file/i.test(bubbleText),
        `bubble="${bubbleText.slice(0, 120)}"`);
      // Because unreachable is not a verdict on the bytes, a way back must
      // exist: the retry action stays on the bubble.
      let retryVisible = false;
      try {
        await bubble.getByTestId('retry').waitFor({ state: 'visible', timeout: 8_000 });
        retryVisible = true;
      } catch { /* reported below */ }
      pass('terminal retrieve stays retryable for when a device returns', retryVisible);
    }
  }

  // ------------------------------------------------------------------
  // Console hygiene: no page errors anywhere.
  // ------------------------------------------------------------------
  const realErrors = (list) => list.filter((l) => l.includes('pageerror') || l.includes(' error:'));
  pass('no page errors on A', realErrors(errorsA).length === 0, realErrors(errorsA).slice(0, 2).join(' | '));
  pass('no page errors on B', realErrors(errorsB).length === 0, realErrors(errorsB).slice(0, 2).join(' | '));
  pass('no page errors on C', realErrors(errorsC).length === 0, realErrors(errorsC).slice(0, 2).join(' | '));

  await contextA.close().catch(() => {});
  await contextB.close().catch(() => {});
  await contextC.close().catch(() => { /* already closed */ });
} catch (error) {
  failures++;
  console.error(`FATAL ${error?.stack || error}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  stop();
}

console.log(failures === 0
  ? 'RESULT PASS — blind-join sync, exactly-once resume, order, byte fidelity, lazy files, and legacy behavior verified'
  : `RESULT FAIL — ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
