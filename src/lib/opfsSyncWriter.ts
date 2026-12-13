/**
 * Main-thread client for the one-file OPFS sync writer worker.
 *
 * The worker performs in-place positional writes; this class only serializes
 * RPC responses back to the chunk sequence they belong to. Write payloads are
 * transferred, not copied: a 128 KiB network chunk does not acquire another
 * 128 KiB clone on its way to disk.
 */

export interface OpfsSyncWriter {
  /** Size of the file when the access handle was opened. */
  readonly initialSize: number;
  /** Write every byte at an absolute file position. `data` is neutered. */
  write(position: number, data: ArrayBuffer, flush?: boolean): Promise<void>;
  flush(): Promise<void>;
  size(): Promise<number>;
  close(): Promise<void>;
}

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

function reviveError(payload: { name?: string; message?: string } | undefined): Error {
  const error = new Error(payload?.message || 'OPFS worker operation failed');
  error.name = payload?.name || 'Error';
  return error;
}

class WorkerOpfsSyncWriter implements OpfsSyncWriter {
  initialSize: number;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private failed: Error | null = null;
  private closed = false;

  private constructor(private readonly worker: Worker, initialSize: number) {
    this.initialSize = initialSize;
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as { id?: number; ok?: boolean; error?: { name?: string; message?: string } } & Record<string, unknown>;
      if (typeof data?.id !== 'number') return;
      const waiter = this.pending.get(data.id);
      if (!waiter) return;
      this.pending.delete(data.id);
      if (data.ok) waiter.resolve(data);
      else waiter.reject(reviveError(data.error));
    };
    worker.onerror = (event) => {
      this.failAll(new Error(event.message || 'OPFS worker failed'));
    };
    worker.onmessageerror = () => {
      this.failAll(new Error('OPFS worker returned an unreadable message'));
    };
  }

  static async open(fileName: string, mode: 'fresh' | 'restore'): Promise<OpfsSyncWriter> {
    if (typeof Worker === 'undefined') {
      const error = new Error('Web Workers are unavailable');
      error.name = 'NotSupportedError';
      throw error;
    }

    let lastError: Error | null = null;
    // A reload can race the previous page's worker while the browser tears it
    // down. OPFS access handles are exclusive, so restoration retries that
    // brief lock briefly; a fresh unrelated transfer does not pay the cost.
    const attempts = mode === 'restore' ? 6 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./opfsWriter.worker.ts', import.meta.url), { type: 'module' });
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
      const client = new WorkerOpfsSyncWriter(worker, 0);
      try {
        const opened = await Promise.race([
          client.request({
            op: 'open',
            fileName,
            create: mode === 'fresh',
            reset: mode === 'fresh',
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out opening OPFS sync writer')), 5000)),
        ]);
        client.initialSize = typeof opened.size === 'number' ? opened.size : 0;
        return client;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        lastError = err;
        client.terminate();
        const lockRace = err.name === 'NoModificationAllowedError' || err.name === 'InvalidStateError';
        if (!lockRace || attempt === attempts - 1) throw err;
        await new Promise(resolve => setTimeout(resolve, 90 * (attempt + 1)));
      }
    }
    throw lastError ?? new Error('Could not open OPFS sync writer');
  }

  private request(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<Record<string, unknown>> {
    if (this.failed) return Promise.reject(this.failed);
    if (this.closed && payload.op !== 'close') return Promise.reject(new Error('OPFS writer is closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, ...payload }, transfer);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private failAll(error: Error) {
    if (!this.failed) this.failed = error;
    for (const waiter of this.pending.values()) waiter.reject(this.failed);
    this.pending.clear();
  }

  private terminate() {
    try { this.worker.terminate(); } catch { /* already gone */ }
    this.failAll(new Error('OPFS worker terminated'));
  }

  async write(position: number, data: ArrayBuffer, flush = false): Promise<void> {
    await this.request({ op: 'write', position, data, flush }, [data]);
  }

  async flush(): Promise<void> {
    await this.request({ op: 'flush' });
  }

  async size(): Promise<number> {
    const result = await this.request({ op: 'size' });
    return typeof result.size === 'number' ? result.size : 0;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      // close() is synchronous and small inside the worker, but a browser
      // shutdown can race it. Never let transfer teardown hang behind it.
      await Promise.race([
        this.request({ op: 'close' }),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
    } finally {
      this.terminate();
    }
  }
}

/**
 * Open the OPFS file through an in-place sync access handle.
 *   fresh   — create/truncate for a brand-new transfer attempt
 *   restore — require an existing file and preserve every byte already there
 *
 * The restore mode is the sync-access equivalent of reopening a stream with
 * `keepExistingData: true`, but without the swap-file copy or the
 * close-before-durable semantics that make streamed OPFS writes unsuitable as
 * a crash-resume substrate.
 */
export async function openOpfsSyncWriter(fileName: string, mode: 'fresh' | 'restore'): Promise<OpfsSyncWriter> {
  return WorkerOpfsSyncWriter.open(fileName, mode);
}
