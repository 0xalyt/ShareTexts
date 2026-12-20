import { ChatMessage } from '../../types';
import { pruneReceivedFiles } from '../transferStoreLazy';
import { diag } from '../diag';
import { logError } from '../logRedaction';

/**
 * Persistence layer for session credentials, message snapshots and the
 * Stay Connected promise, with history-scoped cleanup of local receive bytes.
 * No React or networking.
 */

/**
 * Durability writes stay best-effort (a full disk must not crash the room),
 * but they are never invisible anymore: these records ARE the recovery
 * mechanism, so a swallowed failure turns the next refresh into a mystery.
 * Logged once per key per page session — the persist effect retries every
 * few hundred milliseconds while state changes, so an unlatched warning
 * would bury the console when quota runs out, and the first line already
 * carries everything support needs.
 */
const durabilityWarned = new Set<string>();
function warnDurabilityWrite(key: string, error: unknown) {
  if (durabilityWarned.has(key)) return;
  durabilityWarned.add(key);
  diag('session.persist_failed', false, `${key} — ${String((error as Error)?.message ?? error).slice(0, 80)}`);
  logError(`Could not persist session data (${key}) — a refresh may not restore this room`, error);
}

export const STORAGE_KEY = 'sharetext.session.v1';
export const DEVICE_NAME_KEY = 'sharetext.deviceName';

/** The navigation index can be stale when another tab saves a new room. */
export function storedRoomScopes(): string[] {
  const scopes = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? '';
      for (const base of [STORAGE_KEY, LAST_STAY_KEY]) {
        const scope = key === base ? 'default' : key.startsWith(`${base}:`) ? key.slice(base.length + 1) : '';
        if (/^[\w-]{1,64}$/.test(scope)) scopes.add(scope);
      }
    }
  } catch { /* unavailable storage */ }
  return [...scopes];
}

function scopedKey(key: string, scope = 'default') {
  return scope === 'default' ? key : `${key}:${scope}`;
}

export interface StoredSession {
  roomId: string;
  secret: string;
  isCreator: boolean;
  /** Anchors the 40s pairing-code window across refreshes. */
  createdAt?: number;
  deviceName?: string;
  partnerName?: string | null;
  /** Same-room display hints only; membership and availability come from the server/links. */
  peerLabels?: { id: string; name: string; platform: string }[];
  messages?: ChatMessage[];
  /** Room's Stay Connected state, persisted so a refresh restores the badge. */
  stayConnected?: boolean;
  /** Last moment this room was alive on this device (heartbeat or persist).
   *  The stale-visit gate reads it: a room that has been disconnected for
   *  hours must not drop a NEW visit straight into yesterday's chat. */
  lastActiveAt?: number;
}

/** How long a disconnected room may sit before a fresh visit treats it as
 *  stale. Far beyond the 60s reconnect grace and any plausible reload gap —
 *  a genuine refresh of a live room is seconds, never minutes — and far below
 *  "hours later", which is exactly the visit the gate exists for. */
export const STALE_ROOM_GRACE_MS = 10 * 60 * 1000;

/** True when the stored session is a stale re-entry: the room has been
 *  disconnected longer than any real reload takes. Records written before
 *  the heartbeat existed carry no timestamp and keep legacy behaviour once;
 *  the first persist after upgrade stamps them. */
export function storedRoomIsStale(s: StoredSession | null, now = Date.now()): boolean {
  if (!s?.roomId) return false;
  // Stay Connected is the explicit exception to the stale-visit gate: the
  // user already chose continuity, so a later visit resumes the room instead
  // of making them rediscover it behind a "pick up where you left off" card.
  // Server expiry still gives the final verdict when the resume is attempted.
  if (s.stayConnected) return false;
  if (typeof s.lastActiveAt !== 'number') return false;
  return now - s.lastActiveAt > STALE_ROOM_GRACE_MS;
}

/** Heartbeat write: stamp the stored session as alive RIGHT NOW without
 *  touching anything else. Read-modify-write in one synchronous turn so a
 *  concurrent persist effect can never lose the stamp or vice versa. */
