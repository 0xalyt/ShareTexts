import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { mkdirSync } from 'node:fs';
import { launchBrowser } from './lib.mjs';

const base = process.env.BASE_URL || 'http://localhost:3311';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname), 'local Worker only');
const browser = await launchBrowser();
const contexts = [];
const errors = [];
const captures = process.env.CAPTURE_DIR;
if (captures) mkdirSync(captures, { recursive: true });
async function capture(page, name) {
  if (!captures) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${captures}/landing-qr-intake-${name}.png` });
}
async function device(viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  contexts.push(context);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return ['blob:', 'data:'].includes(url.protocol) || ['localhost', '127.0.0.1'].includes(url.hostname)
      ? route.continue() : route.abort();
  });
  await context.routeWebSocket(/.*/, socket => {
    if (['localhost', '127.0.0.1'].includes(new URL(socket.url()).hostname)) socket.connectToServer();
    else socket.close();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function closeScenario(...pages) {
  await Promise.all(pages.map(page => page.context().close()));
  for (const page of pages) contexts.splice(contexts.indexOf(page.context()), 1);
}
function roomTraffic(page) {
  const commands = [];
  page.on('websocket', socket => {
    if (!new URL(socket.url()).searchParams.has('room')) return;
    socket.on('framesent', ({ payload }) => {
      try { commands.push(JSON.parse(String(payload))); } catch { /* binary frame */ }
    });
  });
  return commands;
}
async function registered(page) {
  await page.waitForFunction(() => document.querySelector('[data-testid="landing-room-qr"]')?.getAttribute('data-registered') === 'true').catch(async error => {
    console.error('QR registration diagnostics:', await page.evaluate(() => ({
      visibility: document.visibilityState,
      bounds: document.querySelector('.landing-room-qr-art')?.getBoundingClientRect().toJSON(),
      registered: document.querySelector('[data-testid="landing-room-qr"]')?.getAttribute('data-registered'),
    })));
    throw error;
  });
}
async function drag(page, type, value, event = 'drop') {
  await page.locator('.st-landing').evaluate((el, { type, value, event }) => {
    const dataTransfer = new DataTransfer();
    if (value) dataTransfer.setData(type, value);
    el.dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer }));
  }, { type, value, event });
}
async function waitForCount(read, expected, message) {
  const deadline = Date.now() + 5000;
  while (read() < expected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(read(), expected, message);
}
async function intersection(page, visible) {
  await page.locator('.landing-room-qr-art').evaluate((el, visible) => new Promise(resolve => {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => visible ? entry.isIntersecting && entry.intersectionRatio >= 0.5 : !entry.isIntersecting)) {
        observer.disconnect();
        resolve();
      }
    }, { threshold: [0, 0.5] });
    observer.observe(el);
  }), visible);
}
async function decode(page) {
  const pixels = await page.getByTestId('landing-room-qr').locator('svg').evaluate(async svg => {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 704;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, 704, 704);
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(new Blob([ctx.getImageData(0, 0, 704, 704).data]));
    });
  });
  return jsQR(Uint8ClampedArray.from(Buffer.from(pixels, 'base64')), 704, 704)?.data;
}
try {
  const desktop = await device();
  await desktop.addInitScript(() => sessionStorage.setItem('sharetext.presenceVisibleUntil.v1', String(Date.now() + 600_000)));
  const rooms = [];
  const created = [];
  const presence = [];
  desktop.on('websocket', socket => {
    if (new URL(socket.url()).searchParams.has('room')) rooms.push(socket.url());
    socket.on('framesent', ({ payload }) => {
      try {
        const { event } = JSON.parse(String(payload));
        if (event === 'create_room') created.push(socket.url());
        if (['presence_announce', 'presence_withdraw'].includes(event)) presence.push(event);
      } catch { /* binary frame */ }
    });
  });
  await desktop.goto(base);
  await desktop.getByTestId('home-send').waitFor();
  assert.ok(await desktop.getByTestId('landing-room-qr').isVisible(), 'desktop hero has a room QR');
  assert.equal(rooms.length, 0, 'no room socket before the in-view delay');
  const url = await decode(desktop);
  assert.match(url, new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/s/[0-9a-f]{8}(#\\S+)?$`));
  await registered(desktop);
  assert.equal(created.length, 1, 'one preview room registered');
  assert.equal(presence.at(-1), 'presence_announce', 'a registered preview stays discoverable in Nearby');
  assert.equal(await desktop.evaluate(() => localStorage.getItem('sharetext.session.v1')), null, 'preview is not restored as an intentional room');
  await capture(desktop, '1440-light');
  const phone = await device({ width: 390, height: 844 });
  await phone.goto(url);
  await desktop.getByTestId('composer').waitFor({ timeout: 20000 });
  await phone.getByTestId('composer').waitFor({ timeout: 20000 });
  console.log('PASS desktop QR decodes to a working join URL after deferred registration');
  await closeScenario(desktop, phone);

  const sender = await device();
  let releaseAck;
  let createId;
  let createCount = 0;
  await sender.context().routeWebSocket(url => url.searchParams.has('room'), socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.event === 'create_room') { createId = frame.id; createCount++; }
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === 'ack' && frame.id === createId && frame.ok) releaseAck = () => socket.send(raw);
      else socket.send(raw);
    });
  });
  const senderRooms = new Set();
  sender.on('websocket', ws => { if (new URL(ws.url()).searchParams.has('room')) senderRooms.add(new URL(ws.url()).searchParams.get('room')); });
  await sender.goto(base);
  await sender.getByTestId('landing-room-qr').waitFor();
  const sendUrl = await decode(sender);
  await waitForCount(() => releaseAck ? 1 : 0, 1, 'preview registration ack is held');
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor();
  assert.equal(await sender.getByTestId('send-screen').getAttribute('aria-busy'), 'true');
  assert.equal(createCount, 1, 'Send awaits the in-flight preview registration');
  releaseAck();
  const sendQr = sender.getByTestId('send-screen').getByTestId('qr-art');
  await sendQr.waitFor();
  await sender.waitForFunction(() => document.querySelector('[data-testid="send-screen"]')?.getAttribute('aria-busy') === 'false').catch(async error => {
    console.error('Send registration diagnostics:', await sender.evaluate(() => ({
      busy: document.querySelector('[data-testid="send-screen"]')?.getAttribute('aria-busy'),
      visibility: document.visibilityState,
      ready: window.__stRoomReady,
      events: window.__sharetextDiag?.snapshot().slice(-15),
      rooms: window.__sharetextDiag?.roomDiags(),
    })));
    throw error;
  });
  assert.equal(senderRooms.size, 1, 'Send reuses the preview invitation');
  assert.equal(createCount, 1, 'promotion does not create another room');
  const receiver = await device({ width: 390, height: 844 });
  await receiver.goto(sendUrl);
  await sender.getByTestId('composer').waitFor({ timeout: 20000 });
  console.log('PASS Send during held create_room ack reuses the preview and reaches waiting');
  await closeScenario(sender, receiver);

  // Regression gate for the mint-wipe race (production bug, fixed 2026-12-18):
  // the registration completion must never erase the eager-minted link secret.
  // Reproduces the exact production condition, deterministically, on any host:
  // the ack is held until the mint resolves, then released in the v1 shape the
  // production worker actually answers with (no credentialVersion — verified
  // against the live site 2026-12-18: the deployed worker predates the v2
  // echo). The v1 fallback leaves the create result without a link secret —
  // the exact input that wiped the eager mint before the fix.
  const racy = await device();
  let releaseRacyAck;
  let racyCreateId;
  await racy.context().routeWebSocket(url => url.searchParams.has('room'), socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.event === 'create_room') racyCreateId = frame.id;
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === 'ack' && frame.id === racyCreateId && frame.ok) {
        releaseRacyAck = () => {
          const v1shape = { ...frame, secret: frame.secret ?? 'V1FALLBACKSECRETV1FALLBACKSE', credentialVersion: undefined, memberKeys: undefined };
          socket.send(JSON.stringify(v1shape));
        };
      } else socket.send(raw);
    });
  });
  await racy.goto(base);
  await racy.getByTestId('landing-room-qr').locator('svg').waitFor();
  const mintedUrl = await decode(racy);
  assert.match(mintedUrl, /#\S+/, 'the eager mint carries the enrolment fragment');
  await waitForCount(() => releaseRacyAck ? 1 : 0, 1, 'registration ack held past the mint');
  releaseRacyAck();
  await registered(racy);
  await racy.waitForTimeout(300);
  assert.ok(await racy.getByTestId('landing-room-qr').locator('svg').isVisible(), 'the art survives registration completing after the mint');
  const afterUrl = await decode(racy);
  assert.equal(afterUrl, mintedUrl, 'the decoded URL is identical before and after registration completes');
  console.log('PASS registration completing after the mint never wipes the scan plate (race regression)');
  await closeScenario(racy);

  const dropper = await device();
  await dropper.goto(base);
  await dropper.getByTestId('landing-room-qr').waitFor();
  const dropUrl = await decode(dropper);
  await drag(dropper, 'text/plain', '');
  assert.ok(await dropper.getByTestId('home-send').isVisible(), 'empty drops do not start Send');
  await drag(dropper, 'text/plain', 'A note dropped on the landing', 'dragenter');
  await dropper.getByText('Drop to send', { exact: true }).waitFor();
  await capture(dropper, 'drop-overlay');
  await drag(dropper, 'text/plain', 'A note dropped on the landing');
  await dropper.getByTestId('send-screen').and(dropper.locator('[aria-busy="false"]')).waitFor();
  const dropReceiver = await device({ width: 390, height: 844 });
  await dropReceiver.goto(dropUrl);
  await dropper.getByTestId('composer').waitFor({ timeout: 20000 });
  await dropper.waitForFunction(() => document.querySelector('[data-testid="composer"]')?.value === 'A note dropped on the landing');
  console.log('PASS landing text drop stages text in the same room');
  await closeScenario(dropper, dropReceiver);

  const link = await device();
  const linkTraffic = roomTraffic(link);
  await link.goto(base);
  await registered(link);
  await drag(link, 'text/uri-list', '# Browser link\r\nhttps://example.com/a');
  await link.getByTestId('send-screen').waitFor();
  assert.equal(await link.evaluate(() => window.__stPendingIntentText), 'https://example.com/a');
  assert.equal(linkTraffic.filter(frame => frame.event === 'create_room').length, 1, 'link drop reuses a registered preview');
  console.log('PASS link drop uses the registered preview; empty drops do nothing');
  await closeScenario(link);

  const keeper = await device();
  const savedStay = { roomId: '11111111-1111-4111-8111-111111111111', secret: 'previous-room-secret', messages: [{ id: 'saved-note', text: 'Previous room history', sender: 'self', timestamp: Date.now() }] };
  await keeper.addInitScript(stay => localStorage.setItem('sharetext.lastStayRoom.v1', JSON.stringify(stay)), savedStay);
  let echoClose;
  await keeper.context().routeWebSocket(url => url.searchParams.has('room'), socket => {
    socket.connectToServer();
    echoClose = () => socket.send(JSON.stringify({ type: 'event', event: 'room_closed', payload: { reason: 'manual_close' } }));
  });
  await keeper.goto(base);
  await registered(keeper);
  await waitForCount(() => echoClose ? 1 : 0, 1);
  echoClose();
  await keeper.waitForFunction(() => document.querySelector('[data-testid="landing-room-qr"]')?.getAttribute('data-registered') === 'false');
  assert.deepEqual(await keeper.evaluate(() => JSON.parse(localStorage.getItem('sharetext.lastStayRoom.v1'))), savedStay, 'preview close echo preserves the previous stay room and its history');
  console.log('PASS preview close echo preserves the previous stay room and history');
  await closeScenario(keeper);

  const lifecycle = await device();
  const traffic = roomTraffic(lifecycle);
  await lifecycle.addInitScript(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }));
  await lifecycle.goto(base);
  await lifecycle.getByTestId('landing-room-qr').locator('svg').waitFor();
  await lifecycle.clock.install();
  await lifecycle.clock.runFor(2000);
  assert.equal(traffic.length, 0, 'a hidden tab never registers the initial invitation');
  await lifecycle.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await lifecycle.clock.runFor(1000);
  assert.equal(traffic.length, 0, 'no room WebSocket before the 1.5 second visible delay');
  await lifecycle.clock.runFor(600);
  await registered(lifecycle);
  await lifecycle.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await lifecycle.clock.fastForward(119_000);
  assert.equal(traffic.filter(frame => frame.event === 'close_room').length, 0, 'brief hiding keeps the preview');
  assert.equal(traffic.filter(frame => frame.event === 'refresh_code').length, 0, 'link QR never refreshes six-digit codes');
  await lifecycle.clock.fastForward(2000);
  await lifecycle.waitForFunction(() => document.querySelector('[data-testid="landing-room-qr"]')?.getAttribute('data-registered') === 'false');
  await waitForCount(() => traffic.filter(frame => frame.event === 'close_room').length, 1, 'hidden for two minutes closes the room');
  await lifecycle.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await lifecycle.clock.runFor(1600);
  await registered(lifecycle);
  assert.equal(traffic.filter(frame => frame.event === 'create_room').length, 2, 'returning registers a new preview');
  await lifecycle.locator('.st-landing').evaluate(el => el.parentElement.scrollTo({ top: el.parentElement.scrollHeight, behavior: 'instant' }));
  await lifecycle.waitForFunction(() => document.querySelector('[data-testid="landing-room-qr"]').getBoundingClientRect().bottom < 0);
  await intersection(lifecycle, false);
  await lifecycle.clock.fastForward(120_001);
  await lifecycle.waitForFunction(() => document.querySelector('[data-testid="landing-room-qr"]')?.getAttribute('data-registered') === 'false');
  await waitForCount(() => traffic.filter(frame => frame.event === 'close_room').length, 2, 'out of view for two minutes closes the room');
  await lifecycle.locator('.st-landing').evaluate(el => el.parentElement.scrollTo({ top: 0, behavior: 'instant' }));
  await intersection(lifecycle, true);
  await lifecycle.clock.runFor(1700);
  await registered(lifecycle);
  await lifecycle.getByTestId('home-receive').click();
  await lifecycle.getByTestId('receive-screen').waitFor();
  await waitForCount(() => traffic.filter(frame => frame.event === 'close_room').length, 3, 'Receive cancels the preview');
  console.log('PASS hidden/out-of-view expiry, re-registration, no code refresh, and Receive cleanup');
  await closeScenario(lifecycle);

  const failed = await device();
  let attempts = 0;
  await failed.context().routeWebSocket(url => url.searchParams.has('room'), socket => {
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.event === 'create_room') attempts++;
      socket.send(JSON.stringify({ type: 'ack', id: frame.id, ok: false, code: 'DENIED', message: 'Test unavailable' }));
    });
  });
  await failed.goto(base);
  await failed.getByTestId('landing-room-qr').locator('svg').waitFor();
  await waitForCount(() => attempts, 1);
  assert.equal(attempts, 1, 'registration errors do not spin up more rooms');
  assert.ok(await failed.getByTestId('home-send').isVisible(), 'registration failure leaves landing usable');
  await failed.getByTestId('home-send').click();
  await waitForCount(() => attempts, 2);
  assert.equal(attempts, 2, 'explicit Send can retry registration');
  console.log('PASS registration failure is quiet and explicit Send can retry');
  await closeScenario(failed);

  // S10 regression: clicking Receive while the desktop preview's create_room
  // ack is in flight must never let the late ack hijack Receive onto SendScreen
  // or persist a ghost room.
  const receiveRace = await device();
  let releaseRaceAck;
  let raceCreateId;
  await receiveRace.context().routeWebSocket(url => url.searchParams.has('room'), socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      try {
        const frame = JSON.parse(String(raw));
        if (frame.event === 'create_room') raceCreateId = frame.id;
      } catch { /* binary frame */ }
      server.send(raw);
    });
    server.onMessage(raw => {
      try {
        const frame = JSON.parse(String(raw));
        if (frame.type === 'ack' && frame.id === raceCreateId && !releaseRaceAck) {
          releaseRaceAck = () => socket.send(raw);
          return;
        }
      } catch { /* binary frame */ }
      socket.send(raw);
    });
  });
  await receiveRace.goto(base);
  await receiveRace.getByTestId('home-receive').waitFor();
  for (let i = 0; i < 60 && !releaseRaceAck; i++) await receiveRace.waitForTimeout(100);
  assert.ok(releaseRaceAck, 'preview create_room ack intercepted for S10 Receive race');
  await receiveRace.getByTestId('home-receive').click();
  await receiveRace.getByTestId('receive-screen').waitFor({ timeout: 5000 });
  releaseRaceAck();
  await receiveRace.waitForTimeout(600);
  assert.ok(await receiveRace.getByTestId('receive-screen').isVisible(), 'Receive stays visible after late preview ack');
  assert.equal(await receiveRace.getByTestId('send-screen').count(), 0, 'late preview ack never opens SendScreen');
  assert.equal(await receiveRace.getByTestId('room-rail').count(), 0, 'late preview ack never renders a phantom RoomRail');
  assert.equal(await receiveRace.evaluate(() => localStorage.getItem('sharetext.session.v1')), null, 'late preview ack never persists a ghost room');
  console.log('PASS S10: desktop Receive during held preview ack stays on Receive with zero ghost room');
  await closeScenario(receiveRace);

  const mobile = await device({ width: 390, height: 844 });
  await mobile.goto(base);
  await mobile.getByTestId('home-send').waitFor();
  assert.equal(await mobile.getByTestId('landing-room-qr').count(), 0);
  await capture(mobile, '390-phone');
  console.log('PASS phone landing has no room QR');
  await closeScenario(mobile);
  const expired = await device();
  const expiredTraffic = roomTraffic(expired);
  await expired.goto(`${base}/s/deadbeef`);
  await expired.getByTestId('dead-link-action').waitFor({ timeout: 20000 });
  assert.equal(new URL(expired.url()).pathname, '/', 'an expired short link returns to the landing URL');
  await registered(expired);
  assert.equal(expiredTraffic.filter(frame => frame.event === 'create_room').length, 1, 'the fallback landing registers its visible QR');
  console.log('PASS expired short-link fallback has a registered landing QR');
  await closeScenario(expired);
  const tablet = await device({ width: 1024, height: 768 });
  await tablet.emulateMedia({ reducedMotion: 'reduce' });
  await tablet.goto(base);
  await tablet.getByTestId('landing-room-qr').locator('svg').waitFor();
  assert.equal(await tablet.locator('.landing-room-qr-art').evaluate(el => getComputedStyle(el).animationName), 'none');
  await capture(tablet, '1024-light');
  await tablet.emulateMedia({ colorScheme: 'dark' });
  await tablet.setViewportSize({ width: 1440, height: 900 });
  await capture(tablet, '1440-dark');
  await tablet.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal(await tablet.locator('.landing-room-qr-art').evaluate(el => getComputedStyle(el).animationName), 'landing-qr-ready');
  await closeScenario(tablet);
  const coarse = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  contexts.push(coarse);
  const touch = await coarse.newPage();
  await touch.goto(base);
  await touch.getByTestId('home-send').waitFor();
  assert.equal(await touch.getByTestId('landing-room-qr').count(), 0, 'wide touch-only tablets have no room QR');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS reduced-motion parity and wide coarse-pointer exclusion');
  await closeScenario(touch);
} finally {
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
}
