/**
 * Large-file chunk encryption. The fast path performs file reads and AES-GCM
 * in a dedicated worker; the fallback is the exact same packet construction
 * on the main thread. Only the scheduling plane differs — never the wire
 * format, chunk grid, IV generation, or key material.
 */
import { encryptBinaryChunk } from './crypto';

export interface TransferChunkEncryptor {
  readonly workerBacked: boolean;
  encrypt(index: number): Promise<Uint8Array>;
  close(): void;
}

function packetFor(transferIdBytes: Uint8Array, index: number, encrypted: ArrayBuffer): Uint8Array {
  const packet = new Uint8Array(20 + encrypted.byteLength);
  packet.set(transferIdBytes, 0);
  new DataView(packet.buffer).setUint32(16, index, true);
  packet.set(new Uint8Array(encrypted), 20);
  return packet;
}

class MainThreadChunkEncryptor implements TransferChunkEncryptor {
  readonly workerBacked = false;

  constructor(
    private readonly file: File,
    private readonly key: CryptoKey,
    private readonly transferIdBytes: Uint8Array,
    private readonly chunkSize: number,
  ) {}

  async encrypt(index: number): Promise<Uint8Array> {
    const offset = index * this.chunkSize;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.file.size) throw new Error('Transfer chunk outside the fixed grid');
    const plain = await this.file.slice(offset, Math.min(this.file.size, offset + this.chunkSize)).arrayBuffer();
    return packetFor(this.transferIdBytes, index, await encryptBinaryChunk(plain, this.key));
  }

  close(): void { /* no resource to release */ }
}

class WorkerChunkEncryptor implements TransferChunkEncryptor {
  readonly workerBacked = true;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<number, { resolve: (packet: Uint8Array) => void; reject: (error: Error) => void }>();

  private constructor(private readonly worker: Worker) {}

  static async create(file: File, key: CryptoKey, transferIdBytes: Uint8Array, chunkSize: number): Promise<WorkerChunkEncryptor> {
    const rawKey = await crypto.subtle.exportKey('raw', key);
    const worker = new Worker(new URL('./transferChunkCrypto.worker.ts', import.meta.url), { type: 'module' });
    const encryptor = new WorkerChunkEncryptor(worker);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Chunk encryption worker did not start')), 5000);
        const onMessage = (event: MessageEvent<{ type?: string; ok?: boolean; error?: { message?: string } }>) => {
          if (event.data?.type !== 'ready') return;
          clearTimeout(timer);
          worker.removeEventListener('message', onMessage);
          if (event.data.ok) resolve();
          else reject(new Error(event.data.error?.message || 'Chunk encryption worker failed to initialize'));
        };
        worker.addEventListener('message', onMessage);
        const idCopy = transferIdBytes.slice().buffer as ArrayBuffer;
        worker.postMessage({ type: 'init', file, key: rawKey, transferIdBytes: idCopy, chunkSize });
      });
    } catch (error) {
      encryptor.close();
      throw error;
    }
    worker.addEventListener('message', (event: MessageEvent<{
      type?: string;
      id?: number;
      ok?: boolean;
      packet?: ArrayBuffer;
      error?: { name?: string; message?: string };
    }>) => {
      const data = event.data;
      if (data?.type !== 'chunk' || typeof data.id !== 'number') return;
      const pending = encryptor.pending.get(data.id);
      if (!pending) return;
      encryptor.pending.delete(data.id);
      if (data.ok && data.packet instanceof ArrayBuffer) pending.resolve(new Uint8Array(data.packet));
      else {
        const error = new Error(data.error?.message || 'Chunk encryption worker failed');
        if (data.error?.name) error.name = data.error.name;
        pending.reject(error);
      }
    });
    worker.addEventListener('error', (event) => {
      encryptor.failAll(new Error(event.message || 'Chunk encryption worker failed'));
    });
    worker.addEventListener('messageerror', () => {
      encryptor.failAll(new Error('Chunk encryption worker returned an unreadable message'));
    });
    return encryptor;
  }

  encrypt(index: number): Promise<Uint8Array> {
    if (this.closed) return Promise.reject(new Error('Chunk encryption worker is closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ type: 'encrypt', id, index });
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.worker.terminate(); } catch { /* already gone */ }
    this.failAll(new Error('Chunk encryption worker is closed'));
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

/** Create the chunk encryptor for one transfer. Small files stay on the
 *  main thread because worker startup can cost more than their whole send;
 *  large files cross into the worker where reading/encryption cannot starve
 *  rendering or socket writes. */
export async function createTransferChunkEncryptor(
  file: File,
  key: CryptoKey,
  transferIdBytes: Uint8Array,
  chunkSize: number,
): Promise<TransferChunkEncryptor> {
  if (file.size >= 1024 * 1024 && typeof Worker !== 'undefined') {
    try {
      return await WorkerChunkEncryptor.create(file, key, transferIdBytes, chunkSize);
    } catch { /* correctness-preserving fallback below */ }
  }
  return new MainThreadChunkEncryptor(file, key, transferIdBytes, chunkSize);
}
