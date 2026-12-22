import type { SignalingSocket } from './socket';
import { devLog } from './devlog';

/** Must match PROTOCOL_VERSION in worker/src/room.ts. */
const PROTOCOL_VERSION = 1;

/**
 * CloudflareSocket — the browser side of the Cloudflare Workers signaling
 * transport. Exposes the exact socket.io-style surface the app already uses
 * (`on`/`once`/`off`/`emit` with ack callbacks, `connected`, `connect`,
 * `connect_error`, `disconnect`), but speaks the Worker's minimal protocol:
 *
 *   client → server:  {"id","event","payload"}        (JSON text frames)
 *                     raw binary frames = relay data  (encrypted chunks)
 *   server → client:  {"type":"ack","id","ok",...}    or
 *                     {"type":"event","event","payload"}
 *                     raw binary frames = relay data
 *
 * One room WebSocket is opened per command (create/join/resume); it stays open
 * as the session's signaling channel. Transport drops auto-reopen to the same
 * room and re-send `resume_room` so the peer can re-establish WebRTC — the
 * room-level equivalent of socket.io's connectionStateRecovery.
 */

type Handler = (...args: any[]) => void;

const WS_OPEN_TIMEOUT = 5000;
const LEGACY_RELAY_BINARY_FRAME_LIMIT = 126 * 1024;
// Binary targeting shipped after the Worker raised RELAY_BIN_MAX to 132 KiB,
// so that capability is also a safe legacy fallback for the frame budget.
const TARGETING_RELAY_BINARY_FRAME_LIMIT = 132 * 1024;
// Bound native memory without serializing every relay frame behind a
// drain-to-zero timer. The watermark is the bandwidth-delay product of the
// measured drain rate and one second — because a backgrounded tab can only
// re-check the buffer when a clamped timer fires (once a second) or incoming
// traffic wakes it, so the in-flight budget must cover a full second of
// drain or the clamp, not the network, becomes the cap. The same one-second
// construction bounds EOF-confirmation lag to about a second on every
// network instead of growing with the watermark: fast drains earn a large
// budget, slow drains shrink back toward the floor.
const RELAY_BUFFER_MIN_WATER = 1024 * 1024;
const RELAY_BUFFER_MAX_WATER = 12 * 1024 * 1024;

function uuid(): string {
  return crypto.randomUUID();
}

export class CloudflareSocket implements SignalingSocket {
  connected = false;
  readonly connectsOnDemand: boolean = true;

  private listeners = new Map<string, Set<Handler>>();
  private pending = new Map<string, { resolve: (res: any) => void; ws: WebSocket }>();
  private reqSeq = 0;
  private binaryFrom: string | undefined;
  private binaryTargets = false;
  private stickyBinaryTargets = false;
  private lastBinaryTarget: string | null = null;
  private binaryFrameBytes = LEGACY_RELAY_BINARY_FRAME_LIMIT;

  private httpBase: string; // https://host (for POST /lookup)
  private discoveryAbort: AbortController | null = null;
  private wsBase: string;   // wss://host/ws (for the room socket)
  private ws: WebSocket | null = null;
  private openingRoom: { roomId: string; promise: Promise<WebSocket> } | null = null;
  private currentRoom: string | null = null;
  private confirmedRoom: string | null = null;
  private lastSecret: string | null = null;
  /** v2 rooms cannot be re-seated by replaying a secret — proofs are
   *  single-use, minted fresh per attempt. SessionContext installs this
   *  hook so the transport-level reconnect path can ask the enrolment
   *  layer for a valid resume payload instead of silently doing nothing. */
  resumePayloadProvider: ((roomId: string) => Promise<Record<string, unknown> | null>) | null = null;
  private lastParticipantId: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private stopped = false;
  private relayTail: Promise<void> = Promise.resolve();
  private nextRelayTextAt = 0;

