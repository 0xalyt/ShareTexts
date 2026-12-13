/**
 * SpaceView — the Temporary Space UI (F14).
 *
 * Feels like a temporary shared shelf, not a Drive clone or chat app:
 *   TOP: name · countdown · device count · share/close actions
 *   MAIN: content (text/link/file cards, newest first)
 *   ADD: one composer — type, paste, choose, drop
 *
 * Copy follows §93: human, calm, honest. Server state is authoritative —
 * the view only mirrors what useSpaceClient reports. Every action that CAN
 * fail tells the user honestly (inline notice), never silently.
 */

import React, { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import '../components/ui/task-surfaces.css';
import { PullToRefresh } from '../components/PullToRefresh';
import { AnimatePresence, m } from 'motion/react';
import { MotionSurface } from '../components/ui/MotionSurface';
import {
  ArrowUp, ChevronDown, Clock, Copy, Download, File as FileIcon, FileText, MoreHorizontal,
  Image as ImageIcon, Link2, Play, QrCode, Share2, Trash2, UploadCloud,
  XCircle,
} from 'lucide-react';
import { AlloSymbol } from '../components/AlloSymbol';
import { cn } from '../lib/utils';
import { SceneSpace } from '../components/art/Scenes';
import { LogoTraceLoader } from '../components/LogoTraceLoader';
import { QrArt } from '../components/qr/QrArt';
import { Bar } from '../components/SkeletonScreen';
import { useMotionPreference } from '../lib/useMotionPreference';
import { useFocusTrap } from '../lib/useFocusTrap';
import { ImageViewer } from '../components/ImageViewer';
import {
  formatMediaDimensions, formatMediaDuration,
  isPreviewableAudioMime, isPreviewableImageMime, isPreviewableVideoMime, shortMediaFormat,
} from '../lib/mediaMeta';
import { DUR, fade } from '../lib/motion/tokens';
import { useI18n } from '../lib/i18n';
import { FEATURE_SPACE_FILES } from '../lib/space/capabilities';
import { TactileButton } from '../components/TactileButton';
import type { MsgKey } from '../lib/messages/types';
import { OverlaySheet } from '../components/OverlaySheet';
import { TriLineGlyph } from '../components/TriLineGlyph';
import { ShareMenu } from '../components/ShareMenu';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { DraggableImage } from '../components/DraggableImage';
import { isInternalDragActive, onDragSessionReset, startFileDragOut, startTextDragOut } from '../lib/dragOut';
import { revokeTrackedObjectUrl } from '../lib/objectUrlBlobs';
import { useSpaceClient, type LocalUpload } from '../lib/space/useSpaceClient';
import type { CSSProperties } from 'react';
import { SkeletonScreen, SkeletonGate } from '../components/SkeletonScreen';
import { productEvent } from '../lib/telemetry';
import { spaceShareLink, localCreds, localCode, isV2Creds, joinSpace, parseSpaceShare, SpaceApiError } from '../lib/space/api';
import { normalizeSpaceCode, formatSpaceCode, isValidSpaceCode, generateSpaceCode, CODE_LENGTH } from '../lib/space/spaceCode';
import type { SpaceItem } from '../lib/space/types';
import { closingWhen, remainingShort, urgencyTier } from '../lib/space/time';
import { isRunningOut } from '../lib/space/lifetime';
import { reminderSupport, requestReminderPermission, enableReminder } from '../lib/space/reminders';
import { SPACE_DURATIONS } from '../lib/space/constants';
import { SpaceEmptyState, Countdown, HoldToClose, fmtSize } from './space/smallAtoms';



const HOUR = 3_600_000;


function isUrlLike(s: string): boolean {
  return /^https?:\/\/\S+$/i.test(s.trim());
}

// ── small atoms ───────────────────────────────────────────────────────────


const AUTO_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

function ItemCard({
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
    import('../lib/space/api')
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
      import('../lib/space/api')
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
              loading="lazy"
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
          onDownload={() => onDownload(item)}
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

type TFunc = (k: MsgKey, p?: Record<string, string | number>) => string;

function UploadRow({
  up, onCancel, onPause, onResume, onRetry, onDismiss, t,
}: {
  up: LocalUpload;
  onCancel(key: string): void;
  onPause(key: string): void;
  onResume(key: string): void;
  onRetry(key: string): void;
  onDismiss(key: string): void;
  t: TFunc;
}) {
  const pct = up.progress.size > 0 ? Math.min(100, Math.round((up.progress.sent / up.progress.size) * 100)) : 0;
  const phase = up.progress.phase;
  const label =
    phase === 'preparing' ? t('space.upPreparing') :
    phase === 'uploading' ? t('space.upUploading') :
    phase === 'verifying' ? t('space.upVerifying') :
    phase === 'paused' ? t('space.upPaused') :
    phase === 'failed' ? t('space.upFailed') :
    phase === 'cancelled' ? t('space.upCancelled') :
    t('space.upUploading');
  // Honest percent in every byte-counted phase; "preparing" shows digest
  // read progress when it's still reading the file.
  const pctText =
    phase === 'preparing'
      ? (up.progress.prepare ?? 0) < 1 ? ` · ${Math.round((up.progress.prepare ?? 0) * 100)}%` : ''
      : (phase === 'uploading' || phase === 'paused') ? ` · ${pct}%`
      : '';
  const done = phase === 'ready';
  const failed = phase === 'failed';
  const cancelled = phase === 'cancelled';
  const active = phase === 'uploading' || phase === 'preparing';

  return (
    <div className={`p-3.5 ${active ? 'st-glow' : 'st-card'}`} data-testid="space-upload" data-phase={phase}>
      <div className="flex items-center gap-3">
        <span className={`st-glyph shrink-0 w-10 h-10 ${done ? 'st-glyph-ok' : failed || cancelled ? 'st-glyph-danger' : ''}`}>
          <UploadCloud className={`w-5 h-5 ${done ? '' : failed || cancelled ? 'opacity-70' : ''}`} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] font-medium text-apple-ink dark:text-white/90 truncate">{up.name}</span>
          <span className="block text-[12px] text-apple-ink-muted dark:text-white/65" aria-live="polite">
            {label}{pctText}
          </span>
          {failed && up.progress.error && (
            <span className="block text-[12px] text-red-600/80 dark:text-red-400/80 truncate">{up.progress.error}</span>
          )}
        </span>
        {/* One control, two states — the tri-line glyph MORPHS between play
            and pause (shared 3-line structure) instead of one icon unmounting
            and another popping in. Collapsing the two buttons into one also
            keeps the target still: the Cancel button that sits beside it can
            never shuffle sideways when an upload pauses. */}
        {(active || phase === 'paused') && (
          <button
            className="shrink-0 inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1 min-h-[44px] min-w-[44px] text-[12px] font-medium transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            onClick={() => (phase === 'paused' ? onResume(up.key) : onPause(up.key))}
            data-testid={phase === 'paused' ? 'space-upload-resume' : 'space-upload-pause'}
          >
            <TriLineGlyph
              state={phase === 'paused' ? 'play' : 'pause'}
              className="w-3.5 h-3.5 text-apple-ink dark:text-white/70"
            />
            <span className={phase === 'paused' ? 'text-apple-ink dark:text-white/80' : 'text-apple-ink-muted dark:text-white/60'}>
              {phase === 'paused' ? t('space.resume') : t('space.pause')}
            </span>
          </button>
        )}
        {(active || phase === 'paused') && (
          <button
            className="shrink-0 inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1 min-h-[44px] min-w-[44px] text-[12px] font-medium text-red-600/80 dark:text-red-400/80 hover:bg-red-500/[0.08]"
            onClick={() => onCancel(up.key)}
          >
            <XCircle className="w-3.5 h-3.5" />
            {t('space.cancelUpload')}
          </button>
        )}
        {failed && (
          <>
            <button
              className="shrink-0 inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1 min-h-[44px] min-w-[44px] text-[12px] font-medium text-azure-600 dark:text-azure-400 hover:bg-azure-500/[0.08]"
              onClick={() => onRetry(up.key)}
              data-testid="space-upload-retry"
            >
              {t('space.retry')}
            </button>
            <button
              className="shrink-0 inline-flex items-center justify-center rounded-full p-1.5 min-h-[44px] min-w-[44px] text-apple-ink-muted dark:text-white/65 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              onClick={() => onDismiss(up.key)}
              aria-label={t('space.cancelUpload')}
            >
              <AlloSymbol name="close" size={14} className="w-3.5 h-3.5" />
            </button>
          </>
        )}
        {cancelled && (
          <button
            className="shrink-0 inline-flex items-center justify-center rounded-full p-1.5 min-h-[44px] min-w-[44px] text-apple-ink-muted dark:text-white/65 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            onClick={() => onDismiss(up.key)}
            aria-label={t('space.cancelUpload')}
          >
            <AlloSymbol name="close" size={14} className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {!done && !failed && !cancelled && (
        <div className="mt-3 st-bar st-bar-live" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={phase === 'verifying' ? 100 : phase === 'preparing' ? Math.round((up.progress.prepare ?? 0) * 100) : pct} aria-label={label}>
          <i className={phase === 'verifying' ? 'motion-safe:animate-pulse' : ''}
            style={{ width: `${phase === 'verifying' ? 100 : phase === 'preparing' ? Math.round((up.progress.prepare ?? 0) * 100) : pct}%` }} />
        </div>
      )}
    </div>
  );
}

// ── in-place space handoff ────────────────────────────────────────────────
// Creating or joining a space used to end in `window.location.href = …` — a
// full navigation that tore down the painted landing, rebooted the whole app
// and re-fetched everything, which is the ~1s blank flash users saw between
// the sheet and the shelf. The surface doesn't need ANY of that: the router
// in App.tsx already knows how to render /space/<id>, and this chunk is the
// one the sheet is standing in, so nothing even has to load. The handoff is
// a pushState (the deep link stays the shareable truth — refresh and copy-
// paste both land on the space) plus a 'st:navigate' nudge that makes the
// router re-read the URL now rather than whenever the next provider happens
// to update. React commits the surface switch in one pass, the space
// surface's own designed loading states carry the join, and the browser's
// back button unwinds the whole thing for free — the real popstate re-
// renders the router at the previous URL, in place, no reload either way.
function enterSpace(spaceId: string, token: string) {
  const url = token ? `/space/${spaceId}#k=${token}` : `/space/${spaceId}`;
  window.history.pushState({ ...(window.history.state ?? {}), spaceInPlace: true }, '', url);
  window.dispatchEvent(new Event('st:navigate'));
}

// ── create sheet ──────────────────────────────────────────────────────────

export function SpaceCreateSheet({ open, onClose, returnFocusTo }: { open: boolean; onClose(): void; returnFocusTo?: () => HTMLElement | null }) {
  const { t, lang } = useI18n();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeState, setCodeState] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');
  const [duration, setDuration] = useState(24 * HOUR);
  const [remind, setRemind] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const support = useMemo(() => reminderSupport(), []);

  // Normalize as the user types: uppercase, separators stripped, ≤8 chars.
  const setCodeTyped = (raw: string) => {
    const next = normalizeSpaceCode(raw).slice(0, CODE_LENGTH);
    setCode(next);
    if (!next) setCodeState('idle');
  };

  // Live availability: debounced check once the shape is valid. The server
  // answers { available, suggestion? } — a taken code offers a fresh
  // generated code one tap away (no form submit to discover the collision).
  useEffect(() => {
    if (!open) return;
    if (!code) { setCodeState('idle'); return; }
    if (!isValidSpaceCode(code)) { setCodeState('invalid'); return; }
    setCodeState('checking');
    let dead = false;
    const timer = setTimeout(() => {
      import('../lib/space/api')
        .then(({ checkCode }) => checkCode(code))
        .then(out => { if (!dead) setCodeState(out.available ? 'available' : 'taken'); })
        .catch(() => { if (!dead) setCodeState('idle'); }); // network shy — let create() decide
    }, 350);
    return () => { dead = true; clearTimeout(timer); };
  }, [code, open]);

  const generateCode = () => {
    setCode(generateSpaceCode());
    setCodeState('checking');
  };

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const reminderPermission = remind && support === 'supported' ? requestReminderPermission() : Promise.resolve(false);
    try {
      const { createSpace } = await import('../lib/space/api');
      const out = await createSpace({ name: name.trim() || t('space.defaultName'), durationMs: duration, code: code || undefined });
      productEvent('product.space_created');
      if (remind && support === 'supported') {
        let timer: number | undefined;
        try {
          await Promise.race([
            reminderPermission.then(granted => granted ? enableReminder(out.spaceId) : undefined).catch(() => { /* countdown still works */ }),
            new Promise<void>(resolve => { timer = window.setTimeout(resolve, 2500); }),
          ]);
        } finally {
          window.clearTimeout(timer);
        }
      }
      // In-place handoff, not a navigation: the deep link goes onto history
      // (shareable, refresh-safe) and the router switches to the real space
      // surface in the same commit — no teardown, no blank. The sheet and
      // the rest of the app shell unmount as part of that switch, so the
      // form resets here for the next time it opens instead of wearing a
      // stale spinner.
      enterSpace(out.spaceId, out.inviteSecret || out.token || '');
      setBusy(false);
      setName('');
      setCode('');
      setCodeState('idle');
      onClose();
    } catch (e) {
      if (e instanceof SpaceApiError && e.message.includes('already in use')) {
        setError(t('space.codeTaken'));
        setCodeState('taken');
      } else {
        setError(t('space.errCreate'));
      }
      setBusy(false);
    }
  };

  const closesAt = Date.now() + duration;

  return (
    <OverlaySheet open={open} onClose={onClose} label={t('space.createHeading')} maxWidth={460} testId="space-create" returnFocusTo={returnFocusTo}>
      <h2 className="text-[17px] font-medium text-apple-ink dark:text-white tracking-[-0.01em]">{t('space.createHeading')}</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('space.createSub')}</p>

        {/* The code IS the share: whoever types it joins. Available codes
            confirm inline; taken codes suggest a replacement. */}
        <label className="block mt-5 text-[13px] font-medium text-apple-ink dark:text-white/80" htmlFor="space-code">
          {t('space.codeLabel')}
        </label>
        <div className="mt-1.5 flex gap-2">
          <input
            id="space-code"
            value={formatSpaceCode(code)}
            onChange={e => setCodeTyped(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }}
            placeholder="ABCD-72QK"
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={9}
            autoFocus
            aria-describedby="space-code-hint"
            className="flex-1 min-w-0 rounded-[12px] border border-apple-divider dark:border-white/[0.12] bg-white dark:bg-white/[0.04] px-3.5 py-2.5 text-[16px] st-code font-sans font-medium tracking-[0.12em] uppercase text-apple-ink dark:text-white placeholder:text-apple-ink-muted/40 dark:placeholder:text-white/25 outline-none focus:ring-2 focus:ring-azure-500/40"
            data-testid="space-code-input"
          />
          <button
            type="button"
            onClick={generateCode}
            className="shrink-0 min-h-[44px] min-w-[44px] px-3.5 rounded-[12px] text-[13px] font-medium text-apple-ink dark:text-white/80 bg-white dark:bg-white/[0.05] border border-apple-divider dark:border-white/[0.1] hover:border-apple-ink/25 dark:hover:border-white/25 transition-colors"
            data-testid="space-code-generate"
          >
            {t('space.codeGenerate')}
          </button>
        </div>
        <p id="space-code-hint" className="mt-1.5 text-[12px] leading-relaxed text-apple-ink-muted dark:text-white/65" aria-live="polite" data-testid="space-code-status">
          {codeState === 'idle' ? t('space.codeHint')
            : codeState === 'checking' ? t('space.codeChecking')
            : codeState === 'available' ? t('space.codeAvailable')
            : codeState === 'taken' ? t('space.codeTakenShort')
            : t('space.codeInvalid')}
        </p>

        {/* Expiry is part of the access decision, not an optional preference.
            Keep the selected lifetime visible before the create action. */}
        <fieldset className="mt-5" data-testid="space-create-duration">
          <legend className="text-[13px] font-medium text-apple-ink dark:text-white/80">{t('space.durationLabel')}</legend>
          {(() => {
            const index = Math.max(0, SPACE_DURATIONS.indexOf(duration));
            const progress = (index / Math.max(1, SPACE_DURATIONS.length - 1)) * 100;
            const unitFor = (ms: number) => new Intl.NumberFormat(lang, {
              style: 'unit',
              unit: ms >= 24 * HOUR ? 'day' : 'hour',
              unitDisplay: 'narrow',
            }).format(ms >= 24 * HOUR ? ms / (24 * HOUR) : ms / HOUR);
            const selected = new Intl.NumberFormat(lang, {
              style: 'unit',
              unit: duration >= 24 * HOUR ? 'day' : 'hour',
              unitDisplay: 'long',
            }).format(duration >= 24 * HOUR ? duration / (24 * HOUR) : duration / HOUR);
            return (
              <>
                <div className="mt-3 flex items-end justify-between gap-3">
                  <output htmlFor="space-duration" className="text-[22px] font-medium tracking-[-0.02em] tabular-nums text-apple-ink dark:text-white">{selected}</output>
                  <span className="pb-0.5 text-[12px] tabular-nums text-apple-ink-muted dark:text-white/55">{closingWhen(lang, closesAt)}</span>
                </div>
                <div className="space-duration-wrap">
                  <input
                    id="space-duration"
                    aria-label={t('space.durationLabel')}
                    aria-valuetext={`${selected} — ${closingWhen(lang, closesAt)}`}
                    name="space-duration"
                    type="range"
                    min={0}
                    max={SPACE_DURATIONS.length - 1}
                    step={1}
                    value={index}
                    onChange={e => setDuration(SPACE_DURATIONS[Number(e.target.value)] ?? duration)}
                    className="space-duration-slider mt-1 w-full"
                    style={{ '--space-duration-progress': `${progress}%` } as CSSProperties}
                    data-testid="space-duration-slider"
                  />
                  {/* Detent ticks: ten stops, not a vague continuum. Filled
                      stops ride the ember side of the thumb, empty stops sit
                      on the grey — the track itself explains the control. */}
                  <div className="space-duration-ticks" aria-hidden="true">
                    {SPACE_DURATIONS.map((ms, i) => (
                      <span key={ms} className="space-duration-tick" data-filled={i <= index ? 'true' : 'false'} />
                    ))}
                  </div>
                </div>
                <div className="flex justify-between text-[11px] font-medium text-apple-ink-muted dark:text-white/50" aria-hidden="true">
                  <span>{unitFor(SPACE_DURATIONS[0])}</span>
                  <span>{unitFor(SPACE_DURATIONS[SPACE_DURATIONS.length - 1])}</span>
                </div>
              </>
            );
          })()}
          <p className="mt-2 text-[13px] text-apple-ink-muted dark:text-white/60">
            {t('space.closesIn', { time: remainingShort(duration, lang) })} · {closingWhen(lang, closesAt)}
          </p>
          <p className="mt-2 text-[12px] text-apple-ink-muted dark:text-white/65">{t('space.durationMax')}</p>
        </fieldset>

        {/* Name and reminders are optional; the lifetime above is always visible. */}
        <details className="mt-4 group" data-testid="space-create-optional">
          <summary className="cursor-pointer list-none min-h-[44px] rounded-[12px] inline-flex w-full items-center justify-center gap-2 text-[13px] font-medium text-apple-ink-muted dark:text-white/60 bg-white dark:bg-white/[0.05] border border-apple-divider dark:border-white/[0.1] hover:border-apple-ink/25 dark:hover:border-white/25 transition-colors">
            <ChevronDown className="w-4 h-4 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
            {t('space.optionalLabel')}
          </summary>
          <div className="pt-4">
        <label className="block text-[13px] font-medium text-apple-ink dark:text-white/80" htmlFor="space-name">{t('space.nameLabel')}</label>
        <input
          id="space-name"
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }}
          placeholder={t('space.namePlaceholder')}
          maxLength={80}
          className="mt-1.5 w-full rounded-[12px] border border-apple-divider dark:border-white/[0.12] bg-white dark:bg-white/[0.04] px-3.5 py-2.5 text-[16px] text-apple-ink dark:text-white placeholder:text-apple-ink-muted/60 dark:placeholder:text-white/30 outline-none focus:ring-2 focus:ring-azure-500/40"
        />

        <label className="mt-5 flex items-center gap-2.5 select-none">
          <input
            type="checkbox"
            checked={remind && support === 'supported'}
            disabled={support !== 'supported'}
            onChange={e => setRemind(e.target.checked)}
            className="w-4 h-4 accent-azure-600"
          />
          <span className={`text-[13px] ${support === 'supported' ? 'text-apple-ink dark:text-white/80' : 'text-apple-ink-muted dark:text-white/65'}`}>
            {support === 'supported' ? t('space.remindLabel') : t('space.remindUnavailable')}
          </span>
        </label>
          </div>
        </details>

        {error && <p className="mt-3 text-[13px] text-red-600 dark:text-red-400" role="alert">{error}</p>}

        <TactileButton
          onClick={() => void create()}
          loading={busy}
          variant="primary"
          size="lg"
          className="mt-6 w-full"
          data-testid="space-create-cta"
        >
          {busy ? t('space.creating') : t('space.createCta')}
        </TactileButton>
        {/* No closing sentence here. The subtitle already says the space
            closes itself and the field hint already says who types the code,
            so a third paragraph under the primary button only repeated the
            sheet back to the reader and pushed the action up the page. */}
    </OverlaySheet>
  );
}

