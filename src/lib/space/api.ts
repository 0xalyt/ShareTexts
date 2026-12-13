/**
 * Space API client (F14 / Space credential v2) — fetch wrapper over the
 * Temporary Space REST contract, plus the device's local credential store.
 *
 * Supports both credential versions seamlessly:
 *   · v2 (all newly created Spaces): per-device non-extractable ECDSA P-256
 *     signing key in IndexedDB; enrolment via invite link or human code;
 *     every authenticated REST call is signed with x-st-device/time/nonce/sig.
 *   · v1 (existing Spaces): shared Bearer token + optional creator manageKey.
 */

import { SPACE_CREDS_KEY, SPACE_DEVICE_KEY, spaceShareLink, parseSpaceShare } from './constants';
import { signalingHttpBase } from '../socket';
import { normalizeSpaceCode } from './spaceCode';
import { hexOf } from '../binaryUtils';
import { DEVICE_NAME_KEY, platformDefaultName } from '../session/deviceIdentity';
import type { CreateResult, FileInitResult, SpaceCreds, SpaceItem, SpaceSnapshot, UploadStatus } from './types';

type SpaceKeysModule = typeof import('./keys');
let keysModPromise: Promise<SpaceKeysModule> | null = null;
function loadSpaceKeys(): Promise<SpaceKeysModule> {
  if (!keysModPromise) keysModPromise = import('./keys');
  return keysModPromise;
}

function isSpaceV2Supported(): boolean {
  return typeof globalThis.crypto?.subtle?.generateKey === 'function';
}

/** Per-space human code, remembered so the creator can re-show it. */
const SPACE_CODE_KEY = 'sharetext.space.code.';
const UTF8 = new TextEncoder();

/** The code a device knows for a space, if any. */
export function localCode(spaceId: string): string | null {
  try { return localStorage.getItem(SPACE_CODE_KEY + spaceId); } catch { return null; }
}

export { spaceShareLink, parseSpaceShare };

// ── device identity ───────────────────────────────────────────────────────

/** Stable per-device seed used only to scope the v1 participant id. */
export function spaceDeviceKey(): string {
  try {
    let k = localStorage.getItem(SPACE_DEVICE_KEY);
    if (!k) {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      k = hexOf(bytes);
      localStorage.setItem(SPACE_DEVICE_KEY, k);
    }
    return k;
  } catch {
    return 'anon';
  }
}

/** Display name sent with membership writes (reuses live-room device names). */
export function spaceDeviceName(): string {
  try {
    const raw = localStorage.getItem(DEVICE_NAME_KEY);
    if (raw) return raw.slice(0, 40);
  } catch { /* noop */ }
  return platformDefaultName();
}

// ── local credential store ────────────────────────────────────────────────

interface CredMap { [spaceId: string]: SpaceCreds }

function readCreds(): CredMap {
  try {
    const raw = localStorage.getItem(SPACE_CREDS_KEY);
    return raw ? (JSON.parse(raw) as CredMap) : {};
  } catch {
    return {};
  }
}

function writeCreds(map: CredMap): void {
  try { localStorage.setItem(SPACE_CREDS_KEY, JSON.stringify(map)); } catch { /* private mode */ }
}

export function isV2Creds(creds: Pick<SpaceCreds, 'v'> | null | undefined): boolean {
  return creds?.v === 2;
}

/** Credentials the device holds for a space, if any. */
export function localCreds(spaceId: string): SpaceCreds | null {
  const rec = readCreds()[spaceId];
  if (!rec) return null;
  if (Date.now() >= rec.expiresAt) return null; // expired locally too
  return rec;
}

