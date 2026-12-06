import { DurableObject } from 'cloudflare:workers';
import { json, utf8ByteLength, type Env } from './types';
import { CIRCLE_LIMITS as L } from './limits';
import { sendPush, type PushSub } from './vapid';

/**
 * Circle — the mailbox Durable Object for linked devices.
 *
 * The server is a post office, not a reader. It stores sealed chunks, the
 * per-device wraps of a key it never sees, a hash-chained membership log whose
 * every entry is signed by a device, and the acks that let a sender forget an
 * item. It does not store names, kinds, or plaintext — the item header lives
 * *inside* chunk 0's ciphertext (ADR 0001).
 *
 * Authentication (ADR "Request authentication"): every request carries
 *   X-ST-Device, X-ST-Time, X-ST-Nonce, X-ST-Sig
 * where Sig is ECDSA P-256 over `METHOD \n PATH \n sha256(body) \n time \n nonce`.
 * The DO checks the ±60 s window, a 5-minute nonce window, that the device is a
 * member, and the signature against that member's stored public key. A pending
 * joiner authenticates with the key it is *submitting* plus a live inviteId —
 * that is the only request allowed to speak before membership exists.
 *
 * Storage (the same DO KV the Room/Space classes use; SQLite-backed in
 * production, per wrangler's `new_sqlite_classes`):
 *   meta                       → CircleMeta
 *   member:<deviceId>          → MemberRecord
 *   wrap:<deviceId>:<epoch>    → WrapRecord
 *   log:<seq>                  → LogEntry   (+ meta.logSeq)
 *   invite:<inviteId>          → InviteRecord
 *   code:<CODE>                → inviteId
 *   pending:<deviceId>         → MemberRecord
 *   item:<itemId>              → ItemMeta
 *   chunk:<itemId>:<idx>       → ArrayBuffer
 *   nonce:<deviceId>:<nonce>   → timestamp
 *   push:<deviceId>            → push subscription
 *
 * Expiry is server-authoritative: reads drop what is past `expiresAt`, and the
 * alarm sweeps idle circles so expiry never depends on someone looking.
 */

export interface CircleMeta {
  circleId: string;
  createdAt: number;
  epoch: number;
  logSeq: number;
  items: number;
  bytes?: number;
}

interface MemberRecord {
  deviceId: string;
  signPub: string;
  ecdhPub: string;
  /** ML-KEM-768 public key when the device is hybrid-capable; absent for
   *  classical-only devices. The server carries it blindly — it never needs
   *  to understand it, only to relay it to the inviter. */
  kemPub?: string;
  hopX25519?: string;
  joinedAt: number;
  invitedBy?: string;
}

interface WrapRecord {
  deviceId: string;
  epoch: number;
  wrapped: string;
  wrappedBy: string;
  sig: string;
}

interface LogEntry {
  seq: number;
  kind: string;
  body: string;
  sig: string;
  signer: string;
  ts: number;
}

