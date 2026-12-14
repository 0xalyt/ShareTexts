import { blobForTrackedObjectUrl } from './objectUrlBlobs';
import { markInternalDragStart } from './dragOut';

/**
 * dragOutFile — the file-prep half of drag-out, deferred out of the first-load
 * entry. dragOut.ts re-exported wrapper warms this chunk the moment the entry
 * has evaluated; drags happen long after first paint in practice.
 */

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'weba',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/json': 'json',
  'text/plain': 'txt',
};

let internalDragActive = false;
let trackingInstalled = false;
let clearAfterDropTimer: number | null = null;

function extensionForMime(mime: string): string {
  const base = mime.split(';')[0].trim().toLowerCase();
  if (MIME_EXTENSIONS[base]) return MIME_EXTENSIONS[base];
  const sub = base.split('/')[1]?.split('+')[0] || '';
  if (/^[a-z0-9]{2,5}$/.test(sub) && sub !== 'octet-stream') return sub;
  return '';
}

function sanitizeDragFileName(name: string, mimeType?: string): string {
  // Strip control characters and path separators; keep the human filename intact.
  const cleaned = (name || 'file')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim() || 'file';
  if (/\.[a-z0-9]{1,8}$/i.test(cleaned)) return cleaned;
  const ext = mimeType ? extensionForMime(mimeType) : '';
  return ext ? `${cleaned}.${ext}` : cleaned;
}

function formatDownloadUrlValue(mime: string, fileName: string, url: string): string {
  const safeMime = (mime || 'application/octet-stream').split(';')[0].trim() || 'application/octet-stream';
  // Chromium parses DownloadURL on the first two colons (`mime:filename:url`),
  // so colons inside the filename would split the URL prematurely.
  const safeName = fileName.replace(/:/g, '_');
  return `${safeMime}:${safeName}:${url}`;
}

export interface FileDragOutOptions {
  url?: string;
  name: string;
  mimeType?: string;
  blob?: Blob | null;
}

/**
 * Populate a `dragstart` DataTransfer synchronously with a real File (for web
 * drop targets such as another tab or web app) and Chromium's `DownloadURL`
 * (for OS file managers and desktop apps).
 */

export function startFileDragOutImpl(
  e: { dataTransfer: DataTransfer | null },
  options: FileDragOutOptions,
): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;

  const resolvedBlob = options.blob ?? blobForTrackedObjectUrl(options.url);
  if (!resolvedBlob && !options.url) return false;

  markInternalDragStart();
  const mime = (options.mimeType || resolvedBlob?.type || 'application/octet-stream')
    .split(';')[0]
    .trim() || 'application/octet-stream';
  const fileName = sanitizeDragFileName(options.name, mime);

  // Drop browser-synthesized blob: URI / HTML entries so external targets do
  // not receive a dead origin-bound `blob:` string instead of the file.
  try { dt.clearData(); } catch { /* ignore */ }

  let attached = false;

  if (resolvedBlob) {
    const file = resolvedBlob instanceof File && resolvedBlob.name === fileName
      ? resolvedBlob
      : new File([resolvedBlob], fileName, { type: mime });
    try {
      dt.items.add(file);
      attached = true;
    } catch { /* Firefox and some engines disallow DataTransferItemList.add(File) */ }
  }

  if (options.url) {
    try {
      dt.setData('DownloadURL', formatDownloadUrlValue(mime, fileName, options.url));
      attached = true;
    } catch { /* unsupported browser */ }
  }

  dt.effectAllowed = 'copy';
  return attached;
}
