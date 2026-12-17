/**
 * iOS share activation — offered, never pushed.
 *
 * iOS has no Web Share Target: adding ShareTexts to the home screen does not
 * put it in the iOS share sheet. The honest path is a two-action Shortcut
 * (documented in docs/ios-share-activation-spec.md) that opens
 * sharetexts.online/#share=… — the fragment-carried ingest shipped in #235.
 *
 * The offer obeys the same three laws as the install nudge:
 *   1. EARN IT — only after an item has actually been sent or received on
 *      this device (the caller listens for COMPLETED_EVENT); never on first
 *      paint.
 *   2. BE HONEST — only iOS Safari ever sees it. Every other platform either
 *      has the real share target (Android) or no share-sheet path at all.
 *   3. TAKE NO FOR AN ANSWER — every dismissal is permanent.
 */

const MUTE_KEY = 'sharetext.ios-activation.mute.v1';
export const IOS_ACTIVATION_EVENT = 'sharetext:ios-activation-state';

/** iPhone or iPad running a browser — the only platform with a share-sheet
 *  Shortcut path and no native share-target. iPadOS 13+ masquerades as
 *  macOS, so the touch check catches it. */
export function isIosPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iphone|ipod/i.test(ua)) return true;
  if (/ipad/i.test(ua)) return true;
  // iPadOS desktop-mode masquerade: Macintosh UA with real multitouch.
  if (/macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1) return true;
  return false;
}

function isIosActivationMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
}

export function silenceIosActivation() {
  try { localStorage.setItem(MUTE_KEY, '1'); } catch { /* not fatal */ }
  try { window.dispatchEvent(new Event(IOS_ACTIVATION_EVENT)); } catch { /* non-DOM */ }
}

/** Would it be reasonable to offer the activation right now? The earned
 *  moment itself is the caller's business — this answers platform and
 *  permission only. */
export function shouldOfferIosActivation(): boolean {
  if (typeof window === 'undefined') return false;
  if (!isIosPlatform()) return false;
  if (isIosActivationMuted()) return false;
  // Already running installed-to-home-screen: the activation still matters
  // (the share sheet is a system surface, not the PWA), so standalone does
  // NOT mute the offer — unlike install, the job is not done.
  return true;
}

/** The URL pattern the shortcut must open. Documented verbatim in the guide
 *  so a user can copy it exactly — the braces mark where the encoded input
 *  variable goes. */
export const IOS_SHARE_URL_PREFIX = 'https://sharetexts.online/#share=';
