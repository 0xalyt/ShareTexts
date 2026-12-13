/**
 * Space credential v2 device keys and request signing.
 *
 * Each browser profile holds one non-extractable ECDSA P-256 keypair in
 * IndexedDB. Spaces enrol this device once via an invite link or human code;
 * every subsequent REST request and live socket join is signed with the
 * device's private key rather than presenting a shared bearer secret.
 */

import { hexOf } from '../binaryUtils';

const DB_NAME = 'sharetext-space-keys';
const DB_VERSION = 1;
const STORE = 'device';
const RECORD_ID = 'self';

const UTF8 = new TextEncoder();

export interface SpaceDeviceIdentity {
  deviceId: string;
  signPub: string;
  sign: CryptoKey;
}

interface StoredSpaceKey {
  id: string;
  deviceId: string;
  signPub: string;
  sign: CryptoKey;
  createdAt: number;
}

let cachedIdentity: Promise<SpaceDeviceIdentity> | null = null;
let clockOffsetMs = 0;
let emptyDigestPromise: Promise<string> | null = null;

export function base64urlOf(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return hexOf(new Uint8Array(digest));
}

export async function sha256Utf8Hex(text: string): Promise<string> {
  return sha256BytesHex(UTF8.encode(text));
}

export function emptyBodyDigestHex(): Promise<string> {
  if (!emptyDigestPromise) emptyDigestPromise = sha256BytesHex(new Uint8Array(0));
  return emptyDigestPromise;
}

/** 24 random bytes (192 bits), base64url — used only in the link fragment. */
export function newSpaceInviteSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return base64urlOf(bytes);
}

/** 12 random bytes, base64url — fresh per signed request / WS join. */
export function newSpaceNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return base64urlOf(bytes);
}

/** Current timestamp adjusted by any server-reported clock skew. */
export function spaceClockNow(): number {
  return Date.now() + clockOffsetMs;
}

/** Record server clock skew after a 401 { error: 'STALE', now } answer. */
export function adjustSpaceClock(serverNowMs: number): void {
  if (Number.isFinite(serverNowMs) && serverNowMs > 0) {
    clockOffsetMs = serverNowMs - Date.now();
  }
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

async function readStoredKey(): Promise<StoredSpaceKey | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openKeyDb();
    try {
      return await new Promise<StoredSpaceKey | null>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(RECORD_ID);
        req.onsuccess = () => resolve((req.result as StoredSpaceKey | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function claimStoredKey(rec: StoredSpaceKey): Promise<StoredSpaceKey> {
  if (typeof indexedDB === 'undefined') return rec;
  const db = await openKeyDb();
  try {
    return await new Promise<StoredSpaceKey>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      let chosen: StoredSpaceKey = rec;
      const getReq = store.get(RECORD_ID);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredSpaceKey | undefined;
        if (existing?.sign && existing.signPub && existing.deviceId) {
          chosen = existing;
          return;
        }
        store.put(rec);
      };
      getReq.onerror = () => reject(getReq.error ?? new Error('IndexedDB read failed'));
      tx.oncomplete = () => resolve(chosen);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function loadOrCreateIdentity(): Promise<SpaceDeviceIdentity> {
  const existing = await readStoredKey();
  if (existing?.sign && existing.signPub && existing.deviceId) {
    return { deviceId: existing.deviceId, signPub: existing.signPub, sign: existing.sign };
  }
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const signPub = base64urlOf(spki);
  // Hashes the base64url SPKI text, matching worker/src/space.ts deviceIdFromSignPub.
  const deviceId = 'd_' + (await sha256Utf8Hex(signPub)).slice(0, 24);
  const stored = await claimStoredKey({
    id: RECORD_ID,
    deviceId,
    signPub,
    sign: pair.privateKey,
    createdAt: Date.now(),
  });
  return { deviceId: stored.deviceId, signPub: stored.signPub, sign: stored.sign };
}

/** Return this device's persistent non-extractable ECDSA P-256 Space identity. */
export function getSpaceIdentity(): Promise<SpaceDeviceIdentity> {
  if (!cachedIdentity) {
    cachedIdentity = loadOrCreateIdentity().catch((err) => {
      cachedIdentity = null;
      throw err;
    });
  }
  return cachedIdentity;
}

/** Strip query/hash from a space path so only /space/<uuid><tail> is signed. */
function canonicalPath(path: string): string {
  const q = path.indexOf('?');
  const h = path.indexOf('#');
  const cut = q >= 0 && h >= 0 ? Math.min(q, h) : q >= 0 ? q : h;
  return cut >= 0 ? path.slice(0, cut) : path;
}

async function signCanonical(
  identity: SpaceDeviceIdentity,
  method: string,
  path: string,
  digestHex: string,
  time: number,
  nonce: string,
): Promise<string> {
  const canonical = `${method.toUpperCase()}\n${canonicalPath(path)}\n${digestHex}\n${time}\n${nonce}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.sign,
    UTF8.encode(canonical),
  );
  return base64urlOf(new Uint8Array(sig));
}

/** Build signed v2 REST auth headers for a /space/<uuid><tail> request. */
export async function signSpaceRestHeaders(opts: {
  method: string;
  path: string;
  bodyBytes?: Uint8Array | null;
  deviceName: string;
}): Promise<Record<string, string>> {
  const identity = await getSpaceIdentity();
  const digestHex = opts.bodyBytes && opts.bodyBytes.byteLength > 0
    ? await sha256BytesHex(opts.bodyBytes)
    : await emptyBodyDigestHex();
  const time = spaceClockNow();
  const nonce = newSpaceNonce();
  const sig = await signCanonical(identity, opts.method, opts.path, digestHex, time, nonce);
  return {
    'x-st-device': identity.deviceId,
    'x-st-time': String(time),
    'x-st-nonce': nonce,
    'x-st-sig': sig,
    'x-device-name': opts.deviceName,
  };
}

/** Build the signed v2 join_space payload for /space-ws or /space-live. */
export async function signSpaceWsJoin(
  spaceId: string,
  name: string,
): Promise<{ deviceId: string; time: number; nonce: string; sig: string; name: string }> {
  const identity = await getSpaceIdentity();
  const digestHex = await emptyBodyDigestHex();
  const time = spaceClockNow();
  const nonce = newSpaceNonce();
  const sig = await signCanonical(identity, 'GET', `/space/${spaceId}/ws`, digestHex, time, nonce);
  return { deviceId: identity.deviceId, time, nonce, sig, name };
}
