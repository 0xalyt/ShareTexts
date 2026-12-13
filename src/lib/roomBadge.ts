/**
 * roomBadge — the browser tab becomes a transfer-status light.
 *
 * While the room UI is on screen, the favicon gains a colored status pill
 * (drawn on canvas from the app's own 32px icon — no new assets) and the
 * document title carries the live state ("● Connected — MacBook").
 * On the landing page / pairing screens / docs, NOTHING changes: the
 * marketing favicon and title are byte-exact what index.html shipped.
 *
 * Pill colors follow the app's honest-state vocabulary:
 *   green  = connected (data channel healthy)
 *   amber  = connecting / reconnecting
 *   red    = disconnected / problem
 */

/** The exact favicon + title index.html ships with — restored on exit. */
const BASE_FAVICON = '/favicon-32.png?v=20';
let baseTitle: string | null = null;
/** Only touch the tab once the room UI is actually mounted. */
let active = false;

export type RoomBadgeState = 'connected' | 'connecting' | 'problem';

const PILL: Record<RoomBadgeState, string> = {
  connected: '#34c759', // status-success green
  connecting: '#f5a623', // amber — in-flight
  problem: '#ff3b30', // status-danger red
};

let drawPromise: Promise<void> | null = null;

/** Load the base icon once and pre-bake all three badge data URLs. */
function bakeBadges(): Promise<void> {
  if (!drawPromise) {
    drawPromise = new Promise<void>(resolve => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            for (const state of Object.keys(PILL) as RoomBadgeState[]) {
              const canvas = document.createElement('canvas');
              canvas.width = 64; // 2x for crisp hi-dpi tab bars
              canvas.height = 64;
              const ctx = canvas.getContext('2d');
              if (!ctx) break;
              ctx.drawImage(img, 0, 0, 64, 64);
              // Status pill — bottom-right, white ring so it reads on any tab bar.
              ctx.beginPath();
              ctx.arc(50, 50, 11, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(255,255,255,0.95)';
              ctx.fill();
              ctx.beginPath();
              ctx.arc(50, 50, 8.5, 0, Math.PI * 2);
              ctx.fillStyle = PILL[state];
              ctx.fill();
              badgeCache.set(state, canvas.toDataURL('image/png'));
            }
          } catch { /* canvas unavailable — favicon stays untouched */ }
          resolve();
        };
        img.onerror = () => resolve(); // favicon stays untouched, title still updates
        img.src = BASE_FAVICON;
      } catch {
        resolve();
      }
    });
  }
  return drawPromise;
}

/** Active badge cache: one data URL per state, generated on first use. */
const badgeCache = new Map<RoomBadgeState, string>();

async function badgeFor(state: RoomBadgeState): Promise<string | null> {
  const hit = badgeCache.get(state);
  if (hit) return hit;
  await bakeBadges();
  return badgeCache.get(state) ?? null;
}

function setFaviconHref(href: string | null) {
  // One <link rel="icon"> per type already exists; swap the 32px PNG's href
  // (the SVG may be color-scheme aware and must stay untouched).
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/png"][sizes="32x32"]');
  if (!link) return;
  if (href) {
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  } else if (link.getAttribute('href') !== BASE_FAVICON) {
    link.setAttribute('href', BASE_FAVICON);
  }
}

export interface RoomBadgeTransfer {
  pending: number;
  percent: number;
  direction: 'up' | 'down' | 'both';
  problem: boolean;
  status?: string;
}

export interface RoomBadgeInput {
  inRoomView: boolean;
  connected: boolean;
  /** Mid-handshake or mid-recovery — amber, never red (not the user's fault). */
  connecting: boolean;
  partnerName: string | null;
  /** Unread signal from the partner since the tab was last visible. */
  unread: number;
  /** Active transfer progress across the workspace (shown even off-room). */
  transfer?: RoomBadgeTransfer | null;
}

let lastApplied: string | null = null; // key of the last applied tab state
let activeDesiredTitle: string | null = null;
let titleObserver: MutationObserver | null = null;

