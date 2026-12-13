/**
 * Transfer chunk reader/encryptor. File bytes are read and encrypted here so
 * the room's main event loop remains free for rendering, socket writes, and
 * cancellation while large transfers are in flight.
 */

type InitRequest = {
  type: 'init';
  file: Blob;
  key: ArrayBuffer;
  transferIdBytes: ArrayBuffer;
  chunkSize: number;
};

type EncryptRequest = { type: 'encrypt'; id: number; index: number };
type WorkerRequest = InitRequest | EncryptRequest;

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

function errorPayload(error: unknown): { name: string; message: string } {
  const err = error as { name?: unknown; message?: unknown };
  return {
    name: typeof err?.name === 'string' ? err.name : 'Error',
    message: typeof err?.message === 'string' ? err.message : String(error),
  };
}

let ready: Promise<{
  file: Blob;
  key: CryptoKey;
  transferIdBytes: Uint8Array;
  chunkSize: number;
}> | null = null;

scope.onmessage = (event) => {
  const request = event.data;
  if (request?.type === 'init') {
    ready = (async () => {
      if (!(request.file instanceof Blob)) throw new Error('Chunk worker expected a Blob');
      if (!(request.transferIdBytes instanceof ArrayBuffer) || request.transferIdBytes.byteLength !== 16) {
        throw new Error('Chunk worker expected a 16-byte transfer id');
      }
      if (!Number.isSafeInteger(request.chunkSize) || request.chunkSize <= 0) throw new Error('Invalid transfer chunk size');
      const key = await crypto.subtle.importKey('raw', request.key, { name: 'AES-GCM' }, false, ['encrypt']);
      return {
        file: request.file,
        key,
        transferIdBytes: new Uint8Array(request.transferIdBytes),
        chunkSize: request.chunkSize,
      };
    })();
    ready.then(
      () => scope.postMessage({ type: 'ready', ok: true }),
      (error) => scope.postMessage({ type: 'ready', ok: false, error: errorPayload(error) }),
    );
    return;
  }
  if (request?.type !== 'encrypt' || !ready) return;
  void ready.then(async ({ file, key, transferIdBytes, chunkSize }) => {
    const offset = request.index * chunkSize;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.size) throw new Error('Transfer chunk outside the fixed grid');
    const plain = await file.slice(offset, Math.min(file.size, offset + chunkSize)).arrayBuffer();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
    const packet = new Uint8Array(20 + ciphertext.byteLength + iv.length);
    packet.set(transferIdBytes, 0);
    new DataView(packet.buffer).setUint32(16, request.index, true);
    packet.set(iv, 20);
    packet.set(new Uint8Array(ciphertext), 20 + iv.length);
    scope.postMessage({ type: 'chunk', id: request.id, ok: true, packet: packet.buffer }, [packet.buffer]);
  }).catch((error) => {
    scope.postMessage({ type: 'chunk', id: request.id, ok: false, error: errorPayload(error) });
  });
};
