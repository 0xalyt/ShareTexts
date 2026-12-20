#!/usr/bin/env node
/** Isolated component regressions; no signaling/production service required.
 * Run: node scripts/verify-motion-contracts.mjs
 * BROWSERS=chromium,firefox,webkit tests the same contracts across engines.
 * The fixture exists only in this test server, never in the shipped app. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import * as engines from 'playwright';

const fixture = `
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion, MotionConfig, AnimatePresence, m } from 'motion/react';
import { MotionSurface } from '/src/components/ui/MotionSurface';
import { DUR, SPRING } from '/src/lib/motion/tokens';
import { I18nProvider } from '/src/lib/i18n';
import { NumberTicker } from '/src/components/NumberTicker';
import { MorphButton } from '/src/components/MorphButton';
import { TransferFlight } from '/src/components/TransferFlight';
import { SlideToConfirm } from '/src/components/SlideToConfirm';
import { Segmented } from '/src/components/ui/Segmented';
import { StandardSwitch } from '/src/components/StandardSwitch';
import { Sheet } from '/src/components/ui/Sheet';
import { PairingGuide } from '/src/components/ui/PairingGuide';
import { ConnectHandshake } from '/src/components/ConnectHandshake';
import { TransferStamp } from '/src/components/TransferStamp';
import { AttachmentPanel, AttachmentTrigger } from '/src/components/AttachmentPanel';
import { SavedItemsOverlay } from '/src/components/SavedItemsOverlay';
import { DevicePicker } from '/src/components/DevicePicker';
import { EmojiReaction } from '/src/components/spaceui/EmojiReaction';
import { saveItem } from '/src/lib/savedStore';
import { initMotionIntent } from '/src/lib/motionIntent';
import motionFeatures from '/src/lib/motionFeatures';
import { loadMotionFeatures } from '/src/lib/motionFeatureLoader';
import { useRoomDraft } from '/src/lib/useRoomDraft';
import { loadDraft } from '/src/lib/draftStore';
import '/src/index.css';
import '/src/styles/apple-dna.css';
initMotionIntent();
// The harness passes the features object synchronously (the contracts need
// real animation), which bypasses the async loader — without this call the
// loader's readiness flag never flips and every MotionSurface would degrade
// its entrance, defeating the very contracts under test. Production goes
// through the loader, where the flag reflects reality.
loadMotionFeatures();
function Fixture() {
  const [draftKey, setDraftKey] = useState('contract-draft');
  const draft = useRoomDraft(draftKey);
  window.draftContracts = { ...draft, setDraftKey, read: () => loadDraft('contract-draft') };
  const [number, setNumber] = useState(209);
  const [progress, setProgress] = useState(0);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('one');
  const [calls, setCalls] = useState(0);
  const [confirmed, setConfirmed] = useState(0);
  const [guide, setGuide] = useState(0);
  const [complete, setComplete] = useState(false);
  const [connected, setConnected] = useState(false);
  const [menu, setMenu] = useState(false);
  const [selected, setSelected] = useState('');
  const [surface, setSurface] = useState(false);
  const [slowSurface, setSlowSurface] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switchOn, setSwitchOn] = useState(false);
  const trigger = useRef(null);
  const feed = useRef(null);
  const resolve = useRef(null);
  window.contracts = { setNumber, setProgress, setComplete, setConnected, setSurface, setSlowSurface,
    pickerToSheet() { setPickerOpen(false); setOpen(true); },
    async seedSavedImage() {
      const blob = await (await fetch('/icon-192.png')).blob();
      await saveItem({ originKey: 'motion-photo', kind: 'image', createdAt: Date.now(),
        filename: 'motion-photo.png', mimeType: blob.type, size: blob.size, blob });
    },
  };
  return <MotionConfig reducedMotion="user"><I18nProvider>
    <main style={{ padding: 16, width: 320 }}>
      <button id="surface-open" onClick={() => setSurface(true)}>Open surface</button>
      <div data-reaction-anchor style={{ marginTop: 160, height: 120, display: 'flex', alignItems: 'center' }}><EmojiReaction triggerLabel="React" onReact={() => setCalls(n => n + 1)} /></div>
      <button id="saved-open" onClick={() => setSavedOpen(true)}>Open library</button>
      <button id="picker-open" onClick={() => setPickerOpen(true)}>Open recipients</button>
      <AnimatePresence>{pickerOpen && <m.div initial={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 1 }}><DevicePicker peers={[{ id: 'phone', name: 'Phone', platform: 'phone', link: 'connected' }]} selected={[]} onToggle={() => {}} onSelectAll={() => {}} onClear={() => {}} onClose={() => setPickerOpen(false)} /></m.div>}</AnimatePresence>
      <SavedItemsOverlay open={savedOpen} onClose={() => setSavedOpen(false)} />
      <AnimatePresence>{surface && <MotionSurface id="surface" initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 14 }} transition={slowSurface ? { type: 'tween', duration: 10, ease: 'linear' } : { type: 'spring', ...SPRING.snap, opacity: { duration: DUR.short / 1000 } }}><button id="surface-close" onClick={() => setSurface(false)}>Close surface</button></MotionSurface>}</AnimatePresence>
      <span id="ticker"><NumberTicker value={number} /></span>
      <MorphButton label="Copy" doneLabel="Copied" loadingLabel="Copying" data-testid="morph"
        onPress={() => { setCalls(n => n + 1); return new Promise(done => { resolve.current = done; }); }} />
      <button id="resolve" onClick={() => resolve.current?.()}>Resolve</button>
      <output id="calls">{calls}</output>
      <Segmented testId="tabs" label="Method" options={[{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }]} value={tab} onChange={setTab} />
      <SlideToConfirm label="Disconnect" armedLabel="Release" testId="slide" onConfirm={() => setConfirmed(n => n + 1)} />
      <output id="confirmed">{confirmed}</output>
      <StandardSwitch checked={switchOn} onChange={setSwitchOn} ariaLabel="Test setting" testId="test-setting" />
      <button id="open" onClick={() => setOpen(true)}>Open sheet</button>
      <div id="feed" ref={feed} style={{ position: 'relative', height: 240, width: 280, marginTop: 20 }} />
      <TransferFlight feedRef={feed} progress={progress} reverse={false} name="photo.jpg" size={1024} />
      <Sheet open={open} onClose={() => setOpen(false)} label="Test sheet" testId="sheet"><div style={{ height: 400 }}>Sheet content</div></Sheet>
      <section className="st-task" style={{ marginTop: 24 }}>
        <button id="guide" onClick={() => setGuide(n => n + 1)}>Show handoff</button>
        {guide > 0 && <div key={guide}><PairingGuide /><PairingGuide receiving /><ConnectHandshake phase={connected ? 'connected' : 'connecting'} /></div>}
        <TransferStamp name="notes.pdf" complete={complete} active={!complete} />
        <output id="selected">{selected}</output>
        <div style={{ position: 'relative', marginTop: 280 }}>
          <AttachmentTrigger isOpen={menu} onToggle={() => setMenu(v => !v)} buttonRef={trigger} />
          <AttachmentPanel isOpen={menu} onClose={() => setMenu(false)} buttonRef={trigger} onSelectType={setSelected} />
        </div>
      </section>
    </main>
  </I18nProvider></MotionConfig>;
}
createRoot(document.getElementById('root')).render(
  <LazyMotion features={motionFeatures} strict><Fixture /></LazyMotion>
);
`;

const server = await createServer({
  configFile: false,
  plugins: [react(), tailwindcss(), {
    name: 'motion-contract-fixture',
    resolveId(id) { if (id === '/__motion_contracts.tsx') return '\0motion-contracts.tsx'; },
    async load(id) {
      if (id === '\0motion-contracts.tsx') {
        return (await transformWithEsbuild(fixture, 'motion-contracts.tsx', { loader: 'tsx', jsx: 'automatic' })).code;
      }
    },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/__motion_contracts') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end(await vite.transformIndexHtml('/__motion_contracts', '<!doctype html><html><body><div id="root"></div><script type="module" src="/__motion_contracts.tsx"></script></body></html>'));
      });
    },
  }],
  server: { host: '127.0.0.1', port: 0 },
});

const until = async (read, predicate, message) => {
  const start = Date.now();
  while (Date.now() - start < 4000) {
    if (predicate(await read())) return;
    await new Promise(resolve => setTimeout(resolve, 16));
  }
  assert.fail(message);
};
const phase = page => page.locator('[data-testid="morph"]').getAttribute('data-morph-state');

try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__motion_contracts`;
  for (const engine of (process.env.BROWSERS || 'chromium').split(',')) {
    // A disposable normal profile exercises real Saved bytes. WebKit's
    // ephemeral/private contexts reject IndexedDB Blob writes outright.
    const profile = await mkdtemp(join(tmpdir(), 'sharetexts-motion-'));
    const context = await engines[engine].launchPersistentContext(profile, {
      headless: true, viewport: { width: 390, height: 844 },
    });
    try {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const page = await context.newPage();
        await page.emulateMedia({ reducedMotion });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(url);
        await page.waitForSelector('#ticker');
        if (reducedMotion === 'no-preference') {
          await page.waitForFunction(() => window.draftContracts?.draftReady);
          const idle = await context.newPage();
          await idle.goto(url);
          await idle.waitForFunction(() => window.draftContracts?.draftReady);
          await page.evaluate(() => window.draftContracts.setInputText('A newer persisted draft'));
          await until(() => page.evaluate(async () => (await window.draftContracts.read())?.text), text => text === 'A newer persisted draft', 'Edited draft must save');
          const afterIdleEvents = await idle.evaluate(async () => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('pagehide'));
            window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
            return (await window.draftContracts.read())?.text;
          });
          assert.equal(afterIdleEvents, 'A newer persisted draft', 'Idle lifecycle events must not overwrite another tab');
          await idle.evaluate(() => window.draftContracts.setDraftKey('another-draft'));
          await idle.waitForFunction(() => window.draftContracts.draftReady);
          assert.equal(await idle.evaluate(async () => (await window.draftContracts.read())?.text), 'A newer persisted draft', 'Idle key cleanup must not overwrite another tab');
          await page.evaluate(() => window.draftContracts.setInputText('Latest unsent edit'));
          await page.waitForFunction(() => window.draftContracts.inputText === 'Latest unsent edit');
          assert.equal(await page.evaluate(async () => {
            window.dispatchEvent(new Event('pagehide'));
            return (await window.draftContracts.read())?.text;
          }), 'Latest unsent edit', 'Pagehide must still flush a local edit');
          await idle.close();
          console.log('PASS ' + engine + ': idle draft lifecycle/key cleanup preserves newer tab edits; local edits flush');
          for (const failure of ['throw', 'abort']) {
            const text = 'Retry after ' + failure;
            await page.evaluate(({ text, failure }) => {
              const put = IDBObjectStore.prototype.put;
              window.failedDraftWrites = 0;
              window.restoreDraftWrites = () => { IDBObjectStore.prototype.put = put; };
              IDBObjectStore.prototype.put = function (...args) {
                if (failure === 'throw') {
                  window.failedDraftWrites++;
                  throw new DOMException('Temporary test quota failure', 'QuotaExceededError');
                }
                const request = put.apply(this, args);
                request.addEventListener('success', () => {
                  window.failedDraftWrites++;
                  this.transaction.abort();
                }, { once: true });
                return request;
              };
              window.draftContracts.setInputText(text);
            }, { text, failure });
            await page.waitForFunction(() => window.failedDraftWrites > 0);
            assert.notEqual(await page.evaluate(async () => (await window.draftContracts.read())?.text), text, failure + ': injected failure must not commit');
            assert.equal(await page.evaluate(async () => {
              window.restoreDraftWrites();
              window.dispatchEvent(new Event('pagehide'));
              return (await window.draftContracts.read())?.text;
            }), text, failure + ': failed edits must retry after storage recovers');
          }
          console.log('PASS ' + engine + ': failed and aborted draft writes remain retryable');
        }
        if (reducedMotion === 'reduce') {
          assert.equal(await page.locator('#ticker > span > [aria-hidden]').innerText(), '209');
          assert.equal(await page.locator('.num-ticker__strip').count(), 0);
          await page.evaluate(() => window.contracts.setNumber(103));
          await until(() => page.locator('#ticker > span > [aria-hidden]').innerText(), text => text === '103', 'Static digits must update');
        }

        // Keyboard surfaces are immediate, and a later pointer never replays
        // their entry. Every exiting surface releases focus and hit-testing.
        await page.locator('#surface-open').focus();
        await page.keyboard.press('Enter');
        const surface = page.locator('#surface');
        assert.equal(await surface.evaluate(el => getComputedStyle(el).opacity), '1');
        assert.equal(await surface.getAttribute('data-motion-entry'), 'quiet');
        await page.locator('#surface-close').hover();
        assert.equal(await surface.evaluate(el => el.getAnimations().length), 0);
        await page.locator('#surface-close').click();
        await surface.waitFor({ state: 'detached' });
        // Native keyboard activation toggles once. Drag cancellation (for
        // example scrolling a Settings sheet) must leave the value alone.
        const setting = page.getByTestId('test-setting');
        await setting.focus();
        await page.keyboard.press('Space');
        assert.equal(await setting.getAttribute('aria-checked'), 'true');
        await page.keyboard.press('Enter');
        assert.equal(await setting.getAttribute('aria-checked'), 'false');
        const box = await setting.boundingBox();
        assert.ok(box.height >= 44, 'Switch target must fit a finger');
        await page.mouse.move(box.x + 14, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2, { steps: 4 });
        await setting.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' });
        await page.mouse.up();
        assert.equal(await setting.getAttribute('aria-checked'), 'false', 'Canceled drag must not commit a setting');
        // Keyboard intent must settle an active pointer entrance on its own,
        // without a click/state update in the owning component.
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.evaluate(() => window.contracts.setSlowSurface(true));
        await page.locator('#surface-open').click();
        assert.ok(Number(await surface.evaluate(el => getComputedStyle(el).opacity)) < 0.5);
        await page.keyboard.press('Shift');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await surface.evaluate(el => getComputedStyle(el).opacity), '1', 'Keyboard intent did not settle pointer entrance');
        await page.locator('#surface-close').focus();
        await page.keyboard.press('Enter');
        await surface.waitFor({ state: 'detached' });
        await page.evaluate(() => window.contracts.setSlowSurface(false));
        await page.emulateMedia({ reducedMotion });

        // The palette carries all six choices; no delayed child entrance.
        await page.setViewportSize({ width: 320, height: 760 });
        const reaction = page.getByRole('button', { name: 'React', exact: true });
        await page.evaluate(() => {
          window.reactionEscapeLeaks = 0;
          window.addEventListener('keydown', event => { if (event.key === 'Escape') window.reactionEscapeLeaks++; });
        });
        await reaction.click();
        const emojiItems = page.locator('[data-emoji]');
        assert.equal(await emojiItems.count(), 6);
        assert.deepEqual(await emojiItems.evaluateAll(items => items.map(el => getComputedStyle(el).opacity)), Array(6).fill('1'));
        await until(() => page.locator('[data-reaction-palette] [role="menu"]').evaluate(el => {
          const menu = el.getBoundingClientRect();
          const message = document.querySelector('[data-reaction-anchor]').getBoundingClientRect();
          return menu.left >= 15 && menu.right <= innerWidth - 15 && (menu.bottom <= message.top - 15 || menu.top >= message.bottom + 15);
        }), Boolean, 'Reaction menu must clear its message and retain screen margins');
        await page.keyboard.press('End');
        assert.equal(await emojiItems.last().evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Escape');
        await emojiItems.first().waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.reactionEscapeLeaks), 0, 'Reaction Escape leaked to room shortcut');
        assert.equal(await reaction.evaluate(el => el === document.activeElement), true, 'Escape must return to the reaction trigger');
        await reaction.focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('[data-reaction-palette]').getAttribute('data-motion-entry'), 'quiet');
        await page.keyboard.press('Escape');
        await emojiItems.first().waitFor({ state: 'detached' });
        await reaction.click();
        await page.evaluate(() => document.querySelector('main').dispatchEvent(new Event('scroll')));
        await emojiItems.first().waitFor({ state: 'detached' });
        assert.equal(await reaction.getAttribute('aria-expanded'), 'false', 'Scrolling must dismiss a portaled reaction menu');
        await reaction.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
        await emojiItems.first().waitFor({ state: 'detached' });
        assert.equal(await page.locator('#saved-open').evaluate(el => el === document.activeElement), true, 'Tab must continue after the trigger in room order');
        await reaction.focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Shift+Tab');
        await emojiItems.first().waitFor({ state: 'detached' });
        assert.equal(await page.locator('#surface-open').evaluate(el => el === document.activeElement), true, 'Shift+Tab must continue before the trigger in room order');
        await reaction.click();
        await page.locator('#saved-open').focus();
        await emojiItems.first().waitFor({ state: 'detached' });
        // Own-message controls sit at the left of a clipped chat column.
        // Every choice must remain hit-testable, not only inside the viewport.
        await page.setViewportSize({ width: 1280, height: 844 });
        await page.evaluate(() => {
          const main = document.querySelector('main');
          main.style.marginLeft = '560px';
          main.style.overflow = 'hidden';
        });
        await reaction.click();
        await until(() => emojiItems.evaluateAll(items => items.every(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })), Boolean, 'All reactions must escape chat-pane clipping');
        await page.keyboard.press('Escape');
        await emojiItems.first().waitFor({ state: 'detached' });
        await page.evaluate(() => {
          const anchor = document.querySelector('[data-reaction-anchor]');
          anchor.style.height = '1400px';
          anchor.style.marginTop = '-500px';
        });
        await reaction.click();
        await until(() => emojiItems.evaluateAll(items => items.every(el => {
          const r = el.getBoundingClientRect();
          return r.top >= 16 && r.bottom <= innerHeight - 16 &&
            el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })), Boolean, 'Tall messages must keep all reaction choices on screen');
        await page.keyboard.press('Escape');
        await emojiItems.first().waitFor({ state: 'detached' });
        await page.evaluate(() => {
          const main = document.querySelector('main');
          main.style.marginLeft = '';
          main.style.overflow = '';
          const anchor = document.querySelector('[data-reaction-anchor]');
          anchor.style.height = '120px';
          anchor.style.marginTop = '160px';
        });
        await page.setViewportSize({ width: 390, height: 844 });
        // A ten-second entrance cannot finish naturally during this check.
        // Sample two painted frames after the actual media-change event,
        // not after a polling window that also permits normal completion.
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.evaluate(() => window.contracts.setSlowSurface(true));
        await page.locator('#surface-open').click();
        await surface.waitFor();
        assert.ok(Number(await surface.evaluate(el => getComputedStyle(el).opacity)) < 0.5, 'Slow entrance already finished before preference changed');
        await page.evaluate(() => {
          window.preferenceFrame = new Promise(resolve => {
            matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
              requestAnimationFrame(() => requestAnimationFrame(() => {
                const style = getComputedStyle(document.getElementById('surface'));
                resolve({ opacity: style.opacity, transform: style.transform });
              }));
            }, { once: true });
          });
        });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const preferenceFrame = await page.evaluate(() => window.preferenceFrame);
        assert.equal(preferenceFrame.opacity, '1', `Live reduced motion did not settle active entrance within two frames: ${JSON.stringify(preferenceFrame)}`);
        assert.ok(['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(preferenceFrame.transform), 'Live reduced motion retained entrance travel');
        await page.locator('#surface-close').click();
        await until(() => surface.count(), count => count === 0, 'Quiet surface retained an exit delay');
        await page.evaluate(() => window.contracts.setSlowSurface(false));
        await page.emulateMedia({ reducedMotion });
        await page.locator('#surface-open').click();
        await surface.waitFor();
        await page.locator('#surface-close').click();
        if (await surface.count()) assert.equal(await surface.evaluate(el => el.inert && getComputedStyle(el).pointerEvents === 'none'), true, 'Exiting surface still owns input');
        await surface.waitFor({ state: 'detached' });

        // No synthetic 520ms loading hold; success must be interruptible.
        await page.locator('[data-testid="morph"]').click();
        assert.equal(await phase(page), 'loading');
        await page.locator('[data-testid="morph"]').click();
        assert.equal(await page.locator('#calls').innerText(), '1');
        await page.locator('#resolve').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="morph"]').dataset.morphState === 'done', null, { timeout: 400 });
        await page.locator('[data-testid="morph"]').click();
        assert.equal(await page.locator('#calls').innerText(), '2');
        await page.locator('#resolve').click();

        await page.getByRole('tab', { name: 'One', exact: true }).focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.getByRole('tab', { name: 'Two', exact: true }).getAttribute('aria-selected'), 'true');
        assert.equal(await page.locator('[data-testid="tabs-thumb"]').evaluate(el => getComputedStyle(el).transitionDuration), '0s');

        // Both endpoints and the shallow arc stay inside the feed.
        for (const progress of [0, 0.5, 1]) {
          await page.evaluate(p => window.contracts.setProgress(p), progress);
          await until(async () => {
            const [tile, feed] = await Promise.all([page.locator('[data-testid="transfer-flight"]').boundingBox(), page.locator('#feed').boundingBox()]);
            return { tile, feed };
          }, ({ tile, feed }) => tile && feed && tile.x >= feed.x && tile.x + tile.width <= feed.x + feed.width + 1, 'Flight escaped feed');
        }

        // Cancelling a fully dragged destructive control MUST NOT confirm it.
        const knob = page.locator('[data-testid="slide"] button');
        await knob.evaluate(el => el.addEventListener('pointerdown', event => { el.dataset.pointerId = String(event.pointerId); }, { once: true }));
        const k = await knob.boundingBox();
        await page.mouse.move(k.x + 4, k.y + k.height / 2);
        await page.mouse.down();
        await page.mouse.move(k.x + 280, k.y + k.height / 2, { steps: 5 });
        const releaseLabel = page.getByTestId('slide').getByText('Release', { exact: true });
        assert.equal(await releaseLabel.evaluate(el => getComputedStyle(el).opacity), '1', 'Armed release feedback must not inherit the resting label fade');
        const pointerId = Number(await knob.getAttribute('data-pointer-id'));
        await knob.dispatchEvent('pointercancel', { pointerId, pointerType: 'mouse' });
        await page.mouse.up();
        assert.equal(await page.locator('#confirmed').innerText(), '0');

        // A keyboard dismissal must unmount a pointer-opened sheet, even
        // when its non-animating outer wrapper changes input modality.
        await page.locator('#open').click();
        await page.getByTestId('sheet').waitFor();
        await page.keyboard.press('Escape');
        await page.getByTestId('sheet').waitFor({ state: 'detached', timeout: 1500 });

        // Direct manipulation remains available with the OS animation toggle off.
        await page.locator('#open').click();
        const handle = page.locator('[data-testid="sheet"] [data-sheet-handle]');
        await handle.waitFor({ state: 'visible' });
        await handle.hover(); // Wait for entrance geometry to settle before grabbing.
        const h = await handle.boundingBox();
        await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
        await page.mouse.down();
        await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2 + 220, { steps: 8 });
        await page.mouse.up();
        await page.waitForSelector('[data-testid="sheet"]', { state: 'detached' });
        await until(() => page.evaluate(() => document.documentElement.style.overflow), value => value !== 'hidden', 'Sheet left scrolling locked');

        await page.emulateMedia({ reducedMotion: 'reduce' });
        await until(() => page.locator('.num-ticker__strip').count(), count => count === 0, 'Live reduced-motion preference was ignored');
        await page.emulateMedia({ reducedMotion });

        // Onboarding explains direction once; typing and later pointer use
        // must not replay a keyboard-opened scene.
        await page.locator('#guide').click();
        const guides = page.locator('.st-pair-guide');
        assert.equal(await guides.first().getAttribute('data-motion-enter'), 'true');
        assert.equal(await guides.last().getAttribute('data-receiving'), 'true');
        const paperAnimations = await guides.first().locator('.st-pair-paper').evaluate(el => getComputedStyle(el).animationName);
        assert.equal(paperAnimations, reducedMotion === 'reduce' ? 'none' : 'st-pair-handoff');
        assert.equal(await page.locator('[data-testid="connect-check"]').count(), 0, 'Never show success before connected');
        await page.evaluate(() => window.contracts.setConnected(true));
        await page.locator('[data-testid="connect-check"]').waitFor();
        await page.locator('#guide').focus();
        await page.keyboard.press('Enter');
        assert.equal(await guides.first().getAttribute('data-motion-enter'), 'false');
        await page.locator('[data-testid="transfer-stamp"]').click();
        assert.equal(await guides.first().locator('.st-pair-paper').evaluate(el => getComputedStyle(el).animationName), 'none');

        // Completion changes the mark, not the object's size/type. It is
        // truthful and immediately available with all animation disabled.
        const stamp = page.locator('[data-testid="transfer-stamp"]');
        assert.equal(await stamp.getAttribute('data-complete'), 'false');
        assert.equal(await stamp.locator('.st-transfer-stamp-check').evaluate(el => getComputedStyle(el).opacity), '0');
        // A transfer starts from a stable tray; keyboard feedback remains still.
        await page.keyboard.press('Shift');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await stamp.locator('[data-testid="transfer-stamp-file"]').evaluate(el => getComputedStyle(el).transform), 'none');
        const before = await stamp.boundingBox();
        await page.evaluate(() => window.contracts.setComplete(true));
        await until(() => stamp.locator('.st-transfer-stamp-check').evaluate(el => getComputedStyle(el).opacity), value => value === '1', 'Completion stamp did not arrive');
        const after = await stamp.boundingBox();
        assert.equal(before.width, after.width);
        assert.equal(before.height, after.height);
        await page.evaluate(() => window.contracts.setComplete(false));
        await until(() => stamp.locator('.st-transfer-stamp-check').evaluate(el => getComputedStyle(el).opacity), value => value === '0', 'Incomplete file retained success stamp');

        // Pointer menu originates at the +, all choices are actionable as a
        // group. Escape/keyboard paths do not wait through the pointer reveal.
        const trigger = page.getByTestId('add-attachment');
        await trigger.click();
        const menu = page.getByRole('menu');
        await menu.waitFor();
        assert.match(await menu.evaluate(el => getComputedStyle(el).transformOrigin), /^22px /);
        await page.getByRole('menuitem', { name: /files/i }).click();
        assert.equal(await page.locator('#selected').innerText(), 'file');
        // Do not wait for the exit: a departing backdrop must release the
        // actual hit target, or an immediate pointer reopen is swallowed.
        const triggerBox = await trigger.boundingBox();
        await page.mouse.click(triggerBox.x + triggerBox.width / 2, triggerBox.y + triggerBox.height / 2);
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true', 'Exiting picker swallowed immediate reopen');
        await menu.waitFor();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        await trigger.focus();
        await page.keyboard.press('Enter');
        assert.equal(await menu.evaluate(el => getComputedStyle(el).opacity), '1');
        assert.equal(await page.getByRole('menuitem').first().evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('End');
        assert.equal(await page.getByRole('menuitem').last().evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Space');
        assert.equal(await menu.evaluate(el => getComputedStyle(el).opacity), '1');
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        // A saved photo owns its own layer: one Escape must return to the
        // library, not also dismiss it. Real IndexedDB bytes, no mocked view.
        await page.evaluate(() => window.contracts.seedSavedImage());
        await page.locator('#saved-open').focus();
        await page.keyboard.press('Enter');
        const library = page.getByTestId('saved-overlay');
        const view = library.getByRole('button', { name: 'View', exact: true });
        await view.focus();
        await page.keyboard.press('Enter');
        const photo = page.getByRole('dialog', { name: 'motion-photo.png', exact: true });
        await photo.waitFor();
        await page.waitForFunction(() => document.querySelector('[role="dialog"][aria-label="motion-photo.png"] img')?.naturalWidth > 0);
        await page.keyboard.press('Escape');
        await photo.waitFor({ state: 'detached' });
        assert.equal(await library.isVisible(), true, 'Photo Escape dismissed its Saved library');
        await until(() => view.evaluate(el => el === document.activeElement), Boolean, 'Photo Escape must restore View focus');
        await page.keyboard.press('Escape');
        await library.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
        await page.locator('#picker-open').click();
        await page.evaluate(() => window.contracts.pickerToSheet());
        await page.getByTestId('sheet').waitFor();
        await page.keyboard.press('Escape');
        await until(() => page.getByTestId('sheet').count(), count => count === 0, 'Departing recipient picker swallowed the next sheet Escape');
        console.log(`PASS ${engine} ${reducedMotion}: primitives, live preference, directional/keyboard handoff, truthful stable completion, anchored menu/immediate reopen/keyboard return, layered Saved Escape/focus, departing recipient Escape release`);
        await page.close();
      }
    } finally {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    }
  }
} finally { await server.close(); }