/** Remember credentials after create/join. Prunes expired entries on write. */
function saveCreds(
  spaceId: string,
  rec: Omit<SpaceCreds, 'lastOpen' | 'spaceId'> & { replaceInviteSecret?: boolean },
): void {
  const map = readCreds();
  // Prune: drop everything that expired more than a day ago.
  for (const [id, r] of Object.entries(map)) {
    if (Date.now() - r.expiresAt > 24 * 3600_000) delete map[id];
  }
  const prev = map[spaceId];
  const { replaceInviteSecret, ...rest } = rec;
  map[spaceId] = {
    ...rest,
    manageKey: rest.manageKey ?? prev?.manageKey,
    inviteSecret: replaceInviteSecret ? rest.inviteSecret : (rest.inviteSecret ?? prev?.inviteSecret),
    isCreator: rest.isCreator ?? prev?.isCreator,
    deviceId: rest.deviceId ?? prev?.deviceId,
    lastOpen: Date.now(),
  };
  writeCreds(map);
}

/** Recently opened spaces (newest first), for the landing-page re-entry. */
export function recentSpaces(): Array<{ spaceId: string; name: string; expiresAt: number; isCreator: boolean }> {
  const map = readCreds();
  return Object.entries(map)
    .filter(([, r]) => Date.now() < r.expiresAt)
    .sort((a, b) => b[1].lastOpen - a[1].lastOpen)
    .slice(0, 3)
    .map(([spaceId, r]) => ({
      spaceId,
      name: r.name,
      expiresAt: r.expiresAt,
      isCreator: r.v === 2 ? !!r.isCreator : !!r.manageKey,
    }));
}

export function forgetSpace(spaceId: string): void {
  const map = readCreds();
  delete map[spaceId];
  writeCreds(map);
}

// ── request plumbing ──────────────────────────────────────────────────────

/** Auth + identity headers for v1 fetches and unauthenticated enrolment calls. */
export function headers(token: string | null): Record<string, string> {
  const h: Record<string, string> = { 'x-device-key': spaceDeviceKey(), 'x-device-name': spaceDeviceName() };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

export class SpaceApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly closed: boolean = false) {
    super(code);
  }
}

async function readError(res: Response): Promise<never> {
  let msg = 'Request failed';
  try {
    const body = (await res.json()) as { error?: string; closed?: boolean };
    if (body?.error) msg = body.error;
    throw new SpaceApiError(res.status, msg, !!(body as { closed?: boolean })?.closed);
  } catch (e) {
    if (e instanceof SpaceApiError) throw e;
    throw new SpaceApiError(res.status, msg);
  }
}

/** Base URL for space REST calls: same origin in dev/self-hosted; the active
 *  worker base on the Cloudflare transport (shares the endpoint probe). */
export function spaceApiBase(): string {
  try {
    return signalingHttpBase() ?? '';
  } catch {
    return '';
  }
}

export interface SpaceFetchOptions {
  method?: string;
  body?: BodyInit | null;
  contentType?: string;
  /** Streaming PUTs (direct / multipart part) sign the empty-body digest. */
  streaming?: boolean;
  /** For v1 spaces, prefer manageKey over member token (delete/close). */
  preferManage?: boolean;
  signal?: AbortSignal;
}

/**
 * Perform an authenticated request to `/space/<spaceId><tail>` using either
 * v2 ECDSA request signatures (with automatic one-shot STALE clock-skew and
 * REPLAY nonce retries) or v1 Bearer credentials.
 */
