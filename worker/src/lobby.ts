import { DurableObject } from 'cloudflare:workers';
import { json, type Env } from './types';

/**
 * Lobby — the landing-page presence pool for the Cloudflare transport.
 *
 * Devices that are merely OPEN on ShareTexts (not seated in a room) connect
 * here on a second, tiny WebSocket and announce themselves so other nearby
 * devices can offer a one-tap connect. This mirrors the socket.io server's
 * presence pool (see server.ts) with the same privacy rules:
 *
 *   · entries are EPHEMERAL — they expire PRESENCE_TTL after the last
 *     keepalive announce, and expiry/withdrawal/close are broadcast;
 *   · browsers never see IPs or permanent identifiers: each device gets a
 *     rotating opaque token (sha256(deviceId + salt)); the deviceId itself
 *     never leaves the server;
 *   · discovery ≠ connection — selecting a device only relays an INVITATION
 *     which the other user must accept; acceptance carries the invitee's own
 *     fresh roomId+secret and is relayed point-to-point, so the actual
 *     connection always flows through the EXISTING create/join room path;
 *   · pool is capped — this is a pairing lobby, not a directory.
 *
 * One DO instance serves one NETWORK SHARD (idFromName('lobby:' + shard), see
 * shard.ts): presence is a handful of tiny JSON frames every ~45s per device,
 * and scoping by network is what makes "nearby" mean nearby. The shard id is
 * an HMAC of the network key against a daily salt — never the IP itself.
 */

const PRESENCE_TTL = 90_000;        // dies after 90s without a keepalive announce
const PRESENCE_SWEEP_MS = 30_000;   // sweep cadence (also expires + broadcasts removals)
const PRESENCE_MAX_DEVICES = 64;    // pool cap PER NETWORK SHARD (see shard.ts)
const PRESENCE_NAME_MAX = 32;
const SECRET_MAX = 64;
const SECRET_MIN = 16;
const INVITE_TTL_MS = 30_000;       // an unanswered invitation dies after 30s
/** Test-only override: browser gates need real expiry in seconds, not half a
 *  minute. Never set in production (wrangler.toml does not define it). */
function inviteTtlMs(env: Env): number {
  const override = Number(env.PRESENCE_INVITE_TTL_MS);
  return Number.isFinite(override) && override >= 1000 ? override : INVITE_TTL_MS;
}
const INVITE_RATE_PER_MIN = 10;     // per inviter — pairing is rare by nature
const NONCE_RE = /^[0-9a-f]{32}$/;  // crypto-random hex, binds invitation to result
const TAG_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_RE = /^[A-Za-z0-9_-]{80,160}$/;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{80,100}$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[0-9a-f]{32}$/;

interface TrustAnnouncement { salt: string; tag: string }
interface TrustInvite { key: string; challenge: string; peerTag?: string; proof?: string; automatic?: boolean }
interface TrustResult { key: string; proof?: string; untrusted?: boolean }

interface LobbyEntry {
  cid: string;          // live lobby WebSocket tag
  name: string;
  token: string;        // what other devices see — never the deviceId
  announcedAt: number;
  kind: string;         // display hint: phone | tablet | desktop
  browser: string;      // display hint: short browser label
  model: string;        // display hint: exact model where the web knows one
  trust?: TrustAnnouncement;
}

interface LobbyConnMeta {
  deviceId: string | null; // set once the socket announces
}

interface InvitationRecord {
  inviterToken: string;
  inviteeToken: string;
  nonce: string;
  createdAt: number;
  expiresAt: number;
}

interface WireMsg {
  v?: unknown;
  id?: string;
  event?: string;
  payload?: any;
}

/** Strip control chars and angle brackets; collapse whitespace; cap length. */
function sanitizeName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  const clean = s
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
    .replace(/[<>]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, PRESENCE_NAME_MAX);
  return clean || 'Unnamed device';
}

/** Display-hint validation: device kind + browser label ride the announce
 *  payload purely for the detection overlay. Everything else is stripped. */
const PRESENCE_KINDS = new Set(['phone', 'tablet', 'desktop']);
const PRESENCE_BROWSER_MAX = 20;
const PRESENCE_MODEL_MAX = 40;
function sanitizeKind(raw: unknown): string {
  return typeof raw === 'string' && PRESENCE_KINDS.has(raw) ? raw : 'desktop';
}
function sanitizeBrowser(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  return s.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, PRESENCE_BROWSER_MAX);
}
function sanitizeModel(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  return s.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, PRESENCE_MODEL_MAX);
}

