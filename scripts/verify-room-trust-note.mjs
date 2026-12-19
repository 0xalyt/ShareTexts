// The room's trust note must tell the truth about the room the device
// ACTUALLY settled — never the era the marketing copy wishes for.
//
// Why this gate exists: the production signalling worker is a pre-v2 deploy
// (verified against the live site 2026-12-18: creates arrive v2-shaped, acks
// come back without credentialVersion/memberKeys). In a v1 room the content
// key is the server-minted room secret — the relay can read what it forwards —
// so the note 'End-to-end encrypted' is a lie there. The honest degradation:
// v2-settled rooms claim end-to-end, anything else claims transit encryption.
//
// Scenario 1 (control): a normal create against the era-matched local worker
// settles v2 — the note claims end-to-end.
// Scenario 2 (production reality): the create ack is rewritten to the v1 shape
// the production worker answers with (same routeWebSocket surgery as the
// landing-QR race regression) — the note must degrade to transit encryption.
import assert from 'node:assert/strict';
import { launchBrowser, URL, gotoPage, readLiveCode, waitForChat } from './lib.mjs';

const E2E = 'End-to-end encrypted. Gone when the room closes.';
const TRANSIT = 'Encrypted in transit. Gone when the room closes.';

const browser = await launchBrowser();
try {
  // ── control: a v2-settled room claims end-to-end ────────────────────────
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a = await ctxA.newPage();
  await gotoPage(a, URL, { waitUntil: 'domcontentloaded' });
  await a.getByTestId('home-send').click();
  await a.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(a);
  const ctxA2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a2 = await ctxA2.newPage();
  await gotoPage(a2, URL, { waitUntil: 'domcontentloaded' });
  await a2.getByTestId('home-receive').click();
  await a2.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(a, 'A');
  const trustA = a.getByTestId('rail-trust-note');
  await trustA.waitFor({ timeout: 15000 });
  const textA = (await trustA.textContent()).trim();
  assert.equal(textA, E2E, `v2 room must claim end-to-end, got: ${textA}`);
  console.log('PASS v2-settled room claims end-to-end encryption');
  await ctxA.close();
  await ctxA2.close();

  // ── production reality: a v1-settled room degrades honestly ─────────────
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const b = await ctxB.newPage();
  // The room is created v2 and stays v2 at the worker, so the join flow
  // completes with full creator participation. Only the JOINER'S ack is
  // rewritten to the v1 shape — exactly what an old cached client (or a
  // pre-deploy production worker) settles. The joiner's note must degrade
  // to transit encryption even while the room itself is v2 for everyone else.
  const v1ifyJoiner = async page => {
    const ackIds = new Set();
    await page.context().routeWebSocket(url => url.searchParams.has('room'), socket => {
      const server = socket.connectToServer();
      // Binary frames are the encrypted content lanes — never parse, never
      // re-serialize: pass the exact bytes through or pairing dies in the proxy.
      const parse = raw => {
        if (typeof raw !== 'string') return null;
        try { return JSON.parse(raw); } catch { return null; }
      };
      socket.onMessage(raw => {
        const frame = parse(raw);
        if (frame && frame.event === 'join_with_code') ackIds.add(frame.id);
        server.send(raw);
      });
      server.onMessage(raw => {
        const frame = parse(raw);
        if (frame && frame.type === 'ack' && ackIds.has(frame.id) && frame.ok) {
          const v1shape = { ...frame, secret: frame.secret ?? 'V1FALLBACKSECRETV1FALLBACKSE', credentialVersion: undefined, memberKeys: undefined };
          socket.send(JSON.stringify(v1shape));
        } else socket.send(raw);
      });
    });
  };
  await gotoPage(b, URL, { waitUntil: 'domcontentloaded' });
  await b.getByTestId('home-send').click();
  await b.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const v1code = await readLiveCode(b);
  const ctxB2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const b2 = await ctxB2.newPage();
  await v1ifyJoiner(b2);
  await gotoPage(b2, URL, { waitUntil: 'domcontentloaded' });
  await b2.getByTestId('home-receive').click();
  await b2.getByTestId('join-code-input').locator('input').first().fill(v1code);
  await waitForChat(b2, 'B2');
    const trustB2 = b2.getByTestId('rail-trust-note');
  await trustB2.waitFor({ timeout: 15000 });
  await b2.waitForFunction(
    expected => document.querySelector('[data-testid="rail-trust-note"]')?.textContent?.trim() === expected,
    TRANSIT,
    { timeout: 10000 },
  );
  console.log('PASS v1-settled joiner degrades the note to honest transit encryption');
  const textBCreator = (await b.getByTestId('rail-trust-note').textContent()).trim();
  assert.equal(textBCreator, E2E, `the v2 creator keeps the end-to-end claim in the same room, got: ${textBCreator}`);
  console.log('PASS the v2 creator in the same room keeps the end-to-end claim');
  await ctxB.close();
  await ctxB2.close();
} finally {
  await browser.close();
}
console.log('verify-room-trust-note: 2/2 passed');