export async function spaceFetch(
  spaceId: string,
  tail: string,
  opts: SpaceFetchOptions = {},
): Promise<Response> {
  const creds = localCreds(spaceId);
  if (!creds) throw new SpaceApiError(401, 'No access');
  const base = spaceApiBase();
  const method = (opts.method || 'GET').toUpperCase();
  const path = `/space/${spaceId}${tail}`;

  if (creds.v !== 2) {
    const token = opts.preferManage ? (creds.manageKey || creds.token) : creds.token;
    const h: Record<string, string> = { ...headers(token) };
    if (opts.contentType) h['content-type'] = opts.contentType;
    return fetch(`${base}${path}`, {
      method,
      headers: h,
      body: opts.body,
      signal: opts.signal,
    });
  }

  let bodyBytes: Uint8Array | null = null;
  if (!opts.streaming && method !== 'GET' && method !== 'HEAD' && method !== 'DELETE') {
    if (typeof opts.body === 'string') bodyBytes = UTF8.encode(opts.body);
    else if (opts.body instanceof Uint8Array) bodyBytes = opts.body;
  }

  const { adjustSpaceClock, signSpaceRestHeaders } = await loadSpaceKeys();
  let retriedStale = false;
  let retriedReplay = false;
  for (;;) {
    const signed = await signSpaceRestHeaders({
      method,
      path,
      bodyBytes,
      deviceName: spaceDeviceName(),
    });
    if (opts.contentType) signed['content-type'] = opts.contentType;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: signed,
      body: opts.body,
      signal: opts.signal,
    });
    if (res.status === 401 && !retriedStale) {
      const data = await res.clone().json().catch(() => null) as { error?: string; now?: number } | null;
      if (data?.error === 'STALE' && typeof data.now === 'number') {
        adjustSpaceClock(data.now);
        retriedStale = true;
        continue;
      }
    }
    if (res.status === 409 && !retriedReplay) {
      const data = await res.clone().json().catch(() => null) as { error?: string } | null;
      if (data?.error === 'REPLAY') {
        retriedReplay = true;
        continue;
      }
    }
    return res;
  }
}

async function spaceJsonFetch<T>(
  spaceId: string,
  tail: string,
  opts: SpaceFetchOptions = {},
): Promise<T> {
  const res = await spaceFetch(spaceId, tail, opts);
  if (!res.ok) await readError(res);
  return res.json() as Promise<T>;
}

// ── create / join ─────────────────────────────────────────────────────────

/** Client-side id for create — an opaque UUID the server binds at creation. */
function newSpaceId(): string {
  return crypto.randomUUID();
}

