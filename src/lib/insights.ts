/**
 * Private usage insights — first-party, zero-PII behavior signals.
 *
 * Collects only anonymous aggregate counters (semantic tap zones, coarse
 * 4-band vertical landing heatmap, scroll depth, bounce vs engaged exit,
 * flow drop-offs, and dead-tap / rage-tap / code-error / quick-back friction).
 *
 * Buffers in memory and flushes once on pagehide / visibilitychange so a full
 * visit costs at most ONE Worker Durable Object request. Never records text,
 * room codes, URLs, device names, coordinates, DOM snippets, or identifiers.
 */

import {
  isTelemetryOptedOut,
  sendEventBatch,
  setProductEventObserver,
  type InsightEvent,
  type ProductEvent,
} from './telemetry';

export type InsightStage = 'idle' | 'sending' | 'receiving' | 'connecting' | 'connected';

const INTERACTIVE_SELECTOR = [
  'a', 'button', 'input', 'textarea', 'select', 'label', 'summary', 'details',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="switch"]',
  '[role="menuitem"]', '[role="option"]', '[role="checkbox"]', '[role="radio"]',
  '[contenteditable="true"]', '[tabindex]',
].join(',');

const ENGAGED_DWELL_MS = 10_000;
const QUICK_BACK_MS = 5_000;
const RAGE_WINDOW_MS = 1_000;
const RAGE_RADIUS_PX = 40;
const RAGE_COOLDOWN_MS = 3_000;
const MAX_DEAD_TAPS_PER_LOAD = 5;

let initialized = false;
let buffer: Record<string, number> = {};
let startedAt = 0;
let stage: InsightStage = 'idle';
let stageEnteredAt = 0;
let acted = false;
let browsed = false;
let transferCompleted = false;
let exitRecorded = false;
let deadTapCount = 0;
let scrollReached = new Set<number>();
let recentClicks: Array<{ t: number; x: number; y: number }> = [];
let lastRageAt = 0;

function bump(name: InsightEvent): void {
  if (isTelemetryOptedOut()) return;
  buffer[name] = Math.min(50, (buffer[name] ?? 0) + 1);
}

function isLandingPath(): boolean {
  try {
    const p = window.location.pathname;
    return p === '/' || p === '' || p === '/index.html';
  } catch {
    return false;
  }
}

function classifyTap(target: Element): InsightEvent | null {
  if (target.closest('[data-testid="home-send"]')) { acted = true; return 'insight.tap_send'; }
  if (target.closest('[data-testid="home-receive"]')) { acted = true; return 'insight.tap_receive'; }
  if (target.closest('[data-testid="home-hop-new"], [data-insight="hop"]')) { acted = true; return 'insight.tap_hop'; }
  if (target.closest('[data-insight="space"], a[href^="/space"]')) { acted = true; return 'insight.tap_space'; }
  if (target.closest('[data-insight="nearby"]')) { acted = true; return 'insight.tap_nearby'; }
  if (target.closest('[data-testid="open-saved"]')) { browsed = true; return 'insight.tap_saved'; }
  if (target.closest('[data-testid="open-settings"]')) { browsed = true; return 'insight.tap_settings'; }
  if (target.closest('[data-testid="qr-copy"]')) { acted = true; return 'insight.tap_qr_copy'; }
  if (target.closest('a[href="/docs"], a[href^="/docs#"], a[href^="/guides"]')) { browsed = true; return 'insight.tap_docs'; }
  if (target.closest('a[href="/privacy"], a[href="/terms"]')) { browsed = true; return 'insight.tap_privacy'; }
  if (target.closest('summary, [data-testid*="faq"]')) { browsed = true; return 'insight.tap_faq'; }
  if (target.closest('[data-testid*="rating"], [aria-label*="star" i]')) { browsed = true; return 'insight.tap_rating'; }
  if (target.closest('[data-testid*="install"]')) { browsed = true; return 'insight.tap_install'; }
  if (target.closest('[data-testid*="hero-film"], .hero-film, video')) { browsed = true; return 'insight.tap_hero_film'; }
  return null;
}

