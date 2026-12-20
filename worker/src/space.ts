import { DurableObject } from 'cloudflare:workers';
import { json, utf8ByteLength, type Env } from './types';
import { ByteLimitExceededError, readJsonCapped } from './limits';
import { SPACE_QUOTA_LEASE_GRACE_MS, SPACE_QUOTA_VERSION, type SpaceQuotaStorage } from './spaceQuota';
import { sendSpaceReminderPush } from './vapid';
import { normalizeSpaceCode, isValidSpaceCode, generateSpaceCode } from './spaceCode';
import { Sha256Stream } from '../../src/lib/sha256';
import { hexOf } from '../../src/lib/binaryUtils';
import { workerLog } from './logRedaction';

/**
 * Space — one Durable Object per Temporary Space: authoritative metadata,
 * item index, membership, live updates, expiry, and cleanup.
 *
 * Architectural statement (F14): a Temporary Space is a SERVER-BACKED shared
 * space, not "a WebRTC room that happens to stay open". Contents live in R2
 * (large files, when a bucket is bound) and DO storage (text, plus direct file
 * uploads as the built-in fallback), independent of any browser. The creator
 * closing their tab must not affect the space.
 *
 * DO-native file storage is the fallback, not the pretend-R2: it is slower
 * than object storage and bills per GB-month. The cost is therefore bounded
 * four ways — one direct upload may not exceed DIRECT_UPLOAD_MAX, text and
 * DO chunks share SPACE_CONTENT_BYTES_MAX, item rows are capped, and every
 * space still dies within 30 days with full chunk cleanup. Multipart and larger
 * files remain honestly locked until R2 is available; they are not smuggled
 * into DO storage.
 *
 * Access model (per-device):
 *   · v2 Spaces use capability enrolment: the client-generated enrolment
 *     secret is stored only as a hash and can enrol a device public key;
 *     ongoing authority is an ECDSA proof of possession from that device.
 *     Creator power is the creator member role, not a manage key.
 *   · Legacy v1 Spaces keep the original access-token/manage-key bearer
 *     contract and age out within their configured lifetime.
 *   · Creator-only operations (close space, rotate enrolment, remove devices
 *     or any item) require creator authority. Members can add content, remove
 *     THEIR OWN items, copy, download, subscribe to reminders.
 *
 * Expiry is server-authoritative: at `expiresAt` the space closes, live
 * clients are told, and cleanup runs as a retryable background phase.
 *
 * Storage layout (DO KV — matches Room/Registry patterns and the Node shim):
 *   space            → SpaceState (membership and lifecycle only)
 *   acct:filebytes   → exact bytes held in fchunk DO storage (not R2)
 *   acct:textbytes   → exact UTF-8 bytes held in text/link item rows
 *   acct:items       → count of item/pending/upload rows in this space
 *   acct:itemseq     → monotonic counter for delta sync
 *   item:<id>        → ItemMeta (text bodies ≤ TEXT_MAX live here; file bytes
 *                       live in R2 or in fchunk keys, marked by ItemMeta.storage)
 *   pending:<id>     → ItemMeta staged for a direct upload (not yet listed)
 *   upload:<itemId>  → MultipartState (in-flight multipart uploads)
 *   fchunk:<id>:<n>  → ArrayBuffer, one 1 MiB DO-storage file chunk
 *   sub:<n>          → PushSubscription (bounded per space)
 *   member:<id>      → MemberRecord (per-device names)
 *   noncecache:<id>  → bounded recent signed-request nonces for v2
 *
 * Live updates: WebSocket Hibernation API. Socket attachments preserve
 * authorization and device identity across hibernation wakes.
 */

export const SPACE_TTL_CAP = 30 * 24 * 60 * 60 * 1000;         // hard max: one month
export const SPACE_DURATIONS: number[] = [
  6 * 60 * 60 * 1000, 12 * 60 * 60 * 1000, 1 * 24 * 60 * 60 * 1000,
  2 * 24 * 60 * 60 * 1000, 3 * 24 * 60 * 60 * 1000,
  5 * 24 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000,
  14 * 24 * 60 * 60 * 1000, 21 * 24 * 60 * 60 * 1000, 30 * 24 * 60 * 60 * 1000,
];
const TEXT_MAX = 512 * 1024;                  // text items live in DO state
const TEXT_REQUEST_BYTES = 1024 * 1024 + 8192; // JSON transport cap for a 512 KiB item plus ordinary escaping
const DIRECT_UPLOAD_MAX = 90 * 1024 * 1024;   // under the 100 MB worker body cap
const SPACE_CHUNK_BYTES = 1024 * 1024;        // matches Circle's sealed-chunk size
/** One cumulative budget for bytes that occupy Durable Object storage: text
 *  and DO-backed file chunks together. It intentionally reuses the old 256
 *  MiB file ceiling rather than adding a second free pool on top; at the
 *  item-count limit below, 500 maximum-size text items nearly fill it. R2
 *  object bytes are not DO isolate/storage pressure and stay governed by R2. */
const SPACE_CONTENT_BYTES_MAX = 256 * 1024 * 1024;
// Upload leases are borrowed slots, not permanent residents. A lease with no
// upload activity for a day is abandoned by any honest measure — real direct
// uploads begin seconds after init, and multipart part writes refresh the
// timestamp — so the sweeper can reclaim it. Without this, 500 zero-byte
// inits bricked a space for its entire lifetime at near-zero attacker cost.
const SPACE_UPLOAD_LEASE_TTL_MS = 24 * 60 * 60 * 1000;
/** The sweeper bounds how long a squat lasts; these bound how much damage a
 *  fresh flood can do inside that window. 64 concurrent leases is far above
 *  any honest batch (uploads complete one by one) yet caps crowd-out at an
 *  eighth of the item budget; the byte lane makes big-file floods
 *  self-limiting even when every lease is fresh. Counted by scanning the
 *  lease rows inside the init transaction — no counters that can drift. */
const SPACE_MAX_CONCURRENT_LEASES = 64;
const SPACE_MAX_LEASE_BYTES = 512 * 1024 * 1024;
/** Logical item rows, including unfinished uploads. Product batches are
 *  commonly ~20 files; 500 leaves weeks of ordinary notes/photos in a 30-day
 *  space while bounding per-row metadata that a byte counter cannot see. */
const SPACE_ITEMS_MAX = 500;
const R2_PART_MIN = 8 * 1024 * 1024;          // 8 MiB parts → ≤10k parts ≈ 80 GiB; grows for bigger files
const R2_PART_CAP = 512 * 1024 * 1024;
const R2_OBJECT_CAP = 4.5 * 1024 * 1024 * 1024 * 1024; // honest R2 ceiling (~5 TiB)
const NAME_MAX = 80;
const FILENAME_MAX = 200;
const MEMBERS_SOFT_CAP = 200;                 // abuse bound, not a product limit
const SUBS_MAX = 20;
const PUSH_ENDPOINT_MAX = 512;
const PUSH_KEY_MAX = 256;
const CLEANUP_DELAY_MS = 5_000;
const mibLabel = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MiB`;

/** One reminder per space, sized to the lifetime (centralized, tunable). */
export function reminderOffsetFor(durationMs: number): number {
  const h = durationMs / 3_600_000;
  if (h <= 6) return 1 * 3_600_000;
  if (h <= 12) return 3 * 3_600_000;
  if (h <= 24) return 6 * 3_600_000;
  if (h <= 48) return 12 * 3_600_000;
  if (h <= 72) return 18 * 3_600_000;
  return 24 * 3_600_000;
}

/** Constant-time string comparison for bearer secrets (Room parity). */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(24))); // 192-bit
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesFromBase64url(input: string): Uint8Array {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function validSignPub(signPub: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{80,180}$/.test(signPub)) return false;
  try {
    await crypto.subtle.importKey('spki', bytesFromBase64url(signPub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return true;
  } catch {
    return false;
  }
}

async function deviceIdFromSignPub(signPub: string): Promise<string> {
  return 'd_' + (await sha256Hex(signPub)).slice(0, 24);
}

async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function verifySignedDigest(
  signPubB64: string, sigB64: string, method: string, path: string, digestHex: string, time: number, nonce: string,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      'spki', bytesFromBase64url(signPubB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const message = `${method}\n${path}\n${digestHex}\n${time}\n${nonce}`;
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, bytesFromBase64url(sigB64), new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}

/** Sanitize a user-supplied display filename. Preserves the readable name;
 *  strips anything that could become a header, path, or key injection. */
export function sanitizeFilename(raw: string): string {
  let name = (raw || '').normalize('NFKC');
  name = name.replace(/[\u0000-\u001f\u007f"\\]/g, '');
  name = name.split(/[/\\]/).pop() || '';
  name = name.replace(/^[.\s]+/, '').trim();
  if (name.length > FILENAME_MAX) {
    const ext = name.slice(name.lastIndexOf('.'));
    name = name.slice(0, Math.max(1, FILENAME_MAX - ext.length)) + ext.slice(0, 20);
  }
  return name || 'file';
}

export function sanitizeSpaceName(raw: unknown): string {
  let name = typeof raw === 'string' ? raw.normalize('NFKC').replace(/[\u0000-\u001f\u007f<>]/g, '').trim() : '';
  if (name.length > NAME_MAX) name = name.slice(0, NAME_MAX);
  return name || 'Shared space';
}

/** Sanitize a device display name for the member roster. */
export function sanitizeMemberName(raw: unknown): string {
  let name = typeof raw === 'string' ? raw.normalize('NFKC').replace(/[\u0000-\u001f\u007f<>]/g, '').trim() : '';
  if (name.length > 40) name = name.slice(0, 40);
  return name || 'A device';
}

/** Browser push services may use vendor-specific hosts, so Space cannot copy
 *  Circle's short allowlist. This still rejects the SSRF-shaped endpoints:
 *  non-HTTPS, credentials in the URL, bare intranet names, and IP literals. */
function isPlausiblePushEndpoint(endpoint: string): boolean {
  if (!endpoint || endpoint.length > PUSH_ENDPOINT_MAX) return false;
  // `new URL` drops an empty userinfo marker (`https://@host`), so check the
  // authority text as written as well as the parsed username/password below.
  const authority = /^https:\/\/([^/?#]*)/i.exec(endpoint)?.[1];
  if (authority === undefined || authority.includes('@')) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.')) return false;
  if (host.includes(':') || host.startsWith('[') || host.endsWith(']')) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return false;
  return true;
}

interface SpaceState {
  spaceId: string;
  name: string;
  /** v1 bearer hashes remain populated only on pre-v2 spaces. */
  tokenHash: string;
  manageHash: string;
  /** v2 spaces enrol devices with a high-entropy secret whose hash alone is
   *  stored; after enrolment every device proves its own private key. */
  credentialV?: number;
  inviteHash?: string;
  createdAt: number;
  expiresAt: number;        // absolute — the single source of truth for lifetime
  durationMs: number;
  state: 'ACTIVE' | 'EXPIRED' | 'CLEANING_UP';
  creatorId: string;        // v1 token identity or v2 creator device id
  members: Record<string, { name: string; joinedAt: number; lastSeen: number; signPub?: string }>;
  itemSeq: number;          // cached sequence; acct:itemseq is authoritative
  filebytes?: number;       // legacy pre-migration mirror; acct:filebytes is authoritative
  reminderAt: number;
  reminderSent: boolean;
  /** Present on spaces created after aggregate quota enforcement. Pre-upgrade
   *  spaces keep their original contract and age out under the lifetime they
   *  were created with. */
  quotaV?: number;
}

interface MemberRecord {
  name: string;
  joinedAt: number;
}

/** The roster paired with every memberCount so a device list and its
 *  number can never disagree. Device names already label every item in the
 *  room, so the list leaks nothing the room doesn't know. */
function rosterOf(members: Record<string, { name: string; signPub?: string }>): Array<{ participantId: string; name: string }> {
  return Object.entries(members).map(([participantId, m]) => ({ participantId, name: m.name }));
}

interface ItemMeta {
  id: string;
  seq: number;             // 0 while staged/unfinished
  kind: 'text' | 'link' | 'file';
  name?: string;           // sanitized display filename
  mime: string;
  size: number;
  createdAt: number;
  addedBy: string;         // participantId (device-scoped)
  addedByName: string;
  text?: string;           // text items
  r2Key?: string;          // R2 files: spaces/<spaceId>/<itemId>/object
  storage?: 'r2' | 'do';   // absent only on rows written before the marker
  chunks?: number;         // DO files: number of fchunk keys when READY
  bytes?: number;          // DO files: exact bytes accounted in acct:filebytes
  sha256?: string;
  state: 'READY' | 'UPLOADING';
}

interface MultipartState {
  itemId: string;
  uploadId: string;
  name: string;
  mime: string;
  size: number;
  sha256?: string;
  addedBy: string;
  addedByName: string;
  partSize: number;
  parts: Record<number, string>; // partNumber → etag (server-side record)
  /** Measured bytes accepted for each part. Optional only for upload rows
   *  created before aggregate quota accounting; new rows maintain it. */
  partBytes?: Record<number, number>;
  createdAt: number;
}

interface SubRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  addedBy: string;
}

interface ConnMeta { authorized: boolean; participantId: string | null; }

interface WireMsg { v?: unknown; id?: string; event?: string; payload?: any; }

class DirectUploadError extends Error {
  constructor(readonly kind: 'size' | 'cap' | 'integrity' | 'quota' | 'conflict' | 'unavailable', message: string) {
    super(message);
  }
}

/** DO storage returns the exact ArrayBuffer we wrote. The view fallback keeps
 *  local shims and future runtime representations honest without copying. */
function storedBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength);
  }
  return null;
}

const PROTOCOL_VERSION = 1;
const SPACE_CREDENTIAL_V2 = 2;
const SIGNATURE_SKEW_MS = 60_000;
const NONCE_WINDOW_MS = 5 * 60_000;
const NONCE_CACHE_MAX = 64;

function log(...parts: unknown[]) {
  workerLog('[ShareText-space]', ...parts);
}

export class Space extends DurableObject<Env> {
  private space: SpaceState | null = null;
  private urlSpaceId: string | null = null;
  /** In-memory concurrency count for overlapping direct DO uploads in this
   *  live DO instance. It is not upload state; it only tells failure cleanup
   *  whether another twin can still overwrite the shared deterministic keys. */
  private directUploadsInFlight = new Map<string, number>();
  /** Set while handling a request that carries the test clock header, so
   *  async helpers (alarm timing) can share the same injected time. */
  private testNow: number | null = null;

