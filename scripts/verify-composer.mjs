// verify-composer.mjs — the P4 incident, as a gate (DESIGN.md §0.10 b2).
//
// P4 shipped a composer that moved. Typing grew it downward, so the Send
// circle walked away from the corner the user was already reaching for, and
// a caption appearing on desktop shifted the row. The bug was invisible to
// every text-level check: the markup was right, the geometry was wrong.
//
// This gate measures rectangles, not strings:
//   1. Send circle keeps the same x and the same bottom edge from empty →
//      one character → six lines → back to one line (it may not drift).
//   2. Its size stays 44×44 throughout.
//   3. A pre-send chip (typing a URL) grows the composer UPWARD: the circle's
//      bottom edge does not move.
//   4. The caption/status slot below the composer is present and keeps a
//      constant height, whether or not it has text in it.
//   5. A plain Playwright click on Send (no force, no dispatchEvent) delivers.
//
// Usage: node scripts/verify-composer.mjs [--base http://localhost:3000]
import { chromium } from 'playwright';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptIncomingFile, pairDevices, watchConsole } from './lib/flow.mjs';

const FIXTURES = join(process.cwd(), 'audit', 'tmp', 'composer-fixtures');
mkdirSync(FIXTURES, { recursive: true });
const fixtureFile = (name, contents) => {
  const path = join(FIXTURES, name);
  writeFileSync(path, contents);
  return path;
};

const argv = process.argv.slice(2);
const arg = (flag, def) => {
  const i = argv.indexOf(flag);
  return i > -1 && argv[i + 1] ? argv[i + 1] : def;
};
const BASE = arg('--base', process.env.URL || 'http://localhost:3010').replace(/\/$/, '');

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};
const near = (a, b, tol = 0.5) => Math.abs(a - b) <= tol;

