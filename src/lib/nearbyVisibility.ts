/**
 * Nearby visibility — discovery stays on while ShareTexts is open, until the
 * person turns it off.
 *
 * The owner decision (2026-12-27) is that Nearby and auto-connect start on
 * for every device, including new users, and stay on until that browser
 * explicitly turns Nearby off. Turning it off is remembered durably in
 * localStorage; turning it back on clears that choice. While Off this device
 * never announces and, because discovery is reciprocal, it neither appears
 * nor receives rows.
 *
 * This module is deliberately free of the presence transport: the landing
 * shell needs the same storage truth without paying for discovery machinery
 * in the first-load bundle.
 */
export const PRESENCE_DEVICE_ID_KEY = 'sharetext.deviceId.v1';
const VISIBLE_UNTIL_KEY = 'sharetext.presenceVisibleUntil.v1';
const PRESENCE_OPT_OUT_KEY = 'sharetext.presenceOptOut.v1';
const AUTO_VISIBILITY_SESSION_KEY = 'sharetext.presenceAutoStarted.v1';

/** Kept so older gates and call sites can still name the former window.
 *  Visibility no longer expires on its own. */
export const NEARBY_VISIBLE_MS = 10 * 60_000;

export function isPresenceOptedOut(): boolean {
  try { return localStorage.getItem(PRESENCE_OPT_OUT_KEY) === '1'; } catch { return false; }
}

/** 0 when this device is Off. A visible device has no automatic end time. */
export function visibleUntil(): number {
  return isPresenceVisible() ? Number.MAX_SAFE_INTEGER : 0;
}

export function isPresenceVisible(): boolean {
  return !isPresenceOptedOut();
}

/** Turn visibility on and return a sentinel deadline the UI no longer counts down. */
export function startVisibleFor(_ms: number = NEARBY_VISIBLE_MS): number {
  try { localStorage.removeItem(PRESENCE_OPT_OUT_KEY); } catch { /* private mode */ }
  try {
    sessionStorage.setItem(AUTO_VISIBILITY_SESSION_KEY, '1');
    sessionStorage.removeItem(VISIBLE_UNTIL_KEY);
  } catch { /* private mode */ }
  return visibleUntil();
}

/** Fresh visits are already visible unless Nearby was turned off. Returns
 *  true only when this call actually opened visibility. */
export function ensureAutomaticVisibility(_ms: number = NEARBY_VISIBLE_MS): boolean {
  if (isPresenceVisible() || isPresenceOptedOut()) return false;
  startVisibleFor();
  return isPresenceVisible();
}

/** Pre-start read of the same automatic-visibility decision. The landing uses
 *  it to reserve the right card height before the Nearby portal exists; it
 *  never starts discovery itself. */
export function expectsPresenceVisibleOnLanding(): boolean {
  return isPresenceVisible();
}

export function stopVisible(): void {
  try { localStorage.setItem(PRESENCE_OPT_OUT_KEY, '1'); } catch { /* private mode */ }
  try {
    sessionStorage.removeItem(VISIBLE_UNTIL_KEY);
    // A new visibility session is a new presence participant: dropping the
    // device id here is what rotates the token other devices see.
    sessionStorage.removeItem(PRESENCE_DEVICE_ID_KEY);
  } catch { /* private mode */ }
}

/** Kept for the card's existing call sites; "hidden" is simply "not visible". */
export function isPresenceHidden(): boolean {
  return !isPresenceVisible();
}

export function setPresenceHidden(hidden: boolean): void {
  if (hidden) stopVisible();
  else startVisibleFor();
  // The home control and Settings operate the same mounted discovery engine.
  // A storage event does not fire in the tab that wrote the preference.
  window.dispatchEvent(new Event('sharetext:nearby-visibility'));
}