export function touchStoredSessionActivity(scope = 'default') {
  try {
    const key = scopedKey(STORAGE_KEY, scope);
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.roomId !== 'string') return;
    parsed.lastActiveAt = Date.now();
    localStorage.setItem(key, JSON.stringify(parsed));
  } catch { /* best-effort — the next beat retries */ }
}

// Rooms are persistent: credentials + recent messages live in localStorage so
// a session can be rejoined even after the tab is closed.
export function loadStoredSession(scope = 'default'): StoredSession | null {
  try {
    const raw = localStorage.getItem(scopedKey(STORAGE_KEY, scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.roomId === 'string' && typeof parsed.secret === 'string') {
      return parsed;
    }
  } catch { /* ignore */ }
  return null;
}

/** True when the stored room had already reached its other device. */
export function storedRoomWasLinked(s: StoredSession | null): boolean {
  return Boolean(s?.roomId && (s.partnerName || (s.messages?.length ?? 0) > 0));
}

export function saveStoredSession(s: StoredSession | null, scope = 'default') {
  try {
    const previous = loadStoredSession(scope);
    const key = scopedKey(STORAGE_KEY, scope);
    if (s) localStorage.setItem(key, JSON.stringify(s));
    else localStorage.removeItem(key);
    if (previous?.roomId !== s?.roomId) removeUnreferencedReceivedFiles(previous?.roomId);
    if (s) {
      const stay = loadLastStayRoom(scope);
      const messages = [...(s.messages ?? []), ...(stay?.roomId === s.roomId ? stay.messages ?? [] : [])];
      void pruneReceivedFiles(s.roomId, messages.flatMap(m => m.attachment ? [m.attachment.id] : []));
    }
  } catch (e) { /* still best-effort — but never silent: this write IS the room's recovery mechanism */ warnDurabilityWrite(scopedKey(STORAGE_KEY, scope), e); }
}

// Stay Connected rooms survive normal disconnects: the credentials live in a
// separate key so a casual "session ended" clear never destroys the promise.
// A sanitized message snapshot rides along so re-entry restores the chat —
// resetSession deliberately clears the MAIN stored session, so this key is
// the only surviving copy of the room's history.
export const LAST_STAY_KEY = 'sharetext.lastStayRoom.v1';
export interface LastStayRoom {
  roomId: string;
  secret: string;
  isCreator?: boolean;
  messages?: ChatMessage[];
  partnerName?: string | null;
  peerLabels?: { id: string; name: string; platform: string }[];
  messageCount?: number;
  lastActiveAt?: number;
}
export function loadLastStayRoom(scope = 'default'): LastStayRoom | null {
  try {
    const raw = localStorage.getItem(scopedKey(LAST_STAY_KEY, scope));
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p.roomId === 'string' && typeof p.secret === 'string') return p;
    }
  } catch { /* ignore */ }
  return null;
}
export function saveLastStayRoom(v: LastStayRoom | null, scope = 'default') {
  try {
    const previous = loadLastStayRoom(scope);
    const key = scopedKey(LAST_STAY_KEY, scope);
    if (v) localStorage.setItem(key, JSON.stringify(v));
    else localStorage.removeItem(key);
    if (previous?.roomId !== v?.roomId) removeUnreferencedReceivedFiles(previous?.roomId);
  } catch (e) { /* still best-effort — but never silent: this key is the Stay Connected promise */ warnDurabilityWrite(scopedKey(LAST_STAY_KEY, scope), e); }
}

function removeUnreferencedReceivedFiles(roomId: string | undefined) {
  if (!roomId) return;
  // Every live room and Stay connected promise owns its receive bytes.
  // Closing one room must never prune a different room's local history.
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i) ?? '';
    if (![STORAGE_KEY, LAST_STAY_KEY].some(base => key === base || key.startsWith(`${base}:`))) continue;
    try { if (JSON.parse(localStorage.getItem(key) || 'null')?.roomId === roomId) return; } catch { /* malformed old record */ }
  }
  void pruneReceivedFiles(roomId);
}
/** Refresh ONLY the credential half of the last-stay record, preserving any
 *  message snapshot and metadata already saved for that room. */