  /** Injectable clock for tests only — guarded by an env var that production
   *  never sets. Without it, Date.now() is the only time source. */
  private now(request: Request): number {
    if (this.env.SPACE_TEST_CLOCK === '1') {
      const t = Number(request.headers.get('x-space-test-now'));
      if (Number.isFinite(t) && t > 0) return t;
    }
    return Date.now();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // The space id reaches the DO in the PATH ("/space/<id>/create" — that's
    // how index.ts addresses it via idFromName); only /space-ws carries it as
    // a ?space= query param. Reading just the query left urlSpaceId null on
    // every REST call, so create registered codes with a null spaceId (the
    // Registry 400'd and create misreported it as "code already in use") and
    // minted a random spaceId that pointed at a different DO instance.
    this.urlSpaceId = url.searchParams.get('space')
      || url.pathname.match(/^\/space\/([0-9a-f-]{36})/i)?.[1]
      || null;

    if (request.headers.get('Upgrade') === 'websocket') {
      return this.upgrade();
    }

    const now = this.now(request);
    this.testNow = this.env.SPACE_TEST_CLOCK === '1' ? now : null;
    await this.loadSpace();

    const path = url.pathname.replace(/^\/space\/[0-9a-f-]+/i, '') || '/';
    const method = request.method;

    try {
      if (path === '/create' && method === 'POST') return await this.handleCreate(request, now);
      if (path === '/join' && method === 'POST') return await this.handleJoin(request, now);
      if (path === '/v2/join' && method === 'POST') return await this.handleV2Join(request, now);
      // Internal: join-by-code handoff. index.ts has already resolved the
      // code through the Registry (rate-limited there); this completes the
      // join with the stored access token — the same path a link join takes.
      if (path === '/code-join' && method === 'POST') return await this.handleCodeJoin(request, now);

      const auth = await this.ensureAuthorized(request, now);
      if ('response' in auth) return auth.response;
      const { participantId, request: authorizedRequest } = auth;

      if (path === '/items' && method === 'GET') return await this.handleList(url);
      if (path === '/items/text' && method === 'POST') return await this.handleAddText(authorizedRequest, participantId, now);
      if (path === '/items/file/init' && method === 'POST') return await this.handleFileInit(authorizedRequest, participantId, now);
      if (path === '/items/file/direct' && method === 'PUT') return await this.handleDirectUpload(authorizedRequest, participantId);
      if (path === '/items/file/part' && method === 'PUT') return await this.handlePartUpload(authorizedRequest, participantId);
      if (path === '/items/file/complete' && method === 'POST') return await this.handleFileComplete(authorizedRequest, participantId, now);
      if (path === '/items/file/abort' && method === 'POST') return await this.handleFileAbort(authorizedRequest, participantId);
      if (path === '/leases' && method === 'GET') return await this.handleListLeases(authorizedRequest, participantId);
      if (path === '/items/file/status' && method === 'GET') return await this.handleFileStatus(url, participantId);
      if (/^\/items\/[0-9a-f-]+\/download$/.test(path) && method === 'GET') return await this.handleDownload(path, now);
      if (/^\/items\/[0-9a-f-]+$/.test(path) && method === 'DELETE') return await this.handleDelete(path, authorizedRequest, participantId);
      if (path === '/subscribe' && method === 'POST') return await this.handleSubscribe(authorizedRequest, participantId);
      if (path === '/unsubscribe' && method === 'POST') return await this.handleUnsubscribe(authorizedRequest, participantId);
      if (path === '/heartbeat' && method === 'POST') return this.handleHeartbeat(participantId, now);
      if (path === '/close' && method === 'POST') return await this.handleClose(authorizedRequest, participantId, now);
      if (path === '/v2/invite/rotate' && method === 'POST') return await this.handleV2InviteRotate(authorizedRequest, participantId);
      if (path === '/v2/members/remove' && method === 'POST') return await this.handleV2MemberRemove(authorizedRequest, participantId, now);
      if (path === '/v2/code/rotate' && method === 'POST') return await this.handleV2CodeRotate(authorizedRequest, participantId);
      if (path === '/info' && method === 'GET') return this.handleInfo(now);

      return json({ error: 'Not found' }, 404);
    } catch (e) {
      log('request failed', path, e instanceof Error ? e.message : e);
      return json({ error: "Couldn't complete that request." }, 500);
    } finally {
      this.testNow = null;
    }
  }

  // ── state helpers ─────────────────────────────────────────────────────

  private async loadSpace(): Promise<SpaceState | null> {
    if (this.space) return this.space;
    this.space = (await this.ctx.storage.get<SpaceState>('space')) ?? null;
    return this.space;
  }

  private async saveSpace() {
    if (this.space) await this.ctx.storage.put('space', this.space);
  }

  // ── exact content accounting ──────────────────────────────────────────
  // Counters live outside `space` so membership/heartbeat writes can never
  // roll them backwards. Every mutation that changes content bytes or the
  // item count performs the check, row write/delete, and counter update in
  // one Durable Object storage transaction.

  private async acctNumber(key: string): Promise<number> {
    const value = await this.ctx.storage.get<number>(key);
    return Number.isFinite(value) && value! > 0 ? Math.floor(value!) : 0;
  }

  /** One-time migration for spaces written before the cumulative budget.
   *  It measures the rows that actually occupy storage instead of trusting a
   *  stale embedded counter, then marks the migration complete. */
  private async ensureAccounting(): Promise<void> {
    if (await this.ctx.storage.get<number>('acct:v')) return;
    await this.ctx.storage.transaction(async () => {
      if (await this.ctx.storage.get<number>('acct:v')) return;
      const state = await this.ctx.storage.get<SpaceState>('space');
      let textbytes = 0;
      let itemCount = 0;
      let itemSeq = state?.itemSeq ?? 0;
      // Item rows can themselves be large (text lives in them), so even this
      // one-time legacy measurement must not hydrate a full space into one
      // Map. Eight rows bound the scan to a few MiB of isolate memory at once.
      let itemCursor: string | undefined;
      for (;;) {
        const page = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:', limit: 8, startAfter: itemCursor });
        if (page.size === 0) break;
        for (const [key, item] of page) {
          itemCursor = key;
          itemCount += 1;
          itemSeq = Math.max(itemSeq, item.seq ?? 0);
          if ((item.kind === 'text' || item.kind === 'link') && typeof item.text === 'string') {
            textbytes += utf8ByteLength(item.text);
          }
        }
        if (page.size < 8) break;
      }
      // Pending and multipart rows are small metadata, but legacy corruption
      // can still make their count arbitrary; page them too and keep only a
      // number, not a growing Map of rows.
      let pendingCount = 0;
      let pendingCursor: string | undefined;
      for (;;) {
        const page = await this.ctx.storage.list<ItemMeta>({ prefix: 'pending:', limit: 100, startAfter: pendingCursor });
        if (page.size === 0) break;
        for (const key of page.keys()) {
          pendingCursor = key;
          pendingCount += 1;
        }
        if (page.size < 100) break;
      }
      let uploadCount = 0;
      let uploadCursor: string | undefined;
      for (;;) {
        const page = await this.ctx.storage.list<MultipartState>({ prefix: 'upload:', limit: 100, startAfter: uploadCursor });
        if (page.size === 0) break;
        for (const key of page.keys()) {
          uploadCursor = key;
          uploadCount += 1;
        }
        if (page.size < 100) break;
      }
      // Storage list() returns values as well as keys. Page the potentially
      // large byte-bearing rows instead of hydrating a quarter of a gigabyte
      // into the isolate merely to measure it.
      let filebytes = 0;
      let chunkCursor: string | undefined;
      for (;;) {
        const chunks = await this.ctx.storage.list({ prefix: 'fchunk:', limit: 16, startAfter: chunkCursor });
        if (chunks.size === 0) break;
        for (const [key, value] of chunks) {
          chunkCursor = key;
          filebytes += storedBytes(value)?.byteLength ?? 0;
        }
        if (chunks.size < 16) break;
      }
      await this.ctx.storage.put('acct:filebytes', filebytes);
      await this.ctx.storage.put('acct:textbytes', textbytes);
      await this.ctx.storage.put('acct:items', itemCount + pendingCount + uploadCount);
      await this.ctx.storage.put('acct:itemseq', itemSeq);
      await this.ctx.storage.put('acct:v', 1);
    });
  }

  private contentFullError(): string {
    return `This space is full (${mibLabel(SPACE_CONTENT_BYTES_MAX)} of text and built-in file storage per space). Remove something, then try again.`;
  }

  /** Call into the Registry singleton that owns the space-code index. */
  private registryRequest(path: string, body: unknown, method = 'POST'): Promise<Response> {
    const id = this.env.REGISTRY.idFromName('space-codes');
    const stub = this.env.REGISTRY.get(id);
    return stub.fetch(new Request('https://internal' + path, {
      method,
      ...(method === 'GET'
        ? undefined
        : { body: JSON.stringify(body) }),
      ...(method === 'GET' && body
        ? undefined
        : { headers: { 'content-type': 'application/json' } }),
    }));
  }

  /** Call the dedicated aggregate-quota Registry singleton. Space-code lookup
   *  deliberately uses a different instance so pairing discovery and storage
   *  accounting do not share one hot object's failure domain. */
  private quotaRequest(path: string, body: unknown): Promise<Response> {
    const id = this.env.REGISTRY.idFromName('space-quotas');
    return this.env.REGISTRY.get(id).fetch(new Request('https://internal' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
  }

  private quotaEnabled(): boolean {
    return this.space?.quotaV === SPACE_QUOTA_VERSION;
  }

  private quotaFailure(reason: 'bytes' | 'items' | 'unavailable'): Response {
    if (reason === 'bytes') {
      return json({ error: 'Temporary space storage is at its safety limit right now. Try a smaller item, remove something, or try again later.' }, 413);
    }
    if (reason === 'items') {
      return json({ error: 'Too many space items are active right now. Try again later.' }, 413);
    }
    return json({ error: 'Storage accounting is unavailable right now. Try again.' }, 503);
  }

  private async openQuotaLease(request: Request, itemId: string, storage: SpaceQuotaStorage, bytes: number): Promise<'ok' | 'bytes' | 'items' | 'unavailable'> {
    if (!this.quotaEnabled()) return 'ok';
    if (!this.env.REGISTRY || !this.space) return 'unavailable';
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    try {
      const res = await this.quotaRequest('/space-quota/open', {
        spaceId: this.space.spaceId,
        itemId,
        storage,
        bytes,
        ip,
        expiresAt: this.space.expiresAt + SPACE_QUOTA_LEASE_GRACE_MS,
      });
      if (res.ok) return 'ok';
      const detail = await res.json().catch(() => ({})) as { error?: string };
      if (detail.error === 'SPACE_QUOTA_IP_BYTES' || detail.error === 'SPACE_QUOTA_GLOBAL_BYTES') return 'bytes';
      if (detail.error === 'SPACE_QUOTA_IP_ITEMS' || detail.error === 'SPACE_QUOTA_GLOBAL_ITEMS') return 'items';
      return 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  /** Charge bytes immediately before accepting a stream slice. Credits are
   *  applied only after the failure/overwrite boundary proves those bytes are
   *  not retained; uncertainty always resolves toward overcount, never toward
   *  making stored bytes invisible. */
  private async chargeQuotaBytes(itemId: string, bytes: number): Promise<'ok' | 'bytes' | 'unavailable'> {
    if (!this.quotaEnabled() || bytes <= 0) return 'ok';
    if (!this.env.REGISTRY || !this.space) return 'unavailable';
    try {
      const res = await this.quotaRequest('/space-quota/charge', {
        spaceId: this.space.spaceId,
        itemId,
        bytes,
      });
      if (res.ok) return 'ok';
      const detail = await res.json().catch(() => ({})) as { error?: string };
      if (detail.error === 'SPACE_QUOTA_IP_BYTES' || detail.error === 'SPACE_QUOTA_GLOBAL_BYTES') return 'bytes';
      return 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  /** Return bytes for an attempt proven not to have become retained storage.
   *  This is reconciliation, not a user-facing gate: if the call is lost, the
   *  lease simply remains conservatively overcounted until close/expiry. */
  private async creditQuotaBytes(itemId: string, bytes: number): Promise<void> {
    if (!this.quotaEnabled() || bytes <= 0 || !this.env.REGISTRY || !this.space) return;
    try {
      await this.quotaRequest('/space-quota/credit', {
        spaceId: this.space.spaceId,
        itemId,
        bytes: Math.floor(bytes),
      });
    } catch { /* conservative overcount is safe; expiry reconciles the lease */ }
  }

  /** Release is best-effort after the local bytes/metadata are already gone.
   *  The central lease expiry alarm is the reconciliation backstop; making user
   *  deletion wait on this singleton would trade privacy retention for accounting. */
  private async releaseQuotaLease(spaceId: string, itemId: string): Promise<void> {
    if (!this.quotaEnabled() || !this.env.REGISTRY) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.quotaRequest('/space-quota/release', { spaceId, itemId });
        if (res.ok) return;
      } catch { /* one retry below, then the expiry sweeper reconciles */ }
    }
    log('space quota release deferred', itemId);
  }

  private nowMs(): number {
    return this.testNow ?? Date.now();
  }

  /** Register (or refresh) a member. Member records live under member:<pid>
   *  so a device's name survives DO restarts without bloating SpaceState. */
  private async registerMember(participantId: string, name: string | null, now: number, signPub?: string): Promise<boolean> {
    const s = this.space!;
    if (s.members[participantId]) {
      s.members[participantId].lastSeen = now;
      if (name) {
        const rec = await this.ctx.storage.get<MemberRecord>('member:' + participantId);
        if (rec && rec.name !== name) {
          rec.name = name;
          await this.ctx.storage.put('member:' + participantId, rec);
        }
      }
      return true;
    }
    if (Object.keys(s.members).length >= MEMBERS_SOFT_CAP) return false;
    s.members[participantId] = { name: name || 'A device', joinedAt: now, lastSeen: now, ...(signPub ? { signPub } : {}) };
    await this.ctx.storage.put('member:' + participantId, { name: name || 'A device', joinedAt: now } satisfies MemberRecord);
    await this.saveSpace();
    this.broadcast('members_changed', { memberCount: Object.keys(s.members).length, members: rosterOf(s.members) });
    return true;
  }

  /** Async authorization: hash the presented token, timing-compare, check expiry.
   *  Returns the DEVICE-scoped participantId (hash-derived → stable per device). */
  private async ensureAuthorized(request: Request, now: number): Promise<{ participantId: string; request: Request } | { response: Response }> {
    if (this.space?.credentialV === SPACE_CREDENTIAL_V2) return this.ensureV2Authorized(request, now);
    const cred = bearerOf(request);
    const deny = () => ({ response: json({ error: 'Unauthorized' }, 401) });
    if (!cred || !this.space) return deny();
    const hash = await sha256Hex(cred);
    const isMember = timingSafeEqual(hash, this.space.tokenHash);
    const isManager = timingSafeEqual(hash, this.space.manageHash);
    if (!isMember && !isManager) return deny();
    // A VALID credential on a closed/expired space gets the honest
    // 410 {closed:true} — not a generic 401 (§6: authorization is
    // invalidated at the boundary, and clients can show why).
    if (this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) {
      return { response: json({ error: 'Gone', closed: true }, 410) };
    }
    const participantId = await pidFor(hash, deviceKeyOf(request));
    // The MANAGE key authorizes but never registers a member row: the
    // creator's day-to-day identity is their token identity (§38 — the
    // creator counts once, not twice).
    if (isMember) {
      let name: string | null = request.headers.get('x-device-name');
      if (name) name = sanitizeMemberName(name).slice(0, 40) || null;
      if (!(await this.registerMember(participantId, name, now))) {
        return { response: json({ error: 'This space has too many members right now.' }, 429) };
      }
    }
    return { participantId, request };
  }

  /** v2 authority is proof of possession of a device key. Control bodies are
   *  small enough to hash exactly before the handler consumes them. Streaming
   *  file bodies are never buffered; because Space content is server-backed
   *  rather than end-to-end sealed, those proofs authenticate method, path,
   *  time and nonce with the empty-body digest instead of pretending to make
   *  the server unable to alter plaintext content. */
  private async ensureV2Authorized(request: Request, now: number): Promise<{ participantId: string; request: Request } | { response: Response }> {
    const unauthorized = () => ({ response: json({ error: 'Unauthorized' }, 401) });
    if (!this.space) return unauthorized();
    const deviceId = (request.headers.get('x-st-device') || '').toLowerCase();
    const time = Number(request.headers.get('x-st-time') || '0');
    const nonce = request.headers.get('x-st-nonce') || '';
    const sig = request.headers.get('x-st-sig') || '';
    if (!/^d_[0-9a-f]{24}$/.test(deviceId) || !sig || !/^[A-Za-z0-9_-]{8,128}$/.test(nonce)) return unauthorized();
    const member = this.space.members[deviceId];
    if (!member?.signPub) return unauthorized();
    if (!Number.isFinite(time) || Math.abs(now - time) > SIGNATURE_SKEW_MS) {
      return { response: json({ error: 'STALE', now }, 401) };
    }

    const url = new URL(request.url);
    const streaming = request.method === 'PUT' && /\/items\/file\/(direct|part)$/.test(url.pathname);
    let digest: string;
    let authorizedRequest = request;
    if (streaming) {
      digest = await sha256BytesHex(new Uint8Array(0));
    } else {
      let bodyBytes = new Uint8Array(0);
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'DELETE') {
        bodyBytes = new Uint8Array(await request.arrayBuffer());
        authorizedRequest = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: bodyBytes.byteLength ? bodyBytes : null,
        });
      }
      digest = await sha256BytesHex(bodyBytes);
    }

    const ok = await verifySignedDigest(member.signPub, sig, request.method, url.pathname, digest, time, nonce);
    if (!ok) return unauthorized();
    if (await this.nonceReplayed(deviceId, nonce, now)) return { response: json({ error: 'REPLAY' }, 409) };
    if (this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) {
      return { response: json({ error: 'Gone', closed: true }, 410) };
    }
    let name: string | null = request.headers.get('x-device-name');
    if (name) name = sanitizeMemberName(name).slice(0, 40) || null;
    if (!(await this.registerMember(deviceId, name, now))) {
      return { response: json({ error: 'This space has too many members right now.' }, 429) };
    }
    return { participantId: deviceId, request: authorizedRequest };
  }

  /** Per-device nonce cache inside one row. A valid member cannot turn the
   *  replay cache itself into unbounded metadata because the cache is capped
   *  and expires with the nonce window. */
  private async nonceReplayed(deviceId: string, nonce: string, now: number): Promise<boolean> {
    const key = 'noncecache:' + deviceId;
    return this.ctx.storage.transaction(async () => {
      const cache = (await this.ctx.storage.get<Record<string, number>>(key)) ?? {};
      for (const [seenNonce, seenAt] of Object.entries(cache)) {
        if (now - seenAt >= NONCE_WINDOW_MS) delete cache[seenNonce];
      }
      if (cache[nonce] !== undefined && now - cache[nonce] < NONCE_WINDOW_MS) return true;
      const entries = Object.entries(cache).sort((a, b) => a[1] - b[1]);
      while (entries.length >= NONCE_CACHE_MAX) {
        const oldest = entries.shift();
        if (oldest) delete cache[oldest[0]];
      }
      cache[nonce] = now;
      await this.ctx.storage.put(key, cache);
      return false;
    });
  }

  /** True when the presented credential is the creator's manage key. */
  private isManageCred(hash: string): boolean {
    return !!this.space && timingSafeEqual(hash, this.space.manageHash);
  }

  // ── WebSocket lifecycle (hibernation API) ─────────────────────────────

  private upgrade(): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const cid = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [cid]);
    server.serializeAttachment({ authorized: false, participantId: null } satisfies ConnMeta);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The cid is the socket's first acceptance tag — stable across wakes. */
  private cidOf(ws: WebSocket): string | null {
    const tags = this.ctx.getTags(ws);
    return tags.length ? tags[0] : null;
  }