interface InviteRecord {
  inviteId: string;
  hopVersion?: 3;
  code: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

interface ItemMeta {
  itemId: string;
  fromDevice: string;
  epoch: number;
  size: number;
  chunks: number;
  createdAt: number;
  expiresAt: number;
  acks: string[];
  stored?: number[];
  bytes?: number;
  /** Sealed bytes per stored chunk index — what makes a replacement chunk
   *  accountable instead of silent drift in the mailbox total. */
  sizes?: Record<number, number>;
}

interface StoredPushSub extends PushSub {
  title: string;
  body: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_RE = /^[a-z0-9]{8,40}$/i;
const MAX_STRING = 8192;
/** A signed live-line auth frame is a few hundred bytes; 4 KiB is generous. */
const LIVE_AUTH_FRAME_MAX = 4 * 1024;

/** base64url OR base64 — browsers send url-safe alphabets, and a key that
 *  decodes differently on the two sides of the wire is a silent auth bug. */
const b64 = (s: string): Uint8Array => {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(norm);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const hex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

const capped = (value: unknown, chars: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= chars;

const stripControls = (value: string): string => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

/**
 * Browsers choose the push service, users never do — every real subscription
 * endpoint in the world is one of a handful of vendor hosts. Allowlisting
 * them is what keeps `sendPush` from being an SSRF oracle: without it any
 * member could make the Worker POST attacker-shaped ciphertext to arbitrary
 * internal HTTPS endpoints.
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com',        // Chrome, Edge, Brave, Opera, Samsung Internet, Android WebView
  'push.services.mozilla.com', // Firefox
  'web.push.apple.com',        // Safari
];
const PUSH_HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com'];
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let host: string;
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:') return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

export class Circle extends DurableObject<Env> {
  private meta: CircleMeta | null = null;
  /** undefined = not read since eviction; null = known to have no alarm. */
  private alarmAt: number | null | undefined = undefined;

  private async load(): Promise<CircleMeta> {
    if (!this.meta) {
      this.meta = (await this.ctx.storage.get<CircleMeta>('meta')) ?? null;
    }
    return this.meta as CircleMeta;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const circleId = url.pathname.match(/^\/circle\/([0-9a-f-]{36})/i)?.[1] ?? '';
    if (!UUID_RE.test(circleId)) return json({ error: 'BAD_CIRCLE' }, 400);

    const path = url.pathname.replace(/^\/circle\/[0-9a-f-]+/i, '') || '/';
    const method = request.method;

    const declared = Number(request.headers.get('content-length') ?? '0');
    if (declared > L.bodyBytes) return json({ error: 'TOO_LARGE' }, 413);

    // ONE read of the body for the whole request. Cloning a request whose body
    // is a Node string/buffer leaves the original unusable in some runtimes, so
    // the bytes are taken here and handed to auth and handlers alike.
    const rawBody = method === 'GET' || method === 'DELETE'
      ? new Uint8Array(0)
      : new Uint8Array(await request.arrayBuffer());
    if (rawBody.byteLength > L.bodyBytes) return json({ error: 'TOO_LARGE' }, 413);

    const existing = await this.load();

    try {
      // ── Creation: the first device establishes the circle ──────────────
      if (path === '/create' && method === 'POST') {
        if (existing) return json({ error: 'EXISTS' }, 409);
        const body = this.parse<{ deviceId: string; signPub: string; ecdhPub: string; kemPub?: string }>(rawBody);
        if (!body || !DEVICE_RE.test(body.deviceId || '')) return json({ error: 'BAD_DEVICE' }, 400);
        if (!capped(body.signPub, L.keyChars) || !capped(body.ecdhPub, L.keyChars)) {
          return json({ error: 'BAD_KEYS' }, 400);
        }
        if (body.kemPub !== undefined && !capped(body.kemPub, L.kemChars)) {
          return json({ error: 'BAD_KEYS' }, 400);
        }
        const meta: CircleMeta = { circleId, createdAt: Date.now(), epoch: 1, logSeq: 0, items: 0, bytes: 0 };
        const member: MemberRecord = {
          deviceId: body.deviceId,
          signPub: body.signPub,
          ecdhPub: body.ecdhPub,
          ...(typeof body.kemPub === 'string' && body.kemPub ? { kemPub: body.kemPub } : {}),
          joinedAt: meta.createdAt,
        };
        await this.ctx.storage.put('meta', meta);
        await this.ctx.storage.put(`member:${member.deviceId}`, member);
        this.meta = meta;
        return json({ circleId, epoch: 1, createdAt: meta.createdAt });
      }

      if (!existing) return json({ error: 'NO_CIRCLE' }, 404);
      this.meta = existing;

      // The live line authenticates from its first frame because browser
      // WebSockets cannot carry the signature headers every other route uses.
      if (path === '/live' && method === 'GET') {
        return await this.handleLive(request, url);
      }

      // ── Join: the only unauthenticated-as-member request ───────────────
      if (path === '/join' && method === 'POST') {
        return await this.handleJoin(request, url, existing, rawBody);
      }

      // Signatures bind the path the CLIENT sent ("PATH" in the ADR), not the
      // route tail this DO matched — otherwise a client and server disagree.
      const auth = await this.authenticate(request, method, url.pathname, rawBody);
      if ('response' in auth) return auth.response;
      const deviceId = auth.deviceId;

      if (path === '/invite' && method === 'POST') return await this.handleInvite(rawBody, deviceId, existing);
      if (path === '/members' && method === 'GET') return await this.handleMembers(existing);
      // Pending devices are visible to members only: approval needs the key
      // the joiner submitted, and nobody else may ever enumerate them.
      if (path === '/pending' && method === 'GET') {
        const pending = await this.ctx.storage.list<MemberRecord>({ prefix: 'pending:' });
        return json({ pending: [...pending.values()].map((m) => ({
          deviceId: m.deviceId, signPub: m.signPub, ecdhPub: m.ecdhPub, kemPub: m.kemPub, joinedAt: m.joinedAt,
          inviteId: m.invitedBy, hopX25519: m.hopX25519,
        })) });
      }
      if (path === '/approve' && method === 'POST') return await this.handleApprove(rawBody, deviceId, existing);
      if (path === '/leave' && method === 'POST') return await this.handleLeave(deviceId);
      if (path === '/remove' && method === 'POST') return await this.handleRemove(rawBody, deviceId);
      if (path === '/push' && method === 'POST') return await this.handlePushPut(rawBody, deviceId);
      if (path === '/push' && method === 'DELETE') return await this.handlePushDelete(deviceId);
      if (path === '/log' && method === 'POST') return await this.handleLogAppend(rawBody, deviceId, existing);
      if (path === '/log' && method === 'GET') return await this.handleLogRead(url, existing);
      if (path === '/items' && method === 'GET') return await this.handleItems(existing);

      const chunkPut = path.match(/^\/item\/([0-9a-f-]{36})\/chunk\/(\d{1,3})$/i);
      if (chunkPut && method === 'PUT') {
        return await this.handleChunkPut(request, rawBody, deviceId, existing, chunkPut[1], Number(chunkPut[2]));
      }
      if (chunkPut && method === 'GET') {
        return await this.handleChunkGet(deviceId, existing, chunkPut[1], Number(chunkPut[2]));
      }
      const itemPath = path.match(/^\/item\/([0-9a-f-]{36})$/i);
      if (itemPath && method === 'POST') return await this.handleAck(rawBody, deviceId, existing, itemPath[1]);
      if (itemPath && method === 'DELETE') return await this.handleDelete(deviceId, existing, itemPath[1]);

      return json({ error: 'NOT_FOUND' }, 404);
    } catch (err) {
      // Never echo internals: a mailbox that explains itself helps an attacker.
      console.error('[circle] failed', (err as Error)?.message ?? 'error');
      return json({ error: 'FAILED' }, 500);
    }
  }

  // ── handlers ────────────────────────────────────────────────────────────────

  private async handleInvite(rawBody: Uint8Array, deviceId: string, meta: CircleMeta): Promise<Response> {
    const invites = await this.ctx.storage.list<InviteRecord>({ prefix: 'invite:' });
    const live = [...invites.values()].filter((i) => i.expiresAt > Date.now() && !i.usedAt);
    if (live.length >= L.invitesPerCircle) return json({ error: 'TOO_MANY_INVITES' }, 429);

    // The client chooses the join secret and sends only its hash: the server
    // stores an id it cannot reverse, exactly as ADR 0001 says.
    const body = this.parse<{ inviteId: string; hopVersion?: 3 }>(rawBody);
    const inviteId = String(body?.inviteId || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(inviteId)) return json({ error: 'BAD_INVITE' }, 400);
    if (body?.hopVersion !== undefined && body.hopVersion !== 3) return json({ error: 'BAD_INVITE' }, 400);
    if (await this.ctx.storage.get<InviteRecord>(`invite:${inviteId}`)) {
      return json({ error: 'INVITE_EXISTS' }, 409);
    }
    // 8 characters from a 32-symbol alphabet: readable, not guessable.
    // A collision would silently steal the earlier invite's code mapping, so
    // the draw repeats until the key is free — the odds of even one retry
    // are ~1 in a trillion per invite.
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let attempt = 0; attempt < 5; attempt++) {
      code = Array.from(crypto.getRandomValues(new Uint8Array(8)))
        .map((b) => alphabet[b % alphabet.length])
        .join('');
      if (!(await this.ctx.storage.get(`code:${code}`))) break;
      if (attempt === 4) return json({ error: 'FAILED' }, 500);
    }
    const now = Date.now();
    const invite: InviteRecord = { inviteId, code, createdAt: now, expiresAt: now + L.inviteTtlMs, usedAt: null, hopVersion: body?.hopVersion };
    await this.ctx.storage.put(`invite:${inviteId}`, invite);
    await this.ctx.storage.put(`code:${code}`, inviteId);
    await this.armSweep(now + L.sweepMs);
    return json({ inviteId, code, expiresAt: invite.expiresAt, invitedBy: deviceId, circleId: meta.circleId, hopVersion: invite.hopVersion });
  }

  private async handleJoin(request: Request, url: URL, meta: CircleMeta, rawBody: Uint8Array): Promise<Response> {
    const body = this.parse<{
      inviteId: string; code: string; deviceId: string; signPub: string; ecdhPub: string; kemPub?: string; hopX25519?: string;
    }>(rawBody);
    if (!body) return json({ error: 'BAD_BODY' }, 400);
    if (!DEVICE_RE.test(body.deviceId || '')) return json({ error: 'BAD_DEVICE' }, 400);
    if (!capped(body.signPub, L.keyChars) || !capped(body.ecdhPub, L.keyChars)) {
      return json({ error: 'BAD_KEYS' }, 400);
    }
    if (body.kemPub !== undefined && !capped(body.kemPub, L.kemChars)) {
      return json({ error: 'BAD_KEYS' }, 400);
    }
    if (body.hopX25519 !== undefined && (
      typeof body.hopX25519 !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.hopX25519) || !body.kemPub
    )) return json({ error: 'BAD_KEYS' }, 400);

    const inviteId = String(body.inviteId || '').toLowerCase();
    const invite = /^[0-9a-f]{64}$/.test(inviteId)
      ? await this.ctx.storage.get<InviteRecord>(`invite:${inviteId}`)
      : null;
    const byCode = body.code ? await this.ctx.storage.get<string>(`code:${String(body.code).toUpperCase()}`) : null;
    const resolved = invite ?? (byCode ? await this.ctx.storage.get<InviteRecord>(`invite:${byCode}`) : null);
    if (!resolved) return json({ error: 'NO_INVITE' }, 404);
    if (resolved.usedAt) return json({ error: 'INVITE_USED' }, 410);
    if (resolved.expiresAt <= Date.now()) return json({ error: 'INVITE_EXPIRED' }, 410);
    if ((resolved.hopVersion === 3) !== Boolean(body.hopX25519)) return json({ error: 'BAD_KEYS' }, 400);
    // A code alone never approves anything: the joiner still has to be approved
    // by a member, after the four emoji match.
    if (body.code && resolved.code !== String(body.code).toUpperCase()) return json({ error: 'BAD_CODE' }, 403);

    const sig = request.headers.get('x-st-sig') || '';
    const time = Number(request.headers.get('x-st-time') || '0');
    const nonce = request.headers.get('x-st-nonce') || '';
    if (!sig || !nonce) return json({ error: 'UNAUTHENTICATED' }, 401);
    if (Math.abs(Date.now() - time) > L.clockSkewMs) {
      // Same courtesy as every other route: say what time it is, so a device
      // whose clock drifted can join instead of staring at "no network".
      return json({ error: 'STALE', now: Date.now() }, 401);
    }
    const ok = await verifySig(body.signPub, sig, request.method, url.pathname, rawBody, time, nonce);
    if (!ok) return json({ error: 'BAD_SIGNATURE' }, 401);
    if (await this.nonceSeen(body.deviceId, nonce)) return json({ error: 'REPLAY' }, 409);

    const now = Date.now();
    const members = await this.ctx.storage.list<MemberRecord>({ prefix: 'member:' });
    if (members.size >= L.membersPerCircle) return json({ error: 'CIRCLE_FULL' }, 409);
    const pendings = await this.ctx.storage.list<MemberRecord>({ prefix: 'pending:' });
    const freshPending = [...pendings.values()].filter((p) =>
      p.deviceId !== body.deviceId && p.joinedAt > now - L.inviteTtlMs,
    );
    if (freshPending.length >= L.pendingPerCircle) return json({ error: 'TOO_MANY_PENDING' }, 429);
    const pending: MemberRecord = {
      deviceId: body.deviceId,
      signPub: body.signPub,
      ecdhPub: body.ecdhPub,
      ...(typeof body.kemPub === 'string' && body.kemPub ? { kemPub: body.kemPub } : {}),
      ...(body.hopX25519 ? { hopX25519: body.hopX25519 } : {}),
      joinedAt: now,
      invitedBy: resolved.inviteId,
    };
    // A pending device is *not* a member: approval is what writes membership.
    await this.ctx.storage.put(`pending:${body.deviceId}`, pending);
    await this.armSweep(now + L.sweepMs);
    this.announce({ t: 'pending' });
    return json({
      pending: true,
      circleId: meta.circleId,
      epoch: meta.epoch,
      // Both sides derive the same four emoji from ECDH + joinSecret; the
      // server only relays the transcript hash so neither side can be replayed
      // a different key by this very server.
      transcript: hex(await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(`${meta.circleId}:${resolved.inviteId}:${body.deviceId}`),
      )),
      members: members.size,
    });
  }

