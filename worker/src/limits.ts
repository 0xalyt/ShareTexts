/**
 * limits.ts — every number a Circle mailbox enforces, in one place.
 *
 * These are abuse bounds, not product promises: a circle of real devices will
 * never come near them. They are exported so the Worker, the client and the
 * gate all quote the same numbers instead of drifting apart.
 */
export const CIRCLE_LIMITS = {
  /** One sealed chunk: 1 MiB of ciphertext. */
  chunkBytes: 1024 * 1024,
  /** Chunks per item → 200 MiB sealed per item. */
  chunksPerItem: 200,
  /** Items retained per circle (oldest expire first). */
  itemsPerCircle: 500,
  /** An item leaves the mailbox 30 days after it was sealed. */
  itemTtlMs: 30 * 24 * 60 * 60 * 1000,
  /** Devices per circle. Small on purpose: this is a personal circle. */
  membersPerCircle: 12,
  /** Signed membership-log entries kept. */
  logEntries: 5000,
  /** Outstanding invites. */
  invitesPerCircle: 20,
  /** Invite lifetime (ADR: 10 minutes). */
  inviteTtlMs: 10 * 60 * 1000,
  /** Request clock window. */
  clockSkewMs: 60 * 1000,
  /** Nonce memory (ADR: 5 minutes). */
  nonceWindowMs: 5 * 60 * 1000,
  /** Total sealed bytes retained in one circle. */
  bytesPerCircle: 512 * 1024 * 1024,
  /** Total sealed bytes retained across every circle one device key created.
   *  Hop deliberately keeps one circle per browser, so the per-circle budget is
   *  also the honest per-owner budget: sharing even the largest 190 MiB item
   *  never comes near it, while one key cannot multiply the free storage tier
   *  by opening parallel mailboxes. */
  bytesPerOwner: 512 * 1024 * 1024,
  /** Byte-bearing circles one owner may hold at once. The product keeps one;
   *  four leaves room for unlink/relink overlap without letting one key turn
   *  thousands of tiny circles into unbounded quota-metadata rows. Empty
   *  circles do not count until bytes arrive — creation is not proof of key
   *  ownership, but uploading through membership is. */
  circlesPerOwner: 4,
  /** A circle whose members have been silent for 35 days is deleted. Items
   *  expire at 30 days, so by 35 days of no member activity every byte in the
   *  mailbox would already be unreadable/expired; the five extra days absorb
   *  alarm delay without deleting anything a member could still fetch. */
  idleMs: 35 * 24 * 60 * 60 * 1000,
  /** Pending joiners waiting for approval. */
  pendingPerCircle: 5,
  /** Live sockets one device may hold open. */
  socketsPerDevice: 4,
  /** Public keys and signatures, as serialized text. */
  keyChars: 512,
  /** ML-KEM-768 public keys are 1184 bytes — about 1579 base64url chars.
   *  Post-quantum keys are simply bigger; the cap fits them exactly. */
  kemChars: 1664,
  /** One wrapped circle key, as serialized text. */
  wrapChars: 4096,
  /** How often an idle mailbox sweeps nonces, invites and pending joiners. */
  sweepMs: 10 * 60 * 1000,
  /** Hard request body cap: one chunk plus headers. */
  bodyBytes: 1024 * 1024 + 8192,
} as const;

export type BoundedBody =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'too_large' | 'unreadable' };

/**
 * Read a request body with a hard byte ceiling. The oversize path cancels the
 * stream as soon as the first byte past the cap arrives instead of buffering
 * the whole attack first; the accepted path is bounded by the same cap because
 * chunk/chunk-upload callers still need one contiguous byte range for their
 * signature or parser. Content-Length is only a fast rejection — the stream
 * itself remains authoritative when the header lies.
 */
export async function readBodyCapped(request: Request, maxBytes: number): Promise<BoundedBody> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await request.body?.cancel(); } catch { /* already closing or locked */ }
    return { ok: false, reason: 'too_large' };
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        try { await reader.cancel(); } catch { /* the peer is already gone */ }
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'unreadable' };
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }

  if (chunks.length === 0) return { ok: true, bytes: new Uint8Array(0) };
  if (chunks.length === 1) return { ok: true, bytes: chunks[0] };
  const out = new Uint8Array(bytes);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

export class ByteLimitExceededError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Request body exceeded its ${maxBytes}-byte ceiling.`);
    this.name = 'ByteLimitExceededError';
  }
}

/**
 * Pass-through body stream with a hard byte ceiling. Unlike readBodyCapped it
 * does not buffer: callers can hand the returned stream to R2 while the reader
 * still cancels/error propagates at the first byte beyond the declared object
 * or part length. That keeps a chunked/dishonest client from turning a small
 * reservation into many stored megabytes before a completion-time size check.
 */
export function capStreamBytes(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let seen = 0;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try { reader.releaseLock(); } catch { /* a read/cancel transition already released it */ }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            release();
            controller.close();
            return;
          }
          if (!value || value.byteLength === 0) continue;
          seen += value.byteLength;
          if (seen > maxBytes) {
            const error = new ByteLimitExceededError(maxBytes);
            try { await reader.cancel(error); } catch { /* the network side is already gone */ }
            release();
            controller.error(error);
            return;
          }
          controller.enqueue(value);
          return;
        }
      } catch (error) {
        release();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); } catch { /* already closed */ }
      release();
    },
  });
}

export type BoundedJson<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'too_large' | 'bad_json' | 'unreadable' };

/** JSON companion to readBodyCapped: one bounded read, one parse, never a
 *  whole unbounded body merely to discover that it was too large. */
export async function readJsonCapped<T>(request: Request, maxBytes: number): Promise<BoundedJson<T>> {
  const body = await readBodyCapped(request, maxBytes);
  if (!body.ok) return { ok: false, reason: body.reason };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body.bytes)) as T };
  } catch {
    return { ok: false, reason: 'bad_json' };
  }
}
