/**
 * Nearby trusted-device keys.
 *
 * Presence tokens rotate, so they cannot be the root of "trusted". A first
 * manually confirmed pairing instead exchanges device ECDSA public keys in
 * the invitation/answer. Each visibility session advertises only a rotating
 * HMAC tag of the device's own public key; a paired peer can recognize that
 * tag, but automatic connection still requires fresh ECDSA proofs in both
 * directions. Private keys never leave the browser and presence lists never
 * carry public keys.
 */

const IDENTITY_KEY = 'sharetext.nearbyIdentity.v1';
const SALT_KEY = 'sharetext.nearbyTrustSalt.v1';
const HEX32_RE = /^[0-9a-f]{32}$/;
const TAG_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_RE = /^[A-Za-z0-9_-]{80,160}$/;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{80,100}$/;
const encoder = new TextEncoder();

export interface TrustAnnouncementWire { salt: string; tag: string }
export interface TrustInviteWire {
  key: string;
  challenge: string;
  peerTag?: string;
  proof?: string;
  /** Machine-initiated trusted recovery. Invalid proofs decline privately;
   *  only an explicitly manual invitation may re-anchor a replacement key. */
  automatic?: boolean;
}
export interface TrustResultWire {
  key: string;
  proof?: string;
  /** Exact decline cause for an automatic attempt whose proof could not verify. */
  untrusted?: boolean;
}
export interface TrustedPresenceMatch { key: string; tag: string }

export function isTrustAnnouncementWire(value: unknown): value is TrustAnnouncementWire {
  const p = value as TrustAnnouncementWire | null;
  return !!p && typeof p.salt === 'string' && HEX32_RE.test(p.salt) &&
    typeof p.tag === 'string' && TAG_RE.test(p.tag);
}

export function isTrustInviteWire(value: unknown): value is TrustInviteWire {
  const p = value as TrustInviteWire | null;
  return !!p && typeof p.key === 'string' && KEY_RE.test(p.key) &&
    typeof p.challenge === 'string' && HEX32_RE.test(p.challenge) &&
    (p.peerTag === undefined || (typeof p.peerTag === 'string' && TAG_RE.test(p.peerTag))) &&
    (p.proof === undefined || (typeof p.proof === 'string' && SIGNATURE_RE.test(p.proof))) &&
    (p.automatic === undefined || typeof p.automatic === 'boolean');
}

export function isTrustResultWire(value: unknown): value is TrustResultWire {
  const p = value as TrustResultWire | null;
  return !!p && typeof p.key === 'string' && KEY_RE.test(p.key) &&
    (p.proof === undefined || (typeof p.proof === 'string' && SIGNATURE_RE.test(p.proof))) &&
    (p.untrusted === undefined || typeof p.untrusted === 'boolean');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomHex(bytes: number): string {
  const out = new Uint8Array(bytes);
  crypto.getRandomValues(out);
  return [...out].map(b => b.toString(16).padStart(2, '0')).join('');
}

export interface NearbyIdentity {
  publicKey: string;
  publicKeyBytes: Uint8Array;
  privateKey: CryptoKey;
}

async function createIdentity(): Promise<NearbyIdentity | null> {
  if (!globalThis.crypto?.subtle) return null;
  try {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
    const publicKey = bytesToBase64Url(spki);
    try { localStorage.setItem(IDENTITY_KEY, JSON.stringify({ privateKey: privateJwk, publicKey })); } catch { /* private mode: this tab still works */ }
    const privateKey = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return { publicKey, publicKeyBytes: spki, privateKey };
  } catch {
    return null;
  }
}

async function loadIdentity(): Promise<NearbyIdentity | null> {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as { privateKey?: JsonWebKey; publicKey?: string };
      if (stored.privateKey && typeof stored.publicKey === 'string' && KEY_RE.test(stored.publicKey)) {
        const publicKeyBytes = base64UrlToBytes(stored.publicKey);
        const privateKey = await crypto.subtle.importKey('jwk', stored.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
        return { publicKey: stored.publicKey, publicKeyBytes, privateKey };
      }
    }
  } catch { /* corrupt or unavailable storage: create a fresh identity below */ }
  return createIdentity();
}

let identityPromise: Promise<NearbyIdentity | null> | null = null;
export function getNearbyIdentity(): Promise<NearbyIdentity | null> {
  if (!identityPromise) identityPromise = loadIdentity();
  return identityPromise;
}

function trustSalt(deviceId: string): string {
  try {
    const raw = sessionStorage.getItem(SALT_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as { deviceId?: string; salt?: string };
      if (stored.deviceId === deviceId && typeof stored.salt === 'string' && HEX32_RE.test(stored.salt)) return stored.salt;
    }
  } catch { /* fall through */ }
  const salt = randomHex(16);
  try { sessionStorage.setItem(SALT_KEY, JSON.stringify({ deviceId, salt })); } catch { /* private mode */ }
  return salt;
}

