import type { SignalingSocket } from './socket';
import { devLog } from './devlog';
import { diag } from './diag';
import {
  DEVICE_KINDS,
  detectBrowserFromSignals,
  detectLocalDeviceProfileAsync,
  getLocalDeviceProfileSync,
  onDeviceProfileChange,
  parseModelFromUA,
  resolvePeerDeviceKind,
  type DeviceKind,
} from './deviceProfile';
import { isGenericDeviceName } from './nearbyDeviceDisplay';
import { setNearbyPresenceActive } from './nearbyActivity';
import { getRecentDevices } from './pairing';
import type { TrustAnnouncementWire, TrustInviteWire, TrustResultWire, TrustedPresenceMatch } from './nearbyTrust';
import {
  PRESENCE_DEVICE_ID_KEY as DEVICE_ID_KEY,
  isPresenceVisible,
  stopVisible,
  visibleUntil,
} from './nearbyVisibility';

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
 *     selecting a device sends a server-relayed invitation. The other person
 *     must accept unless both devices enabled Auto Connect for a previously
 *     paired key and fresh proofs verify; only then do the EXISTING
 *     create/join flows run.
 */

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
  /** Coarse device kind: drives the tile illustration. */
  kind: DeviceKind;
  /** Short browser label for the overlay ("Chrome", "Safari", "Firefox"…). */
  browser: string;
  /** Exact model when the platform exposes one (Android builds); otherwise
   *  empty — the UI renders platform art and never invents a model. */
  model?: string;
  /** Rotating recognition metadata; never the public key itself. */
  trust?: TrustAnnouncementWire;
  /** Set after local key matching: a recognition hint only, never proof. */
  trusted?: boolean;
  /** Local matched pairing key, used only to coalesce remembered rows. */
  trustKey?: string;
}

const TOKEN_RE = /^[0-9a-f]{32}$/;
const INVITE_NONCE_RE = /^[0-9a-f]{32}$/;
const NAME_MAX = 32;
const BROWSER_MAX = 20;
const MODEL_MAX = 40;
const MAX_DEVICES = 24;

const KINDS = new Set<string>(DEVICE_KINDS);
const TRUST_HEX32_RE = /^[0-9a-f]{32}$/;
const TRUST_TAG_RE = /^[A-Za-z0-9_-]{43}$/;
function parseTrustAnnouncement(value: unknown): TrustAnnouncementWire | undefined {
  const p = value as TrustAnnouncementWire | null;
  if (!p || typeof p.salt !== 'string' || !TRUST_HEX32_RE.test(p.salt) ||
      typeof p.tag !== 'string' || !TRUST_TAG_RE.test(p.tag)) return undefined;
  return { salt: p.salt, tag: p.tag };
}

/** Short browser label from the user agent — display hint only. */
export function detectBrowser(ua: string): string {
  return detectBrowserFromSignals(ua);
}

/**
 * Exact device MODEL where the web platform exposes one — display hint only.
 * Android build UAs carry the real model ("SM-S918B", "Pixel 7", "CPH2451");
 * iOS ships none (Apple strips it), and desktop UAs never had one. Honest
 * rule: empty string means "the web cannot know" — the UI falls back to
 * platform art instead of pretending.
 */
export function detectDeviceModel(ua: string): string {
  return parseModelFromUA(ua);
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
    const clean = normalizeNearbyName(name);
    if (!clean) continue;
    const kindRaw = (item as { kind?: unknown }).kind;
    const browserRaw = (item as { browser?: unknown }).browser;
    const rawKind = typeof kindRaw === 'string' && KINDS.has(kindRaw) ? (kindRaw as DeviceKind) : 'desktop';
    const browser = typeof browserRaw === 'string'
      ? browserRaw.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim().slice(0, BROWSER_MAX)
      : '';
    const modelRaw = (item as { model?: unknown }).model;
    const model = typeof modelRaw === 'string'
      ? modelRaw.replace(/[\p{Cc}\p{Bidi_Control}<>]/gu, '').trim().slice(0, MODEL_MAX)
      : '';
    const kind = resolvePeerDeviceKind(rawKind, model, clean);
    seen.add(id);
    const trust = parseTrustAnnouncement((item as { trust?: unknown }).trust);
    out.push({ id, name: clean, kind, browser, model: model || undefined, ...(trust ? { trust } : {}) });
  }
  return out;
}

