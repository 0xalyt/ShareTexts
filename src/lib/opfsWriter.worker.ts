/**
 * Dedicated OPFS random-access writer.
 *
 * `FileSystemWritableFileStream` is transactional: bytes written through it
 * are not reflected in the target OPFS file until `close()` commits the swap
 * file. That is the right default for document editors, but it makes a
 * browser crash indistinguishable from "nothing was ever written" for a
 * resumable transfer. `createSyncAccessHandle()` is intentionally different:
 * it performs positional in-place writes inside OPFS. The API is exposed only
 * inside a dedicated worker, so this small worker is the durability boundary.
 *
 * The main thread owns ordering, encryption, consent, and the bitmap. This
 * worker owns exactly one open access handle and acknowledges only writes
 * that completely landed at their requested byte position.
 */

interface SyncAccessHandleLike {
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(size: number): void;
  getSize(): number;
  flush(): void;
  close(): void;
}

type OpfsWorkerRequest =
  | { id: number; op: 'open'; fileName: string; create: boolean; reset: boolean }
  | { id: number; op: 'write'; position: number; data: ArrayBuffer; flush?: boolean }
  | { id: number; op: 'flush' }
  | { id: number; op: 'size' }
  | { id: number; op: 'close' };

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<OpfsWorkerRequest>) => void) | null;
  postMessage(message: unknown): void;
};

let access: SyncAccessHandleLike | null = null;

function errorPayload(error: unknown): { name: string; message: string } {
  const err = error as { name?: unknown; message?: unknown };
  return {
    name: typeof err?.name === 'string' ? err.name : 'Error',
    message: typeof err?.message === 'string' ? err.message : String(error),
  };
}

function noSpace(position: number): Error {
  const error = new Error(`OPFS write did not land at byte ${position}: out of space`);
  error.name = 'QuotaExceededError';
  return error;
}

function requireAccess(): SyncAccessHandleLike {
  if (!access) throw new Error('OPFS access handle is not open');
  return access;
}

async function handle(request: OpfsWorkerRequest): Promise<Record<string, unknown>> {
  switch (request.op) {
    case 'open': {
      if (!/^[a-z0-9.-]{1,128}$/i.test(request.fileName)) throw new Error('Invalid OPFS file name');
      if (access) {
        try { access.close(); } catch { /* replacing a broken handle */ }
        access = null;
      }
      const dir = await navigator.storage.getDirectory();
      const handle = await dir.getFileHandle(request.fileName, { create: request.create });
      const createSync = (handle as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
      }).createSyncAccessHandle;
      if (typeof createSync !== 'function') {
        const error = new Error('createSyncAccessHandle is unavailable in this browser');
        error.name = 'NotSupportedError';
        throw error;
      }
      access = await createSync.call(handle);
      if (request.reset) access.truncate(0);
      return { size: access.getSize() };
    }
    case 'write': {
      const target = requireAccess();
      if (!(request.data instanceof ArrayBuffer)) throw new Error('OPFS write payload is not an ArrayBuffer');
      if (!Number.isSafeInteger(request.position) || request.position < 0) throw new Error('Invalid OPFS write position');
      const bytes = new Uint8Array(request.data);
      let written = 0;
      // The spec permits a short write. Treat anything short as incomplete by
      // continuing; a zero/negative write is an error, never silent progress.
      while (written < bytes.byteLength) {
        const n = target.write(bytes.subarray(written), { at: request.position + written });
        if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`OPFS write stopped after ${written}/${bytes.byteLength} bytes`);
        // Chromium's in-memory OPFS (private windows) reports a full disk as a
        // huge count (an unsigned error code) instead of throwing. The bytes
        // never landed, so a count past the request is a failed write.
        if (n > bytes.byteLength - written) throw noSpace(request.position + written);
        written += n;
      }
      if (target.getSize() < request.position + written) throw noSpace(request.position + written);
      if (request.flush) target.flush();
      return { written, size: target.getSize() };
    }
    case 'flush':
      requireAccess().flush();
      return { size: requireAccess().getSize() };
    case 'size':
      return { size: requireAccess().getSize() };
    case 'close': {
      if (access) {
        access.close();
        access = null;
      }
      return {};
    }
    default:
      throw new Error('Unknown OPFS worker operation');
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  void handle(request).then(
    (result) => scope.postMessage({ id: request.id, ok: true, ...result }),
    (error) => scope.postMessage({ id: request.id, ok: false, error: errorPayload(error) }),
  );
};

