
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

export function markInternalDragStart(): void {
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

export type { FileDragOutOptions } from './dragOutFile';
import type { FileDragOutOptions } from './dragOutFile';

type FileDragImpl = typeof import('./dragOutFile').startFileDragOutImpl;
let fileDragImpl: FileDragImpl | null = null;
if (typeof window !== 'undefined') {
  // The file-prep half rides its own chunk, fetched the moment the entry has
  // evaluated — the first paint never parses it, yet it is warm long before
  // anyone presses and moves a row. DataTransfer is only writable
  // synchronously inside dragstart, so a not-yet-warm module cannot be
  // awaited; in that never-in-practice window the drag simply falls back to
  // the browser default instead of carrying a lie.
  import('./dragOutFile').then(m => { fileDragImpl = m.startFileDragOutImpl; });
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
  return fileDragImpl ? fileDragImpl(e, options) : false;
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
