import { DurableObject } from 'cloudflare:workers';
import { validateTOTP, base32Encode, TOTP_PERIOD } from './totp';
import { json, dayKey, utf8ByteLength, type Env } from './types';
import { workerLog } from './logRedaction';

/**
 * Room — one Durable Object per temporary room. Coordinates exactly two peers:
 * pairing (create / code / link / resume), WebRTC signaling relay, an
 * encrypted-message relay fallback, presence, and expiry. Uses the WebSocket
 * Hibernation API (sockets tagged with their connection id) so idle rooms cost
 * nothing on the free plan.
 *
 * The room has an explicit lifecycle state (WAITING → CONNECTED → … → CLOSED),
 * a machine-readable error contract ({code, message} on every ack), protocol
 * versioning, and a per-room wrong-code brute-force limit. Payloads are capped;
 * the relay path only ever forwards client-side AES-GCM ciphertext — the
 * backend stores no message history, files, or transfer contents.
 */

export const ROOM_TTL = 5 * 60 * 60 * 1000;       // idle rooms expire after 5h (resets on any activity)
export const ROOM_EMPTY_TTL = 5 * 60 * 60 * 1000;  // rejoinable while within the 5h idle window
const SIGNAL_MAX = 64 * 1024;                      // SDP offers/answers are a few KB
const RELAY_TEXT_MAX = 512 * 1024;
// The relay frame ceiling. Clients negotiate this via the advertised
// binaryFrameBytes and batch multiple encrypted chunks into one frame when
// the peer supports it — the abuse budget counts frames, not bytes, so a
// bigger frame is straight multiplier on relay throughput at the same lane
// rate. Well inside the 32 MiB workerd websocket ceiling; sized so one batch
// carries ~4 encrypted chunks with wrapper headroom.
const RELAY_BIN_MAX = 520 * 1024;
const PUSH_TEXT_MAX = 256 * 1024;                  // agent-push text cap
const PUSH_FILE_MAX = 8 * 1024 * 1024;             // agent-push file cap (raw bytes)
const PUSH_CHUNK = 45 * 1024;                      // raw bytes per base64 push chunk

/** Constant-time string comparison for bearer secrets. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const ROOM_CREDENTIAL_V2 = 2;
const ROOM_SIGN_SKEW_MS = 60_000;
const ROOM_NONCE_WINDOW_MS = 5 * 60_000;
const ROOM_NONCE_CACHE_MAX = 64;
const ROOM_MEMBER_KEYS_MAX = 128;

function bytesFromBase64url(input: string): Uint8Array {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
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

async function validEcdhPub(ecdhPub: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{80,180}$/.test(ecdhPub)) return false;
  try {
    await crypto.subtle.importKey('spki', bytesFromBase64url(ecdhPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    return true;
  } catch {
    return false;
  }
}

async function deviceIdFromSignPub(signPub: string): Promise<string> {
  return 'd_' + (await sha256Hex(signPub)).slice(0, 24);
}

async function verifyRoomProof(signPub: string, sig: string, message: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('spki', bytesFromBase64url(signPub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, bytesFromBase64url(sig), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Wire protocol version. Bump on breaking message-shape changes. */
export const PROTOCOL_VERSION = 1;

const CODE_FAIL_MAX = 10;
const CODE_FAIL_WINDOW = 60 * 1000;
/** Disconnect grace (must match server.ts): a device that briefly closes its
 *  tab or blips off the network holds its seat for this long before the other
 *  peer is told it is really gone. Makes a refresh invisible to the far side. */
const DISCONNECT_GRACE_MS = 60_000;
/** Test-only override: browser gates need a real eviction in seconds, not a
 *  minute. Never set in production (wrangler.toml does not define it). */
function graceMs(env: Env): number {
  const override = Number(env.DISCONNECT_GRACE_MS);
  return Number.isFinite(override) && override >= 1000 ? override : DISCONNECT_GRACE_MS;
}
/** How long an empty Stay Connected room survives with both devices gone
 *  (matches the server-side stay-registry prune: 30 idle days). */
const STAY_EMPTY_MS = 30 * 24 * 60 * 60 * 1000;
const PENDING_UNREGISTER_KEY = 'pendingUnregister';
const UNREGISTER_RETRY_MS = 5_000;
const UNREGISTER_MAX_ATTEMPTS = 6;

interface PendingRegistryUnregister {
  roomId: string;
  secret: string;
  createdAt: number;
  attempts: number;
}

/** Explicit room lifecycle. No scattered booleans. */
export type RoomPhase =
  | 'WAITING'      // created, one participant seated
  | 'CONNECTED'    // two or more participants seated
  | 'TRANSFERRING' // data is moving through this room (relay activity observed)
  | 'DISCONNECTED' // a peer left; rejoin window
  | 'CLOSING'      // manual close in progress
  | 'EXPIRED'      // idle-timeout fired
  | 'CLOSED';      // terminal; storage deleted

/** One member of a multi-device room. `pid` is the room-scoped stable
 *  participant id (client-provided AFTER the room credential check — never a
 *  display name); `cid` is its CURRENT socket. A returning device reclaims
 *  its pid, so refreshes never duplicate roster entries. */
interface Participant {
  pid: string;         // stable room-scoped participant id
  cid: string;         // current live connection (socket) id
  name: string;        // display hint only — never identity
  platform: string;    // 'phone' | 'tablet' | 'desktop'
  joinedAt: number;    // membership start; also the deterministic initiator tiebreak
  signPub?: string;    // v2 proof-of-possession public key
  ecdhPub?: string;    // v2 enrolment key-exchange public half (public by design)
}

/** Internal abuse guard on roster size — a resource policy, NOT a product
 *  cap: no user surface ever mentions a limit. Matches server.ts. */
const MAX_PARTICIPANTS = 64;

/** The wire shape of a roster entry — nothing sensitive. The v2 public
 *  key halves ride along: they are public by design, and every member must
 *  learn a joiner's ECDH key to broker the content-key wrap (Phase B). */
function rosterOf(participants: Participant[]) {
  return participants
    .slice()
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((p) => ({ id: p.pid, name: p.name, platform: p.platform, joinedAt: p.joinedAt,
      ...(p.signPub ? { signPub: p.signPub } : {}), ...(p.ecdhPub ? { ecdhPub: p.ecdhPub } : {}) }));
}

/** Deterministic WebRTC initiator for a roster: the most senior member
 *  (earliest join), ties broken by id so every device computes the same
 *  answer without negotiation. The initiator offers to NEW members when a
 *  link is needed; every OTHER pair connects on demand (never a full mesh). */
function initiatorOf(participants: Participant[]): string | null {
  if (participants.length === 0) return null;
  const sorted = participants.slice().sort((a, b) => a.joinedAt - b.joinedAt || (a.pid < b.pid ? -1 : 1));
  return sorted[0].pid;
}

interface RoomState {
  roomId: string;
  /** v1 master secret; in v2 this is ONLY the pairing-code seed. */
  secret: string;
  credentialV?: number;
  contentSecret?: string;
  linkHash?: string;
  pushHash?: string;
  creatorPid?: string;
  memberKeys?: Record<string, { signPub: string; joinedAt: number; ecdhPub?: string }>;
  state: RoomPhase;
  createdAt: number;
  /** The TOTP anchor. Re-anchored on refresh_code so the creator always sees
   *  a fresh 90s code window on the connect screen; the previous code stays
   *  valid for one more window (±1 validation) so a typing joiner isn't cut off. */
  codeAnchor: number;
  lastActive: number;
  expiresAt: number;
  /** AUTHORITATIVE multi-device membership. A room may hold any number of
   *  participants — there is deliberately NO product cap (the internal
   *  MAX_PARTICIPANTS guard is abuse control, not a limit we surface). */
  participants: Participant[];
  /** Monotonic roster version — bumped on every membership mutation so
   *  clients can reject stale/out-of-order roster deltas. */
  rosterSeq: number;
  /** pid → grace deadline (ms). Seats whose socket closed recently; cleared on
   *  return or when the alarm finalizes the eviction. */
  grace?: Record<string, number>;
  codeFails: number;
  codeFailReset: number;
  /** Stay Connected (server.ts parity): when either device opts in, the idle
   *  TTL no longer expires the room and the echo below keeps both badges
   *  honest. The promise is the USER's, so it survives their disconnect —
   *  even with BOTH seats empty, the room stays re-enterable (STAY_EMPTY_MS).
   *  Cleared only by an explicit close_room from a seated member. */
  stayConnected?: boolean;
  /** Who last held the Stay Connected promise (cid). Recorded on enable and
   *  kept through disconnections so handleClose can honor the promise's
   *  meaning: only a device that was PART of the room ends it for everyone. */
  stayOwner?: string | null;
  /** Remembered membership across empty-room phases: when a Stay Connected
   *  room has every seat empty, the member pids are kept here (persisted
   *  with the room) so a returning device is recognized as a member, and so
   *  a random third device cannot close the promise room. Snapshot on
   *  enable; survives hibernation because it lives on RoomState. */
  stayMembers?: string[];
  /** Absolute deadline for an empty Stay Connected room, persisted so the
   *  30-idle-day cap is real: set once when the room first becomes empty,
   *  cleared when any seat is filled again (a fresh empty period earns a
   *  fresh window), and never extended while the room stays empty. Without
   *  this the empty-stay alarm re-armed `now + STAY_EMPTY_MS` on every fire
   *  and abandoned promise rooms lived forever (red-team heatmap, high). */
  stayExpiresAt?: number;
  /** Monotonic relay sequence — stamped on every relayed text frame. The
   *  payload is client-side ciphertext, so a sequence number teaches the
   *  server nothing it does not already see (frame count and timing); what
   *  it buys the DEVICES is the end of silent loss: a frame relayed while a
   *  socket is down is stored for that participant and delivered on return,
   *  and any hole in the numbers is visible to the receiver instead of a
   *  message vanishing without a trace. Persisted with the room so a
   *  hibernation wake can never re-issue a number the room already used. */
  relaySeq?: number;
}

interface ConnMeta {
  roomId: string | null;
}

/** Per-socket hibernation attachment: binds each accepted WebSocket to its
 *  server-issued connection id and, once authorized, its seated participant id,
 *  alongside optional binary relay targeting state. */
interface SocketAttachment {
  cid: string;
  pid: string | null;
  relayTo?: string | null;
  sticky?: boolean;
}

/** In-memory per-connection frame-rate buckets (never persisted — a DO wake
 *  resets them, which bounds the state and matches the abuse horizon). */
interface FrameBucket {
  windowStart: number;
  textCount: number;
  binCount: number;
}

interface WireMsg {
  v?: unknown;
  id?: string;
  event?: string;
  payload?: any;
}

function log(...parts: unknown[]) {
  workerLog('[ShareText-cf]', ...parts);
}

/**
 * Per-connection frame-rate buckets (in-memory; see allowFrame).
 *   text: 60 control/relay frames per 10s — far above any legitimate client's
 *         cadence (signaling bursts are ~10 frames), far below flood rates.
 *   bin:  1200 chunks per 10s — a 128 KB chunk at that rate is ~15 MB/s,
 *         comfortably above the fastest realistic relay fallback throughput.
 */
const FRAME_RATE_TEXT = { limit: 60, windowMs: 10_000 };
const FRAME_RATE_BIN = { limit: 1200, windowMs: 10_000 };

/**
 * Validate and forward-shape a text relay payload BEFORE it reaches business
 * logic (the OWASP message-validation gate). The relay channel only ever
 * carries AES-GCM ciphertext produced by the client. Anything
 * else is rejected rather than fanned out — the signaling path must never
 * become a free JSON-broadcast service for malformed or hostile frames.
 */
