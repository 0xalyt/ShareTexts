/**
 * SpaceUploader — resilient file uploads for Temporary Spaces (F14).
 *
 * Two paths, chosen by the server at init:
 *   · direct   (≤90 MB): one streaming PUT (the File body is streamed by the
 *     browser — never buffered whole in JS).
 *   · multipart (>90 MB): File.slice parts upload with BOUNDED concurrency
 *     (3), each part retryable independently, with pause / resume / cancel
 *     and server-side resume state (which parts already arrived).
 *
 * Integrity: a SHA-256 digest is computed with an incremental implementation
 * (WebCrypto has no streaming digest) while reading the file in chunks —
 * memory-safe for huge files. Direct uploads verify the received bytes
 * against it before READY. Multipart completion checks the server-recorded
 * parts and final object size instead of re-verifying the whole-file digest.
 * Real progress only: bytes the server acknowledged. No fake completion.
 */

import { initFile, uploadStatus, spaceApiBase, localCreds, headers } from './api';
import { Sha256Stream } from '../sha256';
import { hexOf } from '../binaryUtils';
import type { SpaceItem } from './types';

export type UploadPhase = 'preparing' | 'uploading' | 'verifying' | 'ready' | 'failed' | 'cancelled' | 'paused';

export interface UploadProgress {
  phase: UploadPhase;
  /** Bytes the server has acknowledged. */
  sent: number;
  size: number;
  /** Which path the server chose (known after init). */
  mode?: 'direct' | 'multipart';
  /** 0…1 while phase === 'preparing' (integrity digest being computed). */
  prepare?: number;
  error?: string;
}

export interface UploadHandle {
  readonly itemId: string;
  pause(): void;
  resume(): void;
  cancel(): void;
}

const PART_CONCURRENCY = 3;
const PART_RETRIES = 4;

/** Streaming SHA-256 of a Blob/File, read in 8 MiB chunks. Reports how far
 *  it has read so big files can show honest "preparing" progress. The
 *  incremental implementation lives in ../sha256 — WebCrypto can't stream. */
async function sha256OfBlob(blob: Blob, onProgress?: (read: number, total: number) => void): Promise<string> {
  const hasher = new Sha256Stream();
  const CHUNK = 8 * 1024 * 1024;
  for (let off = 0; off < blob.size; off += CHUNK) {
    const buf = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
    hasher.update(buf);
    onProgress?.(Math.min(off + CHUNK, blob.size), blob.size);
  }
  return hexOf(hasher.final());
}

class CancelledError extends Error {
  constructor() { super('cancelled'); }
}

export interface UploadedFileMeta { name: string; mime: string; size: number }

