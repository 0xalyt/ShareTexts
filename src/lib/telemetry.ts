/**
 * Product telemetry & private usage insights — anonymous, aggregate-only events.
 *
 * PRIVACY CONTRACT (hard rules, enforced below and on the server):
 *   - Fixed allowlist of event names. Anything else is dropped.
 *   - NEVER: file contents, text, filenames, device names, room ids,
 *     codes, secrets, URLs, coordinates, DOM text, IPs, user agents,
 *     cookies, or per-user identifiers.
 *   - Honors Do Not Track (DNT=1), Global Privacy Control (GPC), and
 *     local opt-out (`sharetext.insights.optout.v1 = '1'`).
 *   - Failures are silently ignored — telemetry must never affect UX.
 *
 * Transport:
 *   - Legacy `productEvent()` sends single text/plain POSTs to `/api/event`
 *     so it stays 100% compatible with older deployed Workers.
 *   - `sendEventBatch()` flushes buffered `insight.*` counters in ONE JSON
 *     POST `{ counts }` per visit so free-tier Durable Object usage stays flat.
 */

export type ProductEvent =
  // activation funnel
  | 'product.page_view'
  | 'product.code_shown'
  | 'product.connected'
  | 'product.first_item_received'
  | 'product.second_session'
  | 'product.first_interaction'
  | 'product.activation'          // first completed transfer on this device (per install)
  | 'product.transfer_completed'  // every completed transfer (rate-limited by nature)
  | 'product.transfer_failed'
  // connection methods (which path people choose)
  | 'product.method_nearby'
  | 'product.method_code'
  | 'product.method_qr'
  | 'product.method_link'
  // surfaces opened
  | 'product.qr_opened'
  | 'product.docs_opened'
  | 'product.diagnostics_opened'
  // temporary spaces (F21)
  | 'product.space_created'
  | 'product.space_joined'
  | 'product.space_item_uploaded';

export type InsightEvent =
  // semantic tap map (CTR & where people tap)
  | 'insight.tap_send'
  | 'insight.tap_receive'
  | 'insight.tap_nearby'
  | 'insight.tap_space'
  | 'insight.tap_hop'
  | 'insight.tap_saved'
  | 'insight.tap_settings'
  | 'insight.tap_docs'
  | 'insight.tap_privacy'
  | 'insight.tap_faq'
  | 'insight.tap_rating'
  | 'insight.tap_install'
  | 'insight.tap_hero_film'
  | 'insight.tap_qr_copy'
  // coarse vertical page bands (privacy-safe tap heatmap)
  | 'insight.zone_hero'
  | 'insight.zone_upper'
  | 'insight.zone_lower'
  | 'insight.zone_footer'
  // landing scroll depth
  | 'insight.scroll_25'
  | 'insight.scroll_50'
  | 'insight.scroll_75'
  | 'insight.scroll_100'
  // visit outcome (bounce vs engaged)
  | 'insight.visit_bounce'
  | 'insight.visit_engaged_browse'
  | 'insight.visit_engaged_action'
  // flow drop-offs
  | 'insight.drop_send_waiting'
  | 'insight.drop_receive_code'
  | 'insight.drop_connected_idle'
  // confusion & friction signals
  | 'insight.friction_dead_tap'
  | 'insight.friction_rage_tap'
  | 'insight.friction_code_error'
  | 'insight.friction_quick_back'
  // coarse viewport class
  | 'insight.vp_mobile'
  | 'insight.vp_desktop';

const ALLOWED: ReadonlySet<string> = new Set<string>([
  'product.page_view',
  'product.code_shown',
  'product.connected',
  'product.first_item_received',
  'product.second_session',
  'product.first_interaction',
  'product.activation',
  'product.transfer_completed',
  'product.transfer_failed',
  'product.method_nearby',
  'product.method_code',
  'product.method_qr',
  'product.method_link',
  'product.qr_opened',
  'product.docs_opened',
  'product.diagnostics_opened',
  'product.space_created',
  'product.space_joined',
  'product.space_item_uploaded',
]);

export const ALLOWED_INSIGHTS: ReadonlySet<string> = new Set<string>([
  'insight.tap_send',
  'insight.tap_receive',
  'insight.tap_nearby',
  'insight.tap_space',
  'insight.tap_hop',
  'insight.tap_saved',
  'insight.tap_settings',
  'insight.tap_docs',
  'insight.tap_privacy',
  'insight.tap_faq',
  'insight.tap_rating',
  'insight.tap_install',
  'insight.tap_hero_film',
  'insight.tap_qr_copy',
  'insight.zone_hero',
  'insight.zone_upper',
  'insight.zone_lower',
  'insight.zone_footer',
  'insight.scroll_25',
  'insight.scroll_50',
  'insight.scroll_75',
  'insight.scroll_100',
  'insight.visit_bounce',
  'insight.visit_engaged_browse',
  'insight.visit_engaged_action',
  'insight.drop_send_waiting',
  'insight.drop_receive_code',
  'insight.drop_connected_idle',
  'insight.friction_dead_tap',
  'insight.friction_rage_tap',
  'insight.friction_code_error',
  'insight.friction_quick_back',
  'insight.vp_mobile',
  'insight.vp_desktop',
]);

