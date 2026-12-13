/**
 * Checkpointable wrapper around `FileSystemWritableFileStream`.
 *
 * The stream API is transactional: positional writes live in a swap file and
 * become part of the target OPFS file only when the stream closes. That is a
 * poor crash-resume primitive by itself, but closing and reopening with
 * `keepExistingData: true` is an explicit commit point. This wrapper serializes
 * writes and those commit points behind one promise chain, giving browsers
 * without worker `createSyncAccessHandle()` the same honesty rule:
 *
 *   a checkpoint is persisted only after every write it describes has been
 *   committed by a close; writes after the checkpoint are not claimed.
 *
 * Prefer the sync-access worker when available — this close/reopen path is the
 * compatibility substrate, not the fast path.
 */
export interface OpfsStreamWriter {
  write(chunk: { type: 'write'; position: number; data: ArrayBuffer }): Promise<void>;
  /** Commit all preceding writes, then reopen without truncating. */
  flush(): Promise<void>;
  /** Commit and leave closed. */
  close(): Promise<void>;
}

export async function openOpfsStreamWriter(
  handle: FileSystemFileHandle,
  mode: 'fresh' | 'restore',
): Promise<OpfsStreamWriter> {
  let writable = await handle.createWritable(mode === 'restore' ? { keepExistingData: true } : undefined);
  let chain: Promise<void> = Promise.resolve();
  let closed = false;

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = chain.then(operation);
    chain = result.then(() => undefined, () => undefined);
    return result;
  }

  return {
    write(chunk) {
      return enqueue(async () => {
        if (closed) throw new Error('OPFS stream writer is closed');
        await writable.write(chunk);
      });
    },

    flush() {
      return enqueue(async () => {
        if (closed) return;
        await writable.close();
        writable = await handle.createWritable({ keepExistingData: true });
      });
    },

    close() {
      return enqueue(async () => {
        if (closed) return;
        await writable.close();
        closed = true;
      });
    },
  };
}