  private async handleMembers(meta: CircleMeta): Promise<Response> {
    const members = await this.ctx.storage.list<MemberRecord>({ prefix: 'member:' });
    const wraps = await this.ctx.storage.list<WrapRecord>({ prefix: 'wrap:' });
    return json({
      circleId: meta.circleId,
      epoch: meta.epoch,
      members: [...members.values()].map((m) => ({
        deviceId: m.deviceId, signPub: m.signPub, ecdhPub: m.ecdhPub, kemPub: m.kemPub, joinedAt: m.joinedAt,
      })),
      wraps: [...wraps.values()],
    });
  }

  private async handleApprove(rawBody: Uint8Array, approver: string, meta: CircleMeta): Promise<Response> {
    const body = this.parse<{ deviceId: string; wrapped: string; sig: string; expectedHop?: { inviteId: string; hopX25519: string; signPub: string; kemPub: string } }>(rawBody);
    if (!body || !DEVICE_RE.test(body.deviceId || '')) return json({ error: 'BAD_DEVICE' }, 400);
    if (!capped(body.wrapped, L.wrapChars) || !capped(body.sig, L.keyChars)) {
      return json({ error: 'BAD_WRAP' }, 400);
    }
    const pending = await this.ctx.storage.get<MemberRecord>(`pending:${body.deviceId}`);
    if (!pending) return json({ error: 'NO_PENDING' }, 404);
    if (pending.hopX25519 || body.expectedHop || body.wrapped.startsWith('v3.')) {
      const expected = body.expectedHop;
      if (!expected || !pending.hopX25519 || !body.wrapped.startsWith('v3.') ||
          pending.invitedBy !== expected.inviteId || pending.hopX25519 !== expected.hopX25519 ||
          pending.signPub !== expected.signPub || pending.kemPub !== expected.kemPub) {
        return json({ error: 'PENDING_CHANGED' }, 409);
      }
    }

    await this.ctx.storage.put(`member:${pending.deviceId}`, { ...pending, invitedBy: approver });
    await this.ctx.storage.delete(`pending:${pending.deviceId}`);
    const wrap: WrapRecord = {
      deviceId: pending.deviceId, epoch: meta.epoch, wrapped: body.wrapped,
      wrappedBy: approver, sig: body.sig,
    };
    await this.ctx.storage.put(`wrap:${wrap.deviceId}:${wrap.epoch}`, wrap);
    // The invite that let this device in is spent: one invite, one device.
    if (pending.invitedBy) {
      const inv = await this.ctx.storage.get<InviteRecord>(`invite:${pending.invitedBy}`);
      if (inv) await this.ctx.storage.put(`invite:${inv.inviteId}`, { ...inv, usedAt: Date.now() });
    }
    this.announce({ t: 'members' });
    return json({ ok: true, deviceId: pending.deviceId, epoch: wrap.epoch });
  }

