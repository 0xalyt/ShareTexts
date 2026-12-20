/**
 * Full-screen original-quality image viewer — zoomable, pannable, keyboard-accessible.
 * Shared across Room messages, Temporary Spaces, Saved Items, and Hop.
 * Renders the original blob/object URL directly with object-contain (never cropped or re-encoded).
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { m } from 'motion/react';
import { Download, FileText, X, ZoomIn } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { formatBytes } from '../lib/utils';
import { formatMediaDimensions, shortMediaFormat } from '../lib/mediaMeta';

const clampViewerScale = (s: number) => Math.min(6, Math.max(1, s));

export interface ImageViewerProps {
  src: string | null;
  name: string;
  ariaLabel?: string;
  onClose: () => void;
  trapRef?: React.Ref<HTMLDivElement>;
  size?: number;
  mimeType?: string;
  dims?: { w: number; h: number } | null;
  onDownload?: () => void;
}

export function ImageViewer({
  src,
  name,
  ariaLabel,
  onClose,
  trapRef,
  size,
  mimeType,
  dims,
  onDownload,
}: ImageViewerProps) {
  const { t } = useI18n();
  const keyboardHelpId = useId();
  const [scale, setScale] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  // Swipe-to-dismiss: only when unzoomed (a zoomed photo owns drags for
  // panning). Horizontal intent must dominate — accidental vertical movement
  // never dismisses. The drag is 1:1; the release decides. Under reduced
  // motion there is no drag interpolation at all — Close/Escape remain.
  const [dismissX, setDismissX] = useState(0);
  const dismiss = useRef<{ startX: number; startY: number; active: boolean; decided: boolean }>({ startX: 0, startY: 0, active: false, decided: false });
  const [reducedMotion] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false);
  const [loadedDims, setLoadedDims] = useState<{ w: number; h: number } | null>(dims ?? null);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const scaleRef = useRef(1);
  const onCloseRef = useRef(onClose);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchDist = useRef<number | null>(null);
  const lastTap = useRef(0);

  useEffect(() => { scaleRef.current = scale; }, [scale]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    setDecodeFailed(false);
  }, [src]);
  useEffect(() => {
    if (dims) setLoadedDims(dims);
  }, [dims]);
  useEffect(() => {
    if (scale === 1) setPos(p => (p.x === 0 && p.y === 0 ? p : { x: 0, y: 0 }));
  }, [scale]);

  useEffect(() => {
    const resetView = () => { setScale(1); setPos({ x: 0, y: 0 }); };
    const zoomBy = (factor: number) => setScale(s => clampViewerScale(s * factor));
    const panBy = (dx: number, dy: number) => {
      if (scaleRef.current <= 1) return;
      setPos(pp => ({ x: pp.x + dx, y: pp.y + dy }));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); resetView(); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.25); return; }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / 1.25); return; }
      const step = 48;
      if (e.key === 'ArrowLeft') { e.preventDefault(); panBy(-step, 0); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); panBy(step, 0); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); panBy(0, -step); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); panBy(0, step); }
    };
    // A window-level flag so global Esc handlers (ChatView's disconnect
    // guard) know a fullscreen viewer owns this Escape — the first press
    // closes the photo, never the room.
    (window as Window & { __stImageViewerOpen?: boolean }).__stImageViewerOpen = true;
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      (window as Window & { __stImageViewerOpen?: boolean }).__stImageViewerOpen = false;
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
    // One listener for the viewer's lifetime. Rebinding it after every pan
    // render opens a cleanup/setup gap that can swallow the next rapid key.
  }, []);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    setScale(s => clampViewerScale(s * factor));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size > 1) {
      dismiss.current.active = false;
      setDismissX(0);
      lastTap.current = 0;
      return;
    }
    if (scaleRef.current === 1 && !reducedMotion) {
      dismiss.current = { startX: e.clientX, startY: e.clientY, active: true, decided: false };
    }
    const now = Date.now();
    if (now - lastTap.current < 300) {
      setScale(s => (s > 1 ? 1 : 2.5));
      setPos({ x: 0, y: 0 });
      pointers.current.clear();
      pinchDist.current = null;
      lastTap.current = 0;
      return;
    }
    lastTap.current = now;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = pointers.current.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1 && scale > 1) {
      setPos(pp => ({ x: pp.x + dx, y: pp.y + dy }));
    } else if (pointers.current.size === 1 && scale === 1 && dismiss.current.active) {
      const totalX = e.clientX - dismiss.current.startX;
      const totalY = e.clientY - dismiss.current.startY;
      if (!dismiss.current.decided) {
        if (Math.abs(totalX) < 8 && Math.abs(totalY) < 8) return;
        if (Math.abs(totalY) > Math.abs(totalX)) { dismiss.current.active = false; return; }
        dismiss.current.decided = true;
      }
      setDismissX(totalX);
    } else if (pointers.current.size === 2) {
      dismiss.current.active = false;
      setDismissX(0);
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const prev = pinchDist.current ?? dist;
      pinchDist.current = dist;
      if (prev > 0) setScale(s => clampViewerScale(s * (dist / prev)));
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchDist.current = null;
    if (pointers.current.size === 0 && dismiss.current.active) {
      const travel = e.clientX - dismiss.current.startX;
      const wasDecided = dismiss.current.decided;
      dismiss.current.active = false;
      if (wasDecided && Math.abs(travel) >= 100) {
        onCloseRef.current();
        return;
      }
      if (wasDecided) setDismissX(0);
    }
  };

  const resolvedDims = loadedDims ? formatMediaDimensions(loadedDims.w, loadedDims.h) : '';
  const fmt = shortMediaFormat(mimeType);
  const sizeTxt = typeof size === 'number' && size > 0 ? formatBytes(size) : '';
  const detailParts = [resolvedDims, fmt, sizeTxt].filter(Boolean).join(' · ');

  // Fixed overlays must escape row content-visibility paint containment and
  // sit above sheets (SavedItemsOverlay / HopSheet) so Escape and clicks land here.
  return createPortal(
    <m.div
      ref={trapRef}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] flex items-center justify-center"
      onPointerDown={(e) => { e.stopPropagation(); onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel ?? t('viewer.title', { name })}
      aria-describedby={keyboardHelpId}
    >
      <div
        aria-hidden
        className="absolute inset-0 bg-black"
        style={{ opacity: 0.92 * Math.max(0, 1 - Math.abs(dismissX) / 260), transition: dismiss.current.active ? 'none' : 'opacity 0.25s ease' }}
      />
      <span id={keyboardHelpId} className="sr-only">{t('viewer.keyboardHint')}</span>
      <div
        className="relative max-w-full max-h-full overflow-hidden select-none touch-none cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => { e.stopPropagation(); onPointerDown(e); }}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => { e.stopPropagation(); onPointerUp(e); }}
        onPointerCancel={(e) => { e.stopPropagation(); onPointerUp(e); }}
        onWheel={onWheel}
      >
        {src && !decodeFailed ? (
          <img
            src={src}
            alt={name}
            draggable={false}
            className="max-h-[92vh] max-w-[95vw] object-contain select-none"
            style={{
              transform: `translate(${pos.x + dismissX}px, ${pos.y}px) scale(${scale})`,
              transition: dismiss.current.active ? 'none' : 'transform 0.25s ease',
            }}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth > 0) setLoadedDims({ w: el.naturalWidth, h: el.naturalHeight });
            }}
            onError={() => setDecodeFailed(true)}
          />
        ) : decodeFailed ? (
          <div role="status" className="flex flex-col items-center gap-3 px-5 text-center text-white/80">
            <FileText className="h-10 w-10" aria-hidden />
            <p>{t('saved.previewUnavailable')}</p>
          </div>
        ) : null}
      </div>
      <div className="absolute top-4 right-4 flex items-center gap-2">
        {onDownload && (
          <button
            type="button"
            onPointerDown={(e) => { e.stopPropagation(); }}
            onClick={(e) => { e.stopPropagation(); onDownload(); }}
            aria-label={t('action.download')}
            title={t('action.download')}
            className="w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white flex items-center justify-center hover:bg-black/75 transition-colors active:scale-[0.96]"
          >
            <Download className="w-5 h-5" />
          </button>
        )}
        <button
          type="button"
          onPointerDown={(e) => { e.stopPropagation(); onClose(); }}
          onClick={(e) => { if (e.detail === 0) onClose(); }}
          aria-label={t('common.close')}
          className="w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white flex items-center justify-center hover:bg-black/75 transition-colors active:scale-[0.96]"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <div
        className="absolute bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-2 px-4 py-2 rounded-full bg-black/65 border border-white/15 text-white/90 text-[13px] font-medium max-w-[92vw]"
        onPointerDown={(e) => { e.stopPropagation(); }}
      >
        <span className="truncate max-w-[180px] sm:max-w-[240px]" title={name}>{name}</span>
        {detailParts && (
          <>
            <span className="hidden sm:inline-block w-px h-3.5 bg-white/25 shrink-0" aria-hidden />
            <span className="hidden sm:inline whitespace-nowrap text-white/75 st-numeric">{detailParts}</span>
          </>
        )}
        {!decodeFailed && (
          <>
            <span className="w-px h-3.5 bg-white/25 shrink-0" aria-hidden />
            <span className="flex items-center gap-1 whitespace-nowrap st-numeric">
              <ZoomIn className="w-3.5 h-3.5 shrink-0" /> {Math.round(scale * 100)}% · {t('viewer.zoomHint')}
            </span>
          </>
        )}
      </div>
    </m.div>,
    document.body,
  );
}
