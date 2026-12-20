import React, { useEffect, useRef, useState } from 'react';
import {
  Copy, Download, File as FileIcon, Image as ImageIcon,
  Link2, MoreHorizontal, Play, Trash2,
} from 'lucide-react';
import { AlloSymbol } from '../../components/AlloSymbol';
import { DraggableImage } from '../../components/DraggableImage';
import { ImageViewer } from '../../components/ImageViewer';
import { startFileDragOut, startTextDragOut } from '../../lib/dragOut';
import { useI18n } from '../../lib/i18n';
import {
  formatMediaDimensions, formatMediaDuration,
  isPreviewableAudioMime, isPreviewableImageMime, isPreviewableVideoMime, shortMediaFormat,
} from '../../lib/mediaMeta';
import { revokeTrackedObjectUrl } from '../../lib/objectUrlBlobs';
import type { SpaceItem } from '../../lib/space/types';
import { useFocusTrap } from '../../lib/useFocusTrap';
import { fmtSize } from './smallAtoms';

const AUTO_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

export function SpaceItemCard({
  item, spaceId, mine, canRemove, onCopy, onDownload, onRemove,
}: {
  item: SpaceItem;
  spaceId: string;
  mine: boolean;
  canRemove: boolean;
  onCopy(item: SpaceItem): void;
  onDownload(item: SpaceItem): void;
  onRemove(item: SpaceItem): void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const isImage = item.kind === 'file' && isPreviewableImageMime(item.mime);
  const isVideo = item.kind === 'file' && isPreviewableVideoMime(item.mime);
  const isAudio = item.kind === 'file' && isPreviewableAudioMime(item.mime);
  const isPreviewableMedia = isImage || isVideo || isAudio;
  const needsTapToLoad = isPreviewableMedia && item.size > AUTO_PREVIEW_MAX_BYTES;
  const [requested, setRequested] = useState(false);
  const shouldFetch = isPreviewableMedia && (!needsTapToLoad || requested);
  // 'loading' → shimmer in the preview slot; 'failed' → no preview block at
  // all (§21 — a failed preview is NOT an error, the file row still works).
  const [preview, setPreview] = useState<'idle' | 'loading' | 'ready' | 'failed'>(needsTapToLoad ? 'idle' : 'loading');
  const [src, setSrc] = useState<string | null>(null);
  const [downloadedSrc, setDownloadedSrc] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const suppressImageClickRef = useRef(false);
  const [mediaDims, setMediaDims] = useState<{ w: number; h: number } | null>(null);
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const viewerTrap = useFocusTrap(viewerOpen, () => setViewerOpen(false));

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Previews load lazily and only for safe media types, via the same
  // authorized fetch downloads use — the blob URL never touches our origin
  // as an executable-content URL (§19).
  useEffect(() => {
    if (!shouldFetch) return;
    let dead = false;
    let url: string | null = null;
    setPreview('loading');
    import('../../lib/space/api')
      .then(({ fetchItemBlobUrl }) => fetchItemBlobUrl(spaceId, item))
      .then((blobUrl) => {
        if (dead) { revokeTrackedObjectUrl(blobUrl); return; }
        url = blobUrl;
        setSrc(blobUrl);
        setPreview('ready');
      })
      .catch(() => { if (!dead) setPreview('failed'); });
    return () => { dead = true; if (url) revokeTrackedObjectUrl(url); };
    // item.id/mime/size are stable per item; re-fetch only on those.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldFetch, spaceId, item.id]);

  const dimsTxt = mediaDims ? formatMediaDimensions(mediaDims.w, mediaDims.h) : '';
  const durationTxt = mediaDuration !== null ? formatMediaDuration(mediaDuration) : '';
  const fmtShort = isPreviewableMedia ? shortMediaFormat(item.mime) : '';
  const mediaMetaParts = [
    fmtSize(item.size),
    dimsTxt,
    durationTxt,
    fmtShort,
    !isPreviewableMedia ? t('space.downloadOnly') : '',
  ].filter(Boolean).join(' · ');

  useEffect(() => () => {
    if (downloadedSrc) revokeTrackedObjectUrl(downloadedSrc);
  }, [downloadedSrc]);

  const fileDragUrl = src || downloadedSrc;
  const triggerLocalDownload = (url: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = item.name || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  const handleDownloadClick = () => {
    if (fileDragUrl) {
      triggerLocalDownload(fileDragUrl);
      return;
    }
    if (item.kind === 'file' && !isImage) {
      import('../../lib/space/api')
        .then(({ fetchItemBlobUrl }) => fetchItemBlobUrl(spaceId, item))
        .then((blobUrl) => {
          triggerLocalDownload(blobUrl);
          if (!mountedRef.current) {
            window.setTimeout(() => revokeTrackedObjectUrl(blobUrl), 120_000);
            return;
          }
          setDownloadedSrc((prev) => { if (prev) revokeTrackedObjectUrl(prev); return blobUrl; });
        })
        .catch(() => { onDownload(item); });
      return;
    }
    onDownload(item);
  };

  return (
    <div
      className="st-space-item relative st-card overflow-hidden"
      data-testid="space-item"
      data-kind={item.kind}
      data-actions-open={actionsOpen || undefined}
      onTouchStart={e => { const p = e.touches[0]; touchStart.current = p ? { x: p.clientX, y: p.clientY } : null; }}
      onTouchEnd={e => { const p = e.changedTouches[0], start = touchStart.current; if (p && start && Math.abs(p.clientX - start.x) > 48 && Math.abs(p.clientY - start.y) < 24) setActionsOpen(true); touchStart.current = null; }}
      onTouchCancel={() => { touchStart.current = null; }}
    >
      {isImage && preview !== 'failed' && (
        <button
          type="button"
          className="block w-full cursor-zoom-in bg-apple-parchment/60 dark:bg-white/[0.04]"
          onClick={() => {
            if (src && !suppressImageClickRef.current) setViewerOpen(true);
            else if (needsTapToLoad && !requested) setRequested(true);
          }}
          aria-label={t('viewer.open', { name: item.name || 'image' })}
          disabled={!src && !(needsTapToLoad && !requested)}
        >
          {preview === 'ready' && src ? (
            <DraggableImage
              src={src}
              name={item.name || 'image'}
              mimeType={item.mime}
              className="w-full h-auto max-h-80 object-contain st-img-edge block cursor-grab active:cursor-grabbing"
              onDragStart={() => { suppressImageClickRef.current = true; }}
              onDragEnd={() => { window.setTimeout(() => { suppressImageClickRef.current = false; }, 0); }}
              onLoad={(e) => {
                const el = e.currentTarget;
                if (el.naturalWidth > 0) setMediaDims({ w: el.naturalWidth, h: el.naturalHeight });
              }}
              onError={() => setPreview('failed')}
            />
          ) : preview === 'idle' ? (
            <span className="flex items-center justify-center gap-2 h-24 text-[13px] font-medium text-apple-ink-muted dark:text-white/70">
              <ImageIcon className="w-4 h-4" aria-hidden />
              {t('saved.view')}
            </span>
          ) : (
            <span className="relative flex items-center justify-center h-44 overflow-hidden">
              <span className="st-skeleton w-full h-full absolute inset-0" aria-hidden />
              <ImageIcon className="w-6 h-6 text-apple-ink-muted dark:text-white/25 relative" aria-hidden />
            </span>
          )}
        </button>
      )}
      {isVideo && preview !== 'failed' && (
        <div className="w-full bg-black/90 flex items-center justify-center overflow-hidden">
          {preview === 'ready' && src ? (
            <video
              src={src}
              controls
              playsInline
              preload="metadata"
              className="w-full h-auto max-h-80 object-contain bg-black block"
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                if (el.videoWidth > 0) setMediaDims({ w: el.videoWidth, h: el.videoHeight });
                if (Number.isFinite(el.duration) && el.duration > 0) setMediaDuration(el.duration);
              }}
              onError={() => setPreview('failed')}
            />
          ) : preview === 'idle' ? (
            <button
              type="button"
              onClick={() => setRequested(true)}
              className="flex items-center justify-center gap-2 w-full h-28 text-[13px] font-medium text-white/85 hover:text-white transition-colors"
            >
              <Play className="w-4 h-4" aria-hidden />
              {t('saved.view')}
            </button>
          ) : (
            <span className="relative flex items-center justify-center w-full h-44 overflow-hidden">
              <span className="st-skeleton w-full h-full absolute inset-0 opacity-30" aria-hidden />
              <Play className="w-6 h-6 text-white/50 relative" aria-hidden />
            </span>
          )}
        </div>
      )}
      {viewerOpen && src && (
        <ImageViewer
          src={src}
          name={item.name || 'image'}
          size={item.size}
          mimeType={item.mime}
          dims={mediaDims}
          onDownload={handleDownloadClick}
          onClose={() => setViewerOpen(false)}
          trapRef={viewerTrap}
        />
      )}
      <div className="p-3.5">
        {item.kind === 'text' && (
          <p
            onDragStart={(e) => { startTextDragOut(e, { text: item.text }); }}
            className="st-body text-apple-ink dark:text-white/90 whitespace-pre-wrap break-words max-h-56 overflow-y-auto"
          >{item.text}</p>
        )}
        {item.kind === 'link' && (
          <a
            href={item.text}
            target="_blank"
            rel="noreferrer noopener"
            draggable
            onDragStart={(e) => { startTextDragOut(e, { text: item.text, url: item.text }); }}
            className="flex items-center gap-2 text-[16px] font-medium text-azure-600 dark:text-azure-400 hover:underline break-all"
          >
            <Link2 className="w-4 h-4 shrink-0" />
            {item.text}
          </a>
        )}
        {item.kind === 'file' && (
          <>
            <div
              draggable={Boolean(fileDragUrl)}
              onDragStart={(e) => {
                if (!fileDragUrl) return;
                startFileDragOut(e, { url: fileDragUrl, name: item.name || 'file', mimeType: item.mime });
              }}
              className={fileDragUrl ? 'flex items-center gap-3 cursor-grab active:cursor-grabbing' : 'flex items-center gap-3'}
            >
              <span className="st-glyph shrink-0 w-10 h-10">
                {isImage && preview !== 'failed'
                  ? <ImageIcon className="w-5 h-5" />
                  : <FileIcon className="w-5 h-5" />}
              </span>
              <span className="min-w-0">
                <span className="st-label block text-[16px] text-apple-ink dark:text-white/90 truncate">{item.name || 'file'}</span>
                <span className="st-meta block text-apple-ink-muted dark:text-white/65 st-numeric">{mediaMetaParts}</span>
              </span>
            </div>
            {isAudio && preview !== 'failed' && (
              <div className="mt-2.5">
                {preview === 'ready' && src ? (
                  <audio
                    src={src}
                    controls
                    preload="metadata"
                    className="w-full"
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d) && d > 0) setMediaDuration(d);
                    }}
                    onError={() => setPreview('failed')}
                  />
                ) : preview === 'idle' ? (
                  <button
                    type="button"
                    onClick={() => setRequested(true)}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-full text-[13px] font-medium bg-black/[0.045] text-apple-ink hover:bg-black/[0.08] dark:bg-white/[0.07] dark:text-white dark:hover:bg-white/[0.12] transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" aria-hidden />
                    {t('saved.view')}
                  </button>
                ) : null}
              </div>
            )}
          </>
        )}
        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-[12px] text-apple-ink-muted dark:text-white/65">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{mine ? t('space.addedByYou') : t('space.addedBy', { name: item.addedByName })}</span>
          <button type="button" className="st-space-item-more flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08]" aria-label={t('nav.more')} aria-expanded={actionsOpen} onClick={() => setActionsOpen(v => !v)}>
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </button>
          <div className="st-space-item-actions flex items-center gap-1">
            {(item.kind === 'text' || item.kind === 'link') && (
              <button
                className="inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1 min-h-[44px] min-w-[44px] font-medium hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                onClick={() => { onCopy(item); setCopied(true); setTimeout(() => setCopied(false), 1600); }}
              >
                {copied ? <AlloSymbol name="check" size={14} className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? t('space.copied') : t('space.copy')}
              </button>
            )}
            {item.kind === 'file' && (
              <button
                className="inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1 min-h-[44px] min-w-[44px] font-medium hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                onClick={handleDownloadClick}
              >
                <Download className="w-3.5 h-3.5" />
                {t('space.download')}
              </button>
            )}
            {canRemove && (
              <button
                className="inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1 min-h-[44px] min-w-[44px] font-medium text-red-600/80 dark:text-red-400/80 hover:bg-red-500/[0.08] transition-colors"
                onClick={() => onRemove(item)}
                aria-label={t('space.remove')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