  private async handleLeave(deviceId: string): Promise<Response> {
    await this.eraseDevice(deviceId);
    this.closeDeviceSockets(deviceId, 4001);
    const members = await this.ctx.storage.list<MemberRecord>({ prefix: 'member:' });
    if (members.size === 0) {
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      this.alarmAt = null;
      this.meta = null;
      return json({ ok: true, empty: true });
    }
    this.announce({ t: 'members' });
    return json({ ok: true, empty: false });
  }

  private async handleRemove(rawBody: Uint8Array, caller: string): Promise<Response> {
    const body = this.parse<{ deviceId: string }>(rawBody);
    const target = String(body?.deviceId || '').toLowerCase();
    if (!DEVICE_RE.test(target)) return json({ error: 'BAD_DEVICE' }, 400);
    if (target === caller) return json({ error: 'USE_LEAVE' }, 400);
    const member = await this.ctx.storage.get<MemberRecord>(`member:${target}`);
    if (!member) return json({ error: 'NO_MEMBER' }, 404);
    await this.eraseDevice(target);
    for (const ws of this.socketsForDevice(target)) {
      if (ws.readyState === 1) {
        try { ws.send(JSON.stringify({ t: 'removed' })); } catch { /* closing anyway */ }
      }
      try { ws.close(4001); } catch { /* already closing */ }
    }
    this.announce({ t: 'members' });
    return json({ ok: true });
  }

  private async eraseDevice(deviceId: string): Promise<void> {
    const wraps = await this.ctx.storage.list<WrapRecord>({ prefix: `wrap:${deviceId}:` });
    await this.ctx.storage.delete([`member:${deviceId}`, `push:${deviceId}`, ...wraps.keys()]);
  }

  private closeDeviceSockets(deviceId: string, code: number): void {
    for (const ws of this.socketsForDevice(deviceId)) {
      try { ws.close(code); } catch { /* already closing */ }
    }
  }

  private async handlePushPut(rawBody: Uint8Array, deviceId: string): Promise<Response> {
    if (!this.env.VAPID_PUBLIC_KEY || !this.env.VAPID_PRIVATE_KEY || !this.env.VAPID_SUBJECT) {
      return json({ error: 'NO_PUSH' }, 503);
    }
    const body = this.parse<{ endpoint: string; p256dh: string; auth: string; title?: string; body?: string }>(rawBody);
    const title = typeof body?.title === 'string' ? stripControls(body.title) : '';
    const text = typeof body?.body === 'string' ? stripControls(body.body) : '';
    const badTitle = body?.title !== undefined && typeof body.title !== 'string';
    const badBody = body?.body !== undefined && typeof body.body !== 'string';
    if (
      !body || badTitle || badBody
      || typeof body.endpoint !== 'string' || body.endpoint.length > 1024 || !isAllowedPushEndpoint(body.endpoint)
      || !capped(body.p256dh, 256) || !capped(body.auth, 256)
      || title.length > 80 || text.length > 160
    ) {
      return json({ error: 'BAD_SUBSCRIPTION' }, 400);
    }
    const sub: StoredPushSub = { endpoint: body.endpoint, p256dh: body.p256dh, auth: body.auth, title, body: text };
    await this.ctx.storage.put(`push:${deviceId}`, sub);
    return json({ ok: true });
  }

