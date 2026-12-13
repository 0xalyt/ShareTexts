#!/usr/bin/env node
/**
 * verify-socketio-dev-transport — exercises the same-origin socket.io mode.
 *
 * The Cloudflare gates intentionally pin VITE_SIGNALING_URL to a local Worker,
 * so they never select this transport. This gate starts the real dev server
 * (Express socket.io + Vite middleware) with every Worker override removed,
 * pairs two browser pages through it, and then probes the DeferredSocket seam
 * directly: listeners and an acked emit are registered before the client module
 * has finished loading, and both must fire after it resolves.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from './lib/free-port.mjs';
import { launchBrowser } from './lib.mjs';
import { pairDevices, sendMessage, waitForText } from './lib/flow.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const LOG_DIR = join(ROOT, 'audit/tmp');
mkdirSync(LOG_DIR, { recursive: true });
const LOG = join(LOG_DIR, 'socketio-dev-transport.log');

let failures = 0;
function out(ok, label, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

async function waitForServer(base, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(base, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
      last = `status ${res.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`socket.io dev server never answered (${last})`);
}

function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NODE_ENV: 'development', DISABLE_HMR: 'true' };
delete env.VITE_SIGNALING_URL;
delete env.VITE_SOCKET_URL;
delete env.VITE_CI_LOCAL_WORKER;

const logFd = openSync(LOG, 'w');
const tsxCli = join(ROOT, 'node_modules/tsx/dist/cli.mjs');
const server = spawn(process.execPath, [tsxCli, 'server.ts'], {
  cwd: ROOT,
  env,
  stdio: ['ignore', logFd, logFd],
  windowsHide: true,
});

let browser;
try {
  await waitForServer(base);
  out(true, 'socket.io dev server answers 200', base);

  browser = await launchBrowser();
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en' });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en' });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  const socketUrls = [];
  const consoleErrors = [];
  for (const [page, label] of [[A, 'A'], [B, 'B']]) {
    page.on('websocket', (ws) => socketUrls.push(ws.url()));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`[${label}] ${message.text()}`);
    });
    page.on('pageerror', (error) => consoleErrors.push(`[${label}] pageerror: ${error.message}`));
  }

  // A cold Vite middleware compile can exceed the 30s default navigation
  // timeout on a contended machine. Warm it once with a patient load; the
  // pairing flow's own navigations then run against the server's transform cache.
  const warmStarted = Date.now();
  await A.goto(base, { waitUntil: 'domcontentloaded', timeout: 8 * 60 * 1000 });
  await A.getByTestId('home-send').waitFor({ timeout: 60000 });
  out(true, 'dev module graph warm', `${Date.now() - warmStarted} ms`);

  let paired = false;
  try {
    const { code, msToConnected } = await pairDevices(A, B, base);
    paired = true;
    out(true, `two devices paired over socket.io (code …${code.slice(-3)})`, `${msToConnected} ms to connected`);
  } catch (error) {
    out(false, 'two devices paired over socket.io', error.message);
  }

  out(socketUrls.some((url) => url.includes('/socket.io/')),
    'browser opened the socket.io transport',
    socketUrls.filter((url) => url.includes('/socket.io/')).map((url) => new URL(url).pathname + new URL(url).search).join(', ') || 'no socket.io WebSocket witnessed');

  if (paired) {
    const text = `socketio deferred smoke ${Date.now()}`;
    try {
      await sendMessage(A, text);
      const ms = await waitForText(B, text, 15000);
      out(ms !== null, 'text A → B arrived over socket.io', ms === null ? 'timed out' : `${ms} ms`);
    } catch (error) {
      out(false, 'text A → B arrived over socket.io', error.message);
    }

    const probe = await A.evaluate(async () => {
      const { createSignalingSocket } = await import('/src/lib/socket.ts');
      const socket = createSignalingSocket();
      const events = [];
      let ack;
      const connectedImmediately = socket.connected;
      socket.on('connect', () => events.push('connect'));
      socket.emit('resolve_short_code', { code: '00000000' }, (res) => { ack = res; });
      const deadline = Date.now() + 5000;
      while (!ack && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      const connectedEventually = socket.connected;
      const result = { events, ack, connectedImmediately, connectedEventually };
      socket.dispose?.();
      return result;
    });
    out(probe.connectedImmediately === false,
      'socket.io client is deferred before instantiation',
      `connectedImmediately=${String(probe.connectedImmediately)}`);
    out(probe.events.includes('connect') && probe.connectedEventually === true,
      'listener queued before client load observes connect',
      JSON.stringify(probe.events));
    out(probe.ack && probe.ack.success === false,
      'emit queued before client load reaches the server after load',
      JSON.stringify(probe.ack ?? null));
  }

  out(consoleErrors.length === 0, 'no browser console errors', consoleErrors.join(' | ').slice(0, 300));
} catch (error) {
  out(false, 'socket.io dev transport gate completed', error.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  stopServer(server);
}

console.log(`\n[verify-socketio-dev-transport] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}; server log: ${LOG}`);
process.exit(failures === 0 ? 0 : 1);
