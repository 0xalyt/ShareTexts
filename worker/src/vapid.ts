/**
 * Web Push for Temporary Space reminders — the full RFC 8291 stack in ~100
 * lines of WebCrypto: an ES256 VAPID JWT (RFC 8292) plus an aes128gcm
 * encrypted payload per subscription. Payloads are deliberately generic
 * ("your space closes soon") — never filenames or content.
 *
 * The VAPID key pair is an operator secret (env): VAPID_PUBLIC_KEY (raw P-256
 * point, base64url), VAPID_PRIVATE_KEY (PKCS8, base64url), VAPID_SUBJECT
 * (mailto: or https: contact). When any is missing, the Space DO skips push
 * quietly and clients keep their in-app countdown (see fallback).
 */

import type { Env } from './types';

export interface PushSub { endpoint: string; p256dh: string; auth: string; }

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function be32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}


/** RFC 8292 VAPID JWT, signed ES256 with the operator's private key. */
async function vapidJwt(env: Env, audience: string): Promise<string> {
  const priv = b64urlDecode(env.VAPID_PRIVATE_KEY!);
  const key = await crypto.subtle.importKey('pkcs8', priv as unknown as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(new TextEncoder().encode(JSON.stringify({ aud: audience, exp, sub: env.VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${header}.${claims}`));
  return `${header}.${claims}.${b64urlEncode(new Uint8Array(sig))}`;
}

/**
 * RFC 8291 §3.4 test hook: the encryption normally generates a fresh server
 * ECDH key pair and salt per message, but the RFC vector (verified in
 * scripts/verify-circle-worker.mjs) needs both pinned. Production never
 * passes this.
 */
export interface EncryptInject {
  asPrivate: CryptoKey;
  asPubRaw: Uint8Array;
  salt: Uint8Array;
}

/**
 * Encrypt a small JSON payload for one subscription, exactly per RFC 8291
 * (key derivation) over RFC 8188 (aes128gcm content coding), one record —
 * payloads are ~120 bytes, far below the 4096-byte record size.
 *
 * The chain, with no step skippable or a browser cannot decrypt:
 *   ecdh_secret  = ECDH(server ephemeral private, user-agent public)
 *   IKM          = HKDF(salt=auth_secret, ikm=ecdh_secret,
 *                       info="WebPush: info" || 0x00 || ua_pub || as_pub, L=32)
 *   CEK          = HKDF(salt=message_salt, ikm=IKM,
 *                       info="Content-Encoding: aes128gcm" || 0x00, L=16)
 *   NONCE        = HKDF(salt=message_salt, ikm=IKM,
 *                       info="Content-Encoding: nonce" || 0x00, L=12)
 *   header       = message_salt(16) || rs(4,BE) || keyid_len(1)=65 || as_pub
 *   plaintext    = payload || 0x02          (delimiter AFTER the data)
 *   ciphertext   = AES-128-GCM(CEK, NONCE, plaintext, aad=empty)
 *   body         = header || ciphertext
 */
export async function encryptPayload(sub: PushSub, payload: string, inject?: EncryptInject): Promise<Uint8Array> {
  const uaPub = b64urlDecode(sub.p256dh);
  const auth = b64urlDecode(sub.auth);
  if (uaPub.length !== 65 || uaPub[0] !== 0x04) throw new Error('bad p256dh key');
  if (auth.length !== 16) throw new Error('bad auth secret');

  // (Casts: the workers-types ECDH overloads mis-describe deriveBits/exportKey
  // for this shape; the runtime is standard WebCrypto ECDH.)
  const subtle = crypto.subtle as unknown as {
    generateKey(alg: object, extractable: boolean, uses: string[]): Promise<CryptoKeyPair>;
    exportKey(fmt: string, key: CryptoKey): Promise<ArrayBuffer>;
    importKey(fmt: string, data: BufferSource, alg: object, extractable: boolean, uses: string[]): Promise<CryptoKey>;
    deriveBits(alg: object, key: CryptoKey, length: number): Promise<ArrayBuffer>;
  };
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  let asPrivate: CryptoKey;
  let asPubRaw: Uint8Array;
  if (inject) {
    asPrivate = inject.asPrivate;
    asPubRaw = inject.asPubRaw;
  } else {
    const keys = await subtle.generateKey(alg, true, ['deriveBits']);
    asPrivate = keys.privateKey;
    asPubRaw = new Uint8Array(await subtle.exportKey('raw', keys.publicKey));
  }
  const uaKey = await subtle.importKey('raw', uaPub as unknown as BufferSource, alg, false, []);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256);

  // Stage 1 — combine the ECDH secret with the per-subscription auth secret.
  const keyInfo = concat(new TextEncoder().encode('WebPush: info'), new Uint8Array([0]), uaPub, asPubRaw);
  const sharedKey = await crypto.subtle.importKey('raw', shared as unknown as BufferSource, 'HKDF', false, ['deriveBits']);
  const ikm = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: auth as unknown as BufferSource, info: keyInfo as unknown as BufferSource },
    sharedKey,
    256,
  );

  // Stage 2 — the message salt keys CEK and nonce INDEPENDENTLY (distinct
  // labels, so no byte of key material is ever shared between them). A fresh
  // salt per message is what keeps AES-GCM nonces unique per subscription.
  const rs = 4096;
  const salt = inject ? inject.salt : crypto.getRandomValues(new Uint8Array(16));
  const ikmKey = await crypto.subtle.importKey('raw', ikm as unknown as BufferSource, 'HKDF', false, ['deriveBits']);
  const cekBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF', hash: 'SHA-256', salt: salt as unknown as BufferSource,
      info: concat(new TextEncoder().encode('Content-Encoding: aes128gcm'), new Uint8Array([0])) as unknown as BufferSource,
    },
    ikmKey,
    128,
  );
  const nonceBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF', hash: 'SHA-256', salt: salt as unknown as BufferSource,
      info: concat(new TextEncoder().encode('Content-Encoding: nonce'), new Uint8Array([0])) as unknown as BufferSource,
    },
    ikmKey,
    96,
  );

  // RFC 8188 §2.1 header: the server public key IS the keyid — without it the
  // receiver cannot reproduce the ECDH secret. idlen is one octet, 65 here.
  const header = concat(salt, be32(rs), new Uint8Array([asPubRaw.length]), asPubRaw);
  const payloadBytes = new TextEncoder().encode(payload);
  if (payloadBytes.length + 1 + 16 > rs) throw new Error('payload too large for one record');
  // Final record: data, then the 0x02 delimiter. No zero padding is needed
  // because the last record is allowed to be short.
  const plaintext = concat(payloadBytes, new Uint8Array([0x02]));

  const encKey = await crypto.subtle.importKey('raw', cekBits as unknown as BufferSource, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    // RFC 8188 §2: the additional data is a ZERO-LENGTH sequence, not the header.
    { name: 'AES-GCM', iv: nonceBits as unknown as BufferSource, tagLength: 128 },
    encKey,
    plaintext as unknown as BufferSource,
  ));
  return concat(header, ciphertext);
}

/** Send one encrypted web-push message. Throws on non-2xx so the caller can prune dead subs. */
export async function sendPush(
  env: Env,
  sub: PushSub,
  payload: Record<string, unknown>,
  opts?: { ttl?: number; topic?: string; urgency?: 'very-low' | 'low' | 'normal' | 'high' },
): Promise<void> {
  const jwt = await vapidJwt(env, new URL(sub.endpoint).origin);
  const pub = env.VAPID_PUBLIC_KEY!;
  const body = await encryptPayload(sub, JSON.stringify(payload));
  const headers: Record<string, string> = {
    'content-type': 'application/octet-stream',
    'content-encoding': 'aes128gcm',
    'content-length': String(body.length),
    'ttl': String(opts?.ttl ?? 0),
    'urgency': opts?.urgency ?? 'normal',
    'authorization': `vapid t=${jwt}, k=${pub}`,
  };
  if (opts?.topic) headers.topic = opts.topic;
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers,
    body: body as unknown as BodyInit,
  });
  if (!res.ok) throw new Error(`push endpoint ${res.status}`);
}

/** Space reminders keep their original one-shot, normal-urgency wire shape. */
export async function sendSpaceReminderPush(env: Env, sub: PushSub, payload: { title: string; body: string }): Promise<void> {
  await sendPush(env, sub, payload);
}