// ── join sheet ────────────────────────────────────────────────────────────

export function SpaceJoinSheet({ open, onClose, initialCode, returnFocusTo }: { open: boolean; onClose(): void; initialCode?: string; returnFocusTo?: () => HTMLElement | null }) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Arriving from a QR scan or a /space/join?code=… link: skip the typing
  // and join directly — same auto-submit path as typing the 8th character.
  const autoJoined = useRef(false);
  useEffect(() => {
    if (!open || autoJoined.current || !initialCode) return;
    const norm = normalizeSpaceCode(initialCode);
    if (isValidSpaceCode(norm)) {
      autoJoined.current = true;
      setCode(norm);
      void go(norm);
    }
  }, [open, initialCode]);

  // Normalize as the user types (uppercase, separators stripped, ≤8). When
  // the shape is complete, join automatically — one fewer tap, and the CTA
  // stays for retries and link pastes.
  const setCodeTyped = (raw: string) => {
    const next = normalizeSpaceCode(raw).slice(0, CODE_LENGTH);
    setCode(next);
    setError(null);
    if (isValidSpaceCode(next)) void go(next);
  };

  // One honest message per failure state, each with its way forward:
  // unknown/expired/closed share one no-oracle answer; 429 throttles; link
  // pastes fall back to the existing link parser.
  const go = async (rawArg?: string) => {
    const raw = (rawArg ?? code).trim();
    if (!raw || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (isValidSpaceCode(normalizeSpaceCode(raw))) {
        const { joinByCode } = await import('../lib/space/api');
        const out = await joinByCode(raw);
        // Same in-place handoff as create: the URL becomes the deep link and
        // the router switches to the space surface in the same commit — no
        // reload, no blank.
        enterSpace(out.spaceId, out.token);
        setBusy(false);
        setCode('');
        onClose();
        return; // the router owns the rest
      }
      // Not a code — accept a full share link / compact form as fallback.
      const parsed = parseSpaceShare(raw);
      if (!parsed) {
        setError(t('space.joinBadCode'));
        setBusy(false);
        return;
      }
      await joinSpace(parsed.spaceId, parsed.token);
      enterSpace(parsed.spaceId, parsed.token);
      setBusy(false);
      setCode('');
      onClose();
    } catch (e) {
      if (e instanceof SpaceApiError && e.status === 404) setError(t('space.joinNotFound'));
      else if (e instanceof SpaceApiError && e.status === 429) setError(t('space.joinRate'));
      else if (e instanceof SpaceApiError && e.closed) setError(t('space.joinClosed'));
      else setError((e as Error)?.message || t('space.errGeneric'));
      // Recovery in one gesture: the failed code text gets selected, so the
      // next keystroke replaces it — the message says what to check.
      inputRef.current?.focus();
      inputRef.current?.select();
      setBusy(false);
    }
  };

  return (
    <OverlaySheet open={open} onClose={onClose} label={t('space.joinTitle')} maxWidth={420} testId="space-join" returnFocusTo={returnFocusTo}>
      <h2 className="text-[17px] font-medium text-apple-ink dark:text-white tracking-[-0.01em]">{t('space.joinTitle')}</h2>
        <p className="mt-1.5 text-[13px] text-apple-ink-muted dark:text-white/65">{t('space.joinSub')}</p>
        <input
          ref={inputRef}
          value={formatSpaceCode(code)}
          onChange={e => setCodeTyped(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && code.trim() && !busy) void go(); }}
          placeholder="ABCD-72QK"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={9}
          aria-label={t('space.codeLabel')}
          aria-describedby="space-join-status"
          className="mt-4 w-full rounded-[12px] border border-apple-divider dark:border-white/[0.12] bg-white dark:bg-white/[0.04] px-4 py-3.5 text-[20px] st-code font-sans font-medium tracking-[0.14em] uppercase text-center text-apple-ink dark:text-white placeholder:text-apple-ink-muted/40 dark:placeholder:text-white/25 outline-none focus:ring-2 focus:ring-azure-500/40"
          data-testid="space-join-code-input"
          autoFocus
        />
        {error && <p className="mt-3 text-[13px] text-red-600 dark:text-red-400" role="alert">{error}</p>}
        <TactileButton
          onClick={() => void go()}
          disabled={!code.trim()}
          loading={busy}
          variant="primary"
          size="lg"
          className="mt-5 w-full"
          data-testid="space-join-cta"
        >
          {busy ? t('space.joining') : t('space.joinCta')}
        </TactileButton>
        <p className="mt-3 text-[12px] leading-relaxed text-apple-ink-muted dark:text-white/65">
          {t('space.joinLinkFallback')}
        </p>
    </OverlaySheet>
  );
}

