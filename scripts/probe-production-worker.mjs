// Post-deploy verification: what era is the PRODUCTION signalling worker?
// Run after `npm run worker:deploy` — proves the live deploy answers v2.
//
//   node scripts/probe-production-worker.mjs
//
// Method: open the real site, intercept the room websocket, and inspect the
// create ack. A v2-era worker echoes credentialVersion/memberKeys; the pre-v2
// deploy answers without them (verified 2026-12-18). Read-only — it creates
// one ephemeral room and lets it close, exactly what any visitor does.
import { chromium } from 'playwright';

const SITE = process.env.PROD_URL || 'https://sharetexts.online';
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const createAcks = [];
  let createId;
  await ctx.routeWebSocket(url => url.searchParams.has('room'), socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      if (typeof raw !== 'string') return server.send(raw);
      try {
        const frame = JSON.parse(raw);
        if (frame.event === 'create_room') createId = frame.id;
      } catch { /* not json */ }
      server.send(raw);
    });
    server.onMessage(raw => {
      if (typeof raw !== 'string') return socket.send(raw);
      try {
        const frame = JSON.parse(raw);
        if (frame.type === 'ack' && frame.id === createId) createAcks.push(frame);
      } catch { /* not json */ }
      socket.send(raw);
    });
  });
  await page.goto(SITE, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('home-send').click();
  await page.getByTestId('send-screen').waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="send-screen"]')?.getAttribute('aria-busy') === 'false', { timeout: 20000 });
  const ack = createAcks[0];
  if (!ack) {
    console.error('NO CREATE ACK CAPTURED — the probe itself failed');
    process.exit(2);
  }
  const era = ack.credentialVersion === 2 ? 'v2' : 'v1';
  console.log(`production worker era: ${era}`);
  console.log('ack shape:', JSON.stringify({
    credentialVersion: ack.credentialVersion ?? null,
    hasMemberKeys: !!ack.memberKeys,
    hasPairingSecret: !!ack.pairingSecret,
    hasPlainSecret: !!ack.secret,
  }));
  if (era === 'v2') {
    console.log('POST-DEPLOY VERIFIED: live rooms now settle end-to-end encrypted');
    process.exit(0);
  }
  console.log('STILL PRE-V2: the deploy has not happened (or did not take) — live rooms are NOT end-to-end encrypted');
  process.exit(1);
} finally {
  await browser.close();
}