function findScrollContainer(start: Element): HTMLElement | null {
  let cur: Element | null = start;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur instanceof HTMLElement && cur.scrollHeight > cur.clientHeight + 4) {
      const oy = window.getComputedStyle?.(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function recordVerticalBand(target: Element, clientY: number): void {
  if (!isLandingPath() || stage !== 'idle') return;
  const scroller = findScrollContainer(target);
  let scrollH: number;
  let y: number;
  if (scroller) {
    const rect = scroller.getBoundingClientRect();
    scrollH = Math.max(scroller.scrollHeight, scroller.clientHeight || 1);
    y = Math.max(0, scroller.scrollTop + (clientY - rect.top));
  } else {
    const doc = document.documentElement;
    scrollH = Math.max(doc?.scrollHeight ?? 0, window.innerHeight || 1);
    y = Math.max(0, clientY + (window.scrollY || 0));
  }
  const ratio = y / scrollH;
  if (ratio < 0.25) bump('insight.zone_hero');
  else if (ratio < 0.5) bump('insight.zone_upper');
  else if (ratio < 0.75) bump('insight.zone_lower');
  else bump('insight.zone_footer');
}

function checkRageTap(x: number, y: number, now: number): void {
  recentClicks = recentClicks.filter((c) => now - c.t <= RAGE_WINDOW_MS);
  recentClicks.push({ t: now, x, y });
  if (recentClicks.length >= 3 && now - lastRageAt >= RAGE_COOLDOWN_MS) {
    const first = recentClicks[recentClicks.length - 3];
    const close = recentClicks.slice(-3).every(
      (c) => Math.hypot(c.x - first.x, c.y - first.y) <= RAGE_RADIUS_PX,
    );
    if (close) {
      lastRageAt = now;
      recentClicks = [];
      bump('insight.friction_rage_tap');
    }
  }
}

function isDeadTap(target: Element): boolean {
  if (target.closest(INTERACTIVE_SELECTOR)) return false;
  const tag = target.tagName;
  if (tag === 'HTML' || tag === 'BODY') return false;
  try {
    const sel = window.getSelection?.();
    if (sel && !sel.isCollapsed) return false;
  } catch { /* ignore */ }
  return true;
}

function handleClick(e: MouseEvent): void {
  if (isTelemetryOptedOut()) return;
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const now = Date.now();
  const tap = classifyTap(target);
  if (tap) bump(tap);
  recordVerticalBand(target, e.clientY);
  checkRageTap(e.clientX, e.clientY, now);
  if (!tap && deadTapCount < MAX_DEAD_TAPS_PER_LOAD && isDeadTap(target)) {
    deadTapCount++;
    bump('insight.friction_dead_tap');
  }
}

let scrollFrame = 0;
function measureScroll(target?: EventTarget | null): void {
  scrollFrame = 0;
  if (isTelemetryOptedOut() || !isLandingPath() || stage !== 'idle') return;
  let scrollTop = window.scrollY || 0;
  let viewH = window.innerHeight || 1;
  let scrollH = document.documentElement?.scrollHeight || viewH;
  if (target instanceof HTMLElement && target.scrollHeight > target.clientHeight + 80) {
    scrollTop = target.scrollTop;
    viewH = target.clientHeight;
    scrollH = target.scrollHeight;
  }
  if (scrollH <= viewH + 40) return;
  const pct = Math.min(100, Math.round(((scrollTop + viewH) / scrollH) * 100));
  for (const mark of [25, 50, 75, 100] as const) {
    if (pct >= mark && !scrollReached.has(mark)) {
      scrollReached.add(mark);
      if (mark === 25) { browsed = true; bump('insight.scroll_25'); }
      else if (mark === 50) bump('insight.scroll_50');
      else if (mark === 75) bump('insight.scroll_75');
      else bump('insight.scroll_100');
    }
  }
}

function handleScroll(e: Event): void {
  if (scrollFrame) return;
  const t = e.target;
  if (typeof requestAnimationFrame === 'function') {
    scrollFrame = requestAnimationFrame(() => measureScroll(t));
  } else {
    measureScroll(t);
  }
}

/** Called when SingleScreenApp switches between idle / sending / receiving / connecting / connected. */
export function noteInsightStage(next: InsightStage): void {
  if (next === stage) return;
  const prev = stage;
  const elapsed = Date.now() - stageEnteredAt;
  if (prev === 'sending' && next === 'idle') {
    bump('insight.drop_send_waiting');
    if (elapsed < QUICK_BACK_MS) bump('insight.friction_quick_back');
  } else if (prev === 'receiving' && next === 'idle') {
    bump('insight.drop_receive_code');
    if (elapsed < QUICK_BACK_MS) bump('insight.friction_quick_back');
  } else if (prev === 'connected' && next === 'idle' && !transferCompleted) {
    bump('insight.drop_connected_idle');
  }
  if (next !== 'idle') acted = true;
  stage = next;
  stageEnteredAt = Date.now();
}

export function noteInsightAction(action: 'nearby' | 'space' | 'hop' | 'transfer_completed' | 'code_error'): void {
  if (action === 'code_error') {
    bump('insight.friction_code_error');
    return;
  }
  if (action === 'transfer_completed') {
    transferCompleted = true;
    acted = true;
    return;
  }
  acted = true;
  if (action === 'nearby') bump('insight.tap_nearby');
  else if (action === 'space') bump('insight.tap_space');
  else if (action === 'hop') bump('insight.tap_hop');
}

function recordVisitExit(): void {
  if (exitRecorded) return;
  exitRecorded = true;
  if (stage === 'sending') bump('insight.drop_send_waiting');
  else if (stage === 'receiving') bump('insight.drop_receive_code');
  else if (stage === 'connected' && !transferCompleted) bump('insight.drop_connected_idle');

  if (acted) bump('insight.visit_engaged_action');
  else if (browsed || Date.now() - startedAt >= ENGAGED_DWELL_MS) bump('insight.visit_engaged_browse');
  else bump('insight.visit_bounce');
}

/** Flush buffered insight counters in a single batched POST /api/event. */
export function flushInsights(final = false): boolean {
  if (final) recordVisitExit();
  const payload = buffer;
  buffer = {};
  return sendEventBatch(payload);
}

function handleVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    // Flush buffered tap/scroll/friction counters without finalizing visit
    // outcome or pairing drop-off: users routinely switch tabs during pairing
    // to copy a code or open ShareTexts on another device.
    flushInsights(false);
  }
}