// ── share sheet ───────────────────────────────────────────────────────────

function ShareSheet({ open, spaceId, token, code, onClose }: { open: boolean; spaceId: string; token: string; code: string | null; onClose(): void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [copyFailed, setCopyFailed] = useState<'code' | 'link' | null>(null);
  const [showQr, setShowQr] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!open) {
      setCopyFailed(null);
      setCopied(null);
      setShowQr(false);
    }
    return () => { if (copyTimer.current) clearTimeout(copyTimer.current); };
  }, [open]);
  const link = token
    ? spaceShareLink(spaceId, token)
    : (code && typeof window !== 'undefined' ? `${window.location.origin}/space/join?code=${formatSpaceCode(code)}` : '');
  const copy = async (what: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(what === 'code' ? formatSpaceCode(code || '') : link);
      setCopyFailed(null);
      setCopied(what);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(null), 1600);
    } catch { setCopyFailed(what); }
  };
  // Native share is the fastest exit where the platform offers it; the
  // sheet never forces it — copy and QR are always here as equivalents.
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const nativeShare = async () => {
    try {
      await navigator.share({ title: 'ShareTexts', text: code ? t('space.codeDisplayLabel') + ': ' + formatSpaceCode(code) : undefined, url: link });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setCopyFailed('link');
    }
  };
  return (
    <OverlaySheet open={open} onClose={onClose} label={t('space.share')} maxWidth={420} testId="space-share">
      <h2 className="text-[17px] font-medium text-apple-ink dark:text-white">{t('space.share')}</h2>
        {code ? (
          <>
            <p className="mt-1.5 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('space.codeShareHint')}</p>
            {/* CODE is the share — the human-readable code owns the top of
                the sheet; everything else is a way to hand it over. */}
            <div className="mt-4 rounded-[16px] border border-apple-divider dark:border-white/[0.1] bg-white dark:bg-white/[0.04] px-4 py-3.5 text-center">
              <p className="text-[13px] font-normal tracking-normal text-apple-ink-muted dark:text-white/65">{t('space.codeDisplayLabel')}</p>
              <p className="mt-1 st-code font-sans text-[30px] font-normal tracking-[0.1em] text-apple-ink dark:text-white leading-none" data-testid="space-share-code">{formatSpaceCode(code)}</p>
            </div>
            <button
              onClick={() => void copy('code')}
              className="mt-3 w-full min-h-[44px] rounded-[12px] inline-flex items-center justify-center gap-2 text-[13px] font-medium bg-apple-ink dark:bg-white text-white dark:text-night-900 active:scale-[0.97] transition-transform"
              data-testid="space-share-copy-code"
            >
              <span className="inline-grid items-center justify-items-center">
                <span aria-hidden={copied === 'code' || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', copied === 'code' ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100')}>
                  <Copy className="w-4 h-4" aria-hidden />{t('space.copyCode')}
                </span>
                <span aria-hidden={copied !== 'code' || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', copied === 'code' ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0')}>
                  <AlloSymbol name="check" size={16} className="w-4 h-4" />{t('space.copied')}
                </span>
              </span>
            </button>
            <div className="mt-2 flex flex-wrap items-stretch gap-2">
              <button
                onClick={() => setShowQr(v => !v)}
                aria-expanded={showQr}
                aria-controls="space-invite-qr"
                className="flex-[1_1_140px] px-3 py-2 min-h-[44px] rounded-[12px] inline-flex items-center justify-center gap-2 text-[13px] font-medium text-apple-ink dark:text-white/80 bg-white dark:bg-white/[0.05] border border-apple-divider dark:border-white/[0.1] hover:border-apple-ink/25 dark:hover:border-white/25 transition-colors"
                data-testid="space-share-qr"
              >
                <QrCode className="w-4 h-4 shrink-0" aria-hidden /> {t(showQr ? 'space.hideQr' : 'space.showQr')}
              </button>
              {canNativeShare && (
                <button
                  onClick={() => void nativeShare()}
                  className="flex-[1_1_120px] px-3 py-2 min-h-[44px] rounded-[12px] inline-flex items-center justify-center gap-2 text-[13px] font-medium text-apple-ink dark:text-white/80 bg-white dark:bg-white/[0.05] border border-apple-divider dark:border-white/[0.1] hover:border-apple-ink/25 dark:hover:border-white/25 transition-colors"
                  data-testid="space-share-native"
                >
                  <Share2 className="w-4 h-4 shrink-0" aria-hidden /> {t('space.share')}
                </button>
              )}
            </div>
            {showQr && (
              <div id="space-invite-qr" className="mt-4 flex justify-center rounded-[16px] bg-white p-4">
                <Suspense fallback={<span className="w-[208px] h-[208px] flex items-center justify-center"><LogoTraceLoader size={48} strokeWidth={5} className="text-ember" /></span>}>
                  <QrArt value={`${window.location.origin}/space/join?code=${formatSpaceCode(code)}`} size={208} label={t('qr.art.label')} />
                </Suspense>
              </div>
            )}
          </>
        ) : (
          <p className="mt-1.5 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('space.shareHint')}</p>
        )}
        {link && (
          <button
            onClick={() => void copy('link')}
            className="mt-3 min-h-[44px] rounded-[12px] inline-flex w-full items-center justify-center gap-2 px-3 py-2 text-[13px] font-medium text-apple-ink-muted dark:text-white/60 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
            data-testid="space-share-copy-link"
          >
            {copied === 'link' ? <AlloSymbol name="check" size={16} className="w-4 h-4 shrink-0" /> : <Link2 className="w-4 h-4 shrink-0" aria-hidden />}
            {copied === 'link' ? t('space.copied') : t('space.copyLink')}
          </button>
        )}
        <span className="sr-only" role="status">{copied ? t('space.copied') : ''}</span>
        {copyFailed && (
          <div className="mt-3">
            <p className="mb-2 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/60" role="alert">{t('composer.copyFailed')}</p>
            <input
              readOnly value={copyFailed === 'code' ? formatSpaceCode(code || '') : link}
              aria-label={copyFailed === 'code' ? t('space.codeDisplayLabel') : t('send.tab.link')}
              onFocus={e => e.currentTarget.select()}
              className="w-full min-w-0 rounded-[12px] border border-apple-divider dark:border-white/[0.12] bg-white dark:bg-white/[0.04] px-3 py-2.5 text-[16px] text-apple-ink dark:text-white font-sans"
              data-testid="space-share-manual-copy"
            />
          </div>
        )}
    </OverlaySheet>
  );
}