/** Local de-dup: some events must fire once per install (activation). */
const ONCE_PER_INSTALL = new Set<string>(['product.activation', 'product.first_interaction', 'product.second_session']);
const ONCE_PER_LOAD = new Set<string>(['product.page_view', 'product.code_shown', 'product.connected', 'product.first_item_received']);
const sentThisLoad = new Set<string>();
const DEDUP_KEY = 'sharetext.telemetry.once.v1';
export const INSIGHTS_OPTOUT_KEY = 'sharetext.insights.optout.v1';

let batchUnsupported = false;
let productEventListener: ((name: ProductEvent) => void) | null = null;

/** Internal hook so insights.ts can observe product milestones without coupling. */
export function setProductEventObserver(fn: ((name: ProductEvent) => void) | null): void {
  productEventListener = fn;
}

/** True when the user asked not to be measured (DNT, GPC, or local opt-out). */
export function isTelemetryOptedOut(): boolean {
  try {
    if (typeof navigator !== 'undefined') {
      const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
      if (nav.doNotTrack === '1' || nav.globalPrivacyControl === true) return true;
    }
    if (typeof localStorage !== 'undefined' && localStorage.getItem(INSIGHTS_OPTOUT_KEY) === '1') {
      return true;
    }
  } catch { /* storage unavailable — fall through */ }
  return false;
}

export function setInsightsOptOut(optOut: boolean): void {
  try {
    if (optOut) localStorage.setItem(INSIGHTS_OPTOUT_KEY, '1');
    else localStorage.removeItem(INSIGHTS_OPTOUT_KEY);
  } catch { /* private mode */ }
}

function onceGuard(name: string): boolean {
  if (!ONCE_PER_INSTALL.has(name)) return true;
  try {
    const raw = localStorage.getItem(DEDUP_KEY);
    const fired: string[] = raw ? JSON.parse(raw) : [];
    if (fired.includes(name)) return false;
    fired.push(name);
    localStorage.setItem(DEDUP_KEY, JSON.stringify(fired));
    return true;
  } catch {
    return true; // storage unavailable — err toward sending the event
  }
}

/** Resolve the signaling HTTP origin for the beacon (mirrors socket.ts). */
function beaconBase(): string {
  try {
    const mod = (window as unknown as { __stSignalingHttpBase?: () => string | null }).__stSignalingHttpBase;
    if (typeof mod === 'function') {
      const base = mod();
      if (base) return base;
    }
  } catch { /* fall through */ }
  return window.location.origin;
}

/** Fire one anonymous event. Never throws, never blocks, never retries. */
export function productEvent(name: ProductEvent): void {
  if (productEventListener) {
    try { productEventListener(name); } catch { /* ignore */ }
  }
  // Vite dev serves the app with no collector behind it (the route exists on
  // server.ts and the worker, not on `vite dev`), so the beacon would only
  // produce a 404 console error and pollute the funnel. Built dev (`npm run
  // dev` serves dist) and production keep sending.
  if (import.meta.env.DEV) return;
  if (isTelemetryOptedOut()) return;
  if (!ALLOWED.has(name)) return;
  if (!onceGuard(name)) return;
  if (ONCE_PER_LOAD.has(name)) {
    if (sentThisLoad.has(name)) return;
    sentThisLoad.add(name);
  }
  try {
    const url = beaconBase() + '/api/event?name=' + encodeURIComponent(name);
    void fetch(url, { method: 'POST', body: name, keepalive: true, headers: { 'content-type': 'text/plain' } }).catch(() => {});
  } catch { /* telemetry must never break UX */ }
}

/** Flush a validated batch of anonymous `insight.*` counters in one request. */
export function sendEventBatch(rawCounts: Record<string, number>): boolean {
  if (import.meta.env.DEV) return false;
  if (batchUnsupported || isTelemetryOptedOut()) return false;
  const counts: Record<string, number> = {};
  let keys = 0;
  for (const [name, value] of Object.entries(rawCounts)) {
    if (keys >= 32) break;
    if (!ALLOWED_INSIGHTS.has(name)) continue;
    const n = Math.min(50, Math.floor(value));
    if (!Number.isFinite(n) || n < 1) continue;
    counts[name] = n;
    keys++;
  }
  if (!keys) return false;
  try {
    const url = beaconBase() + '/api/event';
    void fetch(url, {
      method: 'POST',
      body: JSON.stringify({ counts }),
      keepalive: true,
      headers: { 'content-type': 'application/json' },
    }).then((res) => {
      if (res && res.status === 400) batchUnsupported = true;
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}