/** Trust metadata is opaque here, but only exact bounded shapes may cross. */
function sanitizeTrustAnnouncement(raw: unknown): TrustAnnouncement | undefined {
  const p = raw as TrustAnnouncement | null;
  if (!p || typeof p.salt !== 'string' || !NONCE_RE.test(p.salt) ||
      typeof p.tag !== 'string' || !TAG_RE.test(p.tag)) return undefined;
  return { salt: p.salt, tag: p.tag };
}
function sanitizeTrustInvite(raw: unknown): TrustInvite | undefined {
  const p = raw as TrustInvite | null;
  if (!p || typeof p.key !== 'string' || !KEY_RE.test(p.key) ||
      typeof p.challenge !== 'string' || !NONCE_RE.test(p.challenge)) return undefined;
  if (p.peerTag !== undefined && (typeof p.peerTag !== 'string' || !TAG_RE.test(p.peerTag))) return undefined;
  if (p.proof !== undefined && (typeof p.proof !== 'string' || !SIGNATURE_RE.test(p.proof))) return undefined;
  if (p.automatic !== undefined && typeof p.automatic !== 'boolean') return undefined;
  return { key: p.key, challenge: p.challenge, ...(p.peerTag ? { peerTag: p.peerTag } : {}), ...(p.proof ? { proof: p.proof } : {}), ...(p.automatic !== undefined ? { automatic: p.automatic } : {}) };
}
function sanitizeTrustResult(raw: unknown): TrustResult | undefined {
  const p = raw as TrustResult | null;
  if (!p || typeof p.key !== 'string' || !KEY_RE.test(p.key)) return undefined;
  if (p.proof !== undefined && (typeof p.proof !== 'string' || !SIGNATURE_RE.test(p.proof))) return undefined;
  if (p.untrusted !== undefined && typeof p.untrusted !== 'boolean') return undefined;
  return { key: p.key, ...(p.proof ? { proof: p.proof } : {}), ...(p.untrusted !== undefined ? { untrusted: p.untrusted } : {}) };
}

