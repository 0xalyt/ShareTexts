import { DeferredSocket } from './deferredSocket';
import { devLog } from './devlog';
import { diag } from './diag';
import { logError, logInfo, logWarn, redactUrl } from './logRedaction';
import en from './messages/en';
import { ciWorker } from './ciWorker';

export { devLog };

/**
 * The signaling surface the app consumes. Both transports — socket.io
 * (Node server) and CloudflareSocket (Workers + Durable Objects) — satisfy it,
 * so SessionContext and the WebRTC layer never care which one is in use.
 */
export interface SignalingSocket {
  cancelPendingJoin?: () => void;
  dispose?(): void;
  disconnect?(): unknown;
  connected: boolean;
  /** Room commands open their own connection; they need no live socket first. */
  readonly connectsOnDemand?: boolean;
  /** True only when the room-scoped signaling/relay socket is open. Transports
   *  without a separate room socket may omit this; callers fall back to
   *  `connected`. This is evidence for the canonical room connection model. */
  roomTransportReady?(): boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
  off(event: string, listener?: (...args: any[]) => void): unknown;
  emit(event: string, ...args: any[]): unknown;
  /** Await real relay flush, not just a local WebSocket enqueue. */
  sendRelay?(payload: { roomId: string; to?: string; data: string | ArrayBuffer }, signal?: AbortSignal): Promise<void>;
  /** Largest binary relay frame the current signaling Worker accepts. */
  relayBinaryFrameLimit?(): number | Promise<number>;
  /** Boot-probe redirect: point the live transport at the current worker.
   *  Only the Cloudflare transport implements it. */
  retarget?(endpoint: string): void;
  refreshCode?(roomId: string, secret: string, proofPayload?: Record<string, unknown>): Promise<{ success: boolean; createdAt?: number }>;
  rotateLink?(roomId: string, payload: Record<string, unknown>): Promise<{ success: boolean }>;
}

const isProd = !import.meta.env.DEV;

/** The ONE signaling worker (P4 STEP 1b).
 *  `alighttt` is the Cloudflare account's workers.dev subdomain — a different
 *  namespace from the GitHub/X handle (0xalyt). Verified 2026-11-03:
 *  sharetext-signaling.alighttt.workers.dev answers /health and /stats;
 *  sharetext-signaling.0xalyt.workers.dev is NXDOMAIN and
 *  …0lighttt… / …garv29devra… were retired. Keep exactly one host here: the
 *  boot probe can only pick a worker it can actually reach, and a dead
 *  fallback costs a failed probe on every load. */
export const SIGNALING_WORKER = 'https://sharetext-signaling.alighttt.workers.dev';

/** Same host, kept as a list because the probe walks candidates. */
const CF_FALLBACKS = ciWorker ? [ciWorker] : [SIGNALING_WORKER];

/**
 * Fetch the CURRENT worker's /stats — a cheap, CORS-enabled, version-bearing
 * liveness+capability check. Resolves null when unreachable/blocked. The
 * budget is generous (3.5s): on a weak network even a health probe can take
 * seconds, and aborting early means falsely keeping a stale worker.
 */
