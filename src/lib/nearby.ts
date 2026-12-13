import type { SignalingSocket } from './socket';
import { devLog } from './devlog';
import { diag } from './diag';
import { currentDeviceKind } from './deviceKind';
import { setNearbyPresenceActive } from './nearbyActivity';

/**
 * Nearby device presence — the client half of landing-page discovery.
 *
 * A device that is merely OPEN on ShareTexts (not seated in a room) can
 * announce itself so other nearby devices can offer a one-tap connect.
 * Everything here is EPHEMERAL and PRIVACY-MINIMAL:
 *
 *   · the device id is a random UUID kept in sessionStorage so the server
 *     can dedupe a reload of this tab — it never leaves the device except
 *     inside the announce, and the server replies with a rotating opaque
 *     token that is what other devices actually see;
 *   · no polling: one keepalive announce per 45s on the presence socket,
 *     immediate re-announce on reconnect (the socket.io transport multiplexes
 *     presence; the Cloudflare transport uses its small lobby socket);
 *   · discovery ≠ connection — this module never opens a room or WebRTC;
 *     selecting a device sends a server-relayed invitation which the other
 *     user must accept, and only then do the EXISTING create/join flows run.
 */

/** Random, opaque, tab-scoped device id. Reused across reloads of this tab
 *  only as a presence dedupe key on the server; it is not a tracking
 *  identifier (no server-side persistence, rotating tokens on the wire). */
const DEVICE_ID_KEY = 'sharetext.deviceId.v1';

/**
 * Nearby visibility — AirDrop's "Everyone for 10 minutes", with the honest
 * default of OFF for strangers.
 *
 * The window is stored as an ABSOLUTE DEADLINE in sessionStorage, never as a
 * countdown: phone browsers freeze timers when the tab is backgrounded, so a
 * window kept in an interval would say "4 minutes left" hours later. The
 * deadline also survives a reload of that tab, which is what "for 10 minutes"
 * has to mean to be true.
 *
 * While Off this device never announces — it can still SEE others and invite
 * them, it just cannot be found.
 */
const VISIBLE_UNTIL_KEY = 'sharetext.presenceVisibleUntil.v1';

/** The visibility window. Ten minutes is the owner decision (OD-7). */
export const NEARBY_VISIBLE_MS = 10 * 60_000;

function readDeadline(): number {
  try {
    const raw = sessionStorage.getItem(VISIBLE_UNTIL_KEY);
    const until = raw ? Number(raw) : 0;
    return Number.isFinite(until) && until > 0 ? until : 0;
  } catch { return 0; }
}

/** Epoch ms when visibility ends, or 0 when this device is Off. */
export function visibleUntil(): number {
  const until = readDeadline();
  if (until && until <= Date.now()) {
    // Expired while the tab was asleep: clean up so the UI cannot show a
    // negative countdown after a reload.
    try { sessionStorage.removeItem(VISIBLE_UNTIL_KEY); } catch { /* private mode */ }
    return 0;
  }
  return until;
}

export function isPresenceVisible(): boolean {
  return visibleUntil() > 0;
}

/** Turn visibility on for `ms` (default 10 minutes) and return the deadline. */
export function startVisibleFor(ms: number = NEARBY_VISIBLE_MS): number {
  const until = Date.now() + ms;
  try { sessionStorage.setItem(VISIBLE_UNTIL_KEY, String(until)); } catch { /* private mode */ }
  return until;
}

