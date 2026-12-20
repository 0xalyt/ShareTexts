import { DurableObject } from 'cloudflare:workers';
import { validateTOTP, totpSeries, TOTP_PERIOD, TOTP_VALIDATION_WINDOW } from './totp';
import { json, type Env } from './types';
import { normalizeSpaceCode, isValidSpaceCode, generateSpaceCode } from './spaceCode';
import { CIRCLE_LIMITS, readJsonCapped } from './limits';
import {
  spaceQuotaExpiryKey,
  spaceQuotaLeaseKey,
  spaceQuotaLimits,
  SPACE_QUOTA_CHARGE_MAX,
  SPACE_QUOTA_EXPIRY_PAGE,
  type SpaceQuotaLease,
  type SpaceQuotaTotals,
} from './spaceQuota';
import {
  decayedDiscoveryLevel,
  DISCOVERY_IP_ROWS_MAX,
  DISCOVERY_PROOF_TTL_MS,
  DISCOVERY_SCOPES,
  isDiscoveryScope,
  requiredDiscoveryDifficulty,
  type DiscoveryProofChallenge,
  type DiscoveryScope,
} from './discoveryGuard';

interface RegistryEntry {
  secret: string;
  credentialV?: number;
  /** Anchors the pairing-code window (90s from room creation). */
  createdAt: number;
  expiresAt: number;
}

function isTotpSecret(secret: unknown): secret is string {
  return typeof secret === 'string' && /^[A-Z2-7]{26,64}$/i.test(secret.replace(/=+$/, ''));
}

function isStoredRegistryEntry(entry: unknown): entry is RegistryEntry {
  const candidate = entry as Partial<RegistryEntry> | null;
  return !!candidate
    && isTotpSecret(candidate.secret)
    && typeof candidate.createdAt === 'number' && Number.isSafeInteger(candidate.createdAt)
    && typeof candidate.expiresAt === 'number' && Number.isSafeInteger(candidate.expiresAt);
}

interface IndexedRegistryEntry extends RegistryEntry {
  /** Codes currently pointing at this room in memory. They are only lookup
   *  candidates: every hit is still validated against the room TOTP before a
   *  room id is returned. */
  codes: string[];
  reindexAt: number;
  reindexSlot: number;
}

/** Extra counters indexed beyond validation's forward edge. The four-extra-
 *  counter horizon gives one room a four-rotation maintenance cadence (six
 *  minutes) rather than work on every 90-second rotation, while lookup
 *  candidates remain only a few small strings per room. */
const TOTP_INDEX_AHEAD_STEPS = 4;
const TOTP_INDEX_SLOT_MS = 1000;
const REGISTRY_INDEX_PAGE_SIZE = 512;
const ROOM_EXPIRY_PREFIX = 'rexp:';
const ROOM_EXPIRY_PAGE = 64;

function roomExpiryKey(roomId: string, expiresAt: number): string {
  return ROOM_EXPIRY_PREFIX + String(expiresAt).padStart(15, '0') + ':' + roomId;
}

function parseRoomExpiryKey(key: string): { expiresAt: number; roomId: string } | null {
  if (!key.startsWith(ROOM_EXPIRY_PREFIX)) return null;
  const rest = key.slice(ROOM_EXPIRY_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const expiresAt = Number(rest.slice(0, sep));
  const roomId = rest.slice(sep + 1);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || !roomId) return null;
  return { expiresAt, roomId };
}

/**
 * A stable short code for share links: the room's UUID with dashes removed,
 * truncated to 8 chars. Stable for the room's whole life (vs the 6-digit
 * TOTP pairing code, which rotates every 90s), so /s/<code> links keep
 * working long enough to be opened from a chat message.
 */
export function shortCodeOf(roomId: string): string {
  return roomId.replace(/-/g, '').slice(0, 8).toLowerCase();
}

export const SHORT_CODE_RE = /^[0-9a-f]{8}$/i;

async function sha256Bytes(input: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
}