/** Run a file upload. `done` resolves with the READY item or throws. */
export function uploadFile(
  spaceId: string,
  file: File,
  onUpdate: (p: UploadProgress) => void,
): { handle: UploadHandle; done: Promise<SpaceItem> } {
  const state = {
    paused: false,
    cancelled: false,
    itemId: null as string | null,
    mode: undefined as 'direct' | 'multipart' | undefined,
    sent: 0,
    abort: new AbortController(),
  };

  const waitWhilePaused = async () => {
    while (state.paused && !state.cancelled) await new Promise(r => setTimeout(r, 250));
  };
  const prog = (phase: UploadPhase, extra?: { error?: string; prepare?: number }) =>
    onUpdate({ phase, sent: Math.min(state.sent, file.size), size: file.size, mode: state.mode, ...extra });

  const done = (async () => {
    try {
      prog('preparing', { prepare: 0 });

      // Digest first (streamed) so init can carry it. Direct paths verify it
      // before publishing; multipart completion checks parts and final size.
      const hash = await sha256OfBlob(file, (read, total) => prog('preparing', { prepare: total ? read / total : 0 }));

      const init = await initFile(spaceId, {
        name: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        sha256: hash,
      });
      state.itemId = init.itemId;
      state.mode = init.mode;
      const base = spaceApiBase();
      const creds = localCreds(spaceId)!;

      if (init.mode === 'direct') {
        await waitWhilePaused();
        if (state.cancelled) throw new CancelledError();
        prog('uploading');
        const res = await fetch(`${base}/space/${spaceId}/items/file/direct?itemId=${encodeURIComponent(init.itemId)}`, {
          method: 'PUT',
          headers: { ...headers(creds.token), 'content-type': 'application/octet-stream' },
          body: file,
          signal: state.abort.signal,
        });
        if (!res.ok) {
          const msg = await res.json().then(b => (b as { error?: string }).error || '').catch(() => '');
          throw new Error(msg || 'Upload failed');
        }
        state.sent = file.size;
        prog('verifying');
        const out = (await res.json()) as { item: SpaceItem };
        prog('ready');
        return out.item;
      }

      // ── multipart ────────────────────────────────────────────────────
      const partSize = init.partSize!;
      const partCount = init.partCount!;

      // Resume: which parts did the server already record?
      let have = new Set<number>();
      try {
        const st = await uploadStatus(spaceId, init.itemId);
        if (st?.uploadedParts) have = new Set(st.uploadedParts);
      } catch { /* fresh upload */ }
      state.sent = [...have].reduce((acc, n) => acc + (n === partCount ? file.size - (partCount - 1) * partSize : partSize), 0);
      prog('uploading');

      let nextPart = 1;
      let failure: Error | null = null;
      const uploadOne = async (n: number): Promise<void> => {
        const start = (n - 1) * partSize;
        const end = Math.min(n * partSize, file.size);
        let lastErr: unknown = null;
        for (let attempt = 0; attempt <= PART_RETRIES; attempt++) {
          if (state.cancelled) throw new CancelledError();
          await waitWhilePaused();
          if (failure) return;
          try {
            const res = await fetch(`${base}/space/${spaceId}/items/file/part?itemId=${encodeURIComponent(init.itemId)}&partNumber=${n}`, {
              method: 'PUT',
              headers: { ...headers(creds.token), 'content-type': 'application/octet-stream' },
              body: file.slice(start, end), // Blob slice — streamed, never buffered whole
              signal: state.abort.signal,
            });
            if (!res.ok) throw new Error(`part ${n}: HTTP ${res.status}`);
            if (!have.has(n)) {
              have.add(n);
              state.sent += end - start;
              prog('uploading');
            }
            return;
          } catch (e) {
            if (state.cancelled || (e instanceof DOMException && e.name === 'AbortError')) throw new CancelledError();
            lastErr = e;
            await new Promise(r => setTimeout(r, 600 * Math.pow(2, attempt))); // backoff
          }
        }
        failure = new Error(`Part ${n} didn't upload after ${PART_RETRIES + 1} tries.` + (lastErr instanceof Error ? ` (${lastErr.message})` : ''));
      };

      const workers = Array.from({ length: Math.min(PART_CONCURRENCY, partCount) }, async () => {
        while (!failure && !state.cancelled) {
          await waitWhilePaused();
          if (failure || state.cancelled) return;
          const n = nextPart++;
          if (n > partCount) return;
          if (have.has(n)) continue;
          await uploadOne(n);
        }
      });
      await Promise.all(workers);
      if (state.cancelled) throw new CancelledError();
      if (failure) throw failure;

      prog('verifying');
      const completeRes = await fetch(`${base}/space/${spaceId}/items/file/complete`, {
        method: 'POST',
        headers: { ...headers(creds.token), 'content-type': 'application/json' },
        body: JSON.stringify({ itemId: init.itemId, parts: Array.from({ length: partCount }, (_, i) => ({ partNumber: i + 1 })) }),
        signal: state.abort.signal,
      });
      if (!completeRes.ok) {
        const msg = await completeRes.json().then(b => (b as { error?: string }).error || '').catch(() => '');
        throw new Error(msg || 'Upload failed');
      }
      const out = (await completeRes.json()) as { item: SpaceItem };
      state.sent = file.size;
      prog('ready');
      return out.item;
    } catch (e) {
      if (e instanceof CancelledError || state.cancelled) {
        prog('cancelled');
        void abortUpload(spaceId, state.itemId);
        throw new CancelledError();
      }
      prog('failed', { error: e instanceof Error ? e.message : 'Upload failed' });
      throw e;
    }
  })();

  const handle: UploadHandle = {
    get itemId() { return state.itemId ?? ''; },
    pause() { if (!state.paused) { state.paused = true; prog('paused'); } },
    resume() { if (state.paused) { state.paused = false; prog('uploading'); } },
    cancel() { state.cancelled = true; state.paused = false; state.abort.abort(); },
  };

  return { handle, done };
}

/** Best-effort abort: tells the server to drop the upload + clean parts. */
export async function abortUpload(spaceId: string, itemId: string | null): Promise<void> {
  if (!itemId) return;
  try {
    const base = spaceApiBase();
    const creds = localCreds(spaceId);
    if (!creds) return;
    await fetch(`${base}/space/${spaceId}/items/file/abort?itemId=${encodeURIComponent(itemId)}`, {
      method: 'POST',
      headers: { ...headers(creds.token), 'content-type': 'application/json' },
      body: '{}',
    });
  } catch { /* already gone */ }
}
