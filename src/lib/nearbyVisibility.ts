/**
 * Nearby visibility — PairDrop/AirDrop-style discovery while ShareTexts is
 * open, bounded to ten minutes instead of left on forever.
 *
 * The window is stored as an ABSOLUTE DEADLINE in sessionStorage, never as a
 * countdown: phone browsers freeze timers when the tab is backgrounded, so a
 * window kept in an interval would say "4 minutes left" hours later. The
 * deadline also survives a reload of that tab, which is what "for 10 minutes"
 * has to mean to be true.
 *
 * Automatic visibility is deliberately one window per fresh tab session. It
 * does not restart after expiring in the same tab. Turning Nearby off is the
 * explicit privacy choice and is remembered durably in localStorage; turning
 * it back on clears that choice. While Off this device never announces and,
 * because discovery is reciprocal, it neither appears nor receives rows.
 *
 * This module is deliberately free of the presence transport: the landing
 * shell needs the same storage truth without paying for discovery machinery
 * in the first-load bundle.
 */
export const PRESENCE_DEVICE_ID_KEY = 'sharetext.deviceId.v1';
const VISIBLE_UNTIL_KEY = 'sharetext.presenceVisibleUntil.v1';
const PRESENCE_OPT_OUT_KEY = 'sharetext.presenceOptOut.v1';
const AUTO_VISIBILITY_SESSION_KEY = 'sharetext.presenceAutoStarted.v1';

/** The visibility window. Ten minutes is the owner decision (OD-7). */
export const NEARBY_VISIBLE_MS = 10 * 60_000;

function readDeadline(): number {
  try {
    const raw = sessionStorage.getItem(VISIBLE_UNTIL_KEY);
    const until = raw ? Number(raw) : 0;
    return Number.isFinite(until) && until > 0 ? until : 0;
  } catch { return 0; }
}

export function isPresenceOptedOut(): boolean {
  try { return localStorage.getItem(PRESENCE_OPT_OUT_KEY) === '1'; } catch { return false; }
}

/** Epoch ms when visibility ends, or 0 when this device is Off. */
export function visibleUntil(): number {
  if (isPresenceOptedOut()) return 0;
  const until = readDeadline();
  if (until && until <= Date.now()) {
    // Expired while the tab was asleep: clean up so the UI cannot show a
    // negative countdown after a reload. Expiry ends the presence session too;
    // otherwise every later 10-minute window in this tab would reuse the same
    // server token even though the product presents them as separate sessions.
    try {
      sessionStorage.removeItem(VISIBLE_UNTIL_KEY);
      sessionStorage.removeItem(PRESENCE_DEVICE_ID_KEY);
    } catch { /* private mode */ }
    return 0;
  }
  return until;
}

export function isPresenceVisible(): boolean {
  return visibleUntil() > 0;
}

/** Turn visibility on for `ms` (default 10 minutes) and return the deadline.
 *  Any explicit visibility window consumes this tab's automatic window too:
 *  expiry must end sharing, not quietly open a fresh one behind the user. */
export function startVisibleFor(ms: number = NEARBY_VISIBLE_MS): number {
  const until = Date.now() + ms;
  try { localStorage.removeItem(PRESENCE_OPT_OUT_KEY); } catch { /* private mode */ }
  try {
    sessionStorage.setItem(AUTO_VISIBILITY_SESSION_KEY, '1');
    sessionStorage.setItem(VISIBLE_UNTIL_KEY, String(until));
  } catch { /* private mode */ }
  return until;
}

/** Start the once-per-fresh-visit automatic window. Returns true only when
 *  this call actually opened visibility. */
export function ensureAutomaticVisibility(ms: number = NEARBY_VISIBLE_MS): boolean {
  if (isPresenceVisible() || isPresenceOptedOut()) return false;
  try {
    if (sessionStorage.getItem(AUTO_VISIBILITY_SESSION_KEY) === '1') return false;
  } catch { return false; }
  startVisibleFor(ms);
  return isPresenceVisible();
}

/** Pre-start read of the same automatic-visibility decision. The landing uses
 *  it to reserve the right card height before the Nearby portal exists; it
 *  never starts the window itself. */
export function expectsPresenceVisibleOnLanding(): boolean {
  if (isPresenceVisible()) return true;
  if (isPresenceOptedOut()) return false;
  try { return sessionStorage.getItem(AUTO_VISIBILITY_SESSION_KEY) !== '1'; } catch { return false; }
}

export function stopVisible(): void {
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
  if (hidden) {
    try { localStorage.setItem(PRESENCE_OPT_OUT_KEY, '1'); } catch { /* private mode */ }
    stopVisible();
  } else {
    startVisibleFor();
  }
  // The home control and Settings operate the same mounted discovery engine.
  // A storage event does not fire in the tab that wrote the preference.
  window.dispatchEvent(new Event('sharetext:nearby-visibility'));
}
