/** Phone-share lifecycle regressions. Run against an app pinned to a private
 * local Worker: BASE_URL=http://localhost:3010 node scripts/verify-share-intake.mjs.
 * Cache/IndexedDB records are fixtures; room creation and rendered UI are real. */
import assert from 'node:assert/strict';
import { launchBrowser, gotoPage } from './lib.mjs';
import { acceptIncomingFile, pairDevices } from './lib/flow.mjs';

const BASE = (process.env.BASE_URL || 'http://localhost:3010').replace(/\/$/, '');
assert(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE), 'Use a private local app');
const browser = await launchBrowser();
let failures = 0;
const only = process.argv[2];

async function privateContext(options) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await context.route(/^https?:\/\/[^/]*\.workers\.dev\//, route => route.abort());
  await context.routeWebSocket(/\.workers\.dev\//, socket => socket.close());
  // Nearby discovery has its own gates; don't spend its socket quota here.
  await context.routeWebSocket(/\/lobby(?:\?|$)/, socket => socket.close());
  return context;
}

async function seed(page, { expired = false, draftCount = 0, sharedCount = 1 } = {}) {
  return page.evaluate(async ({ expired, draftCount, sharedCount }) => {
    if (expired) localStorage.setItem('sharetext.session.v1', JSON.stringify({
      roomId: crypto.randomUUID(), secret: 'a'.repeat(64), isCreator: true,
    }));
    const stored = JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null');
    if (draftCount) {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('sharetext-drafts', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('drafts');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('drafts', 'readwrite');
        tx.objectStore('drafts').put({ text: 'saved draft', updatedAt: Date.now(), attachments:
          Array.from({ length: draftCount }, (_, i) => ({
            id: crypto.randomUUID(), name: `saved-${i}.txt`, type: 'file', size: 1,
            mimeType: 'text/plain', status: 'draft', file: new File(['x'], `saved-${i}.txt`, { type: 'text/plain' }),
          })),
        }, `draft:${stored.roomId}`);
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
      });
      db.close();
    }
    const id = crypto.randomUUID();
    const cache = await caches.open('sharetexts-share-inbox-v1');
    const prefix = `${location.origin}/__share/${id}/`;
    const files = Array.from({ length: sharedCount }, (_, i) => ({ name: `shared-${i}.txt`, type: 'text/plain' }));
    await cache.put(prefix + 'meta', new Response(JSON.stringify({ at: Date.now(), text: 'shared text', files })));
    await Promise.all(files.map((_, i) => cache.put(prefix + i, new Response(`shared bytes ${i}`))));
    return id;
  }, { expired, draftCount, sharedCount });
}

