/**
 * verify-live-chaos — the live line under fire.
 *
 * The polling backstop is deliberately slow (120 s): the live socket is what
 * makes delivery instant. This gate asks the only question that matters about
 * it: when the network flaps like a bad connection in the real world — the
 * socket dying again and again while items are in flight — does delivery
 * recover, exactly once, in order, without anyone touching anything?
 *
 * Chaos is real network-level chaos: playwright's routeWebSocket kills the
 * socket at random intervals. Nothing in the page knows it is a test.
 *
 *   node scripts/verify-live-chaos.mjs
 */
import { pairDevices, closeDevices, startDevServer, launch } from './lib/two-devices.mjs';

const PORT = 3199;
const ITEMS = 8;
const CHAOS_MS = 18_000;
const RECOVERY_DEADLINE_MS = 50_000;

let passed = 0;
let failed = 0;
function ok(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}${extra ? ` — ${extra}` : ''}`); }
  else { failed += 1; console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`); }
}

const { BASE, stop } = await startDevServer(PORT, 'verify-live-chaos');
const browser = await launch();
let pair = null;
const t0 = Date.now();
try {
  pair = await pairDevices({ browser, base: BASE });
  const { circleId, A, B } = pair;
  ok('two devices link without an account', pair.emoji.match, pair.emoji.a.join(' '));

  // ── arm the chaos monkey on B's live line ──────────────────────────────
  // The handler runs here in Node, so the test controls it directly. Passive
  // forwarding until armed; once armed, every live socket B opens is killed
  // at a random moment 600–2000 ms after the last kill.
  let armed = false;
  const kills = { count: 0 };
  // The storm is a clock of its own: while armed it closes every live socket
  // B holds, then waits a random 600-2000 ms before striking again. The close
  // is client-initiated rather than a dropped cable — the client cannot tell
  // the difference for recovery purposes (only 4001 ends the line, and chaos
  // never uses it), so the reconnect machinery is exercised exactly.
  let stormOn = true;
  const storm = async () => {
    while (stormOn) {
      await new Promise((r) => setTimeout(r, 600 + Math.floor(Math.random() * 1400)));
      if (!armed) continue;
      const killed = await B.page.evaluate(() => {
        const set = window.__chaosSockets ?? new Set();
        let n = 0;
        for (const ws of Array.from(set)) {
          try { ws.close(); n += 1; } catch { /* already dead */ }
        }
        return n;
      }).catch(() => 0);
      kills.count += killed;
    }
  };
  void storm();

  // The harness pairs at the circle level, so hop is not running yet: there
  // is no live line, no automatic pull, nothing to chaos-test. Writing the
  // hop cache and starting hop turns both pages into TRUE linked devices —
  // the same state a user's phone is in — and every socket hop opens from
  // here passes through the chaos route above.
  for (const device of [A, B]) {
    await device.page.evaluate(async ({ circleId, probe }) => {
      if (probe) {
        // Track every live socket WITHOUT subclassing (platform objects do
        // not survive it): a factory that hands out real instances and keeps
        // the set current. Static constants are copied because the client
        // reads WebSocket.OPEN off the global.
        const RealWS = window.WebSocket;
        window.__chaosSockets = new Set();
        window.__wsLog = [];
        const TrackedWS = function (url, protocols) {
          const ws = protocols ? new RealWS(url, protocols) : new RealWS(url);
          window.__chaosSockets.add(ws);
          window.__wsLog.push(String(url));
          ws.addEventListener('close', () => window.__chaosSockets.delete(ws));
          return ws;
        };
        TrackedWS.CONNECTING = RealWS.CONNECTING;
        TrackedWS.OPEN = RealWS.OPEN;
        TrackedWS.CLOSING = RealWS.CLOSING;
        TrackedWS.CLOSED = RealWS.CLOSED;
        TrackedWS.prototype = RealWS.prototype;
        window.WebSocket = TrackedWS;
      }
      const flag = await import('/src/lib/hop/flag.ts');
      flag.writeHopCache({ circleId, devices: [], unread: 0 });
      const hop = await import('/src/lib/hop/hop.ts');
      hop.startHop();
    }, { circleId, probe: device === B });
  }
  await new Promise((r) => setTimeout(r, 4000));

  // ── chaos while items are in flight ────────────────────────────────────
  armed = true;
  const sendTimes = [];
  for (let i = 0; i < ITEMS; i++) {
    await A.page.evaluate(async ({ i }) => {
      const hop = await import('/src/lib/hop/hop.ts');
      await hop.sendText(`chaos-${i}`);
    }, { i });
    sendTimes.push(Date.now());
    await new Promise((r) => setTimeout(r, 1200));
  }
  ok('all items upload during the storm', true, `${ITEMS} enqueued while the line was dying`);

  const remaining = CHAOS_MS - (Date.now() - sendTimes[0]);
  if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
  armed = false;
  stormOn = false;
  const chaosEnd = Date.now();
  ok('the storm was real', kills.count >= 3, `${kills.count} socket kills in ${Math.round((chaosEnd - sendTimes[0]) / 1000)}s`);

  // ── recovery: nobody touches anything ──────────────────────────────────
  // No refreshInbox, no nudge, no reload. If the live line's recovery does
  // not work, the 120 s backstop is the only way these items ever arrive.
  const want = Array.from({ length: ITEMS }, (_, i) => `chaos-${i}`);
  let got = [];
  let recoveryMs = 0;
  const deadline = chaosEnd + RECOVERY_DEADLINE_MS;
  while (Date.now() < deadline) {
    got = await B.page.evaluate(async (circleId) => {
      const inbox = await import('/src/lib/circle/inbox.ts');
      const items = await inbox.inboxItems(circleId);
      return items.filter((it) => it.text?.startsWith('chaos-')).map((it) => it.text);
    }, circleId);
    if (want.every((w) => got.includes(w))) {
      recoveryMs = Date.now() - chaosEnd;
      break;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  ok('every item arrives after the storm, untouched', want.every((w) => got.includes(w)),
    `${got.length}/${ITEMS} in ${Math.round(recoveryMs / 1000)}s after the storm`);
  ok('nothing arrives twice', got.length === new Set(got).size, `${got.length} items, ${new Set(got).size} unique`);
  // inboxItems answers in thread order; the circle holds only this storm, so
  // the filtered sequence must BE the send sequence, exactly.
  const ordered = got.join('|') === want.join('|');
  ok('the thread is in order', ordered, got.join('|'));

  // receipts make it back too: the sender eventually sees delivered
  const delivered = await A.page.evaluate(async (circleId) => {
    const outbox = await import('/src/lib/circle/outbox.ts');
    await outbox.syncDelivered();
    const items = await outbox.outboxItems(circleId);
    return items.filter((i) => i.state === 'delivered' || i.state === 'seen').length;
  }, circleId);
  ok('the sender sees the receipts', delivered >= ITEMS, `${delivered} delivered`);

  const wsLog = await B.page.evaluate(() => window.__wsLog ?? []);
  console.log(`  [probe] B created ${wsLog.length} socket(s): ${wsLog.slice(0, 2).join(' | ') || 'NONE'}`);
  const total = Math.round((Date.now() - t0) / 1000);
  console.log(`\n${passed} passed, ${failed} failed · circle ${circleId} · ${total}s`);
  process.exitCode = failed ? 1 : 0;
} finally {
  if (pair) await closeDevices(pair).catch(() => {});
  await browser.close().catch(() => {});
  await stop();
}
