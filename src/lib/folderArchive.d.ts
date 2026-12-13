import type {
  FolderArchiveEntryInput,
  FolderArchiveIncluded,
  FolderArchiveOptions,
  FolderArchivePlan,
  FolderArchiveSession,
  FolderArchiveSkippedInvalid,
  FolderArchiveSkippedLarge,
  FolderArchiveState,
} from './folderArchiveTypes';

export type {
  FolderArchiveEntryInput,
  FolderArchiveIncluded,
  FolderArchiveOptions,
  FolderArchivePlan,
  FolderArchiveSession,
  FolderArchiveSkippedInvalid,
  FolderArchiveSkippedLarge,
  FolderArchiveState,
};

export const ZIP_ENTRY_COUNT_LIMIT: number;
export const DEFAULT_FOLDER_FILE_LIMIT_BYTES: number;

export function sanitizeZipPath(input: string): string | null;
export function archiveFileName(folderName: string): string;
export function dedupeZipPaths(paths: string[]): string[];
export function estimateStoredZipBytes(entries: Iterable<{ path: string; size: number }>): number;
export function planFolderArchive(
  entries: Iterable<FolderArchiveEntryInput>,
  options?: FolderArchiveOptions,
): FolderArchivePlan;
export function createFolderArchiveSession(
  entries: Iterable<FolderArchiveEntryInput>,
  options?: FolderArchiveOptions,
): FolderArchiveSession;
