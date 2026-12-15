/**
 * Phase B — peer-brokered content-key transport (docs/circuit-gateway-
 * phaseB-slices.md). The relay never learns the room's contentSecret: an
 * online member wraps it to the joiner's enrolment-time ephemeral ECDH key,
 * signs the wrap with its membership key, and the wrap travels through the
 * relay as opaque ciphertext. The joiner verifies:
 *   1. the signature is valid under a ROSTERED member's signPub,
 *   2. the signed joiner-key is its own — closing the relay-substitution
 *      attack (a relay that swaps the joiner's ECDH key cannot produce a
 *      wrap whose signed tuple names the joiner's real key),
 *   3. the ciphertext unwraps with the ECDH-derived key.
 * Only then is the contentSecret accepted into the vault.
 *
 * Privacy invariant: the ECDH private halves never leave their devices —
 * the joiner's is non-extractable and lives only in memory for the
 * enrolment session; the member's ephemeral half is discarded after wrap.
 */

import type { MembershipKeypair } from './membershipV2';

function bytesToBase64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bytesFromBase64url(input: string): Uint8Array {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface EnrolmentKeyExchange {
  /** base64url SPKI of the ephemeral ECDH public half — rides in the join
   *  payload, brokering every later wrap to this device. */
  ecdhPub: string;
  /** Non-extractable private half — memory only, never persisted. */
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

/* Enrolment ECDH halves live exactly as long as the enrolment session —
 * memory only, keyed by their own public half (join_with_code enrolments
 * do not know the roomId until the ack, so the wrap's joinerEcdhPub field
 * is the only reliable lookup key). Bounded by enrolment count per page
 * life; entries drop on unwrap or teardown. */
const enrolmentKeys = new Map<string, EnrolmentKeyExchange>();

export function retainEnrolmentKey(kx: EnrolmentKeyExchange): void {
  enrolmentKeys.set(kx.ecdhPub, kx);
}

export function enrolmentKeyFor(ecdhPub: string): EnrolmentKeyExchange | undefined {
  return enrolmentKeys.get(ecdhPub);
}

export function dropEnrolmentKey(ecdhPub: string): void {
  enrolmentKeys.delete(ecdhPub);
}

export async function generateEnrolmentKeyExchange(): Promise<EnrolmentKeyExchange> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  return { ecdhPub: bytesToBase64url(new Uint8Array(spki)), privateKey: pair.privateKey, publicKey: pair.publicKey };
}

export interface ContentKeyWrap {
  kind: 'content-key-wrap';
  roomId: string;
  fromPid: string;
  toPid: string;
  /** The joiner key the member SAW — the joiner rejects any wrap whose
   *  signed tuple names a key that is not its own. */
  joinerEcdhPub: string;
  memberEphPub: string;
  ciphertext: string;
  sig: string;
}

/** Canonical signing tuple — room and participant context bind the wrap
 *  to exactly one enrolment in exactly one room. */
function wrapSigningString(w: Omit<ContentKeyWrap, 'sig'>): string {
  return ['sharetexts-keywrap-v2', w.roomId, w.fromPid, w.toPid, w.joinerEcdhPub, w.memberEphPub, w.ciphertext].join('|');
}

async function deriveWrapKey(memberPriv: CryptoKey, joinerPub: CryptoKey): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: joinerPub }, memberPriv, 256);
  const hkdfKey = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('sharetexts-keywrap-v2') },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Member side: wrap the room's contentSecret for one joiner. The member's
 *  own ephemeral ECDH pair is generated per wrap and discarded — forward
 *  secrecy for the brokerage itself. */
export async function wrapContentKey(params: {
  roomId: string;
  fromPid: string;
  toPid: string;
  joinerEcdhPub: string;
  contentSecret: string;
  signKeypair: MembershipKeypair;
}): Promise<ContentKeyWrap | null> {
  try {
    const joinerPub = await crypto.subtle.importKey('spki', bytesFromBase64url(params.joinerEcdhPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const wrapKey = await deriveWrapKey(eph.privateKey, joinerPub);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, new TextEncoder().encode(params.contentSecret));
    // The iv rides inside the ciphertext envelope: prefix it, base64url the
    // concatenation — one field, no extra validation surface.
    const joined = new Uint8Array(iv.length + ct.byteLength);
    joined.set(iv, 0);
    joined.set(new Uint8Array(ct), iv.length);
    const ephSpki = await crypto.subtle.exportKey('spki', eph.publicKey);
    const wrap: Omit<ContentKeyWrap, 'sig'> = {
      kind: 'content-key-wrap',
      roomId: params.roomId,
      fromPid: params.fromPid,
      toPid: params.toPid,
      joinerEcdhPub: params.joinerEcdhPub,
      memberEphPub: bytesToBase64url(new Uint8Array(ephSpki)),
      ciphertext: bytesToBase64url(joined),
    };
    const sigBytes = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      params.signKeypair.privateKey,
      new TextEncoder().encode(wrapSigningString(wrap)),
    );
    return { ...wrap, sig: bytesToBase64url(new Uint8Array(sigBytes)) };
  } catch {
    return null;
  }
}

/** Joiner side: verify and unwrap. `rosterSignPubs` maps pid → signPub of
 *  every rostered member exactly as the credential ack/roster frames
 *  delivered them. Returns the contentSecret, or null on ANY deviation —
 *  failure is always total, never partial. */
export async function unwrapContentKey(
  wrap: ContentKeyWrap,
  own: EnrolmentKeyExchange,
  rosterSignPubs: Record<string, string>,
): Promise<string | null> {
  try {
    if (wrap.kind !== 'content-key-wrap') return null;
    // The substitution check first: the signed tuple must name MY key.
    if (wrap.joinerEcdhPub !== own.ecdhPub) return null;
    const signerPub = rosterSignPubs[wrap.fromPid];
    if (!signerPub) return null;
    const verifyKey = await crypto.subtle.importKey('spki', bytesFromBase64url(signerPub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const { sig, ...unsigned } = wrap;
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      bytesFromBase64url(sig) as BufferSource,
      new TextEncoder().encode(wrapSigningString(unsigned)),
    );
    if (!valid) return null;
    const joined = bytesFromBase64url(wrap.ciphertext);
    if (joined.length < 13) return null;
    const iv = joined.slice(0, 12);
    const ct = joined.slice(12);
    const memberPub = await crypto.subtle.importKey('spki', bytesFromBase64url(wrap.memberEphPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const wrapKey = await deriveWrapKey(own.privateKey, memberPub);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, wrapKey, ct as BufferSource);
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
