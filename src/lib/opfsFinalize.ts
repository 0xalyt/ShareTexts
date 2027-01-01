import { diag } from './diag';

interface FinishedOpfsReceive {
  handle: FileSystemFileHandle;
  writable: { close(): Promise<void> };
  highWater: number;
  finalFlush?: () => Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Commits a fully written OPFS receive and reads it back. Never returns a
 *  file shorter or longer than the bytes that were written. */
export async function closeOpfsReceiveExact(opfs: FinishedOpfsReceive, label: string): Promise<File> {
  // The sync writer's close() gives up after a short teardown timeout, and on
  // a large file an unflushed close can leave getFile() short of what was written.
  if (opfs.finalFlush) await opfs.finalFlush();
  let file: File | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2 && !file; attempt++) {
    try {
      if (attempt > 0) await sleep(800);
      await opfs.writable.close();
      file = await opfs.handle.getFile();
    } catch (e) {
      lastError = e;
    }
  }
  if (!file) throw lastError instanceof Error ? lastError : new Error('OPFS finalization failed');
  for (let attempt = 0; attempt < 5 && file.size !== opfs.highWater; attempt++) {
    await sleep(400 * (attempt + 1));
    file = await opfs.handle.getFile();
  }
  if (file.size !== opfs.highWater) {
    diag('transfer.opfs_size_mismatch', false, `${label} disk=${file.size} written=${opfs.highWater}`);
    throw new Error(`OPFS file is ${file.size} bytes, expected ${opfs.highWater}`);
  }
  return file;
}
