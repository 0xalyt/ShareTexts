import crypto from 'node:crypto';

export function hmacSha256(key, data) {
  return crypto.createHmac('sha256', Buffer.from(key)).update(Buffer.from(data)).digest();
}

export function hkdfExtractSha256(salt, ikm) {
  // HMAC with an empty key is the RFC 5869 all-zero HashLen key after padding.
  return hmacSha256(Buffer.from(salt ?? []), Buffer.from(ikm));
}

export function hkdfExpandSha256(prk, info, length) {
  if (!Number.isInteger(length) || length < 1 || length > 255 * 32) {
    throw new Error(`invalid HKDF output length ${length}`);
  }
  const out = [];
  let previous = Buffer.alloc(0);
  let counter = 0;
  let produced = 0;
  while (produced < length) {
    counter += 1;
    previous = hmacSha256(prk, Buffer.concat([previous, Buffer.from(info ?? []), Buffer.from([counter])]));
    out.push(previous);
    produced += previous.length;
  }
  return Buffer.concat(out).subarray(0, length);
}

export function hkdfSha256({ ikm, salt = Buffer.alloc(0), info = Buffer.alloc(0), length = 32 }) {
  return hkdfExpandSha256(hkdfExtractSha256(salt, ikm), info, length);
}

export function sha256(data) {
  return crypto.createHash('sha256').update(Buffer.from(data)).digest();
}

export function sha512(data) {
  return crypto.createHash('sha512').update(Buffer.from(data)).digest();
}

export function randomBytes(length) {
  return crypto.randomBytes(length);
}

export function timingSafeEqualBytes(a, b) {
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  if (aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}
