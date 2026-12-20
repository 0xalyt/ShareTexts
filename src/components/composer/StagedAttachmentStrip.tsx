import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { Play, X } from 'lucide-react';
import { MotionSurface } from '../ui/MotionSurface';
import { FileTypeIcon } from '../FileTypeIcon';
import { DUR, EASE } from '../../lib/motion/tokens';
import { formatBytes } from '../../lib/utils';
import { useI18n } from '../../lib/i18n';
import type { DraftAttachment } from '../../lib/draftStore';

/** The circular ✕ that removes a staged attachment — always visible, tappable. */
function RemoveAttachmentButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('attach.remove')}
      className="group absolute -top-4 -right-4 w-11 h-11 rounded-full flex items-center justify-center z-10 transition-transform active:scale-[0.97]"
    >
      <span className="w-7 h-7 rounded-full bg-black/75 text-white border border-white/25 shadow-md flex items-center justify-center group-hover:bg-black/90">
        <X className="w-4 h-4" aria-hidden />
      </span>
    </button>
  );
}

/**
 * The composer's multi-attachment preview strip — up to `max` files, each
 * with a circular remove button that's always visible and tappable.
 *
 * Owns its preview machinery end to end: object URLs are created per staged
 * media file and revoked as the set changes, and a preview that fails to
 * decode falls back to the honest file tile. `image/*` typing is a claim,
 * not a guarantee: HEIC from a phone, an unsupported video codec, a
 * corrupted file, or a non-image that slipped past the picker's accept
 * filter all type as media but never decode — and an <img> that cannot
 * decode paints the browser's broken-image glyph, the classic tell of an
 * unhandled error.
 */
export function StagedAttachmentStrip({
  attachments,
  quietMotion,
  draftKey,
  max,
  onRemove,
}: {
  attachments: DraftAttachment[];
  quietMotion: boolean;
  draftKey: string;
  max: number;
  onRemove: (a: DraftAttachment) => void;
}) {
  const { t } = useI18n();
  // Object URLs for staged image previews, keyed by attachment id; revoked
  // when the set changes (or on unmount) so we never leak blob URLs.
  const previewUrls = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of attachments) {
      // Images preview as a thumbnail; videos get a metadata frame (the
      // browser decodes the first frame without loading the whole file) so
      // the composer shows what you're about to send, not a generic tile.
      if ((a.type === 'image' || a.type === 'video') && a.file) map.set(a.id, URL.createObjectURL(a.file));
    }
    return map;
  }, [attachments]);
  const [brokenPreviews, setBrokenPreviews] = useState<ReadonlySet<string>>(new Set());
  const markPreviewBroken = useCallback((id: string) => {
    setBrokenPreviews(prev => prev.has(id) ? prev : new Set(prev).add(id));
  }, []);
  useEffect(() => {
    return () => { previewUrls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [previewUrls]);

  return (
    <AnimatePresence key={draftKey}>
      {attachments.length > 0 && (
        <MotionSurface
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0 } }}
          transition={{ duration: DUR.short / 1000, ease: EASE.out }}
          data-testid="composer-attachments"
          className="px-3 origin-bottom overflow-hidden"
        >
          {/* Headroom belongs INSIDE the scroller: overflow-x-auto
              also clips vertically, even with space outside it. */}
          <div className="relative flex gap-2 overflow-x-auto overscroll-x-contain pt-5 pb-1 -mx-1 pl-1 pr-5">
            <AnimatePresence initial={false} mode="popLayout">
              {attachments.map(a => (
                <MotionSurface
                  key={a.id}
                  layout={quietMotion ? false : 'position'}
                  initial={false}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: quietMotion ? 0 : DUR.micro / 1000, ease: EASE.out }}
                  data-testid="staged-attachment"
                  className="relative shrink-0"
                >
                  {a.type === 'video' && a.file && previewUrls.has(a.id) && !brokenPreviews.has(a.id) ? (
                    <div className="relative w-[88px] h-[88px] sm:w-[104px] sm:h-[104px] rounded-[12px] overflow-hidden bg-black border border-apple-divider dark:border-apple-tile-3 shadow-sm">
                      <video src={previewUrls.get(a.id)} muted playsInline preload="metadata" className="w-full h-full object-contain" onError={() => markPreviewBroken(a.id)} />
                      <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <span className="w-6 h-6 rounded-full bg-black/60 flex items-center justify-center">
                          <Play className="w-3 h-3 text-white ml-0.5" />
                        </span>
                      </span>
                    </div>
                  ) : a.type === 'image' && a.file && previewUrls.has(a.id) && !brokenPreviews.has(a.id) ? (
                    <div className="w-[88px] h-[88px] sm:w-[104px] sm:h-[104px] rounded-[12px] overflow-hidden bg-apple-canvas dark:bg-black border border-apple-divider dark:border-apple-tile-3 shadow-sm">
                      <img src={previewUrls.get(a.id)!} alt={a.name} draggable={false} className="w-full h-full object-contain" onError={() => markPreviewBroken(a.id)} />
                    </div>
                  ) : (
                    <div className="w-[88px] h-[88px] sm:w-[104px] sm:h-[104px] rounded-[12px] bg-apple-parchment dark:bg-surface-dark-2 border border-apple-divider dark:border-apple-tile-3 flex flex-col items-center justify-center gap-0.5 p-1.5">
                      <FileTypeIcon name={a.name} mimeType={a.mimeType} size={15} />
                      <span className="text-[12px] font-medium text-apple-ink dark:text-white truncate max-w-full">{a.name}</span>
                      <span className="text-[9px] text-apple-ink-muted">{formatBytes(a.size)}</span>
                    </div>
                  )}
                  <RemoveAttachmentButton onClick={() => onRemove(a)} />
                </MotionSurface>
              ))}
            </AnimatePresence>
          </div>
          <p className="text-[12px] font-normal text-apple-ink-muted mt-1">
            {t('attach.count', { count: attachments.length, max })}
          </p>
        </MotionSurface>
      )}
    </AnimatePresence>
  );
}
