import { DurableObject } from 'cloudflare:workers';
import { validateTOTP } from './totp';
import { json, type Env } from './types';
import { normalizeSpaceCode, isValidSpaceCode, generateSpaceCode } from './spaceCode';
import { CIRCLE_LIMITS, readJsonCapped } from './limits';

interface RegistryEntry {
  secret: string;
  /** Anchors the pairing-code window (40s from room creation). */
  createdAt: number;
  expiresAt: number;
}

/**
 * A stable short code for share links: the room's UUID with dashes removed,
 * truncated to 8 chars. Stable for the room's whole life (vs the 6-digit
 * TOTP pairing code, which rotates every 40s), so /s/<code> links keep
 * working long enough to be opened from a chat message.
 */
export function shortCodeOf(roomId: string): string {
  return roomId.replace(/-/g, '').slice(0, 8).toLowerCase();
}

export const SHORT_CODE_RE = /^[0-9a-f]{8}$/;

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Maps roomId → {secret, expiresAt} so a 6-digit TOTP code can locate the
 * room's Durable Object without scanning every room. One instance per UTC day:
 * rooms never outlive a day (12h TTL < 24h), so entries self-expire with the
 * shard. Stale entries are also swept opportunistically during lookup.
 *
 * The Registry holds pairing secrets — the same trust domain as today's Node
 * server (which keeps every room secret in memory). It never sees message
 * contents: the relay path carries only client-side AES-GCM ciphertext.
 *
 * It also owns edge-side abuse protection: per-IP sliding-window counters for
 * pairing attempts and signaling. In-memory is fine — the Registry is a
 * singleton, and a reset on migration only lets a few extra attempts through.
 */
interface RateBucket {
  count: number;
  windowStart: number;
}

/** Cross-circle owner accounting. The raw device public key never becomes a
 *  storage key; the owner record is keyed by its SHA-256. `circles` is needed
 *  so a legacy circle can reconcile pre-existing bytes exactly once and so a
 *  delete/expire path can release only what that circle still has counted. */
interface CircleOwnerRecord {
  totalBytes: number;
  circles: Record<string, number>;
  updatedAt: number;
}

// Documented limits (per IP per window):
//   lookup / resolve-short: 20 / 60s  — a real user does 1–3 lookups
//   push:                    30 / 60s  — agent pushes are bearer-authenticated
//   ws:                      30 / 60s  — one session is 1–2 connections
//   space:                   40 / 60s  — create/join/uploads for a handful of spaces
const RATE_LIMITS: Record<string, { limit: number; windowMs: number }> = {
  lookup: { limit: 20, windowMs: 60_000 },
  'resolve-short': { limit: 20, windowMs: 60_000 },
  push: { limit: 30, windowMs: 60_000 },
  ws: { limit: 30, windowMs: 60_000 },
  space: { limit: 40, windowMs: 60_000 },
  'space-code': { limit: 30, windowMs: 60_000 }, // code checks + join-by-code
  // Circle (M3): a mailbox is chatty — a single item is many chunk PUTs plus
  // an ack per device — so this budget is per IP per minute, not per action.
  circle: { limit: 240, windowMs: 60_000 },
  // Creation is the only Circle route needing no prior membership. A real
  // browser creates one mailbox and keeps it; 30/hour is generous for relink
  // churn but prevents one address from minting idle metadata rows at the
  // general chunk-traffic rate for a month. Owner quotas govern bytes; this
  // bounds the unauthenticated control-plane rows bytes cannot see.
  'circle-create': { limit: 30, windowMs: 60 * 60_000 },
  // The landing page polls the aggregate counters every ~30s; 240/min leaves
  // room for a wall of open tabs and still caps a scraper.
  stats: { limit: 240, windowMs: 60_000 },
  // Public rating votes: 5 a UTC day per IP on the normal day shard.
  rating: { limit: 5, windowMs: 86_400_000 },
};

/** A Worker isolate leases up to this share of an IP's per-window budget in
 *  one Registry call and spends it locally (see rateLimited in index.ts).
 *  Leases come out of the same counter, so an IP can never get more than
 *  `limit` per window in total; a lease left unused in another isolate only
 *  makes the limit stricter for that window. */
const RATE_LEASE_DIVISOR = 5;
const RATE_LEASE_FIRST = 20;

