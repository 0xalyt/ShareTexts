/**
 * Recent & trusted devices — the client-side memory that turns ShareTexts
 * from a disposable webpage into a personal device bridge.
 *
 * Two cooperating stores, both localStorage, both privacy-minimal:
 *
 *  · RECENTS — every device you've actually paired with: name + when.
 *    Powers the "Recent devices" section (name, "last connected 2 min ago")
 *    and re-inviting someone you've used before. Rows carry the presence
 *    token seen at pairing time for display continuity, while paired public
 *    keys — never tokens — decide later device recognition.
 *
 *  · TRUST — a manually confirmed pairing exchanges device public keys.
 *    Rotating presence tags can recognize those keys later, while fresh
 *    signed proofs decide whether Auto Connect may skip the confirmation.
 *    Presence tokens remain only addresses; they are never the trust root.
 *
 * Presence tokens and trust keys are local to this browser's saved pairings.
 * There is no account or server sync; clearing site data erases the memory.
 */

import type { DeviceKind } from './deviceProfile';

const RECENTS_KEY = 'sharetext.recentDevices.v1';
const MAX_RECENTS = 8;
const RECENT_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days of memory

export interface RecentDevice {
  /** Presence token at pairing time (rotates with the worker). */
  token: string;
  name: string;
  lastConnectedAt: number;
  pairedAt: number;
  /** Device ECDSA public key exchanged after a successful pairing. */
  trustKey?: string;
  kind?: DeviceKind;
  model?: string;
}

function readAll(): RecentDevice[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const now = Date.now();
    return arr
      .filter((d): d is RecentDevice =>
        d && typeof d === 'object' &&
        typeof d.token === 'string' && d.token.length > 0 &&
        typeof d.name === 'string' && d.name.length > 0 &&
        typeof d.pairedAt === 'number' && typeof d.lastConnectedAt === 'number')
      .filter(d => now - d.lastConnectedAt < RECENT_TTL_MS)
      .sort((a, b) => b.lastConnectedAt - a.lastConnectedAt);
  } catch {
    return [];
  }
}

function writeAll(list: RecentDevice[]): void {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, MAX_RECENTS)));
    // Same-tab listeners (the nearby UI) refresh on this; storage events
    // cover other tabs of the same origin for free.
    try { window.dispatchEvent(new CustomEvent('sharetext:recents')); } catch { /* non-DOM */ }
  } catch { /* private mode — memory simply doesn't persist */ }
}

export interface RecentDeviceMeta {
  kind?: DeviceKind;
  model?: string;
}

/** Record a successful pairing (or re-connect) with a nearby device. */
export function recordRecentDevice(
  token: string,
  name: string,
  trustKey?: string,
  meta?: RecentDeviceMeta,
): void {
  if (!token || !name) return;
  const list = readAll();
  const now = Date.now();
  const validKey = typeof trustKey === 'string' && /^[A-Za-z0-9_-]{80,160}$/.test(trustKey) ? trustKey : undefined;
  const kind = meta?.kind;
  const model = typeof meta?.model === 'string' ? meta.model.trim().slice(0, 80) : undefined;
  // A key match is identity continuity across rotating presence tokens. An
  // exact current token may re-anchor a replacement key after the person
  // manually confirms recovery; display names alone are never identity and
  // must not erase another remembered key.
  const existing = validKey
    ? list.find(d => d.trustKey === validKey) ?? list.find(d => d.token === token)
    : list.find(d => d.token === token);
  if (existing) {
    existing.lastConnectedAt = now;
    existing.token = token;
    existing.name = name;
    if (validKey) existing.trustKey = validKey;
    if (kind) existing.kind = kind;
    if (model) existing.model = model;
  } else {
    list.unshift({
      token,
      name,
      lastConnectedAt: now,
      pairedAt: now,
      ...(validKey ? { trustKey: validKey } : {}),
      ...(kind ? { kind } : {}),
      ...(model ? { model } : {}),
    });
  }
  writeAll(list.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt));
}

