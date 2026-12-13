/**
 * File integrity hashing. Extracted verbatim from SessionContext
 * (Round 03); semantics unchanged.
 */

import { hexOf } from '../binaryUtils.ts';

function sha256HexInWorker(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sha256.worker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      reject(error);
      return;
    }
    const finish = (error?: Error, hex?: string) => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try { worker.terminate(); } catch { /* already gone */ }
      if (error) reject(error);
      else resolve(hex!);
    };
    worker.onmessage = (event: MessageEvent<{ ok?: boolean; hex?: string; error?: { name?: string; message?: string } }>) => {
      const data = event.data;
      if (data?.ok && typeof data.hex === 'string') finish(undefined, data.hex);
      else {
        const error = new Error(data?.error?.message || 'SHA-256 worker failed');
        if (data?.error?.name) error.name = data.error.name;
        finish(error);
      }
    };
    worker.onerror = (event) => finish(new Error(event.message || 'SHA-256 worker failed'));
    worker.onmessageerror = () => finish(new Error('SHA-256 worker returned an unreadable message'));
    try {
      worker.postMessage({ blob });
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function sha256HexOnMainThread(blob: Blob): Promise<string> {
  // True streaming SHA-256 over the file bytes. It MUST produce the same
  // digest as the fast path: a chunk-combined hash-of-hashes would be a
  // different construction, and a sender on one path and a receiver on the
  // other would disagree about identical bytes. The `.ts` suffix keeps this
  // fallback runnable under Node's type stripping; bundlers accept it either way.
  const { Sha256Stream } = await import('../sha256.ts');
  const stream = new Sha256Stream();
  const CH = 1024 * 1024;
  for (let off = 0; off < blob.size; off += CH) {
    stream.update(new Uint8Array(await blob.slice(off, Math.min(blob.size, off + CH)).arrayBuffer()));
  }
  return hexOf(stream.final());
}

/**
 * SHA-256 hex of a Blob/File with bounded memory at any size.
 *
 * Fast path: browsers that accept a Blob directly stream it natively. Some
 * engines (Chromium and some WebViews) reject Blob in digest(); the streaming
 * fallback then runs in a worker, because its compression rounds otherwise
 * occupy the same event loop as transfer progress rendering and socket writes.
 * A worker failure falls back to the same streaming hash on the main thread —
 * integrity is more important than scheduling.
 */
export async function sha256Hex(blob: Blob): Promise<string> {
  try {
    return hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', blob as unknown as BufferSource)));
  } catch {
    if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
      try {
        return await sha256HexInWorker(blob);
      } catch { /* fall through to the correctness-preserving main-thread path */ }
    }
    return sha256HexOnMainThread(blob);
  }
}
