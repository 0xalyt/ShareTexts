import { DurableObject } from 'cloudflare:workers';
import { json, utf8ByteLength, type Env } from './types';
import { CIRCLE_LIMITS as L, readBodyCapped } from './limits';
import { sendPush, type PushSub } from './vapid';
import { workerError } from './logRedaction';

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
  /** The creator member's signing public key. Only this key's circles share
   *  the aggregate owner ledger; it is a public key, never a credential. */
  ownerKey?: string;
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
  /** In-memory throttle only. Six hours is noise against a 35-day horizon. */
  private lastActivityWrite = 0;

  private async load(): Promise<CircleMeta> {
    if (!this.meta) {
      this.meta = (await this.ctx.storage.get<CircleMeta>('meta')) ?? null;
    }
    return this.meta as CircleMeta;
  }

  /** Member activity is what keeps a circle alive. Writes are throttled, not
   *  exact to the millisecond: even a six-hour-old timestamp is more than a
   *  month inside the 35-day deletion horizon. */
  private async touchActivity(): Promise<void> {
    const now = Date.now();
    if (now - this.lastActivityWrite < 6 * 60 * 60 * 1000) return;
    await this.ctx.storage.put('lastActive', now);
    this.lastActivityWrite = now;
    await this.armSweep(now + L.sweepMs);
  }

  /** Owner key for the aggregate budget. New circles store it at creation;
   *  legacy rows derive it once from the earliest member record, which was the
   *  creator before invitations existed. The key is public — the ledger never
   *  treats it as proof by itself; only a working circle membership can make
   *  bytes reach that ledger. */
  private async ownerKeyFor(meta: CircleMeta): Promise<string | null> {
    if (meta.ownerKey) return meta.ownerKey;
    const members = await this.ctx.storage.list<MemberRecord>({ prefix: 'member:' });
    const creator = [...members.values()].sort((a, b) => a.joinedAt - b.joinedAt || a.deviceId.localeCompare(b.deviceId))[0];
    if (!creator) return null;
    const next = { ...meta, ownerKey: creator.signPub };
    await this.ctx.storage.put('meta', next);
    this.meta = next;
    return creator.signPub;
  }

  private async ownerRequest(path: string, body: unknown): Promise<Response | null> {
    if (!this.env.REGISTRY) return null;
    const id = this.env.REGISTRY.idFromName('circle-quotas');
    return this.env.REGISTRY.get(id).fetch(new Request('https://internal' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
  }

  private async reserveOwnerBytes(meta: CircleMeta, bytes: number, baselineBytes: number): Promise<'ok' | 'OWNER_FULL' | 'OWNER_CIRCLE_CAP' | 'LEDGER_UNAVAILABLE'> {
    const ownerKey = await this.ownerKeyFor(meta);
    if (!ownerKey) return 'LEDGER_UNAVAILABLE';
    const res = await this.ownerRequest('/circle-owner/reserve', {
      ownerKey, circleId: meta.circleId, bytes, baselineBytes,
    });
    if (!res) return 'LEDGER_UNAVAILABLE';
    if (res.ok) return 'ok';
    const detail = await res.json().catch(() => ({})) as { error?: string };
    return detail.error === 'OWNER_CIRCLE_CAP' ? 'OWNER_CIRCLE_CAP' : 'OWNER_FULL';
  }

  /** Release is deliberately best-effort-after-commit: the local bytes are
   *  already gone, so a ledger failure can only overcount (safe for storage),
   *  never free budget for bytes that still exist. One retry absorbs ordinary
   *  isolate churn without making user deletion depend on the quota singleton. */
  /** Observe-first Sybil accounting: charge gross accepted bytes to the
   *  per-IP ledger. Best-effort by design — measurement must never break or
   *  slow real traffic, and a lost charge only ever undercounts, which the
   *  sizing pass treats as noise on a signal attackers make enormous.
   *  Batching is the documented optimization for when enforcement lands;
   *  while the ledger is observe-only, exactness beats efficiency. */
  private chargeIpBytes(ipHash: string | null, bytes: number): void {
    if (!ipHash || bytes <= 0 || !this.env.REGISTRY) return;
    const id = this.env.REGISTRY.idFromName('circle-quotas');
    const day = Math.floor(Date.now() / 86400000);
    const promise = this.env.REGISTRY.get(id).fetch(new Request('https://internal/circle-ip/charge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ipHash, bytes, day }),
    })).catch(() => null);
    try { this.ctx.waitUntil(promise); } catch { void promise; }
  }

  /** Enforcement half of the Sybil boundary: read the rolling per-IP and
   *  tenant intake meters before accepting bytes. Chosen failure mode is
   *  closed — a ledger the attacker can disable is no boundary — but the
   *  distinguishable errors let the edge alarm on tenant-wide trouble
   *  instead of confusing it with one heavy user. */
  private async checkIpByteBudget(ipHash: string | null, reserved: number): Promise<'ok' | 'IP_BYTE_CAP' | 'TENANT_BYTE_CAP' | 'LEDGER_UNAVAILABLE'> {
    if (!ipHash || reserved <= 0 || !this.env.REGISTRY) return 'ok';
    const id = this.env.REGISTRY.idFromName('circle-quotas');
    const day = Math.floor(Date.now() / 86400000);
    try {
      const res = await this.env.REGISTRY.get(id).fetch(new Request('https://internal/circle-ip/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ipHash, day }),
      }));
      if (!res?.ok) return 'LEDGER_UNAVAILABLE';
      const meters = await res.json().catch(() => ({})) as { bytes?: number; tenantBytes?: number };
      if ((meters.tenantBytes ?? 0) + reserved > L.tenantCircleIntakeRolling) return 'TENANT_BYTE_CAP';
      if ((meters.bytes ?? 0) + reserved > L.bytesPerIpRolling) return 'IP_BYTE_CAP';
      return 'ok';
    } catch {
      return 'LEDGER_UNAVAILABLE';
    }
  }

  private async releaseOwnerBytes(meta: CircleMeta | null, bytes: number): Promise<void> {
    if (!meta || bytes <= 0) return;
    const ownerKey = await this.ownerKeyFor(meta);
    if (!ownerKey) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.ownerRequest('/circle-owner/release', { ownerKey, circleId: meta.circleId, bytes });
        if (res?.ok) return;
      } catch { /* retry once below */ }
    }
    workerError('[circle] owner budget release deferred');
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const circleId = url.pathname.match(/^\/circle\/([0-9a-f-]{36})/i)?.[1] ?? '';
    if (!UUID_RE.test(circleId)) return json({ error: 'BAD_CIRCLE' }, 400);

    const path = url.pathname.replace(/^\/circle\/[0-9a-f-]+/i, '') || '/';
    const method = request.method;

    // ONE bounded read of the body for the whole request. Cloning a request
    // whose body is a Node string/buffer leaves the original unusable in some
    // runtimes, so the bytes are taken here and handed to auth and handlers
    // alike. The reader cancels on the first byte past the cap; a lying or
    // absent Content-Length cannot turn this into a full-memory buffer.
    const rawBody = method === 'GET' || method === 'DELETE'
      ? new Uint8Array(0)
      : await (async () => {
          const body = await readBodyCapped(request, L.bodyBytes);
          if (!body.ok) return null;
          return body.bytes;
        })();
    if (!rawBody) return json({ error: 'TOO_LARGE' }, 413);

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
        const meta: CircleMeta = { circleId, createdAt: Date.now(), epoch: 1, logSeq: 0, items: 0, bytes: 0, ownerKey: body.signPub };
        const member: MemberRecord = {
          deviceId: body.deviceId,
          signPub: body.signPub,
          ecdhPub: body.ecdhPub,
          ...(typeof body.kemPub === 'string' && body.kemPub ? { kemPub: body.kemPub } : {}),
          joinedAt: meta.createdAt,
        };
        const created = await this.ctx.storage.transaction(async (txn) => {
          if (await txn.get<CircleMeta>('meta')) return false;
          await txn.put('meta', meta);
          await txn.put(`member:${member.deviceId}`, member);
          await txn.put('lastActive', meta.createdAt);
          // New circles are born accounted; only rows written before the
          // byte budget need the legacy measurement pass below.
          await txn.put('acct:v', 1);
          return true;
        });
        if (!created) return json({ error: 'EXISTS' }, 409);
        this.meta = meta;
        // Even a circle whose creator never returns dies by the idle sweep.
        await this.armSweep(meta.createdAt + L.idleMs);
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
      // ── Withdraw: taking the join back is the joiner's, not a member's ──
      if (path === '/withdraw' && method === 'POST') {
        return await this.handleJoinWithdraw(request, url, rawBody);
      }

      // Signatures bind the path the CLIENT sent ("PATH" in the ADR), not the
      // route tail this DO matched — otherwise a client and server disagree.
      const auth = await this.authenticate(request, method, url.pathname, rawBody);
      if ('response' in auth) return auth.response;
      const deviceId = auth.deviceId;
      await this.touchActivity();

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
      workerError('[circle] failed', (err as Error)?.message ?? 'error');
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

  /**
   * The joiner's take-back, and the only other request answered before
   * membership. The signature is verified against the stored pending
   * record's own key — never a key the request merely claims — so the only
   * device that can un-ask is the one that asked. Without this, a joiner
   * who walks away leaves a request the inviter can still approve into a
   * membership nobody on the other end knows about.
   */
  private async handleJoinWithdraw(request: Request, url: URL, rawBody: Uint8Array): Promise<Response> {
    const body = this.parse<{ deviceId: string }>(rawBody);
    if (!body || !DEVICE_RE.test(body.deviceId || '')) return json({ error: 'BAD_DEVICE' }, 400);
    const pending = await this.ctx.storage.get<MemberRecord>(`pending:${body.deviceId}`);
    if (!pending) return json({ error: 'NO_PENDING' }, 404);
    const sig = request.headers.get('x-st-sig') || '';
    const time = Number(request.headers.get('x-st-time') || '0');
    const nonce = request.headers.get('x-st-nonce') || '';
    if (!sig || !nonce) return json({ error: 'UNAUTHENTICATED' }, 401);
    if (Math.abs(Date.now() - time) > L.clockSkewMs) {
      // Same courtesy as the join: say what time it is, so a drifting clock
      // can still take its own request back.
      return json({ error: 'STALE', now: Date.now() }, 401);
    }
    const ok = await verifySig(pending.signPub, sig, request.method, url.pathname, rawBody, time, nonce);
    if (!ok) return json({ error: 'BAD_SIGNATURE' }, 401);
    if (await this.nonceSeen(body.deviceId, nonce)) return json({ error: 'REPLAY' }, 409);
    await this.ctx.storage.delete(`pending:${body.deviceId}`);
    this.announce({ t: 'pending' });
    return json({ ok: true });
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
      const closingMeta = await this.load();
      const closingBytes = closingMeta?.bytes ?? 0;
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      this.alarmAt = null;
      this.meta = null;
      await this.releaseOwnerBytes(closingMeta, closingBytes);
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

  /** One-time migration for circles written before exact byte accounting.
   *  The byte budget is only real if the first post-upgrade write charges the
   *  WHOLE legacy mailbox — measuring just the item being replaced would let
   *  all its sibling items sit outside both the per-circle and owner caps.
   *  Scan the rows that physically exist, in bounded pages, then mark the
   *  migration complete in the same transaction as the corrected meta. */
  private async ensureAccounting(meta: CircleMeta): Promise<CircleMeta> {
    if (await this.ctx.storage.get<number>('acct:v')) return meta;
    const outcome = await this.ctx.storage.transaction(async (txn) => {
      const storedMeta = await txn.get<CircleMeta>('meta');
      if (!storedMeta) return null;
      if (await txn.get<number>('acct:v')) return { meta: storedMeta };

      let items = 0;
      let bytes = 0;
      let itemCursor: string | undefined;
      for (;;) {
        const page = await txn.list<ItemMeta>({ prefix: 'item:', limit: 8, startAfter: itemCursor });
        if (page.size === 0) break;
        for (const [key, row] of page) {
          itemCursor = key;
          items += 1;
          let item = row;
          const measured = Array.isArray(row.stored) && row.sizes && Number.isFinite(row.bytes);
          if (!measured) {
            const stored: number[] = [];
            const sizes: Record<number, number> = {};
            let itemBytes = 0;
            let chunkCursor: string | undefined;
            for (;;) {
              const chunks = await txn.list<ArrayBuffer>({ prefix: `chunk:${row.itemId}:`, limit: 16, startAfter: chunkCursor });
              if (chunks.size === 0) break;
              for (const [chunkKey, buf] of chunks) {
                chunkCursor = chunkKey;
                const idx = Number(chunkKey.slice(`chunk:${row.itemId}:`.length));
                if (!Number.isInteger(idx)) continue;
                stored.push(idx);
                sizes[idx] = buf?.byteLength ?? 0;
                itemBytes += buf?.byteLength ?? 0;
              }
              if (chunks.size < 16) break;
            }
            stored.sort((a, b) => a - b);
            item = { ...row, stored, sizes, bytes: itemBytes };
            await txn.put(key, item);
          }
          bytes += item.bytes ?? 0;
        }
        if (page.size < 8) break;
      }

      const nextMeta = { ...storedMeta, items, bytes };
      await txn.put('meta', nextMeta);
      await txn.put('acct:v', 1);
      return { meta: nextMeta };
    });
    if (outcome?.meta) {
      this.meta = outcome.meta;
      return outcome.meta;
    }
    return meta;
  }

  /** Measure and mark one pre-accounting item atomically. The scan and the
   *  meta-byte adoption share a storage transaction: concurrent item lists or
   *  a list racing the first replacement write cannot fold the same legacy
   *  bytes into the mailbox twice, and a crash cannot leave `stored` set
   *  without the corresponding byte total. This per-item path is a defense
   *  against corrupted rows; ordinary legacy circles are fully migrated once
   *  by ensureAccounting before a byte-bearing operation can use them. */
  private async migrateItemAccounting(itemId: string): Promise<{ item: ItemMeta; meta: CircleMeta | null } | null> {
    const outcome = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<ItemMeta>(`item:${itemId}`);
      if (!current) return null;
      const storedMeta = (await txn.get<CircleMeta>('meta')) ?? null;
      if (current.stored) return { item: current, meta: storedMeta, changed: false as const };

      // list() hydrates values. A legacy item can hold up to 200 sealed
      // chunks, so measure it in pages rather than spiking the isolate with
      // the whole item merely to build its accounting row.
      const stored: number[] = [];
      const sizes: Record<number, number> = {};
      let bytes = 0;
      let chunkCursor: string | undefined;
      for (;;) {
        const chunks = await txn.list<ArrayBuffer>({ prefix: `chunk:${itemId}:`, limit: 16, startAfter: chunkCursor });
        if (chunks.size === 0) break;
        for (const [key, buf] of chunks) {
          chunkCursor = key;
          const idx = Number(key.slice(`chunk:${itemId}:`.length));
          if (!Number.isInteger(idx)) continue;
          stored.push(idx);
          sizes[idx] = buf?.byteLength ?? 0;
          bytes += buf?.byteLength ?? 0;
        }
        if (chunks.size < 16) break;
      }
      stored.sort((a, b) => a - b);
      const item: ItemMeta = { ...current, stored, sizes, bytes };
      await txn.put(`item:${itemId}`, item);
      let nextMeta = storedMeta;
      if (storedMeta) {
        nextMeta = { ...storedMeta, bytes: (storedMeta.bytes ?? 0) + bytes };
        await txn.put('meta', nextMeta);
      }
      return { item, meta: nextMeta, changed: true as const };
    });
    if (outcome?.meta) this.meta = outcome.meta;
    return outcome ? { item: outcome.item, meta: outcome.meta } : null;
  }

  private async handleItems(meta: CircleMeta): Promise<Response> {
    await this.ensureAccounting(meta);
    const all = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:' });
    const now = Date.now();
    const live: ItemMeta[] = [];
    for (const item of all.values()) {
      if (item.expiresAt <= now) {
        await this.dropItem(item);
        continue;
      }
      // Items written before chunk accounting have no `stored` — and without
      // it `ready` would be a lie, because nobody knows whether every chunk
      // is really there. Migrate once, atomically, before showing the row.
      let liveItem = item;
      if (!item.stored) {
        const migrated = await this.migrateItemAccounting(item.itemId);
        if (!migrated) continue;
        liveItem = migrated.item;
      }
      live.push(liveItem);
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
    // Measure the whole legacy mailbox before even the first NEW post-upgrade
    // item is allowed. Without this ordering, bytes in sibling legacy items
    // would remain invisible to both the circle total and the owner baseline.
    let mailboxMeta = await this.ensureAccounting(meta);
    let existing = await this.ctx.storage.get<ItemMeta>(`item:${itemId}`);
    const chunks = Number(request.headers.get('x-st-chunks') || '0');
    const epoch = Number(request.headers.get('x-st-epoch') || '0');
    if (existing && existing.fromDevice !== fromDevice) return json({ error: 'NOT_YOURS' }, 403);
    if (!existing && mailboxMeta.items >= L.itemsPerCircle) return json({ error: 'ITEM_CAP' }, 507);
    if (!existing && (!Number.isInteger(chunks) || chunks < 1 || chunks > L.chunksPerItem)) {
      return json({ error: 'BAD_CHUNKS' }, 400);
    }
    if (idx >= (existing?.chunks ?? chunks)) return json({ error: 'BAD_CHUNK' }, 400);
    if (!existing && idx !== 0) return json({ error: 'NO_ITEM' }, 404);
    if (rawBody.byteLength === 0) return json({ error: 'EMPTY' }, 400);
    if (rawBody.byteLength > L.chunkBytes) return json({ error: 'TOO_LARGE' }, 413);

    // A replacement write is also an accounting write. Migrate the legacy row
    // before estimating or reserving so a pre-accounting chunk cannot evade
    // either the per-circle byte total or the owner baseline adopted below.
    if (existing && !existing.stored) {
      const migrated = await this.migrateItemAccounting(itemId);
      if (!migrated) return json({ error: 'NO_ITEM' }, 404);
      existing = migrated.item;
      if (migrated.meta) mailboxMeta = migrated.meta;
    }

    // Estimate this write outside the transaction so the cross-circle ledger
    // can be charged before any byte is durably accepted. The transaction
    // below recomputes the delta; if a same-index replacement raced us and the
    // real cost is larger, the write is rejected as CONCURRENT_UPLOAD rather
    // than letting the ledger undercount. Any unused reservation is released.
    const tracked0 = !!existing?.stored || !existing;
    const already0 = tracked0 && (existing?.stored ?? []).includes(idx);
    const estimatedDelta = !existing
      ? rawBody.byteLength
      : tracked0 && !already0
        ? rawBody.byteLength
        : already0
          ? rawBody.byteLength - (existing!.sizes?.[idx] ?? rawBody.byteLength)
          : 0;
    const reserved = Math.max(0, estimatedDelta);
    const baseline = mailboxMeta.bytes ?? 0;
    let ownerReserved = 0;
    if (reserved > 0) {
      const ipVerdict = await this.checkIpByteBudget(request.headers.get('x-st-circle-ip'), reserved);
      if (ipVerdict === 'IP_BYTE_CAP' || ipVerdict === 'TENANT_BYTE_CAP') return json({ error: ipVerdict }, 413);
      if (ipVerdict === 'LEDGER_UNAVAILABLE') return json({ error: 'OWNER_LEDGER_UNAVAILABLE' }, 503);
      const owner = await this.reserveOwnerBytes(mailboxMeta, reserved, baseline);
      if (owner !== 'ok') {
        if (owner === 'LEDGER_UNAVAILABLE') return json({ error: 'OWNER_LEDGER_UNAVAILABLE' }, 503);
        return json({ error: owner }, 413);
      }
      ownerReserved = reserved;
    }

    // A fresh, dedicated buffer: never a view into a request's memory.
    const buf = rawBody.slice().buffer;
    const wasReady = existing ? !existing.stored || existing.stored.length >= existing.chunks : false;
    const outcome = await this.ctx.storage.transaction(async (txn) => {
      const storedMeta = await txn.get<CircleMeta>('meta');
      if (!storedMeta) return { status: 'gone' as const };
      const current = await txn.get<ItemMeta>(`item:${itemId}`);
      if (current && current.fromDevice !== fromDevice) return { status: 'not_yours' as const };
      // A write that observed an existing item before a delete/expire race
      // must not recreate it behind the delete. A genuinely fresh retry starts
      // this handler again, sees no prior row, and may reuse the id honestly.
      if (!current && existing) return { status: 'item_gone' as const };
      if (!current && storedMeta.items >= L.itemsPerCircle) return { status: 'item_cap' as const };

      const tracked = !!current?.stored || !current;
      const already = tracked && (current?.stored ?? []).includes(idx);
      const newIndex = tracked && !already;
      const delta = !current
        ? rawBody.byteLength
        : newIndex
          ? rawBody.byteLength
          : already
            ? rawBody.byteLength - (current!.sizes?.[idx] ?? rawBody.byteLength)
            : 0;
      if (delta > reserved) return { status: 'concurrent' as const };
      if (delta > 0 && (storedMeta.bytes ?? 0) + delta > L.bytesPerCircle) return { status: 'mailbox_full' as const };

      let item: ItemMeta;
      let nextMeta = storedMeta;
      if (!current) {
        const now = Date.now();
        item = {
          itemId, fromDevice, epoch: epoch || storedMeta.epoch,
          size: Number(request.headers.get('x-st-size') || '0'),
          chunks, createdAt: now, expiresAt: now + L.itemTtlMs, acks: [],
          stored: [idx], bytes: rawBody.byteLength, sizes: { [idx]: rawBody.byteLength },
        };
        nextMeta = { ...storedMeta, items: storedMeta.items + 1, bytes: (storedMeta.bytes ?? 0) + rawBody.byteLength };
      } else {
        item = current;
        if (tracked) {
          item = {
            ...current,
            stored: newIndex ? [...(current.stored ?? []), idx].sort((a, b) => a - b) : (current.stored ?? []),
            sizes: { ...(current.sizes ?? {}), [idx]: rawBody.byteLength },
            bytes: (current.bytes ?? 0) + delta,
          };
          if (delta !== 0) nextMeta = { ...storedMeta, bytes: (storedMeta.bytes ?? 0) + delta };
        }
      }
      await txn.put(`chunk:${itemId}:${idx}`, buf);
      await txn.put(`item:${itemId}`, item);
      if (nextMeta !== storedMeta) await txn.put('meta', nextMeta);
      return { status: 'ok' as const, item, nextMeta, delta, isNew: !current };
    });

    if (outcome.status !== 'ok') {
      if (ownerReserved > 0) await this.releaseOwnerBytes(mailboxMeta, ownerReserved);
      if (outcome.status === 'gone') return json({ error: 'NO_CIRCLE' }, 404);
      if (outcome.status === 'item_gone') return json({ error: 'NO_ITEM' }, 404);
      if (outcome.status === 'not_yours') return json({ error: 'NOT_YOURS' }, 403);
      if (outcome.status === 'item_cap') return json({ error: 'ITEM_CAP' }, 507);
      if (outcome.status === 'mailbox_full') return json({ error: 'MAILBOX_FULL' }, 507);
      return json({ error: 'CONCURRENT_UPLOAD' }, 409);
    }

    this.meta = outcome.nextMeta;
    if (outcome.isNew) await this.armSweep(outcome.item.expiresAt + 1000);
    const unused = ownerReserved - Math.max(0, outcome.delta);
    if (unused > 0) await this.releaseOwnerBytes(mailboxMeta, unused);
    if (outcome.delta < 0) await this.releaseOwnerBytes(mailboxMeta, -outcome.delta);

    if (outcome.delta > 0) this.chargeIpBytes(request.headers.get('x-st-circle-ip'), outcome.delta);
    const ready = !outcome.item.stored || outcome.item.stored.length >= outcome.item.chunks;
    if (!wasReady && ready) {
      this.announce({ t: 'item', id: itemId }, { except: fromDevice });
      this.wake(fromDevice);
    }
    return json({ ok: true, idx, bytes: rawBody.byteLength });
  }

  private async handleChunkGet(
    _deviceId: string, meta: CircleMeta, itemId: string, idx: number,
  ): Promise<Response> {
    await this.ensureAccounting(meta);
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

  private async handleDelete(deviceId: string, meta: CircleMeta, itemId: string): Promise<Response> {
    await this.ensureAccounting(meta);
    const item = await this.ctx.storage.get<ItemMeta>(`item:${itemId}`);
    if (!item) return json({ error: 'NO_ITEM' }, 404);
    if (item.fromDevice !== deviceId) return json({ error: 'NOT_YOURS' }, 403);
    await this.dropItem(item);
    this.announce({ t: 'gone', id: itemId }, { except: deviceId });
    return json({ ok: true });
  }

  private async dropItem(item: ItemMeta): Promise<void> {
    // Existence, chunk deletion, and counter settlement share one storage
    // transaction. A double delete or an expire/delete race therefore drops
    // the item and releases its bytes exactly once; chunk keys are enumerated
    // inside the transaction rather than trusting item.chunks.
    const dropped = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<ItemMeta>(`item:${item.itemId}`);
      if (!current) return null;
      // Chunk values are large. Page them instead of hydrating a full item
      // (potentially hundreds of MiB) just to enumerate keys for deletion.
      // The item row remains until every page has been issued inside this
      // transaction, so it is still the exact-once release guard.
      const keys = [`item:${item.itemId}`];
      let chunkCursor: string | undefined;
      for (;;) {
        const chunks = await txn.list({ prefix: `chunk:${item.itemId}:`, limit: 16, startAfter: chunkCursor });
        if (chunks.size === 0) break;
        const pageKeys = [...chunks.keys()];
        chunkCursor = pageKeys[pageKeys.length - 1];
        keys.push(...pageKeys);
        if (chunks.size < 16) break;
      }
      for (let i = 0; i < keys.length; i += 100) await txn.delete(keys.slice(i, i + 100));
      const storedMeta = await txn.get<CircleMeta>('meta');
      let nextMeta: CircleMeta | null = null;
      if (storedMeta) {
        nextMeta = {
          ...storedMeta,
          items: Math.max(0, storedMeta.items - 1),
          bytes: Math.max(0, (storedMeta.bytes ?? 0) - (current.bytes ?? 0)),
        };
        await txn.put('meta', nextMeta);
      }
      return { bytes: current.bytes ?? 0, nextMeta };
    });
    if (!dropped) return;
    if (dropped.nextMeta) this.meta = dropped.nextMeta;
    await this.releaseOwnerBytes(dropped.nextMeta ?? this.meta, dropped.bytes);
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
    await this.touchActivity();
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
      workerError('[circle] push wake failed');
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
          workerError('[circle] push send failed');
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

    // Orphaned code aliases are removed even when their invite row vanished
    // through corruption or an older partially-failed sweep.
    const codeAliases = await this.ctx.storage.list<string>({ prefix: 'code:' });
    const orphanCodes: string[] = [];
    for (const [key, inviteId] of codeAliases) {
      if (!(await this.ctx.storage.get<InviteRecord>(`invite:${inviteId}`))) orphanCodes.push(key);
    }
    if (orphanCodes.length) await this.ctx.storage.delete(orphanCodes);

    const pending = await this.ctx.storage.list<MemberRecord>({ prefix: 'pending:' });
    const deadPending = [...pending.entries()].filter(([, r]) => now - r.joinedAt >= L.inviteTtlMs).map(([k]) => k);
    if (deadPending.length) await this.ctx.storage.delete(deadPending);

    // Expiry and idle deletion release exactly what the circle physically
    // held. Run the one-time legacy measurement before either path can treat
    // an unmeasured pre-accounting item as zero bytes.
    const metaForAccounting = await this.load();
    if (metaForAccounting) await this.ensureAccounting(metaForAccounting);

    const items = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:' });
    const liveItems: ItemMeta[] = [];
    for (const item of items.values()) {
      if (item.expiresAt <= now) await this.dropItem(item);
      else liveItems.push(item);
    }

    // Orphaned chunks can be left only by corruption or a partial legacy write.
    // Page them; deleting while iterating is safe because the cursor value is
    // captured before any deletion in that page.
    let chunkCursor: string | undefined;
    for (;;) {
      const page = await this.ctx.storage.list({ prefix: 'chunk:', limit: 16, startAfter: chunkCursor });
      if (page.size === 0) break;
      const orphanChunks: string[] = [];
      for (const key of page.keys()) {
        chunkCursor = key;
        const rest = key.slice('chunk:'.length);
        const itemId = rest.slice(0, 36);
        if (!UUID_RE.test(itemId) || !(await this.ctx.storage.get<ItemMeta>(`item:${itemId}`))) orphanChunks.push(key);
      }
      for (let i = 0; i < orphanChunks.length; i += 100) await this.ctx.storage.delete(orphanChunks.slice(i, i + 100));
      if (page.size < 16) break;
    }

    const meta = await this.load();
    if (!meta) {
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      this.alarmAt = null;
      return;
    }

    // Legacy circles predate the activity key. Derive the most generous
    // timestamp we can prove (member joins and item creation) once; new writes
    // then come from authenticated member activity. This can only make an old
    // circle live longer, never delete an active one early.
    let lastActive = await this.ctx.storage.get<number>('lastActive');
    if (!Number.isFinite(lastActive) || lastActive! <= 0) {
      const members = await this.ctx.storage.list<MemberRecord>({ prefix: 'member:' });
      lastActive = Math.max(
        meta.createdAt,
        ...[...members.values()].map((m) => m.joinedAt),
        ...liveItems.map((item) => item.createdAt),
      );
      await this.ctx.storage.put('lastActive', lastActive);
    }

    // Items already die at 30 days. At 35 days of complete member silence the
    // mailbox is therefore guaranteed to contain nothing a member could still
    // legitimately fetch, and deleting it returns both its rows and its owner
    // budget instead of letting abandoned circles become permanent storage.
    if (now - lastActive! >= L.idleMs) {
      const closingBytes = meta.bytes ?? 0;
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.close(4001, 'idle'); } catch { /* already closing */ }
      }
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      this.alarmAt = null;
      this.meta = null;
      await this.releaseOwnerBytes(meta, closingBytes);
      return;
    }

    const deadlines: number[] = [lastActive! + L.idleMs];
    const nonceLeft = await this.ctx.storage.list({ prefix: 'nonce:', limit: 1 });
    const inviteLeft = await this.ctx.storage.list({ prefix: 'invite:', limit: 1 });
    const pendingLeft = await this.ctx.storage.list({ prefix: 'pending:', limit: 1 });
    if (nonceLeft.size || inviteLeft.size || pendingLeft.size) deadlines.push(now + L.sweepMs);
    if (liveItems.length) deadlines.push(Math.min(...liveItems.map((item) => item.expiresAt)) + 1000);
    await this.setSweep(Math.min(...deadlines));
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