function handlePageHide(): void {
  flushInsights(true);
}

function observeProductEvent(name: ProductEvent): void {
  if (name === 'product.transfer_completed' || name === 'product.first_item_received') {
    transferCompleted = true;
    acted = true;
  } else if (name === 'product.method_nearby' || name === 'product.space_created' || name === 'product.space_joined') {
    acted = true;
  } else if (name === 'product.docs_opened') {
    browsed = true;
  }
}

/** Install lightweight passive listeners once per page load. Returns cleanup. */
export function initInsights(): () => void {
  if (initialized) return () => {};
  initialized = true;
  startedAt = Date.now();
  stage = 'idle';
  stageEnteredAt = startedAt;
  acted = false;
  browsed = false;
  transferCompleted = false;
  exitRecorded = false;
  deadTapCount = 0;
  scrollReached = new Set();
  recentClicks = [];
  lastRageAt = 0;
  buffer = {};

  if (typeof window !== 'undefined') {
    bump(window.innerWidth < 768 ? 'insight.vp_mobile' : 'insight.vp_desktop');
  }
  setProductEventObserver(observeProductEvent);

  if (typeof document !== 'undefined') {
    document.addEventListener('click', handleClick, { passive: true, capture: true });
    document.addEventListener('scroll', handleScroll, { passive: true, capture: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', handlePageHide);
  }

  return () => {
    initialized = false;
    setProductEventObserver(null);
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', handleClick, { capture: true });
      document.removeEventListener('scroll', handleScroll, { capture: true });
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', handlePageHide);
    }
  };
}