async function sha256Hex(input: string): Promise<string> {
  return [...await sha256Bytes(input)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecodeText(input: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - input.length % 4) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}

function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0;
  for (const byte of digest) {
    if (byte === 0) { bits += 8; continue; }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

interface DiscoveryBucket {
  level: number;
  updatedAt: number;
}

interface VerifiedDiscoveryProof {
  challenge: DiscoveryProofChallenge;
  spendKey: string;
}

const DISCOVERY_SECRET_KEY = 'dg:v1:secret';
const DISCOVERY_GLOBAL_PREFIX = 'dg:v1:global:';
const DISCOVERY_SPEND_PREFIX = 'dg:v1:spent:';

function discoverySpendKey(expiresAt: number, digestHex: string): string {
  return DISCOVERY_SPEND_PREFIX + String(expiresAt).padStart(15, '0') + ':' + digestHex;
}

/**
 * Maps roomId → {secret, expiresAt} so a 6-digit TOTP code can locate the
 * room's Durable Object without scanning every room. One instance per UTC day;
 * lookups query today and yesterday so a room created before midnight remains
 * discoverable while its entry lives. Stale entries are swept opportunistically.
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
  // Product telemetry + batched usage insights: 1-3 requests per visit.
  event: { limit: 60, windowMs: 60_000 },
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
  private roomEntries = new Map<string, IndexedRegistryEntry>();
  private codeIndex = new Map<string, Set<string>>();
  private indexBuckets = new Map<number, Set<string>>();
  private indexHeap: number[] = [];
  private indexLoaded = false;
  private indexLock: Promise<void> = Promise.resolve();
  private alarmLock: Promise<void> = Promise.resolve();
  private discoveryIpBuckets = new Map<string, DiscoveryBucket>();
  private discoveryPowSecretCache: string | null = null;
  private discoveryPowKeyPromise: Promise<CryptoKey> | null = null;
  private bearerCodeBuckets = new Map<string, number>();
  private bearerWindow = -1;

  private allowBearerResolution(code: string, ip?: string): boolean {
    if (!ip) return true;
    const window = Math.floor(Date.now() / 60_000);
    if (window !== this.bearerWindow) {
      this.bearerWindow = window;
      this.bearerCodeBuckets.clear();
    }
    const key = code + ':' + ip;
    const count = this.bearerCodeBuckets.get(key) ?? 0;
    if (count >= 10) return false;
    if (!count && this.bearerCodeBuckets.size >= 10_000) return true;
    this.bearerCodeBuckets.set(key, count + 1);
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/register' && request.method === 'POST') {
      return this.register(request);
    }
    if (url.pathname === '/unregister' && request.method === 'POST') {
      return this.unregister(request);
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
    // Internal adaptive proof-of-work ledger. The edge uses one dedicated
    // singleton instance; these routes are never public.
    if (url.pathname === '/discovery-guard/attempt' && request.method === 'POST') {
      return this.discoveryAttempt(request);
    }
    if (url.pathname === '/discovery-guard/hit' && request.method === 'POST') {
      return this.discoveryHit(request);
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
    // Internal per-IP circle byte ledger — observation only. Circles charge
    // gross accepted bytes here; nothing is ever refused on this ledger yet.
    // The Sybil design sizes its enforcement from what these rows measure.
    if (url.pathname === '/circle-ip/charge' && request.method === 'POST') {
      return this.circleIpCharge(request);
    }
    if (url.pathname === '/circle-ip/read' && request.method === 'POST') {
      return this.circleIpRead(request);
    }
    // Internal cross-space aggregate quota ledger. The edge never routes these;
    // Space objects use the dedicated idFromName('space-quotas') singleton.
    if (url.pathname === '/space-quota/open' && request.method === 'POST') {
      return this.spaceQuotaOpen(request);
    }
    if (url.pathname === '/space-quota/charge' && request.method === 'POST') {
      return this.spaceQuotaCharge(request);
    }
    if (url.pathname === '/space-quota/credit' && request.method === 'POST') {
      return this.spaceQuotaCredit(request);
    }
    if (url.pathname === '/space-quota/release' && request.method === 'POST') {
      return this.spaceQuotaRelease(request);
    }
    return json({ error: 'not found' }, 404);
  }

  /** Gross accepted circle bytes per IP-hash per day bucket. The key never
   *  holds a raw IP — the edge hashes with a deployment key before the DO
   *  chain sees anything, so this ledger cannot become a browsing history.
   *  Rows live in day buckets; the rolling window reads today and yesterday,
   *  and older buckets are swept lazily as charges arrive. */
  private async circleIpCharge(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ ipHash?: string; bytes?: number; day?: number }>(request);
    if (!body || typeof body.ipHash !== 'string' || !/^[0-9a-f]{64}$/i.test(body.ipHash)) {
      return json({ error: 'bad request' }, 400);
    }
    if (!Number.isFinite(body.bytes) || (body.bytes as number) <= 0) return json({ error: 'bad request' }, 400);
    const day = Number.isInteger(body.day) ? body.day as number : Math.floor(Date.now() / 86400000);
    const key = `ipbyte:${day}:${body.ipHash.toLowerCase()}`;
    const tenantKey = `tenantbyte:${day}`;
    const charged = Math.floor(body.bytes as number);
    await this.ctx.storage.transaction(async () => {
      const current = (await this.ctx.storage.get<number>(key)) ?? 0;
      const tenant = (await this.ctx.storage.get<number>(tenantKey)) ?? 0;
      await this.ctx.storage.put(key, current + charged);
      // Tenant intake rides the SAME transaction: a distributed botnet is
      // exactly the case where per-IP rows stay small while the sum explodes,
      // so the two meters can never drift apart under concurrency.
      await this.ctx.storage.put(tenantKey, tenant + charged);
    });
    // Lazy sweep: rarely, and never on the hot path's critical latency —
    // rows older than the rolling window are worthless to measurement.
    if (Math.random() < 0.05) {
      const cutoff = day - 2;
      for (const prefix of ['ipbyte:', 'tenantbyte:']) {
        const rows = await this.ctx.storage.list<number>({ prefix });
        const stale = [...rows.keys()].filter(k => Number(k.split(':')[1]) < cutoff);
        if (stale.length) await this.ctx.storage.delete(stale);
      }
    }
    return json({ ok: true });
  }

  private async circleIpRead(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ ipHash?: string; day?: number }>(request);
    if (!body || typeof body.ipHash !== 'string' || !/^[0-9a-f]{64}$/i.test(body.ipHash)) {
      return json({ error: 'bad request' }, 400);
    }
    const day = Number.isInteger(body.day) ? body.day as number : Math.floor(Date.now() / 86400000);
    const hash = body.ipHash.toLowerCase();
    let bytes = 0;
    let tenantBytes = 0;
    for (const d of [day, day - 1]) {
      bytes += (await this.ctx.storage.get<number>(`ipbyte:${d}:${hash}`)) ?? 0;
      tenantBytes += (await this.ctx.storage.get<number>(`tenantbyte:${d}`)) ?? 0;
    }
    return json({ bytes, tenantBytes });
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

  private validDiscoveryBucket(value: unknown, now: number): DiscoveryBucket {
    const candidate = value as Partial<DiscoveryBucket> | null | undefined;
    return {
      level: typeof candidate?.level === 'number' && Number.isFinite(candidate.level) && candidate.level > 0 ? candidate.level : 0,
      updatedAt: typeof candidate?.updatedAt === 'number' && Number.isSafeInteger(candidate.updatedAt) ? candidate.updatedAt : now,
    };
  }

  private discoveryMemoryLevel(scope: DiscoveryScope, ip: string, refillPerMinute: number, now: number): { level: number; missing: boolean } {
    const key = scope + ':' + ip;
    const stored = this.discoveryIpBuckets.get(key);
    if (!stored) return { level: 0, missing: true };
    return { level: decayedDiscoveryLevel(stored.level, stored.updatedAt, refillPerMinute, now), missing: false };
  }

  private putDiscoveryMemoryLevel(scope: DiscoveryScope, ip: string, level: number, now: number): void {
    const key = scope + ':' + ip;
    if (!this.discoveryIpBuckets.has(key) && this.discoveryIpBuckets.size >= DISCOVERY_IP_ROWS_MAX) {
      let victimKey: string | null = null;
      let victimRatio = Infinity;
      let victimUpdatedAt = Infinity;
      for (const [candidateKey, bucket] of this.discoveryIpBuckets) {
        const rowScope = candidateKey.slice(0, candidateKey.indexOf(':')) as DiscoveryScope;
        const rowConfig = DISCOVERY_SCOPES[rowScope];
        const decayed = decayedDiscoveryLevel(bucket.level, bucket.updatedAt, rowConfig.ipRefillPerMinute, now);
        if (decayed === 0) {
          this.discoveryIpBuckets.delete(candidateKey);
          continue;
        }
        const ratio = decayed / (rowConfig.ipCapacity * 3);
        if (ratio < victimRatio || (ratio === victimRatio && bucket.updatedAt < victimUpdatedAt)) {
          victimKey = candidateKey;
          victimRatio = ratio;
          victimUpdatedAt = bucket.updatedAt;
        }
      }
      // The table is a bounded best-effort heuristic, not the authority. Keep
      // it useful for legitimate fresh IPs by evicting the weakest row; the
      // durable global bucket still carries cross-IP scan pressure.
      if (this.discoveryIpBuckets.size >= DISCOVERY_IP_ROWS_MAX && victimKey) this.discoveryIpBuckets.delete(victimKey);
    }
    this.discoveryIpBuckets.set(key, { level, updatedAt: now });
  }

  private async discoverySecret(): Promise<string> {
    if (this.discoveryPowSecretCache) return this.discoveryPowSecretCache;
    const existing = await this.ctx.storage.get<string>(DISCOVERY_SECRET_KEY);
    if (typeof existing === 'string' && existing.length >= 48) {
      this.discoveryPowSecretCache = existing;
      return existing;
    }
    const generated = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const secret = await this.ctx.storage.transaction(async () => {
      const again = await this.ctx.storage.get<string>(DISCOVERY_SECRET_KEY);
      if (typeof again === 'string' && again.length >= 48) return again;
      await this.ctx.storage.put(DISCOVERY_SECRET_KEY, generated);
      return generated;
    });
    this.discoveryPowSecretCache = secret;
    return secret;
  }

  private async discoveryHmacKey(): Promise<CryptoKey> {
    if (!this.discoveryPowKeyPromise) {
      const secret = await this.discoverySecret();
      this.discoveryPowKeyPromise = crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
    }
    return this.discoveryPowKeyPromise;
  }

  private async signDiscoveryPayload(payload: string): Promise<string> {
    const signature = await crypto.subtle.sign('HMAC', await this.discoveryHmacKey(), new TextEncoder().encode(payload));
    return base64UrlEncode(new Uint8Array(signature));
  }

  private async discoveryIpHash(ip: string): Promise<string> {
    return sha256Hex('dg:v1:ip:' + await this.discoverySecret() + ':' + ip);
  }

  private discoveryPayload(scope: DiscoveryScope, ipHash: string, nonce: string, issuedAt: number, expiresAt: number, difficulty: number): string {
    return ['v1', scope, ipHash, nonce, issuedAt, expiresAt, difficulty].join('|');
  }

  private async makeDiscoveryChallenge(scope: DiscoveryScope, ip: string, difficulty: number, now: number): Promise<DiscoveryProofChallenge> {
    const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(12)));
    const issuedAt = now;
    const expiresAt = now + DISCOVERY_PROOF_TTL_MS;
    const payload = this.discoveryPayload(scope, await this.discoveryIpHash(ip), nonce, issuedAt, expiresAt, difficulty);
    return {
      v: 1,
      scope,
      nonce,
      issuedAt,
      expiresAt,
      difficulty,
      payload,
      signature: await this.signDiscoveryPayload(payload),
    };
  }

  private async verifyDiscoveryProof(scope: DiscoveryScope, ip: string, encoded: string | undefined, now: number): Promise<VerifiedDiscoveryProof | null> {
    if (!encoded || encoded.length > 2048) return null;
    const decoded = base64UrlDecodeText(encoded);
    if (!decoded || decoded.length > 2048) return null;
    let parsed: { challenge?: unknown; solution?: unknown };
    try { parsed = JSON.parse(decoded); } catch { return null; }
    const candidate = parsed?.challenge as Partial<DiscoveryProofChallenge> | undefined;
    if (!candidate || typeof candidate !== 'object') return null;
    if (candidate.v !== 1 || candidate.scope !== scope
      || typeof candidate.nonce !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(candidate.nonce)
      || typeof candidate.issuedAt !== 'number' || !Number.isSafeInteger(candidate.issuedAt)
      || typeof candidate.expiresAt !== 'number' || !Number.isSafeInteger(candidate.expiresAt)
      || candidate.expiresAt - candidate.issuedAt !== DISCOVERY_PROOF_TTL_MS
      || candidate.expiresAt <= now
      || typeof candidate.difficulty !== 'number' || !Number.isSafeInteger(candidate.difficulty)
      || candidate.difficulty < 1 || candidate.difficulty > 30
      || typeof candidate.payload !== 'string' || candidate.payload.length > 512
      || typeof candidate.signature !== 'string' || !/^[A-Za-z0-9_-]{32,96}$/.test(candidate.signature)
      || typeof parsed.solution !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(parsed.solution)) {
      return null;
    }
    const challenge: DiscoveryProofChallenge = {
      v: 1,
      scope,
      nonce: candidate.nonce,
      issuedAt: candidate.issuedAt,
      expiresAt: candidate.expiresAt,
      difficulty: candidate.difficulty,
      payload: candidate.payload,
      signature: candidate.signature,
    };
    const expectedPayload = this.discoveryPayload(
      scope,
      await this.discoveryIpHash(ip),
      challenge.nonce,
      challenge.issuedAt,
      challenge.expiresAt,
      challenge.difficulty,
    );
    if (challenge.payload !== expectedPayload) return null;
    if (!timingSafeEqual(challenge.signature, await this.signDiscoveryPayload(challenge.payload))) return null;
    const digest = await sha256Bytes(challenge.payload + '|' + parsed.solution);
    if (leadingZeroBits(digest) < challenge.difficulty) return null;
    // Spend the challenge, not one particular solution string. Otherwise a
    // scanner could mine multiple solutions for one challenge and turn a
    // nominally single-use proof into several oracle attempts.
    const challengeDigestHex = [...await sha256Bytes(challenge.payload)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return { challenge, spendKey: discoverySpendKey(challenge.expiresAt, challengeDigestHex) };
  }

  /** Atomically decide whether this discovery attempt may reach its oracle.
   *  Every well-formed attempt precharges the miss weight. Levels are not
   *  clamped: clamped charges would let attacker-controlled hits refund more
   *  pressure than they added and drain victim-scan pressure. Difficulty is
   *  capped separately, so unbounded accounting only affects recovery time. */
  private async discoveryAttempt(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ scope?: unknown; ip?: unknown; proof?: unknown }>(request, 4096);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) return json({ error: 'bad request' }, 400);
    const { scope, ip, proof } = parsed.value;
    if (!isDiscoveryScope(scope) || typeof ip !== 'string' || !ip || ip.length > 128
      || (proof !== undefined && typeof proof !== 'string')) {
      return json({ error: 'bad request' }, 400);
    }
    const config = DISCOVERY_SCOPES[scope];
    const now = Date.now();
    const verified = await this.verifyDiscoveryProof(scope, ip, proof, now);
    if (verified) await this.armAlarm(verified.challenge.expiresAt);
    const globalKey = DISCOVERY_GLOBAL_PREFIX + scope;
    const outcome = await this.ctx.storage.transaction(async () => {
      const global = this.validDiscoveryBucket(await this.ctx.storage.get<DiscoveryBucket>(globalKey), now);
      global.level = decayedDiscoveryLevel(global.level, global.updatedAt, config.globalRefillPerMinute, now);
      global.updatedAt = now;
      const memory = this.discoveryMemoryLevel(scope, ip, config.ipRefillPerMinute, now);
      const ipLevel = memory.level;
      const projectedGlobal = global.level + config.missWeight;
      const projectedIp = ipLevel + config.missWeight;
      const difficulty = Math.max(
        requiredDiscoveryDifficulty(projectedGlobal, config.globalCapacity, config),
        requiredDiscoveryDifficulty(projectedIp, config.ipCapacity, config),
      );
      if (difficulty > 0) {
        if (!verified || verified.challenge.difficulty < difficulty) return { allowed: false as const, difficulty };
        if (await this.ctx.storage.get(verified.spendKey)) return { allowed: false as const, difficulty };
        await this.ctx.storage.put(verified.spendKey, now);
      }
      global.level = projectedGlobal;
      await this.ctx.storage.put(globalKey, global);
      this.putDiscoveryMemoryLevel(scope, ip, projectedIp, now);
      return { allowed: true as const };
    });
    if (!outcome.allowed) {
      return json({
        error: 'proof_of_work_required',
        proofOfWork: await this.makeDiscoveryChallenge(scope, ip, outcome.difficulty, now),
      }, 428);
    }
    return json({ ok: true });
  }

  /** Refund exactly one precharge for a real hit. Because the refund never
   *  exceeds the charge, attacker-controlled self-lookups are merely neutral;
   *  they cannot erase pressure created by victim-directed misses. */
  private async discoveryHit(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ scope?: unknown; ip?: unknown }>(request, 1024);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) return json({ error: 'bad request' }, 400);
    const { scope, ip } = parsed.value;
    if (!isDiscoveryScope(scope) || typeof ip !== 'string' || !ip || ip.length > 128) return json({ error: 'bad request' }, 400);
    const config = DISCOVERY_SCOPES[scope];
    const credit = config.missWeight;
    const now = Date.now();
    const globalKey = DISCOVERY_GLOBAL_PREFIX + scope;
    await this.ctx.storage.transaction(async () => {
      const global = this.validDiscoveryBucket(await this.ctx.storage.get<DiscoveryBucket>(globalKey), now);
      global.level = Math.max(0, decayedDiscoveryLevel(global.level, global.updatedAt, config.globalRefillPerMinute, now) - credit);
      global.updatedAt = now;
      await this.ctx.storage.put(globalKey, global);
      const memory = this.discoveryMemoryLevel(scope, ip, config.ipRefillPerMinute, now);
      if (!memory.missing) {
        this.putDiscoveryMemoryLevel(scope, ip, Math.max(0, memory.level - credit), now);
      }
    });
    return json({ ok: true });
  }

  private async discoveryAlarm(): Promise<void> {
    const now = Date.now();
    for (;;) {
      const page = await this.ctx.storage.list({ prefix: DISCOVERY_SPEND_PREFIX, limit: 128 });
      if (page.size === 0) {
        await this.withAlarmLock(async () => {
          if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.deleteAlarm();
        });
        return;
      }
      const deleteKeys: string[] = [];
      let nextFuture: number | null = null;
      for (const key of page.keys()) {
        const parts = key.split(':');
        const expiresAt = Number(parts[3]);
        if (parts.length !== 5 || !Number.isSafeInteger(expiresAt)) {
          deleteKeys.push(key);
          continue;
        }
        if (expiresAt > now) {
          nextFuture = expiresAt;
          break;
        }
        deleteKeys.push(key);
      }
      if (deleteKeys.length > 0) await this.ctx.storage.delete(deleteKeys);
      if (nextFuture !== null) {
        await this.armAlarm(nextFuture);
        return;
      }
    }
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

  // ── Cross-space aggregate quota ledger ──────────────────────────────────
  // One lease row is the exact-once guard for a logical space item/upload. It
  // accumulates bytes as they stream; release removes the lease and reverses
  // precisely the amount the lease had counted. Aggregate totals are rows in
  // the same singleton DO transaction, so concurrent spaces cannot observe the
  // same headroom. Raw IPs never become durable owner keys.

  private validSpaceQuotaTotals(value: unknown, now: number): SpaceQuotaTotals {
    const candidate = value as Partial<SpaceQuotaTotals> | null | undefined;
    const clean = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
    return {
      doBytes: clean(candidate?.doBytes),
      r2Bytes: clean(candidate?.r2Bytes),
      items: clean(candidate?.items),
      updatedAt: typeof candidate?.updatedAt === 'number' && Number.isSafeInteger(candidate.updatedAt) ? candidate.updatedAt : now,
    };
  }

  private async spaceQuotaSalt(): Promise<string> {
    const existing = await this.ctx.storage.get<string>('sq:salt');
    if (typeof existing === 'string' && existing.length >= 32) return existing;
    const generated = [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return await this.ctx.storage.transaction(async () => {
      const again = await this.ctx.storage.get<string>('sq:salt');
      if (typeof again === 'string' && again.length >= 32) return again;
      await this.ctx.storage.put('sq:salt', generated);
      return generated;
    });
  }

  private async spaceQuotaOwnerKey(ip: string): Promise<string> {
    return sha256Hex((await this.spaceQuotaSalt()) + ':space-quota-owner:' + ip);
  }

  private async withAlarmLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.alarmLock;
    let release!: () => void;
    this.alarmLock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async armAlarm(expiresAt: number): Promise<void> {
    // getAlarm→setAlarm is read-modify-write. Concurrent opens/registrations
    // otherwise can overwrite an earlier deadline with a later one and strand
    // the backstop for the earlier entry, so serialize only this tiny section.
    await this.withAlarmLock(async () => {
      const current = await this.ctx.storage.getAlarm();
      if (current === null || expiresAt < current) await this.ctx.storage.setAlarm(expiresAt);
    });
  }

  private spaceQuotaValidation(body: {
    spaceId?: unknown; itemId?: unknown; bytes?: unknown; expiresAt?: unknown; storage?: unknown; ip?: unknown;
  }, open: boolean): { spaceId: string; itemId: string; bytes: number; expiresAt: number; storage: 'do' | 'r2'; ip: string } | null {
    const bytes = Math.floor(Number(body.bytes ?? 0));
    const expiresAt = Math.floor(Number(body.expiresAt));
    if (typeof body.spaceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.spaceId)
      || typeof body.itemId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.itemId)
      || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > SPACE_QUOTA_CHARGE_MAX
      || (open && (typeof body.ip !== 'string' || !body.ip || body.ip.length > 128))
      || (open && (body.storage !== 'do' && body.storage !== 'r2'))
      || (open && (!Number.isSafeInteger(expiresAt) || expiresAt <= 0))) {
      return null;
    }
    return {
      spaceId: body.spaceId.toLowerCase(),
      itemId: body.itemId.toLowerCase(),
      bytes,
      expiresAt,
      storage: body.storage === 'r2' ? 'r2' : 'do',
      ip: typeof body.ip === 'string' ? body.ip : '',
    };
  }

  private async spaceQuotaOpen(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{
      spaceId?: unknown; itemId?: unknown; storage?: unknown; ip?: unknown; bytes?: unknown; expiresAt?: unknown;
    }>(request, 2048);
    if (!parsed.ok) return json({ error: 'bad request' }, 400);
    const body = this.spaceQuotaValidation(parsed.value, true);
    if (!body || body.bytes < 0) return json({ error: 'bad request' }, 400);
    const limits = spaceQuotaLimits(this.env);
    const now = Date.now();
    const ownerKey = await this.spaceQuotaOwnerKey(body.ip);
    const ownerRowKey = 'sq:owner:' + ownerKey;
    const byteKey = body.storage === 'r2' ? 'r2Bytes' as const : 'doBytes' as const;
    const byteIpLimit = body.storage === 'r2' ? limits.ipR2Bytes : limits.ipDoBytes;
    const byteGlobalLimit = body.storage === 'r2' ? limits.globalR2Bytes : limits.globalDoBytes;
    // Arm before committing the lease: a crash may leave a harmless extra
    // alarm, but must never leave a committed lease with no expiry backstop.
    await this.armAlarm(body.expiresAt);
    const outcome = await this.ctx.storage.transaction(async () => {
      const leaseKey = spaceQuotaLeaseKey(body.spaceId, body.itemId);
      if (await this.ctx.storage.get<SpaceQuotaLease>(leaseKey)) return { ok: true as const };
      const global = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>('sq:global'), now);
      const owner = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>(ownerRowKey), now);
      if (owner.items + 1 > limits.ipItems) return { ok: false as const, error: 'SPACE_QUOTA_IP_ITEMS' as const };
      if (global.items + 1 > limits.globalItems) return { ok: false as const, error: 'SPACE_QUOTA_GLOBAL_ITEMS' as const };
      if (owner[byteKey] + body.bytes > byteIpLimit) return { ok: false as const, error: 'SPACE_QUOTA_IP_BYTES' as const };
      if (global[byteKey] + body.bytes > byteGlobalLimit) return { ok: false as const, error: 'SPACE_QUOTA_GLOBAL_BYTES' as const };
      const lease: SpaceQuotaLease = {
        spaceId: body.spaceId,
        itemId: body.itemId,
        ownerKey,
        storage: body.storage,
        bytes: body.bytes,
        items: 1,
        expiresAt: body.expiresAt,
        createdAt: now,
        updatedAt: now,
      };
      owner[byteKey] += body.bytes;
      owner.items += 1;
      owner.updatedAt = now;
      global[byteKey] += body.bytes;
      global.items += 1;
      global.updatedAt = now;
      await this.ctx.storage.put(leaseKey, lease);
      await this.ctx.storage.put(spaceQuotaExpiryKey(body.spaceId, body.itemId, body.expiresAt), '');
      await this.ctx.storage.put(ownerRowKey, owner);
      await this.ctx.storage.put('sq:global', global);
      return { ok: true as const };
    });
    if (!outcome.ok) return json({ error: outcome.error }, 413);
    return json({ ok: true });
  }

  /** Charge bytes that are about to be accepted for an already-open item lease.
   *  The lease—not client input—decides the owner and storage lane, so moving
   *  networks cannot turn one upload into a fresh quota identity. */
  private async spaceQuotaCharge(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ spaceId?: unknown; itemId?: unknown; bytes?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: 'bad request' }, 400);
    const body = this.spaceQuotaValidation(parsed.value, false);
    if (!body || body.bytes <= 0) return json({ error: 'bad request' }, 400);
    const limits = spaceQuotaLimits(this.env);
    const now = Date.now();
    const outcome = await this.ctx.storage.transaction(async () => {
      const leaseKey = spaceQuotaLeaseKey(body.spaceId, body.itemId);
      const lease = await this.ctx.storage.get<SpaceQuotaLease>(leaseKey);
      if (!lease) return { ok: false as const, error: 'NO_SPACE_QUOTA_LEASE' as const, status: 404 as const };
      const byteKey = lease.storage === 'r2' ? 'r2Bytes' as const : 'doBytes' as const;
      const byteIpLimit = lease.storage === 'r2' ? limits.ipR2Bytes : limits.ipDoBytes;
      const byteGlobalLimit = lease.storage === 'r2' ? limits.globalR2Bytes : limits.globalDoBytes;
      const ownerRowKey = 'sq:owner:' + lease.ownerKey;
      const global = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>('sq:global'), now);
      const owner = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>(ownerRowKey), now);
      if (!Number.isSafeInteger(lease.bytes + body.bytes)) return { ok: false as const, error: 'SPACE_QUOTA_IP_BYTES' as const, status: 413 as const };
      if (owner[byteKey] + body.bytes > byteIpLimit) return { ok: false as const, error: 'SPACE_QUOTA_IP_BYTES' as const, status: 413 as const };
      if (global[byteKey] + body.bytes > byteGlobalLimit) return { ok: false as const, error: 'SPACE_QUOTA_GLOBAL_BYTES' as const, status: 413 as const };
      lease.bytes += body.bytes;
      lease.updatedAt = now;
      owner[byteKey] += body.bytes;
      owner.updatedAt = now;
      global[byteKey] += body.bytes;
      global.updatedAt = now;
      await this.ctx.storage.put(leaseKey, lease);
      await this.ctx.storage.put(ownerRowKey, owner);
      await this.ctx.storage.put('sq:global', global);
      return { ok: true as const };
    });
    if (!outcome.ok) return json({ error: outcome.error }, outcome.status);
    return json({ ok: true });
  }

  /** Return bytes charged for an upload attempt that did not become retained
   *  storage. Crediting is capped at the lease's own counted bytes and is a
   *  no-op once the lease is gone, so reconciliation can never push an owner or
   *  the global lane negative. */
  private async spaceQuotaCredit(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ spaceId?: unknown; itemId?: unknown; bytes?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: 'bad request' }, 400);
    const body = this.spaceQuotaValidation(parsed.value, false);
    if (!body || body.bytes <= 0) return json({ error: 'bad request' }, 400);
    const now = Date.now();
    await this.ctx.storage.transaction(async () => {
      const leaseKey = spaceQuotaLeaseKey(body.spaceId, body.itemId);
      const lease = await this.ctx.storage.get<SpaceQuotaLease>(leaseKey);
      if (!lease) return;
      const reduction = Math.min(body.bytes, Math.max(0, lease.bytes));
      if (reduction <= 0) return;
      const byteKey = lease.storage === 'r2' ? 'r2Bytes' as const : 'doBytes' as const;
      const ownerRowKey = 'sq:owner:' + lease.ownerKey;
      const global = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>('sq:global'), now);
      const owner = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>(ownerRowKey), now);
      lease.bytes = Math.max(0, lease.bytes - reduction);
      lease.updatedAt = now;
      owner[byteKey] = Math.max(0, owner[byteKey] - reduction);
      owner.updatedAt = now;
      global[byteKey] = Math.max(0, global[byteKey] - reduction);
      global.updatedAt = now;
      await this.ctx.storage.put(leaseKey, lease);
      if (owner.doBytes === 0 && owner.r2Bytes === 0 && owner.items === 0) await this.ctx.storage.delete(ownerRowKey);
      else await this.ctx.storage.put(ownerRowKey, owner);
      await this.ctx.storage.put('sq:global', global);
    });
    return json({ ok: true });
  }

  /** Release one lease exactly once. The lease row is the guard; after it is
   *  gone, repeated delete/abort/expiry callbacks are harmless no-ops. */
  private async releaseSpaceQuotaLease(spaceId: string, itemId: string): Promise<boolean> {
    const leaseKey = spaceQuotaLeaseKey(spaceId, itemId);
    return await this.ctx.storage.transaction(async () => {
      const lease = await this.ctx.storage.get<SpaceQuotaLease>(leaseKey);
      if (!lease) return false;
      const now = Date.now();
      const byteKey = lease.storage === 'r2' ? 'r2Bytes' as const : 'doBytes' as const;
      const ownerRowKey = 'sq:owner:' + lease.ownerKey;
      const global = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>('sq:global'), now);
      const owner = this.validSpaceQuotaTotals(await this.ctx.storage.get<SpaceQuotaTotals>(ownerRowKey), now);
      const bytes = Math.max(0, lease.bytes);
      global[byteKey] = Math.max(0, global[byteKey] - bytes);
      global.items = Math.max(0, global.items - lease.items);
      global.updatedAt = now;
      owner[byteKey] = Math.max(0, owner[byteKey] - bytes);
      owner.items = Math.max(0, owner.items - lease.items);
      owner.updatedAt = now;
      await this.ctx.storage.delete([
        leaseKey,
        spaceQuotaExpiryKey(spaceId, itemId, lease.expiresAt),
      ]);
      if (owner.doBytes === 0 && owner.r2Bytes === 0 && owner.items === 0) await this.ctx.storage.delete(ownerRowKey);
      else await this.ctx.storage.put(ownerRowKey, owner);
      await this.ctx.storage.put('sq:global', global);
      return true;
    });
  }

  private async spaceQuotaRelease(request: Request): Promise<Response> {
    const parsed = await readJsonCapped<{ spaceId?: unknown; itemId?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: 'bad request' }, 400);
    const body = this.spaceQuotaValidation(parsed.value, false);
    if (!body) return json({ error: 'bad request' }, 400);
    await this.releaseSpaceQuotaLease(body.spaceId, body.itemId);
    return json({ ok: true });
  }

  private async sweepExpiredSpaceQuotas(now: number): Promise<{ hadRows: boolean; nextDeadline: number | null }> {
    let hadRows = false;
    for (;;) {
      const page = await this.ctx.storage.list({ prefix: 'sq:exp:', limit: SPACE_QUOTA_EXPIRY_PAGE });
      if (page.size === 0) return { hadRows, nextDeadline: null };
      hadRows = true;
      let nextFuture: number | null = null;
      for (const key of page.keys()) {
        const parts = key.split(':');
        const expiresAt = Number(parts[2]);
        const spaceId = parts[3] ?? '';
        const itemId = parts[4] ?? '';
        if (parts.length !== 5 || !Number.isSafeInteger(expiresAt) || !spaceId || !itemId) {
          await this.ctx.storage.delete(key);
          continue;
        }
        if (expiresAt > now) {
          nextFuture = expiresAt;
          break;
        }
        const leaseKey = spaceQuotaLeaseKey(spaceId, itemId);
        if (!(await this.ctx.storage.get(leaseKey))) await this.ctx.storage.delete(key);
        else await this.releaseSpaceQuotaLease(spaceId, itemId);
      }
      if (nextFuture !== null) return { hadRows, nextDeadline: nextFuture };
    }
  }

  /** Sweep expired room credentials and short aliases on a day shard.
   *  Runs from the DO alarm so old day shards that stop receiving lookups
   *  still purge every room secret and short alias once their TTL elapses. */
  private async sweepExpiredRooms(now: number): Promise<number | null> {
    let nextFuture: number | null = null;
    for (;;) {
      const page = await this.ctx.storage.list({ prefix: ROOM_EXPIRY_PREFIX, limit: ROOM_EXPIRY_PAGE });
      if (page.size === 0) break;
      let hitFuture = false;
      for (const key of page.keys()) {
        const parsed = parseRoomExpiryKey(key);
        if (!parsed) {
          await this.ctx.storage.delete(key);
          continue;
        }
        if (parsed.expiresAt > now) {
          nextFuture = nextFuture === null ? parsed.expiresAt : Math.min(nextFuture, parsed.expiresAt);
          hitFuture = true;
          break;
        }
        await this.withIndexLock(async () => {
          const roomKey = 'room:' + parsed.roomId;
          const storedRoom = await this.ctx.storage.get<RegistryEntry>(roomKey);
          const deleteKeys: string[] = [key];
          if (storedRoom && isStoredRegistryEntry(storedRoom) && storedRoom.expiresAt > now) {
            // Room was extended after this expiry index key was written; keep
            // the live room and ensure its current expiry key exists.
            const currentKey = roomExpiryKey(parsed.roomId, storedRoom.expiresAt);
            if (currentKey !== key) {
              await this.ctx.storage.put(currentKey, '');
              await this.ctx.storage.delete(key);
            }
            nextFuture = nextFuture === null ? storedRoom.expiresAt : Math.min(nextFuture, storedRoom.expiresAt);
            return;
          }
          if (storedRoom) {
            this.dropRoomIndex(parsed.roomId);
            deleteKeys.push(roomKey);
          }
          const shortKey = 'short:' + shortCodeOf(parsed.roomId);
          const storedShort = await this.ctx.storage.get<{ roomId: string; expiresAt: number }>(shortKey);
          if (storedShort && (storedShort.roomId === parsed.roomId || storedShort.expiresAt <= now)) {
            deleteKeys.push(shortKey);
          }
          await this.ctx.storage.delete(deleteKeys);
        });
      }
      if (hitFuture) break;
    }

    // When no future rexp: keys remain (e.g. end of a day shard or legacy rows
    // written before rexp: existed), sweep any remaining expired/orphaned
    // room: and short: rows so old day shards drain completely to zero.
    if (nextFuture === null) {
      let roomStartAfter: string | undefined;
      for (;;) {
        const stored = await this.ctx.storage.list<RegistryEntry>({
          prefix: 'room:',
          limit: REGISTRY_INDEX_PAGE_SIZE,
          startAfter: roomStartAfter,
        });
        if (stored.size === 0) break;
        let lastKey: string | undefined;
        await this.withIndexLock(async () => {
          for (const [key, entry] of stored) {
            lastKey = key;
            const roomId = key.slice('room:'.length);
            if (!isStoredRegistryEntry(entry) || entry.expiresAt <= now) {
              await this.expireIndexedRoom(roomId, isStoredRegistryEntry(entry) ? entry.expiresAt : undefined, now);
              continue;
            }
            await this.ctx.storage.put(roomExpiryKey(roomId, entry.expiresAt), '');
            nextFuture = nextFuture === null ? entry.expiresAt : Math.min(nextFuture, entry.expiresAt);
          }
        });
        if (!lastKey || stored.size < REGISTRY_INDEX_PAGE_SIZE) break;
        roomStartAfter = lastKey;
      }

      let shortStartAfter: string | undefined;
      for (;;) {
        const stored = await this.ctx.storage.list<{ roomId: string; expiresAt: number }>({
          prefix: 'short:',
          limit: REGISTRY_INDEX_PAGE_SIZE,
          startAfter: shortStartAfter,
        });
        if (stored.size === 0) break;
        let lastKey: string | undefined;
        await this.withIndexLock(async () => {
          for (const [key, entry] of stored) {
            lastKey = key;
            if (!entry || typeof entry.roomId !== 'string' || typeof entry.expiresAt !== 'number' || entry.expiresAt <= now) {
              await this.ctx.storage.delete(key);
              continue;
            }
            const roomEntry = await this.ctx.storage.get<RegistryEntry>('room:' + entry.roomId);
            if (!roomEntry || !isStoredRegistryEntry(roomEntry) || roomEntry.expiresAt <= now) {
              await this.ctx.storage.delete(key);
              continue;
            }
            nextFuture = nextFuture === null ? entry.expiresAt : Math.min(nextFuture, entry.expiresAt);
          }
        });
        if (!lastKey || stored.size < REGISTRY_INDEX_PAGE_SIZE) break;
        shortStartAfter = lastKey;
      }
    }

    return nextFuture;
  }

  /** Backstop sweeper. Normal close/delete/abort/cleanup callbacks revoke
   *  entries promptly; this alarm exists for isolate loss, orphaned callbacks,
   *  and old room day shards that stop receiving lookups after UTC rollover. */
  async alarm(): Promise<void> {
    // Quotas, proof-of-work, and room day shards use dedicated Registry
    // instances. The durable PoW secret is the discriminator for
    // discovery-guard; space-quotas and room day shards each sweep their own
    // timestamp-ordered expiry prefix.
    if (typeof (await this.ctx.storage.get<string>(DISCOVERY_SECRET_KEY)) === 'string') {
      await this.discoveryAlarm();
      return;
    }
    const now = Date.now();
    const spaceResult = await this.sweepExpiredSpaceQuotas(now);
    const nextRoomDeadline = spaceResult.hadRows ? null : await this.sweepExpiredRooms(now);
    const nextDeadline =
      spaceResult.nextDeadline !== null && nextRoomDeadline !== null
        ? Math.min(spaceResult.nextDeadline, nextRoomDeadline)
        : (spaceResult.nextDeadline ?? nextRoomDeadline);
    if (nextDeadline !== null) {
      await this.armAlarm(nextDeadline);
      return;
    }
    // The firing alarm is already consumed, so there is normally nothing
    // to delete. If a concurrent open/register re-armed a future deadline while
    // this handler ran, leave it alone; deleting then would erase its backstop.
    await this.withAlarmLock(async () => {
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current <= now) await this.ctx.storage.deleteAlarm();
    });
  }

  private async withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.indexLock;
    let release!: () => void;
    this.indexLock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private pushIndexSlot(slot: number): void {
    const heap = this.indexHeap;
    heap.push(slot);
    let at = heap.length - 1;
    while (at > 0) {
      const parent = Math.floor((at - 1) / 2);
      if (heap[parent] <= heap[at]) break;
      [heap[parent], heap[at]] = [heap[at], heap[parent]];
      at = parent;
    }
  }

  private popIndexSlot(): number | undefined {
    const heap = this.indexHeap;
    const first = heap[0];
    const last = heap.pop();
    if (heap.length > 0 && last !== undefined) {
      heap[0] = last;
      let at = 0;
      for (;;) {
        const left = at * 2 + 1;
        const right = left + 1;
        let smallest = at;
        if (left < heap.length && heap[left] < heap[smallest]) smallest = left;
        if (right < heap.length && heap[right] < heap[smallest]) smallest = right;
        if (smallest === at) break;
        [heap[smallest], heap[at]] = [heap[at], heap[smallest]];
        at = smallest;
      }
    }
    return first;
  }

  private dropRoomIndex(roomId: string): void {
    const indexed = this.roomEntries.get(roomId);
    if (!indexed) return;
    for (const code of indexed.codes) {
      const holders = this.codeIndex.get(code);
      if (!holders) continue;
      holders.delete(roomId);
      if (holders.size === 0) this.codeIndex.delete(code);
    }
    this.roomEntries.delete(roomId);
  }

  private scheduleRoomIndex(roomId: string, indexed: IndexedRegistryEntry): void {
    const slot = Math.ceil(indexed.reindexAt / TOTP_INDEX_SLOT_MS);
    indexed.reindexSlot = slot;
    let bucket = this.indexBuckets.get(slot);
    if (!bucket) {
      bucket = new Set();
      this.indexBuckets.set(slot, bucket);
      this.pushIndexSlot(slot);
    }
    bucket.add(roomId);
  }

  /** Refresh one room's in-memory reverse index. The index deliberately
   *  includes a few counters beyond the validation horizon; those extra
   *  candidates cannot authorize anything because lookup still performs the
   *  real TOTP validation, but they let maintenance run once every several
   *  rotations instead of on every rotation. */
  private async indexRoom(roomId: string, entry: RegistryEntry, now: number): Promise<void> {
    this.dropRoomIndex(roomId);
    const current = Math.floor((now - entry.createdAt) / 1000 / TOTP_PERIOD);
    const first = current - TOTP_VALIDATION_WINDOW;
    const last = current + TOTP_VALIDATION_WINDOW + TOTP_INDEX_AHEAD_STEPS;
    const codes = await totpSeries(entry.secret, first, last);
    const indexed: IndexedRegistryEntry = {
      secret: entry.secret,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
      codes,
      reindexAt: Math.max(
        entry.createdAt + (current + TOTP_INDEX_AHEAD_STEPS) * TOTP_PERIOD * 1000,
        now + TOTP_INDEX_SLOT_MS,
      ),
      reindexSlot: 0,
    };
    for (const code of codes) {
      let holders = this.codeIndex.get(code);
      if (!holders) {
        holders = new Set();
        this.codeIndex.set(code, holders);
      }
      holders.add(roomId);
    }
    this.roomEntries.set(roomId, indexed);
    this.scheduleRoomIndex(roomId, indexed);
  }

  /** Load the durable room rows once after a cold start. Steady-state lookup
   *  never repeats this scan: registrations update the reverse index on the
   *  write path and rolling maintenance uses the in-memory schedule. The
   *  reverse index is memory-only because every live room's TOTP rotates;
   *  making every rotation durable would trade rare cold-start scans for
   *  continuous write amplification in the hottest registry path. */
  private async ensureRoomIndex(now: number): Promise<void> {
    if (this.indexLoaded) return;
    let startAfter: string | undefined;
    let earliestExpiry: number | null = null;
    for (;;) {
      const stored = await this.ctx.storage.list<RegistryEntry>({
        prefix: 'room:',
        limit: REGISTRY_INDEX_PAGE_SIZE,
        startAfter,
      });
      if (stored.size === 0) break;
      let lastKey: string | undefined;
      for (const [key, entry] of stored) {
        lastKey = key;
        const roomId = key.slice('room:'.length);
        if (!isStoredRegistryEntry(entry) || entry.expiresAt < now) {
          await this.expireIndexedRoom(roomId, isStoredRegistryEntry(entry) ? entry.expiresAt : undefined, now);
          continue;
        }
        if (earliestExpiry === null || entry.expiresAt < earliestExpiry) earliestExpiry = entry.expiresAt;
        const indexed = this.roomEntries.get(roomId);
        if (
          indexed
          && indexed.secret === entry.secret
          && indexed.createdAt === entry.createdAt
          && indexed.expiresAt === entry.expiresAt
        ) {
          continue;
        }
        await this.indexRoom(roomId, entry, now);
      }
      if (!lastKey || stored.size < REGISTRY_INDEX_PAGE_SIZE) break;
      startAfter = lastKey;
    }
    if (earliestExpiry !== null) await this.armAlarm(earliestExpiry);
    this.indexLoaded = true;
  }

  private async expireIndexedRoom(roomId: string, expiresAt?: number, now = Date.now()): Promise<void> {
    this.dropRoomIndex(roomId);
    const deleteKeys = ['room:' + roomId];
    if (typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > 0) {
      deleteKeys.push(roomExpiryKey(roomId, expiresAt));
    }
    const shortKey = 'short:' + shortCodeOf(roomId);
    const storedShort = await this.ctx.storage.get<{ roomId: string; expiresAt: number }>(shortKey);
    if (storedShort && (storedShort.roomId === roomId || storedShort.expiresAt <= now)) {
      deleteKeys.push(shortKey);
    }
    await this.ctx.storage.delete(deleteKeys);
  }

  private async advanceRoomIndex(now: number): Promise<void> {
    const currentSlot = Math.floor(now / TOTP_INDEX_SLOT_MS);
    for (;;) {
      const slot = this.indexHeap[0];
      if (slot === undefined || slot > currentSlot) return;
      this.popIndexSlot();
      const roomIds = this.indexBuckets.get(slot);
      this.indexBuckets.delete(slot);
      if (!roomIds) continue;
      for (const roomId of roomIds) {
        const indexed = this.roomEntries.get(roomId);
        if (!indexed || indexed.reindexSlot !== slot) continue;
        if (indexed.expiresAt < now) await this.expireIndexedRoom(roomId, indexed.expiresAt, now);
        else await this.indexRoom(roomId, indexed, now);
      }
    }
  }

  private async register(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ roomId?: string; secret?: string; credentialV?: number; createdAt?: number; expiresAt?: number }>(request);
    if (!body) return json({ error: 'bad request' }, 400);
    const roomId = body.roomId;
    const secret = body.secret;
    if (
      typeof roomId !== 'string' || !roomId
      || !isTotpSecret(secret)
      || typeof body.expiresAt !== 'number' || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= 0
      || (body.createdAt !== undefined && (typeof body.createdAt !== 'number' || !Number.isSafeInteger(body.createdAt)))
      || (body.credentialV !== undefined && body.credentialV !== 2)
    ) {
      return json({ error: 'bad request' }, 400);
    }
    const entry = {
      secret,
      ...(body.credentialV === 2 ? { credentialV: 2 } : {}),
      createdAt: typeof body.createdAt === 'number' ? body.createdAt : Date.now(),
      expiresAt: body.expiresAt,
    } satisfies RegistryEntry;
    // Arm before committing so a crash can never leave a committed room entry
    // without an expiry GC backstop on its day shard.
    await this.armAlarm(entry.expiresAt);
    // Durable state and the reverse index move in one serialized critical
    // section: overlapping refreshes cannot make the newest room row win in
    // storage while an older anchor wins the lookup index.
    await this.withIndexLock(async () => {
      const now = Date.now();
      const prev = await this.ctx.storage.get<RegistryEntry>('room:' + roomId);
      if (prev && isStoredRegistryEntry(prev) && prev.expiresAt !== entry.expiresAt) {
        await this.ctx.storage.delete(roomExpiryKey(roomId, prev.expiresAt));
      }
      await this.ctx.storage.put('room:' + roomId, entry);
      await this.ctx.storage.put(roomExpiryKey(roomId, entry.expiresAt), '');
      // A stable short-code alias so /s/<code> share links resolve to the room.
      await this.ctx.storage.put('short:' + shortCodeOf(roomId), {
        roomId,
        expiresAt: body.expiresAt,
        ...(body.credentialV === 2 ? { credentialV: 2 } : {}),
      });
      await this.indexRoom(roomId, entry, now);
    });
    return json({ ok: true });
  }

  /** Revoke a room's Registry entries on close or expiry.
   *  Idempotent and retryable, and conditional on the right mapping:
   *  - only removes room:<roomId> when its stored secret matches;
   *  - only removes short:<shortCode> when it still points at roomId. */
  private async unregister(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ roomId?: unknown; secret?: unknown }>(request);
    if (!body) return json({ error: 'bad request' }, 400);
    const roomId = body.roomId;
    const secret = body.secret;
    if (typeof roomId !== 'string' || !roomId || roomId.length > 128 || !isTotpSecret(secret)) {
      return json({ error: 'bad request' }, 400);
    }
    let removed = false;
    await this.withIndexLock(async () => {
      const roomKey = 'room:' + roomId;
      const storedRoom = await this.ctx.storage.get<RegistryEntry>(roomKey);
      if (storedRoom && isStoredRegistryEntry(storedRoom) && !timingSafeEqual(storedRoom.secret, secret)) {
        return;
      }
      const deleteKeys: string[] = [];
      if (storedRoom) {
        this.dropRoomIndex(roomId);
        deleteKeys.push(roomKey);
        if (typeof storedRoom.expiresAt === 'number' && Number.isSafeInteger(storedRoom.expiresAt) && storedRoom.expiresAt > 0) {
          deleteKeys.push(roomExpiryKey(roomId, storedRoom.expiresAt));
        }
        removed = true;
      }
      const shortKey = 'short:' + shortCodeOf(roomId);
      const storedShort = await this.ctx.storage.get<{ roomId: string; expiresAt: number }>(shortKey);
      if (storedShort && storedShort.roomId === roomId) {
        deleteKeys.push(shortKey);
        removed = true;
      }
      if (deleteKeys.length > 0) {
        await this.ctx.storage.delete(deleteKeys);
      }
    });
    return json({ ok: true, removed });
  }

  private async lookup(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string }>(request);
    if (!body) return json({ error: 'Invalid or expired code' }, 404);
    const code = body.code;
    if (!code || !/^\d{6}$/.test(code)) {
      return json({ error: 'Invalid or expired code' }, 404);
    }
    const now = Date.now();
    const candidates: { roomId: string; entry: RegistryEntry }[] = [];
    await this.withIndexLock(async () => {
      await this.ensureRoomIndex(now);
      await this.advanceRoomIndex(now);
      for (const roomId of this.codeIndex.get(code) ?? []) {
        const indexed = this.roomEntries.get(roomId);
        if (!indexed) continue;
        if (indexed.expiresAt < now) {
          await this.expireIndexedRoom(roomId, indexed.expiresAt, now);
          continue;
        }
        candidates.push({
          roomId,
          entry: { secret: indexed.secret, createdAt: indexed.createdAt, expiresAt: indexed.expiresAt },
        });
      }
    });
    for (const candidate of candidates) {
      if (await validateTOTP(candidate.entry.secret, code, candidate.entry.createdAt)) {
        return json({ roomId: candidate.roomId });
      }
    }
    return json({ error: 'Invalid or expired code' }, 404);
  }

  private async resolveShort(request: Request): Promise<Response> {
    const body = await this.jsonBody<{ code?: string; ip?: string }>(request);
    if (!body) return json({ error: 'Invalid link' }, 404);
    if (!body.code || !SHORT_CODE_RE.test(body.code)) {
      return json({ error: 'Invalid link' }, 404);
    }
    const normalized = body.code.toLowerCase();
    const shortKey = 'short:' + normalized;
    const now = Date.now();
    const entry = await this.ctx.storage.get<{ roomId: string; expiresAt: number; credentialV?: number }>(shortKey);
    if (!entry) return json({ error: 'Invalid link' }, 404);
    if (entry.expiresAt < now) {
      await this.withIndexLock(async () => {
        const currentShort = await this.ctx.storage.get<{ roomId: string; expiresAt: number }>(shortKey);
        if (currentShort && currentShort.expiresAt < now) {
          await this.ctx.storage.delete(shortKey);
        }
      });
      return json({ error: 'Invalid link' }, 404);
    }
    // Hand back the full credentials so the joiner can go straight to the
    // room's WebSocket — same trust model as a valid 6-digit code.
    const roomEntry = await this.ctx.storage.get<RegistryEntry>('room:' + entry.roomId);
    if (!roomEntry || roomEntry.expiresAt < now) {
      await this.withIndexLock(async () => {
        const currentShort = await this.ctx.storage.get<{ roomId: string; expiresAt: number }>(shortKey);
        const currentRoom = await this.ctx.storage.get<RegistryEntry>('room:' + entry.roomId);
        if (!currentRoom || currentRoom.expiresAt < now) {
          const deleteKeys: string[] = [];
          if (currentShort && currentShort.roomId === entry.roomId) deleteKeys.push(shortKey);
          if (currentRoom) {
            this.dropRoomIndex(entry.roomId);
            deleteKeys.push('room:' + entry.roomId);
            if (typeof currentRoom.expiresAt === 'number' && Number.isSafeInteger(currentRoom.expiresAt) && currentRoom.expiresAt > 0) {
              deleteKeys.push(roomExpiryKey(entry.roomId, currentRoom.expiresAt));
            }
          }
          if (deleteKeys.length > 0) await this.ctx.storage.delete(deleteKeys);
        }
      });
      return json({ error: 'Invalid link' }, 404);
    }
    if (!this.allowBearerResolution('short:' + normalized, body.ip)) {
      return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429);
    }
    return json({
      roomId: entry.roomId,
      createdAt: roomEntry.createdAt,
      ...(entry.credentialV === 2
        ? { credentialVersion: 2 }
        : { secret: roomEntry.secret }),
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
    const body = await this.jsonBody<{ code?: string; ip?: string }>(request);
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
    if (!this.allowBearerResolution(key, body.ip)) {
      return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429);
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