export async function createSpace(opts: { name?: string; durationMs: number; code?: string; manage?: boolean }): Promise<CreateResult> {
  const spaceId = newSpaceId();
  const base = spaceApiBase();
  const useV2 = isSpaceV2Supported();
  let inviteSecret: string | undefined;
  let identity: { deviceId: string; signPub: string } | null = null;
  let payload: Record<string, unknown> = {
    name: opts.name || undefined,
    durationMs: opts.durationMs,
    code: opts.code || undefined,
  };

  if (useV2) {
    const { getSpaceIdentity, newSpaceInviteSecret, sha256Utf8Hex } = await loadSpaceKeys();
    identity = await getSpaceIdentity();
    inviteSecret = newSpaceInviteSecret();
    const inviteHash = await sha256Utf8Hex(inviteSecret);
    payload = {
      ...payload,
      v: 2,
      inviteHash,
      signPub: identity.signPub,
    };
  }

  const res = await fetch(`${base}/space/${spaceId}/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(null) },
    body: JSON.stringify(payload),
  });
  if (!res.ok) await readError(res);
  const out = (await res.json()) as CreateResult;

  if (out?.credentialVersion === 2 && typeof out.spaceId === 'string' && identity && inviteSecret) {
    saveCreds(out.spaceId, {
      v: 2,
      token: '',
      isCreator: true,
      deviceId: identity.deviceId,
      inviteSecret,
      replaceInviteSecret: true,
      name: out.name,
      expiresAt: out.expiresAt,
    });
    if (out.code) {
      try { localStorage.setItem(SPACE_CODE_KEY + out.spaceId, out.code); } catch { /* private mode */ }
    }
    return { ...out, inviteSecret };
  }

  // Legacy v1 response fallback (or non-WebCrypto browser).
  if (typeof out?.spaceId !== 'string' || typeof out?.token !== 'string') {
    throw new SpaceApiError(502, 'The server gave an unexpected response. Try again in a moment.');
  }
  saveCreds(out.spaceId, { v: 1, token: out.token, manageKey: out.manageKey, name: out.name, expiresAt: out.expiresAt });
  if (out.code) {
    try { localStorage.setItem(SPACE_CODE_KEY + out.spaceId, out.code); } catch { /* private mode */ }
  }
  return out;
}

/** Is a candidate code free? Shown inline while the creator types. The
 *  server answers { available, suggestion? } — a taken code comes back with
 *  a fresh generated suggestion, so the fix is one tap. */
export async function checkCode(code: string): Promise<{ available: boolean; suggestion?: string; reason?: string }> {
  const base = spaceApiBase();
  const res = await fetch(`${base}/space-code/check?code=${encodeURIComponent(code)}`);
  if (!res.ok) {
    if (res.status === 429) throw new SpaceApiError(429, 'Too many attempts. Wait a minute and try again.');
    throw new SpaceApiError(res.status, 'Request failed');
  }
  const out = (await res.json()) as { available?: unknown; suggestion?: string; reason?: string };
  if (typeof out?.available !== 'boolean') {
    throw new SpaceApiError(502, 'The server gave an unexpected response.');
  }
  return { available: out.available, suggestion: out.suggestion, reason: out.reason };
}

/** Join by human code (F21 primary path). For v2 Spaces, enrols this device's
 *  public signing key; for v1 Spaces, receives the shared token in
 *  x-space-token as before. */
export async function joinByCode(rawCode: string): Promise<{ snapshot: SpaceSnapshot; spaceId: string; token: string; code: string }> {
  const base = spaceApiBase();
  const identity = isSpaceV2Supported() ? await (await loadSpaceKeys()).getSpaceIdentity() : null;
  const res = await fetch(`${base}/space/join-code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(null) },
    body: JSON.stringify({ code: rawCode, ...(identity ? { signPub: identity.signPub } : {}) }),
  });
  if (!res.ok) await readError(res);
  const snapshot = (await res.json()) as SpaceSnapshot;
  if (typeof snapshot?.spaceId !== 'string') {
    throw new SpaceApiError(502, 'The server gave an unexpected response. Try again in a moment.');
  }
  const headerToken = res.headers.get('x-space-token') || '';
  const code = normalizeSpaceCode(rawCode);
  try { localStorage.setItem(SPACE_CODE_KEY + snapshot.spaceId, code); } catch { /* private mode */ }

  if (headerToken) {
    saveCreds(snapshot.spaceId, {
      v: 1,
      token: headerToken,
      name: snapshot.name,
      expiresAt: snapshot.expiresAt,
    });
    return { snapshot, spaceId: snapshot.spaceId, token: headerToken, code };
  }

  // V2 code join returns a snapshot with no x-space-token.
  const prev = localCreds(snapshot.spaceId);
  if (identity) {
    saveCreds(snapshot.spaceId, {
      v: 2,
      token: '',
      isCreator: snapshot.isCreator || (prev?.v === 2 ? !!prev.isCreator : false),
      deviceId: identity.deviceId,
      name: snapshot.name,
      expiresAt: snapshot.expiresAt,
    });
    return { snapshot, spaceId: snapshot.spaceId, token: '', code };
  }

  const fallbackToken = prev?.token || '';
  return { snapshot, spaceId: snapshot.spaceId, token: fallbackToken, code };
}

