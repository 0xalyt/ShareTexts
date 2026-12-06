/**
 * File integrity hashing. Extracted verbatim from SessionContext
 * (Round 03); semantics unchanged.
 */

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

/**
 * SHA-256 hex of a Blob/File with bounded memory at any size.
 *
 * Fast path: browsers that accept a Blob directly stream it natively. Some
 * engines (older Chromium, some WebViews) reject Blob in digest() — the
 * fallback then hashes per-64KB slice and combines the per-chunk digests
 * into one final hash. Same corruption-detection power (any changed byte
 * changes a chunk hash), but memory stays at 32 bytes per chunk (~1 MB for
 * a 2 GB file) instead of the whole file.
 */
export async function sha256Hex(blob: Blob): Promise<string> {
  try {
    return toHex(await crypto.subtle.digest('SHA-256', blob as unknown as BufferSource));
  } catch {
    // Fallback — true streaming SHA-256 over the file bytes. It MUST produce
    // the same digest as the fast path: a chunk-combined hash-of-hashes would
    // be a different construction, and a sender on one path and a receiver on
    // the other would disagree about identical bytes.
    // The `.ts` suffix keeps this fallback runnable under Node's type
    // stripping (no extension resolution there); bundlers accept it either way.
    const { Sha256Stream, hexOf } = await import('../sha256.ts');
    const stream = new Sha256Stream();
    const CH = 1024 * 1024;
    for (let off = 0; off < blob.size; off += CH) {
      stream.update(new Uint8Array(await blob.slice(off, Math.min(blob.size, off + CH)).arrayBuffer()));
    }
    return hexOf(stream.final());
  }
}