export function stopVisible(): void {
  try {
    sessionStorage.removeItem(VISIBLE_UNTIL_KEY);
    // A new visibility session is a new presence participant: dropping the
    // device id here is what rotates the token other devices see.
    sessionStorage.removeItem(DEVICE_ID_KEY);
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

export function getOrCreateDeviceId(): string {
  // sessionStorage, not localStorage: a device id identifies ONE presence
  // participant, and two tabs of the same browser are two participants. With
  // a localStorage id they both announced the same token, the server kept a
  // single lobby entry, and each tab filtered itself out — so "one device
  // detected" either never appeared or pointed at the tab you were looking
  // at. sessionStorage keeps the id stable across a reload of that tab while
  // giving every tab its own identity.
  try {
    const valid = (value: string | null) =>
      !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
    const existing = sessionStorage.getItem(DEVICE_ID_KEY);
    if (valid(existing)) return existing as string;
    // One-release migration from the original localStorage id. Move it into
    // this tab's session and delete the persistent copy: otherwise
    // stopVisible() would remove the session key while the old localStorage
    // key silently resurrected the same token forever, defeating rotation.
    const legacy = localStorage.getItem(DEVICE_ID_KEY);
    if (valid(legacy)) {
      try { sessionStorage.setItem(DEVICE_ID_KEY, legacy as string); } catch { /* private mode */ }
      try { localStorage.removeItem(DEVICE_ID_KEY); } catch { /* private mode */ }
      return legacy as string;
    }
    try { localStorage.removeItem(DEVICE_ID_KEY); } catch { /* private mode */ }
    const fresh = crypto.randomUUID();
    try { sessionStorage.setItem(DEVICE_ID_KEY, fresh); } catch { /* private mode */ }
    return fresh;
  } catch {
    return crypto.randomUUID(); // private mode: a per-load id still works
  }
}

/** What the UI is allowed to know about a nearby device. `id` is the server's
 *  rotating token — opaque, untraceable, per-process. `kind` and `browser`
 *  come from the announce payload; they are DISPLAY hints only (never used
 *  for pairing identity) and are validated on both server hops. */
export interface NearbyDevice {
  id: string;
  name: string;
  /** Coarse device kind: drives the tile glyph. */
  kind: 'phone' | 'tablet' | 'desktop';
  /** Short browser label for the overlay ("Chrome", "Safari", "Firefox"…). */
  browser: string;
  /** Exact model when the platform exposes one (Android builds); otherwise
   *  empty — the UI renders platform art and never invents a model. */
  model?: string;
}

const TOKEN_RE = /^[0-9a-f]{32}$/;
const INVITE_NONCE_RE = /^[0-9a-f]{32}$/;
const NAME_MAX = 32;
const BROWSER_MAX = 20;
const MODEL_MAX = 40;
const MAX_DEVICES = 24;

const KINDS = new Set(['phone', 'tablet', 'desktop']);

/** Short browser label from the user agent — display hint only. */
export function detectBrowser(ua: string): string {
  // First match wins; each branch already produces the display label.
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/CriOS\//.test(ua)) return 'Chrome';
  if (/FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return '';
}

/**
 * Exact device MODEL where the web platform exposes one — display hint only.
 * Android build UAs carry the real model ("SM-S918B", "Pixel 7", "CPH2451");
 * iOS ships none (Apple strips it), and desktop UAs never had one. Honest
 * rule: empty string means "the web cannot know" — the UI falls back to
 * platform art instead of pretending.
 */
export function detectDeviceModel(ua: string): string {
  if (!/Android/i.test(ua)) return '';
  // "…; Android 13; SM-S918B Build/TP1A…" → "SM-S918B" (newer UAs append Build)
  // "…; Android 13; SM-S918B)" → "SM-S918B" (older form ends the UA)
  const m = ua.match(/Android[^;)]*;\s*([^;)]+?)\s+Build\//i)
    || ua.match(/Android[^;)]*;\s*([^;)]+?)\)(?:\s|$)/);
  let model = (m?.[1] ?? '').trim();
  // WebView markers and generic placeholders are not models ("wv", "K").
  if (!model || /^(wv|k)$/i.test(model)) return '';
  model = model.replace(/[\x00-\x1F\x7F<>]/g, '').slice(0, 40);
  return model.length >= 2 ? model : '';
}

/** Server → UI validation. Strips control characters, caps lengths, drops
 *  malformed entries. Device names render as React text (never HTML), so this
 *  is defense-in-depth against XSS-by-name, not the only line. */
