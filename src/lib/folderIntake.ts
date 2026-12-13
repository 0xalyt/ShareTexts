import type { FolderArchiveEntryInput } from './folderArchiveTypes';

/** Directory intake has two independent implementations. File System Access
 *  is preferred where Chromium exposes it; the standards-track fallback is
 *  the humble webkitdirectory input, which Firefox and Safari already ship. */
export type FolderPickerSupport = 'file-system-access' | 'webkitdirectory' | 'none';

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
};

type IterableDirectoryHandle = FileSystemDirectoryHandle & {
  values?: () => AsyncIterableIterator<FileSystemHandle>;
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

export interface FolderScanIssue {
  path: string;
}

export interface FolderScanResult {
  entries: FolderArchiveEntryInput[];
  issues: FolderScanIssue[];
}

const MAX_FOLDER_DEPTH = 64;

export function supportsWebkitDirectory(): boolean {
  if (typeof document === 'undefined') return false;
  const input = document.createElement('input');
  return 'webkitdirectory' in input || 'webkitDirectory' in input;
}

export function folderPickerSupport(): FolderPickerSupport {
  if (typeof window === 'undefined') return 'none';
  if (typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function') return 'file-system-access';
  if (supportsWebkitDirectory()) return 'webkitdirectory';
  return 'none';
}

/** Must be called directly from the picker gesture: user activation is what
 *  opens the native directory sheet in Chromium. `null` means the person
 *  cancelled, which is not an error. */
export async function pickDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (typeof picker !== 'function') return null;
  try {
    return await picker.call(window, { mode: 'read' });
  } catch (error) {
    if ((error as DOMException | null)?.name === 'AbortError') return null;
    throw error;
  }
}

function abortError(): Error {
  try {
    return new DOMException('The folder scan was cancelled.', 'AbortError');
  } catch {
    const error = new Error('The folder scan was cancelled.');
    error.name = 'AbortError';
    return error;
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

async function* directoryChildren(directory: IterableDirectoryHandle): AsyncIterableIterator<FileSystemHandle> {
  if (typeof directory.values === 'function') {
    yield* directory.values();
    return;
  }
  if (typeof directory.entries === 'function') {
    for await (const [, child] of directory.entries()) yield child;
    return;
  }
  throw new Error('This FileSystemDirectoryHandle cannot be iterated');
}

function comparePaths(a: FolderArchiveEntryInput, b: FolderArchiveEntryInput): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Recursively enumerate File objects without reading their bytes. Empty
 *  directories never produce an entry, which is exactly the zip behaviour we
 *  want; unreadable children are reported rather than silently disappearing. */
export async function scanDirectoryHandle(
  root: FileSystemDirectoryHandle,
  options: { signal?: AbortSignal } = {},
): Promise<FolderScanResult> {
  const entries: FolderArchiveEntryInput[] = [];
  const issues: FolderScanIssue[] = [];

  const walk = async (directory: FileSystemDirectoryHandle, prefix: string, depth: number): Promise<void> => {
    throwIfAborted(options.signal);
    if (depth > MAX_FOLDER_DEPTH) {
      issues.push({ path: prefix });
      return;
    }
    try {
      for await (const child of directoryChildren(directory as IterableDirectoryHandle)) {
        throwIfAborted(options.signal);
        const childPath = `${prefix}/${child.name}`;
        try {
          if (child.kind === 'file') {
            const file = await (child as FileSystemFileHandle).getFile();
            throwIfAborted(options.signal);
            entries.push({ blob: file, path: childPath });
          } else if (child.kind === 'directory') {
            await walk(child as FileSystemDirectoryHandle, childPath, depth + 1);
          }
        } catch (error) {
          if ((error as Error | null)?.name === 'AbortError') throw error;
          issues.push({ path: childPath });
        }
      }
    } catch (error) {
      if ((error as Error | null)?.name === 'AbortError') throw error;
      issues.push({ path: prefix });
    }
  };

  await walk(root, root.name || 'folder', 0);
  entries.sort(comparePaths);
  return { entries, issues };
}

/** webkitdirectory already did the walking in the browser. Preserve its
 *  relative paths exactly; the zip planner owns sanitizing and dedupe. */
export function entriesFromDirectoryInput(files: FileList | File[]): FolderArchiveEntryInput[] {
  return Array.from(files).map((file) => ({
    blob: file,
    path: file.webkitRelativePath || file.name,
  })).sort(comparePaths);
}

export function folderNameFromInput(files: FileList | File[]): string {
  const first = Array.from(files)[0];
  const relative = first?.webkitRelativePath || '';
  const root = relative.split('/').filter(Boolean)[0];
  return root || 'folder';
}