export function saveLastStayCredentials(roomId: string, secret: string, scope = 'default') {
  const prev = loadLastStayRoom(scope);
  const same = prev?.roomId === roomId;
  saveLastStayRoom({
    ...(same ? prev : {}),
    roomId,
    secret,
    lastActiveAt: same && prev.lastActiveAt ? prev.lastActiveAt : Date.now(),
  }, scope);
}

/** Flush the full Stay Connected room snapshot synchronously so an immediate
 *  disconnect never loses messages or peer metadata queued behind a debounce. */
export function flushLastStaySnapshot(input: {
  roomId: string;
  secret: string;
  isCreator: boolean;
  partnerName?: string | null;
  peerLabels?: { id: string; name: string; platform: string }[];
  messages: ChatMessage[];
}, scope = 'default') {
  const sanitized = sanitizeStoredMessages(input.messages.slice(-100));
  saveLastStayRoom({
    roomId: input.roomId,
    secret: input.secret,
    isCreator: input.isCreator,
    partnerName: input.partnerName ?? null,
    peerLabels: input.peerLabels,
    messages: sanitized,
    messageCount: input.messages.length,
    lastActiveAt: Date.now(),
  }, scope);
}

/**
 * Blob object URLs die with the page — they are page-lifetime artifacts, so
 * they must NEVER be persisted. A restored session that keeps the old `blob:`
 * URL renders a broken preview (and logs REQFAIL) after every reload. Strip
 * the URL on the way out AND on the way in (for data stored before this fix),
 * and mark received files as 'restoring' until the local byte store is read.
 * Only a local miss needs a resend when the channel reopens.
 */
export function sanitizeStoredMessages(msgs: ChatMessage[] | undefined): ChatMessage[] {
  if (!msgs) return [];
  return msgs.map(m => {
    if (!m.attachment) return m;
    const a = { ...m.attachment };
    delete a.url;
    if (m.sender === 'partner' && a.status === 'complete') {
      a.status = 'restoring';
      a.progress = 0;
    }
    // 'requesting' is a pre-byte runtime state owned by the retrieve
    // machine's timers — none of which survive a reload. At rest the truth
    // is 'restoring': the bytes are not here and nothing is in flight.
    if (a.status === 'requesting') {
      a.status = 'restoring';
      a.progress = 0;
    }
    return { ...m, attachment: a };
  });
}

/* ------------------------------------------------------------------ */
/*  First-pairing celebration — once per room per browser.            */
/* ------------------------------------------------------------------ */

const CELEBRATED_KEY = 'sharetext.celebratedRooms.v1';
/** Rooms rarely accumulate — a generous cap keeps the record tiny. */
const CELEBRATED_CAP = 50;

function readCelebrated(): string[] {
  try {
    const raw = localStorage.getItem(CELEBRATED_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}

/**
 * True when this browser already played the first-pairing moment for the
 * room. The record lives in localStorage (not sessionStorage) because the
 * celebration is a per-room life event, not a per-tab one: a restored or
 * re-entered room must never replay it, whatever tab the return happens in.
 * Storage may be unavailable (private mode); a miss then degrades to a
 * replayed beat — never to a swallowed first one.
 */
export function wasRoomCelebrated(roomId: string): boolean {
  if (!roomId) return false;
  return readCelebrated().includes(roomId);
}

export function markRoomCelebrated(roomId: string): void {
  if (!roomId) return;
  try {
    const list = readCelebrated().filter(id => id !== roomId);
    list.push(roomId);
    localStorage.setItem(CELEBRATED_KEY, JSON.stringify(list.slice(-CELEBRATED_CAP)));
  } catch { /* storage unavailable — the beat may replay in this browser */ }
}