export function parsePresenceList(payload: unknown): NearbyDevice[] {
  const raw = (payload as { devices?: unknown } | null)?.devices;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: NearbyDevice[] = [];
  for (const item of raw.slice(0, MAX_DEVICES)) {
    if (!item || typeof item !== 'object') continue;
    const id = (item as { id?: unknown }).id;
    const name = (item as { name?: unknown }).name;
    if (typeof id !== 'string' || !TOKEN_RE.test(id) || seen.has(id)) continue;
    if (typeof name !== 'string') continue;
    const clean = name.replace(/[\x00-\x1F\x7F]/g, '').trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
    if (!clean) continue;
    const kindRaw = (item as { kind?: unknown }).kind;
    const browserRaw = (item as { browser?: unknown }).browser;
    const kind = typeof kindRaw === 'string' && KINDS.has(kindRaw) ? (kindRaw as NearbyDevice['kind']) : 'desktop';
    const browser = typeof browserRaw === 'string'
      ? browserRaw.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, BROWSER_MAX)
      : '';
    const modelRaw = (item as { model?: unknown }).model;
    const model = typeof modelRaw === 'string'
      ? modelRaw.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, MODEL_MAX)
      : '';
    seen.add(id);
    out.push({ id, name: clean, kind, browser, model: model || undefined });
  }
  return out;
}

const ANNOUNCE_INTERVAL_MS = 45_000; // comfortably inside the server's 90s TTL
const ACK_TIMEOUT_MS = 8000;
// The lobby transport's own worst-case unreachable answer is 9s (5s open +
// 4s request). Give a definite server answer one second more than that before
// treating the outcome as unknowable; accepting creates a room, so a late
// refusal must not be ignored merely because it was slow.
const INVITE_ANSWER_ACK_TIMEOUT_MS = 10_000;
// When the acknowledgement carries no server window, the peer may still be
// the previous 60s signaling protocol. Five seconds past that record is long
// enough that a valid answer can never race the sender's recovery, finite
// enough that a frozen receiver cannot leave the sender waiting forever.
const LEGACY_INVITE_RESULT_TIMEOUT_MS = 65_000;

type ChangeListener = (devices: NearbyDevice[], selfToken: string | null) => void;
export interface IncomingInvitation { from: string; name: string; kind: NearbyDevice['kind']; browser: string; model?: string; nonce: string; expiresAt: number }
export interface InviteResult { accepted: boolean; deviceToken: string; roomId?: string; secret?: string; reason?: 'timeout' | 'unavailable' }
type InvitationListener = (inv: IncomingInvitation) => void;
type InviteResultListener = (r: InviteResult) => void;

