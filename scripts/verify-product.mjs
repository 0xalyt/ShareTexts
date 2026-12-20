/** Byte-level share-target and real completion/install/funnel contracts.
 * No browser, server, network or production Worker is involved. */
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';

const origin = 'https://share.test';
const store = new Map();
const requests = [];
const target = new EventTarget();
globalThis.window = Object.assign(target, {
  location: { origin, hash: '', pathname: '/' }, onbeforeinstallprompt: null,
  matchMedia: () => ({ matches: false }),
});
globalThis.location = window.location;
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Chromium', maxTouchPoints: 0 } });
globalThis.fetch = async (url, options) => { requests.push({ url, ...options }); return new Response(); };

class Cache {
  entries = new Map();
  async add(key) { return this.put(key, new Response('precached')); }
  async match(key) { return this.entries.get(new URL(typeof key === 'string' ? key : key.url, origin).href)?.clone(); }
  async put(key, response) { this.entries.set(new URL(typeof key === 'string' ? key : key.url, origin).href, response.clone()); }
  async keys() { return [...this.entries.keys()].map(key => new Request(key)); }
  async delete(key) { return this.entries.delete(typeof key === 'string' ? key : key.url); }
}
const inbox = new Cache();
globalThis.caches = { open: async () => inbox };
const temporary = mkdtempSync(path.join(tmpdir(), 'sharetexts-product-'));
try {
  const output = await build({
    stdin: { contents: `export * from './src/lib/pwaInstall'; export * from './src/lib/completedItems'; export * from './src/lib/shareTarget'; export * from './src/lib/iosShareActivation'; export * from './src/lib/telemetry'; export * from './src/lib/insights'; export * from './src/lib/space/live'; export * from './src/lib/systemShare';`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'browser', write: false,
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.VITE_CI_LOCAL_WORKER': '"1"',
      'import.meta.env.VITE_SIGNALING_URL': '"http://localhost:8787"',
      'import.meta.env.VITE_SOCKET_URL': 'undefined',
    },
  });
  const file = path.join(temporary, 'product.mjs');
  writeFileSync(file, output.outputFiles[0].contents);
  const product = await import(pathToFileURL(file));
  product.initInstallCapture();
  let promptCalls = 0;
  const installable = new Event('beforeinstallprompt', { cancelable: true });
  installable.prompt = async () => { promptCalls += 1; };
  installable.userChoice = Promise.resolve({ outcome: 'dismissed' });
  window.dispatchEvent(installable);
  assert(installable.defaultPrevented, 'native unsolicited install prompt is suppressed');
  product.noteVisit(); product.noteVisit();
  assert.equal(product.shouldOfferInstall(true), false, 'visits/room creation are not success');
  product.noteCompletedItem('one', false, 'room-private-a');
  assert.equal(product.shouldOfferInstall(), false, 'one completed item is too early');
  product.noteCompletedItem('one', true, 'room-private-a');
  assert.equal(product.completedItemCount(), 1, 'duplicate receipts do not count');
  product.noteCompletedItem('two', true, 'room-private-a');
  assert.equal(product.shouldOfferInstall(), true, 'two completed items earn the offer');
  assert.equal(promptCalls, 0, 'earning the offer never calls the browser prompt');
  window.matchMedia = () => ({ matches: true });
  assert.equal(product.shouldOfferInstall(), false, 'installed windows never see an offer');
  window.matchMedia = () => ({ matches: false });
  const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
  navigator.userAgent = safari;
  assert.equal(product.isManualInstallPlatform(), true, 'iPhone Safari has honest manual instructions');
  navigator.userAgent = safari.replace('iPhone; CPU iPhone OS 18_0 like Mac OS X', 'Macintosh; Intel Mac OS X 10_15');
  navigator.maxTouchPoints = 5;
  assert.equal(product.isManualInstallPlatform(), true, 'desktop-mode iPad Safari has manual instructions');
  navigator.maxTouchPoints = 0;
  assert.equal(product.isManualInstallPlatform(), false, 'desktop Safari is not mistaken for iPad');
  navigator.userAgent = safari.replace('Version/18.0', 'CriOS/130.0');
  assert.equal(product.isManualInstallPlatform(), false, 'other iOS browsers are not given Safari menu instructions');
  navigator.userAgent = safari.replace('Version/18.0 Mobile/15E148 Safari/604.1', 'Mobile/15E148 [FBAN/FBIOS]');
  assert.equal(product.isManualInstallPlatform(), false, 'embedded iOS browsers are not offered an unsupported action');
  navigator.userAgent = 'Chromium';
  product.noteConnectedRoom('room-private-a');
  assert(!requests.some(r => r.body === 'product.second_session'), 'same-room reconnect is not a second session');
  product.noteConnectedRoom('room-private-b'); product.noteConnectedRoom('room-private-b');
  assert.equal(requests.filter(r => r.body === 'product.second_session').length, 1);
  product.productEvent('product.first_item_received');
  assert.equal(requests.filter(r => r.body === 'product.first_item_received').length, 1, 'receive funnel is once per load');
  assert(requests.every(r => !JSON.stringify(r).includes('room-private')), 'room ids never enter telemetry');

  // Private usage insights: batched flush, drop-off + quick-back + code error,
  // allowlist enforcement, and DNT/GPC/opt-out suppression.
  const beforeInsights = requests.length;
  const stopInsights = product.initInsights();
  product.noteInsightStage('sending');
  product.noteInsightStage('idle'); // quick back -> drop_send_waiting + friction_quick_back
  product.noteInsightAction('code_error');
  window.dispatchEvent(new Event('pagehide'));
  const insightReqs = requests.slice(beforeInsights);
  assert.equal(insightReqs.length, 1, 'multiple insight counters coalesce into a single POST /api/event');
  const batchPayload = JSON.parse(insightReqs[0].body);
  assert.equal(batchPayload.counts['insight.drop_send_waiting'], 1);
  assert.equal(batchPayload.counts['insight.friction_quick_back'], 1);
  assert.equal(batchPayload.counts['insight.friction_code_error'], 1);
  assert.equal(batchPayload.counts['insight.visit_engaged_action'], 1);
  assert.equal(product.sendEventBatch({ 'insight.unknown_pii': 1 }), false, 'non-allowlisted insight keys are dropped');
  stopInsights();
  localStorage.setItem('sharetext.insights.optout.v1', '1');
  assert.equal(product.sendEventBatch({ 'insight.tap_send': 1 }), false, 'local opt-out suppresses insight batches');
  localStorage.removeItem('sharetext.insights.optout.v1');
  navigator.doNotTrack = '1';
  assert.equal(product.sendEventBatch({ 'insight.tap_send': 1 }), false, 'DNT=1 suppresses insight batches');
  delete navigator.doNotTrack;
  navigator.globalPrivacyControl = true;
  assert.equal(product.sendEventBatch({ 'insight.tap_send': 1 }), false, 'GPC suppresses insight batches');
  delete navigator.globalPrivacyControl;
  let stateChanges = 0;
  window.addEventListener(product.INSTALL_STATE_EVENT, () => { stateChanges += 1; });
  assert.equal(await product.promptInstall(), true, 'the explicit action calls the browser');
  assert.equal(promptCalls, 1, 'one browser event can only be consumed once');
  assert.equal(await product.promptInstall(), false, 'a consumed event cannot be reused');
  assert.equal(product.shouldOfferInstall(), false, 'declining the native prompt is final');
  assert.equal(store.get('sharetext.install.mute.v1'), 'never', 'refusal survives reload without an expiry');
  assert(stateChanges > 0, 'consumption and refusal update mounted offers and links');
  store.set('sharetext.install.mute.v1', String(Date.now() - 30 * 86400000));
  const reloaded = await import(pathToFileURL(file).href + '?reload');
  assert.equal(reloaded.isSnoozedOrMuted(), true, 'old Not now answers do not expire after reload');
  store.delete('sharetext.install.mute.v1');
  const originalSet = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('Storage unavailable'); };
  assert.doesNotThrow(() => reloaded.silenceInstall(), 'refusal works when storage is unavailable');
  assert.equal(reloaded.isSnoozedOrMuted(), true, 'an in-memory refusal still wins');
  localStorage.setItem = originalSet;
  console.log('PASS completion/install: earned timing, native gesture, final refusal, standalone, Safari detection, state updates, storage failure and funnel privacy');

  const shareCalls = [];
  const urlData = { url: 'https://example.com/' };
  assert.equal(await product.trySystemShare(urlData), false, 'copy fallback without Web Share');
  navigator.share = data => { shareCalls.push(data); return Promise.resolve(); };
  assert.equal(await product.trySystemShare(urlData), false, 'copy fallback without canShare');
  navigator.canShare = () => false;
  assert.equal(await product.trySystemShare(urlData), false, 'copy fallback for unsupported data');
  assert.equal(shareCalls.length, 0);
  navigator.canShare = data => !!(data.url || data.text || data.files?.[0] instanceof File);
  assert.equal(await product.trySystemShare(urlData), true);
  assert.equal(await product.trySystemShare({ text: 'hello' }), true);
  assert.deepEqual(shareCalls, [urlData, { text: 'hello' }]);
  navigator.share = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  assert.equal(await product.trySystemShare(urlData), true, 'cancel has no clipboard fallback');
  navigator.share = async () => { throw new DOMException('Unavailable', 'NotAllowedError'); };
  assert.equal(await product.trySystemShare(urlData), false, 'system errors fall back');
  console.log('PASS system share: URL, text, quiet cancel and fallbacks');

  const listeners = {};
  const self = { location: { origin }, addEventListener: (type, fn) => { listeners[type] = fn; } };
  const shell = new Cache();
  let offline = false;
  const shellFetch = async () => {
    if (offline) throw new Error('offline');
    const response = new Response('network', { headers: { 'content-type': 'text/html' } });
    Object.defineProperty(response, 'type', { value: 'basic' });
    return response;
  };
  const mockCaches = { open: async key => key === 'sharetexts-share-inbox-v1' ? inbox : shell };
  vm.runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches: mockCaches, crypto, Request, Response, URL, File, Set, Date, console, fetch: shellFetch });
  const requestShell = async (path, mode = 'navigate', headers = {}) => {
    const request = { url: origin + path, mode, method: 'GET', headers: new Headers(headers) };
    const waits = [];
    let response;
    listeners.fetch({ request, waitUntil: p => waits.push(p), respondWith: p => { response = p; } });
    const result = await response;
    await Promise.all(waits);
    return result;
  };
  const apiPath = '/space/00000000-0000-0000-0000-000000000000/items/private/download';
  await shell.put(origin + apiPath, new Response('old private bytes'));
  assert.equal(await requestShell(apiPath, 'cors', { authorization: 'Bearer fixture' }), undefined, 'never serve previous private Cache Storage entries');
  assert.equal(await requestShell(apiPath), undefined, 'a direct API navigation must not get the app shell');
  assert.equal(await requestShell('/api/preview?url=fixture', 'cors'), undefined, 'preview URLs bypass Cache Storage');
  assert.equal(await (await requestShell('/docs')).text(), 'network');
  assert.equal(await (await shell.match(origin + '/docs')).text(), 'network', 'public pages still revalidate to their own cache entry');
  for (const path of ['/launch/', '/launch/index.html']) {
    assert.equal(await (await requestShell(path)).text(), 'network');
    assert.equal(await (await shell.match(origin + path)).text(), 'network', 'Launch Kit gets its own cache entry');
  }
  assert.equal(await (await requestShell('/?share_id=old-worker')).text(), 'network');
  assert.equal(await shell.match(origin + '/?share_id=old-worker'), undefined, 'legacy handoff IDs are not persisted');
  let installed;
  listeners.install({ waitUntil: promise => { installed = promise; } });
  await installed;
  await shell.put(origin + '/index.html', new Response('offline shell'));
  offline = true;
  assert.equal(await (await requestShell('/browsers/chrome.svg', 'cors'))?.text(), 'precached', 'browser artwork loads offline without a prior request');
  assert.equal(await requestShell('/browsers/unlisted.svg', 'cors'), undefined, 'unlisted paths stay outside the shell cache');
  console.log('PASS service worker: allowlisted browser artwork is available on first offline use');
  assert.equal(await (await requestShell('/launch/')).text(), 'network', 'offline Launch Kit uses its cached page, not the app shell');
  assert.equal(await (await requestShell('/space/join?code=fixture')).text(), 'offline shell');
  assert.equal(await shell.match(origin + '/space/join?code=fixture'), undefined, 'offline invitation does not create a credential-bearing cache key');
  console.log('PASS service worker: private requests bypass Cache Storage; public pages including the Launch Kit work offline; offline invites keep the shell without caching invitation URLs');
  const share = async form => {
    let pending;
    const request = new Request(origin + '/share-target', { method: 'POST', body: form });
    listeners.fetch({ request, respondWith: response => { pending = response; } });
    return pending;
  };
  const form = new FormData();
  form.set('share_text', 'hello from the share sheet');
  form.set('share_url', 'https://example.com/');
  form.append('files', new File([new Uint8Array([0, 255, 7, 8])], 'photo.png', { type: 'image/png' }));
  form.append('files', new File(['a note'], 'note.txt', { type: 'text/plain' }));
  const arrival = await share(form);
  assert.equal(arrival.status, 303);
  const id = new URL(arrival.headers.get('location')).searchParams.get('share_id');
  assert(id, 'successful share redirects with an opaque local handoff id');
  const first = product.takeSharedItems(id);
  assert.equal(product.takeSharedItems(id), first, 'StrictMode reads share a single promise');
  const items = await first;
  assert.equal(items.text, 'hello from the share sheet\nhttps://example.com/');
  assert.equal(items.files[0].name, 'photo.png');
  assert.equal(items.files[0].type, 'image/png');
  assert.deepEqual([...new Uint8Array(await items.files[0].arrayBuffer())], [0, 255, 7, 8]);
  assert.equal(items.files[1].size, 6);
  assert.equal((await inbox.keys()).length, 0, 'consumption clears temporary bytes');
  await assert.rejects(product.takeSharedItems(id), /expired/, 'completed reads release their file references');
  await assert.rejects(product.takeSharedItems('../bad-id'));

  const stalePrefix = `${origin}/__share/${crypto.randomUUID()}/`;
  await inbox.put(stalePrefix + 'meta', new Response('broken JSON'));
  await inbox.put(stalePrefix + '0', new Response('old bytes'));
  const combo = new FormData();
  combo.set('share_title', '  Page title  ');
  combo.append('share_text', 'caption\nwith formatting');
  combo.append('share_text', 'https://example.com/');
  combo.set('share_url', 'https://example.com/');
  const comboId = new URL((await share(combo)).headers.get('location')).searchParams.get('share_id');
  assert.deepEqual(await product.takeSharedItems(comboId), { text: 'Page title\ncaption\r\nwith formatting\nhttps://example.com/', files: [] });
  assert.equal((await inbox.keys()).length, 0, 'a broken abandoned share cannot block the next one');

  const canceled = await share(form);
  const canceledId = new URL(canceled.headers.get('location')).searchParams.get('share_id');
  assert.equal(await product.intakeShare(canceledId, () => false), false);
  assert.equal(window.__stHomeDropFiles, undefined, 'a canceled cache read cannot restage files');
  assert.equal(window.__stPendingIntentText, undefined, 'a canceled cache read cannot restage text');
  assert.equal((await inbox.keys()).length, 0, 'canceling during a read still deletes the cached bytes');

  const expiredId = crypto.randomUUID();
  const base = `${origin}/__share/${expiredId}/`;
  await inbox.put(base + 'meta', new Response(JSON.stringify({ at: Date.now() - 601_000, text: 'old', files: [] })));
  await assert.rejects(product.takeSharedItems(expiredId), /expired/);
  assert.equal((await inbox.keys()).length, 0);
  // iOS share activation: the platform gate is the whole honesty of the
  // feature — an Android or desktop user must never see the offer.
  assert.equal(product.IOS_SHARE_URL_PREFIX, 'https://sharetexts.online/#share=');
  assert.equal(product.isIosPlatform(), false, 'the harness Chromium UA is not iOS');
  assert.equal(product.shouldOfferIosActivation(), false, 'non-iOS never sees the offer');
  // The mute is permanent — the one law the offer lives by. On an iPhone UA
  // the offer would appear; silenced, it never does.
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', maxTouchPoints: 5 } });
  assert.equal(product.isIosPlatform(), true, 'an iPhone UA is detected');
  assert.equal(product.shouldOfferIosActivation(), true, 'unmuted iOS is eligible');
  product.silenceIosActivation();
  assert.equal(product.shouldOfferIosActivation(), false, 'a muted offer never shows');
  try { localStorage.removeItem('sharetext.ios-activation.mute.v1'); } catch { /* reset */ }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Chromium', maxTouchPoints: 0 } });

  const excess = new FormData();
  for (let i = 0; i < 21; i++) excess.append('files', new File(['x'], `${i}.txt`));
  assert.equal(new URL((await share(excess)).headers.get('location')).searchParams.get('share_error'), 'limit');
  const maxCount = new FormData();
  for (let i = 0; i < 20; i++) maxCount.append('files', new File(['x'], `${i}.txt`));
  const maxCountId = new URL((await share(maxCount)).headers.get('location')).searchParams.get('share_id');
  assert.equal((await product.takeSharedItems(maxCountId)).files.length, 20);
  const limit = new FormData();
  const megabyte = new Blob([new Uint8Array(1024 * 1024)]);
  limit.set('files', new File([...Array(100).fill(megabyte), 'x'], 'too-large.bin'));
  // Exercise the byte cap without serializing a 100 MiB multipart request.
  let tooLarge;
  listeners.fetch({
    request: { url: origin + '/share-target', method: 'POST', formData: async () => limit },
    respondWith: response => { tooLarge = response; },
  });
  assert.equal(new URL((await tooLarge).headers.get('location')).searchParams.get('share_error'), 'limit');
  assert(new URL((await share(new FormData())).headers.get('location')).searchParams.has('share_error'));
  const emptyFile = new FormData();
  emptyFile.append('files', new File([], 'empty.txt', { type: 'text/plain' }));
  assert(new URL((await share(emptyFile)).headers.get('location')).searchParams.has('share_error'), 'empty files must not enter a transfer that cannot complete');
  assert.equal((await inbox.keys()).length, 0, 'rejected shares leave no files behind');
  const originalPut = inbox.put.bind(inbox);
  inbox.put = async (key, response) => {
    if (String(key).endsWith('/1')) throw new Error('Simulated quota failure');
    await new Promise(resolve => setTimeout(resolve, 10));
    return originalPut(key, response);
  };
  assert(new URL((await share(form)).headers.get('location')).searchParams.has('share_error'));
  assert.equal((await inbox.keys()).length, 0, 'quota failure waits for pending writes before cleanup');
  inbox.put = originalPut;
  console.log('PASS share target: POST, byte fidelity, MIME/name, text, empty files, consume-once cache, expiry, limits and failure cleanup');

  let ws;
  const statuses = [];
  const events = [];
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: class {
    sent = [];
    closed = false;
    constructor() { ws = this; }
    send(frame) { this.sent.push(JSON.parse(frame)); }
    close() { this.closed = true; }
  } });
  const dispose = product.connectSpaceLive('space', 'credential', 'device', {
    onEvent: event => events.push(event.event),
    onStatus: state => statuses.push(state),
  });
  const spaceFrame = event => ws.onmessage({ data: JSON.stringify({ type: 'event', event, payload: {} }) });
  ws.onopen();
  assert.deepEqual(statuses, ['connecting'], 'WebSocket open is not authorized live status');
  spaceFrame('space_sync');
  assert.equal(statuses.at(-1), 'live');
  spaceFrame('space_auth_failed');
  assert.equal(statuses.at(-1), 'connecting');
  assert.equal(ws.sent.length, 2, 'recover lost authorization once on the current connection');
  spaceFrame('space_sync');
  assert.equal(statuses.at(-1), 'live', 'a successful rejoin restores the live session');
  spaceFrame('space_auth_failed');
  ws.onclose({ code: 4001, reason: 'unauthorized' });
  assert.equal(events.filter(event => event === 'space_auth_failed').length, 1);
  assert(ws.closed, 'terminal auth failure stops the connection');
  assert(!statuses.includes('offline'), 'terminal auth failure does not schedule reconnect');
  dispose();
  console.log('PASS Space live: authenticated status, hibernation rejoin, and terminal rejection without reconnect');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