function isBadgeTitle(title: string): boolean {
  return title.startsWith('● ') || title.startsWith('◐ ') || title.startsWith('○ ')
    || title.startsWith('↑ ') || title.startsWith('↓ ') || title.startsWith('⇅ ')
    || title.startsWith('⏸ ') || title.startsWith('! ');
}

function stopTitleObserver(): void {
  if (titleObserver) {
    titleObserver.disconnect();
    titleObserver = null;
  }
}

function startTitleObserver(): void {
  if (titleObserver || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  const titleEl = document.querySelector('title');
  if (!titleEl) return;
  // Lazy routes (e.g. Docs/About/Legal) set document.title after Suspense
  // resolves. While a transfer or room badge is active, remember the route's
  // title as baseTitle and immediately re-assert the badge title so paused
  // transfers are never hidden.
  titleObserver = new MutationObserver(() => {
    if (!activeDesiredTitle || document.title === activeDesiredTitle) return;
    if (!isBadgeTitle(document.title)) baseTitle = document.title;
    document.title = activeDesiredTitle;
  });
  titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
}

export function formatTransferTitle(transfer: RoomBadgeTransfer): string {
  if (transfer.problem) {
    return transfer.status === 'paused'
      ? '⏸ Transfer paused · ShareTexts'
      : '! Needs attention · ShareTexts';
  }
  const arrow = transfer.direction === 'both' ? '⇅' : transfer.direction === 'up' ? '↑' : '↓';
  return `${arrow} ${transfer.percent}% · ShareTexts`;
}

/**
 * Call on every relevant state change AND on mount of the room view.
 * Idempotent: recomputes the desired tab state and only touches the DOM
 * when it actually differs. `active` gates room-state badges — pass
 * inRoomView false with no active transfer and the tab snaps back to the
 * title that was shown before the badge took over.
 */
export function updateRoomBadge(input: RoomBadgeInput): void {
  if (typeof document === 'undefined') return;
  const want = desired(input);
  const key = want ? `${want.badge}|${want.title}` : null;
  if (key === lastApplied && (!want || document.title === want.title)) return;

  if (want !== null && (lastApplied === null || document.title !== want.title)) {
    // Capture the underlying route title before taking over (or when a new
    // SPA route just painted its own title while a transfer is running).
    if (!isBadgeTitle(document.title)) {
      baseTitle = document.title;
    }
  }
  lastApplied = key;

  if (!want) {
    // Badge gone: stop watching and restore the underlying route title.
    activeDesiredTitle = null;
    stopTitleObserver();
    setFaviconHref(null);
    if (baseTitle) document.title = baseTitle;
    return;
  }

  activeDesiredTitle = want.title;
  void badgeFor(want.badge).then(url => { if (url) setFaviconHref(url); });
  document.title = want.title;
  startTitleObserver();
}

interface Desired {
  badge: RoomBadgeState;
  title: string;
}

function desired(input: RoomBadgeInput): Desired | null {
  if (input.transfer && input.transfer.pending > 0) {
    const badge: RoomBadgeState = input.transfer.problem
      ? 'problem'
      : input.connected
        ? 'connected'
        : 'connecting';
    return { badge, title: formatTransferTitle(input.transfer) };
  }
  if (!active || !input.inRoomView) return null;
  const badge: RoomBadgeState = input.connected
    ? 'connected'
    : input.connecting
      ? 'connecting'
      : 'problem';
  const dot = badge === 'connected' ? '●' : badge === 'connecting' ? '◐' : '○';
  const who = input.partnerName ? ` — ${input.partnerName}` : '';
  const unread = input.unread > 0 ? ` (${input.unread})` : '';
  const stateWord = badge === 'connected'
    ? 'Connected'
    : badge === 'connecting'
      ? 'Connecting…'
      : 'Disconnected';
  return { badge, title: `${dot} ${stateWord}${unread}${who} · ShareTexts` };
}

/** Mount/unmount of the room UI. Badge work happens only while mounted. */
export function setRoomBadgeActive(on: boolean): void {
  active = on;
}

/** Test/diagnostic hook: force-clear cached bitmaps (e.g. HMR). */
export function resetRoomBadgeCache(): void {
  badgeCache.clear();
  drawPromise = null;
  lastApplied = null;
}
