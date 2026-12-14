/**
 * Folder-to-one-zip planning and building.
 *
 * This file is plain JavaScript because the browser app and the Node
 * verification script import the exact same implementation. fflate is loaded
 * dynamically inside buildPlannedArchive(), never at module evaluation, so the
 * zip compressor stays out of the entry chunk until someone confirms a folder.
 */

export const ZIP_ENTRY_COUNT_LIMIT = 65535;
// The composer intake currently rejects a single file above 4 GiB. Folder
// preflight uses the same ceiling so a zip is never built only to be refused
// by the ordinary attachment path it is about to enter.
export const DEFAULT_FOLDER_FILE_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;

const ZIP_LOCAL_HEADER_BYTES = 30;
const ZIP_DATA_DESCRIPTOR_BYTES = 16;
const ZIP_CENTRAL_HEADER_BYTES = 46;
const ZIP_END_BYTES = 22;
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
const textEncoder = new TextEncoder();

function utf8Length(value) {
  return textEncoder.encode(value).length;
}

function archiveError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function abortError() {
  try {
    return new DOMException('The folder zip was cancelled.', 'AbortError');
  } catch {
    const error = new Error('The folder zip was cancelled.');
    error.name = 'AbortError';
    return error;
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

/**
 * Make a zip path relative and safe without inventing a zip writer ourselves.
 * Backslashes are path separators, leading slashes and drive letters are
 * removed, and every `..` segment rejects the whole entry. Names are otherwise
 * preserved byte-for-byte as Unicode text.
 */
export function sanitizeZipPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  let path = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  while (/^[A-Za-z]:/.test(path)) {
    path = path.slice(2).replace(/^\/+/, '');
  }
  if (!path) return null;

  const parts = [];
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return null;
    // Control characters (including NUL) are legal in some local filesystems
    // but unsafe in zip consumers and terminals. Reject the entry, don't mute
    // it into a different file name.
    if (/[\u0000-\u001f]/.test(segment)) return null;
    parts.push(segment);
  }
  if (!parts.length) return null;
  const clean = parts.join('/');
  // Non-Zip64 zip entries have a 16-bit filename length field. fflate rejects
  // these too; catching them in preflight keeps the report before generation.
  return utf8Length(clean) <= 65535 ? clean : null;
}

/** The outgoing file name. Only the zip extension is added; the folder's own
 *  name is otherwise preserved because this is a local file name, not a path. */
export function archiveFileName(folderName) {
  const base = String(folderName || '')
    .replace(/[\\/]+/g, '-')
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  return `${!base || base === '.' || base === '..' ? 'folder' : base}.zip`;
}

function withNumericSuffix(path, n) {
  const slash = path.lastIndexOf('/');
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = name.lastIndexOf('.');
  // A leading dot is a dotfile, not an extension: `.env` becomes `.env-2`.
  if (dot > 0) return `${dir}${name.slice(0, dot)}-${n}${name.slice(dot)}`;
  return `${dir}${name}-${n}`;
}

/** Assign unique zip paths. The first exact path keeps its name; exact repeats
 *  become `-2`, `-3` and so on, while equal basenames in different folders are
 *  already unique and are left alone. */
export function dedupeZipPaths(paths) {
  const used = new Set();
  return paths.map((path) => {
    let candidate = path;
    let n = 2;
    while (used.has(candidate)) {
      candidate = withNumericSuffix(path, n);
      n += 1;
    }
    used.add(candidate);
    return candidate;
  });
}

/** Exact size of a stored (uncompressed) streaming zip made by fflate for
 *  these entries: local header + data + data descriptor + central record +
 *  end record. Unicode flags do not change byte length. */
export function estimateStoredZipBytes(entries) {
  let total = ZIP_END_BYTES;
  for (const entry of entries) {
    const nameBytes = utf8Length(entry.path);
    total += entry.size
      + ZIP_LOCAL_HEADER_BYTES + nameBytes
      + ZIP_DATA_DESCRIPTOR_BYTES
      + ZIP_CENTRAL_HEADER_BYTES + nameBytes;
  }
  return total;
}

