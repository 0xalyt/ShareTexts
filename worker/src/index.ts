import { lookupDeviceImage, DEVICE_IMAGE_CACHE_CONTROL } from './deviceImage';
import { Room, UUID_RE } from './room';
import { Registry } from './registry';
import { Metrics } from './metrics';
import { Stats } from './stats';
import { Lobby } from './lobby';
import { Space } from './space';
import { Circle } from './circle';
import { CIRCLE_LIMITS, readBodyCapped, readJsonCapped } from './limits';
import { shardFor } from './shard';
import { DISCOVERY_PROOF_HEADER, type DiscoveryScope } from './discoveryGuard';
import { isValidSpaceCode, normalizeSpaceCode } from './spaceCode';
import { workerError } from './logRedaction';

/**
 * The salt for today's shard. Owner-set LOBBY_SALT wins; otherwise a random
 * salt generated once inside the Stats DO (so it survives isolate restarts).
 * Cached for the isolate lifetime to keep the hot path off the DO.
 */
let lobbySecretCache: string | null = null;

/** Rate-limit attempts this isolate has leased from the Registry, per
 *  scope:ip. `exhausted` caches a Registry "no" until the window resets. */
const rateLeases = new Map<string, { tokens: number; used: number; resetAt: number; exhausted: boolean }>();
const RATE_LEASES_MAX = 10_000;
const EVENT_BODY_MAX = 2 * 1024; // single event name or small JSON { counts } batch
const EVENT_BATCH_MAX_KEYS = 32;
const EVENT_BATCH_MAX_COUNT = 50;

const CLIENT_EVENTS: ReadonlySet<string> = new Set([
  'product.page_view',
  'product.code_shown',
  'product.connected',
  'product.first_item_received',
  'product.second_session',
  'product.first_interaction',
  'product.activation',
  'product.transfer_completed',
  'product.transfer_failed',
  'product.method_nearby',
  'product.method_code',
  'product.method_qr',
  'product.method_link',
  'product.qr_opened',
  'product.docs_opened',
  'product.diagnostics_opened',
  'product.space_created',
  'product.space_joined',
  'product.space_item_uploaded',
  'insight.tap_send',
  'insight.tap_receive',
  'insight.tap_nearby',
  'insight.tap_space',
  'insight.tap_hop',
  'insight.tap_saved',
  'insight.tap_settings',
  'insight.tap_docs',
  'insight.tap_privacy',
  'insight.tap_faq',
  'insight.tap_rating',
  'insight.tap_install',
  'insight.tap_hero_film',
  'insight.tap_qr_copy',
  'insight.zone_hero',
  'insight.zone_upper',
  'insight.zone_lower',
  'insight.zone_footer',
  'insight.scroll_25',
  'insight.scroll_50',
  'insight.scroll_75',
  'insight.scroll_100',
  'insight.visit_bounce',
  'insight.visit_engaged_browse',
  'insight.visit_engaged_action',
  'insight.drop_send_waiting',
  'insight.drop_receive_code',
  'insight.drop_connected_idle',
  'insight.friction_dead_tap',
  'insight.friction_rage_tap',
  'insight.friction_code_error',
  'insight.friction_quick_back',
  'insight.vp_mobile',
  'insight.vp_desktop',
]);

/** Parse either a single plain-text event name (legacy + single beacons) or a
 *  JSON `{ counts: { name: n } }` batch. Rejects any unknown event name or
 *  out-of-range count so only strict allowlisted aggregate counters pass. */
function parseClientEventBody(raw: string): Record<string, number> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { return null; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const countsObj = (parsed as { counts?: unknown }).counts;
    if (!countsObj || typeof countsObj !== 'object' || Array.isArray(countsObj)) return null;
    const entries = Object.entries(countsObj as Record<string, unknown>);
    if (!entries.length || entries.length > EVENT_BATCH_MAX_KEYS) return null;
    const out: Record<string, number> = {};
    for (const [name, value] of entries) {
      if (!name.startsWith('insight.') || !CLIENT_EVENTS.has(name)) return null;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > EVENT_BATCH_MAX_COUNT) return null;
      out[name] = value;
    }
    return out;
  }
  if (!CLIENT_EVENTS.has(trimmed)) return null;
  return { [trimmed]: 1 };
}

/** /stats is an approximate public counter polled by every open landing
 *  page; one Stats read is shared by every poll this isolate serves within
 *  this window. */