async function joinV1(spaceId: string, token: string): Promise<SpaceSnapshot> {
  const base = spaceApiBase();
  const res = await fetch(`${base}/space/${spaceId}/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(token) },
    body: '{}',
  });
  if (!res.ok) await readError(res);
  const out = (await res.json()) as SpaceSnapshot;
  if (typeof out?.spaceId !== 'string') {
    throw new SpaceApiError(502, 'The server gave an unexpected response. Try again in a moment.');
  }
  saveCreds(spaceId, { v: 1, token, name: out.name, expiresAt: out.expiresAt });
  if (typeof out.code === 'string' && out.code) {
    try { localStorage.setItem(SPACE_CODE_KEY + out.spaceId, out.code); } catch { /* private mode */ }
  }
  return out;
}

export async function joinSpace(spaceId: string, token: string): Promise<SpaceSnapshot> {
  const existing = localCreds(spaceId);

  // Already-enrolled v2 device: authenticate with its signed key, never
  // re-presenting the invite secret as a rejoin credential.
  if (existing?.v === 2) {
    const res = await spaceFetch(spaceId, '/join', {
      method: 'POST',
      contentType: 'application/json',
      body: '{}',
    });
    if (res.ok) {
      const out = (await res.json()) as SpaceSnapshot;
      if (typeof out?.spaceId !== 'string') {
        throw new SpaceApiError(502, 'The server gave an unexpected response. Try again in a moment.');
      }
      saveCreds(spaceId, {
        v: 2,
        token: '',
        isCreator: !!out.isCreator,
        deviceId: existing.deviceId,
        inviteSecret: existing.inviteSecret || (out.isCreator ? token : undefined),
        name: out.name,
        expiresAt: out.expiresAt,
      });
      if (typeof out.code === 'string' && out.code) {
        try { localStorage.setItem(SPACE_CODE_KEY + out.spaceId, out.code); } catch { /* private mode */ }
      }
      return out;
    }
    // If this device was removed or its key was cleared, a fresh link secret
    // in the fragment can re-enrol it; otherwise surface the error honestly.
    if (res.status !== 401 || !token) {
      await readError(res);
    }
  }

  // Known v1 space: go straight to v1 Bearer join.
  if (existing && existing.v !== 2 && (token || existing.token)) {
    return joinV1(spaceId, token || existing.token);
  }

  if (!token) throw new SpaceApiError(401, 'No access');

  // New device arriving with a link fragment (#k=<secret>): try v2 enrolment
  // first; on 401 (legacy v1 space), fall back cleanly to v1 Bearer join.
  if (isSpaceV2Supported()) {
    const base = spaceApiBase();
    const { getSpaceIdentity } = await loadSpaceKeys();
    const identity = await getSpaceIdentity();
    const res = await fetch(`${base}/space/${spaceId}/v2/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers(null) },
      body: JSON.stringify({ inviteSecret: token, signPub: identity.signPub }),
    });
    if (res.ok) {
      const out = (await res.json()) as SpaceSnapshot;
      if (typeof out?.spaceId !== 'string') {
        throw new SpaceApiError(502, 'The server gave an unexpected response. Try again in a moment.');
      }
      saveCreds(spaceId, {
        v: 2,
        token: '',
        isCreator: !!out.isCreator,
        deviceId: identity.deviceId,
        inviteSecret: out.isCreator ? token : undefined,
        replaceInviteSecret: true,
        name: out.name,
        expiresAt: out.expiresAt,
      });
      if (typeof out.code === 'string' && out.code) {
        try { localStorage.setItem(SPACE_CODE_KEY + out.spaceId, out.code); } catch { /* private mode */ }
      }
      return out;
    }
    if (res.status !== 401) {
      await readError(res);
    }
  }

  return joinV1(spaceId, token);
}

// ── creator controls (v2) ─────────────────────────────────────────────────

/** Rotate the v2 invite link secret. Existing enrolled devices stay until removed. */
export async function rotateSpaceInvite(spaceId: string): Promise<{ inviteSecret: string }> {
  const creds = localCreds(spaceId);
  if (!creds || creds.v !== 2 || !creds.isCreator) {
    throw new SpaceApiError(403, 'Only the creator can rotate the invite link');
  }
  const { newSpaceInviteSecret, sha256Utf8Hex } = await loadSpaceKeys();
  const inviteSecret = newSpaceInviteSecret();
  const inviteHash = await sha256Utf8Hex(inviteSecret);
  await spaceJsonFetch<{ ok: boolean }>(spaceId, '/v2/invite/rotate', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({ inviteHash }),
  });
  saveCreds(spaceId, {
    v: 2,
    token: '',
    isCreator: true,
    deviceId: creds.deviceId,
    inviteSecret,
    replaceInviteSecret: true,
    name: creds.name,
    expiresAt: creds.expiresAt,
  });
  return { inviteSecret };
}