export class Registry extends DurableObject<Env> {
  private rateBuckets = new Map<string, RateBucket>();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/register' && request.method === 'POST') {
      return this.register(request);
    }
    if (url.pathname === '/lookup' && request.method === 'POST') {
      return this.lookup(request);
    }
    if (url.pathname === '/resolve-short' && request.method === 'POST') {
      return this.resolveShort(request);
    }
    if (url.pathname === '/rate-check' && request.method === 'POST') {
      return this.rateCheck(request, false);
    }
    if (url.pathname === '/rate-lease' && request.method === 'POST') {
      return this.rateCheck(request, true);
    }
    // ── Space-code index (F21) ────────────────────────────────────────
    // Runs on the dedicated singleton instance (idFromName('space-codes'));
    // see index.ts for the public endpoints that call these.
    if (url.pathname === '/space-code/register' && request.method === 'POST') {
      return this.spaceCodeRegister(request);
    }
    if (url.pathname === '/space-code/check' && request.method === 'GET') {
      return this.spaceCodeCheck(url);
    }
    if (url.pathname === '/space-code/lookup' && request.method === 'POST') {
      return this.spaceCodeLookup(request);
    }
    if (url.pathname === '/space-code/unregister' && request.method === 'POST') {
      return this.spaceCodeUnregister(request);
    }
    // Internal cross-circle quota ledger. These paths are never routed at the
    // edge; only Circle Durable Objects call them through the REGISTRY binding.
    if (url.pathname === '/circle-owner/reserve' && request.method === 'POST') {
      return this.circleOwnerReserve(request);
    }
    if (url.pathname === '/circle-owner/release' && request.method === 'POST') {
      return this.circleOwnerRelease(request);
    }
    return json({ error: 'not found' }, 404);
  }

  private async jsonBody<T>(request: Request, maxBytes = 2048): Promise<T | null> {
    const parsed = await readJsonCapped<T>(request, maxBytes);
    return parsed.ok ? parsed.value : null;
  }

  /** Bounded per-IP fixed window. /rate-check takes one attempt and returns
   *  ok=false once the limit is hit; /rate-lease takes up to
   *  up to `want` attempts at once (at least limit/RATE_LEASE_FIRST, so
   *  high-limit scopes start with a few) — never more than limit/RATE_LEASE_DIVISOR,
   *  nor more than half of what is left in the window, so leases shrink to
   *  single attempts as the limit nears — and says how many it granted
   *  (0 = limited) and when the window resets. */
  private async rateCheck(request: Request, lease: boolean): Promise<Response> {
    const body = await this.jsonBody<{ ip?: string; scope?: string; want?: number }>(request);
    if (!body) return json({ error: 'bad request' }, 400);
    if (!body.ip || !body.scope) return json({ error: 'bad request' }, 400);
    const cfg = RATE_LIMITS[body.scope];
    if (!cfg) return json({ error: 'bad request' }, 400);
    const key = body.scope + ':' + body.ip;
    const now = Date.now();
    let bucket = this.rateBuckets.get(key);
    if (!bucket || now - bucket.windowStart >= cfg.windowMs) {
      bucket = { count: 0, windowStart: now };
      this.rateBuckets.set(key, bucket);
    }
    const left = cfg.limit - bucket.count;
    const want = lease
      ? Math.min(
          Math.max(1, Math.floor(cfg.limit / RATE_LEASE_FIRST), Math.floor(Number(body.want) || 1)),
          Math.max(1, Math.floor(cfg.limit / RATE_LEASE_DIVISOR)),
          Math.max(1, Math.floor(left / 2)),
        )
      : 1;
    const granted = Math.max(0, Math.min(want, left));
    bucket.count += granted;
    if (!lease) return json({ ok: granted > 0 });
    return json({ ok: granted > 0, granted, resetAt: bucket.windowStart + cfg.windowMs });
  }

  private ownerLedgerKey(ownerKey: string): Promise<string> {
    return sha256Hex(ownerKey).then((hash) => 'circle-owner:' + hash);
  }

  /** Reserve sealed bytes for one owner's aggregate Circle budget. The read,
   *  budget decision, per-circle adjustment, and ledger write all happen in
   *  one DO transaction, so concurrent chunks in different circles cannot
   *  observe the same headroom. `baselineBytes` is trusted only when the
   *  circle is first seen; it exists solely to adopt rows written before the
   *  owner ledger did, and is ignored on every later reserve. */
  private async circleOwnerReserve(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ ownerKey?: unknown; circleId?: unknown; bytes?: unknown; baselineBytes?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: 'bad request' }, 400);
    const { ownerKey, circleId } = parsed.value;
    const bytes = Math.floor(Number(parsed.value.bytes));
    const baselineBytes = Math.floor(Number(parsed.value.baselineBytes) || 0);
    if (typeof ownerKey !== 'string' || !ownerKey || ownerKey.length > CIRCLE_LIMITS.keyChars
      || typeof circleId !== 'string' || !/^[0-9a-f-]{36}$/i.test(circleId)
      || !Number.isFinite(bytes) || bytes <= 0 || bytes > CIRCLE_LIMITS.bytesPerCircle) {
      return json({ error: 'bad request' }, 400);
    }
    const key = await this.ownerLedgerKey(ownerKey);
    const outcome = await this.ctx.storage.transaction(async () => {
      let rec = await this.ctx.storage.get<CircleOwnerRecord>(key);
      if (!rec) rec = { totalBytes: 0, circles: {}, updatedAt: Date.now() };
      const firstSeen = rec.circles[circleId] === undefined;
      let adoptedLegacyBytes = 0;
      if (firstSeen) {
        // Never let a malformed legacy claim adopt more than a whole circle.
        const baseline = Math.max(0, Math.min(CIRCLE_LIMITS.bytesPerCircle, baselineBytes));
        // A positive baseline is pre-existing storage, not a claim the owner
        // can usefully invent from a new circle: the Circle DO computes it from
        // its own persisted meta. It must be tracked even when the circle cap
        // or byte budget refuses the new write, or legacy bytes would become
        // invisible to the aggregate budget. A zero-byte circle still does not
        // spend one of the owner's circle slots until bytes are accepted.
        if (baseline === 0 && Object.keys(rec.circles).length >= CIRCLE_LIMITS.circlesPerOwner) {
          return { ok: false as const, error: 'OWNER_CIRCLE_CAP' as const };
        }
        rec.circles[circleId] = baseline;
        rec.totalBytes += baseline;
        adoptedLegacyBytes = baseline;
      }
      if (rec.totalBytes + bytes > CIRCLE_LIMITS.bytesPerOwner) {
        // Persist a positive legacy adoption even though the new bytes are
        // refused. Otherwise a full legacy circle could be deleted later with
        // nothing accounted against it, while parallel circles reuse budget
        // that is in reality already occupied.
        if (adoptedLegacyBytes > 0) {
          rec.updatedAt = Date.now();
          await this.ctx.storage.put(key, rec);
        }
        return { ok: false as const, error: 'OWNER_FULL' as const };
      }
      rec.circles[circleId] += bytes;
      rec.totalBytes += bytes;
      rec.updatedAt = Date.now();
      await this.ctx.storage.put(key, rec);
      return { ok: true as const };
    });
    if (!outcome.ok) return json({ error: outcome.error }, 413);
    return json({ ok: true });
  }

  /** Release bytes previously counted for a circle. The per-circle floor
   *  makes a duplicated delete/expire callback idempotent; a malformed
   *  over-release can never push another circle's bytes or the owner total
   *  negative. */
  private async circleOwnerRelease(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ ownerKey?: unknown; circleId?: unknown; bytes?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: 'bad request' }, 400);
    const { ownerKey, circleId } = parsed.value;
    const bytes = Math.floor(Number(parsed.value.bytes));
    if (typeof ownerKey !== 'string' || !ownerKey || ownerKey.length > CIRCLE_LIMITS.keyChars
      || typeof circleId !== 'string' || !/^[0-9a-f-]{36}$/i.test(circleId)
      || !Number.isFinite(bytes) || bytes <= 0) {
      return json({ error: 'bad request' }, 400);
    }
    const key = await this.ownerLedgerKey(ownerKey);
    await this.ctx.storage.transaction(async () => {
      const rec = await this.ctx.storage.get<CircleOwnerRecord>(key);
      if (!rec) return;
      const counted = rec.circles[circleId] ?? 0;
      const reduction = Math.min(bytes, counted);
      if (reduction <= 0) return;
      rec.circles[circleId] = counted - reduction;
      rec.totalBytes = Math.max(0, rec.totalBytes - reduction);
      rec.updatedAt = Date.now();
      if (rec.circles[circleId] === 0) delete rec.circles[circleId];
      if (Object.keys(rec.circles).length === 0) await this.ctx.storage.delete(key);
      else await this.ctx.storage.put(key, rec);
    });
    return json({ ok: true });
  }

  private async register(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ roomId?: string; secret?: string; createdAt?: number; expiresAt?: number }>(request);
    if (!body) return json({ error: 'bad request' }, 400);
    if (!body.roomId || !body.secret || typeof body.expiresAt !== 'number') {
      return json({ error: 'bad request' }, 400);
    }
    await this.ctx.storage.put('room:' + body.roomId, {
      secret: body.secret,
      createdAt: typeof body.createdAt === 'number' ? body.createdAt : Date.now(),
      expiresAt: body.expiresAt,
    } satisfies RegistryEntry);
    // A stable short-code alias so /s/<code> share links resolve to the room.
    await this.ctx.storage.put('short:' + shortCodeOf(body.roomId), {
      roomId: body.roomId,
      expiresAt: body.expiresAt,
    });
    return json({ ok: true });
  }

  private async lookup(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string }>(request);
    if (!body) return json({ error: 'Invalid or expired code' }, 404);
    if (!body.code || !/^\d{6}$/.test(body.code)) {
      return json({ error: 'Invalid or expired code' }, 404);
    }
    const now = Date.now();
    const entries = await this.ctx.storage.list<RegistryEntry>({ prefix: 'room:' });
    for (const [key, entry] of entries) {
      if (entry.expiresAt < now) {
        await this.ctx.storage.delete(key); // sweep stale entries
        continue;
      }
      if (await validateTOTP(entry.secret, body.code, entry.createdAt)) {
        return json({ roomId: key.slice('room:'.length) });
      }
    }
    return json({ error: 'Invalid or expired code' }, 404);
  }

  private async resolveShort(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string }>(request);
    if (!body) return json({ error: 'Invalid link' }, 404);
    if (!body.code || !SHORT_CODE_RE.test(body.code)) {
      return json({ error: 'Invalid link' }, 404);
    }
    const entry = await this.ctx.storage.get<{ roomId: string; expiresAt: number }>('short:' + body.code.toLowerCase());
    if (!entry || entry.expiresAt < Date.now()) {
      return json({ error: 'Invalid link' }, 404);
    }
    // Hand back the full credentials so the joiner can go straight to the
    // room's WebSocket — same trust model as a valid 6-digit code.
    const roomEntry = await this.ctx.storage.get<RegistryEntry>('room:' + entry.roomId);
    if (!roomEntry) return json({ error: 'Invalid link' }, 404);
    return json({
      roomId: entry.roomId,
      secret: roomEntry.secret,
      createdAt: roomEntry.createdAt,
    });
  }

  // ── Space-code index (F21) ────────────────────────────────────────────
  // Keyed by sha256(normalizedCode) — the plaintext code is never stored.
  // Entries carry the space's absolute expiresAt so stale codes self-sweep
  // during lookups. Registered by the Space DO at create; removed by the DO
  // at expiry/close AND lazily swept here.

  private async spaceCodeRegister(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string; spaceId?: string; expiresAt?: number }>(request);
    if (!body) return json({ error: 'bad request' }, 400);
    if (!body.code || !body.spaceId || typeof body.expiresAt !== 'number') return json({ error: 'bad request' }, 400);
    const code = normalizeSpaceCode(body.code);
    if (!isValidSpaceCode(code)) return json({ error: 'bad request' }, 400);
    const key = 'scode:' + (await sha256Hex(code));
    const existing = await this.ctx.storage.get<{ spaceId: string; expiresAt: number }>(key);
    const now = Date.now();
    if (existing && existing.expiresAt > now && existing.spaceId !== body.spaceId) {
      return json({ ok: false, suggestion: generateSpaceCode() }); // collision — never overwrite
    }
    await this.ctx.storage.put(key, { spaceId: body.spaceId, expiresAt: body.expiresAt });
    return json({ ok: true });
  }

  private async spaceCodeCheck(url: URL): Promise<Response> {
    const code = normalizeSpaceCode(url.searchParams.get('code') || '');
    if (!isValidSpaceCode(code)) return json({ available: false, reason: 'invalid' });
    const entry = await this.ctx.storage.get<{ spaceId: string; expiresAt: number }>('scode:' + (await sha256Hex(code)));
    const taken = !!entry && entry.expiresAt > Date.now();
    return json({ available: !taken, suggestion: taken ? generateSpaceCode() : undefined });
  }

  private async spaceCodeLookup(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string }>(request);
    if (!body) return json({ error: 'bad request' }, 400);
    const code = normalizeSpaceCode(typeof body.code === 'string' ? body.code : '');
    if (!isValidSpaceCode(code)) return json({ error: 'not found' }, 404);
    const key = 'scode:' + (await sha256Hex(code));
    const entry = await this.ctx.storage.get<{ spaceId: string; expiresAt: number }>(key);
    if (!entry) return json({ error: 'not found' }, 404);
    if (entry.expiresAt < Date.now()) {
      await this.ctx.storage.delete(key); // lazy sweep
      return json({ error: 'not found' }, 404);
    }
    return json({ spaceId: entry.spaceId });
  }

  private async spaceCodeUnregister(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string }>(request);
    if (!body || typeof body.code !== 'string') return json({ error: 'bad request' }, 400);
    await this.ctx.storage.delete('scode:' + (await sha256Hex(normalizeSpaceCode(body.code))));
    return json({ ok: true });
  }
}