/** All remembered devices, newest connection first. */
export function getRecentDevices(): RecentDevice[] {
  return readAll();
}

/** Forget one device (row-level ✕). */
export function forgetRecentDevice(token: string): void {
  writeAll(readAll().filter(d => d.token !== token));
}

/** Relative "last connected" label value: minutes or hours or a day count. */
export function lastSeenParts(ts: number): { unit: 'now' | 'min' | 'hour' | 'day'; n: number } {
  const delta = Date.now() - ts;
  if (delta < 90_000) return { unit: 'now', n: 0 };
  const min = Math.round(delta / 60_000);
  if (min < 60) return { unit: 'min', n: min };
  const hours = Math.round(min / 60);
  if (hours < 24) return { unit: 'hour', n: hours };
  const days = Math.max(1, Math.round(hours / 24));
  return { unit: 'day', n: days };
}

/* ------------------------------------------------------------------ */
/*  Lifetime device stats — this device's own transfer history.        */
/*                                                                     */
/*  The server counts global rooms; this counts YOUR device's real     */
/*  activity: connections made, distinct partners met, bytes moved.    */
/*  localStorage is the right home: it's per-device by definition,     */
/*  survives refreshes/restarts like the session credentials do, and   */
/*  dies with site data like every other memory here — no account,     */
/*  no tracking.                                                       */
/* ------------------------------------------------------------------ */

const STATS_KEY = 'sharetext.deviceStats.v1';

export interface DeviceStats {
  /** Two-device connections completed from this device (creator OR joiner). */
  connections: number;
  /** Distinct partner device names ever paired with. */
  partners: number;
  /** Total completed transfer bytes in both directions. */
  bytes: number;
  updatedAt: number;
}

function readStats(): DeviceStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p === 'object' &&
        typeof p.connections === 'number' && typeof p.partners === 'number' && typeof p.bytes === 'number') {
        return { connections: p.connections, partners: p.partners, bytes: p.bytes, updatedAt: p.updatedAt ?? 0 };
      }
    }
  } catch { /* private mode / corrupt — start clean */ }
  return { connections: 0, partners: 0, bytes: 0, updatedAt: 0 };
}

function writeStats(s: DeviceStats): void {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* private mode */ }
  try { window.dispatchEvent(new CustomEvent('sharetext:stats')); } catch { /* non-DOM */ }
}

export function getDeviceStats(): DeviceStats {
  return readStats();
}

/** Called once per room when the peer link first opens (channel open).
 *  The partner's name is NOT known yet (the hello handshake arrives right
 *  after) — use recordPartnerSeen for that. */
export function recordConnection(): void {
  const s = readStats();
  s.connections += 1;
  s.updatedAt = Date.now();
  writeStats(s);
}

/** Called when the peer's hello (its real display name) arrives. Feeds the
 *  distinct-partner count — capped memory, names only, same privacy
 *  contract as the recents list. Safe to call repeatedly: duplicates are
 *  the point (same device re-connecting must not grow the count). */
export function recordPartnerSeen(partnerName: string | null | undefined): void {
  if (!partnerName) return;
  let names: string[] = [];
  try {
    const seenRaw = localStorage.getItem('sharetext.partnerNames.v1');
    const parsed = seenRaw ? JSON.parse(seenRaw) : [];
    if (Array.isArray(parsed)) names = parsed.filter((n): n is string => typeof n === 'string');
  } catch { /* corrupt — rebuild */ }
  if (!names.includes(partnerName)) {
    names.push(partnerName);
    try { localStorage.setItem('sharetext.partnerNames.v1', JSON.stringify(names.slice(-32))); } catch { /* private mode */ }
  }
  const s = readStats();
  s.partners = names.length;
  s.updatedAt = Date.now();
  writeStats(s);
}

/** Called when a transfer completes (either direction) with its byte size. */
export function recordTransferBytes(size: number): void {
  if (!Number.isFinite(size) || size <= 0) return;
  const s = readStats();
  s.bytes += size;
  s.updatedAt = Date.now();
  writeStats(s);
}
