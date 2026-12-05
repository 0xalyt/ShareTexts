/**
 * verify-multidevice.mjs — the circle with THREE devices, not two.
 *
 * Everything before this gate paired two browsers and called the circle
 * proven. But a circle is a fan-out system: up to a dozen devices, joining
 * one at a time through single-use invites, some online, some asleep in
 * bags. The questions that only appear at three:
 *
 *   - does every member receive every item exactly once, in order?
 *   - does an offline device's backlog wait for it, sealed, in the mailbox?
 *   - do the acks of one device never stand in for the acks of another?
 *   - does the mailbox hold an item until every member has it — and does
 *     the sender's receipt not wait for the slowest device?
 *
 * Three real browser profiles, chained single-use invites, the production
 * Worker. Every step drives the shipped circle modules by hand — no sleeps
 * where a direct pass answer exists, so the gate is deterministic.
 */
import { launch, pairDevices, closeDevices, CIRCLE } from './lib/two-devices.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Circle tests never touch the Express/socket.io backend — every call goes
 * to the production Worker. Spawning the full `server.ts` stack (tsx
 * compiling 1800 lines, socket.io, helmet, the works) to serve a few TS
 * modules is what made the harness time out on a contended machine: the
 * process burned minutes of CPU before its event loop could answer anyone.
 * Plain vite serves the same modules for a fraction of the cost.
 */
async function startViteOnly(port, label) {
  mkdirSync('audit/tmp', { recursive: true });
  const logFd = openSync(`audit/tmp/${label}-server.log`, 'a');
  const server = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--config', 'vite.test.config.ts'], {
    shell: true,
    env: { ...process.env },
    stdio: ['ignore', logFd, logFd],
  });
  const BASE = `http://localhost:${port}`;
  const stop = () => {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        process.kill(-server.pid, 'SIGTERM');
      }
    } catch {
      /* already gone */
    }
  };
  let up = false;
  // On a contended machine vite's first-request transform burst can burn for
  // minutes before the event loop answers anyone. The compilation is
  // one-time per server process — patience, not redesign.
  for (let i = 0; i < 480 && !up; i += 1) {
    try {
      const res = await fetch(BASE, { signal: AbortSignal.timeout(2500) });
      up = res.ok;
    } catch {
      /* not yet */
    }
    if (!up) await sleep(1000);
  }
  if (!up) {
    stop();
    throw new Error(`vite never answered on ${BASE}`);
  }
  return { BASE, stop };
}

const PORT = 3183;
let passed = 0;
let failed = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; failures.push(name); console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}
function info(text) { console.log(`INFO  ${text}`); }

/** Join one more device into an existing circle, approved by the inviter page. */
async function chainJoin({ browser, base, circleId, inviter }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/test-shell.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => {
    await import('/src/lib/circle/keys.ts');
    await import('/src/lib/circle/outbox.ts');
    await import('/src/lib/circle/inbox.ts');
  });

  // The inviting device opens a fresh single-use invite.
  const invite = await inviter.page.evaluate(async ({ circleId, CIRCLE }) => {
    const keys = await import('/src/lib/circle/keys.ts');
    const api = await import('/src/lib/circle/api.ts');
    const pairing = await import('/src/lib/circle/pairing.ts');
    const id = await keys.ensureDeviceIdentity();
    const client = new api.CircleClient(CIRCLE, id);
    return pairing.startInvite(client, circleId);
  }, { circleId, CIRCLE });

  const joiner = await page.evaluate(async ({ circleId, invite, CIRCLE }) => {
    const keys = await import('/src/lib/circle/keys.ts');
    const api = await import('/src/lib/circle/api.ts');
    const pairing = await import('/src/lib/circle/pairing.ts');
    const id = await keys.ensureDeviceIdentity();
    const client = new api.CircleClient(CIRCLE, id);
    const joined = await pairing.joinWithInvite(client, {
      circleId, inviteId: invite.inviteId, code: invite.code,
    });
    return { deviceId: id.deviceId, dhPub: id.dhPub, transcript: joined.transcript };
  }, { circleId, invite, CIRCLE });

  // The inviter approves — pendingJoiner returns the first waiter, and at
  // this moment the chain joiner is the only one.
  const approval = await inviter.page.evaluate(async ({ circleId, CIRCLE }) => {
    const keys = await import('/src/lib/circle/keys.ts');
    const api = await import('/src/lib/circle/api.ts');
    const pairing = await import('/src/lib/circle/pairing.ts');
    const store = await import('/src/lib/circle/store.ts');
    const id = await keys.ensureDeviceIdentity();
    const client = new api.CircleClient(CIRCLE, id);
    const pending = await pairing.pendingJoiner(client, circleId);
    if (!pending) throw new Error('NO_PENDING');
    const circle = await store.openStoredCircle(circleId);
    const keyRaw = await store.circleKeyBytes(circleId);
    const out = await pairing.approveJoiner({
      client, material: { circleId, keyRaw, key: circle.key }, joiner: pending, myDh: id.dh,
    });
    keyRaw.fill(0);
    return out;
  }, { circleId, CIRCLE });

  const inviterDhPub = await inviter.page.evaluate(async () => {
    const keys = await import('/src/lib/circle/keys.ts');
    const id = await keys.ensureDeviceIdentity();
    return id.dhPub;
  });

  const done = await page.evaluate(async ({ circleId, inviterDhPub, wrapped, epoch }) => {
    const keys = await import('/src/lib/circle/keys.ts');
    const pairing = await import('/src/lib/circle/pairing.ts');
    const seal = await import('/src/lib/circle/seal.ts');
    const store = await import('/src/lib/circle/store.ts');
    const id = await keys.ensureDeviceIdentity();
    const raw = await pairing.unwrapRawFromInviter(id.dh, inviterDhPub, wrapped, circleId);
    const key = await seal.importCircleKey(raw);
    await store.saveCircle({ circleId, epoch, createdAt: Date.now(), key, keyRaw: raw });
    return { deviceId: id.deviceId };
  }, { circleId, inviterDhPub, wrapped: approval.wrapped, epoch: approval.epoch });

  return { context, page, deviceId: done.deviceId };
}