async function storedRoom(page) {
  await gotoPage(page, BASE);
  await page.getByTestId('home-send').click();
  await page.getByTestId('pairing-code').waitFor({ timeout: 25000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')));
  await gotoPage(page, BASE + '/launch/index.html');
  // A remembered partner makes this a previously linked room on refresh.
  await page.evaluate(stored => localStorage.setItem('sharetext.session.v1', JSON.stringify({ ...stored, partnerName: 'Other device' })), stored);
}

async function waitForDraft(page, roomId, predicate, message) {
  let draft;
  for (let attempt = 0; attempt < 60; attempt++) {
    draft = await page.evaluate(async roomId => {
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('sharetext-drafts', 1);
        r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
      const result = await new Promise((resolve, reject) => {
        const r = db.transaction('drafts').objectStore('drafts').get(`draft:${roomId}`);
        r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
      db.close();
      return result;
    }, roomId);
    if (predicate(draft)) return;
    await page.waitForTimeout(50);
  }
  assert.fail(message);
}

const cases = {
  async retry(page, context, handoff = '?') {
    await context.addInitScript(() => {
      const send = WebSocket.prototype.send;
      let rejectNext = true;
      WebSocket.prototype.send = function (data) {
        let frame; try { frame = JSON.parse(data); } catch { /* binary */ }
        if (rejectNext && frame?.event === 'create_room') {
          rejectNext = false;
          queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'ack', id: frame.id, ok: false, code: 'RATE_LIMITED' }) })));
          return;
        }
        return send.call(this, data);
      };
    });
    const id = await seed(page);
    await gotoPage(page, `${BASE}/${handoff}share_id=${id}`);
    await page.getByTestId('create-retry').waitFor({ timeout: 25000 });
    assert.equal(new URL(page.url()).hash + new URL(page.url()).search, '', 'the consumed handoff is removed from the URL');
    assert.deepEqual(await page.evaluate(() => ({ files: window.__stHomeDropFiles?.length, text: window.__stPendingIntentText })), { files: 1, text: 'shared text' });
    await page.getByTestId('create-retry').click();
    await page.getByTestId('pairing-code').waitFor({ timeout: 25000 });
    assert.equal(await page.evaluate(() => window.__stHomeDropFiles?.length), 1, 'Retry retains the reviewable files');
    await page.getByTestId('task-back').click();
    assert.equal(await page.evaluate(() => window.__stHomeDropFiles), undefined, 'Cancel still discards the handoff');
  },
  async fragment(page, context) { await cases.retry(page, context, '#'); },
  async expired(page, context, linked = false) {
    // Make Cache Storage win the race: a slow restoration verdict must not
    // strand a share that was already staged beside the old credentials.
    await context.routeWebSocket(/\/ws\?/, socket => {
      const server = socket.connectToServer();
      let resumeId;
      socket.onMessage(data => {
        const frame = JSON.parse(String(data));
        if (frame.event === 'resume_room') resumeId = frame.id;
        server.send(data);
      });
      server.onMessage(async data => {
        const frame = JSON.parse(String(data));
        if (frame.type === 'ack' && frame.id === resumeId) {
          await page.waitForFunction(() => window.__stHomeDropFiles?.length === 1);
        }
        socket.send(data);
      });
    });
    const id = await seed(page, { expired: true });
    if (linked) await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('sharetext.session.v1'));
      stored.partnerName = 'Other phone';
      localStorage.setItem('sharetext.session.v1', JSON.stringify(stored));
    });
    const oldRoom = await page.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')).roomId);
    await gotoPage(page, `${BASE}/?share_id=${id}`);
    await page.waitForFunction(() => !location.search && window.__stHomeDropFiles?.length === 1);
    await page.waitForFunction(oldRoom => {
      const stored = JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null');
      return stored?.roomId && stored.roomId !== oldRoom;
    }, oldRoom, { timeout: 10000 });
    await page.getByTestId('pairing-code').waitFor({ timeout: 25000 });
    assert.equal(await page.evaluate(() => window.__stPendingIntentText), 'shared text');
  },
  async expiredLinked(page, context) { await cases.expired(page, context, true); },
  async largeDrop(page) {
    await storedRoom(page);
    await gotoPage(page, BASE);
    await page.getByTestId('composer').waitFor({ timeout: 25000 });
    // The home-drop handoff has no 20-file intake limit, unlike the phone
    // share target. Exercise its exact parked-file contract at pickup.
    await page.evaluate(() => {
      window.__stHomeDropFiles = Array.from({ length: 25 }, (_, i) => new File(['x'], `drop-${i}.txt`, { type: 'text/plain' }));
      window.dispatchEvent(new Event('sharetext:composer-intent'));
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="staged-attachment"]').length === 20, null, { timeout: 10000 });
    assert.match(await page.getByTestId('error-message').textContent(), /Not added/);
  },
  async disconnect(page) {
    await storedRoom(page);
    const id = await seed(page, { draftCount: 20, sharedCount: 1 });
    await gotoPage(page, `${BASE}/?share_id=${id}`);
    await page.getByTestId('error-message').waitFor({ timeout: 10000 });
    const roomId = await page.evaluate(() => JSON.parse(localStorage.getItem('sharetext.session.v1')).roomId);
    await waitForDraft(page, roomId, draft => draft?.pendingShares?.[0]?.files?.length === 1, 'The waiting share should be persisted before closing');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('sharetext.session.v1') || 'null')?.roomId);
    assert.equal(await page.evaluate(() => window.__stHomeDropFiles?.length || 0), 0, 'Disconnect cannot carry waiting files into another room');
    assert.equal(await page.evaluate(() => window.__stPendingIntentText || ''), '', 'The waiting caption is also discarded');
    await waitForDraft(page, roomId, draft => !draft, 'Closing should delete the room draft and waiting share');
  },
  async lateDisconnect(page, context) {
    await storedRoom(page);
    const id = await seed(page);
    await context.addInitScript(() => {
      const match = Cache.prototype.match;
      Cache.prototype.match = async function (request, options) {
        const response = await match.call(this, request, options);
        if (String(request?.url || request).includes('/__share/')) {
          window.__readingShare = true;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        return response;
      };
    });
    await gotoPage(page, `${BASE}/?share_id=${id}`);
    await page.waitForFunction(() => window.__readingShare);
    await page.getByTestId('composer').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.waitForFunction(async () => (await (await caches.open('sharetexts-share-inbox-v1')).keys()).length === 0);
    assert.equal(await page.evaluate(() => window.__stHomeDropFiles?.length || 0), 0, 'A late cache read cannot resurrect a closed room handoff');
    assert.equal(await page.evaluate(() => window.__stPendingIntentText || ''), '');
  },
  async fullDraft(page, _context, refresh = false) {
    await storedRoom(page);
    const id = await seed(page, { draftCount: 19, sharedCount: 2 });
    await gotoPage(page, `${BASE}/?share_id=${id}`);
    await page.getByTestId('composer').waitFor({ timeout: 25000 });
    await page.getByTestId('error-message').waitFor({ timeout: 10000 });
    assert.equal(await page.getByTestId('staged-attachment').count(), 19, 'A shared batch is not partly added');
    assert.equal(await page.getByTestId('composer').inputValue(), 'saved draft', 'The waiting caption must not send with the old draft');
    if (refresh) {
      // The composer saves after 250 ms; reload after that local write.
      await page.waitForTimeout(600);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId('composer').waitFor({ timeout: 25000 });
      await page.getByTestId('error-message').waitFor({ timeout: 10000 });
      assert.equal(await page.getByTestId('composer').inputValue(), 'saved draft');
      assert.equal(await page.getByTestId('staged-attachment').count(), 19);
    }
    await page.getByRole('button', { name: 'Remove attachment', exact: true }).first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="staged-attachment"]').length === 20 && !window.__stHomeDropFiles);
    assert(await page.getByTestId('composer').inputValue().then(value => value.includes('saved draft') && value.includes('shared text')));
    await page.getByTestId('error-message').waitFor({ state: 'hidden' });
  },
  async fullDraftRefresh(page, context) { await cases.fullDraft(page, context, true); },
  async rejection(page) {
    await storedRoom(page);
    await gotoPage(page, `${BASE}/?share_error=1`);
    await page.getByTestId('composer').waitFor({ timeout: 25000 });
    await page.getByTestId('error-message').waitFor({ timeout: 10000 });
    assert.match(await page.getByTestId('error-message').textContent(), /Couldn’t open that share/);
  },
  async limit(page) {
    await gotoPage(page, `${BASE}/?share_error=limit`);
    await page.getByText('Choose up to 20 files, no more than 100 MiB in total.', { exact: true }).waitFor();
    assert.equal(await page.getByTestId('create-retry').count(), 0, 'Retrying room creation cannot recover a rejected share');
    assert.equal(new URL(page.url()).searchParams.has('share_error'), false);
  },
  async outgoingLink(page, context) {
    await context.addInitScript(() => {
      window.shareCalls = [];
      window.copyCalls = [];
      Object.defineProperties(navigator, {
        canShare: { value: data => !!data.url },
        share: { value: async data => {
          window.shareCalls.push({ ...data, active: navigator.userActivation.isActive });
          throw new DOMException('Share rejected', window.shareError || 'AbortError');
        } },
        clipboard: { value: { writeText: async text => { window.copyCalls.push(text); } } },
      });
    });
    await gotoPage(page, BASE);
    await page.getByTestId('home-send').click();
    await page.getByTestId('pairing-code').waitFor({ timeout: 25000 });
    await page.locator('#send-segments-tab-link').click();
    const shareLink = page.getByRole('button', { name: 'Share…', exact: true });
    await shareLink.click();
    const result = await page.evaluate(() => ({ shares: window.shareCalls, copies: window.copyCalls }));
    assert.equal(result.shares.length, 1);
    assert.match(result.shares[0].url, /\/s\/[a-f0-9]{8}$/);
    assert.equal(result.shares[0].active, true);
    assert.deepEqual(result.copies, [], 'Cancelling does not copy or display confirmation');
    await shareLink.waitFor();
    await page.evaluate(() => { window.shareError = 'NotAllowedError'; });
    await shareLink.click();
    await page.getByRole('button', { name: 'Copied', exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.copyCalls), [result.shares[0].url]);
  },
  async receivedFileTouch(page, context) {
    await context.addInitScript(() => {
      window.shareCalls = [];
      window.downloadCalls = [];
      let gesture;
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        document.addEventListener(type, event => {
          if (event.target.closest?.('[data-testid="transfer-share"]')) {
            gesture = { type, trusted: event.isTrusted, pointer: event.pointerType };
          }
        }, true);
      }
      const anchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) window.downloadCalls.push(this.download);
        return anchorClick.call(this);
      };
      Object.defineProperties(navigator, {
        canShare: { value: data => data.files?.[0] instanceof File },
        share: { value: async ({ files: [file] }) => {
          window.shareCalls.push({ name: file.name, active: navigator.userActivation.isActive, gesture });
          throw new DOMException('Sharing unavailable', 'NotAllowedError');
        } },
      });
    });
    const senderContext = await privateContext({ locale: 'en' });
    try {
      const sender = await senderContext.newPage();
      await pairDevices(sender, page, BASE);
      const name = 'touch-share.txt';
      await sender.locator('input[type="file"]:not([accept]):not([webkitdirectory])').setInputFiles({
        name, mimeType: 'text/plain', buffer: Buffer.from('Share these bytes'),
      });
      await sender.getByTestId('send').click();
      await acceptIncomingFile(page, name);
      const share = page.getByTestId('transfer-share');
      await share.waitFor();
      await page.waitForFunction(() => !navigator.userActivation.isActive);
      await share.tap();
      assert.deepEqual(await page.evaluate(() => window.shareCalls), [
        { name, active: true, gesture: { type: 'click', trusted: true, pointer: 'touch' } },
      ], 'Share calls the platform once, during the activating click');
      assert.deepEqual(await page.evaluate(() => window.downloadCalls), [], 'Permission denial must not download the file');
      const download = page.waitForEvent('download');
      await page.getByTestId('transfer-download').tap();
      assert.equal((await download).suggestedFilename(), name, 'Download remains an explicit fallback');
    } finally {
      await senderContext.close();
    }
  },
};

try {
  for (const [name, run] of Object.entries(cases)) {
    if (only && name !== only) continue;
    const context = await privateContext({ locale: 'en', viewport: { width: 390, height: 844 }, hasTouch: name === 'receivedFileTouch' });
    const page = await context.newPage();
    try {
      await gotoPage(page, BASE + '/launch/index.html');
      await run(page, context);
      console.log(`PASS share intake: ${name}`);
    } catch (error) {
      failures++;
      console.error(`FAIL share intake: ${name}: ${error.message}`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
assert.equal(failures, 0, `${failures} phone-share lifecycle regression(s)`);