export class NearbyPresence {
  private socket: SignalingSocket | null = null;
  private name = '';
  private selfToken: string | null = null;
  private lastSelfToken: string | null = null;
  /** List broadcast that arrived before our announce ack (server broadcasts
   *  the newcomer immediately — before the ack can set selfToken). Held here
   *  and re-filtered the moment the token lands, so our own row can never
   *  render. */
  private pendingList: NearbyDevice[] | null = null;
  private devices: NearbyDevice[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<ChangeListener>();
  private invitationListeners = new Set<InvitationListener>();
  private resultListeners = new Set<InviteResultListener>();
  // Outstanding invitations THIS device sent, keyed by target token — the
  // worker-issued nonce is the only proof a result belongs to an invitation
  // we actually made. Results that match nothing pending are forged or
  // replayed and never reach the UI.
  private pendingInvites = new Map<string, { nonce: string; timer: ReturnType<typeof setTimeout> }>();
  private unsupported = false; // transport rejected presence events (Cloudflare)
  private announcedOnce = false;

  /** True while this device is in the presence pool (landing, announcing). */
  isActive(): boolean {
    return this.socket !== null && !this.unsupported;
  }

  /** Register on the shared signaling socket. Only the LANDING state should
   *  call this — a seated device withdraws instead (see `stop`). */
  attach(socket: SignalingSocket, name: string): void {
    // React development strict mode runs cleanup and the identical effect back
    // to back. Treat that as one continuous attachment: cancelling the pending
    // withdrawal avoids the announce → withdraw → announce flap that would
    // otherwise duplicate presence work on every reload in development.
    if (this.socket === socket && this.pendingStop && this.pendingStop.socket === socket && this.pendingStop.name === name) {
      const visibilityChanged = this.pendingStop.visible !== isPresenceVisible();
      clearTimeout(this.pendingStop.timer);
      this.pendingStop = null;
      // A dependency-driven effect cycle (the visibility switch) has the same
      // socket+name as a strict remount, but it is a real transition. Replay
      // the control frame for the NEW state; an unchanged strict remount does
      // nothing and therefore cannot flap presence.
      if (visibilityChanged) void this.announce();
      return;
    }
    if (this.pendingStop) this.finishPendingStop();
    if (this.socket === socket && this.name === name) return;
    this.detach();
    this.socket = socket;
    setNearbyPresenceActive(true);
    this.name = name;
    socket.on('presence_list', this.onList);
    socket.on('presence_invitation', this.handleIncoming);
    socket.on('presence_invite_result', this.handleResult);
    socket.on('disconnect', this.onDown);
    socket.on('connect', this.onUp);
    if (socket.connected) void this.announce();
    // Foreground re-announce: mobile OSes silently kill background sockets,
    // so a tab returned to the foreground may have a DEAD lobby socket while
    // this.device sits on the landing page looking "present" only to itself.
    // Without this, the device isn't discoverable/invitable until the next
    // 45s keepalive — the "auto-connect doesn't work when I come back" bug.
    if (typeof document !== 'undefined' && !this.visHandler) {
      this.visHandler = () => {
        if (document.visibilityState !== 'visible') return;
        if (!this.socket || this.unsupported) return;
        void this.announce();
      };
      document.addEventListener('visibilitychange', this.visHandler);
    }
  }

  /** Leave the pool (state moved into a room / component unmounted). The
   *  withdrawal is held for a beat so an immediate same-socket re-attach (a
   *  strict-mode effect remount, or a landing-state flicker) does not turn one
   *  continuous presence into withdraw/announce noise. A real room transition
   *  still withdraws promptly — 80ms is invisible next to socket latency. */
  stop(socket: SignalingSocket): void {
    // Repeated cleanup is idempotent: once a withdrawal has detached the
    // engine there is no second withdrawal to schedule, and scheduling one
    // anyway would poison the immediate re-attach when a room closes.
    if (!this.socket && !this.pendingStop) return;
    if (this.pendingStop) {
      if (this.pendingStop.socket === socket && this.pendingStop.name === this.name) {
        clearTimeout(this.pendingStop.timer);
        this.pendingStop.timer = setTimeout(() => this.finishPendingStop(), 80);
        return;
      }
      this.finishPendingStop();
    }
    this.pendingStop = {
      socket,
      name: this.name,
      visible: this.controlVisibility ?? isPresenceVisible(),
      timer: setTimeout(() => this.finishPendingStop(), 80),
    };
  }

  private pendingStop: { socket: SignalingSocket; name: string; visible: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  private finishPendingStop(): void {
    const pending = this.pendingStop;
    this.pendingStop = null;
    if (!pending) return;
    this.clearTimer();
    if (this.expiryTimer) { clearTimeout(this.expiryTimer); this.expiryTimer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    try { pending.socket.emit('presence_withdraw'); } catch { /* best effort */ }
    this.detach();
    this.devices = [];
    this.selfToken = null;
    this.emit();
  }

  subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    fn(this.devices, this.selfToken);
    return () => this.listeners.delete(fn);
  }

  /** Incoming invitation from another nearby device (validated). */
  onInvitation(fn: InvitationListener): () => void {
    this.invitationListeners.add(fn);
    return () => this.invitationListeners.delete(fn);
  }

  /** Delivery receipt for OUR invitation: accepted (with room credentials)
   *  or declined/gone. */
  onInviteResult(fn: InviteResultListener): () => void {
    this.resultListeners.add(fn);
    return () => this.resultListeners.delete(fn);
  }

  /** Server-relayed invitation to the selected device. Delivery starts a
   *  finite answer window: without it a frozen receiver left the sender's UI
   *  waiting forever. The server-advertised window gets a five-second
   *  recovery margin; absent metadata stays conservative for older signaling. */
  invite(deviceToken: string, resultTimeoutMs?: number): Promise<boolean> {
    return new Promise((resolve) => {
      const start = async () => {
        // Presence broadcasts can reach an observer before its own announce
        // ack. A fast tap in that window must wait for the ordered announce:
        // the server only knows this device once that frame has landed, so an
        // immediate invite would fail with a meaningless Not present.
        if (!this.selfToken && isPresenceVisible()) await this.announce();
        const socket = this.socket;
        if (!isPresenceVisible() || !socket || this.unsupported || !this.selfToken) return finish(false);
        timer = setTimeout(() => finish(false), ACK_TIMEOUT_MS);
        try {
          socket.emit('presence_invite', { deviceId: deviceToken }, (res: { success?: boolean; nonce?: unknown; expiresIn?: unknown }) => {
            if (settled) return; // the UI already failed this attempt; don't resurrect its nonce
            const nonce = typeof res?.nonce === 'string' ? res.nonce : '';
            const correlated = res?.success === true && INVITE_NONCE_RE.test(nonce);
            if (correlated) {
              this.clearPendingInvite(deviceToken);
              const serverWindow = typeof res.expiresIn === 'number' && Number.isFinite(res.expiresIn)
                ? Math.min(Math.max(res.expiresIn, 1000), 120_000) + 5000
                : LEGACY_INVITE_RESULT_TIMEOUT_MS;
              const answerTimeout = resultTimeoutMs ?? serverWindow;
              const answerTimer = setTimeout(() => {
                if (!this.pendingInvites.delete(deviceToken)) return;
                const result: InviteResult = { accepted: false, deviceToken, reason: 'timeout' };
                for (const fn of this.resultListeners) fn(result);
              }, Math.max(0, answerTimeout));
              this.pendingInvites.set(deviceToken, { nonce, timer: answerTimer });
            }
            finish(correlated);
          });
        } catch {
          finish(false);
        }
      };
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      void start();
    });
  }

  private clearPendingInvite(token: string): void {
    const pending = this.pendingInvites.get(token);
    if (pending) clearTimeout(pending.timer);
    this.pendingInvites.delete(token);
  }

  private clearPendingInvites(notify = false): void {
    const tokens = [...this.pendingInvites.keys()];
    for (const pending of this.pendingInvites.values()) clearTimeout(pending.timer);
    this.pendingInvites.clear();
    if (!notify) return;
    for (const deviceToken of tokens) {
      const result: InviteResult = { accepted: false, deviceToken, reason: 'unavailable' };
      for (const fn of this.resultListeners) fn(result);
    }
  }

  /** The invitee's answer; on accept the invitee's client passes the fresh
   *  roomId+secret it just created, which the server relays to the inviter.
   *  Resolves true/false on a definite server answer and undefined when the
   *  acknowledgement itself is ambiguous (the relay may still have happened). */
  answerInvite(to: string, accepted: boolean, room: { roomId: string; secret: string } | undefined, nonce: string): Promise<boolean | undefined> {
    const socket = this.socket;
    if (!socket || !INVITE_NONCE_RE.test(nonce)) return Promise.resolve(false); // malformed ids can never correlate; don't emit noise
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: boolean | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(undefined), INVITE_ANSWER_ACK_TIMEOUT_MS);
      try {
        socket.emit('presence_invite_result', { to, accepted, nonce, ...(accepted && room ? room : {}) }, (res: { success?: boolean; code?: unknown }) => {
          if (res?.success === true) finish(true);
          // The Cloudflare transport synthesizes UNREACHABLE when the lobby
          // itself cannot carry the request. That is not proof the server
          // refused the answer — the frame may still be in flight — so only a
          // server-originated failure is definite.
          else if (res?.success === false) finish(res.code === 'UNREACHABLE' ? undefined : false);
          else finish(undefined);
        });
      } catch {
        finish(undefined);
      }
    });
  }

  private detach(): void {
    this.controlSeq++; // in-flight control acks belong to the previous attachment
    const socket = this.socket;
    this.clearPendingInvites();
    this.clearTimer();
    if (this.expiryTimer) { clearTimeout(this.expiryTimer); this.expiryTimer = null; }
    if (this.visHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visHandler);
      this.visHandler = null;
    }
    if (!socket) return;
    socket.off('presence_list', this.onList);
    socket.off('presence_invitation', this.handleIncoming);
    socket.off('presence_invite_result', this.handleResult);
    socket.off('disconnect', this.onDown);
    socket.off('connect', this.onUp);
    this.socket = null;
    setNearbyPresenceActive(false);
    this.announcedOnce = false;
    this.controlVisibility = null;
    this.pendingList = null;
  }

  private handleIncoming = (payload: unknown): void => {
    const p = payload as { from?: unknown; name?: unknown; kind?: unknown; browser?: unknown; model?: unknown; nonce?: unknown; expiresIn?: unknown } | null;
    if (!p || typeof p.from !== 'string' || !TOKEN_RE.test(p.from) || typeof p.name !== 'string') return;
    // An invitation without its server-issued nonce is either a stale client
    // from before the correlation protocol or a forgery attempt — either way
    // it can never be answered (the worker rejects nonce-less results), so it
    // must not surface in the UI at all.
    if (typeof p.nonce !== 'string' || !INVITE_NONCE_RE.test(p.nonce)) return;
    const name = p.name.replace(/[\x00-\x1F\x7F]/g, '').trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
    if (!name) return;
    const kind = typeof p.kind === 'string' && KINDS.has(p.kind) ? (p.kind as NearbyDevice['kind']) : 'desktop';
    const browser = typeof p.browser === 'string' ? p.browser.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, BROWSER_MAX) : '';
    const model = typeof p.model === 'string' ? p.model.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, MODEL_MAX) : '';
    // The server owns the real invitation expiry. Its advertised window is
    // authoritative; absent or malformed windows fall back to the previous
    // protocol's minute so older signaling cannot produce an eternal overlay.
    const wireWindow = typeof p.expiresIn === 'number' && Number.isFinite(p.expiresIn) ? p.expiresIn : 60_000;
    const expiresIn = Math.min(Math.max(wireWindow, 1000), 120_000);
    for (const fn of this.invitationListeners) fn({ from: p.from, name, kind, browser, model: model || undefined, nonce: p.nonce as string, expiresAt: Date.now() + expiresIn });
  };

  private handleResult = (payload: unknown): void => {
    const p = payload as { accepted?: unknown; roomId?: unknown; secret?: unknown; nonce?: unknown } | null;
    if (!p || typeof p.accepted !== 'boolean') return;
    // Correlation is not optional: the result must carry the exact nonce of
    // an invitation this device actually has in flight. Anything else — a
    // replay, a cross-device answer, a forgery that somehow reached us — is
    // dropped before it can steer us into a stranger's room. Consumed on
    // first match so even a perfect replay of a real answer is inert.
    if (typeof p.nonce !== 'string' || !INVITE_NONCE_RE.test(p.nonce)) return;
    let matchedToken: string | null = null;
    for (const [token, pending] of this.pendingInvites) {
      if (pending.nonce === p.nonce) { matchedToken = token; break; }
    }
    if (!matchedToken) return;
    this.clearPendingInvite(matchedToken);
    const r: InviteResult = { accepted: p.accepted, deviceToken: matchedToken };
    if (p.accepted) {
      if (typeof p.roomId !== 'string' || typeof p.secret !== 'string') return;
      r.roomId = p.roomId;
      r.secret = p.secret;
    }
    for (const fn of this.resultListeners) fn(r);
  };

  private onList = (payload: unknown): void => {
    const devices = parsePresenceList(payload);
    // Prune our own token out of the visible list — a device never pairs with
    // itself, and the hint line stays honest while we're in the pool.
    if (!this.selfToken && isPresenceVisible()) {
      // Pre-ack broadcast: stash instead of showing (we can't yet tell which
      // row is us). announce() re-runs this the instant the token arrives.
      this.pendingList = devices;
      return;
    }
    this.pendingList = null;
    // Hidden observers never receive an announce ack. Keep discovering while
    // excluding our last token if a list races the withdrawal.
    this.devices = devices.filter(d => d.id !== (this.selfToken ?? this.lastSelfToken));
    this.emit();
  };

  private onDown = (): void => {
    // The server withdraws us on disconnect; local list goes stale-fast, and
    // withdrawal also burns every outstanding invitation server-side.
    this.controlSeq++;
    this.clearTimer();
    this.clearPendingInvites(true);
    this.selfToken = null;
    this.pendingList = null;
    this.devices = [];
    this.emit();
    // A dropped lobby socket must not end discovery until reload. Retrying
    // through the normal announce path re-dials Cloudflare's lobby transport;
    // socket.io additionally gets its native reconnect/connect path.
    if (!this.unsupported) this.scheduleAnnounceRetry();
  };

  private onUp = (): void => {
    if (!this.unsupported) void this.announce();
  };

  private clearTimer(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private controlVisibility: boolean | null = null;
  private controlSeq = 0;
  private announceRetries = 0;
  private visHandler: (() => void) | null = null;

  /** Withdraw exactly when the visibility window ends, rather than at the next
   *  45s keepalive (which would keep us findable for up to 45s too long). */
  private scheduleExpiry(): void {
    if (this.expiryTimer) { clearTimeout(this.expiryTimer); this.expiryTimer = null; }
    const until = visibleUntil();
    if (!until) return;
    const wait = Math.max(0, until - Date.now()) + 250;
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      this.controlSeq++;
      const socket = this.socket;
      this.selfToken = null;
      this.clearTimer();
      this.clearPendingInvites(true); // withdrawal burns their server records too
      if (socket) { try { socket.emit('presence_withdraw'); } catch { /* best effort */ } }
      this.emit();
    }, wait);
  }
  /** Quick bounded retry after a failed announce (transport couldn't dial
   *  the lobby). 3s→6s→12s→15s cap; resets on success. This is what turns a
   *  stale-worker boot into a self-heal in seconds instead of waiting for
   *  the 45s keepalive. */
  private scheduleAnnounceRetry(): void {
    if (this.retryTimer) return;
    const delay = Math.min(3000 * 2 ** this.announceRetries, 15000);
    this.announceRetries++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.socket && !this.unsupported) void this.announce();
    }, delay);
  }

  private scheduleKeepalive(): void {
    this.clearTimer();
    this.timer = setInterval(() => { if (!this.unsupported) void this.announce(); }, ANNOUNCE_INTERVAL_MS);
  }

  private announceInFlight: { visible: boolean; promise: Promise<void> } | null = null;

  private announce(): Promise<void> {
    const visible = isPresenceVisible();
    if (this.announceInFlight?.visible === visible) return this.announceInFlight.promise;
    const promise = this.performAnnounce(visible);
    this.announceInFlight = { visible, promise };
    void promise.finally(() => {
      if (this.announceInFlight?.promise === promise) this.announceInFlight = null;
    });
    return promise;
  }

  private async performAnnounce(visible: boolean): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    const seq = ++this.controlSeq;
    const latest = () => seq === this.controlSeq;
    this.controlVisibility = visible;
    // Visibility is OFF (the default) or the 10 minutes ran out: never
    // announce. If a keepalive fires after the window closed, withdraw so the
    // server's TTL drops us fast instead of leaving us listed.
    if (!visible) {
      this.selfToken = null;
      this.clearTimer();
      this.clearPendingInvites(true); // withdrawal burns their server records too
      // Visibility Off is still an observer: this idempotent withdraw is what
      // opens Cloudflare's lobby socket so presence_list broadcasts can arrive.
      // Treat it like a tiny control request, because a failed dial otherwise
      // left hidden discovery empty until reload.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (latest()) this.scheduleAnnounceRetry();
          resolve();
        }, ACK_TIMEOUT_MS);
        try {
          socket.emit('presence_withdraw', (res: { success?: boolean }) => {
            clearTimeout(timer);
            if (!latest()) { resolve(); return; }
            if (res?.success) {
              if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
              this.announceRetries = 0;
            } else {
              this.scheduleAnnounceRetry();
            }
            resolve();
          });
        } catch {
          clearTimeout(timer);
          if (latest()) this.scheduleAnnounceRetry();
          resolve();
        }
      });
      return;
    }
    this.scheduleExpiry();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        // A frame can be written while its acknowledgement dies with the
        // transport. Without a retry that one lost ack ended discovery until
        // reload because the keepalive is only armed after a successful ack.
        if (latest()) {
          this.selfToken = null;
          this.scheduleAnnounceRetry();
        }
        resolve();
      }, ACK_TIMEOUT_MS);
      try {
        socket.emit('presence_announce', {
          deviceId: getOrCreateDeviceId(),
          name: this.name,
          // Display hints for the detection overlay — servers validate+strip.
          kind: currentDeviceKind(),
          browser: detectBrowser(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
          model: detectDeviceModel(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
        }, (res: { success?: boolean; ok?: boolean; token?: string; error?: string; code?: string }) => {
          clearTimeout(timer);
          if (!latest()) { resolve(); return; }
          if (res?.success && res.token) {
            if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
            if (!this.announcedOnce) {
              this.announcedOnce = true;
              diag('presence.announce', true);
              devLog('presence announced');
            }
            this.announceRetries = 0;
            this.selfToken = res.token;
            this.lastSelfToken = res.token;
            // A list broadcast may have raced ahead of this ack. It was
            // already parsed when parked; filtering the array directly avoids
            // treating that array as the wire envelope and losing every row.
            if (this.pendingList) {
              const pending = this.pendingList;
              this.pendingList = null;
              this.devices = pending.filter(d => d.id !== this.selfToken);
              this.emit();
            }
            this.scheduleKeepalive();
          } else if (!res?.success) {
            // Server answered: "In a room" etc. — drop out of the pool
            // quietly. UNREACHABLE is different: the LOBBY DIAL itself failed
            // (stale/down worker). Retry quickly with backoff — two dial
            // failures also trip the transport's health callback, which
            // re-probes the endpoints and retargets to a live worker.
            this.selfToken = null;
            if ((res as { code?: string })?.code === 'UNREACHABLE') this.scheduleAnnounceRetry();
            else this.clearTimer();
          }
          resolve();
        });
      } catch {
        clearTimeout(timer);
        if (latest()) this.scheduleAnnounceRetry();
        resolve();
      }
    });
  }

  /** Kept for API compatibility; presence now retries on every keepalive
   *  instead of latching off after one failure. */
  markUnsupported(): void {
    this.controlSeq++;
    this.unsupported = true;
    setNearbyPresenceActive(false);
    this.clearTimer();
    this.selfToken = null;
    this.devices = [];
    this.emit();
  }

  isSupported(): boolean {
    return !this.unsupported;
  }

  /** This device's presence token (null before the announce ack, or when
   *  hidden/withdrawn). The auto-connect tiebreak compares tokens to pick
   *  exactly one inviter out of a mutual-invite race. */
  getSelfToken(): string | null {
    return this.selfToken;
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.devices, this.selfToken);
  }
}

/** App-wide singleton: one presence lifecycle for the whole tab. */
export const nearbyPresence = new NearbyPresence();