  private async handlePushDelete(deviceId: string): Promise<Response> {
    await this.ctx.storage.delete(`push:${deviceId}`);
    return json({ ok: true });
  }

  private async handleLogAppend(rawBody: Uint8Array, signer: string, meta: CircleMeta): Promise<Response> {
    const body = this.parse<{ kind: string; body: string; sig: string; ts: number }>(rawBody);
    if (!body || !body.kind || !body.sig) return json({ error: 'BAD_ENTRY' }, 400);
    if (meta.logSeq >= L.logEntries) return json({ error: 'LOG_FULL' }, 507);
    const seq = meta.logSeq + 1;
    const entry: LogEntry = {
      seq, kind: String(body.kind).slice(0, 32), body: String(body.body || '').slice(0, MAX_STRING),
      sig: String(body.sig).slice(0, L.keyChars), signer, ts: Number(body.ts) || Date.now(),
    };
    await this.ctx.storage.put(`log:${seq}`, entry);
    await this.ctx.storage.put('meta', { ...meta, logSeq: seq });
    this.meta = { ...meta, logSeq: seq };
    return json({ ok: true, seq });
  }

  private async handleLogRead(url: URL, meta: CircleMeta): Promise<Response> {
    const since = Math.max(0, Number(url.searchParams.get('since') || '0'));
    const all = await this.ctx.storage.list<LogEntry>({ prefix: 'log:' });
    const entries = [...all.values()].filter((e) => e.seq > since).sort((a, b) => a.seq - b.seq);
    return json({ seq: meta.logSeq, entries });
  }

  private async handleItems(meta: CircleMeta): Promise<Response> {
    const all = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:' });
    const now = Date.now();
    const live: ItemMeta[] = [];
    let backfilledBytes = 0;
    for (const item of all.values()) {
      if (item.expiresAt <= now) {
        await this.dropItem(item);
        continue;
      }
      // Items written before chunk accounting have no `stored` — and without
      // it `ready` would be a lie, because nobody knows whether every chunk
      // is really there. Migrate once: count what is actually stored, write
      // it back, and fold the bytes into the mailbox total so the cap sees
      // them from then on.
      if (!item.stored) {
        const chunks = await this.ctx.storage.list<ArrayBuffer>({ prefix: `chunk:${item.itemId}:` });
        const stored: number[] = [];
        const sizes: Record<number, number> = {};
        let bytes = 0;
        for (const [key, buf] of chunks) {
          const idx = Number(key.slice(`chunk:${item.itemId}:`.length));
          if (!Number.isInteger(idx)) continue;
          stored.push(idx);
          sizes[idx] = buf?.byteLength ?? 0;
          bytes += buf?.byteLength ?? 0;
        }
        stored.sort((a, b) => a - b);
        item.stored = stored;
        item.sizes = sizes;
        item.bytes = bytes;
        backfilledBytes += bytes;
        await this.ctx.storage.put(`item:${item.itemId}`, item);
      }
      live.push(item);
    }
    if (backfilledBytes > 0) {
      const next = { ...meta, bytes: (meta.bytes ?? 0) + backfilledBytes };
      await this.ctx.storage.put('meta', next);
      this.meta = next;
    }
    return json({
      items: live.sort((a, b) => b.createdAt - a.createdAt).map((i) => ({
        itemId: i.itemId, fromDevice: i.fromDevice, epoch: i.epoch,
        size: i.size, chunks: i.chunks, createdAt: i.createdAt, acked: i.acks,
        ready: (i.stored?.length ?? 0) >= i.chunks,
      })),
    });
  }

