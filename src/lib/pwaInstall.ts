/**
 * Install help — offered, never pushed.
 *
 * The app exists to help people move a file; installing it is a convenience
 * for them, not a metric for us. So the offer obeys three rules:
 *
 *   1. EARN IT. It only appears after two items have actually arrived —
 *      never after merely opening a room or returning to the site.
 *      The caller also delays the first paint of
 *      the card; this file only answers "would it be reasonable?".
 *   2. BE HONEST ABOUT WHAT IT DOES. On Chromium we can hand the real
 *      beforeinstallprompt event to a real button. Where that event does not
 *      exist, only iOS Safari gets its known manual path. Other browsers
 *      never see a button that cannot work.
 *   3. TAKE NO FOR AN ANSWER. Every dismissal silences it permanently.
 *      Already-installed and standalone windows never see it at all.
 */

import { completedItemCount } from './completedItems';

const SEEN_KEY = 'sharetext.visits.v1';
const MUTE_KEY = 'sharetext.install.mute.v1';
export const INSTALL_STATE_EVENT = 'sharetext:install-state';

type BipEvent = Event & { prompt: () => Promise<void>; userChoice?: Promise<{ outcome: string }> };

let deferred: BipEvent | null = null;
let capturing = false;
let muted = false;

function notifyInstallState() {
  window.dispatchEvent(new Event(INSTALL_STATE_EVENT));
}

export function initInstallCapture() {
  if (typeof window === 'undefined') return;
  if (capturing) return;
  capturing = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    // Chromium's own mini-infobar is the pushy version of this: suppress it
    // and keep the event for a button the user actually pressed.
    e.preventDefault();
    deferred = e as BipEvent;
    // Tell the UI an install is genuinely available *now*: the event can
    // arrive long after mount, and a footer entry that only appears on the
    // next render is one nobody finds.
    try { window.dispatchEvent(new CustomEvent('sharetext:installable')); } catch { /* non-DOM */ }
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    silenceInstall();
    try { window.dispatchEvent(new CustomEvent('sharetext:installed')); } catch { /* non-DOM */ }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === MUTE_KEY) notifyInstallState();
  });
  window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', notifyInstallState);
}

function readNum(key: string): number {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** Count this visit once per page load. */
export function noteVisit() {
  try {
    localStorage.setItem(SEEN_KEY, String(readNum(SEEN_KEY) + 1));
  } catch {
    /* not fatal */
  }
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
  } catch {
    /* no matchMedia */
  }
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** A real install prompt we can call on the user's behalf. */
export function hasInstallPrompt(): boolean {
  return deferred !== null;
}

/** Safari on iOS/iPadOS, not an embedded browser with a different menu. */
export function isManualInstallPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac; the touch point count gives it away.
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return ios && /Version\/[\d.]+.*Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}

export function isSnoozedOrMuted(): boolean {
  if (muted) return true;
  try {
    if (localStorage.getItem(MUTE_KEY) === 'never') return true;
    const at = Number(localStorage.getItem(MUTE_KEY));
    // Honor earlier "Not now" answers too; a refusal no longer expires.
    return Number.isFinite(at) && at > 0;
  } catch {
    return false;
  }
}

/**
 * The completed-item ledger is the authority; the legacy argument remains
 * compatible with the explicit install-help link.
 */
export function shouldOfferInstall(_used = false): boolean {
  if (typeof window === 'undefined') return false;
  if (isStandalone()) return false;
  if (isSnoozedOrMuted()) return false;
  if (!hasInstallPrompt() && !isManualInstallPlatform()) return false;
  return completedItemCount() >= 2;
}

export function silenceInstall(_forever = true) {
  muted = true;
  try {
    localStorage.setItem(MUTE_KEY, 'never');
  } catch {
    /* not fatal */
  }
  notifyInstallState();
}

/** Fire the browser's own prompt. Returns whether it was shown. */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const event = deferred;
  deferred = null;
  notifyInstallState();
  try {
    await event.prompt();
    await event.userChoice;
    // Whatever they chose, they have now answered: do not ask again.
    silenceInstall();
    return true;
  } catch {
    return false;
  }
}