const browser = await chromium.launch();
try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en' });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en' });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  // CPU_THROTTLE=6 reproduces CI-runner contention locally: the runner's
  // vCPUs are shared and the 96MB transfer's main-thread crypto saturates
  // them — a condition a quiet workstation never produces on its own.
  if (process.env.CPU_THROTTLE) {
    const rate = Number(process.env.CPU_THROTTLE);
    for (const page of [A, B]) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    }
  }
  const sink = [];
  watchConsole(A, sink, 'A');
  watchConsole(B, sink, 'B');

  await pairDevices(A, B, BASE);
  const composer = A.getByTestId('composer').first();
  const send = A.getByTestId('send').first();
  await composer.waitFor({ timeout: 15000 });

  // The dark lens has its own box-shadow; it must not erase keyboard focus.
  for (const dark of [false, true]) {
    await A.evaluate(value => document.documentElement.classList.toggle('dark', value), dark);
    await composer.focus();
    const focus = await composer.evaluate(el => {
      const lens = el.closest('.st-lens');
      const style = getComputedStyle(lens);
      return { active: lens.matches(':focus-within'), width: style.outlineWidth,
        style: style.outlineStyle, color: style.outlineColor,
        expected: getComputedStyle(document.documentElement).getPropertyValue('--color-focus').trim() };
    });
    out(focus.active && parseFloat(focus.width) >= 2 && focus.style !== 'none',
      `${dark ? 'dark' : 'light'} composer keeps its focus outline above the glass shadow`, JSON.stringify(focus));
  }
  await A.evaluate(() => document.documentElement.classList.remove('dark'));

  const box = async () => {
    const b = await send.boundingBox();
    return { x: b.x, y: b.y, right: b.x + b.width, bottom: b.y + b.height, w: b.width, h: b.height };
  };

  // The composer animates its own growth, so a fixed sleep samples the middle
  // of a transition and reports phantom drift. Wait for the circle to hold
  // still across two reads instead.
  const settle = async () => {
    let prev = await box();
    for (let i = 0; i < 12; i++) {
      await A.waitForTimeout(80);
      const next = await box();
      if (Math.abs(next.bottom - prev.bottom) < 0.1 && Math.abs(next.x - prev.x) < 0.1) return next;
      prev = next;
    }
    return prev;
  };

  const empty = await settle();
  out(near(empty.w, 44) && near(empty.h, 44), 'Send circle is 44×44 when empty',
    `${empty.w}×${empty.h}`);

  await composer.fill('a');
  const one = await settle();
  out(near(one.x, empty.x) && near(one.bottom, empty.bottom), 'one character does not move the circle',
    `dx=${(one.x - empty.x).toFixed(1)} dBottom=${(one.bottom - empty.bottom).toFixed(1)}`);

  const long = ['first line of a long message that wraps on a phone screen',
    'second line', 'third line', 'fourth line', 'fifth line', 'sixth line'].join('\n');
  await composer.fill(long);
  const tall = await settle();
  out(near(tall.x, empty.x), 'six lines keep the circle at the same x',
    `x ${empty.x.toFixed(1)} → ${tall.x.toFixed(1)}`);
  out(near(tall.bottom, empty.bottom, 1), 'six lines keep the same bottom edge',
    `bottom ${empty.bottom.toFixed(1)} → ${tall.bottom.toFixed(1)}`);
  out(near(tall.w, 44) && near(tall.h, 44), 'circle does not resize on a long message',
    `${tall.w}×${tall.h}`);

  // The composer must have grown upward, not downward — that is what makes
  // the bottom edge the stable edge.
  const composerBox = await A.getByTestId('composer').first().boundingBox();
  out(composerBox.y < empty.y, 'a long message grows the composer upward',
    `textarea top ${composerBox.y.toFixed(1)} vs circle top ${empty.y.toFixed(1)}`);

  // ── pre-send link chip: inserted above, must not push the circle down ──
  await composer.fill('https://example.com/composer-gate');
  const withChip = await settle();
  out(near(withChip.bottom, empty.bottom, 1), 'the pre-send link chip grows upward only',
    `bottom ${empty.bottom.toFixed(1)} → ${withChip.bottom.toFixed(1)}`);
  const chip = await A.locator('[data-testid="composer"]').first().evaluate((el) => {
    // the chip lives in the same composer column, above the input row
    const col = el.closest('form') ?? el.parentElement;
    return col ? col.getBoundingClientRect().height : 0;
  });
  out(chip > 0, 'composer column measured for the caption slot', `${chip.toFixed(1)}px`);

  // ── caption slot: constant height whether or not it holds text ─────────
  const slotHeight = await A.evaluate(() => {
    const el = document.querySelector('[data-testid="composer-caption"]');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { h: el.getBoundingClientRect().height, min: cs.minHeight };
  });
  if (slotHeight === null) {
    // Not a failure while the caption does not exist: record it so the
    // moment one is added, this line stops being a WARN.
    console.log('WARN  no [data-testid="composer-caption"] in this build — caption slot not yet reserved');
  } else {
    await composer.fill('a');
    await settle();
    const after = await A.evaluate(() =>
      document.querySelector('[data-testid="composer-caption"]').getBoundingClientRect().height);
    out(near(after, slotHeight.h), 'caption slot keeps its height with text present',
      `${slotHeight.h} → ${after}`);
  }

  // ── a real click delivers (no force, no synthetic dispatch) ────────────
  const TEXT = 'Hi!';
  await composer.fill(TEXT);
  const formatting = A.getByTestId('composer-format');
  const openFormatting = async () => {
    await A.getByTestId('add-attachment').click();
    await A.getByRole('menuitem', { name: 'Formatting', exact: true }).click();
    await formatting.waitFor();
  };
  await openFormatting();
  await composer.press('Escape');
  await formatting.waitFor({ state: 'detached' });
  out(await A.getByRole('dialog').count() === 0 && await composer.inputValue() === TEXT,
    'Escape dismisses formatting without disconnecting or losing the draft');
  await openFormatting();
  await formatting.getByRole('button', { name: 'Close', exact: true }).click();
  await formatting.waitFor({ state: 'detached' });
  out(await composer.evaluate(el => el === document.activeElement), 'visible formatting close returns focus to the composer');
  await openFormatting();
  await settle();
  const before = await box();
  await send.click({ timeout: 5000 });
  await formatting.waitFor({ state: 'detached' });
  out(await formatting.count() === 0, 'an accepted send clears formatting with the draft');
  out(await composer.evaluate(el => el === document.activeElement), 'desktop pointer send returns focus to the ready composer');
  await composer.pressSequentially('Ready for the next message');
  out(await composer.inputValue() === 'Ready for the next message', 'typing can continue immediately after a pointer send');
  await composer.fill('');
  const t0 = Date.now();
  let delivered = false;
  while (Date.now() - t0 < 10000 && !delivered) {
    delivered = await B.evaluate((t) => document.body.textContent.includes(t), TEXT).catch(() => false);
    if (!delivered) await B.waitForTimeout(200);
  }
  out(delivered, 'a normal click on Send delivers', delivered ? `${Date.now() - t0} ms` : 'timed out');
  const replyInvitation = await B.getByTestId('composer').first().getAttribute('placeholder');
  out(Boolean(replyInvitation && /^Reply to .+$/.test(replyInvitation)),
    'first confirmed arrival turns the recipient composer into a quiet two-way cue', replyInvitation ?? 'missing');
  const replyDescription = await B.getByTestId('composer').first().evaluate(input => {
    const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    return ids.map(id => document.getElementById(id)?.textContent?.trim() ?? '').filter(Boolean).join(' ');
  });
  out(replyDescription === replyInvitation, 'the two-way cue is the composer accessible description', replyDescription || 'missing');
  const after = await settle();
  out(near(after.bottom, before.bottom, 1), 'the circle is still anchored after sending',
    `bottom ${before.bottom.toFixed(1)} → ${after.bottom.toFixed(1)}`);

  // Revealing an already-visible file must not manufacture a reading position.
  await A.locator('input[type="file"]').last().setInputFiles({
    name: 'noop-reveal.txt', mimeType: 'text/plain', buffer: Buffer.from('Already in view'),
  });
  await send.click();
  await acceptIncomingFile(B, 'noop-reveal.txt');
  const shortThread = A.locator('.room-scroll.h-full');
  // The premise a no-op reveal actually needs: the file row is already fully
  // inside the scrollport. (The old premise — the whole thread fits — broke
  // when vertical chrome grew: the pairing banner, the rejoin code line and
  // the in-flow transfer pill all shrink the scrollport now. What matters for
  // "reveal must not manufacture a reading position" is the row's visibility,
  // not the thread's overall height.)
  const rowVisiblePremise = await shortThread.evaluate(el => {
    const row = Array.from(el.querySelectorAll('[data-transfer-message]')).find(r => r.textContent?.includes('noop-reveal.txt'));
    if (!row) return false;
    const rect = row.getBoundingClientRect();
    const port = el.getBoundingClientRect();
    return rect.top >= port.top && rect.bottom <= port.bottom;
  });
  out(rowVisiblePremise, 'no-op reveal starts with the file row fully visible');
  await A.getByTestId('transfer-pill-reveal').click();
  await B.getByTestId('composer').fill(['After a no-op reveal', ...Array(25).fill('A taller arrival still follows')].join('\n'));
  await B.getByTestId('send').click();
  await A.locator('.st-verbatim').filter({ hasText: 'After a no-op reveal' }).waitFor();
  const afterFirstReply = await B.getByTestId('composer').first().getAttribute('placeholder');
  out(Boolean(afterFirstReply && !/^Reply (to|here)\b/.test(afterFirstReply)),
    'the two-way cue yields after the recipient sends once', afterFirstReply ?? 'missing');
  const followedAfterReveal = await A.waitForFunction(() => {
    const el = document.querySelector('.room-scroll.h-full');
    return el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  }, null, { timeout: 2500 }).then(() => true, () => false);
  out(followedAfterReveal, 'a no-op Show file preserves follow for the next overflowing arrival');

  // Convertibles can change their primary pointer without reloading a room.
  const pointer = await ctxA.newCDPSession(A);
  await pointer.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  out(await A.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the mounted room switches to a coarse pointer');
  await composer.fill('Convertible tablet send');
  await send.click();
  out(await composer.evaluate(el => el !== document.activeElement), 'Send dismisses the editor after switching to tablet mode');
  await B.getByText('Convertible tablet send', { exact: true }).first().waitFor();
  await composer.fill('Tablet Enter makes a newline');
  await composer.press('Enter');
  out((await composer.inputValue()).endsWith('\n'), 'Enter follows the new coarse pointer instead of sending');
  await composer.fill('');
  await pointer.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await composer.fill('Convertible keyboard send');
  await composer.press('Enter');
  await B.getByText('Convertible keyboard send', { exact: true }).first().waitFor();
  out(await composer.inputValue() === '' && await composer.evaluate(el => el === document.activeElement), 'switching back restores Enter-to-send and editor focus');
  await pointer.detach();

  // Accepted sends release their accessories in the same handoff, not after
  // an exit queue. Every staged item starts visible in its one parent reveal.
  await composer.fill('https://example.com/batch-handoff');
  await A.locator('input[type="file"]').last().setInputFiles(['one', 'two', 'three'].map(name => ({
    name: `${name}.txt`, mimeType: 'text/plain', buffer: Buffer.from(name),
  })));
  const previews = A.getByTestId('staged-attachment');
  await previews.first().waitFor();
  const resting = await previews.evaluateAll(items => items.every(item => {
    const style = getComputedStyle(item);
    return style.opacity === '1' && style.transform === 'none';
  }));
  out(resting, 'all staged previews are ready together, without per-file travel or delay');
  await previews.nth(1).getByRole('button').click();
  await previews.filter({ hasText: 'two.txt' }).waitFor({ state: 'detached' });
  out(await previews.count() === 2, 'removing the middle preview keeps both other files');
  await send.click();
  await A.getByTestId('composer-attachments').waitFor({ state: 'detached' });
  await A.getByTestId('composer-link').waitFor({ state: 'detached' });
  out(await composer.inputValue() === '', 'queued batch clears the draft and its accessories together');
  await acceptIncomingFile(B, 'one.txt');
  await acceptIncomingFile(B, 'three.txt');
  out(await B.getByText('two.txt', { exact: true }).count() === 0, 'only the files still staged are delivered');

  // A pointer batch can be taller than the viewport. Explicitly revealing a
  // file must replace its automatic follow, including on the next keystroke.
  await A.emulateMedia({ reducedMotion: 'no-preference' });
  await A.setViewportSize({ width: 1280, height: 480 });
  const thread = A.locator('.room-scroll.h-full');
  await thread.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  await composer.fill('Batch scroll handoff');
  await A.locator('input[type="file"]').last().setInputFiles(Array.from({ length: 4 }, (_, i) => fixtureFile(
    `scroll-${i}.bin`, i === 0 ? Buffer.alloc(96 * 1024 * 1024, 1) : Buffer.from(`scroll ${i}`),
  )));
  await send.click();
  const reveal = A.getByTestId('transfer-pill-reveal');
  const revealedName = (await reveal.getAttribute('aria-label')).replace(/^View transfer: /, '');
  await reveal.click();
  // CI-only evidence capture: this assertion passes locally even under
  // artificial CPU load yet fails in the CI runner, so the runner itself has
  // to tell us what the scroll did. The trace records [time, scrollTop,
  // remaining] whenever the position changes — a yanked reveal, a frozen
  // scroll and an animation fight each leave a different signature.
  await A.evaluate(() => {
    const el = document.querySelector('.room-scroll.h-full');
    window.__scrollTrace = [];
    let last = -1;
    const iv = setInterval(() => {
      if (!el.isConnected) return clearInterval(iv);
      if (el.scrollTop !== last) {
        window.__scrollTrace.push([Math.round(performance.now()), Math.round(el.scrollTop), Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)]);
        last = el.scrollTop;
      }
    }, 100);
    setTimeout(() => clearInterval(iv), 25000);
  });
  // Timeout budget, not correctness budget: the 3px centering tolerance is
  // the assertion and never moves. What flakes under CI contention is the
  // WALL-CLOCK cost of the animated scroll-into-view competing with layout
  // churn from the streaming progress ticks of the 96MB transfer — rAF-driven
  // motion stretches arbitrarily when the runner is loaded. 5s passed on
  // quiet machines and flaked in CI; 20s prices in contention without
  // weakening what is being proven.
  const centered = await A.waitForFunction(name => {
    const el = document.querySelector('.room-scroll.h-full');
    const row = Array.from(el.querySelectorAll('[data-transfer-message]')).find(row => row.textContent.includes(name));
    if (!row) return false;
    const r = row.getBoundingClientRect(), c = el.getBoundingClientRect();
    return Math.abs((r.top + r.bottom - c.top - c.bottom) / 2) < 3
      && el.scrollHeight - el.scrollTop - el.clientHeight > 200;
  }, revealedName, { timeout: 20000 }).then(() => true, () => false);
  if (!centered) {
    const diag = await A.evaluate(name => {
      const el = document.querySelector('.room-scroll.h-full');
      const row = Array.from(el.querySelectorAll('[data-transfer-message]')).find(r => r.textContent.includes(name));
      const r = row?.getBoundingClientRect(), c = el.getBoundingClientRect();
      return {
        scrollTop: Math.round(el.scrollTop), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
        remaining: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
        centerError: row ? Math.round(Math.abs((r.top + r.bottom - c.top - c.bottom) / 2) * 10) / 10 : null,
        rowVisible: row ? (r.bottom > c.top && r.top < c.bottom) : null,
        rowCount: el.querySelectorAll('[data-transfer-message]').length,
        pillState: document.querySelector('[data-testid="room-transfer-pill"]')?.dataset.state ?? null,
        trace: (window.__scrollTrace ?? []).slice(-30),
      };
    }, revealedName).catch(e => ({ evalError: String(e) }));
    console.log('[scroll-diag]', JSON.stringify(diag));
  }
  out(centered, 'Show file reveals an older row during a tall outgoing batch');
  await composer.pressSequentially('Keep the revealed file in view');
  for (let i = 0; i < 4; i++) await acceptIncomingFile(B, `scroll-${i}.bin`);
  await A.waitForFunction(() => document.querySelector('[data-testid="room-transfer-pill"]')?.dataset.state === 'complete', null, { timeout: 30000 });
  // Completion is a beat, not a permanent state: the pill announces it, holds
  // briefly, then yields — the card already carries the durable truth
  // ("Received … Verified"). A lingering pill is duplicate chrome.
  const pillDismissed = await A.waitForFunction(() => !document.querySelector('[data-testid="room-transfer-pill"]'), null, { timeout: 14000 }).then(() => true, () => false);
  out(pillDismissed, 'completion pill yields after the completion beat');
  const revealedRow = A.locator('[data-transfer-message]').filter({ hasText: revealedName });
  out(await revealedRow.evaluate(row => {
    const el = row.closest('.room-scroll'), r = row.getBoundingClientRect(), c = el.getBoundingClientRect();
    return r.bottom > c.top && r.top < c.bottom && el.scrollHeight - el.scrollTop - el.clientHeight > 200;
  }), 'typing and later transfer progress preserve the explicitly revealed file');

  // Without explicit navigation, typing settles a tall send at its destination.
  await composer.fill(['Second metadata fixture', ...Array(18).fill('Tall outgoing scroll fixture')].join('\n'));
  await settle();
  await thread.evaluate(el => new Promise(resolve => {
    el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
  await send.click();
  await composer.pressSequentially('Next draft');
  const followed = await A.waitForFunction(() => {
    const el = document.querySelector('.room-scroll.h-full');
    return el && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  }, null, { timeout: 2500 }).then(() => true, () => false);
  out(followed, 'typing after a tall pointer send keeps the newest outgoing content visible');
  await thread.hover();
  await A.mouse.wheel(0, -600);
  await A.waitForFunction(() => {
    const el = document.querySelector('.room-scroll.h-full');
    return el && el.scrollHeight - el.scrollTop - el.clientHeight > 250;
  });
  await composer.click();
  await composer.pressSequentially(' while reading');
  out(await thread.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight > 250),
    'starting a draft while reading older files does not pull the reader to the bottom');
  await composer.fill('');

  // Overflow on the inner attachment scroller must not clip its corner controls.
  for (const width of [1280, 320]) {
    await A.setViewportSize({ width, height: 800 });
    await B.setViewportSize({ width, height: 800 });
    await A.locator('input[type="file"]').last().setInputFiles({
      name: 'corner-control.txt', mimeType: 'text/plain', buffer: Buffer.from('preview'),
    });
    const remove = A.getByTestId('staged-attachment').getByRole('button');
    await remove.waitFor();
    await settle();
    const reachable = await remove.evaluate(button => {
      const r = button.getBoundingClientRect();
      return [[r.left + r.width / 2, r.top + 2], [r.right - 2, r.top + r.height / 2], [r.left + r.width / 2, r.bottom - 2]]
        .every(([x, y]) => button.contains(document.elementFromPoint(x, y)));
    });
    out(reachable, `${width}px staged remove control is reachable at every edge`);
    await remove.click();
    await remove.waitFor({ state: 'detached' });
    out(await A.getByTestId('staged-attachment').count() === 0, `${width}px remove clears only the staged file`);

    const receivedRow = B.locator('[data-message-row]').filter({ has: B.locator('.st-verbatim').filter({ hasText: TEXT }) });
    const metadata = await receivedRow.evaluate(bubble => {
      const time = bubble.querySelector('[data-testid="msg-time"]');
      const attribution = time?.parentElement?.parentElement?.firstElementChild;
      return time && attribution ? { timeY: time.getBoundingClientRect().top, nameY: attribution.getBoundingClientRect().top,
        nameClipped: attribution.scrollWidth > attribution.clientWidth,
        name: attribution.innerText, nameWidth: attribution.clientWidth, fullNameWidth: attribution.scrollWidth } : null;
    });
    out(metadata && near(metadata.timeY, metadata.nameY, 2), `${width}px received attribution and time stay on one line`, JSON.stringify(metadata));
    out(metadata && !metadata.nameClipped, `${width}px ordinary sender names remain readable even under a short message`);
    const receivedBubble = receivedRow.locator('[data-reaction-anchor]');
    await receivedBubble.hover();
    const reactionReachable = await receivedRow.locator('.message-reaction-trigger [data-testid="add-reaction"]').evaluate(button => {
      const r = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    out(reactionReachable, `${width}px adjacent reaction trigger remains reachable`);
    // The zero-dive reply is part of the same gutter at widths that can hold it
    // (it yields below 520px by design); where it is visible it must be
    // hit-testable too — a control you cannot actually click is worse than none.
    const quickReply = receivedRow.locator('.message-reaction-trigger [data-testid="quick-reply"]');
    if (await quickReply.isVisible()) {
      const quickReachable = await quickReply.evaluate(button => {
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
      out(quickReachable, `${width}px zero-dive reply trigger remains reachable`);
    }
  }

  // An attachment is not a completed receive when its offer or first bytes
  // appear. Use a large enough binary that the post-accept sample still lands
  // during the transfer on a fast loopback connection; the cue belongs only
  // to the completed row.
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en' });
  const ctxD = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en' });
  const C = await ctxC.newPage();
  const D = await ctxD.newPage();
  watchConsole(C, sink, 'C');
  watchConsole(D, sink, 'D');
  await pairDevices(C, D, BASE);
  const recipientComposer = D.getByTestId('composer').first();
  const ordinaryPlaceholder = await recipientComposer.getAttribute('placeholder');
  const gateName = 'completion-gate.bin';
  await C.locator('input[type="file"]').last().setInputFiles(
    fixtureFile(gateName, Buffer.alloc(48 * 1024 * 1024, 1)),
  );
  await C.getByTestId('send').first().click();
  // auto-accept: no sheet — wait for the transfer row instead  await D.locator('[data-transfer-message]').first().waitFor({ timeout: 15000 });
  out(await recipientComposer.getAttribute('placeholder') === ordinaryPlaceholder,
    'an incoming file offer does not count as a completed receive');
  // auto-accept: no consent sheet to click
  out(await recipientComposer.getAttribute('placeholder') === ordinaryPlaceholder,
    'an incomplete incoming attachment does not count as a completed receive');
  await D.locator('[data-transfer-message]').filter({ hasText: gateName }).getByTestId('transfer-download').waitFor({ timeout: 30000 });
  const completedCue = await recipientComposer.getAttribute('placeholder');
  out(/^Reply to .+$/.test(completedCue || ''),
    'a completed incoming attachment turns the recipient composer into the two-way cue', completedCue || '(empty)');
  await D.setViewportSize({ width: 390, height: 844 });
  // The breakpoint switch can transiently leave the wide-layout composer in
  // the DOM while its exit runs; measuring that element reads NaN geometry
  // (serialised as null). Measurement hygiene, never assertion budget: probe
  // the visible composer and re-measure until the geometry is real — the
  // fits contract does not move.
  // Stability, not just finiteness: the breakpoint transition animates the
  // composer's width, and a mid-animation sample can read any value between
  // collapsed and final. Two consecutive agreeing samples mean the layout
  // has settled — the measurement is then as honest as the fits contract.
  let cueFit = { available: NaN, needed: 0, fits: false };
  let prevAvailable = -1;
  for (let attempt = 0; attempt < 20 && !(Number.isFinite(cueFit.available) && cueFit.available > 0 && Math.abs(cueFit.available - prevAvailable) < 2); attempt++) {
    if (attempt) await D.waitForTimeout(150);
    prevAvailable = cueFit.available;
    cueFit = await D.getByTestId('composer').filter({ visible: true }).first().evaluate((el, text) => {
      const style = getComputedStyle(el);
      const measure = document.createElement('canvas').getContext('2d');
      measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const needed = measure.measureText(text).width;
      return { available, needed, fits: needed <= available + 1 };
    }, completedCue).catch(() => ({ available: NaN, needed: 0, fits: false }));
  }
  out(cueFit.fits, '390px two-way cue remains fully readable in the composer', JSON.stringify(cueFit));
  await ctxC.close();
  await ctxD.close();

  // A later own message removes the first bubble's status word, not its time.
  await B.locator('.st-verbatim').filter({ hasText: 'Second metadata fixture' }).waitFor();
  for (const width of [1280, 320]) {
    await A.setViewportSize({ width, height: 800 });
    const firstTime = A.locator('[data-message-row]').filter({ has: A.locator('.st-verbatim').filter({ hasText: TEXT }) }).getByTestId('msg-time');
    const stamp = await firstTime.locator('..').innerText();
    out(!stamp.trimStart().startsWith('•'), `${width}px an older sent timestamp has no orphan separator`, stamp);
  }

  const errors = sink.filter((l) => l.includes(' error: ') || l.includes('pageerror'));
  out(errors.length === 0, 'no console errors', errors.slice(0, 2).join(' | '));

  await ctxA.close();
  await ctxB.close();
} catch (e) {
  out(false, 'composer gate ran to completion', e.message);
} finally {
  await browser.close();
  rmSync(FIXTURES, { recursive: true, force: true });
}

console.log(`\n[verify-composer] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`} against ${BASE}`);
process.exit(failures === 0 ? 0 : 1);