  private async handleChunkPut(
    request: Request, rawBody: Uint8Array, fromDevice: string, meta: CircleMeta, itemId: string, idx: number,
  ): Promise<Response> {
    if (!UUID_RE.test(itemId)) return json({ error: 'BAD_ITEM' }, 400);
    const existing = await this.ctx.storage.get<ItemMeta>(`item:${itemId}`);
    const chunks = Number(request.headers.get('x-st-chunks') || '0');
    const epoch = Number(request.headers.get('x-st-epoch') || '0');
    if (existing && existing.fromDevice !== fromDevice) return json({ error: 'NOT_YOURS' }, 403);
    if (!existing && meta.items >= L.itemsPerCircle) return json({ error: 'ITEM_CAP' }, 507);
    if (!existing && (!Number.isInteger(chunks) || chunks < 1 || chunks > L.chunksPerItem)) {
      return json({ error: 'BAD_CHUNKS' }, 400);
    }
    if (idx >= (existing?.chunks ?? chunks)) return json({ error: 'BAD_CHUNK' }, 400);
    if (!existing && idx !== 0) return json({ error: 'NO_ITEM' }, 404);
    if (rawBody.byteLength === 0) return json({ error: 'EMPTY' }, 400);
    if (rawBody.byteLength > L.chunkBytes) return json({ error: 'TOO_LARGE' }, 413);

    // Byte accounting is exact. Records made before accounting have no
    // `stored` and stay uncounted; everything else settles per chunk — a new
    // index adds its size, a replacement settles only the difference, so a
    // retried upload can never drift the mailbox total.
    const tracked = !!existing?.stored || !existing;
    const already = tracked && (existing?.stored ?? []).includes(idx);
    const newIndex = tracked && !already;
    const delta = newIndex
      ? rawBody.byteLength
      : already
        ? rawBody.byteLength - (existing!.sizes?.[idx] ?? rawBody.byteLength)
        : 0;
    if (delta > 0 && (meta.bytes ?? 0) + delta > L.bytesPerCircle) {
      return json({ error: 'MAILBOX_FULL' }, 507);
    }

    // A fresh, dedicated buffer: never a view into a request's memory.
    const buf = rawBody.slice().buffer;
    const wasReady = existing ? !existing.stored || existing.stored.length >= existing.chunks : false;
    let item: ItemMeta;
    let nextMeta: CircleMeta = meta;

    if (!existing) {
      const now = Date.now();
      item = {
        itemId, fromDevice, epoch: epoch || meta.epoch,
        size: Number(request.headers.get('x-st-size') || '0'),
        chunks, createdAt: now, expiresAt: now + L.itemTtlMs, acks: [],
        stored: [idx], bytes: rawBody.byteLength, sizes: { [idx]: rawBody.byteLength },
      };
      nextMeta = { ...meta, items: meta.items + 1, bytes: (meta.bytes ?? 0) + rawBody.byteLength };
      await this.ctx.storage.put(`chunk:${itemId}:${idx}`, buf);
      await this.ctx.storage.put(`item:${itemId}`, item);
      await this.ctx.storage.put('meta', nextMeta);
      this.meta = nextMeta;
      await this.armSweep(item.expiresAt + 1000);
    } else {
      item = existing;
      await this.ctx.storage.put(`chunk:${itemId}:${idx}`, buf);
      if (tracked) {
        const changed = newIndex || delta !== 0 || existing.sizes?.[idx] === undefined;
        if (changed) {
          item = {
            ...existing,
            stored: newIndex ? [...(existing.stored ?? []), idx].sort((a, b) => a - b) : (existing.stored ?? []),
            sizes: { ...(existing.sizes ?? {}), [idx]: rawBody.byteLength },
            bytes: (existing.bytes ?? 0) + delta,
          };
          await this.ctx.storage.put(`item:${itemId}`, item);
        }
        if (delta !== 0) {
          nextMeta = { ...meta, bytes: (meta.bytes ?? 0) + delta };
          await this.ctx.storage.put('meta', nextMeta);
          this.meta = nextMeta;
        }
      }
    }

    const ready = !item.stored || item.stored.length >= item.chunks;
    if (!wasReady && ready) {
      this.announce({ t: 'item', id: itemId }, { except: fromDevice });
      this.wake(fromDevice);
    }
    return json({ ok: true, idx, bytes: rawBody.byteLength });
  }

  private async handleChunkGet(
    _deviceId: string, _meta: CircleMeta, itemId: string, idx: number,
  ): Promise<Response> {
    const item = await this.ctx.storage.get<ItemMeta>(`item:${itemId}`);
    if (!item) return json({ error: 'NO_ITEM' }, 404);
    if (item.expiresAt <= Date.now()) {
      await this.dropItem(item);
      return json({ error: 'EXPIRED' }, 410);
    }
    const chunk = await this.ctx.storage.get<ArrayBuffer>(`chunk:${itemId}:${idx}`);
    if (!chunk) return json({ error: 'NO_CHUNK' }, 404);
    return new Response(chunk, {
      headers: {
        'content-type': 'application/octet-stream',
        'x-st-chunks': String(item.chunks),
        'x-st-epoch': String(item.epoch),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'strict-transport-security': 'max-age=63072000; includeSubDomains',
      },
    });
  }

  private async handleAck(
    rawBody: Uint8Array, deviceId: string, _meta: CircleMeta, itemId: string,
  ): Promise<Response> {
    const body = this.parse<{ ack?: boolean }>(rawBody);
    const item = await this.ctx.storage.get<ItemMeta>(`item:${itemId}`);
    if (!item) return json({ error: 'NO_ITEM' }, 404);
    if (body?.ack === false) {
      if (item.acks.includes(deviceId)) {
        await this.ctx.storage.put(`item:${itemId}`, { ...item, acks: item.acks.filter((d) => d !== deviceId) });
        this.announce({ t: 'ack', id: itemId, by: deviceId }, { only: item.fromDevice });
      }
      return json({ ok: true });
    }
    if (!item.acks.includes(deviceId)) {
      await this.ctx.storage.put(`item:${itemId}`, { ...item, acks: [...item.acks, deviceId] });
      this.announce({ t: 'ack', id: itemId, by: deviceId }, { only: item.fromDevice });
    }
    return json({ ok: true });
  }

  private async handleDelete(deviceId: string, _meta: CircleMeta, itemId: string): Promise<Response> {
    const item = await this.ctx.storage.get<ItemMeta>(`item:${itemId}`);
    if (!item) return json({ error: 'NO_ITEM' }, 404);
    if (item.fromDevice !== deviceId) return json({ error: 'NOT_YOURS' }, 403);
    await this.dropItem(item);
    this.announce({ t: 'gone', id: itemId }, { except: deviceId });
    return json({ ok: true });
  }

  private async dropItem(item: ItemMeta): Promise<void> {
    // List rather than trusting item.chunks: pre-cap mailboxes can hold chunks
    // at indexes the metadata never admitted existed.
    const chunks = await this.ctx.storage.list({ prefix: `chunk:${item.itemId}:` });
    await this.ctx.storage.delete([`item:${item.itemId}`, ...chunks.keys()]);
    const meta = await this.load();
    if (meta) {
      const next = {
        ...meta,
        items: Math.max(0, meta.items - 1),
        bytes: Math.max(0, (meta.bytes ?? 0) - (item.bytes ?? 0)),
      };
      await this.ctx.storage.put('meta', next);
      this.meta = next;
    }
  }

  // ── live line ───────────────────────────────────────────────────────────────

