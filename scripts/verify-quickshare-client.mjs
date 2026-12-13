#!/usr/bin/env node
/**
 * verify-quickshare-client — unit proof for the browser-side loopback control
 * client. The companion deliberately serves scalar status and transfer lists
 * separately; a visibility refresh must reassemble both halves instead of
 * transiently dropping the consent/completed-transfer arrays that the sheet
 * renders from.
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  stdin: { contents: "export { quickShareBridge } from './src/lib/quickShareBridge';", resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
});

const store = new Map();
globalThis.window = {
  location: { hostname: 'localhost' },
  localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: key => { store.delete(key); },
  },
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id),
};

const transfer = {
  sessionId: 'completed-1',
  state: 'completed',
  files: [],
  texts: [],
  totalBytes: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
let visible = true;
const scalarStatus = () => ({
  ok: true,
  name: 'sharetexts-quickshare-bridge',
  apiVersion: 1,
  deviceName: 'Unit Laptop',
  visible,
  receiver: { host: '127.0.0.1', port: 1234 },
  pendingCount: 0,
  eventSeq: 7,
});
const fullSnapshot = { ...scalarStatus(), pending: [], recent: [transfer] };
const response = body => ({ ok: true, json: async () => structuredClone(body) });

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes('/v1/events/wait')) throw new Error('event stream unavailable in this unit test');
  if (url.endsWith('/v1/status')) return response(scalarStatus());
  if (url.endsWith('/v1/transfers')) return response({ ok: true, pending: fullSnapshot.pending, recent: fullSnapshot.recent });
  if (url.endsWith('/v1/visibility')) {
    visible = JSON.parse(String(init?.body ?? '{}')).visible === true;
    return response({ ok: true, visible });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const { quickShareBridge } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
try {
  assert.equal(await quickShareBridge.connect(false), true);
  assert.deepEqual(quickShareBridge.getState().snapshot.recent.map(row => row.sessionId), ['completed-1']);

  await quickShareBridge.setVisible(false);
  const after = quickShareBridge.getState().snapshot;
  assert.equal(after.visible, false, 'visibility refresh must carry the new visibility state');
  assert.equal(Array.isArray(after.pending), true, 'visibility refresh must keep the pending transfer array');
  assert.deepEqual(after.recent.map(row => row.sessionId), ['completed-1'], 'visibility refresh must keep completed receipts');
} finally {
  quickShareBridge.forget();
}

console.log('PASS quickshare client keeps transfer continuity across visibility refreshes');