// ── the space itself ──────────────────────────────────────────────────────

export function SpaceView({ spaceId, token }: { spaceId: string; token: string }) {
  // The page scrolls the document, so that is what the pull listens to.
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  useEffect(() => { setScrollEl(document.documentElement); }, []);
  const { t } = useI18n();
  const client = useSpaceClient(spaceId, token);
  const { snapshot, items, uploads, conn, nowMs, resync } = client;

  // Two ways to leave. When this space was reached through the in-app
  // handoff, enterSpace marked the history entry — stepping back unwinds to
  // the still-warm landing in place, no reload, and the router answers the
  // popstate. A direct visit (fresh tab, shared link) has no in-app
  // predecessor to return to, so home is a plain navigation instead. The
  // marker survives a refresh without lying, because a refresh re-renders
  // the same entry — the entry behind it is still the in-app page.
  const leaveSpace = () => {
    if (window.history.state?.spaceInPlace) window.history.back();
    else window.location.href = '/';
  };
  // The space's human code (F21): remembered locally at create/join so the
  // code display and share sheet always have it, even after a refresh. The
  // re-read follows the snapshot too, not only the id: a link-joiner learns
  // the code from the join answer itself, and the chip must appear with it.
  const [spaceCode, setSpaceCode] = useState<string | null>(() => localCode(spaceId));
  useEffect(() => { setSpaceCode(localCode(spaceId)); }, [spaceId, snapshot]);
  const [shareOpen, setShareOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [closeConfirm, setCloseConfirm] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  useEffect(() => onDragSessionReset(() => setDragOver(false)), []);
  const [composer, setComposer] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /* OD-2: no file affordance until storage is really on (R2 is off on the
     owner's account). One switch for the button, the paste and the drop, so
     the three can never disagree about what this Space can do. */
  const canUploadFiles = FEATURE_SPACE_FILES;
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const myPid = snapshot?.participantId;
  // Who's in the space — the roster behind the header's count. The wire
  // always pairs it with memberCount, so list and number can't disagree.
  const roster = snapshot?.members ?? [];
  // One trigger for the header hairline AND the in-content note, so the two
  // can never tell different stories about the same clock.
  const closingSoon = !!snapshot && isRunningOut(snapshot.createdAt ?? snapshot.expiresAt - 24 * 3_600_000, snapshot.expiresAt, nowMs);

  const storedCreds = localCreds(spaceId);
  const isV2Creator = Boolean(snapshot?.isCreator || (isV2Creds(storedCreds) && storedCreds?.isCreator));
  useEffect(() => {
    if (!shareOpen || !client.isV2 || isV2Creator) return;
    let cancelled = false;
    joinSpace(spaceId, '')
      .then((snap) => {
        if (!cancelled && typeof snap.code === 'string' && snap.code) {
          setSpaceCode(snap.code);
        }
      })
      .catch(() => { /* keep cached code if offline */ });
    return () => { cancelled = true; };
  }, [shareOpen, client.isV2, isV2Creator, spaceId]);
  const localToken = client.isV2
    ? (isV2Creator ? (client.inviteSecret || storedCreds?.inviteSecret || token || '') : (spaceCode ? '' : token))
    : (token || storedCreds?.token || '');
  const shareUrl = localToken
    ? spaceShareLink(spaceId, localToken)
    : (spaceCode && typeof window !== 'undefined' ? `${window.location.origin}/space/join?code=${formatSpaceCode(spaceCode)}` : '');

  // One honest inline error channel: failures surface here instead of
  // disappearing into silent catches.
  const showNotice = (msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 6000);
  };
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  // Composer grows with its content (single line → a few), capped so the
  // header never scrolls away.
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight includes padding, not borders. Omitting these two pixels
    // makes even one line scroll in Chromium's border-box textarea.
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + borders, 128)}px`;
  }, [composer]);

  // Paste anything anywhere: text/link/image/file (the universal model §25).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!(e.clipboardData)) return;
      const files = [...e.clipboardData.files];
      if (files.length && canUploadFiles) {
        e.preventDefault();
        for (const f of files) client.startUpload(f);
        return;
      }
      const text = e.clipboardData.getData('text/plain');
      if (text && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        client.addTextItem(text, isUrlLike(text) ? 'link' : 'text')
          .catch(() => showNotice(t('space.errAdd')));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [client, t]);

  const canClose = Boolean(
    snapshot?.isCreator
    || storedCreds?.manageKey
    || (isV2Creds(storedCreds) && storedCreds?.isCreator),
  );
  const [manageBusy, setManageBusy] = useState<'link' | 'code' | string | null>(null);

  const submitText = () => {
    const text = composer.trim();
    if (!text) return;
    setComposer('');
    client.addTextItem(text, isUrlLike(text) ? 'link' : 'text')
      .catch(() => { setComposer(text); showNotice(t('space.errAdd')); });
  };

  const shareSpace = async () => {
    const link = shareUrl;
    if (!link) { setShareOpen(true); return; }
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try { await navigator.share({ text: link }); return; } catch { /* cancelled → try clipboard */ }
    }
    try {
      await navigator.clipboard.writeText(link);
      showNotice(t('space.copied'));
    } catch {
      showNotice(t('composer.copyFailed'));
    }
  };

  if (conn === 'closed') {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center px-6 text-center bg-apple-canvas dark:bg-night-900">
        <div className="w-[64px] h-[64px] rounded-[24px] bg-white dark:bg-surface-dark border border-apple-divider/70 dark:border-white/[0.08] flex items-center justify-center mb-5">
          <Clock className="w-7 h-7 text-apple-ink-muted dark:text-white/65" />
        </div>
        <h1 className="st-h3 text-apple-ink dark:text-white">{t('space.closedTitle')}</h1>
        <p className="mt-2 text-[16px] text-apple-ink-muted dark:text-white/65 max-w-sm">{t('space.closedBody')}</p>
        <button onClick={leaveSpace} className="mt-7 px-6 min-h-[46px] rounded-full bg-apple-ink dark:bg-white text-white dark:text-night-900 text-[15px] font-medium">
          {t('space.backHome')}
        </button>
      </div>
    );
  }

  if (conn === 'error' || (!snapshot && conn === 'offline')) {
    // One screen, three stories. A missing key and a refused key are not the
    // same accident and do not have the same fix — the copy names which one
    // happened and what to ask for. Retrying is only a useful answer when
    // the network or the service was the problem: a bad key will be exactly
    // as bad after a reload, so that path leads home, where joining by code
    // lives.
    const keyProblem = client.keyProblem;
    const body = keyProblem === 'missing' ? t('space.errMissingKey')
      : keyProblem === 'wrong' ? t('space.errWrongKey')
      : t('space.errGeneric');
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center px-6 text-center bg-apple-canvas dark:bg-night-900">
        <h1 className="st-h3 text-apple-ink dark:text-white">{t('space.errTitle')}</h1>
        <p className="mt-2 text-[16px] text-apple-ink-muted dark:text-white/65 max-w-sm">{body}</p>
        {keyProblem ? (
          <button onClick={leaveSpace} className="mt-7 px-6 min-h-[46px] rounded-full bg-apple-ink dark:bg-white text-white dark:text-night-900 text-[15px] font-medium">
            {t('space.backHome')}
          </button>
        ) : (
          <button onClick={() => window.location.reload()} className="mt-7 px-6 min-h-[46px] rounded-full bg-apple-ink dark:bg-white text-white dark:text-night-900 text-[15px] font-medium">
            {t('space.retry')}
          </button>
        )}
      </div>
    );
  }

  const loadingFirst = !snapshot && conn === 'connecting';
  const isEmpty = !loadingFirst && items.length === 0 && uploads.length === 0;

  return (
    <div
      className="st-space min-h-dvh bg-apple-canvas dark:bg-night-900 font-sans flex flex-col"
      onDragEnter={e => {
        if (isInternalDragActive()) return;
        if (canUploadFiles && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragOver={e => {
        if (isInternalDragActive()) return;
        if (canUploadFiles && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={e => {
        if (isInternalDragActive()) return;
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragOver(false);
      }}
      onDrop={e => {
        if (isInternalDragActive()) return;
        if (!canUploadFiles || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(false);
        for (const f of e.dataTransfer.files) client.startUpload(f);
      }}
    >
      {/* ── header ── */}
      <header className="shrink-0 sticky top-0 z-40 bg-apple-canvas dark:bg-night-900 border-b border-apple-divider/60 dark:border-white/[0.06]">
        {/* Lifetime hairline — time actually spent of the promised window.
            Renders only once the shelf is genuinely running out (≥60% spent
            or the last hour); calm metadata before that, no fake urgency. */}
        {snapshot && closingSoon && (
          <div
            aria-hidden
            className="absolute bottom-0 left-0 h-[2px] bg-ember/70 transition-[width] duration-1000 ease-linear"
            style={{ width: `${Math.min(100, Math.round(((nowMs - (snapshot.createdAt ?? snapshot.expiresAt - 24 * 3_600_000)) / Math.max(1, snapshot.expiresAt - (snapshot.createdAt ?? snapshot.expiresAt - 24 * 3_600_000))) * 100))}%` }}
          />
        )}
        <div className="st-space-header max-w-3xl lg:max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center gap-3">
          {/* Exit: one history step back when the space was reached in-app
              (the landing underneath never went away), a plain navigation
              home for direct visits — leaveSpace decides from the entry
              marker. */}
          <button type="button" onClick={leaveSpace} aria-label={t('space.backHome')} className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08]">
            <AlloSymbol name="left" size={18} className="w-[18px] h-[18px] text-apple-ink-muted dark:text-white/60" />
          </button>
          <div className="st-space-identity min-w-0 flex-1">
            <h1 className="text-[16px] font-medium tracking-[-0.02em] text-apple-ink dark:text-white truncate leading-tight">{snapshot?.name || '…'}</h1>
            {snapshot && (
              <Countdown expiresAt={snapshot.expiresAt} now={nowMs} createdAt={snapshot.createdAt} />
            )}
          </div>
          {snapshot && spaceCode && (
            <button
              onClick={async () => {
                try { await navigator.clipboard.writeText(formatSpaceCode(spaceCode)); showNotice(t('space.copied')); } catch { /* clipboard blocked */ }
              }}
              title={t('space.copyCode')}
              aria-label={`${t('space.codeDisplayLabel')}: ${formatSpaceCode(spaceCode)}. ${t('space.copyCode')}`}
              className="st-chip st-chip-ember shrink-0 hidden sm:inline-flex min-h-11 st-code font-sans tracking-[0.1em]"
              data-testid="space-code-chip"
            >
              {formatSpaceCode(spaceCode)}
              <Copy className="w-3 h-3 opacity-70" />
            </button>
          )}
          {snapshot && (
            <span className="st-chip shrink-0 tabular-nums" data-testid="space-members">
              <span className="w-1.5 h-1.5 rounded-full bg-status-success shrink-0" aria-hidden />
              {snapshot.memberCount === 1
                ? t('space.memberCountOne')
                : t('space.memberCount', { count: snapshot.memberCount })}
            </span>
          )}
          <button
            onClick={() => setShareOpen(true)}
            aria-label={t('space.share')}
            title={t('space.share')}
            className="st-space-share shrink-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-3.5 rounded-full text-[13px] font-medium active:scale-[0.97] transition-transform"
            data-testid="space-share-btn"
          >
            <Share2 className="w-3.5 h-3.5 shrink-0" />
            <span>{t('action.share')}</span>
          </button>
          {canClose && (
            <button
              onClick={() => setActionsOpen(true)}
              aria-label={t('nav.more')}
              aria-haspopup="dialog"
              data-testid="space-actions"
              className="st-space-more shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-full text-apple-ink-muted dark:text-white/65 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            >
              <MoreHorizontal className="w-[18px] h-[18px]" aria-hidden />
            </button>
          )}
        </div>
      </header>

      {/* ── content ── */}
      <main className="relative flex-1 flex flex-col w-full max-w-3xl lg:max-w-4xl mx-auto px-4 sm:px-6 py-5">
        {/* A Host is the other place where something new can land while you
            are looking at it; pulling down at the top re-reads it — one fresh
            snapshot, applied in place, so the rows that changed glide and the
            new ones are built in under the ring. */}
        <PullToRefresh scroller={scrollEl} onRefresh={resync} />
        {conn === 'offline' && (
          <p className="mb-3 text-[12px] font-normal text-amber-600 dark:text-amber-400" role="status">{t('space.reconnecting')}</p>
        )}
        {/* Keep the announcement region mounted even while the visible notice
            enters and exits; AnimatePresence owns decoration, not the message. */}
        <div role="status" aria-live="polite" className="sr-only">{notice ?? ''}</div>
        <AnimatePresence>
          {notice && (
            <MotionSurface
              aria-hidden="true"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR.micro / 1000 }}
              className="mb-3 text-[13px] font-medium text-red-600 dark:text-red-400"
            >
              {notice}
            </MotionSurface>
          )}
        </AnimatePresence>
        {/* Near expiry says exactly what happens next — calm and truthful,
            no manufactured urgency. Same trigger as the header hairline. */}
        {snapshot && closingSoon && (
          <p className="mb-3 inline-flex items-center gap-1.5 text-[12px] font-normal text-ember" role="status" data-testid="space-closing-note">
            <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden />
            {t('space.closesSoonNote')}
          </p>
        )}
        {/* The devices behind the count — who else is in this space. Hidden
            while you're alone: the header's count already says it. */}
        {snapshot && roster.length > 1 && (
          <ul className="mb-3 flex flex-wrap gap-1.5" aria-label={t('space.devicesLabel')} data-testid="space-devices">
            {roster.map(m => (
              <li key={m.participantId} className="st-chip">
                <span className="w-1.5 h-1.5 shrink-0 rounded-full bg-status-success" aria-hidden />
                {m.name}
                {m.participantId === snapshot.participantId && (
                  <span className="text-apple-ink-muted dark:text-white/65 font-normal">· {t('space.thisDevice')}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {loadingFirst ? (
          /* The space's own geometry, held for the reader: three item rows in
             the order they will arrive. SkeletonGate waits 300 ms first, so a
             fast space never flashes a placeholder at anyone. */
          <div data-testid="space-loading">
            <SkeletonGate min="16rem" delay={300}>
              <SkeletonScreen variant="space" />
            </SkeletonGate>
          </div>
        ) : isEmpty ? (
          <SpaceEmptyState canUploadFiles={canUploadFiles} />
        ) : (
          <ul className="space-y-2.5" aria-label={t('space.contentLabel')}>
            <AnimatePresence initial={false}>
              {uploads.map(up => (
                <li key={up.key}>
                  <UploadRow
                    up={up}
                    t={t}
                    onCancel={client.cancelUpload}
                    onDismiss={client.dismissUpload}
                    onPause={client.pauseUpload}
                    onResume={client.resumeUpload}
                    onRetry={client.retryUpload}
                  />
                </li>
              ))}
              {items.map(item => (
                <li key={item.id} data-pull-item={item.id}>
                  <ItemCard
                    item={item}
                    spaceId={spaceId}
                    mine={!!myPid && item.addedBy === myPid}
                    // Download parity is intentional; removal is not. Members
                    // remove only their own items, while the creator may remove
                    // any item (PROTOCOL §Temporary Spaces, access model).
                    canRemove={!!myPid && (item.addedBy === myPid || canClose)}
                    onCopy={async (it) => {
                      try { await navigator.clipboard.writeText(it.text || ''); } catch { showNotice(t('composer.copyFailed')); }
                    }}
                    onDownload={(it) => { client.download(it.id).catch(() => showNotice(t('space.errDownload'))); }}
                    onRemove={(it) => setRemoveId(it.id)}
                  />
                </li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </main>

      {/* ── composer ── */}
      <footer className={`shrink-0 ${isEmpty ? 'relative' : 'sticky bottom-0'} z-40 bg-apple-canvas dark:bg-night-900 border-t border-apple-divider/50 dark:border-white/[0.06]`}>
        <div className="max-w-3xl lg:max-w-4xl mx-auto px-4 sm:px-6 py-3 flex items-center gap-2">
          {canUploadFiles && (
            <>
              <button
                onClick={() => fileInput.current?.click()}
                aria-label={t('space.addFile')}
                className="shrink-0 w-11 h-11 rounded-full bg-white dark:bg-white/[0.06] border border-apple-divider dark:border-white/[0.1] flex items-center justify-center hover:border-apple-ink/30 dark:hover:border-white/30 transition-colors"
                data-testid="space-add-file"
              >
                <AlloSymbol name="plus" size={20} className="w-5 h-5 text-apple-ink dark:text-white/80" />
              </button>
              <input
                ref={fileInput}
                type="file"
                multiple
                className="hidden"
                onChange={e => {
                  for (const f of e.target.files ?? []) client.startUpload(f);
                  e.target.value = '';
                }}
              />
            </>
          )}
          <textarea
            ref={composerRef}
            value={composer}
            onChange={e => setComposer(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitText();
              }
            }}
            rows={1}
            aria-label={t('space.composerPlaceholder')}
            aria-describedby={isEmpty ? 'space-empty-hint' : undefined}
            placeholder={t('space.composerPlaceholder')}
            className="flex-1 min-w-0 min-h-[44px] resize-none max-h-32 overflow-x-hidden rounded-[24px] border border-apple-divider dark:border-white/[0.1] bg-white dark:bg-white/[0.05] px-4 py-2.5 text-[16px] leading-[24px] text-apple-ink dark:text-white placeholder:text-apple-ink-muted/60 dark:placeholder:text-white/30 outline-none focus:border-focus focus:ring-2 focus:ring-focus/25 placeholder-shown:whitespace-nowrap placeholder-shown:text-ellipsis placeholder-shown:overflow-hidden"
            data-testid="space-composer"
          />
          {/* Composer share is a convenience duplicate of the header share —
              on narrow phones it yields so the textarea keeps its width.
              It opens the share menu rather than guessing: Copy link, the
              native sheet, or the full invite/QR sheet. */}
          <ShareMenu
            className="hidden min-[430px]:block shrink-0"
            url={shareUrl}
            onShowQR={() => setShareOpen(true)}
            testId="space-share-row"
            ariaLabel={t('space.share')}
          />
          <button
            onClick={submitText}
            disabled={!composer.trim()}
            aria-label={t('space.addText')}
            className="shrink-0 w-11 h-11 rounded-full bg-ember text-white flex items-center justify-center disabled:bg-apple-hairline! dark:disabled:bg-white/15! disabled:shadow-none disabled:text-apple-ink-muted/60! dark:disabled:text-white/30! disabled:border-transparent! active:scale-[0.97] transition-transform"
            data-testid="space-send"
          >
            <ArrowUp className="w-5 h-5" strokeWidth={2.4} />
          </button>
        </div>
      </footer>

      {/* drop overlay */}
      {dragOver && canUploadFiles && (
        <div className="fixed inset-0 z-[70] pointer-events-none flex items-center justify-center">
          <div className="absolute inset-0 bg-azure-600/[0.06] dark:bg-azure-400/[0.08] border-2 border-dashed border-azure-500/50 rounded-none" />
          <span className="relative rounded-full bg-white dark:bg-surface-dark shadow-lg px-5 py-2.5 text-[16px] font-medium text-apple-ink dark:text-white">
            {t('space.dropToAdd')}
          </span>
        </div>
      )}

      <ShareSheet open={shareOpen} spaceId={spaceId} token={localToken} code={spaceCode} onClose={() => setShareOpen(false)} />
      <OverlaySheet open={actionsOpen} onClose={() => setActionsOpen(false)} label={t('nav.more')} testId="space-actions-sheet" maxWidth={380}>
        <h2 className="mb-2 pr-10 text-[17px] font-medium text-apple-ink dark:text-white">{snapshot?.name}</h2>
        {client.isV2 && (
          <div className="mb-5 space-y-2">
            <button
              type="button"
              disabled={manageBusy !== null}
              onClick={async () => {
                setManageBusy('link');
                try {
                  await client.rotateInvite();
                  showNotice(t('space.rotateLinkDone'));
                } catch {
                  showNotice(t('space.errRotate'));
                } finally {
                  setManageBusy(null);
                }
              }}
              data-testid="space-rotate-link"
              className="w-full min-h-[44px] px-3.5 rounded-[12px] text-[13px] font-medium text-apple-ink dark:text-white/85 bg-white dark:bg-white/[0.05] border border-apple-divider dark:border-white/[0.1] hover:border-apple-ink/25 dark:hover:border-white/25 transition-colors disabled:opacity-50 text-left"
            >
              {t('space.rotateLink')}
            </button>
            <button
              type="button"
              disabled={manageBusy !== null}
              onClick={async () => {
                setManageBusy('code');
                try {
                  await client.rotateCode();
                  showNotice(t('space.rotateCodeDone'));
                } catch {
                  showNotice(t('space.errRotate'));
                } finally {
                  setManageBusy(null);
                }
              }}
              data-testid="space-rotate-code"
              className="w-full min-h-[44px] px-3.5 rounded-[12px] text-[13px] font-medium text-apple-ink dark:text-white/85 bg-white dark:bg-white/[0.05] border border-apple-divider dark:border-white/[0.1] hover:border-apple-ink/25 dark:hover:border-white/25 transition-colors disabled:opacity-50 text-left"
            >
              {t('space.rotateCode')}
            </button>
            {roster.some(m => m.participantId !== myPid) && (
              <ul className="pt-2 space-y-1.5 border-t border-apple-divider/60 dark:border-white/[0.08]" aria-label={t('space.devicesLabel')} data-testid="space-manage-devices">
                {roster.filter(m => m.participantId !== myPid).map(m => (
                  <li key={m.participantId} className="flex items-center justify-between gap-2 text-[13px] text-apple-ink dark:text-white/85">
                    <span className="truncate">{m.name}</span>
                    <button
                      type="button"
                      disabled={manageBusy !== null}
                      onClick={async () => {
                        setManageBusy(m.participantId);
                        try {
                          await client.removeMember(m.participantId);
                          showNotice(t('space.removeDeviceDone'));
                        } catch {
                          showNotice(t('space.errRemoveDevice'));
                        } finally {
                          setManageBusy(null);
                        }
                      }}
                      data-testid={`space-remove-device-${m.participantId}`}
                      className="shrink-0 min-h-[44px] px-3 rounded-[10px] text-[13px] font-medium text-status-danger-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors disabled:opacity-50"
                    >
                      {t('space.removeDevice')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <p className="mb-5 text-[13px] text-apple-ink-muted dark:text-white/65">{t('space.closeConfirmBody')}</p>
        {actionsOpen && <HoldToClose
          onClose={() => { setActionsOpen(false); client.closeNow().catch(() => showNotice(t('space.errClose'))); }}
          onConfirm={() => setCloseConfirm(true)}
        />}
      </OverlaySheet>
      <ConfirmSheet
        open={closeConfirm}
        title={t('space.closeConfirmTitle')}
        body={t('space.closeConfirmBody')}
        confirmLabel={t('space.closeConfirmCta')}
        cancelLabel={t('space.cancel')}
        onCancel={() => setCloseConfirm(false)}
        onConfirm={() => { setCloseConfirm(false); setActionsOpen(false); client.closeNow().catch(() => showNotice(t('space.errClose'))); }}
      />
      <ConfirmSheet
        open={!!removeId}
        title={t('space.removeConfirmTitle')}
        body={t('space.removeConfirmBody')}
        confirmLabel={t('space.removeConfirmCta')}
        cancelLabel={t('space.cancel')}
        onCancel={() => setRemoveId(null)}
        onConfirm={() => {
          const id = removeId;
          setRemoveId(null);
          if (id) client.removeItem(id).catch(() => showNotice(t('space.errRemove')));
        }}
      />
    </div>
  );
}