const STATS_CACHE_MS = 5_000;
let statsCache: { at: number; payload: Record<string, unknown> } | null = null;
async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function lobbySecret(env: Env): Promise<string | null> {
  if (env.LOBBY_SALT) return env.LOBBY_SALT;
  if (lobbySecretCache) return lobbySecretCache;
  try {
    const res = await env.STATS.get(env.STATS.idFromName('stats')).fetch(
      new Request('https://stats.internal/lobby-salt'),
    );
    if (!res.ok) {
      workerError(`Lobby salt unavailable: Stats returned HTTP ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { salt?: unknown } | null;
    if (typeof body?.salt !== 'string' || !body.salt.trim()) {
      workerError('Lobby salt unavailable: Stats returned a missing or invalid salt');
      return null;
    }
    lobbySecretCache = body.salt;
    return body.salt;
  } catch {
    workerError('Lobby salt unavailable: Stats lookup failed');
    return null;
  }
}
import { json, dayKey, type Env } from './types';

// Durable Object classes must be exported from the entrypoint.
export { Room };
export { Registry };
export { Metrics };
export { Stats };
export { Lobby };
export { Space };
export { Circle };

/**
 * ShareText signaling — Cloudflare Workers entry.
 *
 *   GET  /health          → {"ok":true,"service":"sharetext-signaling-cf"}
 *   GET  /ws?room=        → WebSocket upgrade, routed to the room's Durable Object
 *   POST /lookup {code}   → resolves a 6-digit code to a roomId (Registry DO)
 *
 * Origin policy: browsers must come from an allowlisted frontend (dev origins +
 * the Vercel app + anything in ALLOWED_ORIGINS). WebSocket handshakes and the
 * /lookup POST both enforce it.
 */

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3010',
  // 3012 = dev server, 3013 = prod-verification server (see HANDOFF). Room
  // gates must run from an allowlisted origin or room creation 403s and the
  // gate times out with no error — add them here, not to the deployed
  // worker's env, so local prod verification keeps the real CSP too.
  'http://localhost:3012',
  'http://localhost:3013',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:3010',
  'http://127.0.0.1:3012',
  'http://127.0.0.1:3013',
  'http://127.0.0.1:3311',
  'http://localhost:3311',
  'https://sharetexts.online',
  'https://www.sharetexts.online',
];

function allowedOrigins(env: Env): Set<string> {
  return new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ]);
}

/**
 * CORS for the browser frontend. WebSockets are not subject to CORS, but the
 * code-join flow needs a cross-origin POST to /lookup, which the browser gates
 * behind a preflight. The worker's origin policy stays strict: we only reflect
 * an Origin that is on the allowlist — never `*`. Non-browser clients (no
 * Origin header) get no CORS headers and are allowed through as before.
 */
/**
 * One origin policy for both CORS and the request gate (P4 STEP 1b). The site
 * lives on sharetexts.online, but every Vercel preview deploy and every local
 * dev port is the same app; enumerating them by hand meant a new preview URL
 * answered 403 with no clue why. Everything else stays 403.
 */
function originPermitted(origin: string, allowlist: Set<string>): boolean {
  if (allowlist.has(origin)) return true;
  // Vercel previews: <project>-<hash>-<team>.vercel.app, nested subdomains too.
  if (/^https:\/\/[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.vercel\.app$/i.test(origin)) return true;
  // Any loopback port: the dev server moves (3010/3012/3013/3311…) and gates
  // invent their own.
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(origin)) return true;
  return false;
}

function corsHeaders(origin: string | null, allowlist: Set<string>): Record<string, string> {
  if (!origin) return {};
  if (!originPermitted(origin, allowlist)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
  };
}

function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // non-browser clients (curl, agents, Node tests)
  return originPermitted(origin, allowedOrigins(env));
}

/** GET /api/device-image?model=&kind= — real product photo, edge-cached. */
async function handleDeviceImage(request: Request, url: URL): Promise<Response> {
  const base = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...base, allow: 'GET, HEAD' } });
  }
  const model = url.searchParams.get('model') ?? '';
  const kind = url.searchParams.get('kind') ?? '';
  if (!model || model.length > 200) {
    return new Response(null, { status: 400, headers: { ...base, 'cache-control': 'no-store' } });
  }
  const cacheKey = new Request(
    `https://device-image.cache/v1?model=${encodeURIComponent(model.trim().toLowerCase())}&kind=${encodeURIComponent(kind)}`,
    { method: 'GET' },
  );
  const cache = (caches as unknown as { default: Cache }).default;
  try {
    const hit = await cache.match(cacheKey);
    if (hit) return request.method === 'HEAD' ? new Response(null, { status: hit.status, headers: hit.headers }) : hit;
  } catch { /* cache unavailable */ }

  const result = await lookupDeviceImage(model, kind);
  let response: Response;
  if (result.status !== 200 || !result.body) {
    response = new Response(null, {
      status: result.status,
      headers: { ...base, 'cache-control': result.status === 404 ? 'public, max-age=3600' : 'no-store' },
    });
  } else {
    response = new Response(result.body, {
      status: 200,
      headers: {
        ...base,
        'content-type': result.contentType || 'image/jpeg',
        'cache-control': DEVICE_IMAGE_CACHE_CONTROL,
        'x-device-image-source': (result.source || 'wikimedia').replace(/[^\x20-\x7e]/g, ''),
      },
    });
  }
  if (result.status !== 400) {
    try { await cache.put(cacheKey, response.clone()); } catch { /* ignore */ }
  }
  return request.method === 'HEAD' ? new Response(null, { status: response.status, headers: response.headers }) : response;
}

const routes = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Nearby device photos: same-origin (via the Vercel rewrite) image proxy.
    if (path === '/api/device-image') {
      return handleDeviceImage(request, url);
    }

    const origin = request.headers.get('Origin');
    const allowlist = allowedOrigins(env);
    const cors = corsHeaders(origin, allowlist);

    // CORS preflight (browser sends this before POST /lookup).
    if (request.method === 'OPTIONS') {
      if (origin && !originPermitted(origin, allowlist)) {
        return json({ error: 'Origin not allowed' }, 403);
      }
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin || '*',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          // The mailbox needs PUT (sealed chunks) and DELETE (an item the
          // sender withdrew), plus the signature headers it signs with.
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers':
            'content-type, authorization, x-device-key, x-device-name, x-st-device, x-st-time, x-st-nonce, x-st-sig, x-st-chunks, x-st-epoch, x-st-size, x-discovery-proof',
          'Access-Control-Max-Age': '86400',
          'Vary': 'Origin',
        },
      });
    }

    // The origin gate runs before every route, /health included: a health
    // probe is a canary for reachability, not a hole in the origin policy.
    // Non-browser clients (no Origin) pass, which is what curl and the gates use.
    if (!originAllowed(request, env)) {
      // Reflect the requesting origin here (even though it's not allowlisted)
      // so the browser can read the status and the client can tell the user
      // "your site's origin isn't allowlisted" instead of a generic timeout.
      return json({ error: 'Origin not allowed' }, 403, origin ? {
        'Access-Control-Allow-Origin': origin,
        'Vary': 'Origin',
      } : {});
    }

    if (path === '/health') {
      return json({ ok: true, service: 'sharetext-signaling-cf' }, 200, cors);
    }

    if (path === '/ws') {
      if (!(await rateLimited(env, 'ws', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const roomId = url.searchParams.get('room');
      if (!roomId || !UUID_RE.test(roomId)) return json({ error: 'invalid room' }, 400, cors);
      const id = env.ROOMS.idFromName(roomId);
      return env.ROOMS.get(id).fetch(request);
    }

    if (path === '/lobby') {
      // Nearby-device presence pool — a second, tiny WebSocket for devices
      // that are merely open on the landing page. Same origin checks and
      // rate limiting as the room socket.
      if (!(await rateLimited(env, 'ws', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      // One Lobby per NETWORK, not one per planet. The IP never leaves this
      // function: it is hashed into a shard id and dropped.
      const secret = await lobbySecret(env);
      if (!secret) return json({ error: 'Nearby is temporarily unavailable. Try again shortly.' }, 503, cors);
      const shard = await shardFor(clientIp(request), secret);
      const id = env.LOBBY.idFromName('lobby:' + shard);
      return env.LOBBY.get(id).fetch(request);
    }

    if (path === '/lookup' && request.method === 'POST') {
      return lookup(request, env, cors);
    }

    // ── Temporary Spaces (F14) ───────────────────────────────────────────
    // One Durable Object per space, named by the space id in the path.
    // Every space request is origin-checked and rate-limited (per-scope
    // limits in registry.ts); the Space DO authorizes the bearer token.
    // ── Space codes (F21) ────────────────────────────────────────────────
    // Availability check for the create flow. Lives on a dedicated Registry
    // singleton; rate-limited with its own generous-but-bounded scope.
    if (path === '/space-code/check' && request.method === 'GET') {
      if (!(await rateLimited(env, 'space-code', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const code = url.searchParams.get('code') || '';
      const validShape = isValidSpaceCode(normalizeSpaceCode(code));
      if (validShape) {
        const guard = await discoveryGuardAttempt(request, env, cors, 'space-code');
        if (guard) return guard;
      }
      const stub = env.REGISTRY.get(env.REGISTRY.idFromName('space-codes'));
      const res = await stub.fetch(new Request('https://internal/space-code/check?code=' + encodeURIComponent(code)));
      if (validShape && res.status === 200) {
        try {
          const outcome = await res.clone().json() as { available?: unknown };
          if (outcome.available === false) await discoveryGuardHit(request, env, 'space-code');
        } catch {
          // A malformed internal answer is conservatively treated as a miss.
        }
      }
      return new Response(res.body, {
        status: res.status,
        headers: {
          'content-type': 'application/json',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'strict-transport-security': 'max-age=63072000; includeSubDomains',
          ...cors,
        },
      });
    }

    // Join by human code: resolve the code in the Registry (no oracle —
    // invalid shape, unknown code, and expired space answer identically),
    // then hand off to the space's DO /code-join which completes the join
    // with the stored access token and returns the same snapshot a link
    // join produces (+ x-space-token so the device can rejoin later).
    // What this deployment can honestly promise. R2 remains the preferred
    // backing store when bound, but direct Space uploads also have the
    // DO-native chunked fallback built into every Space object. Keep the two
    // sources of capability explicit: files are on when either backing store
    // is available — and the fallback is always available.
    if (path === '/space/capabilities' && request.method === 'GET') {
      const bucketFiles = Boolean(env.SPACE_BUCKET);
      const doFallbackFiles = true;
      return json({ files: bucketFiles || doFallbackFiles }, 200, cors);
    }

    if (path === '/space/join-code' && request.method === 'POST') {
      if (!(await rateLimited(env, 'space-code', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const parsed = await readJsonCapped<{ code?: unknown; signPub?: unknown }>(request, 2048);
      if (!parsed.ok) {
        return json({ error: 'No space with that code is open right now.' }, parsed.reason === 'too_large' ? 413 : 404, cors);
      }
      if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
        return json({ error: 'No space with that code is open right now.' }, 404, cors);
      }
      const body = parsed.value;
      if (typeof body.code !== 'string') {
        return json({ error: 'No space with that code is open right now.' }, 404, cors);
      }
      const validShape = isValidSpaceCode(normalizeSpaceCode(body.code));
      if (validShape) {
        const guard = await discoveryGuardAttempt(request, env, cors, 'space-code');
        if (guard) return guard;
      }
      const stub = env.REGISTRY.get(env.REGISTRY.idFromName('space-codes'));
      const lookup = await stub.fetch(new Request('https://internal/space-code/lookup', {
        method: 'POST',
        body: JSON.stringify({ code: body.code, ip: edgeClientIp(request) }),
      }));
      if (lookup.status === 429) return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      if (lookup.status !== 200) {
        return json({ error: 'No space with that code is open right now.' }, 404, cors);
      }
      const found = (await lookup.json()) as { spaceId?: string };
      if (!found.spaceId || !UUID_RE.test(found.spaceId)) {
        return json({ error: 'No space with that code is open right now.' }, 404, cors);
      }
      // The outer body was already consumed by the bounded reader above — build
      // the internal request from the parsed code instead of reusing the
      // (spent) original stream, which throws "Can't read from request stream".
      const internal = new Request('https://internal/space/' + found.spaceId + '/code-join', {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify({ code: body.code, ...(typeof body.signPub === 'string' ? { signPub: body.signPub } : {}) }),
      });
      const id = env.SPACES.idFromName(found.spaceId.toLowerCase());
      const res = await env.SPACES.get(id).fetch(internal);
      if (validShape && res.ok) await discoveryGuardHit(request, env, 'space-code');
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      out.headers.set('Access-Control-Expose-Headers', 'x-space-token');
      return out;
    }

    if (path.startsWith('/space/')) {
      if (!(await rateLimited(env, 'space', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      // The per-space API lives on sub-paths ("/space/<id>/create",
      // "/space/<id>/items/text", ...) — the id must be followed by an
      // optional tail, not anchored at the end of the path. The old "$"-anchored
      // form 404'd every sub-route, which no local suite caught because they
      // drive the DO or the Node dev backend directly, never this router.
      const m = path.match(/^\/space\/([0-9a-f-]{36})(\/.*)?$/i);
      if (!m) return json({ error: 'Not found' }, 404, cors);
      // Only the verified /space/join-code handler may dispatch this DO route.
      let decodedTail = m[2] || '';
      try { decodedTail = decodeURIComponent(decodedTail); } catch { /* invalid escapes cannot name a route */ }
      if (/^\/+code-join\/*$/i.test(decodedTail)) {
        await request.body?.cancel();
        return json({ error: 'Not found' }, 404, cors);
      }
      // Reject obviously oversized bounded-control bodies at the edge before
      // forwarding. Streaming file bodies are the exceptions: direct uploads
      // have their product cap, while multipart parts stream straight through
      // to R2. A missing/lying Content-Length is still caught inside the DO by
      // the streaming capped readers; this header check is the early exit.
      const tail = (m[2] || '/').toLowerCase();
      if (request.method !== 'GET' && request.method !== 'DELETE') {
        let edgeBodyMax: number | null = 1024 * 1024;
        if (tail.endsWith('/items/text')) edgeBodyMax = 1024 * 1024 + 8192;
        else if (tail.endsWith('/items/file/init')) edgeBodyMax = 8192;
        else if (tail.endsWith('/items/file/direct')) edgeBodyMax = 90 * 1024 * 1024;
        else if (tail.endsWith('/items/file/part')) edgeBodyMax = null;
        const declared = Number(request.headers.get('content-length') ?? '0');
        if (edgeBodyMax !== null && Number.isFinite(declared) && declared > edgeBodyMax) {
          await request.body?.cancel();
          return json({ error: 'That request is too large.' }, 413, cors);
        }
      }

      // /join, /close and /heartbeat have no semantic body. Canonicalize it to
      // the exact '{}' v2 clients sign, while still consuming the original body —
      // an end-to-end-unread body makes the
      // wrangler dev loopback proxy error after the response is sent (real
      // Cloudflare discards unread bodies; only the local proxy trips on it).
      let internal: Request;
      if (request.method === 'POST' && (tail === '/join' || tail === '/close' || tail === '/heartbeat')) {
        await request.body?.cancel();
        const headers = new Headers(request.headers);
        headers.delete('content-length');
        internal = new Request('https://internal' + path + url.search, {
          method: request.method,
          headers,
          body: '{}',
        });
      } else {
        // Rewrite the internal URL so the DO sees the per-space path tail.
        internal = new Request('https://internal' + path + url.search, request);
      }
      const id = env.SPACES.idFromName(m[1].toLowerCase());
      const res = await env.SPACES.get(id).fetch(internal);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      out.headers.set('Access-Control-Expose-Headers', 'x-space-token');
      return out;
    }

    // ── Circle (M3): linked-device mailbox ─────────────────────────────
    // One Durable Object per circle. Every request is origin-checked and
    // rate-limited by IP here; the DO authenticates the device signature.
    // The server never holds a key, so these routes are a post office: they
    // move sealed bytes and signed statements, and nothing else.
    // Public, unauthenticated, and deliberately boring: what the mailbox can
    // hold, how long it keeps it, and whether push is configured on this
    // deployment. The UI shows these numbers instead of inventing them.
    if (path === '/circle/capabilities' && request.method === 'GET') {
      return json({
        version: 'circle-1',
        hopVersion: 3,
        maxChunkBytes: CIRCLE_LIMITS.chunkBytes,
        chunksPerItem: CIRCLE_LIMITS.chunksPerItem,
        itemsPerCircle: CIRCLE_LIMITS.itemsPerCircle,
        itemTtlDays: Math.round(CIRCLE_LIMITS.itemTtlMs / 86_400_000),
        membersPerCircle: CIRCLE_LIMITS.membersPerCircle,
        bytesPerCircle: CIRCLE_LIMITS.bytesPerCircle,
        bytesPerOwner: CIRCLE_LIMITS.bytesPerOwner,
        circlesPerOwner: CIRCLE_LIMITS.circlesPerOwner,
        idleDays: Math.round(CIRCLE_LIMITS.idleMs / 86_400_000),
        live: true,
        push: !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT),
        pushKey: env.VAPID_PUBLIC_KEY ?? null,
        heavyDay: false,
      }, 200, cors);
    }

    if (path.startsWith('/circle/')) {
      if (!(await rateLimited(env, 'circle', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const m = path.match(/^\/circle\/([0-9a-f-]{36})(\/.*)?$/i);
      if (!m) return json({ error: 'Not found' }, 404, cors);
      // Circle creation is intentionally unauthenticated-as-member (the first
      // device is what creates the mailbox), so it gets a much tighter edge
      // budget than ordinary signed chunk traffic. Without it, one IP could
      // mint idle metadata-only circles for weeks even though every byte-bearing
      // circle is inside the owner quota.
      const circleTail = (m[2] || '/').toLowerCase();
      if (request.method === 'POST' && /^\/create\/?$/.test(circleTail)
        && !(await rateLimited(env, 'circle-create', clientIp(request)))) {
        return json({ error: 'Too many new circles. Wait and try again.' }, 429, cors);
      }
      // Every non-live Circle body is bounded by one sealed chunk plus a small
      // transport allowance. Reject a truthful oversized Content-Length here;
      // the DO's streaming reader remains authoritative when the header lies.
      if (request.method !== 'GET' && request.method !== 'DELETE') {
        const declared = Number(request.headers.get('content-length') ?? '0');
        if (Number.isFinite(declared) && declared > CIRCLE_LIMITS.bodyBytes) {
          await request.body?.cancel();
          return json({ error: 'TOO_LARGE' }, 413, cors);
        }
      }
      // Forward a keyed hash of the client IP — never the raw address — so the
      // Circle object can charge gross accepted bytes to the per-IP ledger.
      // The ledger is how abuse gets measured before any enforcement is sized;
      // when no secret is available the header is simply absent and the circle
      // charges nothing. Observation degrades, traffic never does.
      const internal = new Request('https://internal' + path + url.search, request);
      const circleSecret = await lobbySecret(env);
      if (circleSecret) {
        const ip = clientIp(request);
        if (ip) internal.headers.set('x-st-circle-ip', await sha256Hex('ci:v1:ip:' + circleSecret + ':' + ip));
      }
      const id = env.CIRCLES.idFromName(m[1].toLowerCase());
      if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
        // WebSocket handshakes follow the same origin policy as /ws, and a 101
        // is not a writable Response object - copying it or adding CORS would
        // destroy the upgrade.
        if (!originAllowed(request, env)) return json({ error: 'Origin not allowed' }, 403);
        return env.CIRCLES.get(id).fetch(internal);
      }
      const res = await env.CIRCLES.get(id).fetch(internal);
      // The DO speaks plain JSON; the browser needs the origin headers too, or
      // every mailbox call from the app fails at the CORS step.
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    }

    if (path === '/space-ws') {
      // Space live updates: one WebSocket per device per space.
      if (!(await rateLimited(env, 'ws', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const spaceId = url.searchParams.get('space');
      if (!spaceId || !UUID_RE.test(spaceId)) return json({ error: 'invalid space' }, 400, cors);
      const id = env.SPACES.idFromName(spaceId.toLowerCase());
      return env.SPACES.get(id).fetch(request);
    }

    if (path === '/resolve-short' && request.method === 'POST') {
      return resolveShort(request, env, cors);
    }

    if (path === '/api/push' && request.method === 'POST') {
      return push(request, env, cors);
    }

    if (path === '/api/event' && request.method === 'POST') {
      // Product telemetry & private usage insights — single whitelisted event
      // name (text/plain) or a small JSON { counts } batch. Same anonymity
      // contract as the internal metrics pipeline; rate limited per IP.
      if (!(await rateLimited(env, 'event', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const body = await readBodyCapped(request, EVENT_BODY_MAX);
      if (!body.ok && body.reason === 'too_large') return json({ error: 'Too large' }, 413, cors);
      const raw = body.ok ? new TextDecoder().decode(body.bytes) : '';
      const counts = parseClientEventBody(raw);
      if (!counts) return json({ error: 'Bad request' }, 400, cors);
      const stub = env.METRICS.get(env.METRICS.idFromName('metrics'));
      await stub.fetch(new Request('https://internal/event', {
        method: 'POST',
        body: JSON.stringify({ counts }),
      }));
      return new Response(null, {
        status: 204,
        headers: {
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'strict-transport-security': 'max-age=63072000; includeSubDomains',
          ...cors,
        },
      });
    }

    if (path === '/metrics') {
      // Anonymous aggregate counters (see metrics.ts). Optional bearer gate so
      // operators can keep volumes private if they want to.
      const token = env.METRICS_TOKEN;
      if (token && request.headers.get('authorization') !== 'Bearer ' + token) {
        return json({ error: 'unauthorized' }, 401, cors);
      }
      const stub = env.METRICS.get(env.METRICS.idFromName('metrics'));
      const res = await stub.fetch(new Request('https://internal/metrics'));
      return new Response(res.body, {
        status: res.status,
        headers: {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          ...cors,
        },
      });
    }

    if (path === '/rating' && request.method === 'POST') {
      if (!(await rateLimited(env, 'rating', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      const ratingBody = await readJsonCapped<{ stars?: unknown }>(request, 1024);
      const stars = ratingBody.ok ? ratingBody.value.stars : undefined;
      if (typeof stars !== 'number' || !Number.isInteger(stars) || stars < 1 || stars > 5) {
        return json({ error: 'BAD_RATING' }, 400, cors);
      }
      const rateRes = await env.STATS.get(env.STATS.idFromName('stats')).fetch(new Request('https://internal/rate', {
        method: 'POST',
        body: JSON.stringify({ stars }),
      }));
      statsCache = null;
      if (!rateRes.ok) return json({ error: 'FAILED' }, 502, cors);
      const payload = await rateRes.json() as { average: number | null; count: number };
      return json({ average: payload.average, count: payload.count }, 200, cors);
    }

    if (path === '/stats') {
      // Live seated-device count for the landing-page social-proof widget
      // (see stats.ts). Public by design — it reveals only aggregate
      // numbers, never room ids, codes, or IPs. Still limited: the landing
      // polls it, so the budget is generous, but a scraper cannot use it as
      // a free compute/no-cost loop against two Durable Objects.
      if (!(await rateLimited(env, 'stats', clientIp(request)))) {
        return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
      }
      // The Stats DO also carries roomsCreated (cached from Metrics) so the
      // landing tracker can show "N rooms made".
      const now = Date.now();
      if (statsCache && now - statsCache.at < STATS_CACHE_MS) return json(statsCache.payload, 200, cors);
      const statsRes = await env.STATS.get(env.STATS.idFromName('stats')).fetch(new Request('https://internal/stats'));
      let payload: Record<string, unknown> = {};
      try { payload = await statsRes.json() as Record<string, unknown>; } catch { /* keep defaults */ }
      if (statsRes.ok) statsCache = { at: now, payload };
      return json(payload, statsRes.status, cors);
    }

    return json({
      name: 'sharetext-signaling',
      endpoints: ['/health', '/ws', '/lookup', '/resolve-short', '/api/push', '/api/event', '/space-code/check', '/space/join-code', '/space/:id/*', '/space-ws', '/rating'],
    }, 200, cors);
  },
};

export default {
  /**
   * An uncaught error used to leave as Cloudflare's bare "error code: 1101"
   * with no CORS headers. A browser reports that as a network failure, so the
   * app told people to check their internet while the service was down. This
   * answers in JSON the app can read, and says so when the free daily quota
   * has run out.
   */
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await routes.fetch(request, env);
    } catch (err) {
      const over = /free tier|Exceeded allowed/i.test(String((err as Error)?.message ?? ''));
      workerError('[worker] failed', over ? 'over capacity' : 'error');
      return json(
        { error: over ? 'OVER_CAPACITY' : 'FAILED' },
        over ? 503 : 500,
        corsHeaders(request.headers.get('Origin'), allowedOrigins(env)),
      );
    }
  },
} satisfies ExportedHandler<Env>;

/**
 * Agent push API — a script or AI agent pushes text (or a small file) into a
 * room using the room secret as a bearer credential. Canonicalizes JSON and
 * raw-binary bodies into one internal JSON request to the room's Durable
 * Object, which validates the secret and fans the message out to every seated
 * device (see Room.handlePush).
 */
async function push(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  if (!(await rateLimited(env, 'push', clientIp(request)))) {
    return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
  }
  const auth = request.headers.get('authorization') || '';
  const secret = auth.startsWith('Bearer ') ? auth.slice(7) : '';

  const ct = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  let roomId = '';
  let body: string;

  try {
    if (ct === 'application/json') {
      // 8 MiB of binary is ~10.7 MiB of base64; 12 MiB is the small,
      // deliberate transport ceiling for that honest maximum plus JSON keys.
      const read = await readJsonCapped<{ roomId?: unknown; text?: unknown; name?: unknown; mimeType?: unknown; dataBase64?: unknown }>(request, 12 * 1024 * 1024);
      if (!read.ok) {
        return json({ error: read.reason === 'too_large' ? 'File must be between 1 byte and 8 MB.' : 'Bad request' }, read.reason === 'too_large' ? 413 : 400, cors);
      }
      const parsed = read.value;
      if (typeof parsed.roomId !== 'string') return json({ error: 'Bad request' }, 400, cors);
      roomId = parsed.roomId;
      if (typeof parsed.text === 'string' && parsed.text.trim().length > 0) {
        body = JSON.stringify({ roomId, text: parsed.text.slice(0, 256 * 1024) });
      } else if (typeof parsed.name === 'string' && typeof parsed.dataBase64 === 'string') {
        body = JSON.stringify({
          roomId,
          name: parsed.name.slice(0, 200),
          mimeType: typeof parsed.mimeType === 'string' ? parsed.mimeType.slice(0, 100) : 'application/octet-stream',
          dataBase64: parsed.dataBase64,
        });
      } else {
        return json({ error: 'Bad request. Send { roomId, text } or { roomId, name, dataBase64 }.' }, 400, cors);
      }
    } else if (ct === 'application/octet-stream') {
      const url = new URL(request.url);
      const rid = url.searchParams.get('roomId');
      if (typeof rid !== 'string') return json({ error: 'Bad request. Use ?roomId=... with a binary body.' }, 400, cors);
      roomId = rid;
      const read = await readBodyCapped(request, 8 * 1024 * 1024);
      if (!read.ok) {
        return json({ error: read.reason === 'too_large' ? 'File must be between 1 byte and 8 MB.' : 'Bad request' }, read.reason === 'too_large' ? 413 : 400, cors);
      }
      if (read.bytes.byteLength === 0) {
        return json({ error: 'File must be between 1 byte and 8 MB.' }, 400, cors);
      }
      let bin = '';
      const bytes = read.bytes;
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      body = JSON.stringify({
        roomId,
        name: (request.headers.get('x-file-name') || 'file').slice(0, 200),
        mimeType: (request.headers.get('x-file-mime') || 'application/octet-stream').slice(0, 100),
        dataBase64: btoa(bin),
      });
    } else {
      return json({ error: 'Bad request. Use Content-Type: application/json or application/octet-stream.' }, 400, cors);
    }
  } catch {
    return json({ error: 'Bad request' }, 400, cors);
  }

  if (!UUID_RE.test(roomId)) return json({ error: 'Bad request' }, 400, cors);
  if (!secret) return json({ error: 'Missing Authorization: Bearer <secret> header.' }, 401, cors);

  const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  try {
    const res = await stub.fetch(
      new Request('https://internal/push', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
        body,
      })
    );
    return new Response(res.body, {
      status: res.status,
      headers: {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'strict-transport-security': 'max-age=63072000; includeSubDomains',
        ...cors,
      },
    });
  } catch {
    return json({ error: "Couldn't reach the room." }, 503, cors);
  }
}

/** Best-effort client IP: Cloudflare always sets cf-connecting-ip in
 *  production; local/dev requests fall back to x-forwarded-for. Loopback is
 *  reported as 'unknown': workerd hands every local request a real loopback
 *  address, which made every browser gate on one machine share a single
 *  30-connection-per-minute ws budget — the 429 starvation that flaked CI.
 *  A loopback client can never be real traffic at the Cloudflare edge, and
 *  rate-limit gates spoof explicit non-loopback IPs, so nothing protective
 *  is lost. */
function edgeClientIp(request: Request): string {
  const cf = (request.headers.get('cf-connecting-ip') || '').trim();
  return cf && !isLoopback(cf) ? cf.slice(0, 64) : '';
}

function clientIp(request: Request): string {
  const cf = edgeClientIp(request);
  if (cf) return cf;
  if ((request.headers.get('cf-connecting-ip') || '').trim()) return 'unknown';
  const xff = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  if (xff) return isLoopback(xff) ? 'unknown' : xff.slice(0, 64);
  return 'unknown';
}

function isLoopback(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').trim().toLowerCase();
  return clean === '::1' || clean.startsWith('127.') || clean === 'localhost';
}

/** Bounded per-IP rate limit via the current-day Registry shard. Skipped when
 *  no real client IP is visible (local tests, non-CF origins) — the limits
 *  only protect real traffic, never break shared or IP-less environments.
 *  Documented limits live in registry.ts RATE_LIMITS.
 *
 *  The Registry stays the single counter, but hands this isolate a small
 *  lease of attempts per call instead of one, and its "no" is remembered
 *  until the window resets — so most requests skip the Durable Object hop
 *  while the per-window total can never exceed the limit. */
async function rateLimited(env: Env, scope: string, ip: string): Promise<boolean> {
  if (!ip || ip === 'unknown') return true;
  const key = scope + ':' + ip;
  const now = Date.now();
  const held = rateLeases.get(key);
  const live = held && now < held.resetAt ? held : null;
  if (live) {
    if (live.tokens > 0) { live.tokens--; live.used++; return true; }
    if (live.exhausted) return false;
  }
  // Ask for as many attempts as this isolate has already spent for this key
  // this window (at least one). A visitor whose requests scatter across
  // isolates leases one at a time, so nothing is stranded where they never
  // return; only a key that keeps landing here earns bigger leases.
  const used = live?.used ?? 0;
  // The day shard resets its counters at UTC midnight, which is fine for
  // per-minute and per-hour scopes but quietly shortens the rating scope's
  // 24-hour window. Ratings are rare (five a day at most), so they lease
  // from one stable object instead — the window the limit promises is the
  // window the caller gets.
  const shard = scope === 'rating' ? 'registry-rating' : 'registry-' + dayKey();
  const stub = env.REGISTRY.get(env.REGISTRY.idFromName(shard));
  const res = await stub.fetch(
    new Request('https://internal/rate-lease', {
      method: 'POST',
      body: JSON.stringify({ ip, scope, want: Math.max(1, used) }),
    })
  );
  if (res.status !== 200) return false;
  const out = (await res.json()) as { granted?: number; resetAt?: number };
  const granted = Math.max(0, Math.floor(Number(out.granted) || 0));
  const resetAt = Number(out.resetAt) || now;
  if (rateLeases.size >= RATE_LEASES_MAX) {
    for (const [k, v] of rateLeases) if (now >= v.resetAt) rateLeases.delete(k);
    // Dropping a live lease only forfeits attempts already counted.
    if (rateLeases.size >= RATE_LEASES_MAX) rateLeases.clear();
  }
  const sameWindow = live && live.resetAt === resetAt;
  rateLeases.set(key, {
    tokens: Math.max(0, granted - 1),
    used: (sameWindow ? used : 0) + (granted > 0 ? 1 : 0),
    resetAt,
    exhausted: granted === 0,
  });
  return granted > 0;
}

/** Adaptive proof-of-work gate for low-entropy public discovery capabilities.
 *  A 428 response is a solvable challenge, not a refusal; guard outages fail
 *  closed because otherwise the scan budget silently disappears. */
async function discoveryGuardAttempt(request: Request, env: Env, cors: Record<string, string>, scope: DiscoveryScope): Promise<Response | null> {
  const ip = clientIp(request);
  if (!ip || ip === 'unknown') return null;
  let res: Response;
  try {
    const stub = env.REGISTRY.get(env.REGISTRY.idFromName('discovery-guard'));
    res = await stub.fetch(new Request('https://internal/discovery-guard/attempt', {
      method: 'POST',
      body: JSON.stringify({ scope, ip, proof: request.headers.get(DISCOVERY_PROOF_HEADER) || undefined }),
    }));
  } catch {
    return json({ error: 'Discovery is temporarily unavailable. Try again.' }, 503, cors);
  }
  if (res.status === 200) return null;
  if (res.status === 428) {
    return new Response(await res.text(), {
      status: 428,
      headers: {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'strict-transport-security': 'max-age=63072000; includeSubDomains',
        ...cors,
      },
    });
  }
  return json({ error: 'Discovery is temporarily unavailable. Try again.' }, 503, cors);
}

async function discoveryGuardHit(request: Request, env: Env, scope: DiscoveryScope): Promise<void> {
  const ip = clientIp(request);
  if (!ip || ip === 'unknown') return;
  try {
    const stub = env.REGISTRY.get(env.REGISTRY.idFromName('discovery-guard'));
    await stub.fetch(new Request('https://internal/discovery-guard/hit', {
      method: 'POST',
      body: JSON.stringify({ scope, ip }),
    }));
  } catch {
    // A missing credit is conservative: the scan meter stays high.
  }
}

/** Resolve a 6-digit code → roomId via the day-sharded Registry. */
async function lookup(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  if (!(await rateLimited(env, 'lookup', clientIp(request)))) {
    return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
  }
  const parsed = await readJsonCapped<{ code?: unknown }>(request, 1024);
  if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'Too large' : 'Invalid or expired code' }, parsed.reason === 'too_large' ? 413 : 404, cors);
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return json({ error: 'Bad request' }, 400, cors);
  }
  const body = parsed.value;
  if (typeof body.code !== 'string') {
    return json({ error: 'Bad request' }, 400, cors);
  }
  if (!/^\d{6}$/.test(body.code)) {
    return json({ error: 'Invalid or expired code' }, 404, cors);
  }
  const guard = await discoveryGuardAttempt(request, env, cors, 'room-code');
  if (guard) return guard;
  const days = new Set([dayKey(), dayKey(Date.now() - 24 * 60 * 60 * 1000)]);
  for (const day of days) {
    const stub = env.REGISTRY.get(env.REGISTRY.idFromName('registry-' + day));
    const res = await stub.fetch(
      new Request('https://internal/lookup', {
        method: 'POST',
        body: JSON.stringify({ code: body.code }),
      })
    );
    if (res.status === 200) {
      const found = (await res.json()) as { roomId?: string };
      if (found.roomId) {
        await discoveryGuardHit(request, env, 'room-code');
        return json({ roomId: found.roomId }, 200, cors);
      }
    }
  }
  return json({ error: 'Invalid or expired code' }, 404, cors);
}

/** Resolve a stable /s/<code> share link → room credentials via the Registry. */
async function resolveShort(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  if (!(await rateLimited(env, 'resolve-short', clientIp(request)))) {
    return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
  }
  const parsed = await readJsonCapped<{ code?: unknown }>(request, 1024);
  if (!parsed.ok) return json({ error: parsed.reason === 'too_large' ? 'Too large' : 'Invalid link' }, parsed.reason === 'too_large' ? 413 : 404, cors);
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return json({ error: 'Bad request' }, 400, cors);
  }
  const body = parsed.value;
  if (typeof body.code !== 'string') {
    return json({ error: 'Bad request' }, 400, cors);
  }
  if (!/^[0-9a-f]{8}$/i.test(body.code)) {
    return json({ error: 'Invalid link' }, 404, cors);
  }
  const guard = await discoveryGuardAttempt(request, env, cors, 'short-link');
  if (guard) return guard;
  const days = new Set([dayKey(), dayKey(Date.now() - 24 * 60 * 60 * 1000)]);
  for (const day of days) {
    const stub = env.REGISTRY.get(env.REGISTRY.idFromName('registry-' + day));
    const res = await stub.fetch(
      new Request('https://internal/resolve-short', {
        method: 'POST',
        body: JSON.stringify({ code: body.code, ip: edgeClientIp(request) }),
      })
    );
    if (res.status === 429) return json({ error: 'Too many attempts. Wait a moment and try again.' }, 429, cors);
    if (res.status === 200) {
      const found = (await res.json()) as { roomId?: string; secret?: string; createdAt?: number; credentialVersion?: number };
      if (found.roomId && (found.secret || found.credentialVersion === 2)) {
        await discoveryGuardHit(request, env, 'short-link');
        return json({
          roomId: found.roomId,
          createdAt: found.createdAt,
          ...(found.credentialVersion === 2 ? { credentialVersion: 2 } : { secret: found.secret }),
        }, 200, cors);
      }
    }
  }
  return json({ error: 'Invalid link' }, 404, cors);
}