/** Send text items from a device page, then run one outbox pass to completion. */
async function sendTexts(device, circleId, texts) {
  return device.page.evaluate(async ({ circleId, texts }) => {
    const outbox = await import('/src/lib/circle/outbox.ts');
    for (const text of texts) {
      await outbox.enqueue({ circleId, kind: 'text', text });
    }
    const run = await outbox.runOutbox();
    return { uploaded: run.uploaded, failed: run.failed };
  }, { circleId, texts });
}

/** One honest inbox pull on a device page; returns the text payloads in order. */
async function pullTexts(device, circleId) {
  const out = await device.page.evaluate(async (circleId) => {
    const inbox = await import('/src/lib/circle/inbox.ts');
    const results = await inbox.refreshInbox();
    const items = await inbox.inboxItems(circleId);
    return {
      texts: items
        .filter((i) => i.kind === 'text')
        .map((i) => ({ itemId: i.itemId, text: i.text })),
      // The pull's own testimony: per-circle errors and per-item skips with
      // the failure names, so a missing item says WHY it is missing.
      pull: (results ?? []).map((r) => ({
        circleId: r.circleId, received: r.received, error: r.error ?? null,
        skipped: r.skipped ?? [],
      })),
    };
  }, circleId);
  pullTexts.lastPull = out.pull;
  return out.texts;
}
pullTexts.lastPull = [];

/** Mailbox truth, seen from a member: item ids and who has acked what. */
async function mailboxState(device, circleId) {
  return device.page.evaluate(async ({ circleId, CIRCLE }) => {
    const keys = await import('/src/lib/circle/keys.ts');
    const api = await import('/src/lib/circle/api.ts');
    const id = await keys.ensureDeviceIdentity();
    const client = new api.CircleClient(CIRCLE, id);
    const { items } = await client.items(circleId);
    return items.map((i) => ({ itemId: i.itemId, acked: i.acked, fromDevice: i.fromDevice }));
  }, { circleId, CIRCLE });
}

