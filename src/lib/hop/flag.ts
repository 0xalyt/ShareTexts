/**
 * The part of Hop the entry chunk may read: a few bytes of localStorage that
 * say whether this browser has linked devices and what they are called.
 * Everything with crypto or IndexedDB in it stays in `hop.ts`, behind a lazy
 * import, so a visitor who never links a device downloads none of it.
 */
export const HOP_CACHE_KEY = 'sharetext.hop.v1';
export const HOP_EVENT = 'sharetext:hop';

export interface HopDevice {
  deviceId: string;
  /** What to show: the device's own name, numbered when another device shares it. */
  label: string;
  /** The name the device gave itself, kept so the numbering can be redone offline. */
  raw?: string;
}

export interface HopCache {
  circleId: string;
  /** The other devices in the circle; this one is never listed. */
  devices: HopDevice[];
  unread: number;
  /** The name this device last introduced itself with; a rename sends a fresh hello. */
  introducedAs?: string;
}

export function readHopCache(): HopCache | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(HOP_CACHE_KEY) || 'null') as HopCache | null;
    return parsed && typeof parsed.circleId === 'string' && Array.isArray(parsed.devices) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeHopCache(cache: HopCache | null): void {
  try {
    if (cache) localStorage.setItem(HOP_CACHE_KEY, JSON.stringify(cache));
    else localStorage.removeItem(HOP_CACHE_KEY);
  } catch {
    // Private mode: the row falls back to its unlinked wording.
  }
  window.dispatchEvent(new Event(HOP_EVENT));
}

export type HopLink = { circleId: string; joinSecret: string } & (
  | { version: 1; point: string }
  | { version: 3; dh: string; sign: string }
);

const LINK_RE = /#hop=([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{80,130})$/i;
const HYBRID_LINK_RE = /#hop=v3\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/i;

/** Accepts a full URL (a scanned QR) or a bare fragment. */
export function parseHopLink(text: string): HopLink | null {
  const trimmed = text.trim();
  const hybrid = trimmed.match(HYBRID_LINK_RE);
  if (hybrid) return { version: 3, circleId: hybrid[1].toLowerCase(), joinSecret: hybrid[2], dh: hybrid[3], sign: hybrid[4] };
  const m = trimmed.match(LINK_RE);
  return m ? { version: 1, circleId: m[1].toLowerCase(), joinSecret: m[2], point: m[3] } : null;
}

/** Text handed over by the OS share sheet (manifest `share_target`). */
export function readSharedText(search: string): string | null {
  const q = new URLSearchParams(search);
  const parts = [...new Set([q.get('share_title'), q.get('share_text'), q.get('share_url')]
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p)))];
  // Android apps routinely repeat the URL inside the text.
  const unique = parts.filter((p, i) => !parts.some((other, j) => j !== i && other.includes(p) && other !== p));
  return unique.length ? unique.join('\n') : null;
}

/* ── "keep these devices linked", offered inside a live room ───────────── */

/** Fired with the offered link (a string) when the paired device sends one. */
export const HOP_OFFER_EVENT = 'sharetext:hop-offer';

let roomSender: ((link: string) => boolean) | null = null;

/** The session engine registers how to reach the device in the current room. */
export function setRoomHopSender(fn: ((link: string) => boolean) | null): void {
  roomSender = fn;
}

/** Send a Hop link to the paired device. False when no room link is open. */
export function sendHopOverRoom(link: string): boolean {
  return roomSender ? roomSender(link) : false;
}

/** Ask the app shell to open My devices: to join `link`, or to offer one over the room. */
export const HOP_OPEN_EVENT = 'sharetext:hop-open';
export interface HopOpenDetail {
  link?: string;
  overRoom?: boolean;
}
export function openHopFromRoom(detail: HopOpenDetail): void {
  window.dispatchEvent(new CustomEvent<HopOpenDetail>(HOP_OPEN_EVENT, { detail }));
}

const OFFER_SNOOZE_KEY = 'sharetext.hop.offerSnoozedAt';
const OFFER_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

/** "Not now" is an answer: the offer stays away for a month. */
export function hopOfferSnoozed(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(OFFER_SNOOZE_KEY) || 0) < OFFER_SNOOZE_MS;
  } catch {
    return true;
  }
}
export function snoozeHopOffer(): void {
  try { localStorage.setItem(OFFER_SNOOZE_KEY, String(Date.now())); } catch { /* asked again next time */ }
}
