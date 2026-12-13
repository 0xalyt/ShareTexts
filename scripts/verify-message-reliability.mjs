#!/usr/bin/env node
/**
 * verify-message-reliability — the permanent grace-window gate.
 *
 * Real app, real browser profiles, real local Cloudflare Worker/DO:
 *   1. kill the peer's network inside the Worker's 60s seat grace, send at
 *      +3/+20/+45s, restore before eviction — every text arrives exactly once,
 *      in sender order, byte-identical;
 *   2. reload the SENDER while its outbox is pending — the durable row still
 *      flushes after the peer returns;
 *   3. age one pending row to its durability horizon while the peer never returns —
 *      it becomes an honest terminal failure, never phantom sent/delivered;
 *   4. prove the durable outbox count cap refuses overflow honestly.
 *
 * The timer manipulation in (3) is deliberate: the production backstop is days,
 * so the gate moves the durable row's expiresAt instead of weakening the
 * product constant for a test.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { launchBrowser, sleep } from './lib.mjs';
import { pairDevices, sendMessage, waitForText, watchConsole } from './lib/flow.mjs';

// A gate-owned high port. Randomness avoids inheriting an orphaned listener
// from a crashed earlier run (the exact failure that made a stale HMR server
// impersonate this gate once). Override only when debugging.
const PORT = process.env.MESSAGE_RELIABILITY_PORT || String(3400 + Math.floor(Math.random() * 4200));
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
// The gate owns its timing; unrelated agent edits must not full-reload a page
// in the middle of the +20s/+45s grace probes.
process.env.DISABLE_HMR = 'true';
async function startVite() {
  mkdirSync('audit/tmp', { recursive: true });
  const logFd = openSync('audit/tmp/verify-message-reliability-server.log', 'a');
  // Vite alone, not the Socket.IO dev server: the gate must exercise the real
  // Cloudflare Worker/DO transport. Spawning vite.js directly (rather than an
  // npm shell) also makes cleanup ownership exact on Windows.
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

async function outboxRows(page) {
  return page.evaluate(async () => new Promise((resolve) => {
    const req = indexedDB.open('sharetext-transfers');
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('messageOutbox')) { db.close(); resolve([]); return; }
      const tx = db.transaction('messageOutbox', 'readonly');
      const all = tx.objectStore('messageOutbox').getAll();
      all.onsuccess = () => resolve((all.result || []).filter((row) => row.kind === 'message'));
      all.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    };
  }));
}

async function expireOutboxRow(page, key) {
  return page.evaluate(async (key) => {
    const work = new Promise((resolve) => {
      const req = indexedDB.open('sharetext-transfers');
      req.onerror = () => resolve(false);
      req.onsuccess = () => {
        const db = req.result;
        const finish = (ok) => { try { db.close(); } catch { /* already closed */ } resolve(ok); };
        if (!db.objectStoreNames.contains('messageOutbox')) { finish(false); return; }
        const tx = db.transaction('messageOutbox', 'readwrite');
        const store = tx.objectStore('messageOutbox');
        const get = store.get(key);
        get.onerror = () => finish(false);
        get.onsuccess = () => {
          if (!get.result) { finish(false); return; }
          const put = store.put({ ...get.result, expiresAt: Date.now() - 1 });
          put.onsuccess = () => finish(true);
          put.onerror = () => finish(false);
        };
        tx.onerror = () => finish(false);
        tx.onabort = () => finish(false);
      };
    });
    // Never let an IndexedDB transaction stall turn a product bug into a
    // harness hang: failure is a gate failure, not an infinite wait.
    return Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(false), 5000))]);
  }, String(key));
}

async function waitForStored(page, predicate, timeoutMs, label) {
  const started = Date.now();
  let last = [];
  while (Date.now() - started < timeoutMs) {
    last = await storedMessages(page).catch(() => []);
    if (predicate(last)) return last;
    await sleep(300);
  }
  throw new Error(`${label} timed out; stored messages=${JSON.stringify(last.map((m) => ({ text: m.text, delivery: m.delivery, delivered: m.delivered, recips: m.textRecipients })).slice(-8))}`);
}

async function renderedCount(page, text) {
  return page.evaluate((needle) => [...document.querySelectorAll('[data-message-row]')]
    .filter((row) => (row.textContent || '').includes(needle)).length, text);
}

async function waitForExactRender(page, text, timeoutMs = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if ((await renderedCount(page, text).catch(() => 0)) === 1) return true;
    await sleep(300);
  }
  return false;
}

function recipientStates(messages, text) {
  const msg = messages.find((m) => m.text === text && m.sender === 'me');
  return msg?.textRecipients?.map((r) => ({ state: r.state, delivered: !!r.delivered, error: r.error })) ?? [];
}

