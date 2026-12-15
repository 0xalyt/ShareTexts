#!/usr/bin/env node
/**
 * Background-tab transfer speed — the sharing promise does not end when the
 * user switches to another app with the tab still open. Chrome's documented
 * hidden-tab policy clamps chained timers to one wake-up per second (with
 * WebRTC in use) or worse (without it). This gate reproduces exactly that
 * scheduling constraint in the sender page — every setTimeout/setInterval
 * gets a 1000 ms floor — and measures whether a forced-relay transfer still
 * moves at the foreground lane rate. Network events are NOT clamped, exactly
 * like a real hidden tab: only the timer scheduler is.
 *
 * Run through: node scripts/verify-browser.mjs background-speed
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, URL, readLiveCode, gotoPage, waitForChat } from './lib.mjs';

const FILE_BYTES = 16 * 1024 * 1024;

const results = [];
const out = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};
const formatRate = bytesPerSecond => `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`;

const browser = await launchBrowser();
const errors = [];
const contexts = [];
const device = async (name, viewport) => {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  contexts.push(context);
  await context.addInitScript(deviceName => {
    localStorage.setItem('sharetext.deviceName', deviceName);
    window.RTCPeerConnection = class {
      constructor() { throw new DOMException('Forced relay regression', 'NotSupportedError'); }
    };
    window.__timerProbe = { timeouts: [] };
    const nativeSetTimeout = window.setTimeout;
    window.__nativeSetTimeout = nativeSetTimeout;
    window.setTimeout = function (callback, delay, ...args) {
      const started = performance.now();
      return nativeSetTimeout.call(this, (...inner) => {
        window.__timerProbe.timeouts.push({ requested: delay ?? 0, actual: performance.now() - started });
        return typeof callback === 'function' ? callback.apply(this, inner) : undefined;
      }, delay, ...args);
    };
    // Deterministic network emulation: outbound frames are held in a shaped
    // queue and released at a fixed bandwidth after a fixed latency, exactly
    // like a real internet path through the relay. bufferedAmount reports the
    // in-flight backlog the way a kernel buffer would. The shaper's own clock
    // is the NATIVE timer — real networks are never throttled — so it keeps
    // draining honestly even after the page clamp engages.
    const NET_BYTES_PER_SECOND = 6 * 1024 * 1024;
    const NET_LATENCY_MS = 30;
    const NativeWebSocket = window.WebSocket;
    window.__netShaper = { enabled: true };
    window.__netDelivered = [];
    window.WebSocket = class ShapedWebSocket extends NativeWebSocket {
      constructor(url, protocols) {
        super(url, protocols);
        this.__queue = [];
        this.__queuedBytes = 0;
        this.__flushing = false;
      }
      get bufferedAmount() {
        return this.__queuedBytes + super.bufferedAmount;
      }
      send(data) {
        if (!window.__netShaper.enabled || this.readyState !== 1) return super.send(data);
        const bytes = typeof data === 'string' ? data.length : (data?.byteLength ?? 0);
        const eligibleAt = performance.now() + NET_LATENCY_MS;
        this.__queue.push({ data, bytes, eligibleAt });
        this.__queuedBytes += bytes;
        if (!this.__flushing) {
          this.__flushing = true;
          const flush = () => {
            const now = performance.now();
            let budget = NET_BYTES_PER_SECOND * 0.02;
            while (this.__queue.length && this.__queue[0].eligibleAt <= now && budget > 0) {
              const head = this.__queue.shift();
              this.__queuedBytes -= head.bytes;
              budget -= head.bytes;
              window.__netDelivered.push({ t: performance.now(), bytes: head.bytes });
              super.send(head.data);
            }
            if (this.__queue.length) window.__nativeSetTimeout(flush, 20);
            else this.__flushing = false;
          };
          window.__nativeSetTimeout(flush, NET_LATENCY_MS);
        }
      }
    };
    // Chrome's documented hidden-tab scheduling constraint: chained timers
    // are checked once per second. Applied to the page exactly as the browser
    // applies it — every timer wake is delayed to the next one-second slot.
    window.__clampTimersForBackground = () => {
      if (window.__timersClamped) return;
      window.__timersClamped = true;
      const realTimeout = window.setTimeout;
      const realInterval = window.setInterval;
      window.setTimeout = function (callback, delay, ...args) {
        return realTimeout.call(this, callback, Math.max(delay ?? 0, 1000), ...args);
      };
      window.setInterval = function (callback, delay, ...args) {
        return realInterval.call(this, callback, Math.max(delay ?? 0, 1000), ...args);
      };
    };
  }, name);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
  return page;
};

let fixtureDir;
try {
  const sender = await device('Background sender', { width: 1280, height: 900 });
  const receiver = await device('Background receiver', { width: 390, height: 844 });

  await gotoPage(sender, URL, { waitUntil: 'domcontentloaded' });
  await sender.getByTestId('home-send').click();
  await sender.getByTestId('send-screen').waitFor({ timeout: 25000 });
  const code = await readLiveCode(sender);

  await gotoPage(receiver, URL, { waitUntil: 'domcontentloaded' });
  await receiver.getByTestId('home-receive').click();
  await receiver.getByTestId('join-code-input').locator('input').first().fill(code);
  await waitForChat(receiver, 'Background receiver');
  await waitForChat(sender, 'Background sender');

  const fileName = 'background-speed.bin';
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'sharetext-bg-speed-'));
  const filePath = path.join(fixtureDir, fileName);
  writeFileSync(filePath, Buffer.alloc(FILE_BYTES, 9));

  // Same machine, same network shaping, same file — first in the
  // foreground, then with Chrome's documented hidden-tab timer clamp. The
  // promise being tested is relative: background must keep up with the
  // foreground lane ON THIS MACHINE, so loopback contention noise cancels.
  const measureFor = async (windowMs, skipMs) => {
    await sender.evaluate(() => { window.__netDelivered = []; });
    const mark = await sender.evaluate(() => performance.now());
    await new Promise(resolve => setTimeout(resolve, windowMs));
    return sender.evaluate(({ markT, skip }) => {
      const rows = window.__netDelivered.filter(row => row.t > markT + skip && row.bytes > 1024);
      if (rows.length < 4) return { rate: 0, timeline: '' };
      const span = rows[rows.length - 1].t - rows[0].t;
      const bytes = rows.slice(1).reduce((sum, row) => sum + row.bytes, 0);
      const buckets = [];
      for (const row of rows) {
        const bucket = Math.floor((row.t - rows[0].t) / 1000);
        buckets[bucket] = (buckets[bucket] ?? 0) + row.bytes;
      }
      return { rate: bytes / (span / 1000), timeline: buckets.map(b => (b / 1024 / 1024).toFixed(1)).join(' ') };
    }, { markT: mark, skip: skipMs });
  };
  const sendFile = async () => {
    await sender.locator('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])').setInputFiles([filePath]);
    await sender.getByText(fileName, { exact: true }).first().waitFor({ timeout: 10000 });
    await sender.getByRole('button', { name: 'Send', exact: true }).click();
    // auto-accept: pairing is the consent — nothing to click
  };

  // Phase 1 — foreground reference on the shaped network.
  await sendFile();
  const fg = await measureFor(9000, 2000);
  await receiver.getByTestId('transfer-download').first().waitFor({ timeout: 30000 });

  // Phase 2 — the use case exactly as users live it: pair in the foreground,
  // then the sender's tab goes into the background and the next transfer
  // runs with clamped timers. The clamp engages BEFORE the send starts.
  await sender.evaluate(() => window.__clampTimersForBackground());
  const clampProof = sender.evaluate(async () => {
    const start = performance.now();
    await new Promise(resolve => window.setTimeout(resolve, 10));
    return performance.now() - start;
  });
  await sender.evaluate(() => { const input = document.querySelector('input[multiple]:not([accept]):not([webkitdirectory]):not([webkitdirectory])'); input.value = ''; });
  await sendFile();
  const bg = await measureFor(9000, 2000);

  const clampMs = await clampProof;
  out('background speed: clamped timers actually engage (valid test condition)',
    clampMs > 900,
    `a 10 ms timer took ${clampMs.toFixed(0)} ms after clamping`);
  out('background speed: foreground reference lane is healthy (valid test condition)',
    fg.rate >= 1.5 * 1024 * 1024,
    `${formatRate(fg.rate)} sustained — per-second MiB: ${fg.timeline}`);
  out('background speed: clamped-tab transfer keeps pace with the same machine\'s foreground lane',
    bg.rate >= fg.rate * 0.8 && bg.rate >= 1.5 * 1024 * 1024,
    `${formatRate(bg.rate)} clamped vs ${formatRate(fg.rate)} foreground — clamped per-second MiB: ${bg.timeline}`);

  // Both transfers must reach a downloadable result — the clamped one is
  // the second bubble. nth() avoids the strict-mode ambiguity of two
  // identical rows in one room.
  const completed = await receiver.getByTestId('transfer-download').nth(1).waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  out('background speed: the clamped transfer completes end to end', completed);
  if (!completed) {
    for (const [label, page] of [['sender', sender], ['receiver', receiver]]) {
      const tail = await page.evaluate(() => window.__sharetextDiag.snapshot().slice(-40)
        .map(event => `${Math.round(event.t)}:${event.stage}${event.ok ? '' : '!'}${event.detail ? ' ' + String(event.detail).slice(0, 60) : ''}`).join('\n'));
      console.log(`--- ${label} diag tail ---\n${tail}`);
    }
  }
  const timerStats = await sender.evaluate(() => {
    const rows = window.__timerProbe.timeouts;
    const paced = rows.filter(row => row.requested > 0 && row.requested < 100);
    const clamped = paced.filter(row => row.actual > 500);
    return { total: rows.length, paced: paced.length, clamped: clamped.length, sample: paced.slice(0, 12).map(row => `${row.requested.toFixed(0)}→${row.actual.toFixed(0)}`).join(' ') };
  });
  console.log('background speed timer probe:', JSON.stringify(timerStats));
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser.close().catch(() => {});
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
}

const failedRows = results.filter(row => !row.ok);
for (const error of errors.slice(0, 4)) console.log(`page error: ${error}`);
out('background speed: no page errors', errors.length === 0);
console.log(`verify-background-speed: ${results.length - failedRows.length}/${results.length} passed`);
process.exit(failedRows.length ? 1 : 0);