function sizeOf(entry) {
  const size = entry?.blob?.size ?? entry?.file?.size ?? entry?.size;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : 0;
}

function blobOf(entry) {
  return entry?.blob ?? entry?.file ?? null;
}

function pathOf(entry) {
  return entry?.path ?? entry?.file?.webkitRelativePath ?? entry?.file?.name ?? '';
}

/**
 * The pre-generation report. Nothing reads file bytes here: the user sees
 * this count, size and limit decision before the compressor is even loaded.
 */
export function planFolderArchive(entries, options = {}) {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_FOLDER_FILE_LIMIT_BYTES;
  const maxArchiveBytes = options.maxArchiveBytes ?? maxFileBytes;
  const maxEntries = options.maxEntries ?? ZIP_ENTRY_COUNT_LIMIT;
  const source = Array.from(entries ?? []);
  const skippedLarge = [];
  const skippedInvalid = [];
  const candidates = [];
  let sourceBytes = 0;

  source.forEach((entry, index) => {
    const size = sizeOf(entry);
    const originalPath = String(pathOf(entry));
    sourceBytes += size;
    const cleanPath = sanitizeZipPath(originalPath);
    if (!cleanPath) {
      skippedInvalid.push({ path: originalPath, size, index, reason: 'unsafe-path' });
      return;
    }
    if (size > maxFileBytes) {
      skippedLarge.push({ path: cleanPath, size, index });
      return;
    }
    candidates.push({ entry, path: cleanPath, size, index });
  });

  const uniquePaths = dedupeZipPaths(candidates.map((candidate) => candidate.path));
  const included = candidates.map((candidate, index) => ({
    blob: blobOf(candidate.entry),
    path: uniquePaths[index],
    originalPath: candidate.path,
    size: candidate.size,
    index: candidate.index,
  })).filter((entry) => entry.blob);
  const includedBytes = included.reduce((sum, entry) => sum + entry.size, 0);
  const estimatedArchiveBytes = included.length ? estimateStoredZipBytes(included) : 0;
  const countOverflow = Math.max(0, included.length - maxEntries);
  const archiveTooLarge = included.length > 0 && estimatedArchiveBytes > maxArchiveBytes;

  return {
    sourceFileCount: source.length,
    sourceBytes,
    included,
    includedCount: included.length,
    includedBytes,
    archiveName: options.archiveName || 'folder.zip',
    estimatedArchiveBytes,
    skippedLarge,
    skippedInvalid,
    maxFileBytes,
    maxArchiveBytes,
    maxEntries,
    countOverflow,
    archiveTooLarge,
    empty: source.length === 0,
    canBuild: included.length > 0 && countOverflow === 0 && !archiveTooLarge,
  };
}

async function pushBlobIntoZip(blob, zipEntry, bytesTotal, signal, chunkBytes, onProgress, progressState, flush) {
  if (bytesTotal === 0) {
    zipEntry.push(new Uint8Array(0), true);
    return;
  }
  let offset = 0;
  while (offset < bytesTotal) {
    throwIfAborted(signal);
    const end = Math.min(bytesTotal, offset + chunkBytes);
    const amount = end - offset;
    const buffer = await blob.slice(offset, end).arrayBuffer();
    throwIfAborted(signal);
    const final = end >= bytesTotal;
    zipEntry.push(new Uint8Array(buffer), final);
    if (flush) await flush();
    offset = end;
    progressState.done += amount;
    onProgress?.(progressState.done, progressState.total);
  }
}

