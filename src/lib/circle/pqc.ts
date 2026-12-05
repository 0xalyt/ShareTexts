/**
 * pqc.ts — the post-quantum half of the circle key agreement, honest edition.
 *
 * Why this exists: harvest-now-decrypt-later. Every circle key wrap today is
 * classical ECDH P-256; an adversary recording traffic can store it and open
 * it the day a large enough quantum computer exists. ML-KEM-768 (FIPS 203)
 * is the standardized answer, and the hybrid construction — classical AND
 * post-quantum feeding one key derivation — means the wrap is at least as
 * strong as the stronger of the two: a break of either primitive alone
 * reveals nothing.
 *
 * Honest boundaries, written down so nobody overclaims later:
 *   - The classical half stays P-256 ECDH because deployed device keys are
 *     P-256 and continuity beats churn; ML-KEM carries the quantum weight.
 *   - WebCrypto does not know ML-KEM, so the private half lives in IndexedDB
 *     as plain bytes — it cannot be non-extractable the way the P-256 keys
 *     are. The classical keys remain the non-extractable anchor.
 *   - TLS is out of scope here: browsers negotiate hybrid post-quantum TLS
 *     themselves on modern versions; this layer protects the application-
 *     level wrap, which is what endures in stored mailbox traffic.
 *
 * The library is lazy-loaded: ML-KEM is only ever needed inside pairing,
 * so it must never reach the entry chunk.
 */

export interface KemKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

type MlKem = {
  keygen(): KemKeyPair;
  encapsulate(publicKey: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array };
  decapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array;
};

let kemPromise: Promise<MlKem> | null = null;

function mlkem(): Promise<MlKem> {
  if (!kemPromise) {
    kemPromise = import('@noble/post-quantum/ml-kem.js').then((m) => m.ml_kem768 as MlKem);
  }
  return kemPromise;
}

export async function kemKeygen(): Promise<KemKeyPair> {
  return (await mlkem()).keygen();
}

export async function kemEncapsulate(publicKey: Uint8Array): Promise<{ cipherText: Uint8Array; sharedSecret: Uint8Array }> {
  return (await mlkem()).encapsulate(publicKey);
}

export async function kemDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Promise<Uint8Array> {
  return (await mlkem()).decapsulate(cipherText, secretKey);
}

/** Byte sizes, exported so wire-format code and worker caps quote the same
 *  numbers instead of drifting apart (ML-KEM-768, FIPS 203). */
export const KEM_PUBLIC_BYTES = 1184;
export const KEM_SECRET_BYTES = 2400;
export const KEM_CIPHERTEXT_BYTES = 1088;
export const KEM_SHARED_BYTES = 32;