export class Lobby extends DurableObject<Env> {
  /** Per-DO salt so tokens can't be precomputed; persisted so tokens stay
   *  stable across DO restarts within a pool lifetime (clients re-announce
   *  anyway, so rotation here is harmless). */
  private salt: string | null = null;
  private conns: Map<string, LobbyConnMeta> | null = null;

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return json({ error: 'expected websocket upgrade' }, 400);
    }
    const url = new URL(request.url);
    const cid = url.searchParams.get('cid') ?? crypto.randomUUID();
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [cid]);
    await this.ensureConns();
    this.conns!.set(cid, { deviceId: null });
    await this.ctx.storage.put('conn:' + cid, { deviceId: null } satisfies LobbyConnMeta);
    await this.ensureAlarm();
    // Hidden observers do not announce: give only this joining socket the
    // current list, without publishing it or waiting for a peer's keepalive.
    this.sendTo(cid, { type: 'event', event: 'presence_list', payload: { devices: await this.currentList() } });
    return new Response(null, { status: 101, webSocket: client });
  }

  private async ensureConns(): Promise<Map<string, LobbyConnMeta>> {
    if (!this.conns) {
      const list = await this.ctx.storage.list<LobbyConnMeta>({ prefix: 'conn:' });
      this.conns = new Map([...list.entries()].map(([k, v]) => [k.slice(5), v]));
    }
    return this.conns;
  }

  private async ensureSalt(): Promise<string> {
    if (this.salt) return this.salt;
    let salt = await this.ctx.storage.get<string>('salt');
    if (!salt) {
      salt = crypto.randomUUID() + crypto.randomUUID();
      await this.ctx.storage.put('salt', salt);
    }
    this.salt = salt;
    return salt;
  }

  private async tokenFor(deviceId: string): Promise<string> {
    const salt = await this.ensureSalt();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceId + salt));
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < 16; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return hex; // 32 hex chars — same shape as the socket.io server's tokens
  }

  private async cidOf(ws: WebSocket): Promise<string | null> {
    const conns = await this.ensureConns();
    for (const cid of conns.keys()) {
      if (this.ctx.getWebSockets(cid).includes(ws)) return cid;
    }
    return null;
  }

  private sendTo(cid: string, msg: unknown): boolean {
    const ws = this.ctx.getWebSockets(cid)[0];
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private ackOk(cid: string, id: string | undefined, data: Record<string, unknown>) {
    if (!id) return;
    this.sendTo(cid, { type: 'ack', id, ok: true, ...data });
  }

  private ackErr(cid: string, id: string | undefined, code: string, message: string) {
    if (!id) return;
    this.sendTo(cid, { type: 'ack', id, ok: false, code, message });
  }

  /** Push the current device list to visible devices only. Hidden sockets
   *  stay connected for control frames, but reciprocal discovery means they
   *  neither appear nor receive the list. Immediate, inside the current
   *  invocation: the old coalescing setTimeout could be evicted with the
   *  hibernating Durable Object before it ever fired — the broadcast was
   *  lost silently and discovery died until the next unrelated event, the
   *  production "nearby never finds anyone" flake. waitUntil extends the
   *  invocation so the write completes even if the isolate is reaped after
   *  the triggering frame answered. */
  private scheduleBroadcast() {
    this.ctx.waitUntil(this.broadcastNow());
  }

  private async currentList() {
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    return [...entries.values()]
      .sort((a, b) => a.announcedAt - b.announcedAt)
      .slice(0, PRESENCE_MAX_DEVICES)
      .map(e => ({ id: e.token, name: e.name, kind: e.kind, browser: e.browser, model: e.model, ...(e.trust ? { trust: e.trust } : {}) }));
  }

  private async broadcastNow() {
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    const list = [...entries.values()]
      .sort((a, b) => a.announcedAt - b.announcedAt)
      .slice(0, PRESENCE_MAX_DEVICES)
      .map(e => ({ id: e.token, name: e.name, kind: e.kind, browser: e.browser, model: e.model, ...(e.trust ? { trust: e.trust } : {}) }));
    const frame = JSON.stringify({ type: 'event', event: 'presence_list', payload: { devices: list } });
    for (const entry of entries.values()) {
      const ws = this.ctx.getWebSockets(entry.cid)[0];
      if (ws?.readyState === 1) {
        try { ws.send(frame); } catch { /* noop */ }
      }
    }
  }

  private async ensureAlarm() {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now() + PRESENCE_SWEEP_MS) {
      await this.ctx.storage.setAlarm(Date.now() + PRESENCE_SWEEP_MS);
    }
  }

  // ---- wire protocol ------------------------------------------------------

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return; // lobby speaks JSON only
    const cid = await this.cidOf(ws);
    if (!cid) return;

    let msg: WireMsg;
    try {
      msg = JSON.parse(message);
    } catch {
      return this.pushError(ws, 'INVALID_MESSAGE', 'Malformed message.');
    }
    if (msg.v !== 1) {
      return this.ackErr(cid, msg.id, 'UNSUPPORTED_VERSION', 'This app is out of date. Refresh to continue.');
    }

    switch (msg.event) {
      case 'presence_announce':
        return this.handleAnnounce(cid, msg.id, msg.payload);
      case 'presence_withdraw':
        return this.handleWithdraw(cid, msg.id);
      case 'presence_update':
        return this.handleUpdate(cid, msg.id, msg.payload);
      case 'presence_invite':
        return this.handleInvite(cid, msg.id, msg.payload);
      case 'presence_invite_cancel':
        return this.handleInviteCancel(cid, msg.id, msg.payload);
      case 'presence_invite_result':
        return this.handleInviteResult(cid, msg.id, msg.payload);
      default:
        return this.ackErr(cid, msg.id, 'INVALID_MESSAGE', 'Unknown message type.');
    }
  }

  private async handleAnnounce(cid: string, id: string | undefined, payload: any) {
    const deviceId = payload?.deviceId;
    if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid deviceId');
    }
    const name = sanitizeName(payload?.name);
    const now = Date.now();

    const conns = await this.ensureConns();

    // Same device re-announcing from a fresh socket (refresh): retire the old
    // socket's claim so there is exactly one entry per device.
    const oldEntry = await this.ctx.storage.get<LobbyEntry>('dev:' + deviceId);
    if (oldEntry && oldEntry.cid !== cid) {
      conns.delete(oldEntry.cid);
      await this.ctx.storage.delete('conn:' + oldEntry.cid);
    }

    // Pool cap — a pairing lobby, not a directory.
    if (!oldEntry) {
      const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
      if (entries.size >= PRESENCE_MAX_DEVICES && !conns.get(cid)?.deviceId) {
        return this.ackErr(cid, id, 'LOBBY_FULL', 'Too many devices nearby right now.');
      }
    }

    const previousId = conns.get(cid)?.deviceId;
    if (previousId && previousId !== deviceId) await this.removeDevice(previousId);

    const token = await this.tokenFor(deviceId);
    await this.ctx.storage.put('dev:' + deviceId, { cid, name, token, announcedAt: now, kind: sanitizeKind(payload?.kind), browser: sanitizeBrowser(payload?.browser), model: sanitizeModel(payload?.model), trust: sanitizeTrustAnnouncement(payload?.trust) } satisfies LobbyEntry);
    conns.set(cid, { deviceId });
    await this.ctx.storage.put('conn:' + cid, { deviceId } satisfies LobbyConnMeta);
    await this.ensureAlarm();
    // The ack carries the whole current pool: the announcer renders everyone
    // in the same reliable invocation instead of waiting on a broadcast that
    // hibernation can still cost other sockets. The client filters its own
    // token out, exactly like the broadcast path.
    this.ackOk(cid, id, { success: true, token, devices: await this.currentList() });
    this.scheduleBroadcast();
  }

  private async entryForCid(cid: string): Promise<{ deviceId: string; entry: LobbyEntry } | null> {
    const conns = await this.ensureConns();
    const deviceId = conns.get(cid)?.deviceId;
    if (!deviceId) return null;
    const entry = await this.ctx.storage.get<LobbyEntry>('dev:' + deviceId);
    if (!entry || entry.cid !== cid) return null;
    return { deviceId, entry };
  }

  private async dropInvitationsForToken(token: string, before: number) {
    const invites = await this.ctx.storage.list<InvitationRecord>({ prefix: 'inv:' });
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    const liveByToken = new Map<string, LobbyEntry>();
    for (const entry of entries.values()) liveByToken.set(entry.token, entry);
    for (const [key, invite] of invites) {
      // Only burn offers that already existed when the presence ended. A
      // device re-announcing during this async cleanup must not have a brand
      // new invitation swept away by the old one's finalizer.
      const existedBeforeRemoval = typeof invite.createdAt !== 'number' || invite.createdAt <= before;
      if ((invite.inviterToken !== token && invite.inviteeToken !== token) || !existedBeforeRemoval) continue;
      // The list above is only a scan for candidates. Burn the exact record
      // inside a transaction so an overlapping answer/cancellation remains
      // linearizable: whichever operation consumes the invitation first is
      // the only one allowed to report that consumption. Without this atomic
      // re-check, cleanup could act on a stale snapshot and tell the inviter
      // "declined" after already relaying the invitee's acceptance.
      let burned = false;
      await this.ctx.storage.transaction(async (txn) => {
        const current = await txn.get<InvitationRecord>(key);
        if (!current || current.nonce !== invite.nonce ||
            current.inviterToken !== invite.inviterToken || current.inviteeToken !== invite.inviteeToken) return;
        await txn.delete(key);
        burned = true;
      });
      if (!burned) continue;
      // A disappearing invitee is a definite negative answer for the inviter;
      // a disappearing inviter closes the request card on the invitee. The
      // server owns the closeout because an abrupt disconnect cannot speak
      // for itself. If an answer/cancel consumed the record first, it is
      // already absent here and therefore still wins the race.
      if (invite.inviteeToken === token) {
        const inviter = liveByToken.get(invite.inviterToken);
        if (inviter) this.sendTo(inviter.cid, { type: 'event', event: 'presence_invite_result', payload: { accepted: false, nonce: invite.nonce } });
      }
      if (invite.inviterToken === token) {
        const invitee = liveByToken.get(invite.inviteeToken);
        if (invitee) this.sendTo(invitee.cid, { type: 'event', event: 'presence_invite_cancelled', payload: { from: invite.inviterToken, to: invite.inviteeToken, nonce: invite.nonce } });
      }
    }
  }

  private async removeDevice(deviceId: string) {
    const removedAt = Date.now();
    const entry = await this.ctx.storage.get<LobbyEntry>('dev:' + deviceId);
    await this.ctx.storage.delete('dev:' + deviceId);
    if (entry) {
      // Withdrawal, close and expiry all end every outstanding invitation
      // either side of this token. Re-announcing must never resurrect a
      // pairing offer the user already walked away from.
      await this.dropInvitationsForToken(entry.token, removedAt);
      const conns = await this.ensureConns();
      if (conns.get(entry.cid)?.deviceId === deviceId) {
        conns.set(entry.cid, { deviceId: null });
        await this.ctx.storage.put('conn:' + entry.cid, { deviceId: null } satisfies LobbyConnMeta);
      }
    }
  }

  private async handleWithdraw(cid: string, id: string | undefined) {
    const found = await this.entryForCid(cid);
    if (found) {
      await this.removeDevice(found.deviceId);
      this.scheduleBroadcast();
    }
    this.ackOk(cid, id, { success: true });
  }

  private async handleUpdate(cid: string, id: string | undefined, payload: any) {
    const found = await this.entryForCid(cid);
    if (!found) return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Not present');
    const name = sanitizeName(payload?.name);
    if (name !== found.entry.name) {
      found.entry.name = name;
      await this.ctx.storage.put('dev:' + found.deviceId, found.entry);
      this.scheduleBroadcast();
    }
    this.ackOk(cid, id, { success: true });
  }

  /** The inviter says WHICH token; we forward the invitation to that device. */
  private async handleInvite(cid: string, id: string | undefined, payload: any) {
    const from = await this.entryForCid(cid);
    if (!from) return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Not present');
    const targetToken = payload?.deviceId;
    if (typeof targetToken !== 'string' || !TOKEN_RE.test(targetToken)) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid deviceId');
    }
    if (targetToken === from.entry.token) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid deviceId');
    }
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    const target = [...entries.values()].find(e => e.token === targetToken);
    if (!target || this.ctx.getWebSockets(target.cid)[0]?.readyState !== 1) {
      return this.ackErr(cid, id, 'DEVICE_GONE', 'Device no longer available');
    }
    // Rate limit BEFORE recording: pairing is a rare human act, so ten
    // invitations a minute from one device is already generous. Without this
    // cap the recorded-invitation machinery itself becomes a storage-write
    // amplification surface.
    const now = Date.now();
    const rateKey = 'invrate:' + from.entry.token;
    const rate = (await this.ctx.storage.get<{ count: number; windowStart: number }>(rateKey)) ?? { count: 0, windowStart: now };
    const inWindow = now - rate.windowStart < 60_000;
    const count = inWindow ? rate.count : 0;
    if (count >= INVITE_RATE_PER_MIN) {
      return this.ackErr(cid, id, 'INVITE_RATE_LIMITED', 'Too many invitations — wait a moment.');
    }
    await this.ctx.storage.put(rateKey, { count: count + 1, windowStart: inWindow ? rate.windowStart : now });
    // Persist the outstanding invitation BEFORE forwarding it: the result is
    // only ever accepted against this record — inviter, invitee, nonce and
    // expiry must all match, and consumption burns it exactly once. Without
    // the record any present device could steer a victim into its own room
    // with a forged acceptance (red-team heatmap, high).
    const nonce = crypto.randomUUID().replace(/-/g, '');
    // The lookup identity is the invitee: only that device can answer this
    // key. The record still carries both party tokens explicitly so storage
    // inspection and validation never rely on positional key conventions.
    const invKey = 'inv:' + targetToken + ':' + from.entry.token;
    const inviteTtl = inviteTtlMs(this.env);
    await this.ctx.storage.put(invKey, {
      inviterToken: from.entry.token,
      inviteeToken: targetToken,
      nonce,
      createdAt: now,
      expiresAt: now + inviteTtl,
    } satisfies InvitationRecord);
    const trust = sanitizeTrustInvite(payload?.trust);
    const delivered = this.sendTo(target.cid, { type: 'event', event: 'presence_invitation', payload: { from: from.entry.token, name: from.entry.name, kind: from.entry.kind, browser: from.entry.browser, model: from.entry.model, nonce, expiresIn: inviteTtl, ...(trust ? { trust } : {}) } });
    if (!delivered) {
      await this.ctx.storage.delete(invKey);
      return this.ackErr(cid, id, 'DEVICE_GONE', 'Device no longer available');
    }
    this.ackOk(cid, id, { success: true, nonce, expiresIn: inviteTtl });
  }

  /** Cancellation consumes the same invitation record an answer would. The
   *  transaction makes the race linearizable: cancel-first burns the answer,
   *  answer-first makes the cancellation unknown. */
  private async handleInviteCancel(cid: string, id: string | undefined, payload: any) {
    const from = await this.entryForCid(cid);
    if (!from) return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Not present');
    const targetToken = payload?.deviceId;
    if (typeof targetToken !== 'string' || !TOKEN_RE.test(targetToken)) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid deviceId');
    }
    const nonce = payload?.nonce;
    if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid invitation nonce');
    }
    const invKey = 'inv:' + targetToken + ':' + from.entry.token;
    let record: InvitationRecord | undefined;
    let consumed = false;
    const now = Date.now();
    await this.ctx.storage.transaction(async (txn) => {
      record = await txn.get<InvitationRecord>(invKey);
      const matches = !!record &&
        record.inviterToken === from.entry.token &&
        record.inviteeToken === targetToken &&
        record.nonce === nonce;
      const usable = matches && !!record &&
        typeof record.expiresAt === 'number' &&
        record.expiresAt > now;
      if (matches) await txn.delete(invKey);
      consumed = usable;
    });
    if (!consumed || !record) {
      return this.ackErr(cid, id, 'INVITE_INVALID', 'Invitation expired or unknown.');
    }
    const cancelled = { from: record.inviterToken, to: record.inviteeToken, nonce: record.nonce };
    const inviteeToken = record.inviteeToken;
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    const target = [...entries.values()].find(e => e.token === inviteeToken);
    if (target) this.sendTo(target.cid, { type: 'event', event: 'presence_invite_cancelled', payload: cancelled });
    this.sendTo(cid, { type: 'event', event: 'presence_invite_cancelled', payload: cancelled });
    this.ackOk(cid, id, { success: true });
  }

  /**
   * The invitee's answer. On accept the invitee's client has ALREADY created
   * a fresh room and passes its roomId+secret; we relay those to the inviter
   * only. The inviter then runs the ordinary join_with_link path — the room
   * credentials originate from the accepting device's own create_room.
   */
  private async handleInviteResult(cid: string, id: string | undefined, payload: any) {
    const from = await this.entryForCid(cid);
    if (!from) return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Not present');
    const to = payload?.to;
    if (typeof to !== 'string' || !TOKEN_RE.test(to)) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid target');
    }
    const nonce = payload?.nonce;
    if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) {
      return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid invitation nonce');
    }
    const accepted = payload?.accepted === true;
    let fwd: { accepted: boolean; roomId?: string; secret?: string; nonce: string; trust?: TrustResult } = { accepted, nonce };
    if (accepted) {
      const roomId = payload?.roomId;
      const secret = payload?.secret;
      if (typeof roomId !== 'string' || !UUID_RE.test(roomId) ||
          typeof secret !== 'string' || secret.length < SECRET_MIN || secret.length > SECRET_MAX) {
        return this.ackErr(cid, id, 'INVALID_MESSAGE', 'Invalid room');
      }
      fwd = { accepted: true, roomId, secret, nonce };
    }
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    const target = [...entries.values()].find(e => e.token === to);
    if (!target || this.ctx.getWebSockets(target.cid)[0]?.readyState !== 1) {
      return this.ackErr(cid, id, 'DEVICE_GONE', 'Device no longer available');
    }
    // Consume the outstanding invitation atomically BEFORE relaying: the
    // record key binds inviter (to) and invitee (the sender), the nonce must
    // match exactly, the deadline must not have passed, and the delete inside
    // the transaction makes every invitation single-use — a replayed or
    // forged result finds nothing and dies here.
    const invKey = 'inv:' + from.entry.token + ':' + to;
    let record: InvitationRecord | undefined;
    let consumed = false;
    const now = Date.now();
    await this.ctx.storage.transaction(async (txn) => {
      record = await txn.get<InvitationRecord>(invKey);
      // Burn inside the same transaction ONLY when every correlation field
      // matches — a wrong-nonce frame must not destroy the invitation it
      // failed to answer, while a correct answer can never be replayed. The
      // deadline and shape are validated against the same atomic read.
      const matches = !!record &&
        record.inviterToken === to &&
        record.inviteeToken === from.entry.token &&
        record.nonce === nonce;
      const usable = matches && !!record &&
        typeof record.createdAt === 'number' &&
        typeof record.expiresAt === 'number' &&
        record.expiresAt > now;
      if (matches) await txn.delete(invKey);
      consumed = usable;
    });
    if (!consumed || !record) {
      return this.ackErr(cid, id, 'INVITE_INVALID', 'Invitation expired or unknown.');
    }
    const trust = sanitizeTrustResult(payload?.trust);
    if (trust) fwd.trust = trust;
    const delivered = this.sendTo(target.cid, { type: 'event', event: 'presence_invite_result', payload: fwd });
    if (!delivered) {
      return this.ackErr(cid, id, 'DEVICE_GONE', 'Device no longer available');
    }
    this.ackOk(cid, id, { success: true });
  }

  private pushError(ws: WebSocket, code: string, message: string) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', code, message }));
  }

  // ---- lifecycle ----------------------------------------------------------

  async webSocketClose(ws: WebSocket) {
    const cid = await this.cidOf(ws);
    if (!cid) return;
    const conns = await this.ensureConns();
    const deviceId = conns.get(cid)?.deviceId;
    conns.delete(cid);
    await this.ctx.storage.delete('conn:' + cid);
    // Only remove the pool entry if this socket still owns it (a refresh may
    // have already handed it to a newer socket).
    if (deviceId) {
      const entry = await this.ctx.storage.get<LobbyEntry>('dev:' + deviceId);
      if (entry && entry.cid === cid) {
        await this.removeDevice(deviceId);
        this.scheduleBroadcast();
      }
    }
  }

  /** Expire stale announcements (tab closed without a close frame, network
   *  blip) and broadcast removals on the sweep cadence. */
  async alarm() {
    const now = Date.now();
    let changed = false;
    const entries = await this.ctx.storage.list<LobbyEntry>({ prefix: 'dev:' });
    for (const [key, entry] of entries) {
      const stale = now - entry.announcedAt > PRESENCE_TTL;
      const socketGone = this.ctx.getWebSockets(entry.cid)[0]?.readyState !== 1;
      if (stale || socketGone) {
        await this.ctx.storage.delete(key);
        await this.dropInvitationsForToken(entry.token, now);
        const conns = await this.ensureConns();
        if (conns.get(entry.cid)?.deviceId === key.slice(4)) {
          conns.delete(entry.cid);
          await this.ctx.storage.delete('conn:' + entry.cid);
        }
        changed = true;
      }
    }
    // Orphaned connection records (socket died before announcing).
    const conns = await this.ensureConns();
    for (const cid of [...conns.keys()]) {
      if (this.ctx.getWebSockets(cid)[0]?.readyState !== 1) {
        conns.delete(cid);
        await this.ctx.storage.delete('conn:' + cid);
      }
    }
    // Expired invitation records: results can never validate against them
    // (the deadline check in handleInviteResult), so this is pure dust — but
    // dust still costs storage, and the sweep is already walking.
    const invites = await this.ctx.storage.list<InvitationRecord>({ prefix: 'inv:' });
    for (const [key, rec] of invites) {
      if (rec && typeof rec.expiresAt === 'number' && rec.expiresAt <= now) {
        await this.ctx.storage.delete(key);
      }
    }
    // Invitation rate windows are similarly short-lived; once the minute has
    // passed the row can never influence a later invite and should not become
    // permanent per-token dust.
    const inviteRates = await this.ctx.storage.list<{ windowStart: number }>({ prefix: 'invrate:' });
    for (const [key, rate] of inviteRates) {
      if (!rate || typeof rate.windowStart !== 'number' || now - rate.windowStart >= 60_000) {
        await this.ctx.storage.delete(key);
      }
    }
    if (changed) await this.broadcastNow();
    // An empty lobby stops sweeping; the next connection re-arms it.
    if (conns.size > 0 || this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(now + PRESENCE_SWEEP_MS);
    }
  }
}