const errorsA = [];
const errorsB = [];
let browser;
try {
  browser = await launchBrowser();
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const A = await contextA.newPage();
  let B = await contextB.newPage();
  // A fresh gate-owned port means a fresh Vite transform pipeline; on a
  // contended machine the first full app graph can exceed Playwright's 30s
  // navigation default. That is harness warmup, not product behavior.
  const configurePage = (page) => {
    page.setDefaultTimeout(90_000);
    page.setDefaultNavigationTimeout(90_000);
  };
  for (const page of [A, B]) configurePage(page);
  watchConsole(A, errorsA, 'A');
  watchConsole(B, errorsB, 'B');

  // Chromium offline emulation does not reliably kill an already-established
  // localhost WebRTC path. Closing the peer's page DOES close its room socket
  // and every RTCPeerConnection; reopening in the same profile is the honest
  // version of the reported failure (a dead peer inside the Worker's seat
  // grace), not a simulation of one.
  let bOpen = true;
  const closeB = async () => {
    if (!bOpen) return;
    bOpen = false;
    await B.close({ runBeforeUnload: true }).catch(() => {});
  };
  const reopenB = async () => {
    if (bOpen) return;
    B = await contextB.newPage();
    bOpen = true;
    configurePage(B);
    watchConsole(B, errorsB, 'B');
    await B.goto(BASE, { waitUntil: 'domcontentloaded' });
    await B.getByTestId('composer').first().waitFor({ timeout: 60_000 });
  };

  info(`pairing two real browser profiles against ${BASE}`);
  const { code } = await pairDevices(A, B, BASE);
  pass('pairing completes', /^\d{6}$/.test(code), code);
  await sleep(1500); // let both transports report their true initial shape

  const run = Date.now().toString(36);
  const graceTexts = [
    `grace-0-${run} héllo 😀 مرحبا`,
    `grace-1-${run}\taligned column`,
    `grace-2-${run}\nsecond line — byte fidelity`,
  ];

  // ---------------------------------------------------------------------
  // 1. The original silent-destruction window: dead transport, live seat.
  // ---------------------------------------------------------------------
  info('dropping device B while the Worker keeps its seat for 60 seconds');
  const offlineAt = Date.now();
  await closeB();
  const sendAt = async (offsetSeconds, text) => {
    const target = offlineAt + offsetSeconds * 1000;
    const delay = target - Date.now();
    if (delay > 0) await sleep(delay);
    await sendMessage(A, text);
  };
  await sendAt(3, graceTexts[0]);
  await sleep(500);

  // The UI is synchronous but room history persistence is deliberately
  // debounced (~300ms). Wait for the durable snapshot instead of sampling one
  // fragile millisecond and mistaking a harness race for a product state.
  let messages = await waitForStored(A, (all) => all.some((m) => m.text === graceTexts[0] && m.sender === 'me'), 6_000, 'first queued message snapshot');
  const early = recipientStates(messages, graceTexts[0]);
  pass('grace +3s text is honestly queued/sending, not claimed sent',
    early.length > 0 && early.every((r) => !r.delivered && r.state !== 'sent'), JSON.stringify(early));
  const earlyOutbox = await outboxRows(A);
  pass('grace +3s text has a durable outbox row',
    earlyOutbox.some((row) => (row.payload || '').includes(graceTexts[0].slice(0, 12))), `rows=${earlyOutbox.length}`);

  await sendAt(20, graceTexts[1]);
  await sendAt(45, graceTexts[2]);
  info('restoring device B before the 60-second seat eviction');
  const restoreDelay = offlineAt + 52_000 - Date.now();
  if (restoreDelay > 0) await sleep(restoreDelay);
  await reopenB();

  const graceArrivals = [];
  for (const text of graceTexts) {
    const arrivedMs = await waitForText(B, text, 45_000);
    graceArrivals.push(arrivedMs);
    pass(`grace text arrives after rejoin: ${text.slice(0, 18)}`, arrivedMs !== null,
      arrivedMs === null ? 'timeout' : `${arrivedMs}ms`);
  }

  // Exactly once means exactly one rendered bubble and exactly one stored copy.
  await sleep(1000);
  for (const text of graceTexts) {
    const count = await renderedCount(B, text);
    pass(`grace text rendered exactly once: ${text.slice(0, 18)}`, count === 1, `count=${count}`);
    const stored = await storedMessages(B);
    const storedCount = stored.filter((m) => m.text === text && m.sender === 'partner').length;
    pass(`grace text persisted exactly once: ${text.slice(0, 18)}`, storedCount === 1, `count=${storedCount}`);
  }

  const bStored = await storedMessages(B);
  const indexes = graceTexts.map((text) => bStored.findIndex((m) => m.text === text && m.sender === 'partner'));
  pass('grace texts preserve original sender order',
    indexes.every((idx) => idx >= 0) && indexes[0] < indexes[1] && indexes[1] < indexes[2],
    `indexes=${indexes.join(',')}`);
  pass('grace texts arrive byte-identically',
    graceTexts.every((text) => bStored.some((m) => m.sender === 'partner' && m.text === text)),
    'exact UTF-8/newline/tab comparison in localStorage');

  messages = await waitForStored(A, (all) => graceTexts.every((text) => {
    const msg = all.find((m) => m.text === text && m.sender === 'me');
    return msg?.textRecipients?.some((r) => r.delivered || r.state === 'sent');
  }), 20_000, 'sender acknowledgements');
  pass('all grace texts carry encrypted acknowledgements', true,
    graceTexts.map((text) => `${text.slice(7, 8)}:${JSON.stringify(recipientStates(messages, text))}`).join(' '));
  let remainingGrace = [];
  const retireStarted = Date.now();
  while (Date.now() - retireStarted < 12_000) {
    remainingGrace = (await outboxRows(A)).filter((row) => graceTexts.some((text) => (row.payload || '').includes(text.slice(0, 12))));
    if (remainingGrace.length === 0) break;
    await sleep(300);
  }
  pass('acknowledged grace rows leave the durable outbox', remainingGrace.length === 0,
    remainingGrace.length ? remainingGrace.map((row) => `${row.messageId?.slice(0, 8)} seq${row.seq} ${row.state}`).join('|') : 'retired');

  // Interleave another drop/return with a live send: the pending earlier row
  // must not overtake or duplicate the later one.
  info('flap test: queue one text, reconnect, immediately send another');
  const flap1 = `flap-1-${run}`;
  const flap2 = `flap-2-${run}`;
  await closeB();
  await sleep(1200);
  await sendMessage(A, flap1);
  await sleep(2500);
  await reopenB();
  await sleep(700);
  await sendMessage(A, flap2);
  pass('flap first text arrives', (await waitForText(B, flap1, 30_000)) !== null);
  pass('flap second text arrives', (await waitForText(B, flap2, 30_000)) !== null);
  await sleep(800);
  pass('flap texts rendered exactly once each',
    (await renderedCount(B, flap1)) === 1 && (await renderedCount(B, flap2)) === 1);
  const flapStored = await storedMessages(B);
  const fi1 = flapStored.findIndex((m) => m.text === flap1);
  const fi2 = flapStored.findIndex((m) => m.text === flap2);
  pass('flap ordering is preserved across reconnect', fi1 >= 0 && fi2 >= 0 && fi1 < fi2, `${fi1}<${fi2}`);

  // ---------------------------------------------------------------------
  // 2. Sender reload: persistence is the product, not a best-effort cache.
  // ---------------------------------------------------------------------
  info('sender-reload test: durable row must survive the sender losing its page');
  const reloadText = `reload-${run} — survives sender reload`;
  await closeB();
  await sleep(1000);
  await sendMessage(A, reloadText);
  const reloadStarted = Date.now();
  let pendingReload = [];
  while (Date.now() - reloadStarted < 10_000) {
    pendingReload = await outboxRows(A);
    if (pendingReload.some((row) => (row.payload || '').includes(reloadText.slice(0, 12)))) break;
    await sleep(300);
  }
  pass('reload text is durable before the sender reloads',
    pendingReload.some((row) => (row.payload || '').includes(reloadText.slice(0, 12))),
    `rows=${pendingReload.length}`);

  await A.reload({ waitUntil: 'domcontentloaded' });
  await A.getByTestId('composer').first().waitFor({ timeout: 30_000 });
  const rowsAfterReload = await outboxRows(A);
  pass('outbox row survives sender reload',
    rowsAfterReload.some((row) => (row.payload || '').includes(reloadText.slice(0, 12))),
    `rows=${rowsAfterReload.length}`);
  const aAfterReload = await storedMessages(A);
  const reloadStates = recipientStates(aAfterReload, reloadText);
  pass('restored sender does not claim sent/delivered before peer return',
    reloadStates.length === 0 || reloadStates.every((r) => !r.delivered && r.state !== 'sent'),
    JSON.stringify(reloadStates));

  await sleep(2500);
  await reopenB();
  pass('reload text arrives after peer return', (await waitForText(B, reloadText, 35_000)) !== null);
  await sleep(800);
  pass('reload text rendered exactly once', (await renderedCount(B, reloadText)) === 1);
  const reloadStored = await storedMessages(B);
  pass('reload text is byte-identical', reloadStored.some((m) => m.sender === 'partner' && m.text === reloadText));
  const ackedReload = await waitForStored(A, (all) => {
    const msg = all.find((m) => m.text === reloadText && m.sender === 'me');
    return msg?.textRecipients?.some((r) => r.delivered || r.state === 'sent');
  }, 15_000, 'reload acknowledgement');
  pass('reload text receives acknowledgement after rejoin', true, JSON.stringify(recipientStates(ackedReload, reloadText)));

  // ---------------------------------------------------------------------
  // 3. Never-returning peer: the row reaches the room horizon and fails.
  // ---------------------------------------------------------------------
  info('terminal test: peer never returns and the durable row reaches room expiry');
  const terminalText = `terminal-${run} — never claim success`;
  await closeB();
  await sleep(1000);
  await sendMessage(A, terminalText);
  let terminalRow = null;
  const terminalStarted = Date.now();
  while (Date.now() - terminalStarted < 10_000 && !terminalRow) {
    terminalRow = (await outboxRows(A)).find((row) => (row.payload || '').includes(terminalText.slice(0, 12))) || null;
    if (!terminalRow) await sleep(300);
  }
  pass('terminal text starts as a durable waiting row', !!terminalRow, terminalRow ? `state=${terminalRow.state}` : 'missing');
  if (terminalRow) {
    pass('terminal row can be aged to expiry for the gate', await expireOutboxRow(A, terminalRow.key));
  }
  const terminalMessages = await waitForStored(A, (all) => {
    const msg = all.find((m) => m.text === terminalText && m.sender === 'me');
    return msg?.delivery === 'failed' && msg?.textRecipients?.some((r) => r.state === 'failed' && r.error === 'expired');
  }, 50_000, 'terminal expiry');
  const terminalMsg = terminalMessages.find((m) => m.text === terminalText && m.sender === 'me');
  pass('never-returning peer produces honest terminal failure',
    !!terminalMsg && !terminalMsg.delivered && !terminalMsg.seen,
    JSON.stringify(terminalMsg?.textRecipients));
  const terminalLeft = await outboxRows(A);
  pass('expired terminal row is swept from durable outbox',
    !terminalLeft.some((row) => (row.payload || '').includes(terminalText.slice(0, 12))),
    `rows=${terminalLeft.length}`);

  // ---------------------------------------------------------------------
  // 4. Capacity discipline: overflow is a local failure, never silent loss.
  // ---------------------------------------------------------------------
  const capProbe = await A.evaluate(async () => {
    const store = await import('/src/lib/transferStore.ts');
    let roomId = null;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (!key.startsWith('sharetext.session.v1')) continue;
      try { roomId = JSON.parse(localStorage.getItem(key) || 'null')?.roomId || roomId; } catch { /* ignore */ }
    }
    if (!roomId) return { error: 'no roomId' };
    const recipientId = 'cap-probe';
    let refused = null;
    for (let i = 0; i < 205; i += 1) {
      const payload = JSON.stringify({ kind: 'reliable_text', messageId: `cap-${i}`, seq: i + 1, payload: { text: 'x' } });
      const result = await store.enqueueMessageOutbox({
        roomId, recipientId, messageId: `cap-${i}`, payloadForSeq: () => payload, expiresAt: Date.now() + 60_000,
      });
      if (!result.ok) { refused = { at: i, reason: result.reason }; break; }
    }
    // Probe rows share the room scope, so clean only rows this probe owns by key prefix.
    const rows = await store.listMessageOutbox(roomId);
    for (const row of rows.filter((r) => r.recipientId === recipientId)) await store.deleteMessageOutbox(row.key);
    return { refused, remainingProbeRows: (await store.listMessageOutbox(roomId)).filter((r) => r.recipientId === recipientId).length };
  });
  pass('outbox count cap refuses overflow honestly',
    capProbe.refused?.reason === 'count-cap' && capProbe.refused.at === 200 && capProbe.remainingProbeRows === 0,
    JSON.stringify(capProbe));

  const fatalConsole = [...errorsA, ...errorsB].filter((line) => line.includes('pageerror'));
  pass('no browser page errors during the reliability gate', fatalConsole.length === 0,
    fatalConsole.slice(0, 3).join(' | ') || 'clean');

  await contextA.close().catch(() => {});
  await contextB.close().catch(() => {});
} catch (error) {
  failures += 1;
  console.error(`FATAL ${error?.stack || error}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  stop();
}

if (failures > 0) {
  console.error(`RESULT FAIL — ${failures} reliability assertion(s) failed`);
  process.exit(1);
}
console.log('RESULT PASS — grace-window, ordering, byte fidelity, sender reload, terminal expiry, and outbox bounds verified');