async function main() {
  const server = await startViteOnly(PORT, 'multidevice');
  const browser = await launch();
  try {
    const pair = await pairDevices({ browser, base: server.BASE });
    const { circleId } = pair;
    const C = await chainJoin({ browser, base: server.BASE, circleId, inviter: pair.A });
    ok('three devices link through chained single-use invites',
      !!C.deviceId && C.deviceId !== pair.A.deviceId && C.deviceId !== pair.B.deviceId);
    info(`A=${pair.A.deviceId.slice(0, 8)} B=${pair.B.deviceId.slice(0, 8)} C=${C.deviceId.slice(0, 8)}`);

    // ── fan-out: one send, every member receives exactly once, in order ──
    const wave1 = ['one', 'two', 'three', 'four', 'five'];
    const sent1 = await sendTexts(pair.A, circleId, wave1);
    ok('five rapid items upload from A', sent1.uploaded === 5 && sent1.failed === 0, JSON.stringify(sent1));

    const bGot1 = (await pullTexts(pair.B, circleId)).map((i) => i.text);
    const cGot1 = (await pullTexts(C, circleId)).map((i) => i.text);
    ok('B receives all five in order', JSON.stringify(bGot1) === JSON.stringify(wave1), JSON.stringify(bGot1));
    ok('C receives all five in order', JSON.stringify(cGot1) === JSON.stringify(wave1), JSON.stringify(cGot1));

    // Exactly once: a second pull adds nothing and loses nothing.
    const bGot1Again = (await pullTexts(pair.B, circleId)).map((i) => i.text);
    ok('a second pull on B changes nothing — no duplicates, no loss',
      JSON.stringify(bGot1Again) === JSON.stringify(wave1), JSON.stringify(bGot1Again));

    // ── the mailbox tracks acks per device, never as a blur ──
    const state1 = await mailboxState(pair.A, circleId);
    const wave1Items = state1.filter((i) => i.fromDevice === pair.A.deviceId);
    const bothAcked = wave1Items.filter((i) => i.acked.includes(pair.B.deviceId) && i.acked.includes(C.deviceId));
    ok('mailbox shows B and C acks distinctly on every item',
      wave1Items.length >= 5 && bothAcked.length >= 5,
      `${bothAcked.length}/${wave1Items.length} items double-acked`);

    // ── sender receipt: delivered after the first ack, not the last ──
    const delivered = await pair.A.page.evaluate(async () => {
      const outbox = await import('/src/lib/circle/outbox.ts');
      await outbox.syncDelivered();
      const items = await outbox.outboxItems();
      return items.map((i) => i.state);
    });
    ok('sender sees delivered once at least one member has it',
      delivered.filter((s) => s === 'delivered' || s === 'seen').length >= 5,
      JSON.stringify(delivered));

    // ── offline backlog: C goes dark, A keeps sending ──
    await C.context.setOffline(true);
    const wave2 = ['six', 'seven', 'eight'];
    const sent2 = await sendTexts(pair.A, circleId, wave2);
    ok('three more items upload while C is offline', sent2.uploaded === 3 && sent2.failed === 0, JSON.stringify(sent2));

    const bGot2 = (await pullTexts(pair.B, circleId)).map((i) => i.text);
    ok('B receives the second wave while C is offline',
      JSON.stringify(bGot2) === JSON.stringify([...wave1, ...wave2]),
      `${JSON.stringify(bGot2)} pull=${JSON.stringify(pullTexts.lastPull)}`);

    const state2 = await mailboxState(pair.A, circleId);
    // The mailbox listing is newest-first: the three freshest are the wave.
    const wave2Items = state2.filter((i) => i.fromDevice === pair.A.deviceId).slice(0, 3);
    const waitingOnC = wave2Items.filter((i) => i.acked.includes(pair.B.deviceId) && !i.acked.includes(C.deviceId));
    ok('mailbox holds the second wave for C — B acked, C has not',
      wave2Items.length === 3 && waitingOnC.length === 3,
      `${waitingOnC.length}/3 waiting, items still present=${wave2Items.length}`);

    // ── the return: C wakes and the backlog is there, exactly once ──
    await C.context.setOffline(false);
    const cGotAll = (await pullTexts(C, circleId)).map((i) => i.text);
    ok('C receives the full backlog in order after waking',
      JSON.stringify(cGotAll) === JSON.stringify([...wave1, ...wave2]), JSON.stringify(cGotAll));

    const state3 = await mailboxState(pair.A, circleId);
    const fullyAcked = state3.filter((i) => i.fromDevice === pair.A.deviceId)
      .filter((i) => i.acked.includes(pair.B.deviceId) && i.acked.includes(C.deviceId));
    ok("every item now carries both member acks — nothing acked on C's behalf while it was offline",
      fullyAcked.length >= 8, `${fullyAcked.length}/8 fully acked`);

    // ── cross-device: C sends, A and B both receive ──
    const sent3 = await sendTexts(C, circleId, ['from-c']);
    ok('C can send into the circle it chained into', sent3.uploaded === 1 && sent3.failed === 0, JSON.stringify(sent3));
    const aGot = (await pullTexts(pair.A, circleId)).map((i) => i.text);
    const bGot3 = (await pullTexts(pair.B, circleId)).map((i) => i.text);
    ok('A receives from C', aGot.includes('from-c'), JSON.stringify(aGot));
    ok('B receives from C', bGot3.includes('from-c'), JSON.stringify(bGot3));

    await C.context.close().catch(() => {});
    await closeDevices(pair);
  } finally {
    await browser.close().catch(() => {});
    server.stop();
  }

  console.log(`\n${passed} passed, ${failed} failed · worker ${new URL(CIRCLE).host}`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