/**
 * What a relayed TEXT frame may contain. The room socket carries two kinds of
 * text:
 *   · `enc:<base64>` / raw base64 — AES-GCM ciphertext blobs (pre-v2 clients);
 *   · v2 chunk envelopes ({"version":1,"type":"chunk",...}) — JSON wrapping
 *     encrypted JSON {i,c} strings or legacy `enc:` payloads. TEXT messages,
 *     the hello handshake,
 *     receipts and control packets ALL travel as these envelopes (the only
 *     alternative is WebRTC, and relay is the fallback when it is slow or
 *     unavailable), so both shapes MUST be accepted or transfers silently
 *     never arrive on the Cloudflare transport.
 * Everything else is rejected — the relay must not become a free JSON
 * broadcast service. Content is still opaque to the server: the ciphertext
 * inside is never readable here.
 */
function isEncryptedJson(data: string): boolean {
  try {
    const parsed = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length !== 2) return false;
    const byteLength = (value: unknown): number => {
      if (typeof value !== 'string' || !value.length || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return -1;
      const decoded = atob(value);
      return btoa(decoded) === value ? decoded.length : -1;
    };
    return byteLength(parsed.i) === 12 && byteLength(parsed.c) >= 16;
  } catch {
    return false;
  }
}

function isEncryptedFragment(payload: string, first: boolean, last: boolean): boolean {
  const body = last ? /^[A-Za-z0-9+/]*={0,2}"\}$/ : /^[A-Za-z0-9+/]*={0,2}"?$/;
  if (!first && (body.test(payload) || (last && payload === '}'))) return true;
  const header = '{"i":"................","c":"';
  for (let start = first ? 0 : 1; start < (first ? 1 : header.length); start++) {
    const length = Math.min(payload.length, header.length - start);
    let matches = true;
    for (let n = 0; n < length; n++) {
      const pos = start + n;
      if (pos >= 6 && pos < 22 ? !/^[A-Za-z0-9+/]$/.test(payload[n]) : payload[n] !== header[pos]) {
        matches = false;
        break;
      }
    }
    if (matches && (length < header.length - start ? !last : body.test(payload.slice(length)))) return true;
  }
  return false;
}

function validateRelayData(data: unknown): string | null {
  if (typeof data !== 'string') return null;
  if (data.length === 0 || data.length > RELAY_TEXT_MAX) return null;
  if (data.startsWith('enc:')) {
    return /^[A-Za-z0-9+/=]+$/.test(data.slice(4)) ? data : null;
  }
  // Raw base64 (legacy text relay) — no structure to check beyond charset.
  if (/^[A-Za-z0-9+/=]+$/.test(data)) return data;
  if (isEncryptedJson(data)) return data;
  // Single chunks carry a full ciphertext; fragments may split the JSON
  // header, ciphertext padding or closing delimiter at a chunk boundary.
  try {
    const parsed = JSON.parse(data);
    if (parsed?.version !== 1 || parsed?.type !== 'chunk' || typeof parsed?.payload !== 'string') return null;
    const legacy = parsed.payload.startsWith('enc:') && /^[A-Za-z0-9+/=]+$/.test(parsed.payload.slice(4));
    if (legacy || isEncryptedJson(parsed.payload)) return data;
    const chunkSize = 128 * 1024;
    if (!Number.isInteger(parsed.total) || parsed.total < 2 || parsed.total > 1024 ** 4 / chunkSize ||
        !Number.isInteger(parsed.sequence) || parsed.sequence < 0 || parsed.sequence >= parsed.total ||
        typeof parsed.transferId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(parsed.transferId)) return null;
    const { payload, sequence, total } = parsed;
    if (!payload.length || payload.length > chunkSize) return null;
    return isEncryptedFragment(payload, sequence === 0, sequence === total - 1) ? data : null;
  } catch {
    return null;
  }
}

/**
 * Validate an SDP signal payload. Offers/answers/ICE candidates are small
 * JSON objects with a known `type` — anything else (huge blobs, nested
 * attack payloads, scripts) is dropped before forwarding.
 */
/** Phase B key-wrap envelope: shape validation only — every field is an
 *  opaque public key, ciphertext, or signature to the relay. The worker
 *  never edits, only forwards (docs/circuit-gateway-phaseB-slices.md). */
function validateKeyWrap(wrap: unknown): { toPid?: unknown } | null {
  if (!wrap || typeof wrap !== 'object') return null;
  const w = wrap as Record<string, unknown>;
  if (w.kind !== 'content-key-wrap') return null;
  const b64url = (v: unknown, min: number, max: number) => typeof v === 'string' && v.length >= min && v.length <= max && /^[A-Za-z0-9_-]+$/.test(v);
  if (!b64url(w.joinerEcdhPub, 80, 180) || !b64url(w.memberEphPub, 80, 180)) return null;
  if (!b64url(w.ciphertext, 16, 512) || !b64url(w.sig, 80, 180)) return null;
  if (typeof w.roomId !== 'string' || typeof w.fromPid !== 'string') return null;
  return { toPid: w.toPid };
}

function validateSignal(signal: unknown): unknown | null {
  if (!signal || typeof signal !== 'object') return null;
  const t = (signal as { type?: unknown }).type;
  if (typeof t !== 'string') return null;
  if (!['offer', 'answer', 'candidate', 'endOfCandidates'].includes(t)) return null;
  return signal;
}

/** End index (one past the closing quote) of a JSON string token. */
function jsonStringEnd(frame: string, start: number): number | null {
  for (let i = start + 1; i < frame.length; i++) {
    if (frame[i] === '\\') {
      i++;
    } else if (frame[i] === '"') {
      return i + 1;
    }
  }
  return null;
}

function skipJsonWhitespace(frame: string, at: number): number {
  let i = at;
  while (i < frame.length && /\s/.test(frame[i])) i++;
  return i;
}

/** Skip one JSON value without building it. Only structure and strings are
 *  interpreted; that is enough to keep a nested `"event"` string from being
 *  mistaken for the frame's top-level command. */
function skipJsonValue(frame: string, start: number): number | null {
  let depth = 0;
  for (let i = start; i < frame.length;) {
    const ch = frame[i];
    if (ch === '"') {
      const end = jsonStringEnd(frame, i);
      if (end === null) return null;
      i = end;
      if (depth === 0) return i;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (depth === 0) return i;
      depth--;
      i++;
      if (depth === 0) return i;
      continue;
    }
    if (depth === 0 && ch === ',') return i;
    i++;
  }
  return null;
}

/** The effective top-level `event` string, read lexically before JSON.parse.
 *  Large frames may continue only when this proves they are relay frames — a
 *  signal larger than SIGNAL_MAX is rejected before its payload is ever
 *  parsed. The scan keeps walking after the first `event` key because JSON
 *  duplicate keys overwrite earlier ones. Escaped top-level keys or event
 *  values fail closed: the client's own envelope strings are plain ASCII, and
 *  an ambiguous escape is not worth accepting at this boundary. */
function topLevelEvent(frame: string): string | null {
  let i = skipJsonWhitespace(frame, 0);
  if (frame[i] !== '{') return null;
  i++;
  let event: string | null = null;
  for (;;) {
    i = skipJsonWhitespace(frame, i);
    if (frame[i] === '}') return event;
    if (frame[i] !== '"') return null;
    const keyEnd = jsonStringEnd(frame, i);
    if (keyEnd === null) return null;
    const key = frame.slice(i + 1, keyEnd - 1);
    if (key.includes('\\')) return null;
    i = skipJsonWhitespace(frame, keyEnd);
    if (frame[i] !== ':') return null;
    i = skipJsonWhitespace(frame, i + 1);
    let end: number | null;
    if (key === 'event') {
      if (frame[i] !== '"') return null;
      end = jsonStringEnd(frame, i);
      if (end === null) return null;
      const value = frame.slice(i + 1, end - 1);
      if (value.includes('\\')) return null;
      event = value;
    } else {
      end = skipJsonValue(frame, i);
      if (end === null) return null;
    }
    i = skipJsonWhitespace(frame, end);
    if (frame[i] === ',') {
      i++;
    } else if (frame[i] === '}') {
      return event;
    } else {
      return null;
    }
  }
}

/**
 * Send a batch of anonymous aggregate metric counts (best-effort, no
 * payload — see metrics.ts). No-ops when the METRICS binding is absent so the emulator
 * harness and older deploys keep working unchanged.
 */
async function countMany(env: Env, counts: Record<string, number>) {
  try {
    if (!env.METRICS) return;
    const stub = env.METRICS.get(env.METRICS.idFromName('metrics'));
    await stub.fetch(
      new Request('https://internal/event', {
        method: 'POST',
        body: JSON.stringify({ counts }),
      })
    );
  } catch {
    /* metrics are best-effort */
  }
}

/** Rooms buffer metric counts and flush at most this often while frames
 *  flow (plus on close, alarm and destroy) instead of one Metrics request per
 *  relay frame. */
const METRICS_FLUSH_MS = 10_000;

/** How often a live room re-reports its seated count to the Stats DO from
 *  the alarm handler. Three of these fit inside the stats zombie window, so
 *  one lost report never reads as death — but three in a row honestly are. */
const PRESENCE_REFRESH_MS = 10 * 60 * 1000;
const BUFFERED_METRICS = new Set(['relay.text_messages', 'relay.binary_messages', 'abuse.frames_dropped']);

/** Most frames held for one absent participant before the oldest start
 *  dropping. 200 texts or control frames is a long afternoon apart; beyond
 *  that the room's 5h idle death is the real horizon anyway. */
const GAP_CAP_PER_PID = 200;
const DO_BATCH_MAX = 128;

interface CanonicalGapFrame {
  s: number;
  from: string;
  data: string;
}

interface GapMailbox {
  /** Sequence numbers still owed to one participant. One mutable row per
   *  recipient keeps storage-row count flat as frames accumulate; the shared
   *  ciphertext remains immutable in its own row. */
  seqs: number[];
}

type LegacyGapFrame = CanonicalGapFrame;

const gapSeqKey = (seq: number) => String(seq).padStart(12, '0');
const gapFrameKey = (seq: number) => `gapframe:${gapSeqKey(seq)}`;
const gapRefPrefix = (pid: string) => `gap:${pid}:`;
const GAP_BOX_PREFIX = 'gapbox:';
const gapBoxKey = (pid: string) => `${GAP_BOX_PREFIX}${pid}`;

function isLegacyGapFrame(value: unknown): value is LegacyGapFrame {
  const frame = value as LegacyGapFrame | null;
  return !!frame && typeof frame === 'object'
    && typeof frame.s === 'number' && typeof frame.from === 'string' && typeof frame.data === 'string';
}

/**
 * Report this room's current seated-peer count to the Stats DO (best-effort,
 * absolute value keyed by room — self-healing, see stats.ts). No-ops when the
 * STATS binding is absent so the emulator harness keeps working unchanged.
 */
async function reportPresence(env: Env, roomId: string, count: number) {
  try {
    if (!env.STATS) return;
    const stub = env.STATS.get(env.STATS.idFromName('stats'));
    await stub.fetch(
      new Request('https://internal/event', {
        method: 'POST',
        body: JSON.stringify({ roomId, count }),
      })
    );
  } catch {
    /* live count is best-effort */
  }
}

export class Room extends DurableObject<Env> {
  private room: RoomState | null = null;
  private registryLock: Promise<void> = Promise.resolve();
  /** Lazily-loaded connection records (cid → meta); survives per-wake via storage. */
  private conns: Map<string, ConnMeta> | null = null;
  /** The room id from the connection URL — the DO is keyed by it. */
  private urlRoomId: string | null = null;
  /** Per-connection abuse buckets — in-memory only (see FrameBucket). */
  private frameBuckets = new Map<string, FrameBucket>();

