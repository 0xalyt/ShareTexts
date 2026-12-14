export interface FolderArchiveEntryInput {
  path: string;
  blob: Blob;
}

export interface FolderArchiveSkippedLarge {
  path: string;
  size: number;
  index: number;
}

export interface FolderArchiveSkippedInvalid {
  path: string;
  size: number;
  index: number;
  reason: 'unsafe-path';
}

export interface FolderArchiveIncluded {
  blob: Blob;
  path: string;
  originalPath: string;
  size: number;
  index: number;
}

export interface FolderArchivePlan {
  sourceFileCount: number;
  sourceBytes: number;
  included: FolderArchiveIncluded[];
  includedCount: number;
  includedBytes: number;
  archiveName: string;
  estimatedArchiveBytes: number;
  skippedLarge: FolderArchiveSkippedLarge[];
  skippedInvalid: FolderArchiveSkippedInvalid[];
  maxFileBytes: number;
  maxArchiveBytes: number;
  maxEntries: number;
  countOverflow: number;
  archiveTooLarge: boolean;
  empty: boolean;
  canBuild: boolean;
}

export interface FolderArchiveOptions {
  maxFileBytes?: number;
  maxArchiveBytes?: number;
  maxEntries?: number;
  archiveName?: string;
}

export interface FolderArchiveBuildOptions {
  chunkBytes?: number;
  signal?: AbortSignal;
  onProgress?: (doneBytes: number, totalBytes: number) => void;
  onStorage?: (id: string) => void;
}

export type FolderArchiveState = 'picked' | 'reviewed' | 'building' | 'built' | 'aborted' | 'failed';

export interface FolderArchiveSession {
  review(): FolderArchivePlan;
  build(options?: FolderArchiveBuildOptions): Promise<File>;
  readonly state: FolderArchiveState;
  readonly plan: FolderArchivePlan | null;
}
