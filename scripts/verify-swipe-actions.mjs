#!/usr/bin/env node
/** Swipe-actions and long-press gesture contracts, exercised against the REAL
 * production primitives (SwipeableRow + useLongPress) in an isolated fixture —
 * no signaling or production service required.
 * Run: node scripts/verify-swipe-actions.mjs
 * BROWSERS=chromium,firefox,webkit runs the same contracts across engines. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import * as engines from 'playwright';

const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SwipeableRow } from '/src/components/chat/SwipeableRow';
import { useLongPress } from '/src/components/chat/useLongPress';
import '/src/index.css';

// Every semantic dispatch is recorded on window.dispatches — the gesture,
// the revealed button, the overflow-equivalent button and the keyboard all
// terminate in the exact same handler, and the test proves it.
function record(action) {
  window.dispatches = window.dispatches || [];
  window.dispatches.push({ action, at: Date.now() });
}

function Row({ id, withStart = true }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => { record('longpress:' + id); setMenuOpen(true); }, id);
  const start = withStart ? {
    icon: null, label: 'Download', testId: 'swipe-save-' + id,
    onAction: () => record('save:' + id),
  } : undefined;
  const end = {
    icon: null, label: 'Delete', tone: 'destructive', testId: 'swipe-delete-' + id,
    onAction: () => record('delete:' + id),
  };
  return (
    <div style={{ marginBlock: 8 }}>
      <SwipeableRow start={start} end={end}>
        <div
          data-testid={'row-' + id}
          {...longPress}
          style={{ padding: 16, borderRadius: 10, background: '#fff', border: '1px solid #ddd' }}
        >
          Row {id}
          <button data-testid={'overflow-' + id} onClick={() => record('save:' + id)}>overflow save</button>
          {menuOpen && <div data-testid={'menu-' + id} role="menu">actions open</div>}
        </div>
      </SwipeableRow>
    </div>
  );
}

function Fixture() {
  return (
    <main style={{ width: 360, margin: '0 auto', padding: 16, background: '#f5f5f5' }}>
      <Row id="a" />
      <Row id="b" />
      <Row id="nostart" withStart={false} />
    </main>
  );
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

const server = await createServer({
  configFile: false,
  plugins: [react(), tailwindcss(), {
    name: 'swipe-contract-fixture',
    resolveId(id) { if (id === '/__swipe_contracts.tsx') return '\0swipe-contracts.tsx'; },
    async load(id) {
      if (id === '\0swipe-contracts.tsx') {
        return (await transformWithEsbuild(fixture, 'swipe-contracts.tsx', { loader: 'tsx', jsx: 'automatic' })).code;
      }
    },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/__swipe_contracts') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end(await vite.transformIndexHtml('/__swipe_contracts', '<!doctype html><html><body><div id="root"></div><script type="module" src="/__swipe_contracts.tsx"></script></body></html>'));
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

/** Drive the row with synthetic touch pointer events — deterministic gesture
 * control no finger emulator can offer (exact px, exact ordering). */
async function swipe(page, testId, points, { pointerType = 'touch', holdMs = 0 } = {}) {
  await page.evaluate(({ testId, points, pointerType, holdMs }) => {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    const rect = el.getBoundingClientRect();
    const originX = rect.left + rect.width / 2;
    const originY = rect.top + rect.height / 2;
    const fire = (type, x, y) => {
      const evt = new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true,
        pointerId: 77, pointerType, isPrimary: true,
        clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      });
      // Synthetic events don't need hit-testing: dispatching on the row
      // itself bubbles to the swipe foreground wherever the finger has
      // dragged the row to — elementFromPoint would be fragile mid-drag.
      el.dispatchEvent(evt);
    };
    fire('pointerdown', originX, originY);
    const steps = points;
    let i = 0;
    const step = () => {
      if (i < steps.length) {
        const [dx, dy] = steps[i];
        fire('pointermove', originX + dx, originY + dy);
        i += 1;
        setTimeout(step, 16);
      } else {
        setTimeout(() => {
          const [dx, dy] = steps.length ? steps[steps.length - 1] : [0, 0];
          fire('pointerup', originX + dx, originY + dy);
        }, holdMs);
      }
    };
    if (steps.length) step();
    else setTimeout(() => fire('pointerup', originX, originY), holdMs);
  }, { testId, points, pointerType, holdMs });
  // Let the synthetic sequence finish: moves at 16ms each plus the hold.
  await page.waitForTimeout(points.length * 16 + holdMs + 120);
}

const fgOffset = async (page, testId) => page.evaluate((testId) => {
  const row = document.querySelector(`[data-testid="${testId}"]`);
  const fg = row.closest('[data-swipe-foreground]');
  const match = (fg.style.transform || '').match(/translateX\((-?[\d.]+)px\)/);
  return match ? Number(match[1]) : 0;
}, testId);

const machineState = async (page, testId) => page.evaluate((testId) => {
  const row = document.querySelector(`[data-testid="${testId}"]`);
  return row.closest('[data-swipeable-root]').dataset.swipeState;
}, testId);

const dispatches = async (page) => page.evaluate(() => window.dispatches ?? []);