  /** Sliding-window-per-fixed-bucket frame gate. Returns false when the
   *  connection exceeded its text or binary frame allowance for the current
   *  window — the frame is silently dropped (the sender sees a stalled
   *  transfer/connection, the same observable behavior as network loss). */
  private allowFrame(cid: string, isText: boolean): boolean {
    const now = Date.now();
    let b = this.frameBuckets.get(cid);
    if (!b || now - b.windowStart >= FRAME_RATE_TEXT.windowMs) {
      b = { windowStart: now, textCount: 0, binCount: 0 };
      this.frameBuckets.set(cid, b);
      // Bound the map: drop buckets for connections that vanished.
      if (this.frameBuckets.size > 64) {
        for (const [k, vb] of this.frameBuckets) {
          if (now - vb.windowStart >= FRAME_RATE_TEXT.windowMs) this.frameBuckets.delete(k);
        }
      }
    }
    if (isText) {
      b.textCount++;
      return b.textCount <= FRAME_RATE_TEXT.limit;
    }
    b.binCount++;
    return b.binCount <= FRAME_RATE_BIN.limit;
  }

  // ---- connection lifecycle ----------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // Agent push API — an authenticated HTTP request injects a message into
    // this room, fanned out to every live seated device (see handlePush).
    if (url.pathname === '/push' && request.method === 'POST') {
      return this.handlePush(request);
    }
    if (request.headers.get('Upgrade') !== 'websocket') {
      return json({ error: 'expected websocket upgrade' }, 400);
    }
    this.urlRoomId = url.searchParams.get('room');
    const cid = crypto.randomUUID();
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [cid]);
    server.serializeAttachment({ cid, pid: null } satisfies SocketAttachment);
    await this.ctx.storage.put('conn:' + cid, { roomId: null } satisfies ConnMeta);
    await this.ensureConns();
    this.conns!.set(cid, { roomId: null });
    server.send(JSON.stringify({ type: 'event', event: 'relay_capabilities', payload: { binaryTargets: true, stickyBinaryTargets: true, binaryFrameBytes: RELAY_BIN_MAX } }));
    return new Response(null, { status: 101, webSocket: client });
  }

  private async ensureConns(): Promise<Map<string, ConnMeta>> {
    if (!this.conns) {
      const list = await this.ctx.storage.list<ConnMeta>({ prefix: 'conn:' });
      this.conns = new Map([...list.entries()].map(([k, v]) => [k.slice(5), v]));
    }
    return this.conns;
  }

  private async loadRoom(): Promise<RoomState | null> {
    if (!this.room) this.room = (await this.ctx.storage.get<RoomState>('room')) ?? null;
    return this.room;
  }

  private readAttachment(ws: WebSocket): SocketAttachment | null {
    const raw = ws.deserializeAttachment() as Partial<SocketAttachment> | null;
    if (!raw || typeof raw !== 'object' || typeof raw.cid !== 'string' || !UUID_RE.test(raw.cid)) {
      return null;
    }
    return {
      cid: raw.cid,
      pid: typeof raw.pid === 'string' ? raw.pid : null,
      ...(raw.relayTo !== undefined ? { relayTo: raw.relayTo } : {}),
      ...(raw.sticky !== undefined ? { sticky: raw.sticky } : {}),
    };
  }

  /** Map a WebSocket back to its server-issued connection id via BOTH its
   *  acceptance tag and its per-socket attachment. Requiring both to match
   *  ensures duplicate tags or unattached legacy sockets fail closed across
   *  hibernation wakes and during webSocketClose. */
  private cidOf(ws: WebSocket): string | null {
    const tags = this.ctx.getTags(ws);
    if (tags.length !== 1 || !UUID_RE.test(tags[0])) return null;
    const att = this.readAttachment(ws);
    if (!att || att.cid !== tags[0]) return null;
    return att.cid;
  }

  private revokeSeatSockets(cid: string, pid: string, keepWs?: WebSocket) {
    if (!cid) return;
    for (const s of this.ctx.getWebSockets(cid)) {
      if (s === keepWs) continue;
      const att = this.readAttachment(s);
      if (att && att.pid === pid) {
        s.serializeAttachment({
          cid: att.cid,
          pid: null,
          ...(att.relayTo !== undefined ? { relayTo: att.relayTo } : {}),
          ...(att.sticky !== undefined ? { sticky: att.sticky } : {}),
        } satisfies SocketAttachment);
      }
    }
  }

  private bindSocketSeat(ws: WebSocket, cid: string, pid: string) {
    this.revokeSeatSockets(cid, pid, ws);
    const att = this.readAttachment(ws);
    ws.serializeAttachment({
      cid,
      pid,
      ...(att?.relayTo !== undefined ? { relayTo: att.relayTo } : {}),
      ...(att?.sticky !== undefined ? { sticky: att.sticky } : {}),
    } satisfies SocketAttachment);
  }

  private async dropConn(cid: string) {
    await this.ensureConns();
    this.conns!.delete(cid);
    await this.ctx.storage.delete('conn:' + cid);
  }

  // ---- helpers -----------------------------------------------------------

  private async livePeers(): Promise<string[]> {
    const r = await this.loadRoom();
    if (!r) return [];
    const live: string[] = [];
    for (const p of r.participants) {
      if (p.cid && this.openSocket(p.cid, p.pid)) live.push(p.pid);
    }
    return live;
  }

  /** First OPEN socket carrying this server-issued cid (and optional bound
   *  participant id). Verifies the socket's own attachment so a duplicate tag
   *  or superseded socket can never receive outbound room traffic. */
  private openSocket(cid: string, expectedPid?: string): WebSocket | null {
    for (const ws of this.ctx.getWebSockets(cid)) {
      if (ws.readyState !== 1) continue;
      const att = this.readAttachment(ws);
      if (!att || att.cid !== cid) continue;
      if (expectedPid !== undefined && att.pid !== expectedPid) continue;
      return ws;
    }
    return null;
  }

  /** The participant seat explicitly bound to this exact WebSocket. */
  private participantOfSocket(ws: WebSocket, room: RoomState | null = this.room): Participant | null {
    const cid = this.cidOf(ws);
    if (!cid) return null;
    const att = this.readAttachment(ws);
    if (!att?.pid) return null;
    if (!room) return null;
    return room.participants.find((p) => p.cid === cid && p.pid === att.pid) ?? null;
  }

  /** Resolve a signaling target: a pid (current wire), a cid (legacy echo),
   *  or null when the target is not a live member of this room. */
  private targetPid(room: RoomState, to: unknown): string | null {
    if (typeof to !== 'string' || !to) return null;
    if (to === 'all') return null;
    const byPid = room.participants.find((p) => p.pid === to);
    if (byPid && this.openSocket(byPid.cid, byPid.pid)) return byPid.pid;
    const byCid = room.participants.find((p) => p.cid === to);
    if (byCid && this.openSocket(byCid.cid, byCid.pid)) return byCid.pid;
    return null;
  }

  /** Send a text frame to ONE member by pid. */
  private sendToPid(room: RoomState, pid: string, msg: unknown) {
    const p = room.participants.find((x) => x.pid === pid);
    const ws = p ? this.openSocket(p.cid, p.pid) : null;
    if (ws) ws.send(JSON.stringify(msg));
  }

  /** Notify every OTHER seated participant (never unauthenticated sockets). */
  private notifyOthers(selfCid: string, event: string, payload: unknown) {
    const r = this.room;
    if (!r) return;
    const self = r.participants.find((p) => p.cid === selfCid);
    for (const p of r.participants) {
      if (p.cid === selfCid || (self && p.pid === self.pid)) continue;
      const ws = this.openSocket(p.cid, p.pid);
      if (ws) ws.send(JSON.stringify({ type: 'event', event, payload }));
    }
  }

  /** Roster payload builder (snapshot form, shared by acks and events). */
  private rosterSnapshot(r: RoomState) {
    return { participants: rosterOf(r.participants), seq: r.rosterSeq };
  }

  /** Seat a connection into the roster. Returns 'reclaimed' when a KNOWN
   *  participant id takes its seat back (refresh/reconnect — the room learns
   *  it is the same logical device), 'seated' for a genuinely new member,
   *  'full' ONLY at the internal abuse guard — a room's membership is
   *  otherwise unbounded (multi-device product requirement; the old
   *  two-seat cap is gone). A participant in disconnect grace still owns
   *  its roster entry, so a newcomer never steals a seat a departing device
   *  is entitled to reclaim. */
  private async assignSlot(ws: WebSocket, cid: string, pid: string, name = 'Device', platform = 'desktop', signPub?: string, ecdhPub?: string): Promise<'seated' | 'reclaimed' | 'full'> {
    const r = this.room;
    if (!r) return 'full';
    signPub = signPub ?? r.memberKeys?.[pid]?.signPub;
    ecdhPub = ecdhPub ?? r.memberKeys?.[pid]?.ecdhPub;
    if (signPub) {
      r.memberKeys = r.memberKeys ?? {};
      r.memberKeys[pid] = { signPub, joinedAt: r.memberKeys[pid]?.joinedAt ?? Date.now(), ...(ecdhPub ? { ecdhPub } : {}) };
      const entries = Object.entries(r.memberKeys).sort((a, b) => a[1].joinedAt - b[1].joinedAt);
      if (entries.length > ROOM_MEMBER_KEYS_MAX) {
        const overflow = entries.length - ROOM_MEMBER_KEYS_MAX;
        const removable = entries.filter(([oldPid]) => oldPid !== r.creatorPid);
        for (const [oldPid] of removable.slice(0, overflow)) delete r.memberKeys[oldPid];
      }
    }
    const existing = r.participants.find((p) => p.pid === pid);
    if (existing) {
      const oldCid = existing.cid;
      existing.cid = cid;
      existing.name = name;
      existing.platform = platform;
      if (r.grace) delete r.grace[pid];
      if (oldCid !== cid) this.revokeSeatSockets(oldCid, pid, ws);
      this.bindSocketSeat(ws, cid, pid);
      return 'reclaimed';
    }
    if (r.participants.length >= MAX_PARTICIPANTS) return 'full';
    r.participants.push({ pid, cid, name, platform, joinedAt: Date.now(), ...(signPub ? { signPub } : {}), ...(ecdhPub ? { ecdhPub } : {}) });
    r.rosterSeq++;
    this.bindSocketSeat(ws, cid, pid);
    return 'seated';
  }

  /** Drop grace entries for participants that no longer hold a seat. */
  private async pruneGrace() {
    const r = this.room;
    if (!r?.grace) return;
    for (const pid of Object.keys(r.grace)) {
      if (!r.participants.some((p) => p.pid === pid)) delete r.grace[pid];
    }
    if (Object.keys(r.grace).length === 0) delete r.grace;
    await this.ctx.storage.put('room', r);
  }

  /** Derive the lifecycle state from the live roster. ALSO owns the
   *  lifetime "rooms made" increment: the counter fires exactly when a room
   *  FIRST holds two live participants — a real multi-device connection, not
   *  a room that was merely created (creator alone, refreshes, and failed
   *  pairings must never inflate the public tracker). The once-per-room flag
   *  is persisted with the room, so a hibernation wake or storage reload can
   *  never double-count the same pairing. */
  private async recomputeState() {
    const r = this.room;
    if (!r) return;
    const live = await this.livePeers();
    // A room with a REMEMBERED roster but no live sockets keeps the
    // rejoinable WAITING phase (empty-room tombstone); DISCONNECTED is only
    // reached once the roster itself has been emptied (grace evictions ran).
    r.state = live.length >= 2 ? 'CONNECTED' : live.length === 1 ? 'WAITING' : (r.participants.length === 0 ? 'DISCONNECTED' : 'WAITING');
    // A seated or remembered member ends the empty-stay countdown: if the
    // room ever empties again, the next empty period earns its own fresh
    // deadline rather than inheriting the one this rejoin interrupted.
    if ((live.length > 0 || r.participants.length > 0) && r.stayExpiresAt) delete r.stayExpiresAt;
    await this.ctx.storage.put('room', r);
  }

  /**
   * Finalize disconnect grace: evict seats whose grace window elapsed without
   * a return, notify the survivors, and re-arm the alarm for the next deadline
   * (or the idle TTL, whichever is sooner). Runs from the alarm handler.
   */
  private async finalizeGrace() {
    const r = this.room;
    if (!r || !r.grace) return;
    const now = Date.now();
    let changed = false;
    for (const [pid, deadline] of Object.entries(r.grace)) {
      if (now < deadline) continue;
      delete r.grace[pid];
      changed = true;
      // The socket may have quietly returned without a resume (hibernation
      // reuse with the same cid); keep the seat if it's live again.
      const p = r.participants.find((x) => x.pid === pid);
      if (p && this.openSocket(p.cid, p.pid)) continue;
      if (p) {
        r.participants = r.participants.filter((x) => x.pid !== pid);
        r.rosterSeq++;
      }
      this.notifyOthers(p?.cid ?? '', 'peer_disconnected', {
        peerId: pid,
        remaining: (await this.livePeers()).length,
        roster: this.rosterSnapshot(r),
      });
      await reportPresence(this.env, r.roomId, (await this.livePeers()).length);
      log('grace expired, participant evicted', pid.slice(0, 8));
    }
    if (!changed) return;
    if (Object.keys(r.grace).length === 0) delete r.grace;
    await this.ctx.storage.put('room', r);
    await this.recomputeState();
  }

  /** Last touch() write time — the idle TTL is 5h, so refreshing lastActive
   *  at most every 30s keeps expiry semantics (a relay-busy room is active)
   *  while turning O(frames) storage writes into O(minutes). */
  private lastTouchWrite = 0;

  private pendingMetrics = new Map<string, number>();
  private metricsFlushedAt = Date.now();

  /** Per-frame counters are buffered (a hibernating room may drop the last
   *  few seconds of them); everything else, including the lifetime
   *  rooms.created count, goes out at once. */
  private async metric(name: string) {
    this.pendingMetrics.set(name, (this.pendingMetrics.get(name) ?? 0) + 1);
    if (!BUFFERED_METRICS.has(name) || Date.now() - this.metricsFlushedAt >= METRICS_FLUSH_MS) {
      await this.flushMetrics();
    }
  }

  private async flushMetrics() {
    this.metricsFlushedAt = Date.now();
    if (!this.pendingMetrics.size) return;
    const counts = Object.fromEntries(this.pendingMetrics);
    this.pendingMetrics.clear();
    await countMany(this.env, counts);
  }

  private async touch() {
    const r = this.room;
    if (!r) return;
    const now = Date.now();
    if (now - this.lastTouchWrite < 30_000) return; // write coalesced
    this.lastTouchWrite = now;
    r.lastActive = now;
    r.expiresAt = now + ROOM_TTL;
    await this.ctx.storage.put('room', r);
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > r.expiresAt) await this.ctx.storage.setAlarm(r.expiresAt);
  }

  private isTerminal(r: RoomState | null): boolean {
    return !r || r.state === 'CLOSING' || r.state === 'EXPIRED' || r.state === 'CLOSED';
  }

  private async withRegistryLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.registryLock;
    let release!: () => void;
    this.registryLock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async registerInRegistry(r: RoomState) {
    // The registry is what makes the pairing code and the /s/<short> link
    // resolve. A swallowed failure here manufactures the worst user-facing
    // bug class: a room that exists but can never be joined. The status is
    // checked (a 500 is not success), and one retry absorbs the common case —
    // a cold registry DO waking up behind the room's creation.
    await this.withRegistryLock(async () => {
      if (this.room !== r || this.isTerminal(r)) return;
      const stub = this.env.REGISTRY.get(this.env.REGISTRY.idFromName('registry-' + dayKey(r.createdAt)));
      const body = JSON.stringify({ roomId: r.roomId, secret: r.secret, createdAt: r.codeAnchor, expiresAt: r.expiresAt, ...(r.credentialV === ROOM_CREDENTIAL_V2 ? { credentialV: 2 } : {}) });
      for (let attempt = 0; attempt < 2; attempt++) {
        if (this.room !== r || this.isTerminal(r)) return;
        try {
          const res = await stub.fetch(
            new Request('https://internal/register', { method: 'POST', body })
          );
          if (res.ok) return;
          log('registry register rejected', r.roomId.slice(0, 8), res.status);
        } catch {
          log('registry register failed', r.roomId.slice(0, 8));
        }
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
      }
    });
  }

  private async unregisterFromRegistry(roomId: string, secret: string, createdAt: number): Promise<boolean> {
    return this.withRegistryLock(async () => {
      const stub = this.env.REGISTRY.get(this.env.REGISTRY.idFromName('registry-' + dayKey(createdAt)));
      const body = JSON.stringify({ roomId, secret });
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await stub.fetch(
            new Request('https://internal/unregister', { method: 'POST', body })
          );
          if (res.ok) return true;
          log('registry unregister rejected', roomId.slice(0, 8), res.status);
        } catch {
          log('registry unregister failed', roomId.slice(0, 8));
        }
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return false;
    });
  }

  private async schedulePendingUnregister(roomId: string, secret: string, createdAt: number, attempts: number): Promise<void> {
    await this.ctx.storage.put(PENDING_UNREGISTER_KEY, {
      roomId,
      secret,
      createdAt,
      attempts,
    } satisfies PendingRegistryUnregister);
    await this.ctx.storage.setAlarm(Date.now() + UNREGISTER_RETRY_MS);
  }

  private async destroyRoom(reason: 'manual_close' | 'idle_timeout') {
    const r = this.room;
    let unregistered = true;
    if (r) {
      // Mark terminal, persist the revocation backstop, and delete room state
      // before awaiting Registry revocation so concurrent refresh_code /
      // resume_room calls cannot resurrect the room and an isolate restart
      // mid-close still retries /unregister from the armed alarm.
      r.state = reason === 'idle_timeout' ? 'EXPIRED' : 'CLOSING';
      this.room = null;
      await this.schedulePendingUnregister(r.roomId, r.secret, r.createdAt, 1);
      await this.ctx.storage.delete('room');
      log('room terminal', r.roomId.slice(0, 8), r.state);
      await this.metric('rooms.closed:' + reason);
      // Revoke the room's Registry credentials before signaling room_closed so
      // /resolve-short and 6-digit /lookup fail immediately once closed.
      unregistered = await this.unregisterFromRegistry(r.roomId, r.secret, r.createdAt);
      // The room is gone — zero its presence so the live counter can't hold
      // a stale positive for a destroyed room (webSocketClose may race this).
      await reportPresence(this.env, r.roomId, 0);
    }
    await this.flushMetrics();
    // room_closed goes to every live seated socket, then all sockets close.
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState === 1 && this.participantOfSocket(ws, r)) {
        try { ws.send(JSON.stringify({ type: 'event', event: 'room_closed', payload: { reason } })); } catch { /* noop */ }
      }
      try { ws.close(1000, 'room_closed'); } catch { /* noop */ }
    }
    await this.ctx.storage.deleteAll();
    if (r && !unregistered) {
      await this.schedulePendingUnregister(r.roomId, r.secret, r.createdAt, 1);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
    this.room = null;
  }

  // ---- wire protocol -----------------------------------------------------

  // Invoked by the runtime on inbound frames (public by contract).
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message === 'string') {
      const frameBytes = utf8ByteLength(message, RELAY_TEXT_MAX);
      if (frameBytes > RELAY_TEXT_MAX) {
        this.pushError(ws, 'FRAME_TOO_LARGE', 'Text frames must stay under 512 KB.');
        return;
      }
      if (frameBytes > SIGNAL_MAX) {
        const event = topLevelEvent(message);
        if (event !== 'relay_message') {
          const signal = event === 'signal';
          this.pushError(
            ws,
            signal ? 'SIGNAL_TOO_LARGE' : 'FRAME_TOO_LARGE',
            signal ? 'Signaling messages must stay under 64 KB.' : 'Only relay messages may exceed 64 KB.',
          );
          return;
        }
      }
    }

    let binaryTarget: unknown;
    let targetHint = false;
    let replacedHint = false;
    if (typeof message === 'string' && message.length <= SIGNAL_MAX) {
      try {
        const hint = JSON.parse(message);
        if (hint?.v === PROTOCOL_VERSION && hint.event === 'relay_binary_target') {
          targetHint = true;
          const currentAtt = this.readAttachment(ws);
          replacedHint = currentAtt?.relayTo !== undefined;
          const requestedTarget = typeof hint.payload?.to === 'string' ? hint.payload.to : null;
          if (currentAtt) {
            ws.serializeAttachment({
              cid: currentAtt.cid,
              pid: currentAtt.pid,
              // Participant ids are capped at 64 characters when they join. Keep an
              // overlong forged target bounded inside the hibernation attachment;
              // the empty string is impossible as a real pid, so the next frame
              // drops instead of falling back to a broadcast.
              relayTo: requestedTarget !== null && requestedTarget.length > 64 ? '' : requestedTarget,
              sticky: hint.payload?.sticky === true,
            } satisfies SocketAttachment);
          }
        }
      } catch { /* handled below */ }
    } else if (typeof message !== 'string') {
      const attachment = this.readAttachment(ws);
      binaryTarget = attachment?.relayTo;
      if (attachment && attachment.sticky !== true && (attachment.relayTo !== undefined || attachment.sticky !== undefined)) {
        ws.serializeAttachment({ cid: attachment.cid, pid: attachment.pid } satisfies SocketAttachment);
      }
    }
    const cid = this.cidOf(ws);
    if (!cid) return;
    await this.loadRoom();

    // Abuse control (per-connection, in-memory — resets when the DO sleeps,
    // which is exactly the right horizon for a WebSocket peer): a connected
    // client may not flood frames. Two buckets: text/control frames are
    // individually tiny but can arrive at absurd rates; binary relay frames
    // are bulk but a legit transfer can burst hard, so its cap is generous.
    if ((!targetHint || replacedHint) && !this.allowFrame(cid, typeof message === 'string' && !targetHint)) {
      await this.metric('abuse.frames_dropped');
      return;
    }
    if (targetHint) return;

    // Binary frames are relay data from a member (already encrypted client-side).
    if (typeof message !== 'string') {
      if (message.byteLength > RELAY_BIN_MAX) return;
      const self = this.participantOfSocket(ws);
      if (!self) return;
      await this.touch();
      await this.markTransferring();
      await this.metric('relay.binary_messages');
      const r = this.room!;
      const toPid = typeof binaryTarget === 'string' ? this.targetPid(r, binaryTarget) : null;
      if (binaryTarget !== undefined && binaryTarget !== null && !toPid) return;
      const from = self.pid;
      const targets = r.participants.filter((p) => p.pid !== self.pid && (!toPid || p.pid === toPid));
      for (const t of targets) {
        const ws2 = this.openSocket(t.cid, t.pid);
        if (ws2) {
          ws2.send(JSON.stringify({ type: 'event', event: 'relay_binary', payload: { from } }));
          ws2.send(message);
        }
      }
      return;
    }

    let msg: WireMsg;
    try {
      msg = JSON.parse(message);
    } catch {
      return this.pushError(ws, 'INVALID_MESSAGE', 'Malformed message.');
    }
    if (!msg || typeof msg !== 'object') {
      return this.pushError(ws, 'INVALID_MESSAGE', 'Malformed message.');
    }
    if (msg.v !== PROTOCOL_VERSION) {
      return this.ackErr(ws, msg.id, 'UNSUPPORTED_VERSION', 'This app is out of date. Refresh to continue.');
    }
    if (typeof msg.event !== 'string') {
      return this.ackErr(ws, msg.id, 'INVALID_MESSAGE', 'Unknown message type.');
    }
    switch (msg.event) {
      case 'create_room':
        return this.handleCreate(ws, cid, msg.id, msg.payload);
      case 'join_with_code':
        return this.handleJoinWithCode(ws, cid, msg.id, msg.payload);
      case 'join_with_link':
        return this.handleJoinWithLink(ws, cid, msg.id, msg.payload);
      case 'resume_room':
        return this.handleResume(ws, cid, msg.id, msg.payload);
      case 'refresh_code':
        return this.handleRefreshCode(ws, msg.id, msg.payload);
      case 'rotate_link':
        return this.handleRotateLink(ws, msg.id, msg.payload);
      case 'key_wrap':
        return this.handleKeyWrap(ws, msg.id, msg.payload);
      case 'signal':
        return this.handleSignal(ws, cid, msg.id, msg.payload);
      case 'relay_message':
        return this.handleRelayText(ws, msg.id, msg.payload);
      case 'close_room':
        return this.handleClose(ws);
      case 'stay_connected_enable':
        return this.handleStayConnected(ws, cid, msg.id, true);
      case 'stay_connected_disable':
        return this.handleStayConnected(ws, cid, msg.id, false);
      default:
        return this.ackErr(ws, msg.id, 'INVALID_MESSAGE', 'Unknown message type.');
    }
  }

  async webSocketClose(ws: WebSocket) {
    const cid = this.cidOf(ws);
    await this.loadRoom();
    const r = this.room;
    if (!cid) return;
    const hasOtherSameTag = this.ctx.getWebSockets(cid).some((other) => other !== ws && other.readyState === 1 && this.readAttachment(other)?.cid === cid);
    if (!r) {
      if (!hasOtherSameTag) await this.dropConn(cid);
      return;
    }
    // Only the socket currently bound to a seated participant counts as a
    // disconnect — a socket that never joined or was superseded by a newer
    // resumed socket must not disturb the room.
    const self = this.participantOfSocket(ws);
    if (self) {
      // Grace: keep the seat and tell nobody yet. The other devices keep
      // their room without a scary "disconnected" banner for a tab refresh or
      // a brief network blip. If the device comes back (resume_room or a new
      // socket reclaiming its pid) the grace is cancelled; otherwise the
      // alarm confirms the eviction after DISCONNECT_GRACE_MS. The whole
      // rest of the roster stays untouched — one device leaving never tears
      // the room down.
      //
      // ORDER MATTERS: drop the connection record FIRST. The worker runtime
      // may deliver the hibernation close for an already-closing socket and
      // then exit the isolate without further I/O turns — any storage write
      // queued after a lost await never lands. The original code wrote the
      // grace state first and lost it on every abrupt close, leaving seats
      // looking occupied forever ("room full" for a two-device room).
      if (!hasOtherSameTag) await this.dropConn(cid);
      r.grace = r.grace ?? {};
      r.grace[self.pid] = Date.now() + graceMs(this.env);
      r.lastActive = Date.now();
      await this.ctx.storage.put('room', r);
      // Re-arm the room alarm to also cover the earliest grace deadline.
      const earliest = Math.min(...Object.values(r.grace));
      const alarm = await this.ctx.storage.getAlarm();
      if (!alarm || alarm > earliest) await this.ctx.storage.setAlarm(earliest);
      await this.flushMetrics();
      return;
    }
    if (!hasOtherSameTag) await this.dropConn(cid);
    log('non-member socket closed', cid.slice(0, 8));
    await this.flushMetrics();
  }

  async alarm() {
    await this.flushMetrics();
    const r = await this.loadRoom();
    if (!r) {
      const pending = await this.ctx.storage.get<PendingRegistryUnregister>(PENDING_UNREGISTER_KEY);
      if (
        pending
        && typeof pending.roomId === 'string'
        && typeof pending.secret === 'string'
        && typeof pending.createdAt === 'number'
      ) {
        const unregistered = await this.unregisterFromRegistry(pending.roomId, pending.secret, pending.createdAt);
        const attempts = (typeof pending.attempts === 'number' ? pending.attempts : 1) + 1;
        if (!unregistered && attempts <= UNREGISTER_MAX_ATTEMPTS) {
          await this.schedulePendingUnregister(pending.roomId, pending.secret, pending.createdAt, attempts);
          return;
        }
      }
      await this.ctx.storage.deleteAll();
      this.room = null;
      return;
    }
    const now = Date.now();
    await this.finalizeGrace();
    const live = await this.livePeers();
    // Stay Connected exempts the room from the IDLE timeout: the user
    // explicitly promised the device stays reachable, so silence must not
    // kill the room while a peer holds a seat. A room whose seats stay
    // empty for a full TTL still ends via the tombstone branch below.
    const idleExpired = !r.stayConnected && now - r.lastActive > ROOM_TTL;
    if (live.length === 0 && !idleExpired && r.participants.length === 0) {
      if (r.stayConnected) {
        // Stay Connected with both seats empty: the promise outlives a closed
        // tab (that is its entire point) — a device can re-enter the room
        // hours later from the landing card and it must still be there.
        // Re-arm long, not tombstone-short. The 30-day idle cap matches the
        // server's stay-registry pruning so an abandoned promise can't pile
        // up forever — and it is an ABSOLUTE deadline, not a sliding one:
        // recomputing `now + STAY_EMPTY_MS` on every alarm re-armed the cap
        // forever, so empty stay rooms never actually expired.
        if (!r.stayExpiresAt) {
          r.stayExpiresAt = now + STAY_EMPTY_MS;
          await this.ctx.storage.put('room', r);
        }
        if (now >= r.stayExpiresAt) {
          await this.destroyRoom('idle_timeout');
          return;
        }
        const alarm = await this.ctx.storage.getAlarm();
        if (!alarm || alarm > r.stayExpiresAt) await this.ctx.storage.setAlarm(r.stayExpiresAt);
        return;
      }
      // Last seat just finalized → DISCONNECTED tombstone keeps the 5h rejoin
      // window (join_with_code / resume_room can still revive the room).
      const tombstoneUntil = now + ROOM_TTL;
      const alarm = await this.ctx.storage.getAlarm();
      if (!alarm || alarm > tombstoneUntil) await this.ctx.storage.setAlarm(tombstoneUntil);
    } else if (live.length === 0 || idleExpired) {
      if (!idleExpired && r.participants.length > 0) {
        // Zero open sockets is NOT an empty room while seats are still inside
        // disconnect grace. Deadlines are staggered in the real world: the
        // first finalized eviction must leave the room alive for the second
        // seat's remaining grace. Deleting here made Stay Connected vanish
        // minutes after both devices closed their tabs.
        const next = [r.lastActive + ROOM_TTL, ...Object.values(r.grace ?? {})]
          .filter((t) => t >= now)
          .reduce((a, b) => Math.min(a, b), Infinity);
        if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
        else await this.ctx.storage.setAlarm(now + 1000); // clock-edge guard: never strand a seated room without a re-check
        return;
      }
      if (live.length > 0) await this.destroyRoom('idle_timeout');
      else {
        r.state = 'EXPIRED';
        this.room = null;
        await this.schedulePendingUnregister(r.roomId, r.secret, r.createdAt, 1);
        await this.ctx.storage.delete('room');
        const unregistered = await this.unregisterFromRegistry(r.roomId, r.secret, r.createdAt);
        await this.ctx.storage.deleteAll();
        if (!unregistered) {
          await this.schedulePendingUnregister(r.roomId, r.secret, r.createdAt, 1);
        } else {
          await this.ctx.storage.deleteAlarm();
        }
      }
      this.room = null;
      log('room expired', r.roomId.slice(0, 8));
    } else {
      // Activity happened since the alarm was armed — extend; also cover the
      // next grace deadline if one is pending. The presence refresh rides
      // the same alarm: a quietly-seated room reports nothing for hours
      // otherwise, and the stats sweep would read its silence as death.
      await reportPresence(this.env, r.roomId, (await this.livePeers()).length);
      const next = [now + ROOM_TTL, now + PRESENCE_REFRESH_MS, ...Object.values(r.grace ?? {})]
        .filter((t) => t > now)
        .reduce((a, b) => Math.min(a, b), Infinity);
      if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
      else await this.ctx.storage.setAlarm(now + ROOM_TTL);
    }
  }

  // ---- handlers ----------------------------------------------------------

  private async handleCreate(ws: WebSocket, cid: string, id?: string, payload?: { pid?: unknown; secret?: unknown; createdAt?: unknown; v?: unknown; pairingSecret?: unknown; contentSecret?: unknown; linkHash?: unknown; pushHash?: unknown; signPub?: unknown }) {
    const r = await this.loadRoom();
    // Retrying a lost creation acknowledgement must keep the same invitation.
    // Only possession of its full secret can reclaim the existing room.
    if (r && typeof payload?.secret === 'string' && timingSafeEqual(payload.secret, r.secret)) return this.handleResume(ws, cid, id, payload);
    if (r) return this.ackErr(ws, id, 'ROOM_EXISTS', 'This room already exists.');
    const credentialV2 = payload?.v === ROOM_CREDENTIAL_V2;
    const pairingSecret = typeof payload?.pairingSecret === 'string' ? payload.pairingSecret : '';
    const contentSecret = typeof payload?.contentSecret === 'string' ? payload.contentSecret : '';
    const linkHash = typeof payload?.linkHash === 'string' ? payload.linkHash.toLowerCase() : '';
    const pushHash = typeof payload?.pushHash === 'string' ? payload.pushHash.toLowerCase() : '';
    const signPub = typeof payload?.signPub === 'string' ? payload.signPub : '';
    if (credentialV2) {
      // Phase B custody cutover: the content secret must NOT cross the wire
      // at all — a v2 create carrying one is rejected, because a worker that
      // never holds the key can never leak it. Members broker it peer-to-peer
      // (key_wrap); the relay forwards only ciphertext.
      if (!/^[A-Z2-7]{26}$/.test(pairingSecret) || contentSecret !== ''
        || !/^[0-9a-f]{64}$/.test(linkHash) || !/^[0-9a-f]{64}$/.test(pushHash) || !(await validSignPub(signPub))) {
        return this.ackErr(ws, id, 'INVALID_MESSAGE', 'Invalid v2 room credentials.');
      }
    }
    const secret = credentialV2 ? pairingSecret : (typeof payload?.secret === 'string' && /^[A-Z2-7]{26}$/.test(payload.secret)
      ? payload.secret : base32Encode(crypto.getRandomValues(new Uint8Array(16))));
    const roomId = this.urlRoomId ?? crypto.randomUUID();
    const now = Date.now();
    // The anchor is an elapsed-time origin, not a trust credential. Bound
    // client clock skew to less than one window, inside validation's ±1
    // tolerance. A further-ahead clock must not exclude the initial code.
    const anchor = typeof payload?.createdAt === 'number' && Number.isFinite(payload.createdAt) && Math.abs(payload.createdAt - now) < TOTP_PERIOD * 1000
      ? payload.createdAt : now;
    // The creator's stable participant id rides the create payload (the
    // client proved nothing yet, but the room secret gates every later
    // action — a forged pid only mislabels the creator to itself).
    const pid = credentialV2
      ? await deviceIdFromSignPub(signPub)
      : typeof payload?.pid === 'string' && payload.pid.length >= 8 && payload.pid.length <= 64
        ? payload.pid
        : crypto.randomUUID();
    this.room = {
      roomId,
      secret,
      state: 'WAITING',
      createdAt: now,
      codeAnchor: anchor,
      lastActive: now,
      expiresAt: now + ROOM_TTL,
      participants: [{ pid, cid, name: 'Creator', platform: 'desktop', joinedAt: now, ...(credentialV2 ? { signPub } : {}) }],
      rosterSeq: 1,
      codeFails: 0,
      ...(credentialV2 ? { credentialV: ROOM_CREDENTIAL_V2, linkHash, pushHash, creatorPid: pid, memberKeys: { [pid]: { signPub, joinedAt: now } } } : {}),
      codeFailReset: 0,
    };
    this.bindSocketSeat(ws, cid, pid);
    await this.ctx.storage.put('room', this.room);
    await this.ensureConns();
    this.conns!.set(cid, { roomId });
    await this.ctx.storage.put('conn:' + cid, { roomId });
    await this.ctx.storage.setAlarm(this.room.expiresAt);
    await this.registerInRegistry(this.room);
    log('room created', roomId.slice(0, 8), 'WAITING');
    // Count each confirmed room creation once under its own lifetime metric
    // (retries of a lost ack hit handleResume above; duplicate creates return
    // ROOM_EXISTS; never mixed with legacy paired-room counts).
    await this.metric('rooms.confirmed_created');
    await reportPresence(this.env, roomId, (await this.livePeers()).length);
    // createdAt anchors the pairing-code window (90s from room creation).
    this.ackOk(ws, id, {
      roomId,
      createdAt: anchor,
      participantId: pid,
      myParticipantId: pid,
      roster: this.rosterSnapshot(this.room),
      ...(credentialV2
        ? { credentialVersion: ROOM_CREDENTIAL_V2, pairingSecret: secret }
        : { secret }),
    });
  }

  private async handleJoinWithCode(ws: WebSocket, cid: string, id?: string, payload?: { code?: unknown; pid?: unknown; v?: unknown; signPub?: unknown; ecdhPub?: unknown }) {
    const r = await this.loadRoom();
    if (!r) {
      return this.ackErr(ws, id, 'INVALID_CODE', 'Invalid or expired code');
    }
    const code = payload?.code;
    if (typeof code !== 'string') {
      await this.metric('joins.failed:invalid_code');
      return this.ackErr(ws, id, 'INVALID_CODE', 'Invalid or expired code');
    }
    // Per-room brute-force limit on the pairing code.
    const now = Date.now();
    if (r.codeFails >= CODE_FAIL_MAX && now < r.codeFailReset) {
      await this.metric('joins.failed:rate_limited');
      return this.ackErr(ws, id, 'RATE_LIMITED', 'Too many attempts. Try again in a minute.');
    }
    if (!(await validateTOTP(r.secret, code, r.codeAnchor))) {
      if (now >= r.codeFailReset) {
        r.codeFails = 0;
        r.codeFailReset = now + CODE_FAIL_WINDOW;
      }
      r.codeFails++;
      await this.ctx.storage.put('room', r);
      await this.metric('joins.failed:invalid_code');
      return this.ackErr(ws, id, 'INVALID_CODE', 'Invalid or expired code');
    }
    let pid = this.pidFrom(payload);
    let signPub: string | undefined;
    let ecdhPub: string | undefined;
    if (r.credentialV === ROOM_CREDENTIAL_V2) {
      signPub = typeof payload?.signPub === 'string' ? payload.signPub : '';
      ecdhPub = typeof payload?.ecdhPub === 'string' ? payload.ecdhPub : '';
      if (!(await validSignPub(signPub)) || !(await validEcdhPub(ecdhPub))) {
        await this.metric('joins.failed:invalid_code');
        return this.ackErr(ws, id, 'INVALID_CODE', 'Invalid or expired code');
      }
      pid = await deviceIdFromSignPub(signPub);
    }
    const seated = this.participantOfSocket(ws);
    if (seated && seated.pid === pid) {
      return this.ackOk(ws, id, { roomId: r.roomId, createdAt: r.codeAnchor, stayConnected: !!r.stayConnected, participantId: seated.pid, myParticipantId: seated.pid, roster: this.rosterSnapshot(r), ...this.credentialAck(r, seated) });
    }
    if (seated) return this.ackErr(ws, id, 'INVALID_CODE', 'Invalid or expired code');
    r.codeFails = 0;
    const slot = await this.assignSlot(ws, cid, pid, undefined, undefined, signPub, ecdhPub);
    if (slot === 'full') {
      await this.metric('joins.failed:room_full');
      return this.ackErr(ws, id, 'ROOM_FULL', 'This room cannot take more devices right now.');
    }
    await this.completeJoin(ws, cid, id);
  }

  private async handleJoinWithLink(ws: WebSocket, cid: string, id?: string, payload?: { secret?: unknown; pid?: unknown; v?: unknown; linkSecret?: unknown; signPub?: unknown; ecdhPub?: unknown }) {
    const r = await this.loadRoom();
    if (!r) {
      await this.metric('joins.failed:session_expired');
      return this.ackErr(ws, id, 'SESSION_EXPIRED', 'This room has expired.');
    }
    if (r.credentialV === ROOM_CREDENTIAL_V2) {
      const linkSecret = typeof payload?.linkSecret === 'string' ? payload.linkSecret : '';
      const presentedHash = linkSecret ? await sha256Hex(linkSecret) : '';
      if (!r.linkHash || !timingSafeEqual(presentedHash, r.linkHash)) {
        await this.metric('joins.failed:invalid_session');
        return this.ackErr(ws, id, 'INVALID_SESSION', 'This room link isn\u2019t valid anymore.');
      }
    } else if (typeof payload?.secret !== 'string' || !timingSafeEqual(payload.secret, r.secret)) {
      await this.metric('joins.failed:invalid_session');
      return this.ackErr(ws, id, 'INVALID_SESSION', 'This room link isn\u2019t valid anymore.');
    }
    const seated = this.participantOfSocket(ws);
    if (seated) {
      return this.ackOk(ws, id, {
        roomId: r.roomId,
        createdAt: r.codeAnchor,
        roster: this.rosterSnapshot(r),
        ...this.credentialAck(r, seated),
      });
    }
    let pid = this.pidFrom(payload);
    let signPub: string | undefined;
    let ecdhPub: string | undefined;
    if (r.credentialV === ROOM_CREDENTIAL_V2) {
      signPub = typeof payload?.signPub === 'string' ? payload.signPub : '';
      ecdhPub = typeof payload?.ecdhPub === 'string' ? payload.ecdhPub : '';
      if (!(await validSignPub(signPub)) || !(await validEcdhPub(ecdhPub))) {
        await this.metric('joins.failed:invalid_session');
        return this.ackErr(ws, id, 'INVALID_SESSION', 'This room link isn\u2019t valid anymore.');
      }
      pid = await deviceIdFromSignPub(signPub);
    }
    const slot = await this.assignSlot(ws, cid, pid, undefined, undefined, signPub, ecdhPub);
    if (slot === 'full') {
      await this.metric('joins.failed:room_full');
      return this.ackErr(ws, id, 'ROOM_FULL', 'This room cannot take more devices right now.');
    }
    await this.completeJoin(ws, cid, id);
  }

  private pidFrom(payload?: { pid?: unknown }): string {
    return typeof payload?.pid === 'string' && payload.pid.length >= 8 && payload.pid.length <= 64
      ? payload.pid
      : `legacy-${crypto.randomUUID()}`;
  }

  private async consumeResumeNonce(pid: string, nonce: string, now: number): Promise<boolean> {
    return await this.ctx.storage.transaction(async () => {
      const key = 'roomnonce:' + pid;
      const rows = (await this.ctx.storage.get<Record<string, number>>(key)) ?? {};
      for (const [value, expiresAt] of Object.entries(rows)) {
        if (expiresAt <= now) delete rows[value];
      }
      if (rows[nonce]) return false;
      rows[nonce] = now + ROOM_NONCE_WINDOW_MS;
      const ordered = Object.entries(rows).sort((a, b) => a[1] - b[1]).slice(-ROOM_NONCE_CACHE_MAX);
      await this.ctx.storage.put(key, Object.fromEntries(ordered));
      return true;
    });
  }

  private async validDeviceProof(r: RoomState, action: string, payload: { pid?: unknown; time?: unknown; nonce?: unknown; sig?: unknown }): Promise<boolean> {
    const pid = typeof payload.pid === 'string' ? payload.pid : '';
    const member = r.participants.find((p) => p.pid === pid);
    const memberSignPub = member?.signPub ?? r.memberKeys?.[pid]?.signPub;
    if (!memberSignPub) return false;
    const time = typeof payload.time === 'number' ? payload.time : NaN;
    const nonce = typeof payload.nonce === 'string' ? payload.nonce : '';
    const sig = typeof payload.sig === 'string' ? payload.sig : '';
    const now = Date.now();
    if (!Number.isSafeInteger(time) || Math.abs(now - time) > ROOM_SIGN_SKEW_MS) return false;
    if (!/^[A-Za-z0-9_-]{12,128}$/.test(nonce) || !/^[A-Za-z0-9_-]{80,160}$/.test(sig)) return false;
    const ok = await verifyRoomProof(memberSignPub, sig, `${action}\n${r.roomId}\n${time}\n${nonce}`);
    return ok ? await this.consumeResumeNonce(pid, nonce, now) : false;
  }

  private async handleResume(ws: WebSocket, cid: string, id?: string, payload?: { secret?: unknown; pid?: unknown; reconnect?: unknown; v?: unknown; time?: unknown; nonce?: unknown; sig?: unknown }) {
    const r = await this.loadRoom();
    if (!r || this.isTerminal(r)) return this.ackErr(ws, id, 'SESSION_EXPIRED', 'This room has expired.');
    if (r.credentialV === ROOM_CREDENTIAL_V2) {
      if (!(await this.validDeviceProof(r, 'resume_room', payload ?? {}))) {
        return this.ackErr(ws, id, 'SESSION_EXPIRED', 'This room has expired.');
      }
      if (this.room !== r || this.isTerminal(r)) {
        return this.ackErr(ws, id, 'SESSION_EXPIRED', 'This room has expired.');
      }
    } else if (typeof payload?.secret !== 'string' || !timingSafeEqual(payload.secret, r.secret)) {
      return this.ackErr(ws, id, 'SESSION_EXPIRED', 'This room has expired.');
    }
    // PID-BASED RECLAIM: a resume carrying a participant id the roster knows
    // is the SAME LOGICAL DEVICE returning — whether on the same socket
    // (transport recovery) or a brand-new one (tab refresh). Rebind its cid,
    // cancel its grace, and tell the survivors it recovered so they re-offer
    // WebRTC. The room identity never rotates and no duplicate "Device 2"
    // roster entry is ever created.
    const pid = this.pidFrom(payload);
    const seatedOnSocket = this.participantOfSocket(ws);
    const known = r.participants.find((p) => p.pid === pid) ??
      // Legacy compat: a pid-less resume on a socket that already sits in
      // the roster is the pre-multi-device recovery path.
      (seatedOnSocket && pid.startsWith('legacy-') ? seatedOnSocket : undefined);
    if (known) {
      const oldCid = known.cid;
      const sameSeat = oldCid === cid && seatedOnSocket?.pid === known.pid && !r.grace?.[known.pid];
      if (r.grace) {
        delete r.grace[known.pid];
        if (Object.keys(r.grace).length === 0) delete r.grace;
      }
      known.cid = cid;
      if (oldCid !== cid) this.revokeSeatSockets(oldCid, known.pid, ws);
      this.bindSocketSeat(ws, cid, known.pid);
      await this.ctx.storage.put('room', r);
      await this.ensureConns();
      this.conns!.set(cid, { roomId: r.roomId });
      await this.ctx.storage.put('conn:' + cid, { roomId: r.roomId });
      await this.touch();
      await this.recomputeState();
      if (!sameSeat || payload?.reconnect === true) this.notifyOthers(cid, 'peer_recovered', { peerId: known.pid, roster: this.rosterSnapshot(r) });
      this.ackOk(ws, id, {
        roomId: r.roomId,
        createdAt: r.codeAnchor,
        stayConnected: !!r.stayConnected,
        participantId: known.pid,
        myParticipantId: known.pid,
        roster: this.rosterSnapshot(r),
        ...this.credentialAck(r, known),
      });
      // What was sent while this device was away arrives now, in order — the
      // ack went first on the same socket, so the client is seated and ready.
      await this.flushGapFrames(known.pid, cid);
      return;
    }
    // Re-entry into a room with both seats empty: the caller already proved
    // possession of the 128-bit room secret (checked above) — the secret IS
    // the room's credential, so the return is accepted. (The old snapshot
    // gate here rejected a legitimate device whose connection id changed
    // across reconnects, making rejoin fail "sometimes".) The snapshot is
    // still honored for CLOSE: only remembered members may end an empty
    // promise room for everyone (handleClose).    // Drop stale seats whose sockets are gone so the returning device can
    // sit. A dropped seat is a real eviction: notify the survivors (the
    // returning device itself is excluded — its own old seat must not make
    // it flash "disconnected" on rejoin).

    const live = await this.livePeers();
    for (const p of [...r.participants]) {
      if (p.pid === (payload?.pid as string)) continue;
      if (!live.includes(p.pid)) {
        if (r.grace) delete r.grace[p.pid];
        r.participants = r.participants.filter((x) => x.pid !== p.pid);
        r.rosterSeq++;
        this.notifyOthers(cid, 'peer_disconnected', {
          peerId: p.pid,
          remaining: (await this.livePeers()).length,
          roster: this.rosterSnapshot(r),
        });
        await reportPresence(this.env, r.roomId, (await this.livePeers()).length);
      }
    }
    await this.ctx.storage.put('room', r);
    const slot = await this.assignSlot(ws, cid, this.pidFrom(payload));
    if (slot === 'full') return this.ackErr(ws, id, 'ROOM_FULL', 'This room cannot take more devices right now.');
    await this.pruneGrace();
    await this.completeJoin(ws, cid, id);
  }

  private credentialAck(r: RoomState, self: Participant | null | undefined) {
    if (r.credentialV !== ROOM_CREDENTIAL_V2) return { secret: r.secret };
    const creator = !!self && self.pid === r.creatorPid;
    return {
      credentialVersion: ROOM_CREDENTIAL_V2,
      // Phase B: the content key is NEVER served — not to the creator, not
      // to joiners. The creator minted it client-side and needs no echo;
      // joiners receive it wrapped from a member (key_wrap). What remains
      // here is exactly what the relay may know: public halves and the
      // creator's pairing seed (authentication, never content).
      memberKeys: r.memberKeys
        ? Object.fromEntries(Object.entries(r.memberKeys).map(([pid, k]) => [pid, { signPub: k.signPub, ...(k.ecdhPub ? { ecdhPub: k.ecdhPub } : {}) }]))
        : undefined,
      ...(creator ? { pairingSecret: r.secret } : {}),
    };
  }

  private async completeJoin(ws: WebSocket, cid: string, id?: string) {
    const r = this.room!;
    await this.ensureConns();
    this.conns!.set(cid, { roomId: r.roomId });
    await this.ctx.storage.put('conn:' + cid, { roomId: r.roomId });
    await this.touch();
    await this.recomputeState();
    const self = this.participantOfSocket(ws);
    this.notifyOthers(cid, 'peer_joined', {
      peerId: self?.pid ?? cid,
      participant: self ? { id: self.pid, name: self.name, platform: self.platform, joinedAt: self.joinedAt } : undefined,
      roster: this.rosterSnapshot(r),
      initiatorId: initiatorOf(r.participants),
    });
    log('peer joined', r.roomId.slice(0, 8), cid.slice(0, 8), 'state', r.state, 'members', r.participants.length);
    await this.metric('joins.succeeded');
    await reportPresence(this.env, r.roomId, (await this.livePeers()).length);
    this.ackOk(ws, id, {
      roomId: r.roomId,
      createdAt: r.codeAnchor,
      stayConnected: !!r.stayConnected,
      participantId: self?.pid,
      myParticipantId: self?.pid,
      roster: this.rosterSnapshot(r),
      ...this.credentialAck(r, self),
    });
    if (self) await this.flushGapFrames(self.pid, cid);
  }

  /**
   * Re-anchor the pairing-code window to now (creator landed on the connect
   * screen). The previous code stays valid for one more 90s window via the
   * ±1 validation window, so a joiner mid-typing still connects. Requires the
   * room secret — only a device that already joined the room can refresh.
   */
  private async handleRefreshCode(ws: WebSocket, id?: string, payload?: { secret?: unknown; v?: unknown; pid?: unknown; time?: unknown; nonce?: unknown; sig?: unknown }) {
    const r = await this.loadRoom();
    // The secret is the room credential (128-bit random) — possession of it
    // means the device already joined this room. No seat check on purpose:
    // right after a reload this socket re-joins via resume_room
    // asynchronously, and the creator's code screen must re-anchor first.
    if (!r || this.isTerminal(r)) return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
    if (r.credentialV === ROOM_CREDENTIAL_V2) {
      // Membership — not possession of the pairing seed — authorizes refresh.
      // Proof-of-possession works even while the socket is still resuming.
      if (payload?.v !== ROOM_CREDENTIAL_V2 || payload?.pid !== r.creatorPid || !(await this.validDeviceProof(r, 'refresh_code', payload))) {
        return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
      }
      if (this.room !== r || this.isTerminal(r)) {
        return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
      }
    } else if (typeof payload?.secret !== 'string' || !timingSafeEqual(payload.secret, r.secret)) {
      return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
    }
    r.codeAnchor = Date.now();
    await this.ctx.storage.put('room', r);
    await this.registerInRegistry(r); // keep the registry's lookup anchor in sync
    if (this.room !== r || this.isTerminal(r)) {
      return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
    }
    await this.metric('rooms.code_refreshed');
    this.ackOk(ws, id, { createdAt: r.codeAnchor });
  }

  private async handleRotateLink(ws: WebSocket, id?: string, payload?: { v?: unknown; pid?: unknown; time?: unknown; nonce?: unknown; sig?: unknown; linkHash?: unknown }) {
    const r = await this.loadRoom();
    if (!r || r.credentialV !== ROOM_CREDENTIAL_V2) return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
    const linkHash = typeof payload?.linkHash === 'string' ? payload.linkHash.toLowerCase() : '';
    if (!/^[0-9a-f]{64}$/.test(linkHash) || payload?.v !== ROOM_CREDENTIAL_V2 || payload?.pid !== r.creatorPid
      || !(await this.validDeviceProof(r, 'rotate_link', payload))) {
      return this.ackErr(ws, id, 'INVALID_SESSION', 'This room isn\u2019t valid anymore.');
    }
    r.linkHash = linkHash;
    r.lastActive = Date.now();
    await this.ctx.storage.put('room', r);
    this.ackOk(ws, id, { rotated: true });
  }

  /** Forward a Phase B content-key wrap to its addressee. Targeted only —
   *  a wrap broadcast would hand every member a blob encrypted to one
   *  joiner's key; useless to them, pure noise. The relay learns nothing
   *  either way: it cannot derive the ECDH private parts. */
  private async handleKeyWrap(ws: WebSocket, _id: string | undefined, payload?: { wrap?: unknown }) {
    if (!this.participantOfSocket(ws)) return;
    const valid = validateKeyWrap(payload?.wrap);
    if (!valid) return;
    await this.touch();
    const r = this.room!;
    const targetPid = typeof valid.toPid === 'string' ? r.participants.find((p) => p.pid === valid.toPid)?.pid ?? null : null;
    if (!targetPid) return;
    this.sendToPid(r, targetPid, { type: 'event', event: 'key_wrap', payload: { wrap: payload!.wrap } });
  }

  private async handleSignal(ws: WebSocket, cid: string, _id: string | undefined, payload?: { to?: unknown; signal?: unknown }) {
    const self = this.participantOfSocket(ws);
    if (!self) return;
    const signal = validateSignal(payload?.signal);
    if (!signal) return;
    await this.touch();
    const to = payload?.to;
    const r = this.room!;
    // Targeted point-to-point negotiation: offers go to ONE participant.
    const targetPid = this.targetPid(r, to);
    if (targetPid) {
      this.sendToPid(r, targetPid, { type: 'event', event: 'signal', payload: { from: self.pid, signal } });
    } else {
      this.notifyOthers(cid, 'signal', { from: self.pid, signal });
    }
  }

  private async handleRelayText(ws: WebSocket, _id: string | undefined, payload?: { to?: unknown; data?: unknown }) {
    const self = this.participantOfSocket(ws);
    if (!self) return;
    const data = validateRelayData(payload?.data);
    if (data === null) return;
    await this.touch();
    await this.markTransferring();
    await this.metric('relay.text_messages');
    const r = this.room!;
    // Targeting resolves by roster identity alone — NOT by socket liveness.
    // (targetPid() requires an open socket, which is right for signaling and
    // binary: those are useless offline. A relayed text addressed to a device
    // whose screen is dark is exactly what the store-and-forward below is
    // for; requiring liveness here would silently drop it.)
    let targetPid: string | null = null;
    if (typeof payload?.to === 'string' && payload.to && payload.to !== 'all') {
      targetPid = r.participants.find((p) => p.pid === payload.to)?.pid
        ?? r.participants.find((p) => p.cid === payload.to)?.pid
        ?? null;
      if (!targetPid) return; // addressed to a device the room no longer holds
    }

    // ── gapless relay ─────────────────────────────────────────────────────
    // Every frame gets the room's next sequence number. Each entitled
    // receiver either gets it live (socket open) or gets it STORED — never
    // neither. A device whose screen locked in the middle of a conversation
    // finds the missing frames waiting when it returns, in order, exactly
    // once. Storage only happens when a socket is closed, so the common
    // case — everyone live — pays nothing but the counter.
    r.relaySeq = (r.relaySeq ?? 0) + 1;
    const seq = r.relaySeq;
    await this.ctx.storage.put('room', r);
    const from = self.pid;

    const targets = new Set<string>();
    if (targetPid) {
      targets.add(targetPid);
    } else {
      for (const p of r.participants) if (p.pid !== from) targets.add(p.pid);
      // The Stay Connected promise reaches beyond the seats: a member whose
      // seat is entirely gone still owns what was sent while they were away.
      for (const pid of r.stayMembers ?? []) if (pid !== from) targets.add(pid);
    }

    const offline: string[] = [];
    for (const pid of targets) {
      const seat = r.participants.find((p) => p.pid === pid);
      const targetWs = seat ? this.openSocket(seat.cid, seat.pid) : null;
      if (targetWs) {
        targetWs.send(JSON.stringify({ type: 'event', event: 'relay_message', payload: { from, data, s: seq } }));
      } else {
        offline.push(pid);
      }
    }
    await this.storeGapFrames(offline, seq, from, data);
  }

  /**
   * Hold one relayed frame for participants whose sockets are closed. The
   * ciphertext is stored once at the room sequence number; each recipient's
   * mailbox stores only sequence numbers. That preserves the mailbox cap and
   * return ordering without photocopying a 512 KiB payload into every offline
   * inbox (the red-team write-amplification hole) or keeping one index row
   * per frame per recipient. The whole fan-out is one transaction, so a partial
   * store never tells some devices a frame exists while making it unreachable to
   * others.
   */
  private async storeGapFrames(pids: string[], seq: number, from: string, data: string): Promise<void> {
    const recipients = [...new Set(pids)];
    if (recipients.length === 0) return;
    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(gapFrameKey(seq), { s: seq, from, data } satisfies CanonicalGapFrame);
      const droppedSeqs = new Set<number>();
      for (const pid of recipients) {
        const boxKey = gapBoxKey(pid);
        const box = await txn.get<GapMailbox>(boxKey);
        const seqs = [...new Set([...(box?.seqs ?? []), seq])];
        // Pre-deploy gap rows are already capped and cannot grow after this
        // deploy; counting them here would read their ciphertext on every new
        // frame. They flush separately below, while modern entries cap exactly.
        if (seqs.length > GAP_CAP_PER_PID) {
          for (const dropped of seqs.splice(0, seqs.length - GAP_CAP_PER_PID)) droppedSeqs.add(dropped);
        }
        await txn.put(boxKey, { seqs } satisfies GapMailbox);
      }
      if (droppedSeqs.size === 0) return;
      const referenced = await this.referencedGapSeqs(txn);
      for (const dropped of droppedSeqs) {
        if (!referenced.has(dropped)) await txn.delete(gapFrameKey(dropped));
      }
    });
  }

  /** All sequence numbers still owned by any modern mailbox. Rooms are small
   *  enough that one scan of the mailbox rows is cheaper and simpler than a
   *  mutable per-frame refcount that would have to be rewritten on delivery. */
  private async referencedGapSeqs(txn: DurableObjectTransaction): Promise<Set<number>> {
    const boxes = await txn.list<GapMailbox>({ prefix: GAP_BOX_PREFIX });
    const referenced = new Set<number>();
    for (const box of boxes.values()) {
      for (const seq of box?.seqs ?? []) if (Number.isFinite(seq)) referenced.add(seq);
    }
    return referenced;
  }

  /**
   * Deliver everything held for a returning participant, oldest first, then
   * erase exactly the sequence numbers that were read. New frames stored while
   * the flush was in flight are absent from the delivered set, so cleanup can
   * never eat them; the loop then drains them on the same return while the
   * socket is still open. Legacy rows are honored until their pre-deploy
   * ciphertext is consumed.
   */
  private async flushGapFrames(pid: string, cid: string): Promise<void> {
    const boxKey = gapBoxKey(pid);
    for (;;) {
      const legacy = await this.ctx.storage.list<LegacyGapFrame>({ prefix: gapRefPrefix(pid) });
      const box = await this.ctx.storage.get<GapMailbox>(boxKey);
      const modernSeqs = [...new Set((box?.seqs ?? []).filter((seq) => Number.isFinite(seq)))];
      if (legacy.size === 0 && modernSeqs.length === 0) return;
      const ws = this.openSocket(cid, pid);
      if (!ws) return; // left again before the flush — keep the frames for next time
      const frames: CanonicalGapFrame[] = [];
      for (const frame of legacy.values()) if (isLegacyGapFrame(frame)) frames.push(frame);
      const stored = new Map<string, CanonicalGapFrame>();
      for (let i = 0; i < modernSeqs.length; i += DO_BATCH_MAX) {
        const part = await this.ctx.storage.get<CanonicalGapFrame>(modernSeqs.slice(i, i + DO_BATCH_MAX).map(gapFrameKey));
        for (const [key, frame] of part) stored.set(key, frame);
      }
      for (const seq of modernSeqs) {
        const frame = stored.get(gapFrameKey(seq));
        if (frame) frames.push(frame);
      }
      frames.sort((a, b) => a.s - b.s);
      for (const frame of frames) {
        ws.send(JSON.stringify({ type: 'event', event: 'relay_message', payload: { from: frame.from, data: frame.data, s: frame.s } }));
      }
      await this.ctx.storage.transaction(async (txn) => {
        const legacyKeys = [...legacy.keys()];
        for (let i = 0; i < legacyKeys.length; i += DO_BATCH_MAX) {
          await txn.delete(legacyKeys.slice(i, i + DO_BATCH_MAX));
        }
        const current = await txn.get<GapMailbox>(boxKey);
        const delivered = new Set(modernSeqs);
        const remaining = (current?.seqs ?? []).filter((seq) => !delivered.has(seq));
        if (remaining.length > 0) await txn.put(boxKey, { seqs: remaining } satisfies GapMailbox);
        else await txn.delete(boxKey);
        const referenced = await this.referencedGapSeqs(txn);
        for (const seq of delivered) {
          if (!referenced.has(seq)) await txn.delete(gapFrameKey(seq));
        }
      });
    }
  }

  private async markTransferring() {
    const r = this.room;
    if (r && r.state === 'CONNECTED') {
      r.state = 'TRANSFERRING';
      await this.ctx.storage.put('room', r);
    }
  }

  private async handleClose(ws: WebSocket) {
    const r = this.room;
    if (!r) return;
    // Only a socket currently bound to a seated participant may close the room.
    const self = this.participantOfSocket(ws);
    if (!self) return;
    log('room closed manually', r.roomId.slice(0, 8));
    await this.destroyRoom('manual_close');
  }

  /**
   * Stay Connected (server.ts parity): flip the room-wide promise, echo it to
   * BOTH seated peers, and persist. While the promise is on, the room is
   * exempt from the idle TTL — the user explicitly asked for it, so silence
   * must not kill their room (the 5h hard life and manual close still end it).
   */
  private async handleStayConnected(ws: WebSocket, cid: string, id: string | undefined, enabled: boolean) {
    const r = await this.loadRoom();
    if (!r) return this.ackErr(ws, id, 'ROOM_NOT_FOUND', 'Room not found.');
    if (!this.participantOfSocket(ws)) return this.ackErr(ws, id, 'NOT_A_MEMBER', 'Not a member of this room.');
    r.stayConnected = enabled;
    r.lastActive = Date.now();
    if (enabled) {
      r.stayOwner = cid;
      // Snapshot the current membership: these are the devices the promise
      // belongs to. Kept across the empty-room phase so re-entry recognizes
      // members and only members can later close the room.
      r.stayMembers = r.participants.map((p) => p.pid);
    } else {
      r.stayOwner = null;
      r.stayMembers = undefined;
    }
    await this.ctx.storage.put('room', r);
    const event = { type: 'event' as const, event: 'stay_connected_state', payload: { enabled } };
    for (const peer of r.participants) {
      const peerWs = this.openSocket(peer.cid, peer.pid);
      if (peerWs && peerWs.readyState === 1) {
        try { peerWs.send(JSON.stringify(event)); } catch { /* best effort */ }
      }
    }
    await this.metric(enabled ? 'stay.enabled' : 'stay.disabled');
    this.ackOk(ws, id, { success: true, enabled });
  }

  /**
   * Agent push: an authenticated POST (secret in the Authorization header)
   * delivers a text message or a file into this room. The message is sent as
   * one WS frame per base64 chunk (~45KB raw each) so nothing exceeds the 1MB
   * frame cap; the client reassembles. Only live seated peers receive it.
   */
  private async handlePush(request: Request): Promise<Response> {
    const r = await this.loadRoom();
    if (!r) {
      await this.metric('push.failed:not_found');
      return json({ error: 'Room not found — it may have expired.' }, 404);
    }

    const auth = request.headers.get('authorization') || '';
    const secret = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const pushAuthorized = r.credentialV === ROOM_CREDENTIAL_V2
      ? !!secret && !!r.pushHash && timingSafeEqual(await sha256Hex(secret), r.pushHash)
      : !!secret && timingSafeEqual(secret, r.secret);
    if (!pushAuthorized) {
      await this.metric('push.failed:unauthorized');
      return json({ error: 'Invalid secret. Copy the command from the connect screen.' }, 401);
    }

    let body: { roomId?: unknown; text?: unknown; name?: unknown; mimeType?: unknown; dataBase64?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'Bad request' }, 400);
    }
    if (typeof body.roomId !== 'string' || body.roomId !== r.roomId) {
      return json({ error: 'Bad request' }, 400);
    }

    const messageId = crypto.randomUUID();
    const timestamp = Date.now();
    r.lastActive = timestamp;
    r.expiresAt = timestamp + ROOM_TTL;
    await this.ctx.storage.put('room', r);
    // Push goes to EVERY seated device (multi-device rooms included); a
    // device whose socket is in disconnect grace is skipped — it is not
    // actually reading right now, and a late fan-out to a ghost seat would
    // surface the message twice after its resume.
    const live = (await this.livePeers())

    if (typeof body.text === 'string' && body.text.trim().length > 0) {
      const text = body.text.slice(0, PUSH_TEXT_MAX);
      await this.metric('push.text');
      for (const pid of live) {
        await this.sendToPid(r, pid, { type: 'event', event: 'push_message', payload: { id: messageId, kind: 'text', text, timestamp } });
      }
      return json({ ok: true, messageId });
    }

    if (typeof body.dataBase64 !== 'string' || typeof body.name !== 'string') {
      return json({ error: 'Bad request. Send { text } or { name, dataBase64 }.' }, 400);
    }
    let raw: string;
    try {
      raw = atob(body.dataBase64);
    } catch {
      return json({ error: 'Bad request — invalid base64.' }, 400);
    }
    if (raw.length === 0 || raw.length > PUSH_FILE_MAX) {
      return json({ error: 'File must be between 1 byte and 8 MB.' }, 400);
    }
    const chunkCount = Math.ceil(raw.length / PUSH_CHUNK);
    const base = {
      id: messageId,
      kind: 'file',
      name: body.name.slice(0, 200),
      mimeType: typeof body.mimeType === 'string' ? body.mimeType.slice(0, 100) : 'application/octet-stream',
      size: raw.length,
      chunkCount,
      timestamp,
    };
    await this.metric('push.file');
    for (let i = 0; i < chunkCount; i++) {
      const chunk = raw.slice(i * PUSH_CHUNK, (i + 1) * PUSH_CHUNK);
      const payload = { ...base, chunkIndex: i, dataBase64: btoa(chunk) };
      for (const pid of live) {
        await this.sendToPid(r, pid, { type: 'event', event: 'push_message', payload });
      }
    }
    return json({ ok: true, messageId });
  }

  // ---- acks / errors -----------------------------------------------------

  private ackOk(ws: WebSocket, id: string | undefined, data: Record<string, unknown>) {
    if (!id || ws.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'ack', id, ok: true, ...data }));
  }

  private ackErr(ws: WebSocket, id: string | undefined, code: string, message: string) {
    if (!id || ws.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'ack', id, ok: false, code, message }));
  }

  private pushError(ws: WebSocket, code: string, message: string) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', code, message }));
  }
}

export { UUID_RE };
