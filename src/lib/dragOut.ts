import { blobForTrackedObjectUrl } from './objectUrlBlobs';

/**
 * dragOut — synchronous drag-out payloads and same-window drag isolation.
 *
 * Two browser rules govern dragging items out of a web app:
 * 1. DataTransfer is only writable synchronously during `dragstart`. Any async
 *    work (like `fetch(blobUrl).then(...)`) runs after the browser locks the
 *    drag store, so its additions are silently dropped.
 * 2. When a drag starts inside this window, the window's own drop zones still
 *    receive `dragenter`/`dragover`/`drop` as the cursor crosses the page on
 *    its way to another app or browser window. Without tracking same-window
 *    drags and cleaning up on `dragend`/`blur`, the app hijacks its own drag
 *    or leaves its drop overlay stuck open.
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
const resetListeners = new Set<() => void>();

function notifyDragReset(): void {
  internalDragActive = false;
  if (clearAfterDropTimer !== null) {
    window.clearTimeout(clearAfterDropTimer);
    clearAfterDropTimer = null;
  }
  for (const listener of resetListeners) {
    try { listener(); } catch { /* listener failure must not block cleanup */ }
  }
}

function ensureInternalDragTracking(): void {
  if (trackingInstalled || typeof window === 'undefined') return;
  trackingInstalled = true;

  // Capture phase so every drag starting anywhere in this window (including
  // native text selection or link drags) is marked before any drop zone sees
  // dragenter/dragover.
  window.addEventListener('dragstart', () => {
    if (clearAfterDropTimer !== null) {
      window.clearTimeout(clearAfterDropTimer);
      clearAfterDropTimer = null;
    }
    internalDragActive = true;
  }, true);

  window.addEventListener('dragend', () => {
    notifyDragReset();
  }, true);

  window.addEventListener('drop', () => {
    if (!internalDragActive) return;
    // Let same-tick drop handlers see `internalDragActive === true`, then reset
    // even if a synthetic or interrupted drag omits `dragend`.
    if (clearAfterDropTimer !== null) window.clearTimeout(clearAfterDropTimer);
    clearAfterDropTimer = window.setTimeout(() => {
      clearAfterDropTimer = null;
      notifyDragReset();
    }, 0);
  });

  window.addEventListener('blur', () => {
    // Leaving the window during an external drag or dropping into another app
    // can skip dragleave on the root element; clear any open drop overlay.
    if (!internalDragActive) {
      for (const listener of resetListeners) {
        try { listener(); } catch { /* ignore */ }
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) notifyDragReset();
  });
}

function markInternalDragStart(): void {
  ensureInternalDragTracking();
  if (clearAfterDropTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(clearAfterDropTimer);
    clearAfterDropTimer = null;
  }
  internalDragActive = true;
}

export function isInternalDragActive(): boolean {
  return internalDragActive;
}

export function onDragSessionReset(listener: () => void): () => void {
  ensureInternalDragTracking();
  resetListeners.add(listener);
  return () => { resetListeners.delete(listener); };
}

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
export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return Boolean(target.closest('button, input, textarea, select'));
}

export function startFileDragOut(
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

export interface TextDragOutOptions {
  text: string;
  url?: string | null;
}

function selectedTextWithin(root: EventTarget | null): string {
  if (typeof window === 'undefined' || !(root instanceof Node)) return '';
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return '';
  const text = sel.toString();
  if (!text) return '';
  const intersects =
    (typeof sel.containsNode === 'function' && sel.containsNode(root, true)) ||
    Boolean(sel.anchorNode && root.contains(sel.anchorNode)) ||
    Boolean(sel.focusNode && root.contains(sel.focusNode));
  return intersects ? text : '';
}

/**
 * Populate a `dragstart` DataTransfer synchronously for a shared text or link
 * item. Respects an active text selection inside the item; otherwise exports
 * the full message text (and `text/uri-list` for valid http/https links).
 */
export function startTextDragOut(
  e: { dataTransfer: DataTransfer | null; currentTarget: EventTarget | null },
  options: TextDragOutOptions,
): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;

  // Preserve the browser's native payload when it already populated the drag
  // (e.g. single/multi-message text selection or dragging an <a href> link).
  const existingPlain = dt.getData('text/plain');
  const existingUri = dt.getData('text/uri-list');
  if (existingPlain || existingUri) {
    markInternalDragStart();
    dt.effectAllowed = 'copy';
    return true;
  }

  const selected = selectedTextWithin(e.currentTarget);
  const text = selected || options.text || options.url || '';
  if (!text) return false;

  markInternalDragStart();

  try { dt.clearData(); } catch { /* ignore */ }
  dt.setData('text/plain', text);
  if (!selected && options.url && /^https?:\/\//i.test(options.url)) {
    dt.setData('text/uri-list', options.url);
  }
  dt.effectAllowed = 'copy';
  return true;
}
