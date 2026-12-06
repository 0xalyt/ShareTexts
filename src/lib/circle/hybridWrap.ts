import { b64u, deriveAesKey, fromB64u, openChunk, sealChunk, SAS_TABLE } from './seal';
import { kemDecapsulate, kemEncapsulate, KEM_CIPHERTEXT_BYTES, KEM_PUBLIC_BYTES } from './pqc';
import { hexOf } from '../binaryUtils';

const enc = new TextEncoder();
const curve = 'X25519';

export async function signingKeyDigest(signPub: string): Promise<string> {
  return b64u(await crypto.subtle.digest('SHA-256', fromB64u(signPub)));
}

export async function newHybridDh(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits']) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

function readKey(value: string, size: number): Uint8Array {
  const bytes = fromB64u(value);
  if (bytes.length !== size || b64u(bytes) !== value) throw new Error('BAD_HYBRID_KEY');
  return bytes;
}

async function sharedBits(privateKey: CryptoKey, remote: string): Promise<Uint8Array> {
  const publicKey = await crypto.subtle.importKey('raw', readKey(remote, 32), curve, false, []);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: curve, public: publicKey }, privateKey, 256));
}

export async function hybridInviteId(circleId: string, secret: string, inviterDh: string, inviterSign: string): Promise<string> {
  readKey(secret, 32);
  readKey(inviterDh, 32);
  readKey(inviterSign, 32);
  return hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256',
    enc.encode(JSON.stringify(['st/hop/invite/v3', circleId, secret, inviterDh, inviterSign])),
  )));
}

export async function hybridTranscript(fields: {
  circleId: string; inviteId: string; inviterDh: string; inviterSign: string;
  joinerId: string; joinerDh: string; joinerSign: string; joinerKem: string;
}): Promise<Uint8Array> {
  const { circleId, inviteId, inviterDh, inviterSign, joinerId, joinerDh, joinerSign, joinerKem } = fields;
  readKey(inviterDh, 32);
  readKey(inviterSign, 32);
  readKey(joinerDh, 32);
  readKey(joinerKem, KEM_PUBLIC_BYTES);
  return new Uint8Array(await crypto.subtle.digest('SHA-256',
    enc.encode(JSON.stringify(['st/hop/transcript/v3', circleId, inviteId, inviterDh, inviterSign, joinerId, joinerDh, joinerSign, joinerKem])),
  ));
}

export async function hybridEmoji(privateKey: CryptoKey, remote: string, secret: string, transcript: Uint8Array): Promise<string[]> {
  const secretBytes = readKey(secret, 32);
  const shared = await sharedBits(privateKey, remote);
  const ikm = new Uint8Array(64);
  try {
    ikm.set(shared);
    ikm.set(secretBytes, 32);
    const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: transcript, info: enc.encode('st/hop/sas/v3') }, base, 32);
    return [...new Uint8Array(bits)].map(byte => SAS_TABLE[byte % SAS_TABLE.length]);
  } finally {
    secretBytes.fill(0);
    shared.fill(0);
    ikm.fill(0);
  }
}

async function wrapKey(privateKey: CryptoKey, remote: string, kemSecret: Uint8Array, transcript: Uint8Array) {
  const ikm = new Uint8Array(64);
  try {
    const shared = await sharedBits(privateKey, remote);
    ikm.set(shared);
    shared.fill(0);
    ikm.set(kemSecret, 32);
    return await deriveAesKey(ikm, transcript, 'st/hop/wrap/v3');
  } finally {
    ikm.fill(0);
    kemSecret.fill(0);
  }
}

export async function wrapCircleKeyV3(privateKey: CryptoKey, remote: string, kemPub: string, raw: Uint8Array, transcript: Uint8Array): Promise<string> {
  const { cipherText, sharedSecret } = await kemEncapsulate(readKey(kemPub, KEM_PUBLIC_BYTES));
  const key = await wrapKey(privateKey, remote, sharedSecret, transcript);
  const { iv, ct } = await sealChunk(key, raw, transcript);
  return `v3.${b64u(cipherText)}.${b64u(iv)}.${b64u(ct)}`;
}

export async function unwrapCircleKeyV3(privateKey: CryptoKey, remote: string, kemPriv: Uint8Array, wrapped: string, transcript: Uint8Array): Promise<Uint8Array> {
  const [version, kemCt, iv, ct, extra] = wrapped.split('.');
  if (version !== 'v3' || !kemCt || !iv || !ct || extra !== undefined) throw new Error('BAD_HYBRID_WRAP');
  const sealed = { iv: readKey(iv, 12), ct: readKey(ct, 48) };
  const sharedSecret = await kemDecapsulate(readKey(kemCt, KEM_CIPHERTEXT_BYTES), kemPriv);
  return openChunk(await wrapKey(privateKey, remote, sharedSecret, transcript), sealed, transcript);
}