async function probeWorker(base: string, timeoutMs = 3500): Promise<{ users?: number; roomsCreated?: number } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(base + '/stats', { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && typeof data === 'object' && (typeof (data as any).users === 'number' || typeof (data as any).roomsCreated === 'number')) {
      return data as { users?: number; roomsCreated?: number };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Self-healing endpoint selection. A build bakes ONE worker URL in, but a
 * Vercel dashboard env var can override it with an older deploy — the app
 * then runs a protocol/feature mismatch for weeks unnoticed (blank stats
 * tracker, room-create failures). At boot — BEFORE any socket is created —
 * we probe the baked worker's /stats; if it doesn't answer with the current
 * capability set, we try the known fallbacks and remember the winner. The
 * redirect must happen before getSocket() is first called; later calls are
 * no-ops (the singleton already exists).
 *
 * In dev (same-origin socket.io) this is a no-op.
 */
let activeCfBase: string | null = null;
let redirectPromise: Promise<void> | null = null;
let bootStats: { data: { users?: number; roomsCreated?: number }; at: number } | null = null;
let localRoomsCreated = 0;
const roomCreatedListeners = new Set<(count: number) => void>();

/** The /stats body the boot probe just read from the selected worker, once —
 *  reused by LandingActivity instead of fetching /stats a second time on page
 *  load, even when the below-the-fold chunk mounts later. */
export function takeBootStats(): { users?: number; roomsCreated?: number } | null {
  const s = bootStats;
  bootStats = null;
  return s ? s.data : null;
}

/** Record one server-acknowledged room creation in this tab so LandingActivity
 *  reflects rooms created here without extra /stats traffic. */
export function noteRoomCreated(): void {
  localRoomsCreated += 1;
  for (const listener of roomCreatedListeners) listener(localRoomsCreated);
}

export function onLocalRoomCreated(listener: (count: number) => void): () => void {
  roomCreatedListeners.add(listener);
  listener(localRoomsCreated);
  return () => { roomCreatedListeners.delete(listener); };
}

async function selectBestCloudflareBase(): Promise<void> {
  if (mode !== 'cloudflare' || !url) return;
  const bakedBase = url.replace(/\/+$/, '').replace(/\/ws$/i, '');
  // A build pointed at a local worker belongs to a developer or a gate. It
  // must never fall back to the production worker, or spend its daily quota.
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(bakedBase);
  const candidates = local ? [bakedBase] : [bakedBase, ...CF_FALLBACKS.filter(f => f !== bakedBase)];
  // NB: map(base => probeWorker(base)) — passing probeWorker directly would
  // feed the array INDEX into the timeoutMs parameter (0ms, 1ms), aborting
  // every probe before the request even leaves the page.
  let results = await Promise.all(candidates.map((b) => probeWorker(b)));
  // A weak network can starve even a 3.5s probe (cold DNS, TLS handshakes).
  // One second round for the candidates that answered null before declaring
  // the baked worker current — a false "current" costs weeks of breakage.
  if (!results.some(r => r && typeof r.roomsCreated === 'number')) {
    results = await Promise.all(candidates.map((b) => probeWorker(b)));
  }
  const idx = results.findIndex(r => r && typeof r.roomsCreated === 'number');
  const won = results[Math.max(idx, 0)];
  bootStats = won ? { data: won, at: Date.now() } : null;
  if (idx > 0) {
    activeCfBase = candidates[idx];
    logWarn('[ShareTexts] signaling worker redirect:', redactUrl(bakedBase), '→', redactUrl(activeCfBase));
    diag('transport.redirect', true, `${redactUrl(bakedBase)} -> ${redactUrl(activeCfBase)}`);
    // The probe can lose the race against the first getSocket() call (the
    // lobby mounts on page load). If the singleton already exists — and it
    // is dialing the stale worker — retarget it NOW so the lobby re-dials
    // against the current worker and the stats tracker follows.
    if (activeCfBase) instance?.retarget?.(activeCfBase);
  } else {
    // Baked worker is current (or nothing answered — keep the baked URL;
    // the ordinary connect-time error paths handle that honestly).
    activeCfBase = null;
  }
}

/** Kick the boot probe once, from the first getSocket() call. Idempotent. */
let bootProbeDone = false;
/** True while an endpoint selection round is in flight (boot probe or a
 *  failure-triggered re-probe). kickEndpointProbe must not stack rounds. */
let probeInFlight = false;
function ensureEndpointSelected(): void {
  if (mode !== 'cloudflare' || bootProbeDone) return;
  bootProbeDone = true;
  probeInFlight = true;
  redirectPromise = selectBestCloudflareBase().finally(() => { probeInFlight = false; });
}

/**
 * Resolves when the boot-time endpoint probe has finished (or immediately,
 * when there is nothing to probe — same-origin/socket.io builds). HTTP
 * consumers that must read the SAME worker the transport landed on (the
 * live /stats widget) await this before their first fetch, so the tracker's
 * very first poll can't race the redirect and read a stale worker that
 * lacks the fields it needs (the "tracker stuck at the floor" bug).
 */
export function endpointSelectionSettled(): Promise<void> {
  if (mode !== 'cloudflare') return Promise.resolve();
  ensureEndpointSelected();
  return redirectPromise ?? Promise.resolve();
}

let lastProbeKick = 0;
/**
 * Re-run the endpoint probe when the transport itself reports the worker
 * unhealthy (repeated lobby/room dial failures). The boot probe can lose a
 * slow network; the failures are the evidence, so listen to them. Throttled
 * to one kick per 30s so a flaky network can't loop.
 *
 * (The original version early-returned while `redirectPromise` was non-null,
 * but the boot probe leaves that promise set forever — so this re-probe was
 * unreachable dead code and repeated failures never re-selected an endpoint.)
 */
export function kickEndpointProbe(): void {
  if (mode !== 'cloudflare' || !url || probeInFlight) return;
  const now = Date.now();
  if (now - lastProbeKick < 30_000) return;
  lastProbeKick = now;
  probeInFlight = true;
  redirectPromise = selectBestCloudflareBase().finally(() => { probeInFlight = false; });
}

/**
 * Resolve the signaling endpoint.
 *
 * Priority:
 *   1. CI local Worker opt-in → local Cloudflare transport
 *   2. VITE_SIGNALING_URL → canonical Worker in production, configured URL in dev
 *   3. VITE_SOCKET_URL → Node socket.io server when no Worker URL is set
 *   4. Neither set → canonical Worker in production, same-origin socket.io in dev
 *
 * Production safety: an explicit localhost in either env is refused loudly —
 * deployed builds never silently target localhost.
 */
function resolveEndpoints(): { mode: 'cloudflare' | 'socketio'; url?: string } {
  if (ciWorker) return { mode: 'cloudflare', url: ciWorker };
  const normalize = (v: string | undefined) => v?.replace(/\/+$/, '').trim();
  const cf = normalize(import.meta.env.VITE_SIGNALING_URL as string | undefined);
  const node = normalize(import.meta.env.VITE_SOCKET_URL as string | undefined);

  if (cf) {
    if (isProd && /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(cf)) {
      logError('[ShareTexts] VITE_SIGNALING_URL points at localhost in a production build — refusing. Deployed builds must use the real Cloudflare Worker (e.g. https://sharetext-signaling.<subdomain>.workers.dev).');
      return { mode: 'socketio', url: node };
    }
    // ONE WORKER (P4 STEP 1b). A hosting dashboard env var outlives the code
    // that set it: the deployed build kept baking a retired worker host, then
    // redirected to the live one on every boot, which split a room across two
    // Durable Object namespaces mid-handshake (messages stopped arriving while
    // pairing still worked). The canonical host wins; anything else is logged
    // once and ignored.
    if (isProd && cf !== SIGNALING_WORKER) {
      logInfo(`[ShareTexts] Ignoring non-canonical VITE_SIGNALING_URL (${redactUrl(cf)}); using ${SIGNALING_WORKER}.`);
      return { mode: 'cloudflare', url: SIGNALING_WORKER };
    }
    return { mode: 'cloudflare', url: cf };
  }

  if (node) {
    if (isProd && /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(node)) {
      logError('[ShareTexts] VITE_SOCKET_URL points at localhost in a production build — refusing. Deployed builds must use a real signaling server.');
      return { mode: 'socketio' };
    }
    return { mode: 'socketio', url: node };
  }

  if (isProd) return { mode: 'cloudflare', url: SIGNALING_WORKER };
  return { mode: 'socketio' };
}

const { mode, url } = resolveEndpoints();
// Start fetching before first paint; callers retain the synchronous socket API.
// Each transport is fetched only when its mode selected it. In particular the
// production Cloudflare default never downloads the socket.io client.
const cloudflareTransport = mode === 'cloudflare' ? import('./cloudflareSocket') : null;
const socketIoTransport = mode === 'socketio' ? import('socket.io-client') : null;
void cloudflareTransport?.catch(() => {});
void socketIoTransport?.catch(() => {});
devLog('Signaling transport:', mode, url || '(same origin)');
diag('transport.choose', true, `${mode}${url ? ' ' + url : ' (same origin)'}`);

/** Which signaling transport the build is using ('socketio' | 'cloudflare').
 *  Nearby discovery runs only on the socket.io transport; callers use this to
 *  degrade gracefully (hint line only) on the Cloudflare transport. */
export function signalingTransportMode(): 'cloudflare' | 'socketio' {
  return mode;
}

/**
 * Absolute URL of the agent push endpoint on the ACTIVE transport, for the
 * connect screen's "Send from your computer" curl command. Same-origin (dev /
 * self-hosted) resolves against window.location; the Cloudflare transport
 * uses the worker's base URL. Callers only use this in the browser.
 */
export function pushEndpoint(): string | null {
  if (mode === 'cloudflare' && url) {
    // Honor the boot-probe redirect: a curl against the stale worker would
    // 404 on new endpoints.
    const base = signalingHttpBase();
    return (base ?? url).replace(/\/+$/, '').replace(/\/ws$/i, '') + '/api/push';
  }
  if (typeof window === 'undefined') return null;
  return window.location.origin + '/api/push';
}

/**
 * Human-readable reason when a production build refused a localhost backend
 * and has no usable explicit fallback. Unset URLs use the canonical Worker.
 * Overrides are baked in at build time and require a rebuild to change.
 */
export function signalingConfigIssue(): string | null {
  if (import.meta.env.DEV) return null;
  if (mode === 'cloudflare' && url) return null;
  if (mode === 'socketio' && url) return null;
  return en['err.config'];
}

/**
 * Base URL of the ACTIVE signaling backend, for reachability probes and any
 * other HTTP call to the backend itself (e.g. the live /stats widget).
 * Null when the transport is same-origin socket.io (probe /health there).
 */
/** Telemetry hook: expose the active signaling HTTP base so the beacon
 *  follows the self-healing endpoint selection (see lib/telemetry.ts). */
export function signalingHttpBaseForTelemetry(): string | null {
  return signalingHttpBase();
}

export function signalingHttpBase(): string | null {
  if (mode === 'cloudflare' && url) {
    // The redirect, once chosen, is authoritative for HTTP too — the stats
    // widget must read the SAME worker the transport talks to.
    const base = activeCfBase ?? url;
    return base.replace(/\/+$/, '').replace(/\/ws$/i, '').replace(/^ws/, 'http');
  }
  if (mode === 'socketio' && url) return url;
  return typeof window === 'undefined' ? null : window.location.origin;
}

/**
 * Ask the ACTIVE signaling backend whether it is alive, so an error can say
 * "our service is down" instead of blaming the user's internet. Mirrors the
 * probe CloudflareSocket already runs for its own transport.
 *
 *   'ok'          /health answered — the service is up; the failure was local
 *                 (transport blocked, momentary drop)
 *   'down'        the service answered with an error or is unreachable
 *   'slow'        the probe itself timed out — network is struggling
 */
export async function probeSignalingHealth(): Promise<'ok' | 'down' | 'slow'> {
  const base = signalingHttpBase();
  if (!base) return 'down';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(base + '/health', {
      method: 'GET',
      credentials: 'omit',
      signal: controller.signal,
      cache: 'no-store',
    });
    return res.ok ? 'ok' : 'down';
  } catch (err) {
    return (err as Error)?.name === 'AbortError' ? 'slow' : 'down';
  } finally {
    clearTimeout(timer);
  }
}

let instance: SignalingSocket | null = null;

export function getSocket(): SignalingSocket {
  if (!instance) instance = createSignalingSocket();
  return instance;
}

/** A room owns its transport. Creating another never re-seats an old one. */
export function createSignalingSocket(): SignalingSocket {
    ensureEndpointSelected();
    // The probe races the first connection by design: if it finishes before
    // the socket is created, the redirect wins cleanly; if not, the baked
    // URL serves this session and the next boot redirects earlier.
    const endpoint = activeCfBase ?? url;
    return (
      mode === 'cloudflare'
        ? new DeferredSocket(async () => {
            const { CloudflareSocket } = await cloudflareTransport!;
            return () => new CloudflareSocket(endpoint!, () => kickEndpointProbe(), redirectPromise ?? undefined);
          })
        : new DeferredSocket(async () => {
            const { io } = await socketIoTransport!;
            return () => io(url, {
              // WebSocket first (fastest), polling as automatic fallback. A
              // websocket-only transport dies permanently behind proxies that
              // don't forward upgrades (corporate networks, some preview
              // environments) and the user saw an "internet connection" error
              // that was never their internet's fault. socket.io downgrades to
              // polling by itself when 'polling' is in the list.
              transports: ['websocket', 'polling'],
              // Try EVERY transport in the list before giving up. Without this,
              // socket.io v4 attempts only the FIRST entry (websocket) and dies
              // behind proxies that block the upgrade handshake — the user sat
              // through the full 10s timeout and saw "Couldn't reach ShareTexts"
              // even though polling worked fine the whole time.
              tryAllTransports: true,
              autoConnect: true,
              reconnection: true,
              // Cover multi-minute network blips so the recovery window can
              // actually be used.
              reconnectionAttempts: 60,
              reconnectionDelay: 2000,
              reconnectionDelayMax: 8000,
            }) as unknown as SignalingSocket;
          }));
}

/**
 * Prewarm the signaling transport — create the socket (and kick its
 * connect) as soon as the app mounts, long before the user commits to
 * creating a room or entering a code. The TLS + upgrade handshake (often
 * the single largest latency in "create room") then happens in the
 * background while they read the page. Idempotent: getSocket() returns the
 * singleton on every later call, and ensureSocketConnected() resolves
 * immediately when the connection is already up.
 */
export function prewarmSignaling(): void {
  try {
    getSocket();
  } catch { /* never let telemetry warm-up break the page */ }
}

/** Boot-time redirect probe result, for tests/diagnostics. */
export function activeSignalingBase(): string | null {
  return activeCfBase;
}

/**
 * Resolve a stable /s/<code> share link to room credentials, on whichever
 * transport is active: the Cloudflare Worker's POST /resolve-short endpoint,
 * or a socket.io `resolve_short_code` event on the Node server.
 */
/** Why a link did not resolve. The difference matters to the person holding
 *  the phone: a dead link needs a fresh code, an unreachable server needs one
 *  more try. Both used to arrive as the same `success: false`, which is how a
 *  flaky mobile connection produced the sentence "this link isn't active". */
export type ShortCodeFailure = 'not_found' | 'unreachable' | 'timeout' | 'config';
export type ShortCodeResult =
  | { success: true; roomId: string; secret?: string; credentialVersion?: 1 | 2; createdAt?: number }
  | { success: false; reason: ShortCodeFailure };

export async function resolveShortCode(code: string, getTransport = getSocket): Promise<ShortCodeResult> {
  const normalized = code.toLowerCase().trim();
  if (mode === 'cloudflare' && url) {
    // Route through signalingHttpBase() so a boot-probe redirect is honored
    // — code/QR joins must reach the SAME worker the transport uses.
    const httpBase = signalingHttpBase();
    if (!httpBase) return { success: false, reason: 'config' };
    try {
      const { discoveryFetch } = await import('./discoveryPow');
      const res = await discoveryFetch('short-link', httpBase + '/resolve-short', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: normalized }),
      });
      if (res.status === 404) return { success: false, reason: 'not_found' };
      if (res.ok) {
        const data = (await res.json()) as { roomId?: string; secret?: string; credentialVersion?: number; createdAt?: number };
        // v2 rooms resolve without a secret — the link secret travels in the
        // URL fragment and never touches the server (docs/paul-room-v2.md).
        if (data.roomId && (data.secret || data.credentialVersion === 2)) {
          return { success: true, roomId: data.roomId, secret: data.secret, credentialVersion: data.credentialVersion === 2 ? 2 : 1, createdAt: data.createdAt };
        }
        return { success: false, reason: 'not_found' };
      }
      return { success: false, reason: 'unreachable' };
    } catch {
      return { success: false, reason: 'unreachable' };
    }
  }
  return new Promise((resolve) => {
    const socket = getTransport();
    const timer = setTimeout(() => resolve({ success: false, reason: 'timeout' }), 10000);
    socket.emit('resolve_short_code', { code: normalized }, (res: any) => {
      clearTimeout(timer);
      if (res?.success && res.roomId && res.secret) {
        resolve({ success: true, roomId: res.roomId, secret: res.secret, createdAt: res.createdAt });
      } else {
        resolve({ success: false, reason: 'not_found' });
      }
    });
  });
}

