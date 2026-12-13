import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { QuickShareBridgeRuntime } from '../src/control/runtime.js';
import { QuickShareLoopbackSender } from '../src/sender.js';

const PROD_ORIGIN = 'https://sharetexts.online';
const CLIENT_HEADER = { 'x-sharetexts-bridge-client': 'browser' };

async function waitForValue(fn, timeoutMs = 8000) {
  const started = Date.now();
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() - started > timeoutMs) return null;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

test('loopback control API drives consent, progress, completion, and byte-exact download', { timeout: 30000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-control-test-'));
  const inputDir = path.join(root, 'input');
  const stagingDir = path.join(root, 'received');
  await fs.mkdir(inputDir, { recursive: true });
  const source = Buffer.from(`control plane bytes ${'x'.repeat(4097)}`);
  await fs.writeFile(path.join(inputDir, 'control note.txt'), source);

  const runtime = new QuickShareBridgeRuntime({
    deviceName: 'Control Test Laptop',
    receiver: {
      host: '127.0.0.1',
      port: 0,
      stagingDir,
      advertise: false,
    },
    control: {
      host: '127.0.0.1',
      port: 0,
      allowedOrigins: [PROD_ORIGIN],
    },
  });
  await runtime.start();
  const base = `http://127.0.0.1:${runtime.controlPort}`;
  const jsonHeaders = { origin: PROD_ORIGIN, 'content-type': 'application/json', ...CLIENT_HEADER };

  try {
    const eventsResponse = await fetch(`${base}/v1/events`, { headers: { origin: PROD_ORIGIN } });
    assert.equal(eventsResponse.status, 200);
    assert.equal(eventsResponse.headers.get('access-control-allow-origin'), PROD_ORIGIN);
    assert.match(eventsResponse.headers.get('content-type') ?? '', /text\/event-stream/);
    const eventsReader = eventsResponse.body.getReader();
    const firstEventChunk = await eventsReader.read();
    assert.match(Buffer.from(firstEventChunk.value ?? []).toString('utf8'), /event: state/);
    await eventsReader.cancel().catch(() => {});

    const status = await fetch(`${base}/v1/status`, { headers: { origin: PROD_ORIGIN } });
    assert.equal(status.status, 200);
    assert.equal(status.headers.get('access-control-allow-origin'), PROD_ORIGIN);
    const statusBody = await status.json();
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.name, 'sharetexts-quickshare-bridge');
    assert.equal(statusBody.deviceName, 'Control Test Laptop');
    assert.equal(statusBody.visible, true);
    assert.equal(statusBody.receiver.port, runtime.receiverPort);

    const evilStatus = await fetch(`${base}/v1/status`, { headers: { origin: 'https://evil.example' } });
    assert.equal(evilStatus.status, 200);
    assert.equal(evilStatus.headers.get('access-control-allow-origin'), null);

    const sender = new QuickShareLoopbackSender({ host: '127.0.0.1', port: runtime.receiverPort, timeoutMs: 10000, deviceName: 'Control Android' });
    const sending = sender.sendFiles([path.join(inputDir, 'control note.txt')], {
      textPayloads: [{ title: 'Control text', text: 'text through quick share' }],
    });

    const pending = await waitForValue(async () => {
      const response = await fetch(`${base}/v1/transfers`, { headers: { origin: PROD_ORIGIN } });
      if (!response.ok) return null;
      const body = await response.json();
      return body.pending?.[0] ?? null;
    });
    assert.ok(pending, 'control API never exposed the pending transfer');
    assert.match(pending.sessionId, /^[a-f0-9-]{36}$/);
    assert.match(pending.pinCode, /^\d{4}$/);
    assert.equal(pending.remoteDevice.deviceName, 'Control Android');
    assert.equal(pending.files.length, 1);
    assert.equal(pending.files[0].name, 'control note.txt');
    assert.equal(pending.files[0].size, source.length);
    assert.equal(pending.texts.length, 1);
    assert.equal(pending.texts[0].textTitle, 'Control text');

    const deniedConsent = await fetch(`${base}/v1/consent`, {
      method: 'POST',
      headers: { origin: PROD_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: pending.sessionId, accepted: true }),
    });
    assert.equal(deniedConsent.status, 403, 'a mutation without the browser custom header must never execute');

    const consent = await fetch(`${base}/v1/consent`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: pending.sessionId, accepted: true }),
    });
    assert.equal(consent.status, 200);
    assert.deepEqual(await consent.json(), { ok: true });

    const senderResult = await sending;
    assert.equal(senderResult.accepted, true);
    const completed = await waitForValue(async () => {
      const response = await fetch(`${base}/v1/transfers`, { headers: { origin: PROD_ORIGIN } });
      if (!response.ok) return null;
      const body = await response.json();
      return body.recent?.find((transfer) => transfer.sessionId === pending.sessionId && transfer.state === 'completed') ?? null;
    });
    assert.ok(completed, 'control API never exposed the completed transfer');
    assert.equal(completed.files.length, 1);
    assert.equal(completed.files[0].bytesReceived, source.length);
    assert.equal(completed.texts.length, 1);
    assert.equal(completed.texts[0].text, 'text through quick share');

    const download = await fetch(`${base}/v1/files/${pending.sessionId}/${encodeURIComponent(completed.files[0].payloadId)}`, { headers: { origin: PROD_ORIGIN } });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('access-control-allow-origin'), PROD_ORIGIN);
    assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), source);

    const missing = await fetch(`${base}/v1/files/${pending.sessionId}/999999`, { headers: { origin: PROD_ORIGIN } });
    assert.equal(missing.status, 404);

    const hide = await fetch(`${base}/v1/visibility`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ visible: false }),
    });
    assert.equal(hide.status, 200);
    const hiddenStatus = await (await fetch(`${base}/v1/status`, { headers: { origin: PROD_ORIGIN } })).json();
    assert.equal(hiddenStatus.visible, false);
    const show = await fetch(`${base}/v1/visibility`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ visible: true }),
    });
    assert.equal(show.status, 200);
    const visibleStatus = await (await fetch(`${base}/v1/status`, { headers: { origin: PROD_ORIGIN } })).json();
    assert.equal(visibleStatus.visible, true);
    assert.equal(typeof visibleStatus.receiver.port, 'number');
  } finally {
    await runtime.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('long-poll events catch up after a disconnected browser poll', { timeout: 10000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-control-events-'));
  const runtime = new QuickShareBridgeRuntime({
    deviceName: 'Event Catchup Laptop',
    receiver: { host: '127.0.0.1', port: 0, stagingDir: path.join(root, 'received'), advertise: false },
    control: { host: '127.0.0.1', port: 0, allowedOrigins: [PROD_ORIGIN] },
  });
  await runtime.start();
  const base = `http://127.0.0.1:${runtime.controlPort}`;
  const headers = { origin: PROD_ORIGIN, 'content-type': 'application/json', ...CLIENT_HEADER };
  try {
    const statusBody = await (await fetch(`${base}/v1/status`, { headers: { origin: PROD_ORIGIN } })).json();
    assert.equal(typeof statusBody.eventSeq, 'number');

    const hide = await fetch(`${base}/v1/visibility`, {
      method: 'POST', headers, body: JSON.stringify({ visible: false }),
    });
    assert.equal(hide.status, 200);

    const caughtUp = await fetch(`${base}/v1/events/wait?since=${statusBody.eventSeq}&timeoutMs=1000`, { headers: { origin: PROD_ORIGIN } });
    assert.equal(caughtUp.status, 200);
    const body = await caughtUp.json();
    assert.equal(body.event?.type, 'visibility-changed');
    assert.equal(body.event.visible, false);
    assert.equal(body.snapshot.visible, false);
    assert.ok(body.snapshot.eventSeq > statusBody.eventSeq);

    const quietStarted = Date.now();
    const quiet = await fetch(`${base}/v1/events/wait?since=${body.snapshot.eventSeq}&timeoutMs=400`, { headers: { origin: PROD_ORIGIN } });
    const quietElapsed = Date.now() - quietStarted;
    const quietBody = await quiet.json();
    assert.equal(quietBody.event, null);
    assert.equal(quietBody.snapshot.eventSeq, body.snapshot.eventSeq);
    assert.ok(quietElapsed >= 300, `quiet long-poll returned after ${quietElapsed}ms instead of waiting for events`);
  } finally {
    await runtime.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('control server retries successive loopback ports when the default is occupied', { timeout: 10000 }, async () => {
  const net = await import('node:net');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-control-ports-'));
  const basePort = 48200 + Math.floor(Math.random() * 500);
  const blockers = [];
  for (const port of [basePort, basePort + 1]) {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    blockers.push(server);
  }
  const runtime = new QuickShareBridgeRuntime({
    deviceName: 'Port Retry Laptop',
    receiver: { host: '127.0.0.1', port: 0, stagingDir: path.join(root, 'received'), advertise: false },
    control: { host: '127.0.0.1', port: basePort, allowedOrigins: [PROD_ORIGIN] },
  });
  try {
    await runtime.start();
    assert.equal(runtime.controlPort, basePort + 2);
    const status = await fetch(`http://127.0.0.1:${runtime.controlPort}/v1/status`, { headers: { origin: PROD_ORIGIN } });
    assert.equal(status.status, 200);
  } finally {
    await runtime.stop().catch(() => {});
    await Promise.all(blockers.map(server => new Promise(resolve => server.close(() => resolve()))));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('control runtime coalesces high-frequency file progress without losing byte truth', () => {
  const runtime = new QuickShareBridgeRuntime({ deviceName: 'Coalesce Test' });
  const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const at = new Date().toISOString();
  let progressEvents = 0;
  runtime.on('event', (event) => { if (event.type === 'file-progress') progressEvents += 1; });
  runtime.recordEvent({
    type: 'transfer-request', sessionId, at,
    files: [{ payloadId: '1', name: 'large.bin', size: 2000 }],
    texts: [], totalBytes: 2000,
  });
  for (let index = 1; index <= 20; index += 1) {
    runtime.recordEvent({ type: 'file-progress', sessionId, at, payloadId: '1', bytesReceived: index * 100, totalBytes: 2000 });
  }
  assert.ok(progressEvents <= 2, `expected coalesced progress, got ${progressEvents}`);
  const transfer = runtime.snapshot().recent.find((candidate) => candidate.sessionId === sessionId);
  assert.equal(transfer.files[0].bytesReceived, 2000);
});


test('hiding the companion cancels a pending consent instead of leaving it immortal', { timeout: 15000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sharetexts-control-hide-'));
  const inputDir = path.join(root, 'input');
  await fs.mkdir(inputDir, { recursive: true });
  await fs.writeFile(path.join(inputDir, 'hidden-note.txt'), 'hidden transfer');
  const runtime = new QuickShareBridgeRuntime({
    deviceName: 'Hidden Laptop',
    receiver: { host: '127.0.0.1', port: 0, stagingDir: path.join(root, 'received'), advertise: false },
    control: { host: '127.0.0.1', port: 0, allowedOrigins: [PROD_ORIGIN] },
  });
  await runtime.start();
  const base = `http://127.0.0.1:${runtime.controlPort}`;
  const sender = new QuickShareLoopbackSender({ host: '127.0.0.1', port: runtime.receiverPort, timeoutMs: 8000, deviceName: 'Hidden Android' });
  const sending = sender.sendFiles([path.join(inputDir, 'hidden-note.txt')]);
  const sendingOutcome = sending.then(() => 'accepted').catch((error) => `settled:${error.message}`);
  try {
    const pending = await waitForValue(async () => {
      const response = await fetch(`${base}/v1/transfers`, { headers: { origin: PROD_ORIGIN } });
      if (!response.ok) return null;
      const body = await response.json();
      return body.pending?.[0] ?? null;
    });
    assert.ok(pending, 'control API never exposed the pending transfer');

    await runtime.setVisible(false);
    const outcome = await Promise.race([
      sendingOutcome,
      new Promise(resolve => setTimeout(() => resolve('timeout'), 5000)),
    ]);
    assert.notEqual(outcome, 'timeout', 'the sender was left hanging after the receiver hid');

    const transfers = await (await fetch(`${base}/v1/transfers`, { headers: { origin: PROD_ORIGIN } })).json();
    const transfer = transfers.recent.find((candidate) => candidate.sessionId === pending.sessionId);
    assert.equal(transfer?.state, 'cancelled');
    assert.equal(runtime.consent.pending.has(pending.sessionId), false);
    const lateDecision = await fetch(`${base}/v1/consent`, {
      method: 'POST',
      headers: { origin: PROD_ORIGIN, 'content-type': 'application/json', ...CLIENT_HEADER },
      body: JSON.stringify({ sessionId: pending.sessionId, accepted: true }),
    });
    assert.equal(lateDecision.status, 404);
  } finally {
    await runtime.stop().catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('control runtime preserves an explicit cancellation when the peer disconnects', () => {
  const runtime = new QuickShareBridgeRuntime({ deviceName: 'Cancel Truth Test' });
  const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const at = new Date().toISOString();
  runtime.recordEvent({ type: 'transfer-request', sessionId, at, files: [], texts: [], totalBytes: 0 });
  runtime.recordEvent({ type: 'transfer-cancelled', sessionId, at });
  runtime.recordEvent({ type: 'peer-disconnected', sessionId, at });
  const transfer = runtime.snapshot().recent.find((candidate) => candidate.sessionId === sessionId);
  assert.equal(transfer.state, 'cancelled');
});