  private connectionOf(ws: WebSocket): ConnMeta {
    return ws.deserializeAttachment() ?? { authorized: false, participantId: null };
  }

  private broadcast(event: string, payload: unknown) {
    const frame = JSON.stringify({ type: 'event', event, payload });
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== 1) continue;
      const meta = ws.deserializeAttachment() as ConnMeta | null;
      if (!meta) {
        // Sockets accepted before attachments were introduced must rejoin.
        ws.serializeAttachment({ authorized: false, participantId: null } satisfies ConnMeta);
        try { ws.send(JSON.stringify({ type: 'event', event: 'space_auth_failed' })); } catch { /* dead socket */ }
        continue;
      }
      if (!meta.authorized) continue;
      try { ws.send(frame); } catch { /* dead socket */ }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return;
    let msg: WireMsg;
    try { msg = JSON.parse(message); } catch { return; }
    if (msg.v !== PROTOCOL_VERSION || typeof msg.event !== 'string') return;

    const cid = this.cidOf(ws);
    if (!cid) return;
    const meta = this.connectionOf(ws);

    await this.loadSpace();
    const now = this.nowMs();

    if (msg.event === 'join_space') {
      if (this.space?.credentialV === SPACE_CREDENTIAL_V2) {
        const payload = msg.payload ?? {};
        const deviceId = typeof payload.deviceId === 'string' ? payload.deviceId.toLowerCase() : '';
        const time = Number(payload.time || 0);
        const nonce = typeof payload.nonce === 'string' ? payload.nonce : '';
        const sig = typeof payload.sig === 'string' ? payload.sig : '';
        const member = this.space.members[deviceId];
        const active = this.space.state === 'ACTIVE' && now < this.space.expiresAt;
        const emptyDigest = await sha256BytesHex(new Uint8Array(0));
        const signed = active && member?.signPub && Number.isFinite(time) && Math.abs(now - time) <= SIGNATURE_SKEW_MS
          ? await verifySignedDigest(member.signPub, sig, 'GET', `/space/${this.space.spaceId}/ws`, emptyDigest, time, nonce)
          : false;
        if (!signed || await this.nonceReplayed(deviceId, nonce, now)) {
          meta.authorized = false;
          ws.serializeAttachment(meta);
          try { ws.send(JSON.stringify({ type: 'event', event: 'space_auth_failed' })); } catch { /* noop */ }
          try { ws.close(4001, 'unauthorized'); } catch { /* noop */ }
          return;
        }
        meta.authorized = true;
        meta.participantId = deviceId;
        ws.serializeAttachment(meta);
        const devName = typeof payload.name === 'string' ? payload.name : null;
        await this.registerMember(deviceId, devName, now);
        const items = await this.listItems(0);
        const s = this.space;
        try {
          ws.send(JSON.stringify({
            type: 'event', event: 'space_sync', payload: {
              name: s.name, expiresAt: s.expiresAt, seq: s.itemSeq,
              memberCount: Object.keys(s.members).length,
              members: rosterOf(s.members),
              isCreator: deviceId === s.creatorId,
              items,
            },
          }));
        } catch { /* noop */ }
        this.broadcast('members_changed', { memberCount: Object.keys(s.members).length, members: rosterOf(s.members) });
        return;
      }
      const token = typeof msg.payload?.token === 'string' ? msg.payload.token : '';
      let hash: string | null = null;
      let joinerIsCreator = false;
      if (token && this.space && this.space.state === 'ACTIVE' && now < this.space.expiresAt) {
        const h = await sha256Hex(token);
        joinerIsCreator = timingSafeEqual(h, this.space.manageHash);
        if (joinerIsCreator || timingSafeEqual(h, this.space.tokenHash)) hash = h;
      }
      if (!hash) {
        meta.authorized = false;
        ws.serializeAttachment(meta);
        try { ws.send(JSON.stringify({ type: 'event', event: 'space_auth_failed' })); } catch { /* noop */ }
        try { ws.close(4001, 'unauthorized'); } catch { /* noop */ }
        return;
      }
      meta.authorized = true;
      meta.participantId = await pidFor(hash, deviceKeyOfWebSocket(msg.payload));
      ws.serializeAttachment(meta);
      const joinerIsMember = timingSafeEqual(hash, this.space!.tokenHash);
      const devName = typeof msg.payload?.name === 'string' ? msg.payload.name : null;
      if (joinerIsMember) await this.registerMember(meta.participantId, devName, now);
      // Roster snapshot on join — deltas only afterwards.
      const items = await this.listItems(0);
      const s = this.space!;
      try {
        ws.send(JSON.stringify({
          type: 'event', event: 'space_sync', payload: {
            name: s.name, expiresAt: s.expiresAt, seq: s.itemSeq,
            memberCount: Object.keys(s.members).length,
            members: rosterOf(s.members),
            isCreator: joinerIsCreator,
            items,
          },
        }));
      } catch { /* noop */ }
      this.broadcast('members_changed', { memberCount: Object.keys(s.members).length, members: rosterOf(s.members) });
      return;
    }

    if (!meta.authorized) return;