/**
 * Re-anchor the pairing-code window to now (the creator landed on the connect
 * screen), on whichever transport is active. Returns the new anchor so the
 * client can restart the 40s countdown. Only a seated peer holding the room
 * secret can refresh; failures resolve { success: false } and are ignored.
 */
/** v2 link rotation — the creator replaces the enrolment ticket. Payload
 *  is the signed proof plus the new ticket's hash; the worker validates. */
export async function rotateLink(
  roomId: string,
  payload: Record<string, unknown>,
  getSocket: () => SignalingSocket | null,
): Promise<{ success: boolean }> {
  // Rotation is a v2 capability — the legacy socket.io transport has no
  // concept of it, so there is no v1 fallback path to offer.
  return (await getSocket()?.rotateLink?.(roomId, payload)) ?? { success: false };
}

export async function refreshCode(
  roomId: string,
  secret: string,
  getTransport = getSocket,
  proofPayload?: Record<string, unknown>,
): Promise<{ success: boolean; createdAt?: number }> {
  if (mode === 'cloudflare') {
    return getTransport().refreshCode?.(roomId, secret, proofPayload) ?? { success: false };
  }
  return new Promise((resolve) => {
    const socket = getTransport();
    const timer = setTimeout(() => resolve({ success: false }), 8000);
    socket.emit('refresh_code', { roomId, secret }, (res: any) => {
      clearTimeout(timer);
      if (res?.success && typeof res.createdAt === 'number') {
        resolve({ success: true, createdAt: res.createdAt });
      } else {
        resolve({ success: false });
      }
    });
  });
}
