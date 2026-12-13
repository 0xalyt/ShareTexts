/**
 * Streaming SHA-256 worker. The browser can clone a File reference into a
 * worker without copying its bytes; reading and compressing those bytes here
 * keeps the transfer event loop free for progress rendering and socket writes.
 */
import { hexOf } from '../binaryUtils.ts';
import { Sha256Stream } from '../sha256.ts';

type HashRequest = { blob?: unknown };

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<HashRequest>) => void) | null;
  postMessage(message: unknown): void;
};

function errorPayload(error: unknown): { name: string; message: string } {
  const err = error as { name?: unknown; message?: unknown };
  return {
    name: typeof err?.name === 'string' ? err.name : 'Error',
    message: typeof err?.message === 'string' ? err.message : String(error),
  };
}

async function hash(blob: Blob): Promise<string> {
  const stream = new Sha256Stream();
  const CHUNK = 1024 * 1024;
  for (let offset = 0; offset < blob.size; offset += CHUNK) {
    const end = Math.min(blob.size, offset + CHUNK);
    stream.update(new Uint8Array(await blob.slice(offset, end).arrayBuffer()));
  }
  return hexOf(stream.final());
}

scope.onmessage = (event) => {
  const blob = event.data?.blob;
  void (async () => {
    if (!(blob instanceof Blob)) throw new Error('SHA-256 worker expected a Blob');
    return hash(blob);
  })().then(
    (hex) => scope.postMessage({ ok: true, hex }),
    (error) => scope.postMessage({ ok: false, error: errorPayload(error) }),
  );
};