  constructor(endpoint: string, private onRepeatedLobbyFailure?: () => void, private bootProbe?: Promise<void>) {
    const normalized = endpoint.replace(/\/+$/, '').replace(/\/ws$/i, '');
    this.wsBase = normalized.replace(/^http/, 'ws') + '/ws';
    this.httpBase = normalized.replace(/^ws/, 'http');
    devLog('Cloudflare signaling transport ready at', this.httpBase);
    // Command-ready from the start: this transport has no long-lived
    // connection — the room WebSocket opens lazily on the first command
    // (create/join/resume). Report `connected` immediately and still emit
    // 'connect' so any listener attached synchronously sees it. Without
    // this, SessionContext's ensureSocketConnected would wait for a
    // 'connect' event that already fired and hang until its 10s timeout,
    // showing "Couldn't reach ShareTexts." before the room socket is even
    // opened. Failures surface via connect_error / ack timeouts.
    this.connected = true;
    queueMicrotask(() => this.emitLocal('connect'));

    // Auto-reconnect when the user returns to the tab. Mobile browsers and
    // Firefox aggressively suspend background tabs, killing the WS without
    // firing onclose promptly. This handler catches the common case where
    // the socket died while the user was away and transparently resumes.
    if (typeof document !== 'undefined') {
      this._onVisibility = () => {
        if (document.visibilityState === 'visible' && this.canRecoverRoom()) {
          // Only reconnect if the WS is actually dead — a quick readyState
          // check avoids unnecessary re-opens during normal flow.
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            devLog('CloudflareSocket: tab visible but WS closed — reconnecting');
            void this.openRoom(this.currentRoom!).catch(() => { /* scheduleReconnect handles failure */ });
          }
        }
      };
      document.addEventListener('visibilitychange', this._onVisibility);
    }
    if (typeof window !== 'undefined') {
      this._onOnline = () => {
        if (!this.canRecoverRoom()) return;
        this.reconnectAttempts = 0;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          devLog('CloudflareSocket: browser online — reconnecting immediately');
          void this.openRoom(this.currentRoom!).catch(() => this.scheduleReconnect());
        }
      };
      window.addEventListener('online', this._onOnline);
    }
  }

  private _onVisibility: (() => void) | null = null;
  private _onOnline: (() => void) | null = null;

  /**
   * Point the transport at a different signaling worker — the boot probe's
   * verdict when the baked-in URL turns out stale (older deploy, missing
   * protocol features). Bases are swapped immediately; every FUTURE dial
   * (room opens, lobby opens, reconnects) re-reads them, so nothing else
   * needs to know. A live lobby socket is dropped so the presence layer's
   * 'connect' re-announce re-dials against the new base; an OPEN ROOM
   * socket is left alone — a live transfer outlives the probe, and its
   * next reconnect lands on the new base anyway.
   */
  retarget(endpoint: string): void {
    const normalized = endpoint.replace(/\/+$/, '').replace(/\/ws$/i, '');
    const wsBase = normalized.replace(/^http/, 'ws') + '/ws';
    if (wsBase === this.wsBase) return;
    this.wsBase = wsBase;
    this.httpBase = normalized.replace(/^ws/, 'http');
    devLog('CloudflareSocket: retargeted to', this.httpBase);
    const lobby = this.lobbyWs;
    if (lobby && lobby.readyState !== WebSocket.CLOSED && lobby.readyState !== WebSocket.CLOSING) {
      this.lobbyWs = null;
      this.lobbyOpening = null;
      try { lobby.close(); } catch { /* noop */ }
    }
    // Presence listeners treat 'connect' as "announce again" — fire it
    // UNCONDITIONALLY: the common case is a lobby that already FAILED against
    // the stale worker (no lobbyWs to close), and without this nudge nothing
    // re-dials until the next keepalive. In a room, presence is detached, so
    // the extra event is inert.
    this.emitLocal('connect');
  }

  // ---- SignalingSocket surface -------------------------------------------

  /** Unlike `connected` (command-ready even before the lazy first dial), this
   *  is specifically the open room WebSocket that carries signaling and relay. */
  roomTransportReady(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.connected;
  }

  on(event: string, listener: Handler): this {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
    // Replay what arrived before anybody was listening. The gapless-relay
    // flush lands within milliseconds of the resume ack — long before the
    // link machinery hydrates — and the worker DELETES what it flushes, so a
    // frame dropped here is gone forever. The backlog holds them exactly once
    // and in order; the router's own sequence dedupe absorbs any overlap with
    // a live re-delivery.
    if (event === 'relay_message' && this.relayBacklog.length) {
      const pending = this.relayBacklog.splice(0, this.relayBacklog.length);
      queueMicrotask(() => { for (const frame of pending) this.emitLocal('relay_message', frame); });
    }
    return this;
  }

  once(event: string, listener: Handler): this {
    const wrapped: Handler = (...args) => {
      this.off(event, wrapped);
      listener(...args);
    };
    this.on(event, wrapped);
    return this;
  }

  off(event: string, listener?: Handler): this {
    if (!listener) {
      this.listeners.delete(event);
      return this;
    }
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: any[]): this {
    const cb = typeof args[args.length - 1] === 'function' ? (args.pop() as (r: any) => void) : undefined;
    const payload = args[0];

    if (event === 'create_room') {
      void this.createRoom(payload, cb);
    } else if (event === 'join_with_code') {
      void this.joinWithCode(payload, cb);
    } else if (event === 'join_with_link') {
      void this.joinWithLink(payload, cb);
    } else if (event === 'resume_room') {
      void this.resumeRoom(payload, cb);
    } else if (event === 'signal') {
      void this.sendSignal(payload);
    } else if (event === 'key_wrap') {
      void this.sendKeyWrap(payload);
    } else if (event === 'relay_message') {
      void this.sendRelay(payload).catch(() => { /* legacy fire-and-forget API */ });
    } else if (event === 'close_room') {
      void this.sendClose();
    } else if (event === 'leave_room') {
      void this.leaveSilently();
    } else if (event === 'stay_connected_enable' || event === 'stay_connected_disable') {
      // Stay Connected rides the room socket; the worker acknowledges the
      // command and echoes the room-wide state back as stay_connected_state.
      void this.sendStayConnected(event === 'stay_connected_enable', cb);
    } else if (event === 'presence_announce' || event === 'presence_withdraw' ||
               event === 'presence_update' || event === 'presence_invite' ||
               event === 'presence_invite_cancel' || event === 'presence_invite_result') {
      // Lobby (nearby discovery) events ride their own dedicated WebSocket —
      // this transport keeps the room socket and the lobby socket separate,
      // exactly like the socket.io server keeps the 'presence' room separate.
      void this.lobbyRequest(event, payload, cb);
    }
    return this;
  }

  // ---- room socket management --------------------------------------------

  private openRoom(roomId: string, forClose = false): Promise<WebSocket> {
    if (this.ws?.readyState === WebSocket.OPEN && this.currentRoom === roomId) return Promise.resolve(this.ws);
    if (!forClose && this.openingRoom?.roomId === roomId) return this.openingRoom.promise;
    const promise = this.connectRoom(roomId, forClose);
    if (forClose) return promise;
    const attempt = { roomId, promise };
    this.openingRoom = attempt;
    const release = () => { if (this.openingRoom === attempt) this.openingRoom = null; };
    void promise.then(release, () => {
      release();
      // Retry an acknowledged live room, not a rejected first restoration.
      if (this.currentRoom === roomId) this.scheduleReconnect();
    });
    return promise;
  }

  private async connectRoom(roomId: string, forClose = false): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.currentRoom === roomId) {
      return this.ws;
    }
    // Never dial-stab a stale worker during boot: if the endpoint probe is
    // still deciding (a build can bake an old worker URL), wait for it so
    // the FIRST room dial already targets the winning base. A live room
    // socket short-circuits above — an in-flight transfer is never stalled.
    if (this.bootProbe) { try { await this.bootProbe; } catch { /* probe failure must not block connecting */ } }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeWs();
    this.currentRoom = roomId;

    return new Promise<WebSocket>((resolve, reject) => {
      // A pid identifies the returning DEVICE; the Worker issues a fresh
      // internal connection ID for each accepted WebSocket so a client-supplied
      // query parameter can never claim or collide with an existing room seat.
      const ws = new WebSocket(`${this.wsBase}?room=${roomId}`);
      // Binary frames are encrypted relay chunks — deliver them as ArrayBuffer,
      // not the default Blob, so the transfer layer can decrypt them. (Browsers
      // hand binary frames to onmessage as Blob unless binaryType is set.)
      ws.binaryType = 'arraybuffer';
      let opened = false;
      let failed = false;

      const fail = () => {
        if (failed) return;
        failed = true;
        // A room dial that cannot even open is the transport's health signal:
        // a stale/redirecting baked worker fails EVERY WebSocket handshake
        // ("Unexpected response code: 200"), so retrying against it is futile.
        // Ask socket.ts to re-probe the known endpoints and retarget — the
        // 30s throttle there keeps a flaky network from looping.
        try { this.onRepeatedLobbyFailure?.(); } catch { /* noop */ }
        void this.classifyFailure().then((msg) => {
          this.emitLocal('connect_error', { message: msg });
          reject(new Error(msg));
        });
      };

      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* noop */ }
        fail();
      }, WS_OPEN_TIMEOUT);

      ws.onopen = () => {
        clearTimeout(timer);
        if ((!forClose && this.stopped) || this.currentRoom !== roomId) {
          try { ws.close(1000, 'stopped'); } catch { /* noop */ }
          reject(new Error('Room closed before connect'));
          return;
        }
        opened = true;
        this.ws = ws;
        if (forClose) {
          resolve(ws);
          return;
        }
        this.connected = true;
        this.reconnectAttempts = 0;
        this.emitLocal('connect');
        // Transport-level recovery: re-seat an already-confirmed room so the
        // peer re-offers. Initial create/join/resume commands send their own
        // tracked request right after openRoom() resolves; firing an untracked
        // resume_room before that ack flushes Worker gap frames before the app
        // has even created its PeerManager.
        if (this.confirmedRoom === this.currentRoom && this.lastSecret && this.currentRoom) {
          this.sendJson(ws, 'resume_room', { roomId: this.currentRoom, secret: this.lastSecret, pid: this.lastParticipantId, reconnect: true });
        } else if (this.confirmedRoom === this.currentRoom && !this.lastSecret && this.currentRoom && this.resumePayloadProvider) {
          const rid = this.currentRoom;
          void this.resumePayloadProvider(rid).then(payload => {
            if (payload && ws.readyState === WebSocket.OPEN) {
              this.emit('resume_room', payload, (r?: { success?: boolean; roster?: unknown }) => {
                if (r?.success && r.roster) this.emitLocal('room_resumed', { roomId: rid, roster: r.roster });
              });
            }
          }).catch(() => { /* the session-level reseat cadence is the backstop */ });
        }
        resolve(ws);
      };
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        // The one wake source a backgrounded tab never throttles: every
        // arriving frame re-checks the send buffer early instead of waiting
        // out a clamped timer.
        this.wakeDrainCheck();
        this.handleMessage(ev.data);
      };
      ws.onclose = () => {
        this.failPendingForSocket(ws);
        if (opened && this.ws !== ws) return;
        if (this.ws === ws) this.binaryFrom = undefined;
        if (this.ws === ws) this.ws = null;
        this.connected = false;
        this.emitLocal('disconnect', 'transport close');
        if (opened) {
          if (!this.stopped) this.scheduleReconnect();
        } else {
          // Handshake rejected (e.g. origin not allowlisted, worker down).
          fail();
        }
      };
      ws.onerror = () => { /* fail() runs on the close that follows */ };
    });
  }

  /**
   * Figure out WHY the room WebSocket failed to open so the UI can say
   * something specific. Probes GET /health (CORS-enabled):
   *   200 → worker is reachable and this origin is allowlisted; the WS
   *         failure is something else → generic unreachable message.
   *   403 → the worker answered but rejected this origin → tell the user to
   *         add their site to ALLOWED_ORIGINS.
   *   throws / non-OK → unreachable (wrong URL, worker down, blocked by the
   *         browser, DNS) → generic unreachable message.
   */
  private async classifyFailure(): Promise<string> {
    const generic = "Couldn't reach ShareTexts.";
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${this.httpBase}/health`, {
        method: 'GET',
        credentials: 'omit',
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 403) {
        return "ShareTexts's server rejected this browser. The site may need to be added to the server's allow list.";
      }
      if (res.ok) {
        return "ShareTexts's server is reachable but the connection dropped. Try again.";
      }
      return generic;
    } catch (err) {
      if (err && err.name === "AbortError") {
        return "ShareTexts's server responded slowly. Try again in a moment.";
      }
      return generic;
    }
  }

  private canRecoverRoom(): boolean {
    return !this.stopped && !!this.currentRoom && this.confirmedRoom === this.currentRoom;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || !this.canRecoverRoom()) return;
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 10000);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.canRecoverRoom()) return;
      void this.openRoom(this.currentRoom!).catch(() => this.scheduleReconnect());
    }, delay);
  }

  private failPendingForSocket(ws: WebSocket) {
    for (const [id, entry] of [...this.pending]) {
      if (entry.ws !== ws) continue;
      this.pending.delete(id);
      entry.resolve({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
    }
  }

  private closeWs() {
    this.binaryFrom = undefined;
    this.binaryTargets = false;
    this.stickyBinaryTargets = false;
    this.lastBinaryTarget = null;
    this.binaryFrameBytes = LEGACY_RELAY_BINARY_FRAME_LIMIT;
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      this.failPendingForSocket(old);
      try { old.close(1000, 'replaced'); } catch { /* noop */ }
    }
  }

  // ---- protocol ----------------------------------------------------------

  private sendJson(ws: WebSocket, event: string, payload?: unknown) {
    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id: `${Date.now().toString(36)}-${this.reqSeq++}`, event, payload }));
  }

  private async request(roomId: string, event: string, payload: unknown): Promise<any> {
    const membership = ['create_room', 'join_with_code', 'join_with_link', 'resume_room'].includes(event);
    if (membership) this.stopped = false;
    const ws = await this.openRoom(roomId);
    const id = `${Date.now().toString(36)}-${this.reqSeq++}`;
    return new Promise<any>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
      }, WS_OPEN_TIMEOUT + 4000);
      const settle = (res: any) => {
        clearTimeout(timer);
        resolve(res);
      };
      this.pending.set(id, { resolve: settle, ws });
      try {
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id, event, payload }));
      } catch {
        if (this.pending.delete(id)) settle({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
      }
    });
  }

  private handleMessage(data: any) {
    if (typeof data === 'string') {
      let msg: any;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg?.type === 'ack') {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          entry.resolve(msg.ok ? { success: true, ...msg } : { success: false, code: msg.code, error: msg.message || 'Something went wrong' });
        }
      } else if (msg?.type === 'error') {
        this.emitLocal('error', { code: msg.code, message: msg.message });
      } else if (msg?.type === 'event') {
        if (msg.event === 'relay_capabilities') {
          this.binaryTargets = msg.payload?.binaryTargets === true;
          this.stickyBinaryTargets = msg.payload?.stickyBinaryTargets === true;
          const advertised = msg.payload?.binaryFrameBytes;
          this.binaryFrameBytes = Number.isFinite(advertised) && advertised > 0
            ? advertised
            : this.binaryTargets ? TARGETING_RELAY_BINARY_FRAME_LIMIT : LEGACY_RELAY_BINARY_FRAME_LIMIT;
        } else if (msg.event === 'relay_binary') {
          this.binaryFrom = typeof msg.payload?.from === 'string' && msg.payload.from ? msg.payload.from : undefined;
        } else {
          this.emitLocal(msg.event, msg.payload);
        }
      }
    } else if (data instanceof Blob) {
      // Fallback: if binaryType was somehow not honoured, the frame arrives
      // as a Blob — convert it so relay chunks still decrypt.
      const from = this.binaryFrom;
      this.binaryFrom = undefined;
      void data.arrayBuffer().then(buf => this.emitLocal('relay_message', { from, data: buf }));
    } else {
      // Binary frame — relay data (an encrypted text/file chunk).
      const from = this.binaryFrom;
      this.binaryFrom = undefined;
      this.emitLocal('relay_message', { from, data });
    }
  }

  /** Frames nobody is listening for yet — see the replay note in on().
   *  Bounded like the worker's own mailbox: an overflow means the link layer
   *  never came up at all, and the oldest frames are the least re-requestable. */
  private relayBacklog: unknown[] = [];

  private emitLocal(event: string, payload?: unknown) {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) {
      if (event === 'relay_message' && payload !== undefined) {
        if (this.relayBacklog.length < 512) this.relayBacklog.push(payload);
      }
      return;
    }
    for (const h of [...set]) h(payload);
  }

  // ---- command handlers --------------------------------------------------

  /**
   * Gate for every HTTP/direct command: never let a command touch the network
   * before the boot probe has decided which worker is current. The room and
   * lobby sockets await the probe inside their open paths; a code JOIN's
   * `/lookup` used to skip it — on a fresh page load it could query a stale,
   * redirecting worker (which 404s the room) and tell the user "Invalid or
   * expired code" for a perfectly fresh code. That was the production
   * "pairing sometimes just fails" bug.
   */
  private async settleProbe(): Promise<void> {
    if (this.bootProbe) { try { await this.bootProbe; } catch { /* probe failure must not block commands */ } }
  }

  private async createRoom(payload?: { roomId?: string; secret?: string; createdAt?: number; pid?: string }, cb?: (r: any) => void) {
    try {
      await this.settleProbe();
      const roomId = payload?.roomId || uuid();
      const res = await this.request(roomId, 'create_room', payload);
      if (res.success) { this.confirmedRoom = roomId; this.lastSecret = res.secret; this.lastParticipantId = res.myParticipantId ?? payload?.pid ?? null; }
      else if (this.confirmedRoom === roomId) { this.confirmedRoom = null; }
      cb?.(res);
    } catch {
      cb?.({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
    }
  }

  private async joinWithCode(payload: { code?: string; pid?: string } | undefined, cb?: (r: any) => void) {
    this.cancelPendingJoin();
    const controller = new AbortController();
    this.discoveryAbort = controller;
    try {
      await this.settleProbe();
      const code = payload?.code;
      if (typeof code !== 'string') return cb?.({ success: false, error: 'Invalid or expired code' });
      const { discoveryFetch } = await import('./discoveryPow');
      const res = await discoveryFetch('room-code', `${this.httpBase}/lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const reason = res.status === 404 ? 'INVITATION_PENDING'
          : res.status === 429 ? 'RATE_LIMITED'
            : res.status === 428 || res.status >= 500 ? 'UNREACHABLE' : 'INVALID_CODE';
        return cb?.({ success: false, code: reason, error: reason === 'UNREACHABLE' ? "Couldn't reach ShareTexts." : 'Invalid or expired code' });
      }
      const found = (await res.json()) as { roomId?: string };
      if (!found.roomId) return cb?.({ success: false, error: 'Invalid or expired code' });
      // Forward the joiner's full enrolment payload (v2 signPub/version
      // fields included) — the worker validates; the transport never edits.
      const joined = await this.request(found.roomId, 'join_with_code', { ...payload, code });
      if (joined.success) { this.confirmedRoom = found.roomId; this.lastSecret = joined.secret; this.lastParticipantId = joined.myParticipantId ?? payload?.pid ?? null; }
      else if (this.confirmedRoom === found.roomId) { this.confirmedRoom = null; }
      cb?.(joined);
    } catch {
      cb?.({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
    } finally {
      if (this.discoveryAbort === controller) this.discoveryAbort = null;
    }
  }

  private async joinWithLink(payload: { roomId?: string; secret?: string; linkSecret?: string; pid?: string } | undefined, cb?: (r: any) => void) {
    try {
      await this.settleProbe();
      const roomId = payload?.roomId;
      // v2 link enrolments carry a linkSecret + signPub instead of the room
      // secret — require an address, not a credential shape; the worker
      // decides which generation the room is and validates accordingly.
      if (!roomId || (!payload?.secret && !payload?.linkSecret)) return cb?.({ success: false, error: 'Invalid session' });
      const res = await this.request(roomId, 'join_with_link', { ...payload, roomId });
      if (res.success) { this.confirmedRoom = roomId; this.lastSecret = res.secret; this.lastParticipantId = res.myParticipantId ?? payload?.pid ?? null; }
      else if (this.confirmedRoom === roomId) { this.confirmedRoom = null; }
      cb?.(res);
    } catch {
      cb?.({ success: false, error: "Couldn't reach ShareTexts." });
    }
  }

  private async resumeRoom(payload: { roomId?: string; secret?: string; pid?: string; reconnect?: boolean } | undefined, cb?: (r: any) => void) {
    try {
      await this.settleProbe();
      const roomId = payload?.roomId;
      const secret = payload?.secret;
      const isV2Proof = (payload as { v?: unknown } | undefined)?.v === 2;
      if (!roomId || (!secret && !isV2Proof)) return cb?.({ success: false, error: 'Session expired' });
      if (secret) this.lastSecret = secret;
      this.lastParticipantId = payload?.pid ?? (roomId === this.currentRoom ? this.lastParticipantId : null);
      // v2 proof payloads forward verbatim (pid/time/nonce/sig are the
      // resume); legacy rooms keep the exact pid-reclaim shape as before.
      const res = await this.request(roomId, 'resume_room', isV2Proof
        ? { ...payload, roomId }
        : { roomId, secret, ...(this.lastParticipantId ? { pid: this.lastParticipantId } : {}), ...(payload?.reconnect === true ? { reconnect: true } : {}) });
      if (res.success) { this.confirmedRoom = roomId; }
      else if (this.confirmedRoom === roomId && res.code !== 'UNREACHABLE') { this.confirmedRoom = null; }
      cb?.(res);
    } catch {
      cb?.({ success: false, error: "Couldn't reach ShareTexts." });
    }
  }

  /**
   * Re-anchor the pairing-code window so the countdown starts fresh at 40s.
   * Returns the new anchor (createdAt) on success.
   */
  async refreshCode(roomId: string, secret: string, proofPayload?: Record<string, unknown>): Promise<{ success: boolean; createdAt?: number }> {
    try {
      await this.settleProbe();
      const res = await this.request(roomId, 'refresh_code', proofPayload ?? { roomId, secret });
      return { success: !!res?.success, createdAt: res?.createdAt };
    } catch {
      return { success: false };
    }
  }

  async rotateLink(roomId: string, payload: Record<string, unknown>): Promise<{ success: boolean }> {
    try {
      await this.settleProbe();
      const res = await this.request(roomId, 'rotate_link', payload);
      return { success: !!res?.success };
    } catch {
      return { success: false };
    }
  }

  private async sendKeyWrap(payload: { roomId?: string; wrap?: unknown } | undefined) {
    if (!payload?.roomId || !this.currentRoom) return;
    try {
      const ws = await this.openRoom(payload.roomId);
      this.sendJson(ws, 'key_wrap', { wrap: payload.wrap });
    } catch {
      /* the brokerage is a courtesy — best-effort, exactly like signaling */
    }
  }

  private async sendSignal(payload: { roomId?: string; to?: string; signal?: unknown } | undefined) {
    if (!payload?.roomId || !this.currentRoom) return;
    try {
      const ws = await this.openRoom(payload.roomId);
      this.sendJson(ws, 'signal', { to: payload.to, signal: payload.signal });
    } catch {
      /* signaling is best-effort */
    }
  }

  private drainWaiters = new Set<() => void>();
  // Measured socket drain rate in bytes/second; zero until a full-buffer
  // episode provides a valid sample. Only ever read while the buffer IS
  // backed up, so a stale estimate can never starve a fast lane.
  private relayDrainBps = 0;
  // EMA of the drain loop's actual wake interval. This is the number that
  // decides how much in-flight budget the lane needs: a foreground tab wakes
  // in milliseconds and a small buffer is plenty; a backgrounded tab wakes
  // once a second and the same small buffer becomes the throughput cap.
  // Sizing the watermark by the OBSERVED interval keeps foreground memory
  // exactly as lean as it always was while a clamped tab automatically
  // carries the second of drain it is physically unable to re-check inside.
  private relayWakeMs = 10;

  private drainWater(): number {
    const rate = this.relayDrainBps > 0 ? this.relayDrainBps : 8 * 1024 * 1024;
    return Math.min(RELAY_BUFFER_MAX_WATER, Math.max(RELAY_BUFFER_MIN_WATER, rate * (this.relayWakeMs / 1000)));
  }

  private wakeDrainCheck(): void {
    for (const wake of [...this.drainWaiters]) wake();
  }

  // The drain check re-reads the wall-clock buffer level either way, so an
  // early wake only stops a clamped timer from idling a lane whose backlog
  // already drained — it never inflates the rate.
  private waitDrainCheck(): Promise<void> {
    return new Promise(resolve => {
      const wake = () => { clearTimeout(timer); this.drainWaiters.delete(wake); resolve(); };
      const timer = setTimeout(wake, 10);
      this.drainWaiters.add(wake);
    });
  }

  relayBinaryFrameLimit(): number {
    return this.binaryFrameBytes;
  }

  sendRelay(payload: { roomId?: string; to?: string; data?: string | ArrayBuffer } | undefined, signal?: AbortSignal): Promise<void> {
    if (!payload?.roomId) return Promise.resolve();
    const roomId = payload.roomId;
    const queued = this.relayTail.then(async () => {
      if (signal?.aborted) throw signal.reason;
      if (this.stopped || (this.currentRoom && this.currentRoom !== roomId)) throw new Error('Relay room changed');
      const ws = await this.openRoom(payload.roomId);
      if (signal?.aborted) throw signal.reason;
      if (ws.readyState !== 1) throw new Error('Relay disconnected');
      if (typeof payload.data === 'string') {
        // The Worker permits 120 text frames/10s per connection. Share an
        // 8/s lane across peers, leaving room for ICE and room commands.
        const delay = this.nextRelayTextAt - performance.now();
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        if (signal?.aborted) throw signal.reason;
        if (ws.readyState !== 1) throw new Error('Relay disconnected');
        this.nextRelayTextAt = performance.now() + 125;
        this.sendJson(ws, 'relay_message', { to: payload.to, data: payload.data });
      } else if (payload.data instanceof ArrayBuffer) {
        if (this.binaryTargets) {
          const target = typeof payload.to === 'string' && payload.to ? payload.to : null;
          const legacyHint = !this.stickyBinaryTargets && target !== null;
          const stickyTransition = this.stickyBinaryTargets && target !== this.lastBinaryTarget;
          if (legacyHint || stickyTransition) {
            // Old Workers treat a hint as one-shot, so uncapable connections
            // keep the legacy hint-every-frame behavior. Sticky Workers retain
            // it; the extra `sticky` field is ignored by the old protocol.
            this.sendJson(ws, 'relay_binary_target', { to: target, sticky: true });
            if (this.stickyBinaryTargets) this.lastBinaryTarget = target;
          }
        }
        ws.send(payload.data);
      }
      // Pipeline inside a small bounded native queue instead of serializing
      // every frame behind drain-to-zero. EOF confirmation can trail socket
      // acceptance by at most this watermark — never by the rest of a file.
      // Keep target hint + binary atomic.
      let buffered = ws.bufferedAmount;
      let progressedAt = performance.now();
      while (ws.bufferedAmount > this.drainWater()) {
        if (ws.readyState !== 1 || this.ws !== ws) throw new Error('Relay disconnected');
        const before = performance.now();
        await this.waitDrainCheck();
        const now = performance.now();
        // A single long wake is proof of a clamped scheduler, never noise —
        // snap up immediately instead of converging through seconds of
        // starvation. Decay back down gradually, since short wakes can be
        // either a fast foreground tab or just a lucky early event.
        this.relayWakeMs = now - before > this.relayWakeMs * 2
          ? now - before
          : this.relayWakeMs * 0.7 + (now - before) * 0.3;
        const drained = buffered - ws.bufferedAmount;
        // A rate sample is only valid when the buffer was still non-empty at
        // the end of the interval: otherwise the network went idle waiting
        // for supply, and drained-per-time measures the supply, not the
        // drain. Discarding supply-limited samples is what lets a lane that
        // starts small grow its budget toward the true rate instead of
        // locking itself into the vicious circle of a tiny watermark.
        if (drained > 0 && now - before >= 5 && ws.bufferedAmount > 0) {
          const rate = drained / ((now - before) / 1000);
          this.relayDrainBps = this.relayDrainBps > 0
            ? this.relayDrainBps * 0.6 + rate * 0.4
            : rate;
          progressedAt = now;
        } else if (drained > 0) {
          progressedAt = now;
        } else if (now - progressedAt >= 30000) {
          this.closeWs();
          this.connected = false;
          this.emitLocal('disconnect', 'relay stalled');
          if (!this.stopped) this.scheduleReconnect();
          throw new Error('Relay stalled');
        }
        buffered = ws.bufferedAmount;
      }
    });
    this.relayTail = queued.catch(() => {});
    if (!signal) return queued;
    // Cancellation releases the caller immediately, but NOT the FIFO lane:
    // the skipped job must still stay behind any other recipient's flush.
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      queued.then(() => { signal.removeEventListener('abort', abort); resolve(); },
        error => { signal.removeEventListener('abort', abort); reject(error); });
    });
  }

  private async sendClose() {
    const roomId = this.currentRoom;
    if (!roomId) return;
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      const ws = await this.openRoom(roomId, true);
      if (this.stopped && this.currentRoom === roomId) this.sendJson(ws, 'close_room', undefined);
    } catch {
      /* nothing to close */
    } finally {
      // A later explicit join supersedes this asynchronous close attempt.
      if (this.stopped && this.currentRoom === roomId) {
        this.closeWs();
        this.currentRoom = null;
        this.confirmedRoom = null;
        this.lastSecret = null;
        this.lastParticipantId = null;
      }
    }
  }

  /** Stay Connected leave: tear the room session down WITHOUT the close_room
   *  frame — the room must survive for everyone still in it. To the server
   *  this reads exactly like an accidental tab-close: the seat disconnects,
   *  the promise keeps the room alive, and the rejoin card can bring this
   *  device back. Joining another room afterwards re-arms the transport
   *  (stopped resets on join), same as after a close. */
  private leaveSilently() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeWs();
    this.currentRoom = null;
    this.confirmedRoom = null;
    this.lastSecret = null;
    this.lastParticipantId = null;
  }

  /** Stay Connected: the worker acknowledges the flip on the room socket and
   *  echoes stay_connected_state to BOTH peers. The acknowledgement matters:
   *  without it the switch could paint a promise the service never accepted. */
  private async sendStayConnected(enabled: boolean, cb?: (r: any) => void) {
    const roomId = this.currentRoom;
    if (!roomId) return cb?.({ success: false, error: 'Room unavailable' });
    try {
      const res = await this.request(roomId, enabled ? 'stay_connected_enable' : 'stay_connected_disable', undefined);
      cb?.(res);
    } catch {
      cb?.({ success: false, error: "Couldn't reach ShareTexts." });
    }
  }

  cancelPendingJoin() { this.discoveryAbort?.abort(); }

  /** For tests / hard teardown. */
  destroy() {
    this.cancelPendingJoin();
    this.stopped = true;
    this.currentRoom = null;
    this.confirmedRoom = null;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this._onVisibility && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibility);
      this._onVisibility = null;
    }
    if (this._onOnline && typeof window !== 'undefined') {
      window.removeEventListener('online', this._onOnline);
      this._onOnline = null;
    }
    this.closeLobby();
    this.closeWs();
  }

  // ---- lobby (nearby discovery) -------------------------------------------

  private lobbyWs: WebSocket | null = null;
  private lobbyOpening: Promise<WebSocket> | null = null;
  private lobbyFailures = 0;

  /**
   * One request/response over the lobby WebSocket. Opens the lobby lazily and
   * keeps it open for the pool lifetime (withdraw closes it). Ack routing
   * reuses the room transport's pending map — ids are unique per request.
   */
  private async lobbyRequest(event: string, payload: unknown, cb?: (r: any) => void) {
    try {
      const ws = await this.openLobby();
      const id = `${Date.now().toString(36)}-${this.reqSeq++}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cb?.({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
      }, WS_OPEN_TIMEOUT + 4000);
      const settle = (res: any) => {
        clearTimeout(timer);
        cb?.(res);
      };
      this.pending.set(id, { resolve: settle, ws });
      try {
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id, event, payload }));
      } catch {
        if (this.pending.delete(id)) settle({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
      }
    } catch {
      cb?.({ success: false, code: 'UNREACHABLE', error: "Couldn't reach ShareTexts." });
    }
  }

  private async openLobby(): Promise<WebSocket> {
    if (this.lobbyWs && this.lobbyWs.readyState === WebSocket.OPEN) return this.lobbyWs;
    if (this.lobbyOpening) return this.lobbyOpening;
    // Same boot guard as the room socket: the lobby's first dial must not
    // race the endpoint probe and fail against a stale baked worker (the
    // production "nearby devices never load until reload" bug). The await
    // lives INSIDE the shared promise so concurrent callers can't both
    // pass the null check and double-dial.
    this.lobbyOpening = (async () => {
      if (this.bootProbe) { try { await this.bootProbe; } catch { /* probe failure must not block presence */ } }
      return new Promise<WebSocket>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(`${this.wsBase.replace(/\/ws$/, '')}/lobby`);
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        timer = null;
        try { ws.close(); } catch { /* noop */ }
        if (!settled) { settled = true; reject(new Error('lobby open timeout')); }
      }, WS_OPEN_TIMEOUT);
      ws.onopen = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        this.lobbyWs = ws;
        this.lobbyFailures = 0;
        settled = true;
        resolve(ws);
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') this.handleLobbyMessage(ev.data);
      };
      ws.onclose = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        this.failPendingForSocket(ws);
        if (this.lobbyWs === ws) this.lobbyWs = null;
        if (!settled) {
          settled = true;
          reject(new Error('lobby closed'));
          // A lobby that won't open is the transport's own health signal: two
          // consecutive failures mean the dialed worker is down/stale — tell
          // socket.ts to re-probe the endpoints and retarget if one is better.
          this.lobbyFailures++;
          if (this.lobbyFailures >= 2) {
            this.lobbyFailures = 0;
            try { this.onRepeatedLobbyFailure?.(); } catch { /* noop */ }
          }
        }
        // Presence listeners treat a socket drop as "device list gone" and a
        // subsequent 'connect' as "announce again" — mirror that only when no
        // room socket is live (in a room, presence is already stopped).
        if (!(this.ws && this.ws.readyState === WebSocket.OPEN)) {
          this.emitLocal('disconnect', 'lobby close');
        }
      };
      ws.onerror = () => { /* close handler rejects */ };
      });
    })();
    try {
      const ws = await this.lobbyOpening;
      return ws;
    } finally {
      this.lobbyOpening = null;
    }
  }

  private handleLobbyMessage(data: string) {
    let msg: any;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg?.type === 'ack') {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        entry.resolve(msg.ok ? { success: true, ...msg } : { success: false, code: msg.code, error: msg.message || 'Something went wrong' });
      }
    } else if (msg?.type === 'event') {
      this.emitLocal(msg.event, msg.payload);
    }
  }

  private closeLobby() {
    if (this.lobbyWs) {
      const old = this.lobbyWs;
      this.lobbyWs = null;
      this.failPendingForSocket(old);
      try { old.close(1000, 'gone'); } catch { /* noop */ }
    }
  }
}