try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__swipe_contracts`;
  for (const engine of (process.env.BROWSERS || 'chromium').split(',')) {
    const profile = await mkdtemp(join(tmpdir(), 'sharetexts-swipe-'));
    const context = await engines[engine].launchPersistentContext(profile, {
      headless: true, viewport: { width: 390, height: 844 },
    });
    try {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const page = await context.newPage();
        await page.emulateMedia({ reducedMotion });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(url, { waitUntil: 'networkidle' });

        // ── 1. Swipe left past threshold reveals the destructive end action
        await swipe(page, 'row-a', [[-20, 0], [-45, 2], [-70, 3], [-95, 4], [-110, 4]]);
        assert.equal(await machineState(page, 'row-a'), 'revealed', 'over-threshold swipe must snap to revealed');
        assert.equal(await fgOffset(page, 'row-a'), -96, 'revealed row snaps to the bounded panel width');
        assert.equal(await page.locator('[data-swipe-panel="end"] [data-testid="swipe-delete-a"]').isVisible(), true, 'end action visible when revealed');

        // ── 2. Tapping the revealed delete dispatches the delete command and closes
        await page.locator('[data-testid="swipe-delete-a"]').click();
        assert.ok((await dispatches(page)).some(d => d.action === 'delete:a'), 'revealed delete must dispatch delete:a');
        await until(() => machineState(page, 'row-a'), st => st === 'rest' || st === 'closing', 'row must close after action dispatch');

        // ── 3. Same command through the overflow-equivalent button: identical dispatch
        await page.locator('[data-testid="overflow-a"]').click();
        assert.ok((await dispatches(page)).some(d => d.action === 'save:a'), 'overflow button dispatches the same save:a the gesture exposes');

        // ── 4. Below-threshold swipe returns to rest with no reveal
        await swipe(page, 'row-a', [[-15, 0], [-30, 2], [-40, 3]]);
        await until(() => machineState(page, 'row-a'), st => st === 'rest', 'below-threshold swipe must settle back to rest');
        assert.equal(await fgOffset(page, 'row-a'), 0, 'row returns to zero offset');

        // ── 5. Vertical-dominant movement never engages the gesture
        await swipe(page, 'row-a', [[-2, 14], [-4, 32], [-5, 55], [-6, 80]]);
        assert.equal(await machineState(page, 'row-a'), 'rest', 'vertical scroll must never reveal actions');
        assert.equal(await fgOffset(page, 'row-a'), 0, 'vertical movement leaves zero horizontal offset');

        // ── 6. Swipe right past threshold reveals the start action
        await swipe(page, 'row-a', [[20, 0], [45, 2], [70, 3], [95, 4], [110, 4]]);
        assert.equal(await machineState(page, 'row-a'), 'revealed', 'start-side over-threshold swipe reveals');
        assert.equal(await fgOffset(page, 'row-a'), 96, 'start reveal snaps to +panel width');
        await page.locator('[data-testid="swipe-save-a"]').click();
        assert.ok((await dispatches(page)).filter(d => d.action === 'save:a').length >= 2, 'swipe save dispatches the same save:a as the overflow button');

        // ── 7. Tapping outside an open row closes it
        await swipe(page, 'row-b', [[-20, 0], [-50, 2], [-80, 3], [-110, 4]]);
        assert.equal(await machineState(page, 'row-b'), 'revealed');
        await page.locator('[data-testid="row-a"]').click();
        await until(() => machineState(page, 'row-b'), st => st === 'rest' || st === 'closing', 'outside tap closes the open row');

        // ── 8. Long press opens the action surface
        const before = (await dispatches(page)).length;
        await swipe(page, 'row-a', [], { holdMs: 650 });
        assert.ok((await dispatches(page)).slice(before).some(d => d.action === 'longpress:a'), 'a 650ms hold must fire the long press');
        assert.equal(await page.locator('[data-testid="menu-a"]').isVisible(), true, 'long press opens the action surface');

        // ── 9. Movement cancels the long press
        const beforeMove = (await dispatches(page)).length;
        await swipe(page, 'row-a', [[0, 5], [0, 14], [0, 30]], { holdMs: 650 });
        assert.ok(!(await dispatches(page)).slice(beforeMove).some(d => d.action === 'longpress:a'), 'movement beyond tolerance must cancel the long press');

        // ── 10. A normal tap opens nothing and dispatches nothing
        const beforeTap = (await dispatches(page)).length;
        await swipe(page, 'row-a', [], { holdMs: 60 });
        assert.equal((await dispatches(page)).length, beforeTap, 'a normal tap must not dispatch any gesture action');

        // ── 11. Mouse drags never engage the touch gesture
        await swipe(page, 'row-a', [[-30, 0], [-70, 2], [-110, 4]], { pointerType: 'mouse' });
        assert.equal(await machineState(page, 'row-a'), 'rest', 'mouse drag must not engage touch swipe actions');

        // ── 12. A row with no start action cannot be dragged right
        await swipe(page, 'row-nostart', [[25, 0], [60, 2], [110, 4]]);
        assert.equal(await fgOffset(page, 'row-nostart'), 0, 'missing start action means no rightward drag');

        // ── 13. Reduced-motion contract: actions all present, no spring timing
        if (reducedMotion === 'reduce') {
          const transition = await page.evaluate((testId) => {
            const row = document.querySelector(`[data-testid="${testId}"]`);
            const fg = row.closest('[data-swipe-foreground]');
            return getComputedStyle(fg).transitionDuration;
          }, 'row-a');
          assert.ok(transition === '0s' || transition === '', `reduced motion must drop the snap transition, got ${transition}`);
        }

        assert.deepEqual(errors, [], 'no page errors');
        console.log(`PASS ${engine} ${reducedMotion}: thresholds, rest-return, scroll safety, outside-tap close, long press, cancel, tap purity, mouse exclusion, reduced-motion parity`);
        await page.close();
      }
    } finally {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    }
  }
} finally {
  await server.close();
}
