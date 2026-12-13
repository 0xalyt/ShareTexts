const MAX_ARCHIVE_ENTRIES = 10_000;
export const MAX_BLOB_BYTES = 64 * 1024 ** 2;
const ARCHIVE_DIR = 'sharetexts-archives';
const TEMP_LIFETIME = 24 * 60 * 60_000;

class ArchiveLimitError extends Error {}
class ArchiveEntryLimitError extends Error {}

export function supportsArchive() {
  return typeof ReadableStream === 'function' && typeof Blob.prototype.stream === 'function'
    && typeof BigInt === 'function' && typeof Response === 'function';
}

type ArchiveEntry = {
  path: string;
  size: number;
  read: () => Blob | Promise<ReadableStream<Uint8Array>>;
};

function safeSegment(segment: string) {
  const clean = segment.replace(/[<>:"\\|?*\x00-\x1F\x7F]/g, '_').replace(/[. ]+$/, '') || '_';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? '_' + clean : clean;
}

function nameEntries(entries: ArchiveEntry[]) {
  const dirs = new Map<string, string>();
  const used = new Set<string>();
  const key = (path: string) => path.normalize('NFC').toLowerCase();
  const claim = (parent: string, segment: string, directory: boolean) => {
    const base = safeSegment(segment);
    const dot = directory ? -1 : base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : '';
    let path = parent + base;
    for (let n = 2; used.has(key(path)); n++) path = parent + stem + ' (' + n + ')' + ext;
    used.add(key(path));
    return path;
  };
  return entries.map(entry => {
    const parts = entry.path.split('/');
    if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('Invalid archive path');
    let parent = '';
    let original = '';
    for (const part of parts.slice(0, -1)) {
      original += part + '/';
      let folder = dirs.get(original);
      if (!folder) {
        folder = claim(parent, part, true) + '/';
        dirs.set(original, folder);
      }
      parent = folder;
    }
    return { ...entry, name: claim(parent, parts[parts.length - 1], false) };
  });
}

async function openArchiveDir() {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(ARCHIVE_DIR, { create: true });
  const cutoff = Date.now() - TEMP_LIFETIME;
  for await (const name of (dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }).keys()) {
    if (Number(name.split('-')[0]) < cutoff) await dir.removeEntry(name).catch(() => {});
  }
  return dir;
}

export async function discardDraftArchive(id: string) {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(ARCHIVE_DIR);
    await dir.removeEntry(id);
  } catch { /* Already removed or local storage is unavailable. */ }
}

export async function createArchiveBacking() {
  const dir = await openArchiveDir();
  const id = Date.now() + '-' + crypto.randomUUID();
  const handle = await dir.getFileHandle(id, { create: true });
  return { id, handle, discard: () => dir.removeEntry(id).catch(() => {}) };
}

export async function createArchive(entries: ArchiveEntry[], limit: number, signal?: AbortSignal, onProgress?: (done: number, total: number) => void) {
  if (entries.length > MAX_ARCHIVE_ENTRIES) throw new ArchiveEntryLimitError();
  const { makeZip, predictLength } = await import('client-zip');
  const files = nameEntries(entries);
  const size = predictLength(files);
  if (size > limit) throw new ArchiveLimitError();
  const zipStream = makeZip((async function* () {
    for (const file of files) {
      signal?.throwIfAborted();
      const input = await file.read();
      yield { name: file.name, size: file.size, input: input instanceof Blob ? input.stream() : input };
    }
  })());
  let done = 0;
  let reportedAt = 0;
  const stream = onProgress ? zipStream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      done += chunk.byteLength;
      const now = performance.now();
      if (done === Number(size) || now - reportedAt >= 100) {
        reportedAt = now;
        onProgress(done, Number(size));
      }
      controller.enqueue(chunk);
    },
  })) : zipStream;
  if (size <= MAX_BLOB_BYTES) {
    const blob = await new Response(stream, { headers: { 'Content-Type': 'application/zip' } }).blob();
    signal?.throwIfAborted();
    if (BigInt(blob.size) !== size) throw new Error('Incomplete archive');
    return { blob, storageId: undefined, discard: () => Promise.resolve() };
  }
  const { id, handle, discard } = await createArchiveBacking();
  try {
    const writable = await handle.createWritable();
    await stream.pipeTo(writable, { signal });
    const blob = await handle.getFile();
    if (BigInt(blob.size) !== size) throw new Error('Incomplete archive');
    return { blob, storageId: id, discard };
  } catch (error) {
    await discard();
    throw error;
  }
}