/** Rotate the v2 human code. Replaces and unregisters the old code server-side. */
export async function rotateSpaceCode(spaceId: string, code?: string): Promise<{ code: string }> {
  const creds = localCreds(spaceId);
  if (!creds || creds.v !== 2 || !creds.isCreator) {
    throw new SpaceApiError(403, 'Only the creator can rotate the code');
  }
  const body = code ? JSON.stringify({ code }) : '{}';
  const out = await spaceJsonFetch<{ ok: boolean; code: string }>(spaceId, '/v2/code/rotate', {
    method: 'POST',
    contentType: 'application/json',
    body,
  });
  if (out.code) {
    try { localStorage.setItem(SPACE_CODE_KEY + spaceId, out.code); } catch { /* private mode */ }
  }
  return { code: out.code };
}

/** Remove an enrolled device from a v2 space and close its live sockets. */
export async function removeSpaceMember(spaceId: string, deviceId: string): Promise<void> {
  const creds = localCreds(spaceId);
  if (!creds || creds.v !== 2 || !creds.isCreator) {
    throw new SpaceApiError(403, 'Only the creator can remove devices');
  }
  await spaceJsonFetch<{ ok: boolean }>(spaceId, '/v2/members/remove', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({ deviceId }),
  });
}

// ── items ─────────────────────────────────────────────────────────────────

export async function addText(spaceId: string, text: string, kind: 'text' | 'link' = 'text'): Promise<SpaceItem> {
  const out = await spaceJsonFetch<{ item: SpaceItem }>(spaceId, '/items/text', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({ text, kind }),
  });
  return out.item;
}

export async function initFile(spaceId: string, meta: { name: string; mime: string; size: number; sha256?: string }): Promise<FileInitResult> {
  return spaceJsonFetch(spaceId, '/items/file/init', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify(meta),
  });
}

export async function uploadStatus(spaceId: string, itemId: string): Promise<UploadStatus | null> {
  try {
    return await spaceJsonFetch(spaceId, `/items/file/status?itemId=${encodeURIComponent(itemId)}`);
  } catch (e) {
    if (e instanceof SpaceApiError && e.status === 404) return null; // upload gone — start fresh
    throw e;
  }
}

export async function deleteItem(spaceId: string, itemId: string): Promise<void> {
  await spaceJsonFetch(spaceId, `/items/${itemId}`, { method: 'DELETE', preferManage: true });
}

export async function closeSpace(spaceId: string): Promise<void> {
  const creds = localCreds(spaceId);
  const canClose = creds?.v === 2 ? !!creds.isCreator : !!creds?.manageKey;
  if (!canClose) throw new SpaceApiError(403, 'Only the creator can close it');
  await spaceJsonFetch(spaceId, '/close', {
    method: 'POST',
    contentType: 'application/json',
    body: '{}',
    preferManage: true,
  });
}

/** Fetch an item's bytes as an object URL (authorized fetch). The caller
 *  owns the URL: previews revoke it on unmount; downloads hand it to the
 *  browser and revoke after a beat. */
export async function fetchItemBlobUrl(spaceId: string, item: SpaceItem): Promise<string> {
  const res = await spaceFetch(spaceId, `/items/${item.id}/download`);
  if (!res.ok) await readError(res);
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/** Download with per-request auth: fetch → blob → object URL → click. */
export async function downloadItem(spaceId: string, item: SpaceItem): Promise<string> {
  const url = await fetchItemBlobUrl(spaceId, item);
  if (typeof document !== 'undefined') {
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = item.name || 'file';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch { /* preview-only use (SSR/tests) — keep the URL alive */ }
  }
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
  return url;
}

// ── reminders ─────────────────────────────────────────────────────────────

export async function subscribeReminder(spaceId: string, sub: PushSubscriptionJSON): Promise<void> {
  await spaceJsonFetch(spaceId, '/subscribe', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys }),
  });
}

export async function unsubscribeReminder(spaceId: string): Promise<void> {
  const creds = localCreds(spaceId);
  if (!creds) return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await spaceJsonFetch(spaceId, '/unsubscribe', {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
  } catch { /* best-effort */ }
}