const hmacKeys = new Map<string, Promise<CryptoKey>>();
function importHmacKey(publicKeyBytes: Uint8Array): Promise<CryptoKey> {
  const cacheKey = bytesToBase64Url(publicKeyBytes);
  let key = hmacKeys.get(cacheKey);
  if (!key) {
    if (hmacKeys.size >= 32) hmacKeys.clear();
    key = crypto.subtle.importKey('raw', publicKeyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    hmacKeys.set(cacheKey, key);
  }
  return key;
}

/** Recognition tag for a public key under one session salt. This is not an
 *  authentication proof; the signed invitation/answer pair is. */
export async function trustTagForKey(publicKey: string, salt: string): Promise<string> {
  if (!KEY_RE.test(publicKey) || !HEX32_RE.test(salt)) return '';
  try {
    const key = await importHmacKey(base64UrlToBytes(publicKey));
    const digest = await crypto.subtle.sign('HMAC', key, encoder.encode('sharetexts-nearby-tag-v1\n' + salt));
    return bytesToBase64Url(new Uint8Array(digest));
  } catch {
    return '';
  }
}

/** The rotating announcement for this visibility session. */
export async function createTrustAnnouncement(deviceId: string): Promise<TrustAnnouncementWire | null> {
  const identity = await getNearbyIdentity();
  if (!identity) return null;
  const salt = trustSalt(deviceId);
  const tag = await trustTagForKey(identity.publicKey, salt);
  return tag ? { salt, tag } : null;
}

/** Match live announcements to remembered public keys. A duplicated tag is
 *  ambiguous and deliberately matches nothing: copying an announcement can
 *  imitate a hint, never become an automatic connection. */
export async function matchTrustedAnnouncements(
  devices: Array<{ id: string; trust?: unknown }>,
  recents: Array<{ trustKey?: string }>,
): Promise<Map<string, TrustedPresenceMatch>> {
  const matches = new Map<string, TrustedPresenceMatch>();
  const counts = new Map<string, number>();
  for (const device of devices) {
    if (isTrustAnnouncementWire(device.trust)) counts.set(device.trust.tag, (counts.get(device.trust.tag) ?? 0) + 1);
  }
  const keys = [...new Set(recents.map(r => r.trustKey).filter((key): key is string => typeof key === 'string' && KEY_RE.test(key)))];
  if (!keys.length) return matches;
  // WebCrypto operations are independent tiny digests. Running them one at a
  // time multiplied by devices×remembered keys made the first presence list
  // wait on old phones; matching stays exact, just concurrent.
  await Promise.all(devices.map(async device => {
    if (!isTrustAnnouncementWire(device.trust)) return;
    const announcement = device.trust;
    if (counts.get(announcement.tag) !== 1) return;
    const matched = await Promise.all(keys.map(async key =>
      await trustTagForKey(key, announcement.salt) === announcement.tag ? key : ''));
    const key = matched.find(Boolean);
    if (key) matches.set(device.id, { key, tag: announcement.tag });
  }));
  return matches;
}

function inviteProofContext(fields: {
  challenge: string; inviterToken: string; inviteeToken: string;
  inviterKey: string; inviteeKey: string; peerTag: string;
}): string {
  return [
    'sharetexts-nearby-invite-v1',
    fields.challenge,
    fields.inviterToken,
    fields.inviteeToken,
    fields.inviterKey,
    fields.inviteeKey,
    fields.peerTag,
  ].join('\n');
}

function acceptProofContext(fields: {
  challenge: string; nonce: string; inviterToken: string; inviteeToken: string;
  inviterKey: string; inviteeKey: string; peerTag: string;
}): string {
  return [
    'sharetexts-nearby-accept-v1',
    fields.challenge,
    fields.nonce,
    fields.inviterToken,
    fields.inviteeToken,
    fields.inviterKey,
    fields.inviteeKey,
    fields.peerTag,
  ].join('\n');
}

async function signContext(identity: NearbyIdentity, context: string): Promise<string> {
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, identity.privateKey, encoder.encode(context));
  return bytesToBase64Url(new Uint8Array(signature));
}

async function verifyContext(publicKey: string, signature: string, context: string): Promise<boolean> {
  if (!KEY_RE.test(publicKey) || !SIGNATURE_RE.test(signature)) return false;
  try {
    const key = await crypto.subtle.importKey('spki', base64UrlToBytes(publicKey) as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, base64UrlToBytes(signature) as BufferSource, encoder.encode(context));
  } catch {
    return false;
  }
}

/** Create the inviter's trust payload. Every invite proves possession of the
 *  presented key; recognized pairing additionally binds the invitee key/tag. */