    if (msg.event === 'heartbeat') {
      if (meta.participantId && this.space) {
        const member = this.space.members[meta.participantId];
        if (member) { member.lastSeen = now; await this.saveSpace(); }
      }
      try { ws.send(JSON.stringify({ type: 'event', event: 'heartbeat_ack', payload: { now, expiresAt: this.space?.expiresAt } })); } catch { /* noop */ }
      return;
    }
  }

  async webSocketClose(ws: WebSocket) {
    const cid = this.cidOf(ws);
    if (!cid) return;
    const meta = this.connectionOf(ws);
    if (meta.authorized) {
      await this.loadSpace();
      this.broadcast('members_changed', { memberCount: this.liveMemberCount(), members: rosterOf(this.space?.members ?? {}) });
    }
  }

  private liveMemberCount(): number {
    return this.space ? Object.keys(this.space.members).length : 0;
  }

  // ── HTTP handlers ─────────────────────────────────────────────────────

  private async handleCreate(request: Request, now: number): Promise<Response> {
    if (this.space) return json({ error: 'This space already exists.' }, 409);
    const parsed = await readJsonCapped<{ name?: unknown; durationMs?: unknown; code?: unknown; v?: unknown; inviteHash?: unknown; signPub?: unknown }>(request, 8192);
    if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'That request is too large.' : 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const body = parsed.value;
    const durationMs = Number(body.durationMs);
    if (!SPACE_DURATIONS.includes(durationMs)) {
      return json({ error: 'Choose how long the space should stay open.' }, 400);
    }
    const credentialV2 = body.v === SPACE_CREDENTIAL_V2;
    const signPub = typeof body.signPub === 'string' ? body.signPub : '';
    const inviteHash = typeof body.inviteHash === 'string' ? body.inviteHash.toLowerCase() : '';
    if (credentialV2) {
      if (!/^[0-9a-f]{64}$/.test(inviteHash) || !(await validSignPub(signPub))) {
        return json({ error: 'Bad request' }, 400);
      }
    }
    // Optional human code (F21): re-validated server-side (shape + global
    // collision in the Registry). A taken code 409s with codeTaken — no
    // silent replacement, ever.
    let code: string | null = null;
    const rawCode = typeof body.code === 'string' ? normalizeSpaceCode(body.code) : '';
    const expiresAt = now + durationMs;
    if (rawCode) {
      if (!isValidSpaceCode(rawCode)) {
        return json({ error: 'Codes use 8 letters/numbers — no 0, O, 1, I, L, 5, S or B.' }, 400);
      }
      const reg = await this.registryRequest('/space-code/register', { code: rawCode, spaceId: this.urlSpaceId, expiresAt });
      const out = (await reg.json().catch(() => ({}))) as { ok?: boolean; suggestion?: string };
      if (!reg.ok || out.ok !== true) {
        return json({ error: 'This code is already in use. Try another one.', codeTaken: true, suggestion: out.suggestion }, 409);
      }
      code = rawCode;
    }
    const token = credentialV2 ? '' : randomToken();
    const manage = credentialV2 ? '' : randomToken();
    const tokenHash = credentialV2 ? '' : await sha256Hex(token);
    const manageHash = credentialV2 ? '' : await sha256Hex(manage);
    const spaceId = this.urlSpaceId || crypto.randomUUID();
    const reminderAt = now + Math.max(60_000, durationMs - reminderOffsetFor(durationMs));
    const creatorId = credentialV2 ? await deviceIdFromSignPub(signPub) : await pidFor(tokenHash, deviceKeyOf(request));
    this.space = {
      spaceId,
      name: sanitizeSpaceName(body.name),
      tokenHash,
      manageHash,
      createdAt: now,
      expiresAt,
      durationMs,
      state: 'ACTIVE',
      creatorId,
      members: {},
      itemSeq: 0,
      filebytes: 0,
      reminderAt,
      reminderSent: false,
      quotaV: SPACE_QUOTA_VERSION,
      ...(credentialV2 ? { credentialV: SPACE_CREDENTIAL_V2, inviteHash } : {}),
    };
    await this.saveSpace();
    await this.ctx.storage.put('acct:filebytes', 0);
    await this.ctx.storage.put('acct:textbytes', 0);
    await this.ctx.storage.put('acct:items', 0);
    await this.ctx.storage.put('acct:itemseq', 0);
    await this.ctx.storage.put('acct:v', 1);
    await this.ctx.storage.setAlarm(reminderAt);
    // join-by-code needs the ACCESS TOKEN (discovery hands the joiner the
    // credential it will present). Stored DO-side only; the Registry never
    // sees it. Generated when the creator didn't pick one.
    if (!code) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = generateSpaceCode();
        const reg = await this.registryRequest('/space-code/register', { code: candidate, spaceId, expiresAt });
        const out = (await reg.json().catch(() => ({}))) as { ok?: boolean };
        if (reg.ok && out.ok === true) { code = candidate; break; }
      }
    }
    if (!credentialV2) await this.ctx.storage.put('access-token', token);
    if (code) await this.ctx.storage.put('space-code', code);
    await this.registerMember(this.space.creatorId, sanitizeMemberName(request.headers.get('x-device-name')), now, credentialV2 ? signPub : undefined);
    log('space created', spaceId.slice(0, 8), code ? 'with-code' : 'no-code', 'closes', new Date(this.space.expiresAt).toISOString());
    return json({
      spaceId, name: this.space.name, code,
      createdAt: this.space.createdAt, expiresAt: this.space.expiresAt, reminderAt,
      isCreator: true, participantId: this.space.creatorId,
      ...(credentialV2 ? { credentialVersion: SPACE_CREDENTIAL_V2 } : { token, manageKey: manage }),
    });
  }

  private async handleJoin(request: Request, now: number): Promise<Response> {
    if (this.space?.credentialV === SPACE_CREDENTIAL_V2) {
      const auth = await this.ensureV2Authorized(request, now);
      if ('response' in auth) return auth.response;
      return this.snapshotResponse(auth.participantId, auth.participantId === this.space.creatorId);
    }
    // Join = verify credential + return snapshot. Unknown space, wrong
    // credential, and expired space share one 401/410 shape (no oracle).
    const cred = bearerOf(request);
    if (!cred || !this.space) return json({ error: 'Unauthorized' }, 401);
    const hash = await sha256Hex(cred);
    const isMember = timingSafeEqual(hash, this.space.tokenHash);
    const isManager = timingSafeEqual(hash, this.space.manageHash);
    if (!isMember && !isManager) return json({ error: 'Unauthorized' }, 401);
    if (this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) {
      return json({ error: 'Gone', closed: true }, 410);
    }
    const participantId = await pidFor(hash, deviceKeyOf(request));
    let name: string | null = request.headers.get('x-device-name');
    if (name) name = sanitizeMemberName(name).slice(0, 40) || null;
    if (isMember && !(await this.registerMember(participantId, name, now))) {
      return json({ error: 'This space has too many members right now.' }, 429);
    }
    return this.snapshotResponse(participantId, isManager);
  }

  /** Enrol a new device into a v2 space. The enrolment secret is proof that
   *  the person received the link/code; it is not an ongoing credential, and
   *  only its SHA-256 hash ever reaches server storage. */
  private async handleV2Join(request: Request, now: number): Promise<Response> {
    if (!this.space || this.space.credentialV !== SPACE_CREDENTIAL_V2) return json({ error: 'Unauthorized' }, 401);
    if (this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) return json({ error: 'Gone', closed: true }, 410);
    const parsed = await readJsonCapped<{ inviteSecret?: unknown; signPub?: unknown }>(request, 4096);
    if (!parsed.ok) return json({ error: 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const inviteSecret = typeof parsed.value?.inviteSecret === 'string' ? parsed.value.inviteSecret : '';
    const signPub = typeof parsed.value?.signPub === 'string' ? parsed.value.signPub : '';
    if (!inviteSecret || !(await validSignPub(signPub))) return json({ error: 'Unauthorized' }, 401);
    const presentedHash = await sha256Hex(inviteSecret);
    if (!this.space.inviteHash || !timingSafeEqual(presentedHash, this.space.inviteHash)) {
      return json({ error: 'Unauthorized' }, 401);
    }
    const participantId = await deviceIdFromSignPub(signPub);
    let name: string | null = request.headers.get('x-device-name');
    if (name) name = sanitizeMemberName(name).slice(0, 40) || null;
    if (!(await this.registerMember(participantId, name, now, signPub))) {
      return json({ error: 'This space has too many members right now.' }, 429);
    }
    return this.snapshotResponse(participantId, false);
  }

  private async snapshotResponse(participantId: string, isCreator: boolean): Promise<Response> {
    const items = await this.listItems(0);
    const s = this.space!;
    // The human code rides with the snapshot. In v1 it is equivalent to the
    // bearer it resolves to; in v2 it is only an enrolment ticket, never an
    // ongoing member credential.
    const code = await this.ctx.storage.get<string>('space-code');
    return json({
      spaceId: s.spaceId, name: s.name,
      createdAt: s.createdAt, expiresAt: s.expiresAt, durationMs: s.durationMs,
      memberCount: Object.keys(s.members).length,
      members: rosterOf(s.members),
      isCreator,
      participantId,
      items,
      ...(code ? { code } : {}),
    });
  }

  private async listItems(sinceSeq: number): Promise<ItemMeta[]> {
    const entries = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:' });
    const items: ItemMeta[] = [];
    for (const v of entries.values()) {
      if (v.seq > sinceSeq) items.push(v);
    }
    items.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq); // newest first
    return items;
  }

  private async handleList(url: URL): Promise<Response> {
    const since = Number(url.searchParams.get('since') || 0);
    const items = await this.listItems(Number.isFinite(since) ? since : 0);
    await this.ensureAccounting();
    return json({ seq: Math.max(this.space?.itemSeq ?? 0, await this.acctNumber('acct:itemseq')), items });
  }

  private async handleAddText(request: Request, participantId: string, now: number): Promise<Response> {
    const parsed = await readJsonCapped<{ text?: unknown; kind?: unknown }>(request, TEXT_REQUEST_BYTES);
    if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'That request is too large.' : 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const body = parsed.value;
    const text = typeof body.text === 'string' ? body.text : '';
    if (!text.trim()) return json({ error: 'Add some text first.' }, 400);
    const textBytes = utf8ByteLength(text, TEXT_MAX + 1);
    if (textBytes > TEXT_MAX) {
      return json({ error: `Text is too large for a space item (${Math.round(TEXT_MAX / 1024)} KB max). Save it as a file instead.` }, 413);
    }
    const kind = body.kind === 'link' ? 'link' : 'text';
    const member = this.space!.members[participantId];
    await this.ensureAccounting();
    const itemId = crypto.randomUUID();
    const quota = await this.openQuotaLease(request, itemId, 'do', textBytes);
    if (quota !== 'ok') return this.quotaFailure(quota);
    const outcome = await this.ctx.storage.transaction(async () => {
      const storedSpace = await this.ctx.storage.get<SpaceState>('space');
      if (!storedSpace) return { status: 'gone' as const };
      const count = (await this.ctx.storage.get<number>('acct:items')) ?? 0;
      if (count >= SPACE_ITEMS_MAX) return { status: 'items' as const };
      const filebytes = (await this.ctx.storage.get<number>('acct:filebytes')) ?? 0;
      const textbytes = (await this.ctx.storage.get<number>('acct:textbytes')) ?? 0;
      if (filebytes + textbytes + textBytes > SPACE_CONTENT_BYTES_MAX) return { status: 'bytes' as const };
      const seq = ((await this.ctx.storage.get<number>('acct:itemseq')) ?? storedSpace.itemSeq ?? 0) + 1;
      const item: ItemMeta = {
        id: itemId, seq, kind,
        mime: kind === 'link' ? 'text/uri-list' : 'text/plain',
        size: textBytes, createdAt: now, addedBy: participantId,
        addedByName: member?.name || 'A device', text,
        state: 'READY',
      };
      await this.ctx.storage.put('item:' + itemId, item);
      await this.ctx.storage.put('acct:items', count + 1);
      await this.ctx.storage.put('acct:textbytes', textbytes + textBytes);
      await this.ctx.storage.put('acct:itemseq', seq);
      return { status: 'ok' as const, item };
    });
    if (outcome.status !== 'ok') await this.releaseQuotaLease(this.space?.spaceId ?? '', itemId);
    if (outcome.status === 'gone') return json({ error: 'This space is no longer available.' }, 410);
    if (outcome.status === 'items') {
      return json({ error: `This space already has ${SPACE_ITEMS_MAX} items. Remove something, then try again.` }, 409);
    }
    if (outcome.status === 'bytes') return json({ error: this.contentFullError() }, 413);
    if (this.space) this.space.itemSeq = outcome.item.seq;
    this.broadcast('item_added', { item: outcome.item });
    return json({ item: outcome.item });
  }

  private partSizeFor(size: number): number {
    let part = R2_PART_MIN;
    while (part * 10_000 < size && part < R2_PART_CAP) part *= 4;
    return Math.min(part, R2_PART_CAP);
  }

  private async handleFileInit(request: Request, participantId: string, now: number): Promise<Response> {
    await this.sweepUploadLeases(now);
    const parsed = await readJsonCapped<{ name?: unknown; mime?: unknown; size?: unknown; sha256?: unknown }>(request, 8192);
    if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'That request is too large.' : 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const body = parsed.value;
    const size = Number(body.size);
    const name = sanitizeFilename(typeof body.name === 'string' ? body.name : 'file');
    const mime = typeof body.mime === 'string' && body.mime.length <= 120 ? body.mime : 'application/octet-stream';
    const sha256 = typeof body.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(body.sha256) ? body.sha256.toLowerCase() : undefined;
    if (!Number.isFinite(size) || size <= 0) return json({ error: 'That file has no content.' }, 400);
    if (size > R2_OBJECT_CAP) {
      return json({ error: "That file is beyond what storage supports. It can't be kept in a space." }, 413);
    }
    const space = this.space!;
    const itemId = crypto.randomUUID();
    const member = space.members[participantId];
    const meta: ItemMeta = {
      id: itemId, seq: 0, kind: 'file', name, mime, size, createdAt: now,
      addedBy: participantId, addedByName: member?.name || 'A device',
      sha256, state: 'UPLOADING',
    };
    await this.ensureAccounting();
    if (size <= DIRECT_UPLOAD_MAX) {
      if (this.env.SPACE_BUCKET) {
        meta.storage = 'r2';
        meta.r2Key = `spaces/${space.spaceId}/${itemId}/object`;
      } else {
        meta.storage = 'do';
      }
      const quota = await this.openQuotaLease(request, itemId, meta.storage === 'r2' ? 'r2' : 'do', 0);
      if (quota !== 'ok') return this.quotaFailure(quota);
      const staged = await this.ctx.storage.transaction(async () => {
        const count = (await this.ctx.storage.get<number>('acct:items')) ?? 0;
        if (count >= SPACE_ITEMS_MAX) return 'items' as const;
        if (meta.storage === 'do') {
          // The byte budget is checked here as a fast failure and enforced
          // again for every streamed chunk inside the chunk-write transaction.
          const filebytes = (await this.ctx.storage.get<number>('acct:filebytes')) ?? 0;
          const textbytes = (await this.ctx.storage.get<number>('acct:textbytes')) ?? 0;
          if (filebytes + textbytes + size > SPACE_CONTENT_BYTES_MAX) return 'bytes' as const;
        }
        const pressure = await this.leasePressure();
        if (pressure.count >= SPACE_MAX_CONCURRENT_LEASES) return 'leases' as const;
        // The byte lane bounds the backlog, never the individual upload: a
        // single honest large file must always be able to start, so the cap
        // refuses new leases only once the pile already in flight is huge.
        if (pressure.bytes >= SPACE_MAX_LEASE_BYTES) return 'leasebytes' as const;
        await this.ctx.storage.put('pending:' + itemId, meta);
        await this.ctx.storage.put('acct:items', count + 1);
        return 'ok' as const;
      });
      if (staged !== 'ok') await this.releaseQuotaLease(space.spaceId, itemId);
      if (staged === 'items') {
        return json({ error: `This space already has ${SPACE_ITEMS_MAX} items. Remove something, then try again.` }, 409);
      }
      if (staged === 'bytes') return json({ error: this.contentFullError() }, 413);
      if (staged === 'leases' || staged === 'leasebytes') {
        return json({ error: 'Too many uploads are still in progress in this space. Wait for one to finish, then try again.' }, 429);
      }
      return json({ itemId, mode: 'direct' as const, item: meta });
    }
    if (!this.env.SPACE_BUCKET) {
      return json({
        error: `Files over ${mibLabel(DIRECT_UPLOAD_MAX)} need the larger object store, which is not configured on this deployment yet. Files up to ${mibLabel(DIRECT_UPLOAD_MAX)} still work.`,
      }, 413);
    }
    meta.storage = 'r2';
    meta.r2Key = `spaces/${space.spaceId}/${itemId}/object`;
    const partSize = this.partSizeFor(size);
    const quota = await this.openQuotaLease(request, itemId, 'r2', 0);
    if (quota !== 'ok') return this.quotaFailure(quota);
    let mpu: Awaited<ReturnType<R2Bucket['createMultipartUpload']>>;
    try {
      mpu = await this.env.SPACE_BUCKET.createMultipartUpload(meta.r2Key!);
    } catch (e) {
      await this.releaseQuotaLease(space.spaceId, itemId);
      throw e;
    }
    const state: MultipartState = {
      itemId, uploadId: mpu.uploadId, name, mime, size, sha256,
      addedBy: participantId, addedByName: member?.name || 'A device',
      partSize, parts: {}, partBytes: {}, createdAt: now,
    };
    const staged = await this.ctx.storage.transaction(async () => {
      const count = (await this.ctx.storage.get<number>('acct:items')) ?? 0;
      if (count >= SPACE_ITEMS_MAX) return 'items' as const;
      const pressure = await this.leasePressure();
      if (pressure.count >= SPACE_MAX_CONCURRENT_LEASES) return 'leases' as const;
      // Same backlog-only rule as the direct path: one honest large file
      // always starts; the cap bites when the in-flight pile is already huge.
      if (pressure.bytes >= SPACE_MAX_LEASE_BYTES) return 'leasebytes' as const;
      await this.ctx.storage.put('upload:' + itemId, state);
      await this.ctx.storage.put('acct:items', count + 1);
      return 'ok' as const;
    });
    if (staged !== 'ok') {
      try { await mpu.abort(); } catch { /* never started usefully */ }
      await this.releaseQuotaLease(space.spaceId, itemId);
      if (staged === 'leases' || staged === 'leasebytes') {
        return json({ error: 'Too many uploads are still in progress in this space. Wait for one to finish, then try again.' }, 429);
      }
      return json({ error: `This space already has ${SPACE_ITEMS_MAX} items. Remove something, then try again.` }, 409);
    }
    const partCount = Math.ceil(size / partSize);
    return json({ itemId, mode: 'multipart' as const, partSize, partCount, item: meta });
  }

  /** Delete every chunk belonging to one unfinished upload and reverse the
   *  bytes actually present in the same transaction. READY items do not use
   *  this path: their item row is the one-time guard in deleteItem, so a
   *  repeated delete cannot reverse the same counted bytes twice. */
  private async deleteFileChunks(itemId: string): Promise<number> {
    await this.ensureAccounting();
    const outcome = await this.ctx.storage.transaction(async () => {
      // Page large chunk sets: list() hydrates values, so one unbounded list
      // can turn an abort/delete into the very isolate-memory spike the byte
      // budget exists to prevent. Deleting already visited keys cannot disturb
      // forward pagination because every cursor key is lexicographically
      // greater than the keys deleted before it.
      let bytes = 0;
      let cursor: string | undefined;
      for (;;) {
        const chunks = await this.ctx.storage.list({ prefix: `fchunk:${itemId}:`, limit: 16, startAfter: cursor });
        if (chunks.size === 0) break;
        const keys: string[] = [];
        for (const [key, value] of chunks) {
          cursor = key;
          keys.push(key);
          bytes += storedBytes(value)?.byteLength ?? 0;
        }
        await this.ctx.storage.delete(keys);
        if (chunks.size < 16) break;
      }
      if (bytes <= 0) return { removed: bytes, nextBytes: null as number | null };
      const used = (await this.ctx.storage.get<number>('acct:filebytes')) ?? 0;
      const nextBytes = Math.max(0, used - bytes);
      await this.ctx.storage.put('acct:filebytes', nextBytes);
      return { removed: bytes, nextBytes };
    });
    if (this.space && outcome.nextBytes !== null) this.space.filebytes = outcome.nextBytes;
    return outcome.removed;
  }

  /** Close an upload lease and remove its DO-native chunks atomically. The
   *  order matters: deleting chunks before deleting `pending:` leaves a race
   *  in which an in-flight stream can write another counted chunk after the
   *  sweep but before the lease disappears. Keeping the lease write, chunk
   *  deletion, byte reversal, and item-count release in one transaction makes
   *  abort a single serialization point instead. */
  /** Count and weigh every unfinished upload lease by scanning the rows
   *  themselves. A scan can never drift the way a maintained counter can —
   *  the worst a bug can do is cost one extra read pass per init, never
   *  permanently lost capacity. Lease rows are few (capped below), so the
   *  scan stays cheap. */
  private async leasePressure(): Promise<{ count: number; bytes: number }> {
    let count = 0;
    let bytes = 0;
    for (const prefix of ['pending:', 'upload:'] as const) {
      let cursor: string | undefined;
      for (;;) {
        const rows = await this.ctx.storage.list<{ size?: number }>({ prefix, limit: 100, startAfter: cursor });
        if (rows.size === 0) break;
        for (const [key, row] of rows) {
          cursor = key;
          count++;
          bytes += Number(row?.size) || 0;
        }
        if (rows.size < 100) break;
      }
    }
    return { count, bytes };
  }

  /** Reclaim upload leases that have been silent past SPACE_UPLOAD_LEASE_TTL_MS.
   *  Runs lazily on every file-init (the abuse vector cleans itself) and in the
   *  space alarm, so an idle space still sheds dead leases. For R2 multipart
   *  rows the remote session is aborted first — same proof-of-cleanup contract
   *  as the user-driven abort path; when the abort cannot prove cleanup the
   *  lease survives for the next pass instead of leaking billable parts. */
  private async sweepUploadLeases(now: number): Promise<void> {
    const expired: string[] = [];
    for (const prefix of ['pending:', 'upload:'] as const) {
      let cursor: string | undefined;
      for (;;) {
        const rows = await this.ctx.storage.list<{ createdAt?: number }>({ prefix, limit: 64, startAfter: cursor });
        if (rows.size === 0) break;
        for (const [key, row] of rows) {
          cursor = key;
          if (row && typeof row.createdAt === 'number' && now - row.createdAt > SPACE_UPLOAD_LEASE_TTL_MS) {
            expired.push(key.slice(prefix.length));
          }
        }
        if (rows.size < 64) break;
      }
    }
    for (const itemId of new Set(expired)) {
      const state = await this.ctx.storage.get<MultipartState>('upload:' + itemId);
      if (state && this.env.SPACE_BUCKET) {
        try {
          const key = `spaces/${this.space!.spaceId}/${itemId}/object`;
          await this.env.SPACE_BUCKET.resumeMultipartUpload(key, state.uploadId).abort();
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          if (!/nosuchupload|not found|does not exist|no such upload/i.test(message)) {
            log('sweeper: multipart abort failed; lease retained', itemId, message);
            continue;
          }
        }
      }
      await this.closeUploadLease(itemId);
    }
  }

  private async closeUploadLease(itemId: string): Promise<{ hadLease: boolean; nextBytes: number | null; holdQuota: boolean }> {
    await this.ensureAccounting();
    const outcome = await this.ctx.storage.transaction(async () => {
      const hadUpload = !!(await this.ctx.storage.get<MultipartState>('upload:' + itemId));
      const hadPending = !!(await this.ctx.storage.get<ItemMeta>('pending:' + itemId));
      if (!hadUpload && !hadPending) return { hadLease: false as const, nextBytes: null as number | null, holdQuota: false };
      // A direct R2 object can still commit after its body finished streaming.
      // Once that write has started, abort cannot prove object ownership is
      // clean synchronously; keep the central lease until the in-flight writer
      // deletes/proves the object away or the lease-expiry sweeper reconciles it.
      const holdQuota = hadPending && !!(await this.ctx.storage.get('upload-started:' + itemId));

      let bytes = 0;
      if (hadPending) {
        let cursor: string | undefined;
        for (;;) {
          const chunks = await this.ctx.storage.list({ prefix: `fchunk:${itemId}:`, limit: 16, startAfter: cursor });
          if (chunks.size === 0) break;
          const keys: string[] = [];
          for (const [key, value] of chunks) {
            cursor = key;
            keys.push(key);
            bytes += storedBytes(value)?.byteLength ?? 0;
          }
          await this.ctx.storage.delete(keys);
          if (chunks.size < 16) break;
        }
      }

      await this.ctx.storage.delete('upload:' + itemId);
      await this.ctx.storage.delete('pending:' + itemId);
      await this.ctx.storage.delete('upload-started:' + itemId);
      const count = (await this.ctx.storage.get<number>('acct:items')) ?? 0;
      await this.ctx.storage.put('acct:items', Math.max(0, count - 1));
      if (bytes > 0) {
        const used = (await this.ctx.storage.get<number>('acct:filebytes')) ?? 0;
        const nextBytes = Math.max(0, used - bytes);
        await this.ctx.storage.put('acct:filebytes', nextBytes);
        return { hadLease: true as const, nextBytes, holdQuota };
      }
      return { hadLease: true as const, nextBytes: null as number | null, holdQuota };
    });
    if (this.space && outcome.nextBytes !== null) this.space.filebytes = outcome.nextBytes;
    if (outcome.hadLease && !outcome.holdQuota && this.space) await this.releaseQuotaLease(this.space.spaceId, itemId);
    return outcome;
  }

  /** Best-effort partial-upload hygiene, awaited before the error leaves the
   *  DO. The amount removed is what matters to the counter — not the amount
   *  the uploader hoped one day to write. */
  private async cleanPartialFileChunks(itemId: string): Promise<void> {
    try {
      const removed = await this.deleteFileChunks(itemId);
      if (removed > 0) await this.creditQuotaBytes(itemId, removed);
    } catch (e) {
      log('partial file chunk cleanup failed', itemId, e instanceof Error ? e.message : e);
    }
  }

  /** Write one chunk and its byte cost in the same storage transaction. The
   *  cap check lives inside that transaction, so two uploads streaming at once
   *  cannot both observe the same headroom and overshoot it; either the chunk
   *  and counter exist together or neither does. */
  private async putFileChunkWithAccounting(key: string, bytes: ArrayBuffer, itemId: string): Promise<void> {
    await this.ensureAccounting();
    // A resumed direct upload can overwrite a chunk left by an interrupted
    // first attempt. Reserve only the replacement delta observed before the
    // write; the transaction then re-reads the same key and rejects if a
    // concurrent writer needed more aggregate bytes than were reserved.
    const priorBefore = storedBytes(await this.ctx.storage.get(key));
    const estimatedDelta = bytes.byteLength - (priorBefore?.byteLength ?? 0);
    let chargedBytes = 0;
    if (estimatedDelta > 0) {
      const quota = await this.chargeQuotaBytes(itemId, estimatedDelta);
      if (quota !== 'ok') {
        throw new DirectUploadError(
          quota === 'bytes' ? 'quota' : 'unavailable',
          quota === 'bytes'
            ? 'Temporary space storage is at its safety limit right now. Try a smaller item, remove something, or try again later.'
            : 'Storage accounting is unavailable right now. Try again.',
        );
      }
      chargedBytes = estimatedDelta;
    }
    const outcome = await this.ctx.storage.transaction(async () => {
      const stored = await this.ctx.storage.get<SpaceState>('space');
      // The pending row is the upload's lease. Without this check an abort
      // racing an in-flight stream could delete the row while later chunks
      // continued to land as counted orphans until expiry.
      if (!stored || !(await this.ctx.storage.get<ItemMeta>('pending:' + itemId))) {
        return { ok: false as const, reason: 'gone' as const, nextBytes: 0, delta: 0 };
      }
      const filebytes = (await this.ctx.storage.get<number>('acct:filebytes')) ?? 0;
      const textbytes = (await this.ctx.storage.get<number>('acct:textbytes')) ?? 0;
      const prior = storedBytes(await this.ctx.storage.get(key));
      const delta = bytes.byteLength - (prior?.byteLength ?? 0);
      if (delta > chargedBytes) {
        return { ok: false as const, reason: 'race' as const, nextBytes: filebytes, delta };
      }
      if (filebytes + textbytes + delta > SPACE_CONTENT_BYTES_MAX) {
        return { ok: false as const, reason: 'cap' as const, nextBytes: filebytes, delta };
      }
      await this.ctx.storage.put(key, bytes);
      const nextBytes = Math.max(0, filebytes + delta);
      await this.ctx.storage.put('acct:filebytes', nextBytes);
      return { ok: true as const, reason: 'stored' as const, nextBytes, delta };
    }).catch(async (error) => {
      // Transaction failure is ambiguous until the key is re-read. Because a
      // positive reservation only happens when the replacement is longer than
      // the prior chunk, the new length is proof the bytes really committed;
      // any other state means no replacement byte was retained and the charge
      // can be returned without making stored bytes invisible.
      if (chargedBytes > 0) {
        try {
          const after = storedBytes(await this.ctx.storage.get(key));
          if (after?.byteLength !== bytes.byteLength) await this.creditQuotaBytes(itemId, chargedBytes);
        } catch { /* keep the conservative charge when even reconciliation is unavailable */ }
      }
      throw error;
    });
    if (!outcome.ok) {
      if (chargedBytes > 0) await this.creditQuotaBytes(itemId, chargedBytes);
      throw new DirectUploadError(
        outcome.reason === 'cap' ? 'cap' : outcome.reason === 'race' ? 'conflict' : 'size',
        outcome.reason === 'cap'
          ? this.contentFullError()
          : outcome.reason === 'race'
            ? 'That upload changed while it was being written. Try again.'
            : 'This space is no longer available.',
      );
    }
    const unused = chargedBytes - Math.max(0, outcome.delta);
    if (unused > 0) await this.creditQuotaBytes(itemId, unused);
    if (this.space) this.space.filebytes = outcome.nextBytes;
  }

  /** Stream one direct upload into 1 MiB DO-storage chunks. The body is read
   *  slice-by-slice and each slice is written before the next read: at no point
   *  does the Worker materialize the file. Memory cost is one assembly chunk
   *  plus the runtime's own network buffering, whether the file is 1 MiB or 90. */
  private async storeDirectInDo(request: Request, meta: ItemMeta): Promise<{ bytes: number; chunks: number; digest: string }> {
    if (!request.body) throw new DirectUploadError('size', 'Empty upload.');
    const reader = request.body.getReader();
    const assembly = new Uint8Array(SPACE_CHUNK_BYTES);
    const hasher = new Sha256Stream();
    let fill = 0;
    let chunkIndex = 0;
    let total = 0;

    const flush = async (): Promise<void> => {
      if (fill === 0) return;
      // A fresh, dedicated buffer: never retain or mutate memory owned by the
      // request stream, and never store a 1 MiB backing buffer for a short tail.
      const out = assembly.slice(0, fill).buffer;
      await this.putFileChunkWithAccounting(`fchunk:${meta.id}:${chunkIndex}`, out, meta.id);
      chunkIndex += 1;
      fill = 0;
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        let offset = 0;
        while (offset < value.byteLength) {
          if (total >= meta.size) {
            throw new DirectUploadError('size', 'More bytes arrived than the file size declared at the start. Start the upload again.');
          }
          // Exact quota enforcement happens when each finished chunk is
          // transactionally written. This local allowance merely caps the
          // one in-flight assembly buffer; it is not the authority.
          const capRemaining = SPACE_CHUNK_BYTES - fill;
          const take = Math.min(
            value.byteLength - offset,
            SPACE_CHUNK_BYTES - fill,
            meta.size - total,
            capRemaining,
          );
          const slice = value.subarray(offset, offset + take);
          assembly.set(slice, fill);
          hasher.update(slice);
          fill += take;
          total += take;
          offset += take;
          if (fill === SPACE_CHUNK_BYTES) await flush();
        }
      }
      if (total !== meta.size) {
        throw new DirectUploadError('size', "The file didn't upload completely. Try again.");
      }
      await flush(); // the short final chunk, if any
      const digest = hexOf(hasher.final());
      if (meta.sha256 && digest !== meta.sha256) {
        throw new DirectUploadError('integrity', "The uploaded bytes didn't match their integrity check. Try again.");
      }
      return { bytes: total, chunks: chunkIndex, digest };
    } catch (e) {
      try { await reader.cancel(); } catch { /* the network side is already gone */ }
      const twinActive = (this.directUploadsInFlight.get(meta.id) ?? 0) > 1;
      const published = !!(await this.ctx.storage.get<ItemMeta>('item:' + meta.id));
      if (!twinActive && !published) await this.cleanPartialFileChunks(meta.id);
      throw e;
    } finally {
      try { reader.releaseLock(); } catch { /* already released */ }
    }
  }

  /** Meter an R2 upload in bounded slices. A slice is charged before it is
   *  allowed into the bucket stream; the object is never publishable when the
   *  quota lane runs out midway, so uncharged bytes cannot become retained
   *  storage. One 1 MiB assembly buffer is the memory ceiling regardless of
   *  the declared object size. */
  private quotaMeteredStream(
    body: ReadableStream<Uint8Array>,
    maxBytes: number,
    itemId: string,
  ): { stream: ReadableStream<Uint8Array>; chargedBytes: () => number } {
    const chargeQuotaBytes = this.chargeQuotaBytes.bind(this);
    const reader = body.getReader();
    const assembly = new Uint8Array(SPACE_CHUNK_BYTES);
    let current: Uint8Array | null = null;
    let offset = 0;
    let fill = 0;
    let seen = 0;
    let eof = false;
    let released = false;
    let charged = 0;
    const release = () => {
      if (released) return;
      released = true;
      try { reader.releaseLock(); } catch { /* a read/cancel transition already released it */ }
    };
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          while (fill < SPACE_CHUNK_BYTES && !eof) {
            if (!current) {
              const next = await reader.read();
              if (next.done) {
                eof = true;
                break;
              }
              if (!next.value || next.value.byteLength === 0) continue;
              current = next.value;
              offset = 0;
            }
            while (current && offset < current.byteLength && fill < SPACE_CHUNK_BYTES) {
              if (seen >= maxBytes) throw new ByteLimitExceededError(maxBytes);
              const take = Math.min(
                current.byteLength - offset,
                maxBytes - seen,
                SPACE_CHUNK_BYTES - fill,
              );
              assembly.set(current.subarray(offset, offset + take), fill);
              fill += take;
              seen += take;
              offset += take;
            }
            if (current && offset >= current.byteLength) current = null;
          }
          if (fill === 0 && eof) {
            release();
            controller.close();
            return;
          }
          if (fill === 0) return;
          const out = assembly.slice(0, fill);
          fill = 0;
          const quota = await chargeQuotaBytes(itemId, out.byteLength);
          if (quota !== 'ok') {
            throw new DirectUploadError(
              quota === 'bytes' ? 'quota' : 'unavailable',
              quota === 'bytes'
                ? 'Temporary space storage is at its safety limit right now. Try a smaller item, remove something, or try again later.'
                : 'Storage accounting is unavailable right now. Try again.',
            );
          }
          charged += out.byteLength;
          controller.enqueue(out);
          if (eof) release();
        } catch (error) {
          try { await reader.cancel(error); } catch { /* the network side is already gone */ }
          release();
          controller.error(error);
        }
      },
      async cancel(reason) {
        try { await reader.cancel(reason); } catch { /* already closed */ }
        release();
      },
    });
    return { stream, chargedBytes: () => charged };
  }

  /** Small-file path wrapper. Overlapping DO retries share deterministic
   *  chunk keys, so keep a live twin count for the whole streaming+publication
   *  boundary; failure cleanup uses it to avoid deleting chunks a twin still
   *  owns. R2 objects use the object-key winner logic instead. */
  private async handleDirectUpload(request: Request, participantId: string): Promise<Response> {
    const itemId = new URL(request.url).searchParams.get('itemId') || '';
    const meta = await this.ctx.storage.get<ItemMeta>('pending:' + itemId);
    const useDo = !!meta && (meta.storage === 'do' || (!meta.storage && !this.env.SPACE_BUCKET));
    if (useDo) this.directUploadsInFlight.set(itemId, (this.directUploadsInFlight.get(itemId) ?? 0) + 1);
    try {
      return await this.handleDirectUploadInner(request, participantId);
    } finally {
      if (useDo) {
        const count = this.directUploadsInFlight.get(itemId) ?? 0;
        if (count <= 1) this.directUploadsInFlight.delete(itemId);
        else this.directUploadsInFlight.set(itemId, count - 1);
      }
    }
  }

  /** Small-file path: one streaming request body. With R2 it streams into the
   *  bucket; without one it streams into bounded DO chunks instead of failing. */
  private async handleDirectUploadInner(request: Request, participantId: string): Promise<Response> {
    const itemId = new URL(request.url).searchParams.get('itemId') || '';
    const meta = await this.ctx.storage.get<ItemMeta>('pending:' + itemId);
    if (!meta) return json({ error: 'Unknown upload.' }, 404);
    if (meta.addedBy !== participantId) return json({ error: 'Unauthorized' }, 401);
    if (meta.size > DIRECT_UPLOAD_MAX) return json({ error: 'Use a multipart upload for this size.' }, 400);
    if (!request.body) return json({ error: 'Empty upload.' }, 400);
    await this.ensureAccounting();

    // Rows staged before the storage marker existed can still complete through
    // the fallback when no bucket is bound; explicit R2 rows stay R2 rows.
    const useDo = meta.storage === 'do' || (!meta.storage && !this.env.SPACE_BUCKET);
    if (useDo) {
      try {
        const stored = await this.storeDirectInDo(request, meta);
        meta.storage = 'do';
        meta.chunks = stored.chunks;
        meta.bytes = stored.bytes;
      } catch (e) {
        if (e instanceof DirectUploadError) {
          return json({ error: e.message }, e.kind === 'cap' || e.kind === 'quota' ? 413 : e.kind === 'conflict' ? 409 : e.kind === 'unavailable' ? 503 : e.kind === 'size' ? 400 : 502);
        }
        log('DO direct upload failed', itemId, e instanceof Error ? e.message : e);
        return json({ error: "Couldn't store that file. Try again." }, 502);
      }
    } else {
      if (!this.env.SPACE_BUCKET || !meta.r2Key) return json({ error: 'Storage is not configured.' }, 503);
      // Mark the atomic R2 write as started before any byte can commit. The
      // mark and abort's lease close serialize in DO storage, so abort can
      // tell whether it must retain the central lease for post-commit cleanup.
      const started = await this.ctx.storage.transaction(async () => {
        if (!(await this.ctx.storage.get<ItemMeta>('pending:' + itemId))) return false;
        await this.ctx.storage.put('upload-started:' + itemId, true);
        return true;
      });
      if (!started) {
        const winner = await this.ctx.storage.get<ItemMeta>('item:' + itemId);
        if (winner) return json({ item: winner });
        return json({ error: 'Unknown upload.' }, 404);
      }
      const metered = this.quotaMeteredStream(request.body, meta.size, itemId);
      try {
        await this.env.SPACE_BUCKET.put(meta.r2Key, metered.stream, {
          httpMetadata: { contentType: meta.mime },
          sha256: meta.sha256 ? hexToBytes(meta.sha256) : undefined,
        });
      } catch (e) {
        // Errors raised by the metered input itself happen before a complete
        // object can be committed. Other storage/network failures are ambiguous:
        // the object may exist even though the response failed, so only credit
        // after a head proves there is no retained object. When even that proof
        // is unavailable, keep the conservative charge.
        const inputFailedBeforeCommit = e instanceof ByteLimitExceededError || e instanceof DirectUploadError;
        let objectProvenAbsent = false;
        if (!inputFailedBeforeCommit) {
          try {
            objectProvenAbsent = !(await this.env.SPACE_BUCKET.head(meta.r2Key));
          } catch { /* ambiguity stays charged */ }
        }
        if (inputFailedBeforeCommit || objectProvenAbsent) await this.creditQuotaBytes(itemId, metered.chargedBytes());
        if (e instanceof DirectUploadError && e.kind === 'quota') return json({ error: e.message }, 413);
        if (e instanceof DirectUploadError && e.kind === 'unavailable') return json({ error: e.message }, 503);
        log('direct upload failed', itemId, e instanceof Error ? e.message : e);
        return json({ error: "Couldn't store that file. Try again." }, 502);
      }
      // Size is authoritative even when the client did not supply a hash:
      // otherwise a tiny declared size could hide a much larger object behind
      // the item metadata. The optional sha256 passed to put() remains the
      // integrity check; this head confirms the stored object length either way.
      const head = await this.env.SPACE_BUCKET.head(meta.r2Key);
      if (!head || head.size !== meta.size) {
        await this.env.SPACE_BUCKET.delete(meta.r2Key);
        await this.creditQuotaBytes(itemId, metered.chargedBytes());
        return json({ error: "The file didn't upload completely. Try again." }, 502);
      }
      meta.storage = 'r2';
    }

    const published = await this.ctx.storage.transaction(async () => {
      if (!(await this.ctx.storage.get<ItemMeta>('pending:' + itemId))) return null;
      const seq = ((await this.ctx.storage.get<number>('acct:itemseq')) ?? 0) + 1;
      meta.seq = seq;
      meta.state = 'READY';
      await this.ctx.storage.put('item:' + itemId, meta);
      await this.ctx.storage.delete('pending:' + itemId);
      await this.ctx.storage.delete('upload-started:' + itemId);
      await this.ctx.storage.put('acct:itemseq', seq);
      return seq;
    });
    if (published === null) {
      // Another overlapping retry may have won publication while this request
      // was streaming. Both requests target the same object/chunk keys, so the
      // loser must treat that item as the successful outcome rather than
      // deleting the bytes from underneath the winner.
      const winner = await this.ctx.storage.get<ItemMeta>('item:' + itemId);
      if (winner) return json({ item: winner });
      await this.cleanPartialFileChunks(itemId);
      let objectProvenGone = true;
      if (!useDo && this.env.SPACE_BUCKET && meta.r2Key) {
        // An abort/close may have removed the pending lease while the object
        // stream was still in flight. The object cannot become an item now,
        // so do not leave it billed as an orphan. Only a successful delete is
        // proof that the central lease can close before terminal cleanup.
        try { await this.env.SPACE_BUCKET.delete(meta.r2Key); }
        catch { objectProvenGone = false; /* expiry cleanup is the backstop */ }
      }
      if (objectProvenGone && this.space) await this.releaseQuotaLease(this.space.spaceId, itemId);
      return json({ error: 'Unknown upload.' }, 404);
    }
    if (this.space) this.space.itemSeq = published;
    this.broadcast('item_added', { item: meta });
    log('direct upload complete', meta.size, meta.storage === 'do' ? 'do-chunks' : 'r2');
    return json({ item: meta });
  }

  /** One multipart part. Streams to R2 — never buffered whole. */
  private async handlePartUpload(request: Request, participantId: string): Promise<Response> {
    if (!this.env.SPACE_BUCKET) return json({ error: 'Storage is not configured.' }, 503);
    const url = new URL(request.url);
    const itemId = url.searchParams.get('itemId') || '';
    const partNumber = Number(url.searchParams.get('partNumber'));
    const state = await this.ctx.storage.get<MultipartState>('upload:' + itemId);
    if (!state) return json({ error: 'Unknown upload.' }, 404);
    if (state.addedBy !== participantId) return json({ error: 'Unauthorized' }, 401);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
      return json({ error: 'Bad part number.' }, 400);
    }
    if (!request.body) return json({ error: 'Empty part.' }, 400);
    const partCount = Math.ceil(state.size / state.partSize);
    if (partNumber > partCount) return json({ error: 'Bad part number.' }, 400);
    // The declared object layout is the streaming authority: even the final
    // part may carry no more bytes than its reserved slice. Without this a
    // chunked client could hide large unfinished multipart payloads behind a
    // tiny declared file until expiry cleanup happened to notice them.
    const partStart = (partNumber - 1) * state.partSize;
    const partBytes = Math.min(state.partSize, state.size - partStart);
    const key = `spaces/${(await this.loadSpace())!.spaceId}/${itemId}/object`;
    const upload = this.env.SPACE_BUCKET.resumeMultipartUpload(key, state.uploadId);
    const metered = this.quotaMeteredStream(request.body, partBytes, itemId);
    let part: { etag: string };
    try {
      part = await upload.uploadPart(partNumber, metered.stream);
    } catch (e) {
      // Only errors raised by the metered input are proof the part could not
      // have committed: the stream failed before the complete replacement was
      // accepted. A storage/network error can instead be post-commit ambiguity,
      // and R2 exposes no per-part head here, so that uncertainty stays charged.
      if (e instanceof ByteLimitExceededError || e instanceof DirectUploadError) {
        await this.creditQuotaBytes(itemId, metered.chargedBytes());
      }
      if (e instanceof DirectUploadError && e.kind === 'quota') return json({ error: e.message }, 413);
      if (e instanceof DirectUploadError && e.kind === 'unavailable') return json({ error: e.message }, 503);
      log('part upload failed', itemId, partNumber, e instanceof Error ? e.message : e);
      return json({ error: "That part didn't upload. Retry it." }, 502);
    }

    const newPartBytes = metered.chargedBytes();
    // uploadPart is outside DO storage. If abort/expire removed the upload
    // lease while the part was in flight, re-writing the row here would
    // resurrect it after its item-count reservation had been released. Read
    // the current row inside the transaction as well: concurrent retries are
    // atomic replacements, and only that serialization point knows how many
    // bytes the superseded record accounted for. Once uploadPart has succeeded
    // the new bytes are retained regardless of a bookkeeping failure here, so
    // this catch must not credit them away.
    let recorded: { leased: boolean; priorPartBytes: number; uploadedParts: number };
    try {
      recorded = await this.ctx.storage.transaction(async () => {
        const current = await this.ctx.storage.get<MultipartState>('upload:' + itemId);
        if (!current) return { leased: false, priorPartBytes: 0, uploadedParts: 0 };
        const priorPartBytes = current.partBytes?.[partNumber] ?? 0;
        current.parts[partNumber] = part.etag;
        if (!current.partBytes) current.partBytes = {};
        current.partBytes[partNumber] = newPartBytes;
        // Lease liveness: a part landing is upload activity, so the lease's
        // timestamp moves with it. The sweeper only reclaims leases that
        // have been silent — an upload making progress is never swept.
        current.createdAt = this.nowMs();
        await this.ctx.storage.put('upload:' + itemId, current);
        return { leased: true, priorPartBytes, uploadedParts: Object.keys(current.parts).length };
      });
    } catch (e) {
      log('part bookkeeping failed after bytes were stored', itemId, partNumber, e instanceof Error ? e.message : e);
      return json({ error: "That part didn't finish saving. Retry it." }, 502);
    }
    if (!recorded.leased) return json({ error: 'Unknown upload.' }, 404);
    // A retry atomically replaces the previous part. The fresh stream charged
    // its own measured bytes above, so return only the superseded part's bytes
    // after the replacement record is durable.
    if (recorded.priorPartBytes > 0) await this.creditQuotaBytes(itemId, recorded.priorPartBytes);
    return json({ partNumber, etag: part.etag, uploadedParts: recorded.uploadedParts });
  }

  private async handleFileComplete(request: Request, participantId: string, now: number): Promise<Response> {
    if (!this.env.SPACE_BUCKET) return json({ error: 'Storage is not configured.' }, 503);
    const parsed = await readJsonCapped<{ itemId?: unknown; parts?: unknown }>(request, 1024 * 1024);
    if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'That request is too large.' : 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const body = parsed.value;
    const itemId = typeof body.itemId === 'string' ? body.itemId : '';
    const state = await this.ctx.storage.get<MultipartState>('upload:' + itemId);
    if (!state) {
      // Completion is naturally retried by upload clients. Once the first
      // completion has published, later duplicates are idempotent success —
      // not a reason to delete or invalidate the shared object key.
      const winner = await this.ctx.storage.get<ItemMeta>('item:' + itemId);
      if (winner && winner.addedBy === participantId) return json({ item: winner });
      if (winner) return json({ error: 'Unauthorized' }, 401);
      return json({ error: 'Unknown upload.' }, 404);
    }
    if (state.addedBy !== participantId) return json({ error: 'Unauthorized' }, 401);
    const key = `spaces/${(await this.loadSpace())!.spaceId}/${itemId}/object`;
    const upload = this.env.SPACE_BUCKET.resumeMultipartUpload(key, state.uploadId);
    // Authoritative parts come from OUR records. A client completion that
    // doesn't match the recorded part numbers is a replay/fabrication.
    const ourParts = Object.entries(state.parts)
      .map(([n, etag]) => ({ partNumber: Number(n), etag }))
      .sort((a, b) => a.partNumber - b.partNumber);
    const clientParts = Array.isArray(body.parts)
      ? (body.parts as unknown[]).map(p => Number((p as { partNumber?: unknown })?.partNumber)).filter(Number.isInteger)
      : [];
    const expectedCount = Math.ceil(state.size / state.partSize);
    const numbersMatch = ourParts.length === clientParts.length
      && ourParts.every((p, i) => p.partNumber === clientParts[i]);
    if (!numbersMatch || ourParts.length !== expectedCount) {
      return json({ error: 'Not all parts finished uploading yet.' }, 409);
    }
    try {
      const completed = await upload.complete(ourParts.map(p => ({ partNumber: p.partNumber, etag: p.etag })));
      if (completed.size !== state.size) {
        await upload.abort().catch(() => undefined);
        // complete() has already created an object at this point; aborting the
        // multipart session does not remove that object. Delete it before
        // releasing the lease. If the delete itself fails, keep the lease row
        // as the discoverable ownership record that terminal cleanup can use.
        let objectDeleted = false;
        try {
          await this.env.SPACE_BUCKET.delete(key);
          objectDeleted = true;
        } catch (e) {
          log('multipart size-mismatch object delete failed; lease retained', itemId, e instanceof Error ? e.message : e);
        }
        if (objectDeleted) {
          // The upload lease is being discarded rather than published. Remove
          // it and release its item reservation in one transaction; if a
          // concurrent abort already did so, this path must not release twice.
          await this.ctx.storage.transaction(async () => {
            if (!(await this.ctx.storage.get<MultipartState>('upload:' + itemId))) return;
            await this.ctx.storage.delete('upload:' + itemId);
            const count = (await this.ctx.storage.get<number>('acct:items')) ?? 0;
            await this.ctx.storage.put('acct:items', Math.max(0, count - 1));
          });
          const space = await this.loadSpace();
          if (space) await this.releaseQuotaLease(space.spaceId, itemId);
        }
        return json({ error: "The file didn't upload completely. Try again." }, 502);
      }
      const member = (await this.loadSpace())!.members[participantId];
      await this.ensureAccounting();
      const meta: ItemMeta = {
        id: itemId, seq: 0, kind: 'file', name: state.name, mime: state.mime,
        size: state.size, createdAt: now, addedBy: participantId,
        addedByName: member?.name || 'A device', r2Key: key, storage: 'r2' as const,
        sha256: state.sha256, state: 'READY',
      };
      const published = await this.ctx.storage.transaction(async () => {
        if (!(await this.ctx.storage.get<MultipartState>('upload:' + itemId))) return 0;
        const assigned = ((await this.ctx.storage.get<number>('acct:itemseq')) ?? 0) + 1;
        meta.seq = assigned;
        await this.ctx.storage.put('item:' + itemId, meta);
        await this.ctx.storage.delete('upload:' + itemId);
        await this.ctx.storage.put('acct:itemseq', assigned);
        return assigned;
      });
      if (!published) {
        // A duplicate completion retry can win while this one was inside R2.
        // The object key is shared, so the loser must not delete the published
        // winner's object merely because its own lease row disappeared first.
        const winner = await this.ctx.storage.get<ItemMeta>('item:' + itemId);
        if (winner) return json({ item: winner });
        try { await this.env.SPACE_BUCKET.delete(key); } catch { /* expiry cleanup retries by prefix ownership metadata elsewhere */ }
        return json({ error: 'Unknown upload.' }, 404);
      }
      if (this.space) this.space.itemSeq = published;
      this.broadcast('item_added', { item: meta });
      log('multipart complete', meta.size, ourParts.length, 'parts');
      return json({ item: meta });
    } catch (e) {
      log('multipart complete failed', itemId, e instanceof Error ? e.message : e);
      return json({ error: "Couldn't finish the upload. Retry the missing parts." }, 502);
    }
  }

  /** The creator acts through the manage key in v1 spaces and through their
   *  device identity in v2 — either way this is the one override that lets
   *  them reclaim slots from leases they do not own. */
  private async isCreatorRequest(request: Request, participantId: string): Promise<boolean> {
    if (!this.space) return false;
    if (this.space.credentialV === SPACE_CREDENTIAL_V2) return participantId === this.space.creatorId;
    return this.isManageCred(await sha256Hex(bearerOf(request)));
  }

  /** In-flight leases are invisible in the item list by design — they are
   *  not content yet. But invisibility must not mean ungovernable: the
   *  creator can always see what is squatting in their space, metadata only. */
  private async handleListLeases(request: Request, participantId: string): Promise<Response> {
    if (!(await this.isCreatorRequest(request, participantId))) {
      return json({ error: 'Only the space creator can list unfinished uploads.' }, 403);
    }
    const leases: { itemId: string; name: string; size: number; addedByName: string; createdAt: number; kind: 'direct' | 'multipart' }[] = [];
    for (const prefix of ['pending:', 'upload:'] as const) {
      let cursor: string | undefined;
      for (;;) {
        const rows = await this.ctx.storage.list<{ size?: number; name?: string; addedByName?: string; createdAt?: number }>({ prefix, limit: 100, startAfter: cursor });
        if (rows.size === 0) break;
        for (const [key, row] of rows) {
          cursor = key;
          if (!row) continue;
          leases.push({
            itemId: key.slice(prefix.length),
            name: typeof row.name === 'string' ? row.name : 'file',
            size: Number(row.size) || 0,
            addedByName: typeof row.addedByName === 'string' ? row.addedByName : 'A device',
            createdAt: Number(row.createdAt) || 0,
            kind: prefix === 'upload:' ? 'multipart' : 'direct',
          });
        }
        if (rows.size < 100) break;
      }
    }
    leases.sort((a, b) => a.createdAt - b.createdAt);
    return json({ leases });
  }

  private async handleFileAbort(request: Request, participantId: string): Promise<Response> {
    const itemId = new URL(request.url).searchParams.get('itemId') || '';
    const state = await this.ctx.storage.get<MultipartState>('upload:' + itemId);
    const pending = await this.ctx.storage.get<ItemMeta>('pending:' + itemId);
    const owner = state?.addedBy ?? pending?.addedBy;
    if (!owner || (owner !== participantId && !(await this.isCreatorRequest(request, participantId)))) {
      return json({ error: 'Unknown upload.' }, 404);
    }
    if (state && this.env.SPACE_BUCKET) {
      try {
        const key = `spaces/${(await this.loadSpace())!.spaceId}/${itemId}/object`;
        await this.env.SPACE_BUCKET.resumeMultipartUpload(key, state.uploadId).abort();
      } catch (e) {
        // Only a genuinely absent multipart session is already clean. A
        // transient abort failure may leave uploaded parts billable, so the
        // local lease row and central quota lease must survive for a retry.
        const message = e instanceof Error ? e.message : String(e);
        if (!/nosuchupload|not found|does not exist|no such upload/i.test(message)) {
          log('multipart abort failed; lease retained', itemId, message);
          return json({ error: "Couldn't cancel that upload. Try again." }, 502);
        }
      }
    }
    // A direct DO upload can also be cancelled. Close the lease and delete
    // already streamed chunks in one transaction: afterwards a late chunk
    // write fails its lease check instead of landing behind the cleanup pass.
    await this.closeUploadLease(itemId);
    return json({ ok: true });
  }

  /** Upload-state probe for the resume flow: which parts of this item's
   *  multipart upload already reached the server? Only the uploader (or the
   *  creator) may read it — a random id probe returns 404. */
  private async handleFileStatus(url: URL, participantId: string): Promise<Response> {
    const itemId = url.searchParams.get('itemId') || '';
    const state = await this.ctx.storage.get<MultipartState>('upload:' + itemId);
    if (state) {
      if (state.addedBy !== participantId) return json({ error: 'Unauthorized' }, 401);
      return json({
        itemId, mode: 'multipart' as const, state: 'UPLOADING',
        partSize: state.partSize,
        uploadedParts: Object.keys(state.parts).map(Number).sort((a, b) => a - b),
      });
    }
    const pending = await this.ctx.storage.get<ItemMeta>('pending:' + itemId);
    if (pending) {
      if (pending.addedBy !== participantId) return json({ error: 'Unauthorized' }, 401);
      return json({ itemId, mode: 'direct' as const, state: 'UPLOADING' });
    }
    return json({ error: 'Unknown upload.' }, 404);
  }

  /** Downloads stream straight from the backing store. Authorization is
   *  per-request — a download can never outlive the space, because every
   *  request is re-checked against the live expiry. DO-backed files stream one
   *  chunk at a time; they are never reassembled in Worker memory. */
  private async handleDownload(path: string, now: number): Promise<Response> {
    if (!this.space || this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) {
      return json({ error: 'Gone', closed: true }, 410);
    }
    const itemId = path.split('/')[2];
    const item = await this.ctx.storage.get<ItemMeta>('item:' + itemId);
    if (!item || item.kind !== 'file') return json({ error: 'Not found' }, 404);

    const safeName = (item.name || 'file').replace(/["\\\r\n]/g, '');
    const headers = {
      'content-type': item.mime,
      'content-length': String(item.size),
      // Always download-only: uploaded content is never executed on our origin.
      'content-disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(item.name || 'file')}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    };

    if (item.storage === 'do') {
      const chunkCount = item.chunks ?? Math.ceil(item.size / SPACE_CHUNK_BYTES);
      const storage = this.ctx.storage;
      // Probe the first chunk before committing to a 200: a stream cannot turn
      // into a 404 after headers have left. Later chunks are validated as they
      // are pulled; because every chunk write is transactionally tied to the
      // upload, a missing later key means corruption rather than an incomplete
      // upload, and the stream fails instead of silently truncating the file.
      const first = storedBytes(await storage.get(`fchunk:${itemId}:0`));
      const firstExpected = Math.min(SPACE_CHUNK_BYTES, item.size);
      if (!first || first.byteLength !== firstExpected) return json({ error: 'Not found' }, 404);
      let next = 0;
      let firstPending = true;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (next >= chunkCount) {
            controller.close();
            return;
          }
          const bytes = firstPending ? first : storedBytes(await storage.get(`fchunk:${itemId}:${next}`));
          const expected = Math.min(SPACE_CHUNK_BYTES, item.size - next * SPACE_CHUNK_BYTES);
          if (!bytes || bytes.byteLength !== expected) {
            controller.error(new Error('stored file chunk is missing or corrupt'));
            return;
          }
          firstPending = false;
          controller.enqueue(bytes);
          next += 1;
        },
      });
      return new Response(body, { headers });
    }

    if (!item.r2Key || !this.env.SPACE_BUCKET) return json({ error: 'Not found' }, 404);
    const obj = await this.env.SPACE_BUCKET.get(item.r2Key);
    if (!obj) return json({ error: 'Not found' }, 404);
    return new Response(obj.body, { headers });
  }

  private async handleDelete(path: string, request: Request, participantId: string): Promise<Response> {
    const itemId = path.split('/')[2];
    const item = await this.ctx.storage.get<ItemMeta>('item:' + itemId);
    if (!item) return json({ error: 'Not found' }, 404);
    const isCreator = this.space?.credentialV === SPACE_CREDENTIAL_V2
      ? participantId === this.space.creatorId
      : this.isManageCred(await sha256Hex(bearerOf(request)));
    if (item.addedBy !== participantId && !isCreator) {
      return json({ error: "Only the device that added this — or the space's creator — can remove it." }, 403);
    }
    if (!(await this.deleteItem(item))) {
      return json({ error: "Couldn't remove that yet. Try again." }, 502);
    }
    this.broadcast('item_deleted', { itemId });
    return json({ ok: true });
  }

  private async deleteItem(item: ItemMeta): Promise<boolean> {
    // R2 bytes are outside DO storage and cannot join the DO transaction. The
    // object delete is therefore done first and metadata is kept for a retry
    // if it fails. DO-native chunks are different: their deletion, byte
    // reversal, item-row delete, and item-count reversal must be atomic, with
    // the item row as the one-time guard. A double-clicked delete can then
    // never release the same counted bytes twice.
    if (item.storage !== 'do' && item.r2Key) {
      if (!this.env.SPACE_BUCKET) {
        log('item delete kept metadata: storage is not configured', item.id);
        return false;
      }
      try {
        await this.env.SPACE_BUCKET.delete(item.r2Key);
      } catch (e) {
        // cleanup phase retries: keep the metadata so a retry here, or the
        // expiry cleanup pass later, can still find the object bytes by
        // following item.r2Key.
        log('item delete failed; metadata kept for retry', item.id, e instanceof Error ? e.message : e);
        return false;
      }
    }
    await this.ensureAccounting();
    const outcome = await this.ctx.storage.transaction(async () => {
      const current = await this.ctx.storage.get<ItemMeta>('item:' + item.id);
      if (!current) return false;

      let fileReversal = 0;
      if (current.storage === 'do') {
        let chunkCursor: string | undefined;
        for (;;) {
          const chunks = await this.ctx.storage.list({ prefix: `fchunk:${current.id}:`, limit: 16, startAfter: chunkCursor });
          if (chunks.size === 0) break;
          const keys = [...chunks.keys()];
          chunkCursor = keys[keys.length - 1];
          await this.ctx.storage.delete(keys);
          if (chunks.size < 16) break;
        }
        // Accounting follows the bytes counted when the upload was accepted,
        // not merely the keys still readable now; because the item row is the
        // transaction guard, that full reversal still happens exactly once.
        fileReversal = current.bytes ?? current.size;
      }

      await this.ctx.storage.delete('item:' + current.id);
      const count = (await this.ctx.storage.get<number>('acct:items')) ?? 0;
      await this.ctx.storage.put('acct:items', Math.max(0, count - 1));
      const textBytes = (current.kind === 'text' || current.kind === 'link') && typeof current.text === 'string'
        ? utf8ByteLength(current.text)
        : 0;
      if (textBytes > 0) {
        const used = (await this.ctx.storage.get<number>('acct:textbytes')) ?? 0;
        await this.ctx.storage.put('acct:textbytes', Math.max(0, used - textBytes));
      }
      if (fileReversal > 0) {
        const used = (await this.ctx.storage.get<number>('acct:filebytes')) ?? 0;
        const nextBytes = Math.max(0, used - fileReversal);
        await this.ctx.storage.put('acct:filebytes', nextBytes);
        return { deleted: true as const, nextBytes };
      }
      return { deleted: true as const, nextBytes: null as number | null };
    });
    if (outcome && typeof outcome === 'object' && outcome.nextBytes !== null && this.space) {
      this.space.filebytes = outcome.nextBytes;
    }
    const deleted = typeof outcome === 'object' ? outcome.deleted : false;
    if (deleted && this.space) await this.releaseQuotaLease(this.space.spaceId, item.id);
    return deleted;
  }

  private async handleSubscribe(request: Request, participantId: string): Promise<Response> {
    const parsed = await readJsonCapped<{ endpoint?: unknown; keys?: unknown }>(request, 4096);
    if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'That request is too large.' : 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const body = parsed.value;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Bad request' }, 400);
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
    const keys = (body.keys ?? {}) as { p256dh?: unknown; auth?: unknown };
    const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh : '';
    const auth = typeof keys.auth === 'string' ? keys.auth : '';
    if (!isPlausiblePushEndpoint(endpoint) || !p256dh || p256dh.length > PUSH_KEY_MAX || !auth || auth.length > PUSH_KEY_MAX) {
      return json({ error: 'Bad subscription.' }, 400);
    }
    const subs = await this.ctx.storage.list<SubRecord>({ prefix: 'sub:' });
    for (const rec of subs.values()) {
      if (rec.endpoint === endpoint) return json({ ok: true, reminderAt: this.space?.reminderAt }); // idempotent
    }
    if (subs.size >= SUBS_MAX) return json({ error: 'Too many reminder devices for this space.' }, 429);
    await this.ctx.storage.put('sub:' + crypto.randomUUID(), { endpoint, p256dh, auth, addedBy: participantId } satisfies SubRecord);
    return json({ ok: true, reminderAt: this.space?.reminderAt });
  }

  private async handleUnsubscribe(request: Request, participantId: string): Promise<Response> {
    const parsed = await readJsonCapped<{ endpoint?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'That request is too large.' : 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const body = parsed.value;
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
    const subs = await this.ctx.storage.list<SubRecord>({ prefix: 'sub:' });
    for (const [key, rec] of subs) {
      if (rec.endpoint === endpoint && rec.addedBy === participantId) await this.ctx.storage.delete(key);
    }
    return json({ ok: true });
  }

  private handleHeartbeat(participantId: string, now: number): Response {
    const member = this.space?.members[participantId];
    if (member) { member.lastSeen = now; void this.saveSpace(); }
    return json({ ok: true, expiresAt: this.space?.expiresAt });
  }

  private async handleClose(request: Request, participantId: string, now: number): Promise<Response> {
    if (!this.space) return json({ error: 'Not found' }, 404);
    const isCreator = this.space.credentialV === SPACE_CREDENTIAL_V2
      ? participantId === this.space.creatorId
      : this.isManageCred(await sha256Hex(bearerOf(request)));
    if (!isCreator) {
      return json({ error: 'Only the space creator can close it early.' }, 403);
    }
    if (now >= this.space.expiresAt) return json({ ok: true }); // already closing
    log('space closed early by creator');
    await this.beginExpiry('closed_early');
    return json({ ok: true });
  }

  private handleInfo(now: number): Response {
    if (!this.space) return json({ error: 'Not found' }, 404);
    if (this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) {
      return json({ error: 'Gone', closed: true }, 410);
    }
    return json({
      spaceId: this.space.spaceId, name: this.space.name,
      createdAt: this.space.createdAt, expiresAt: this.space.expiresAt,
      memberCount: Object.keys(this.space.members).length,
    });
  }

  private v2CreatorError(participantId: string): Response | null {
    if (!this.space || this.space.credentialV !== SPACE_CREDENTIAL_V2) return json({ error: 'Not found' }, 404);
    if (participantId !== this.space.creatorId) return json({ error: 'Only the space creator can do that.' }, 403);
    return null;
  }

  private async handleV2InviteRotate(request: Request, participantId: string): Promise<Response> {
    const denied = this.v2CreatorError(participantId);
    if (denied) return denied;
    const parsed = await readJsonCapped<{ inviteHash?: unknown }>(request, 2048);
    const inviteHash = parsed.ok && typeof parsed.value?.inviteHash === 'string' ? parsed.value.inviteHash.toLowerCase() : '';
    if (!/^[0-9a-f]{64}$/.test(inviteHash)) return json({ error: 'Bad request' }, 400);
    this.space!.inviteHash = inviteHash;
    await this.saveSpace();
    return json({ ok: true });
  }

  private async handleV2MemberRemove(request: Request, participantId: string, now: number): Promise<Response> {
    const denied = this.v2CreatorError(participantId);
    if (denied) return denied;
    const parsed = await readJsonCapped<{ deviceId?: unknown }>(request, 2048);
    const deviceId = parsed.ok && typeof parsed.value?.deviceId === 'string' ? parsed.value.deviceId.toLowerCase() : '';
    if (!/^d_[0-9a-f]{24}$/.test(deviceId)) return json({ error: 'Bad request' }, 400);
    if (deviceId === this.space!.creatorId) return json({ error: 'The creator cannot remove their own creator device.' }, 400);
    if (!this.space!.members[deviceId]) return json({ ok: true });
    delete this.space!.members[deviceId];
    await this.ctx.storage.delete('member:' + deviceId);
    await this.saveSpace();
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as ConnMeta | null;
      if (meta?.participantId === deviceId) {
        ws.serializeAttachment({ authorized: false, participantId: null } satisfies ConnMeta);
        try { ws.send(JSON.stringify({ type: 'event', event: 'space_auth_failed' })); } catch { /* closing anyway */ }
        try { ws.close(4001, 'removed'); } catch { /* already closed */ }
      }
    }
    this.broadcast('members_changed', { memberCount: Object.keys(this.space!.members).length, members: rosterOf(this.space!.members) });
    void now;
    return json({ ok: true });
  }

  /** Rotate the human discovery/enrolment code. Register the replacement
   *  before retiring the old code so a collision or Registry failure never
   *  leaves an otherwise healthy space without its existing enrolment path. */
  private async handleV2CodeRotate(request: Request, participantId: string): Promise<Response> {
    const denied = this.v2CreatorError(participantId);
    if (denied) return denied;
    const parsed = await readJsonCapped<{ code?: unknown }>(request, 2048);
    if (!parsed.ok) return json({ error: 'Bad request' }, parsed.reason === 'too_large' ? 413 : 400);
    const requested = typeof parsed.value?.code === 'string' ? normalizeSpaceCode(parsed.value.code) : '';
    if (requested && !isValidSpaceCode(requested)) {
      return json({ error: 'Codes use 8 letters/numbers — no 0, O, 1, I, L, 5, S or B.' }, 400);
    }
    const oldCode = await this.ctx.storage.get<string>('space-code');
    let nextCode = '';
    if (requested) {
      const reg = await this.registryRequest('/space-code/register', { code: requested, spaceId: this.space!.spaceId, expiresAt: this.space!.expiresAt });
      if (!reg.ok) {
        const out = (await reg.json().catch(() => ({}))) as { suggestion?: string };
        return json({ error: 'This code is already in use. Try another one.', codeTaken: true, suggestion: out.suggestion }, 409);
      }
      nextCode = requested;
    } else {
      for (let attempt = 0; attempt < 10 && !nextCode; attempt++) {
        const candidate = generateSpaceCode();
        const reg = await this.registryRequest('/space-code/register', { code: candidate, spaceId: this.space!.spaceId, expiresAt: this.space!.expiresAt });
        if (reg.ok) nextCode = candidate;
      }
    }
    if (!nextCode) return json({ error: 'Could not rotate the code right now. Try again.' }, 503);
    await this.ctx.storage.put('space-code', nextCode);
    if (oldCode && oldCode !== nextCode) await this.registryRequest('/space-code/unregister', { code: oldCode }).catch(() => undefined);
    return json({ ok: true, code: nextCode });
  }

  // ── expiry + cleanup ──────────────────────────────────────────────────

  /** Mark the space closed authoritatively and tell live clients. */
  /** Join via the code handoff: the Registry already validated the code
   *  (rate-limited, no oracle). This completes the join with the stored
   *  access token — identical to a link join from here on. */
  private async handleCodeJoin(request: Request, now: number): Promise<Response> {
    if (!this.space) return json({ error: 'No space with that code is open right now.' }, 404);
    if (this.space.state !== 'ACTIVE' || now >= this.space.expiresAt) {
      return json({ error: 'No space with that code is open right now.' }, 404);
    }
    if (this.space.credentialV === SPACE_CREDENTIAL_V2) {
      const parsed = await readJsonCapped<{ signPub?: unknown }>(request, 2048);
      const signPub = parsed.ok && typeof parsed.value?.signPub === 'string' ? parsed.value.signPub : '';
      if (!(await validSignPub(signPub))) return json({ error: 'No space with that code is open right now.' }, 404);
      const participantId = await deviceIdFromSignPub(signPub);
      let name: string | null = request.headers.get('x-device-name');
      if (name) name = sanitizeMemberName(name).slice(0, 40) || null;
      if (!(await this.registerMember(participantId, name, now, signPub))) {
        return json({ error: 'This space has too many members right now.' }, 429);
      }
      return this.snapshotResponse(participantId, false);
    }
    const token = await this.ctx.storage.get<string>('access-token');
    if (!token) return json({ error: 'No space with that code is open right now.' }, 404);
    const inner = new Request('https://internal/join', request);
    inner.headers.set('authorization', `Bearer ${token}`);
    const res = await this.handleJoin(inner, now);
    res.headers.set('x-space-token', token); // the device keeps this for rejoin
    return res;
  }

  private async beginExpiry(reason: 'expired' | 'closed_early') {
    const s = this.space;
    if (!s) return;
    s.state = 'EXPIRED';
    // The code dies with the space — unregister it so the code index never
    // answers for a closed space (the lookup would 404 anyway via expiresAt,
    // but explicit removal frees the code for reuse and keeps the index lean).
    const code = await this.ctx.storage.get<string>('space-code');
    if (code) await this.registryRequest('/space-code/unregister', { code }).catch(() => undefined);
    await this.ctx.storage.delete('access-token');
    await this.ctx.storage.delete('space-code');
    await this.saveSpace();
    this.broadcast('space_closed', { reason, expiresAt: s.expiresAt });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.close(1000, 'space_closed'); } catch { /* noop */ }
    }
    await this.ctx.storage.setAlarm(Date.now() + CLEANUP_DELAY_MS);
  }

  async alarm() {
    await this.loadSpace();
    const s = this.space;
    if (!s) { await this.ctx.storage.deleteAll(); return; }
    const now = this.nowMs();

    // Phase 1: the one-time reminder (before expiry).
    if (s.state === 'ACTIVE' && now < s.expiresAt) {
      if (!s.reminderSent && now >= s.reminderAt) {
        await this.sendReminder();
        s.reminderSent = true;
        await this.saveSpace();
      }
      try {
        await this.sweepUploadLeases(now);
      } catch (e) {
        log('lease sweep failed; next alarm retries', e instanceof Error ? e.message : e);
      }
      await this.ctx.storage.setAlarm(s.reminderSent ? s.expiresAt : Math.min(s.reminderAt, s.expiresAt));
      return;
    }

    // Phase 2: the expiry boundary.
    if (s.state === 'ACTIVE' && now >= s.expiresAt) {
      await this.beginExpiry('expired');
      return;
    }

    // Phase 3: cleanup (EXPIRED). Batched and retryable — if anything fails
    // the alarm re-arms and tries again. Logical closure already happened.
    try {
      await this.runCleanup();
    } catch (e) {
      log('cleanup pass failed, will retry', e instanceof Error ? e.message : e);
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    }
  }

  private async sendReminder() {
    const s = this.space!;
    const subs = await this.ctx.storage.list<SubRecord>({ prefix: 'sub:' });
    if (subs.size === 0) return;
    if (!this.env.VAPID_PUBLIC_KEY || !this.env.VAPID_PRIVATE_KEY || !this.env.VAPID_SUBJECT) return;
    const hoursLeft = Math.max(0, (s.expiresAt - this.nowMs()) / 3_600_000);
    const hours = hoursLeft >= 1 ? `${Math.round(hoursLeft * 10) / 10}` : '<1';
    const title = 'Your ShareTexts space closes soon';
    const body = `It closes in about ${hours} hours. Open it if you still need anything inside.`;
    for (const [key, sub] of subs) {
      try {
        await sendSpaceReminderPush(this.env, sub, { title, body });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/404|410|gone|invalid/i.test(msg)) {
          await this.ctx.storage.delete(key); // dead subscription — remove it
        } else {
          log('push failed (kept)', msg.slice(0, 120));
        }
      }
    }
  }

  /** Promptly return every central item lease owned by this space. Rows are
   *  paged like the rest of cleanup; the central expiry alarm remains the
   *  backstop if one of these best-effort calls is lost. */
  private async releaseSpaceQuotaLeases(spaceId: string): Promise<void> {
    if (!this.quotaEnabled()) return;
    for (const prefix of ['item:', 'pending:', 'upload:']) {
      let cursor: string | undefined;
      for (;;) {
        const page = await this.ctx.storage.list({ prefix, limit: 100, startAfter: cursor });
        if (page.size === 0) break;
        for (const key of page.keys()) {
          cursor = key;
          const itemId = key.slice(prefix.length);
          // A started direct R2 write can still commit after this cleanup's
          // prefix sweep. Its writer owns the final delete/proof boundary; if
          // that proof never arrives, the central lease-expiry alarm is safer
          // than pretending post-commit bytes are impossible.
          if (itemId && prefix === 'pending:' && await this.ctx.storage.get('upload-started:' + itemId)) continue;
          if (itemId) await this.releaseQuotaLease(spaceId, itemId);
        }
        if (page.size < 100) break;
      }
    }
  }

  private async runCleanup() {
    const s = this.space!;
    if (this.env.SPACE_BUCKET) {
      // 1. In-flight multipart uploads → abort (orphan prevention). Lease
      // rows are small, but still page them: cleanup must stay bounded even
      // when it is sweeping a pre-cap legacy space.
      const keys: string[] = [];
      let uploadCursor: string | undefined;
      for (;;) {
        const uploads = await this.ctx.storage.list<MultipartState>({ prefix: 'upload:', limit: 100, startAfter: uploadCursor });
        if (uploads.size === 0) break;
        for (const [leaseKey, st] of uploads) {
          uploadCursor = leaseKey;
          try {
            const key = `spaces/${s.spaceId}/${st.itemId}/object`;
            await this.env.SPACE_BUCKET.resumeMultipartUpload(key, st.uploadId).abort();
          } catch (e) {
            // A genuinely absent upload is already clean. Anything else must
            // escape so the alarm retries instead of deleting the only lease row
            // that can still name the billable multipart session.
            const message = e instanceof Error ? e.message : String(e);
            if (!/nosuchupload|not found|does not exist|no such upload/i.test(message)) throw e;
          }
          keys.push(`spaces/${s.spaceId}/${st.itemId}/object`);
        }
        if (uploads.size < 100) break;
      }
      // 2. Objects, batched (R2 allows up to 1000 keys per delete call).
      // Include unfinished direct uploads and multipart leases as well as
      // published items: a crash between the object write and metadata
      // publication must not leave billable bytes that deleteAll can no
      // longer name. Multipart keys are deterministic from the lease id.
      // Published item rows can carry large text bodies. Page them in small
      // slices and retain only object keys; never hydrate a full legacy space
      // merely to delete it.
      let itemCursor: string | undefined;
      for (;;) {
        const items = await this.ctx.storage.list<ItemMeta>({ prefix: 'item:', limit: 8, startAfter: itemCursor });
        if (items.size === 0) break;
        for (const [rowKey, item] of items) {
          itemCursor = rowKey;
          if (item.r2Key) keys.push(item.r2Key);
        }
        if (items.size < 8) break;
      }
      let pendingCursor: string | undefined;
      for (;;) {
        const pending = await this.ctx.storage.list<ItemMeta>({ prefix: 'pending:', limit: 100, startAfter: pendingCursor });
        if (pending.size === 0) break;
        for (const [rowKey, item] of pending) {
          pendingCursor = rowKey;
          if (item.r2Key) keys.push(item.r2Key);
        }
        if (pending.size < 100) break;
      }
      for (let i = 0; i < keys.length; i += 900) {
        await this.env.SPACE_BUCKET.delete(keys.slice(i, i + 900));
      }
      // Rows cannot represent every crash window: an object may complete just
      // after its lease was removed. The deterministic space prefix is the
      // final truthful inventory, so sweep it in pages as well as deleting the
      // keys rows named above. R2 deletes are idempotent; overlap is cheap.
      let objectCursor: string | undefined;
      for (;;) {
        const page = await this.env.SPACE_BUCKET.list({
          prefix: `spaces/${s.spaceId}/`,
          cursor: objectCursor,
          limit: 1000,
        });
        const pageKeys = page.objects.map((object) => object.key);
        for (let i = 0; i < pageKeys.length; i += 900) {
          await this.env.SPACE_BUCKET.delete(pageKeys.slice(i, i + 900));
        }
        if (!page.truncated || !page.cursor) break;
        objectCursor = page.cursor;
      }
    }
    // 3. DO-native file chunks, including chunks left by an upload that never
    // reached READY. deleteAll below would catch them too; naming the pass keeps
    // the byte-bearing cleanup explicit and auditable.
    let chunkCursor: string | undefined;
    for (;;) {
      const fileChunks = await this.ctx.storage.list({ prefix: 'fchunk:', limit: 16, startAfter: chunkCursor });
      if (fileChunks.size === 0) break;
      const chunkKeys = [...fileChunks.keys()];
      chunkCursor = chunkKeys[chunkKeys.length - 1];
      await this.ctx.storage.delete(chunkKeys);
      if (fileChunks.size < 16) break;
    }
    // 4. Return central quota leases before the rows that name them vanish.
    // Failures are safe: the quota ledger's lease-expiry alarm is the backstop,
    // while deletion itself must never be held hostage by the accounting path.
    await this.releaseSpaceQuotaLeases(s.spaceId);
    // 5. All DO state — metadata, items, subs, everything.
    await this.ctx.storage.deleteAll();
    this.space = null;
    log('space cleaned up', s.spaceId.slice(0, 8));
  }
}

function bearerOf(request: Request): string {
  const header = request.headers.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

/** The device's stable local seed header. NOT a secret, never stored — only
 *  prevents two devices sharing one access token from collapsing into one
 *  member row. */
function deviceKeyOf(request: Request): string {
  const raw = request.headers.get('x-device-key');
  return raw ? sanitizeMemberName(raw).slice(0, 40) : '';
}

/** WebSocket variant: the join_space frame carries the same seed. */
function deviceKeyOfWebSocket(payload: { deviceKey?: unknown } | undefined): string {
  const raw = typeof payload?.deviceKey === 'string' ? payload.deviceKey : '';
  return raw ? sanitizeMemberName(raw).slice(0, 40) : '';
}

/** Device-scoped participant id: token hash (secret) + device seed. */
async function pidFor(tokenHash: string, deviceKey: string): Promise<string> {
  return 'p_' + (await sha256Hex(tokenHash + '.' + deviceKey)).slice(0, 16);
}