  private async handleLive(request: Request, url: URL): Promise<Response> {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return json({ error: 'UPGRADE_REQUIRED' }, 426);
    }
    // The upgrade carries NO credentials: a signed auth frame must be the
    // first message. URLs end up in places credentials never should —
    // proxy logs, crash reports, screenshots — and a signature valid for
    // one nonce is still a credential for its lifetime.
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ deviceId: null, path: url.pathname });
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const state = this.socketState(ws);
    if (state?.deviceId) return; // an authenticated line takes no commands — events are server-pushed only
    if (typeof message !== 'string') { this.refuseSocket(ws, 'UNAUTHENTICATED'); return; }
    if (utf8ByteLength(message, LIVE_AUTH_FRAME_MAX) > LIVE_AUTH_FRAME_MAX) {
      this.refuseSocket(ws, 'FRAME_TOO_LARGE');
      return;
    }

    // The first frame must be the auth proof: the same signed string every
    // other route carries in headers (method, path, body hash, time, nonce),
    // here inside the frame because a browser WebSocket cannot set headers.
    let frame: { deviceId?: unknown; time?: unknown; nonce?: unknown; sig?: unknown };
    try {
      frame = JSON.parse(message) as typeof frame;
    } catch {
      this.refuseSocket(ws, 'UNAUTHENTICATED');
      return;
    }
    const auth = await this.authenticateCredentials({
      deviceId: String(frame?.deviceId || '').toLowerCase(),
      time: Number(frame?.time || 0),
      nonce: String(frame?.nonce || ''),
      sig: String(frame?.sig || ''),
    }, 'GET', state?.path ?? '/', new Uint8Array(0));
    if ('response' in auth) {
      let detail: { error?: string; now?: number } = {};
      try { detail = await auth.response.json() as typeof detail; } catch { /* keep generic */ }
      this.refuseSocket(ws, detail.error ?? 'UNAUTHENTICATED', detail.now);
      return;
    }

    ws.serializeAttachment({ deviceId: auth.deviceId, path: state?.path ?? '/' });
    // One device, few tabs: the cap drops the oldest line when a new one
    // authenticates past it.
    const open = this.socketsForDevice(auth.deviceId).filter((s) => s !== ws && s.readyState === 1);
    if (open.length >= L.socketsPerDevice) {
      try { open[0].close(4000); } catch { /* already closing */ }
    }
    const online = this.onlineDevices();
    try { ws.send(JSON.stringify({ t: 'hello', online })); } catch { /* closing anyway */ }
    this.announce({ t: 'presence', online }, { except: auth.deviceId });
  }

  private refuseSocket(ws: WebSocket, error: string, now?: number): void {
    try { ws.send(JSON.stringify({ t: 'auth-error', error, ...(now ? { now } : {}) })); } catch { /* closing anyway */ }
    try { ws.close(4002); } catch { /* already closing */ }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.socketGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.socketGone(ws);
  }

  private socketGone(ws: WebSocket): void {
    try { ws.close(); } catch { /* the runtime hands us half-closed sockets */ }
    if (this.socketState(ws)?.deviceId) {
      this.announce({ t: 'presence', online: this.onlineDevices(ws) });
    }
  }

  /** Per-socket identity, hibernation-safe: survives the object being evicted
   *  between messages, unlike in-memory maps or tags (tags are immutable
   *  after accept, which is why identity can't ride in them). */
  private socketState(ws: WebSocket): { deviceId: string | null; path: string } | null {
    try {
      return ws.deserializeAttachment() as { deviceId: string | null; path: string } | null;
    } catch {
      return null;
    }
  }

  private socketsForDevice(deviceId: string): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => this.socketState(ws)?.deviceId === deviceId);
  }

  private onlineDevices(exceptWs?: WebSocket): string[] {
    const devices = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exceptWs || ws.readyState !== 1) continue;
      const device = this.socketState(ws)?.deviceId;
      if (device) devices.add(device);
    }
    return [...devices];
  }

  private announce(event: object, to?: { except?: string; only?: string }): void {
    const text = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== 1) continue;
      const device = this.socketState(ws)?.deviceId;
      if (!device) continue; // unauthenticated lines hear nothing
      if (to?.only && device !== to.only) continue;
      if (to?.except && device === to.except) continue;
      try { ws.send(text); } catch { /* one dead socket never blocks the rest */ }
    }
  }

  // ── push wake-up ────────────────────────────────────────────────────────────

  private wake(fromDevice: string): void {
    if (!this.env.VAPID_PUBLIC_KEY || !this.env.VAPID_PRIVATE_KEY || !this.env.VAPID_SUBJECT) return;
    const task = this.wakeDevices(fromDevice).catch(() => {
      console.error('[circle] push wake failed');
    });
    this.ctx.waitUntil(task);
  }

  private async wakeDevices(fromDevice: string): Promise<void> {
    const members = await this.ctx.storage.list<MemberRecord>({ prefix: 'member:' });
    for (const member of members.values()) {
      if (member.deviceId === fromDevice) continue;
      const online = this.socketsForDevice(member.deviceId).some((ws) => ws.readyState === 1);
      if (online) continue;
      const sub = await this.ctx.storage.get<StoredPushSub>(`push:${member.deviceId}`);
      if (!sub || !isAllowedPushEndpoint(sub.endpoint)) continue;
      try {
        await sendPush(this.env, sub, { hop: 1, title: sub.title, body: sub.body }, {
          ttl: 86400, topic: 'hop', urgency: 'high',
        });
      } catch (err) {
        if (/404|410/.test((err as Error)?.message ?? '')) {
          await this.ctx.storage.delete(`push:${member.deviceId}`);
        } else {
          console.error('[circle] push send failed');
        }
      }
    }
  }

  // ── expiry sweep ────────────────────────────────────────────────────────────

  async alarm(): Promise<void> {
    const now = Date.now();
    // Nonces are paged rather than capped: a victim of nonce flooding must be
    // swept clean in one alarm run, not over many. Storage keys come back
    // sorted, so startAfter paginates without skipping or repeating.
    let nonceCursor: string | undefined;
    for (;;) {
      const page = await this.ctx.storage.list<number>({ prefix: 'nonce:', limit: 1000, startAfter: nonceCursor });
      if (page.size === 0) break;
      const expired: string[] = [];
      for (const [key, ts] of page) {
        nonceCursor = key;
        if (typeof ts === 'number' && now - ts >= L.nonceWindowMs) expired.push(key);
      }
      if (expired.length) await this.ctx.storage.delete(expired);
      if (page.size < 1000) break;
    }

    const invites = await this.ctx.storage.list<InviteRecord>({ prefix: 'invite:' });
    const deadInviteKeys: string[] = [];
    for (const [key, invite] of invites) {
      if (invite.expiresAt <= now) deadInviteKeys.push(key, `code:${invite.code}`);
    }
    if (deadInviteKeys.length) await this.ctx.storage.delete(deadInviteKeys);

    const pending = await this.ctx.storage.list<MemberRecord>({ prefix: 'pending:' });
    const deadPending = [...pending.entries()].filter(([, r]) => now - r.joinedAt >= L.inviteTtlMs).map(([k]) => k);
    if (deadPending.length) await this.ctx.storage.delete(deadPending);

    const items = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:' });
    for (const item of items.values()) {
      if (item.expiresAt <= now) await this.dropItem(item);
    }

    const nonceLeft = await this.ctx.storage.list({ prefix: 'nonce:', limit: 1 });
    const inviteLeft = await this.ctx.storage.list({ prefix: 'invite:', limit: 1 });
    const pendingLeft = await this.ctx.storage.list({ prefix: 'pending:', limit: 1 });
    if (nonceLeft.size || inviteLeft.size || pendingLeft.size) {
      await this.setSweep(now + L.sweepMs);
      return;
    }
    const itemsLeft = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:' });
    if (itemsLeft.size) {
      const earliest = Math.min(...[...itemsLeft.values()].map((item) => item.expiresAt));
      await this.setSweep(earliest + 1000);
      return;
    }
    await this.ctx.storage.deleteAlarm();
    this.alarmAt = null;
  }

  private async setSweep(at: number): Promise<void> {
    await this.ctx.storage.setAlarm(at);
    this.alarmAt = at;
  }

  private async armSweep(at: number): Promise<void> {
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt !== null && this.alarmAt <= at) return;
    await this.setSweep(at);
  }

  // ── authentication ──────────────────────────────────────────────────────────

  private async authenticate(
    request: Request, method: string, path: string, rawBody: Uint8Array,
  ): Promise<{ deviceId: string } | { response: Response }> {
    return this.authenticateCredentials({
      deviceId: (request.headers.get('x-st-device') || '').toLowerCase(),
      time: Number(request.headers.get('x-st-time') || '0'),
      nonce: request.headers.get('x-st-nonce') || '',
      sig: request.headers.get('x-st-sig') || '',
    }, method, path, rawBody);
  }

  private async authenticateCredentials(
    credentials: { deviceId: string; time: number; nonce: string; sig: string },
    method: string, path: string, rawBody: Uint8Array,
  ): Promise<{ deviceId: string } | { response: Response }> {
    const { deviceId, time, nonce, sig } = credentials;
    if (!DEVICE_RE.test(deviceId) || !sig || !nonce) return { response: json({ error: 'UNAUTHENTICATED' }, 401) };
    if (!Number.isFinite(time) || Math.abs(Date.now() - time) > L.clockSkewMs) {
      // A device whose clock is a minute off is a real device, not an
      // attacker. Answer with OUR time so it can correct and retry.
      return { response: json({ error: 'STALE', now: Date.now() }, 401) };
    }
    const member = await this.ctx.storage.get<MemberRecord>(`member:${deviceId}`);
    if (!member) return { response: json({ error: 'NOT_A_MEMBER' }, 403) };

    // The body is hashed as BYTES: a 1 MiB sealed chunk is not text, and a
    // text decode would change the digest on one side of the wire. The nonce is
    // written only after this proof succeeds; a forged request must not cost a
    // real device its nonce.
    const ok = await verifySig(member.signPub, sig, method, path, rawBody, time, nonce);
    if (!ok) return { response: json({ error: 'BAD_SIGNATURE' }, 401) };
    if (await this.nonceSeen(deviceId, nonce)) return { response: json({ error: 'REPLAY' }, 409) };
    return { deviceId };
  }

  private async nonceSeen(deviceId: string, nonce: string): Promise<boolean> {
    const key = `nonce:${deviceId}:${nonce.slice(0, 64)}`;
    const seen = await this.ctx.storage.get<number>(key);
    if (seen && Date.now() - seen < L.nonceWindowMs) return true;
    await this.ctx.storage.put(key, Date.now());
    await this.armSweep(Date.now() + L.sweepMs);
    return false;
  }

  private parse<T>(raw: Uint8Array): T | null {
    if (!raw.byteLength) return null;
    try {
      return JSON.parse(new TextDecoder().decode(raw)) as T;
    } catch {
      return null;
    }
  }
}

/**
 * Verify one request signature over `METHOD \n PATH \n sha256(body) \n time \n nonce`.
 *
 * The body is hashed as bytes, never decoded: a mailbox should not care what a
 * signature is attached to beyond "the same bytes I received".
 */
export async function verifySig(
  signPubB64: string, sigB64: string, method: string, path: string, body: Uint8Array, time: number, nonce: string,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      'spki', b64(signPubB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const digest = hex(await crypto.subtle.digest('SHA-256', body));
    const message = `${method}\n${path}\n${digest}\n${time}\n${nonce}`;
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, b64(sigB64), new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}