function normalizeNearbyName(name: string): string {
  return name.normalize('NFKC').replace(/[\p{Cc}\p{Bidi_Control}<>]/gu, '').trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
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
export interface IncomingInvitation {
  from: string; name: string; kind: NearbyDevice['kind']; browser: string; model?: string; nonce: string; expiresAt: number;
  /** Public-key trust state verified before the UI sees the request. */
  trust?: { key: string; trusted: boolean; rememberKey: boolean };
}
export interface InvitationCancellation { from: string; to: string; nonce: string }
export interface InviteResult {
  accepted: boolean; deviceToken: string; roomId?: string; secret?: string;
  reason?: 'timeout' | 'unavailable' | 'cancelled' | 'untrusted';
  /** Verified invitee public key safe to remember after a successful manual
   *  pairing, or proof-carrying key continuity after a trusted pairing. */
  trustKey?: string;
}
type InvitationListener = (inv: IncomingInvitation) => void;
type InvitationCancelListener = (cancel: InvitationCancellation) => void;
type InviteResultListener = (r: InviteResult) => void;

export class NearbyPresence {
  private socket: SignalingSocket | null = null;
  private name = '';
  private selfToken: string | null = null;
  /** List broadcast that arrived before our announce ack (server broadcasts
   *  the newcomer immediately — before the ack can set selfToken). Held here
   *  and re-filtered the moment the token lands, so our own row can never
   *  render. */
  private pendingList: NearbyDevice[] | null = null;
  private devices: NearbyDevice[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<ChangeListener>();
  private invitationListeners = new Set<InvitationListener>();
  private invitationCancelListeners = new Set<InvitationCancelListener>();
  private resultListeners = new Set<InviteResultListener>();
  // Outstanding invitations THIS device sent, keyed by target token — the
  // worker-issued nonce is the only proof a result belongs to an invitation
  // we actually made. Results that match nothing pending are forged or
  // replayed and never reach the UI.
  private pendingInvites = new Map<string, {
    nonce: string;
    timer: ReturnType<typeof setTimeout>;
    trust?: {
      wire: TrustInviteWire;
      inviteeKey?: string;
      automatic: boolean;
    };
  }>();
  // A result can beat the invitation acknowledgement when the invitee's
  // automatic decline travels back on a faster socket. It is still exact
  // server correlation, so keep a tiny nonce-indexed buffer until the ack
  // reveals which locally pending invitation it belongs to.
  private earlyInviteResults = new Map<string, { payload: unknown; receivedAt: number }>();
  // Answers sign before they emit. A room/hiding transition may withdraw at
  // the same time, but withdrawal must never overtake an answer that was
  // already initiated: server cleanup would otherwise burn the invitation
  // first and report a false decline. These promises resolve at emission,
  // not at the slower acknowledgement.
  private answerEmissions = new Set<Promise<void>>();
  private trustedMatches = new Map<string, TrustedPresenceMatch>();
  private recognitionTasks = new Set<Promise<void>>();
  private listSeq = 0;
  private incomingInvites = new Map<string, {
    inv: IncomingInvitation;
    wire?: TrustInviteWire;
    notified: boolean;
  }>();
  // An invitation can be cancelled before its server acknowledgement returns
  // the nonce. Remember that intent and send the exact cancellation as soon
  // as correlation exists — hiding the control in that race would make the
  // most urgent cancel impossible.
  private invitesInFlight = new Set<string>();
  private inviteCancelRequests = new Set<string>();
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
      if (visibilityChanged) void this.announce('visibility-effect');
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
    socket.on('presence_invite_cancelled', this.handleCancellation);
    socket.on('presence_invite_result', this.handleResult);
    socket.on('disconnect', this.onDown);
    socket.on('connect', this.onUp);
    if (socket.connected) void this.announce('attach-connected');
    // Foreground re-announce: mobile OSes silently kill background sockets,
    // so a tab returned to the foreground may have a DEAD lobby socket while
    // this.device sits on the landing page looking "present" only to itself.
    // Without this, the device isn't discoverable/invitable until the next
    // 45s keepalive — the "auto-connect doesn't work when I come back" bug.
    if (typeof document !== 'undefined' && !this.visHandler) {
      this.visHandler = () => {
        if (document.visibilityState !== 'visible') return;
        if (!this.socket || this.unsupported) return;
        void this.announce('foreground');
      };
      document.addEventListener('visibilitychange', this.visHandler);
    }
    if (!this.profileUnsub) {
      this.profileUnsub = onDeviceProfileChange(() => {
        if (!this.socket || this.unsupported) return;
        void this.announce('profile-change');
      });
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
    void this.emitWithdrawAfterAnswers(pending.socket);
    this.detach();
    this.devices = [];
    this.selfToken = null;
    this.emit();
  }

  /** Local recognition hint availability for automatic recovery. This is
   *  still never authorization by itself; invite() creates the fresh proof. */
  hasTrustedMatch(deviceToken: string): boolean {
    return this.trustedMatches.has(deviceToken);
  }

  subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    fn(this.devices, this.selfToken);
    return () => this.listeners.delete(fn);
  }

  /** Incoming invitation from another nearby device (validated). */
  onInvitation(fn: InvitationListener): () => void {
    this.invitationListeners.add(fn);
    // Automatic pairing can deliver a request while the invitee's React tree
    // is still booting. The server invitation is still open, so a later UI
    // subscription must see the same pending request rather than dropping the
    // one frame on the floor. Expired/answered/cancelled records are absent.
    const now = Date.now();
    for (const record of this.incomingInvites.values()) {
      if (record.inv.expiresAt <= now) {
        this.incomingInvites.delete(record.inv.nonce);
        continue;
      }
      if (record.notified) fn(record.inv);
    }
    return () => this.invitationListeners.delete(fn);
  }

  /** Closeout of an incoming invitation, correlated by server nonce. Most
   *  closeouts are the inviter's server echo; hiding or dropping locally is
   *  surfaced through the same listener because the request is equally dead. */
  onInvitationCancel(fn: InvitationCancelListener): () => void {
    this.invitationCancelListeners.add(fn);
    return () => this.invitationCancelListeners.delete(fn);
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
  invite(deviceToken: string, resultTimeoutMs?: number, options?: { automatic?: boolean }): Promise<boolean> {
    this.invitesInFlight.add(deviceToken);
    return new Promise((resolve) => {
      const start = async () => {
        const automatic = options?.automatic === true;
        // Presence broadcasts can reach an observer before its own announce
        // ack. A fast tap in that window must wait for the ordered announce:
        // the server only knows this device once that frame has landed, so an
        // immediate invite would fail with a meaningless Not present.
        if (!this.selfToken && isPresenceVisible()) await this.announce('invite-gate');
        const socket = this.socket;
        if (!isPresenceVisible() || !socket || this.unsupported || !this.selfToken) return finish(false);
        const inviterToken = this.selfToken;
        if (automatic) await this.waitForRecognitionTasks();
        const match = this.trustedMatches.get(deviceToken);
        const remembered = match ? getRecentDevices().some(device => device.trustKey === match.key) : false;
        // Auto Connect is allowed only when recognition has a remembered key
        // to prove. Forgetting is revocation even if the live row rendered
        // before memory changed; stale hints must never authorize a lookalike.
        if (automatic && (!match || !remembered)) {
          if (match) this.trustedMatches.delete(deviceToken);
          return finish(false);
        }
        let trustWire: TrustInviteWire | null = null;
        try {
          const trust = await import('./nearbyTrust');
          trustWire = await trust.createInviteTrust({
            inviterToken,
            inviteeToken: deviceToken,
            inviteeKey: match?.key,
            peerTag: match?.tag,
            automatic,
          });
        } catch { /* manual pairing remains available without WebCrypto */ }
        if (automatic && !trustWire?.proof) return finish(false);
        timer = setTimeout(() => finish(false), ACK_TIMEOUT_MS);
        try {
          socket.emit('presence_invite', { deviceId: deviceToken, ...(trustWire ? { trust: trustWire } : {}) }, (res: { success?: boolean; nonce?: unknown; expiresIn?: unknown }) => {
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
                this.inviteCancelRequests.delete(deviceToken);
                const result: InviteResult = { accepted: false, deviceToken, reason: 'timeout' };
                for (const fn of this.resultListeners) fn(result);
              }, Math.max(0, answerTimeout));
              this.pendingInvites.set(deviceToken, {
                nonce,
                timer: answerTimer,
                ...(trustWire ? { trust: { wire: trustWire, inviteeKey: match?.key, automatic } } : {}),
              });
              const early = this.earlyInviteResults.get(nonce);
              if (early) {
                this.earlyInviteResults.delete(nonce);
                this.handleResult(early.payload);
              }
              if (this.inviteCancelRequests.has(deviceToken)) this.sendInviteCancel(deviceToken, nonce);
            }
            this.invitesInFlight.delete(deviceToken);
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
        if (!ok) {
          this.invitesInFlight.delete(deviceToken);
          this.inviteCancelRequests.delete(deviceToken);
        }
        resolve(ok);
      };
      void start();
    });
  }

  /** Request cancellation of an outstanding invitation. This is deliberately
   *  not local completion: the server echo decides whether cancellation won
   *  or an already-consumed answer won first. */
  cancelInvite(deviceToken: string): boolean {
    if (!TOKEN_RE.test(deviceToken)) return false;
    const pending = this.pendingInvites.get(deviceToken);
    if (!pending && !this.invitesInFlight.has(deviceToken)) return false;
    if (!this.inviteCancelRequests.has(deviceToken)) {
      this.inviteCancelRequests.add(deviceToken);
      if (pending) this.sendInviteCancel(deviceToken, pending.nonce);
    }
    return true;
  }

  private sendInviteCancel(deviceToken: string, nonce: string): void {
    const socket = this.socket;
    if (!socket) return;
    try { socket.emit('presence_invite_cancel', { deviceId: deviceToken, nonce }); } catch { /* the answer timeout remains truthful */ }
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
    this.earlyInviteResults.clear();
    this.invitesInFlight.clear();
    this.inviteCancelRequests.clear();
    if (!notify) return;
    for (const deviceToken of tokens) {
      const result: InviteResult = { accepted: false, deviceToken, reason: 'unavailable' };
      for (const fn of this.resultListeners) fn(result);
    }
  }

  /** Build the exact answer frame and consume its local incoming record
   *  before the first await. Server correlation still decides the wire race;
   *  this merely prevents two local paths from answering the same card. */
  private async buildInviteAnswer(
    to: string,
    accepted: boolean,
    room: { roomId: string; secret: string } | undefined,
    nonce: string,
  ): Promise<{ to: string; accepted: boolean; nonce: string; roomId?: string; secret?: string; trust?: TrustResultWire } | null> {
    if (!INVITE_NONCE_RE.test(nonce)) return null; // malformed ids can never correlate; don't emit noise
    const incoming = this.incomingInvites.get(nonce);
    // An answer is meaningful only while the exact server-correlated request
    // is still open locally. This also makes replays/duplicate auto-decisions
    // idempotent: the first answer consumes the record and later copies emit
    // nothing instead of racing a proofless duplicate onto the wire.
    if (!incoming || incoming.inv.from !== to) return null;
    this.incomingInvites.delete(nonce);
    const inviteeToken = this.selfToken;
    let trustWire: TrustResultWire | null = null;
    if (incoming?.wire && inviteeToken) {
      try {
        const trust = await import('./nearbyTrust');
        trustWire = await trust.createAnswerTrust({
          invite: incoming.wire,
          nonce,
          inviterToken: to,
          inviteeToken,
        });
        // This flag is recovery copy, not authorization: it tells the inviter
        // that its machine-initiated proof failed before consent/room creation.
        if (trustWire && !accepted && incoming.wire.automatic === true && incoming.inv.trust?.trusted !== true) {
          trustWire.untrusted = true;
        }
      } catch { /* the manual room answer must not depend on crypto */ }
    }
    return { to, accepted, nonce, ...(accepted && room ? room : {}), ...(trustWire ? { trust: trustWire } : {}) };
  }

  private sendInviteAnswer(
    socket: SignalingSocket,
    frame: { to: string; accepted: boolean; nonce: string; roomId?: string; secret?: string; trust?: TrustResultWire },
    onEmitted?: () => void,
  ): Promise<boolean | undefined> {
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
        socket.emit('presence_invite_result', frame, (res: { success?: boolean; code?: unknown }) => {
          if (res?.success === true) finish(true);
          // The Cloudflare transport synthesizes UNREACHABLE when the lobby
          // itself cannot carry the request. That is not proof the server
          // refused the answer — the frame may still be in flight — so only a
          // server-originated failure is definite.
          else if (res?.success === false) finish(res.code === 'UNREACHABLE' ? undefined : false);
          else finish(undefined);
        });
        onEmitted?.();
      } catch {
        onEmitted?.();
        finish(undefined);
      }
    });
  }

  /** Register an answer before its first asynchronous signing step, then
   *  resolve its emission barrier exactly after the socket write is attempted.
   *  The public answer promise still waits for the server acknowledgement. */
  private async emitPreparedInviteAnswer(
    socket: SignalingSocket,
    framePromise: Promise<{ to: string; accepted: boolean; nonce: string; roomId?: string; secret?: string; trust?: TrustResultWire } | null>,
  ): Promise<boolean | undefined> {
    let resolveEmission!: () => void;
    const emission = new Promise<void>((resolve) => { resolveEmission = resolve; });
    this.answerEmissions.add(emission);
    let finished = false;
    const emitted = () => {
      if (finished) return;
      finished = true;
      this.answerEmissions.delete(emission);
      resolveEmission();
    };
    try {
      const frame = await framePromise;
      if (!frame) {
        emitted();
        return false;
      }
      return await this.sendInviteAnswer(socket, frame, emitted);
    } catch {
      emitted();
      return undefined;
    }
  }

  /** Answers that were initiated before this withdrawal decision. Once this
   *  resolves their frames are already on the ordered socket, so a withdraw
   *  written now cannot overtake them. */
  private async waitForAnswerEmissions(): Promise<void> {
    const pending = [...this.answerEmissions];
    if (pending.length) await Promise.all(pending);
  }

  private async emitWithdrawAfterAnswers(socket: SignalingSocket): Promise<void> {
    await this.waitForAnswerEmissions();
    try { socket.emit('presence_withdraw'); } catch { /* best effort */ }
  }

  /** The invitee's answer; on accept the invitee's client passes the fresh
   *  roomId+secret it just created, which the server relays to the inviter.
   *  Resolves true/false on a definite server answer and undefined when the
   *  acknowledgement itself is ambiguous (the relay may still have happened). */
  async answerInvite(to: string, accepted: boolean, room: { roomId: string; secret: string } | undefined, nonce: string): Promise<boolean | undefined> {
    const socket = this.socket;
    if (!socket) return false;
    return this.emitPreparedInviteAnswer(socket, this.buildInviteAnswer(to, accepted, room, nonce));
  }

  /** Graceful hiding is an answer, not a disappearing overlay. Start every
   *  decline (including its trust proof) and close local UI immediately; the
   *  caller then waits only for emission, never for the slower answers' acks. */
  private declineIncomingInvitations(): void {
    const closing = [...this.incomingInvites.values()];
    if (!closing.length) return;
    const socket = this.socket;
    const selfToken = this.selfToken;
    for (const record of closing) {
      if (!selfToken) continue;
      const cancel: InvitationCancellation = { from: record.inv.from, to: selfToken, nonce: record.inv.nonce };
      for (const fn of this.invitationCancelListeners) fn(cancel);
    }
    if (!socket) return;
    for (const record of closing) {
      void this.emitPreparedInviteAnswer(socket, this.buildInviteAnswer(record.inv.from, false, undefined, record.inv.nonce));
    }
  }

  /** A dead transport cannot answer for us; close local UI and let the
   *  server's disconnect burn remain authoritative. */
  private closeIncomingInvitations(): void {
    const closing = [...this.incomingInvites.values()];
    if (!closing.length) return;
    const selfToken = this.selfToken;
    for (const record of closing) {
      this.incomingInvites.delete(record.inv.nonce);
      if (!selfToken) continue;
      const cancel: InvitationCancellation = { from: record.inv.from, to: selfToken, nonce: record.inv.nonce };
      for (const fn of this.invitationCancelListeners) fn(cancel);
    }
  }

  private detach(): void {
    this.controlSeq++; // in-flight control acks belong to the previous attachment
    this.listSeq++;
    this.trustedMatches.clear();
    this.incomingInvites.clear();
    const socket = this.socket;
    this.clearPendingInvites();
    this.clearTimer();
    if (this.expiryTimer) { clearTimeout(this.expiryTimer); this.expiryTimer = null; }
    if (this.visHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visHandler);
      this.visHandler = null;
    }
    if (this.profileUnsub) {
      this.profileUnsub();
      this.profileUnsub = null;
    }
    if (!socket) return;
    socket.off('presence_list', this.onList);
    socket.off('presence_invitation', this.handleIncoming);
    socket.off('presence_invite_cancelled', this.handleCancellation);
    socket.off('presence_invite_result', this.handleResult);
    socket.off('disconnect', this.onDown);
    socket.off('connect', this.onUp);
    this.socket = null;
    setNearbyPresenceActive(false);
    this.announcedOnce = false;
    this.lastVisibleAnnounceAckAt = 0;
    this.controlVisibility = null;
    this.pendingList = null;
  }

  private handleIncoming = (payload: unknown): void => {
    const p = payload as { from?: unknown; name?: unknown; kind?: unknown; browser?: unknown; model?: unknown; nonce?: unknown; expiresIn?: unknown; trust?: unknown } | null;
    if (!p || typeof p.from !== 'string' || !TOKEN_RE.test(p.from) || typeof p.name !== 'string') return;
    // An invitation without its server-issued nonce is either a stale client
    // from before the correlation protocol or a forgery attempt — either way
    // it can never be answered (the worker rejects nonce-less results), so it
    // must not surface in the UI at all.
    if (typeof p.nonce !== 'string' || !INVITE_NONCE_RE.test(p.nonce)) return;
    const name = normalizeNearbyName(p.name);
    if (!name) return;
    const kind = typeof p.kind === 'string' && KINDS.has(p.kind) ? (p.kind as NearbyDevice['kind']) : 'desktop';
    const browser = typeof p.browser === 'string' ? p.browser.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, BROWSER_MAX) : '';
    const model = typeof p.model === 'string' ? p.model.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, MODEL_MAX) : '';
    // The server owns the real invitation expiry. Its advertised window is
    // authoritative; absent or malformed windows fall back to the previous
    // protocol's minute so older signaling cannot produce an eternal overlay.
    const wireWindow = typeof p.expiresIn === 'number' && Number.isFinite(p.expiresIn) ? p.expiresIn : 60_000;
    const expiresIn = Math.min(Math.max(wireWindow, 1000), 120_000);
    const inv: IncomingInvitation = { from: p.from, name, kind, browser, model: model || undefined, nonce: p.nonce as string, expiresAt: Date.now() + expiresIn };
    const record = { inv, wire: undefined as TrustInviteWire | undefined, notified: false };
    this.incomingInvites.set(inv.nonce, record);
    // Presence withdrawal is asynchronous, so the server can relay one last
    // invitation while this device is already hidden. That frame is a race,
    // never consent: answer it away without notifying UI or running trust
    // auto-acceptance. The withdrawal remains the authoritative closeout if
    // this best-effort decline loses its own race.
    if (!isPresenceVisible()) {
      void this.answerInvite(inv.from, false, undefined, inv.nonce);
      return;
    }
    // A legacy/malformed invitation has no trust decision to wait for; keep
    // its original synchronous delivery. Proof-carrying invitations wait for
    // validation so the UI never flashes a trusted request as untrusted.
    if (p.trust === undefined) {
      record.notified = true;
      for (const fn of this.invitationListeners) fn(record.inv);
      return;
    }
    void this.prepareIncoming(record, p.trust);
  };

  /** Trust validation happens before the request can reach a human. Manual
   *  pairing must remain available when WebCrypto is absent, so failure drops
   *  trust rather than dropping the invitation. */
  private async prepareIncoming(record: { inv: IncomingInvitation; wire?: TrustInviteWire; notified: boolean }, rawTrust: unknown): Promise<void> {
    try {
      await this.waitForRecognitionTasks();
      const trust = await import('./nearbyTrust');
      if (trust.isTrustInviteWire(rawTrust)) {
        record.wire = rawTrust;
        const own = await trust.createTrustAnnouncement(getOrCreateDeviceId());
        const inviteeToken = this.selfToken;
        if (own && inviteeToken) {
          const validated = await trust.validateInviteTrust({
            wire: rawTrust,
            inviterToken: record.inv.from,
            inviteeToken,
            ownTag: own.tag,
            recents: getRecentDevices(),
          });
          record.inv.trust = validated;
        } else {
          record.inv.trust = { key: rawTrust.key, trusted: false, rememberKey: false };
        }
      }
    } catch { /* manual confirmation remains the safe fallback */ }
    const current = this.incomingInvites.get(record.inv.nonce);
    if (current !== record || record.notified) return;
    // Automatic recovery is not a consent request. When its inviter proof
    // does not verify, decline before the human sees a prompt or creates a
    // room; the inviter's recovery UI can then ask for an explicit manual retry.
    if (record.wire?.automatic === true && record.inv.trust?.trusted !== true) {
      // answerInvite needs the stored wire to sign the exact untrusted
      // closeout; it consumes the record itself before emitting.
      void this.answerInvite(record.inv.from, false, undefined, record.inv.nonce);
      return;
    }
    record.notified = true;
    for (const fn of this.invitationListeners) fn(record.inv);
  }

  private handleCancellation = (payload: unknown): void => {
    const p = payload as { from?: unknown; to?: unknown; nonce?: unknown } | null;
    if (!p || typeof p.from !== 'string' || !TOKEN_RE.test(p.from) ||
        typeof p.to !== 'string' || !TOKEN_RE.test(p.to) ||
        typeof p.nonce !== 'string' || !INVITE_NONCE_RE.test(p.nonce)) return;
    if (!this.selfToken) return;
    if (p.from === this.selfToken) {
      const pending = this.pendingInvites.get(p.to);
      if (!pending || pending.nonce !== p.nonce) return;
      this.clearPendingInvite(p.to);
      this.inviteCancelRequests.delete(p.to);
      const result: InviteResult = { accepted: false, deviceToken: p.to, reason: 'cancelled' };
      for (const fn of this.resultListeners) fn(result);
      return;
    }
    if (p.to !== this.selfToken) return;
    this.incomingInvites.delete(p.nonce);
    const cancel: InvitationCancellation = { from: p.from, to: p.to, nonce: p.nonce };
    for (const fn of this.invitationCancelListeners) fn(cancel);
  };

  private handleResult = (payload: unknown): void => {
    const p = payload as { accepted?: unknown; roomId?: unknown; secret?: unknown; nonce?: unknown; trust?: unknown } | null;
    if (!p || typeof p.accepted !== 'boolean') return;
    // Correlation is not optional: the result must carry the exact nonce of
    // an invitation this device actually has in flight. Anything else — a
    // replay, a cross-device answer, a forgery that somehow reached us — is
    // dropped before it can steer us into a stranger's room. Consumed on
    // first match so even a perfect replay of a real answer is inert.
    if (typeof p.nonce !== 'string' || !INVITE_NONCE_RE.test(p.nonce)) return;
    let matchedToken: string | null = null;
    let pendingTrust: { wire: TrustInviteWire; inviteeKey?: string; automatic: boolean } | undefined;
    for (const [token, pending] of this.pendingInvites) {
      if (pending.nonce === p.nonce) { matchedToken = token; pendingTrust = pending.trust; break; }
    }
    if (!matchedToken) {
      // Do not mistake ordering for forgery: automatic answers can outrun the
      // invite acknowledgement on another socket. Bound the buffer so foreign
      // noise cannot grow memory; random nonces make replay collision inert.
      const now = Date.now();
      for (const [nonce, early] of this.earlyInviteResults) {
        if (now - early.receivedAt > 60_000) this.earlyInviteResults.delete(nonce);
      }
      if (this.earlyInviteResults.size >= 8) {
        const oldest = this.earlyInviteResults.keys().next().value;
        if (oldest) this.earlyInviteResults.delete(oldest);
      }
      this.earlyInviteResults.set(p.nonce, { payload: p, receivedAt: now });
      return;
    }
    this.clearPendingInvite(matchedToken);
    this.inviteCancelRequests.delete(matchedToken);
    const r: InviteResult = { accepted: p.accepted, deviceToken: matchedToken };
    if (p.accepted) {
      if (typeof p.roomId !== 'string' || typeof p.secret !== 'string') return;
      r.roomId = p.roomId;
      r.secret = p.secret;
    }
    void this.finishInviteResult(r, p, pendingTrust);
  };

  /** The room credentials are already server-correlated. This second proof
   *  decides only whether the pair may be remembered/trusted — and whether a
   *  zero-tap automatic pairing is allowed to complete without a human decision. */
  private async finishInviteResult(
    result: InviteResult,
    payload: { nonce?: unknown; trust?: unknown },
    pendingTrust: { wire: TrustInviteWire; inviteeKey?: string; automatic: boolean } | undefined,
  ): Promise<void> {
    if (!result.accepted && pendingTrust?.automatic) {
      try {
        const trust = await import('./nearbyTrust');
        if (trust.isTrustResultWire(payload.trust) && payload.trust.untrusted === true) result.reason = 'untrusted';
      } catch { /* generic decline copy remains the safe fallback */ }
    }
    if (result.accepted && pendingTrust && typeof payload.nonce === 'string' && this.selfToken) {
      try {
        const trust = await import('./nearbyTrust');
        if (trust.isTrustResultWire(payload.trust)) {
          const common = {
            invite: pendingTrust.wire,
            result: payload.trust,
            nonce: payload.nonce,
            inviterToken: this.selfToken,
            inviteeToken: result.deviceToken,
          };
          let valid = await trust.validateAnswerTrust({ ...common, expectedInviteeKey: pendingTrust.inviteeKey });
          // Manual confirmation is the trust root. It may adopt a replacement
          // device key after the old browser profile was cleared; the zero-tap
          // path never gets that privilege.
          if (!valid && pendingTrust.inviteeKey && !pendingTrust.automatic) {
            valid = await trust.validateAnswerTrust(common);
          }
          if (valid) result.trustKey = payload.trust.key;
        }
      } catch { /* untrusted manual pairing still connects; automatic does not */ }
      if (pendingTrust.automatic && !result.trustKey) {
        result.accepted = false;
        delete result.roomId;
        delete result.secret;
        result.reason = 'untrusted';
      }
    }
    for (const fn of this.resultListeners) fn(result);
  }

  private onList = (payload: unknown): void => {
    const devices = parsePresenceList(payload);
    // Reciprocal discovery is enforced server-side, but a coalesced list can
    // still land just after this tab turned Nearby off. Hidden means neither
    // seen nor seeing, so stale rows must never linger locally either.
    if (!isPresenceVisible()) {
      this.pendingList = null;
      if (this.devices.length) {
        this.devices = [];
        this.emit();
      }
      return;
    }
    // Prune our own token out of the visible list — a device never pairs with
    // itself, and the hint line stays honest while we're in the pool.
    if (!this.selfToken) {
      // Pre-ack broadcast: stash instead of showing (we can't yet tell which
      // row is us). announce() re-runs this the instant the token arrives.
      this.pendingList = devices;
      return;
    }
    this.setPresenceList(devices);
  };

  private setPresenceList(devices: NearbyDevice[]): void {
    const token = this.selfToken;
    if (!token) {
      this.pendingList = devices;
      return;
    }
    this.pendingList = null;
    const task = this.applyPresenceList(devices, token);
    this.recognitionTasks.add(task);
    void task.finally(() => { this.recognitionTasks.delete(task); });
  }

  private async waitForRecognitionTasks(): Promise<void> {
    // Lists can arrive while an earlier recognition pass is still in
    // WebCrypto. Invitations are allowed to wait those few milliseconds so a
    // trusted decision never uses a stale empty match map.
    while (this.recognitionTasks.size) await Promise.all([...this.recognitionTasks]);
  }

  /** Recognition is asynchronous because it uses WebCrypto, but a slow list
   *  must never overwrite a newer one. Matches are only hints for rows and
   *  inputs to fresh proofs — they are never enough for automatic pairing. */
  private async applyPresenceList(devices: NearbyDevice[], token: string): Promise<void> {
    const seq = ++this.listSeq;
    let matches = new Map<string, TrustedPresenceMatch>();
    try {
      const trust = await import('./nearbyTrust');
      matches = await trust.matchTrustedAnnouncements(devices, getRecentDevices());
    } catch { /* discovery still works manually without crypto */ }
    if (seq !== this.listSeq || token !== this.selfToken) return;
    this.trustedMatches = matches;
    this.devices = devices
      .filter(d => d.id !== token)
      .map(d => {
        const match = matches.get(d.id);
        return match ? { ...d, trusted: true, trustKey: match.key } : { ...d, trusted: false };
      });
    this.emit();
  }

  private onDown = (): void => {
    // The server withdraws us on disconnect; local list goes stale-fast, and
    // withdrawal also burns every outstanding invitation server-side.
    this.controlSeq++;
    this.listSeq++;
    this.clearTimer();
    this.clearPendingInvites(true);
    this.closeIncomingInvitations();
    this.selfToken = null;
    this.pendingList = null;
    this.trustedMatches.clear();
    this.incomingInvites.clear();
    this.devices = [];
    this.emit();
    // A dropped lobby socket must not end discovery until reload. Retrying
    // through the normal announce path re-dials Cloudflare's lobby transport;
    // socket.io additionally gets its native reconnect/connect path.
    if (!this.unsupported) this.scheduleAnnounceRetry();
  };

  private onUp = (): void => {
    if (!this.unsupported) void this.announce('connect');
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
  private profileUnsub: (() => void) | null = null;

  /** Nearby stays on until the person turns it off. There is no automatic
   *  window to close, so this timer is a no-op kept for the existing call sites. */
  private scheduleExpiry(): void {
    if (this.expiryTimer) { clearTimeout(this.expiryTimer); this.expiryTimer = null; }
    const until = visibleUntil();
    if (!until || until === Number.MAX_SAFE_INTEGER) return;
    const wait = Math.max(0, until - Date.now()) + 250;
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      this.controlSeq++;
      const socket = this.socket;
      // Expiry is the same closeout as turning Nearby off: requests already
      // on the table are answered before the withdrawal, never left as dead
      // overlays until their own longer timers notice.
      this.declineIncomingInvitations();
      this.selfToken = null;
      this.clearTimer();
      this.clearPendingInvites(true); // withdrawal burns their server records too
      if (socket) void this.emitWithdrawAfterAnswers(socket);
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
      if (this.socket && !this.unsupported) void this.announce('retry');
    }, delay);
  }

  private scheduleKeepalive(): void {
    this.clearTimer();
    this.timer = setInterval(() => { if (!this.unsupported) void this.announce('keepalive'); }, ANNOUNCE_INTERVAL_MS);
  }

  private announceInFlight: { visible: boolean; promise: Promise<void> } | null = null;
  private visibleAnnounceInFlight: Promise<void> | null = null;
  private lastVisibleAnnounceAckAt = 0;

  private announce(reason = 'unspecified'): Promise<void> {
    const visible = isPresenceVisible();
    if (this.announceInFlight?.visible === visible) return this.announceInFlight.promise;
    // Presence is server state with a 90s TTL. Cloudflare's room socket can
    // connect seconds after the lobby socket already acknowledged presence;
    // treating that connect as a reason to announce again duplicates the same
    // idempotent frame on every fresh page. A fresh ack is proof no recovery
    // frame is needed yet. Disconnects clear selfToken, so real reconnects
    // still announce immediately; stale/lossy paths retry after this short
    // freshness window instead of being hidden forever.
    if (visible && this.selfToken && Date.now() - this.lastVisibleAnnounceAckAt < 10_000) return Promise.resolve();
    diag('presence.control', visible, reason);
    const promise = this.performAnnounce(visible);
    this.announceInFlight = { visible, promise };
    if (visible) {
      this.visibleAnnounceInFlight = promise;
      void promise.finally(() => {
        if (this.visibleAnnounceInFlight === promise) this.visibleAnnounceInFlight = null;
      });
    }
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
    // Visibility is OFF only when the person turned Nearby off:
    // never announce. If a keepalive fires after that choice, withdraw so the
    // server's TTL drops us fast instead of leaving us listed.
    if (!visible) {
      // The first visible announce performs asynchronous key work before its
      // frame is written. A withdrawal written before that frame would be
      // applied backwards by the ordered socket (withdraw → announce), leaving
      // the supposedly hidden device present. Closeout therefore waits for
      // the announce it is closing, then re-reads the user's latest choice:
      // a quick Off → On toggle means the final state is visible and no
      // withdrawal should be written at all.
      const priorVisible = this.visibleAnnounceInFlight;
      if (priorVisible) await priorVisible.catch(() => {});
      if (!latest() || isPresenceVisible()) return;
      // Hiding is a decision about requests already on the table too. Emit
      // the declines before the withdrawal on the same ordered socket, then
      // close local UI through the same closeout listener an inviter-cancel
      // uses. A sender must never wait thirty seconds for a device its user
      // already hid.
      this.declineIncomingInvitations();
      await this.waitForAnswerEmissions();
      if (!latest() || isPresenceVisible()) return;
      this.selfToken = null;
      this.clearTimer();
      this.clearPendingInvites(true); // withdrawal burns their server records too
      // Visibility Off still uses this idempotent withdraw as a closeout:
      // an announce acknowledgement may have been lost after the server wrote
      // presence, and this is what guarantees the stale row dies quickly.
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
    let trustAnnouncement: TrustAnnouncementWire | null = null;
    try {
      const trust = await import('./nearbyTrust');
      trustAnnouncement = await trust.createTrustAnnouncement(getOrCreateDeviceId());
    } catch { /* presence remains useful without trust recognition */ }
    // High-entropy detection can take up to ~1s on Chromium; discovery must
    // not wait for it — warm the cache in the background and announce with
    // the honest sync snapshot (UA + any cached UA-CH + overrides).
    void detectLocalDeviceProfileAsync().catch(() => {});
    const profile = getLocalDeviceProfileSync();
    if (this.socket !== socket) return;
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
        const model = String(profile.model ?? '').trim();
        const announceName = model && isGenericDeviceName(this.name) ? model : this.name;
        socket.emit('presence_announce', {
          deviceId: getOrCreateDeviceId(),
          name: announceName,
          // Display hints for the detection overlay — servers validate+strip.
          kind: profile.kind,
          browser: profile.browser,
          model: model || undefined,
          ...(trustAnnouncement ? { trust: trustAnnouncement } : {}),
        }, (res: { success?: boolean; ok?: boolean; token?: string; devices?: unknown; error?: string; code?: string }) => {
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
            this.lastVisibleAnnounceAckAt = Date.now();
            this.selfToken = res.token;
            // The ack itself carries the current pool: render it through the
            // exact same path as a broadcast. Discovery no longer waits on a
            // broadcast frame at all — the answer to the announce IS the
            // first list, inside the same reliable round trip.
            if (Array.isArray((res as { devices?: unknown }).devices)) {
              this.onList({ devices: (res as { devices?: unknown }).devices });
            }
            // A list broadcast may have raced ahead of this ack. It was
            // already parsed when parked; filtering the array directly avoids
            // treating that array as the wire envelope and losing every row.
            if (this.pendingList) {
              const pending = this.pendingList;
              this.setPresenceList(pending);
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