export async function createInviteTrust(fields: {
  inviterToken: string;
  inviteeToken: string;
  inviteeKey?: string;
  peerTag?: string;
  automatic?: boolean;
}): Promise<TrustInviteWire | null> {
  const identity = await getNearbyIdentity();
  if (!identity) return null;
  const challenge = randomHex(16);
  const wire: TrustInviteWire = { key: identity.publicKey, challenge, ...(fields.automatic ? { automatic: true } : {}) };
  const recognized = !!(fields.inviteeKey && KEY_RE.test(fields.inviteeKey) && fields.peerTag && TAG_RE.test(fields.peerTag));
  if (recognized) wire.peerTag = fields.peerTag;
  // Even a first manual pairing signs. The empty invitee-key/tag positions
  // are deliberate: they prove possession of the presented inviter key before
  // either side knows the invitee key, without pretending that the invitee
  // was already recognized. Human approval is still the trust root; this only
  // prevents a copied public key from being anchored as someone else's key.
  try {
    wire.proof = await signContext(identity, inviteProofContext({
      challenge,
      inviterToken: fields.inviterToken,
      inviteeToken: fields.inviteeToken,
      inviterKey: identity.publicKey,
      inviteeKey: recognized ? fields.inviteeKey! : '',
      peerTag: recognized ? fields.peerTag! : '',
    }));
  } catch {
    delete wire.proof;
  }
  return wire;
}

/** Validate the inviter's proof on the invitee. Every presented key must
 *  prove possession; human approval decides whether a valid unfamiliar key
 *  may be remembered, while missing/invalid proofs never update trust. */
export async function validateInviteTrust(fields: {
  wire: TrustInviteWire;
  inviterToken: string;
  inviteeToken: string;
  ownTag: string;
  recents: Array<{ trustKey?: string }>;
}): Promise<{ key: string; trusted: boolean; rememberKey: boolean }> {
  const wire = fields.wire;
  if (typeof wire.proof !== 'string') {
    return { key: wire.key, trusted: false, rememberKey: false };
  }
  const identity = await getNearbyIdentity();
  if (!identity) return { key: wire.key, trusted: false, rememberKey: false };
  const peerTag = typeof wire.peerTag === 'string' ? wire.peerTag : '';
  // Verify possession of the presented key even when that key is not yet
  // remembered: a replacement key is exactly an unrecognized self-proof.
  // Human approval can anchor that valid replacement; a proof bound to the
  // wrong token/challenge/key must never overwrite existing trust. A first
  // pairing has no peerTag and is deliberately bound to empty positions.
  const proofValid = await verifyContext(wire.key, wire.proof, inviteProofContext({
    challenge: wire.challenge,
    inviterToken: fields.inviterToken,
    inviteeToken: fields.inviteeToken,
    inviterKey: wire.key,
    inviteeKey: peerTag ? identity.publicKey : '',
    peerTag,
  }));
  const remembered = fields.recents.some(r => r.trustKey === wire.key);
  const trusted = remembered && peerTag === fields.ownTag && proofValid;
  return { key: wire.key, trusted, rememberKey: proofValid };
}

/** The invitee signs the server nonce and inviter challenge with its own key. */
export async function createAnswerTrust(fields: {
  invite: TrustInviteWire;
  nonce: string;
  inviterToken: string;
  inviteeToken: string;
}): Promise<TrustResultWire | null> {
  const identity = await getNearbyIdentity();
  if (!identity) return null;
  const wire: TrustResultWire = { key: identity.publicKey };
  try {
    wire.proof = await signContext(identity, acceptProofContext({
      challenge: fields.invite.challenge,
      nonce: fields.nonce,
      inviterToken: fields.inviterToken,
      inviteeToken: fields.inviteeToken,
      inviterKey: fields.invite.key,
      inviteeKey: identity.publicKey,
      peerTag: fields.invite.peerTag || '',
    }));
  } catch {
    delete wire.proof;
  }
  return wire;
}

/** Validate the invitee's answer key/proof. Without a remembered key the
 *  valid self-proof anchors the manually approved first pairing; with one it
 *  proves continuity for automatic pairing. */
export async function validateAnswerTrust(fields: {
  invite: TrustInviteWire;
  result: TrustResultWire;
  nonce: string;
  inviterToken: string;
  inviteeToken: string;
  expectedInviteeKey?: string;
}): Promise<boolean> {
  if (typeof fields.result.proof !== 'string') return false;
  if (fields.expectedInviteeKey && fields.result.key !== fields.expectedInviteeKey) return false;
  return verifyContext(fields.result.key, fields.result.proof, acceptProofContext({
    challenge: fields.invite.challenge,
    nonce: fields.nonce,
    inviterToken: fields.inviterToken,
    inviteeToken: fields.inviteeToken,
    inviterKey: fields.invite.key,
    inviteeKey: fields.expectedInviteeKey || fields.result.key,
    peerTag: fields.invite.peerTag || '',
  }));
}