async function buildPlannedArchive(plan, options = {}) {
  const { Zip, ZipPassThrough } = await import('fflate');
  const signal = options.signal;
  const chunkBytes = Math.max(64 * 1024, options.chunkBytes ?? DEFAULT_CHUNK_BYTES);
  const chunks = [];
  let zipError = null;
  let finalSeen = false;
  let backing;
  let writer;
  const flush = async () => {
    for (const chunk of chunks.splice(0)) await writer.write(chunk);
  };

  const zip = new Zip((error, chunk, final) => {
    if (error) {
      zipError = error;
      return;
    }
    if (chunk?.length) chunks.push(chunk);
    if (final) finalSeen = true;
  });

  const progressState = { done: 0, total: plan.includedBytes, lastFileEnd: 0 };
  try {
    if (options.onStorage) {
      const { createArchiveBacking, MAX_BLOB_BYTES } = await import('./fileArchive');
      if (plan.estimatedArchiveBytes > MAX_BLOB_BYTES) {
        backing = await createArchiveBacking();
        writer = await backing.handle.createWritable();
      }
    }
    for (const entry of plan.included) {
      throwIfAborted(signal);
      if (!entry.blob) throw archiveError('MISSING_FILE', `Missing bytes for ${entry.path}`);
      const zipEntry = new ZipPassThrough(entry.path);
      if (typeof entry.blob.lastModified === 'number') zipEntry.mtime = new Date(entry.blob.lastModified);
      zip.add(zipEntry);
      if (zipError) throw zipError;
      await pushBlobIntoZip(
        entry.blob,
        zipEntry,
        entry.size,
        signal,
        chunkBytes,
        options.onProgress,
        progressState,
        writer ? flush : undefined,
      );
      if (writer) await flush();
      if (zipError) throw zipError;
    }
    throwIfAborted(signal);
    zip.end();
    if (zipError) throw zipError;
    if (!finalSeen) throw archiveError('ZIP_INCOMPLETE', 'The zip did not finish cleanly.');
    if (writer) {
      await flush();
      await writer.close();
      const blob = await backing.handle.getFile();
      const file = new File([blob], options.archiveName || 'folder.zip', { type: 'application/zip' });
      options.onStorage(backing.id);
      return file;
    }
  } catch (error) {
    try { zip.terminate(); } catch { /* already closed */ }
    await writer?.abort().catch(() => {});
    await backing?.discard();
    throw error;
  }

  const blob = new Blob(chunks, { type: 'application/zip' });
  const name = options.archiveName || 'folder.zip';
  if (typeof File === 'function') {
    return new File([blob], name, { type: 'application/zip', lastModified: Date.now() });
  }
  // Node 18 has Blob but not File. Verification only needs the bytes and the
  // name; browsers always take the File path above.
  try { Object.defineProperty(blob, 'name', { value: name }); } catch { /* diagnostic only */ }
  return blob;
}

/**
 * A tiny state machine with one job: generation cannot start before review().
 * The UI renders review()'s count/size/limit report; only a successful review
 * object can then enter build(). The unit test exercises the refusal directly.
 */
export function createFolderArchiveSession(entries, options = {}) {
  const source = Array.from(entries ?? []);
  let state = 'picked';
  let plan = null;

  return {
    get state() { return state; },
    get plan() { return plan; },
    review() {
      if (state !== 'picked') throw archiveError('ALREADY_REVIEWED', 'This folder was already reviewed.');
      plan = planFolderArchive(source, options);
      state = 'reviewed';
      return plan;
    },
    async build(buildOptions = {}) {
      if (!plan) throw archiveError('REVIEW_REQUIRED', 'Review the folder count, size and limits before building the zip.');
      if (state !== 'reviewed') throw archiveError('BUILD_STATE', 'This folder zip is not waiting for confirmation.');
      if (!plan.canBuild) {
        const code = plan.sourceFileCount === 0 || plan.includedCount === 0 ? 'EMPTY' : 'LIMIT_BLOCKED';
        throw archiveError(code, 'This folder cannot be zipped within the reported limits.');
      }
      state = 'building';
      try {
        const built = await buildPlannedArchive(plan, { ...options, ...buildOptions });
        state = 'built';
        return built;
      } catch (error) {
        state = error?.name === 'AbortError' ? 'aborted' : 'failed';
        throw error;
      }
    },
  };
}
