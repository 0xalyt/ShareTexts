/**
 * MessageCard — one transfer bubble in the chat stream: text, image, video,
 * file/audio cards plus the per-card status footer, progress readouts, and
 * the full-screen image viewer.
 *
 * The card owns nothing about the transport: it renders `ChatMessage` state
 * and calls back into SessionContext for retry/cancel/send actions.
 */
import { EASE } from '../lib/motion/tokens';
import React, { useState, useRef, useEffect, useMemo, useId } from 'react';
import { createPortal } from 'react-dom';
import { m } from 'motion/react';
import { useFocusTrap } from '../lib/useFocusTrap';
import { useSession } from '../lib/SessionContext';
import { formatSpeed, formatEta, transferSpeedLegs, combinedTransferSpeed } from '../lib/speedEngine';
import { renderRichText } from '../lib/richText';
import { messageState, isFailed, ITEM_STATE_LABEL, type ItemState } from '../lib/itemState';
import { MessageActions } from './MessageActions';
import { SwipeableRow, type SwipeAction } from './chat/SwipeableRow';
import { useLongPress } from './chat/useLongPress';
import { MessageEditor } from './MessageEditor';
import { CodeBubble } from './CodeBubble';
import { detectCode } from '../lib/codeDetect';
type DictKey = Parameters<ReturnType<typeof useI18n>['t']>[0];
// lucide icons under the local names this file already uses (all icons are
// lucide since Phase 3; the shared app default supplies strokeWidth 1.5).
import {
  X as X, Copy, Check, CheckCheck, Clock, Download,
  Image as ImageIcon, Play, Pause, RefreshCw,
  CircleAlert as AlertCircle, ChevronDown, ChevronUp,
  Share2, ShieldCheck, Terminal, ZoomIn, Ellipsis,
  Link as Link2, Bookmark, ArrowUpRight, Reply, Trash2,
} from 'lucide-react';
import { hapticTick } from '../lib/haptics';
import { EmojiReaction } from './spaceui/EmojiReaction';
import { Emoji } from './Emoji';
import { REACTIONS } from '../lib/emoji';
import { AnnotatedHint } from './AnnotatedHint';
import { TransferStamp } from './TransferStamp';
import { DraggableImage } from './DraggableImage';
import { cn, formatBytes, sanitizeFilename } from '../lib/utils';
import { useI18n } from '../lib/i18n';
import { fmtTime } from '../lib/format';
import type { I18nApi } from '../lib/i18n';
import { ChatMessage, Attachment } from '../types';
import { partialFileDelivery } from '../lib/recipientState';
import { looksLikeStructuredText, maxLineLength, sliceAtGraphemeBoundary, hasStrongRtl } from '../lib/textFidelity';
import { fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview';
import { pureLinkUrl } from '../lib/linkUrl';
export { pureLinkUrl };
import { useSavedItems } from '../lib/savedItems';
import { savedOriginKey, saveMessageItem, removeItem, SavedStoreError, type SavedErrorCode } from '../lib/savedStore';
import { blobForTrackedObjectUrl } from '../lib/objectUrlBlobs';
import { isInteractiveDragTarget, startFileDragOut, startTextDragOut } from '../lib/dragOut';

const LARGE_TEXT_THRESHOLD = 8000; // chars
const LARGE_TEXT_PREVIEW = 1400;

type FileSharePlan = {
  /** Backing bytes already held by this page — share can be invoked synchronously. */
  file: File | null;
  /** navigator.canShare({ files }) is the only supported-file signal that does
   *  not consume transient activation. When it says no, the share sheet is not
   *  offered at all; the download action stays primary. */
  shareable: boolean;
};

/** Build everything Web Share can know before the tap. The registered Blob is
 *  a reference to the same bytes backing the object URL, so wrapping it in a
 *  File here does not read or copy the attachment. If the bytes are not in the
 *  registry, a zero-byte File with the same name/type is still enough for the
 *  canShare type gate; the real bytes are then the only possible async work. */
function planFileShare(url: string | undefined, name: string, mimeType: string | undefined): FileSharePlan {
  if (!url || typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return { file: null, shareable: false };
  }
  const backingBlob = blobForTrackedObjectUrl(url);
  const type = mimeType || backingBlob?.type || 'application/octet-stream';
  try {
    const probe = backingBlob
      ? new File([backingBlob], name, { type })
      : new File([], name, { type });
    return {
      file: backingBlob ? probe : null,
      shareable: navigator.canShare({ files: [probe] }),
    };
  } catch {
    return { file: null, shareable: false };
  }
}

/** The best-effort async rescue is allowed only when activation is explicitly
 *  observable and still live. If the UserActivation API is absent, the honest
 *  fallback is the download the attachment already offers. */
function transientActivationLive(): boolean {
  if (typeof navigator === 'undefined') return false;
  const activation = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation;
  return activation?.isActive === true;
}

/**
 * Prepare an image blob for clipboard byte-copy. Chromium's ClipboardItem
 * accepts only 'image/png', so PNG passes through untouched and other raster
 * formats (JPEG/WebP/GIF) are re-encoded via canvas. Non-raster images
 * (e.g. SVG) return null — callers fall back to copying the filename.
 */
async function toPngClipboardBlob(blob: Blob): Promise<Blob | null> {
  const mime = (blob.type || '').toLowerCase();
  // Only images (an empty type means the WebRTC-received blob was created
  // without one — still decodable, so let the canvas path handle it).
  if (mime && !mime.startsWith('image/')) return null;
  if (mime === 'image/svg+xml') return null;
  if (mime === 'image/png') return blob;
  try {
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bmp.close(); return null; }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return await new Promise<Blob | null>(res => canvas.toBlob(b => res(b), 'image/png'));
  } catch { return null; }
}

// Times go through format.ts with the APP's active language (B16) — see
// lib/format.ts; the meta strip carries data-testid="msg-time" for the gate.



/**
 * Selection ring for selection mode: a separate flex item, never over text.
 * Filled when selected. Tap target is
 * the whole bubble wrapper (handled in the render paths via onPointerDown).
 */
function SelectionRing({ selected }: { selected: boolean }) {
  return (
    <m.span
      aria-hidden="true"
      data-testid="message-selection-marker"
      initial={false}
      animate={{ scale: selected ? 1 : 0.85, opacity: 1 }}
      transition={{ duration: 0.2, ease: EASE.out }}
      className={cn(
        'self-center w-[22px] h-[22px] rounded-full border-2 flex items-center justify-center shrink-0 pointer-events-none',
        selected
          ? 'bg-ember border-ember'
          : 'bg-transparent border-apple-ink-muted dark:border-white/45'
      )}
    >
      {selected && (
        <m.span
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.2, ease: EASE.out }}
        >
          <Check className="w-3 h-3 text-white" strokeWidth={3.2} />
        </m.span>
      )}
    </m.span>
  );
}

/** Emoji reactions — the room's chips carry the state; Rare UI's
 *  EmojiReaction (real source, vendored at spaceui/EmojiReaction.tsx) is the
 *  picker. Chips hang under the bubble: the number is how many OTHER devices
 *  in the room picked that emoji, and a chip gains a stronger neutral edge when it is ours.
 *  One tap adds, the same tap removes. The picker is a native Unicode
 *  bar — press to open, slide onto an emoji, hold to stream more — opening
 *  above the bubble on the bubble's own side (inside the column, so the
 *  attachment card's clipped bubble can never eat it). */
// The room's six reactions, from the shared source (src/lib/emoji.ts)
// so the picker, the burst and these chips can never drift apart. `char` is
// the native fallback / the key the room's reaction state uses.
const REACTION_CHOICES: Array<{ name: string; char: string }> =
  REACTIONS.map((r) => ({ name: r.id, char: r.char }));
const CHAR_BY_NAME: Record<string, string> = Object.fromEntries(
  REACTION_CHOICES.map(({ name, char }) => [name, char]),
);

const ReactionBar: React.FC<{ msg: ChatMessage; disabled?: boolean }> = ({ msg, disabled = false }) => {
  const { t } = useI18n();
  const { reactToMessage } = useSession();
  // Roving tabindex: chips are tab stops only while their row is the
  // thread's active stop (or no context — Saved view — where they stay
  // natively tabbable).
  const innerTab = useRowInnerTabIndex();
  const entries = Object.entries(msg.reactions ?? {}) as Array<[string, { count: number; mine: boolean }]>;
  const pick = (emoji: string) => {
    reactToMessage(msg.id, emoji);
    hapticTick();
  };
  if (disabled && entries.length === 0) return null;
  return (
    <div className={cn(
      'st-message-reactions flex items-center gap-1 flex-wrap',
      // A reaction-free message needs no footer row. Keep its accessible
      // picker beside the bubble, in its adjacent gutter, rather than
      // reserving 46px below a trigger that is invisible until hover.
      entries.length === 0
        ? cn('absolute top-0 h-11 justify-center', isMeSide(msg) ? 'right-full mr-1' : 'left-full ml-1')
        : 'relative mt-1.5',
    )}>
      {entries.map(([emoji, r]) => (
        <m.button
          key={emoji}
          type="button"
          initial={false}
          disabled={disabled}
          tabIndex={innerTab}
          onPointerDown={(e) => { if (!e.pointerType) return; e.preventDefault(); if (!disabled) pick(emoji); }}
          onClick={(e) => { if (e.detail === 0 && !disabled) pick(emoji); }}
          aria-pressed={r.mine}
          aria-label={r.mine ? t('msg.removeReaction', { emoji }) : t('msg.reactWith', { emoji })}
          title={r.mine ? t('msg.removeReaction', { emoji }) : t('msg.reactWith', { emoji })}
          data-testid={`reaction-chip-${emoji}`}
          className="group/chip flex items-center justify-center min-h-11 min-w-11 px-0.5 transition-motion active:scale-[0.97]"
        >
          {/* The hit box is 44px; the VISIBLE pill stays 26px inside it. The
              touch contract and the visual weight are both satisfied — a
              44px pill would out-shout the message it is attached to. */}
          <span
            className={cn(
              'flex items-center gap-1 h-[26px] pl-1.5 pr-2 rounded-full border text-[12px] font-medium select-none transition-colors',
              r.mine
                ? 'bg-interaction border-focus/50 text-apple-ink'
                : 'bg-black/[0.035] border-black/[0.08] text-apple-ink-muted dark:bg-white/[0.07] dark:border-white/10 group-hover/chip:border-black/20 dark:group-hover/chip:border-white/25'
            )}
          >
            <span className="text-[13px] leading-none"><Emoji char={emoji} size={20} /></span>
            {r.count > 0 && <span className="tnum">{r.count}</span>}
          </span>
        </m.button>
      ))}
      {/* The picker's trigger is a convenience, not part of the message: on a
          pointer device it fades in with the row instead of floating a pale
          circle under every bubble. Touch uses the bubble's long-press menu. */}
      {!disabled && (
        <span className="message-reaction-trigger transition-opacity flex items-center gap-1">
          {/* Zero-dive reply, the Telegram lesson: the second most frequent
              message action should not wait inside a menu. Pointer hover
              reveals it beside the bubble in the same gutter as the reaction
              picker; touch keeps the long-press menu (a hold already reacts
              there), and keyboard reaches it as a stop of the active row,
              exactly like the picker it sits next to. Same surface grammar
              as the EmojiReaction trigger it accompanies. Below 520px the
              gutter cannot honestly hold two 44px controls beside a bubble —
              the second one pushed the reaction trigger off the viewport edge
              — and narrow screens already carry reply in the long-press and
              right-click menus, so the zero-dive button yields there instead
              of overflowing. */}
          <button
            type="button"
            tabIndex={innerTab}
            aria-label={t('msg.reply')}
            title={t('msg.reply')}
            data-testid="quick-reply"
            onClick={() => {
              hapticTick();
              window.dispatchEvent(new CustomEvent('sharetexts:reply-message', {
                detail: { id: msg.id, preview: (msg.text || msg.attachment?.name || '').replace(/\s+/g, ' ').trim().slice(0, 140) },
              }));
            }}
            className="hidden min-[520px]:grid size-11 place-items-center rounded-full bg-apple-parchment text-apple-ink-muted transition-colors hover:text-apple-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/60 dark:bg-apple-tile-2 dark:text-white/65 dark:hover:text-white/85"
          >
            <Reply className="size-5" aria-hidden />
          </button>
          <EmojiReaction
            size="md"
            align={isMeSide(msg) ? 'right' : 'left'}
            triggerLabel={t('msg.react')}
            triggerTabIndex={innerTab}
            optionLabel={(name) => t('msg.reactWith', { emoji: CHAR_BY_NAME[name] ?? name })}
            onReact={(name) => {
              const char = CHAR_BY_NAME[name];
              if (char) pick(char);
            }}
            className="-ml-1"
          />
        </span>
      )}
    </div>
  );
};

/** Which side the palette hangs from — our own bubbles sit right, so the
 *  palette anchors right; the partner's anchor left, like their bubble. */
const isMeSide = (msg: ChatMessage) => msg.sender === 'me';

/** Human short format from a MIME type, for the "Original · …" metadata chip. */
function shortFormat(mime?: string): string {
  const map: Record<string, string> = {
    'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP', 'image/gif': 'GIF',
    'image/heic': 'HEIC', 'image/heif': 'HEIF', 'image/avif': 'AVIF', 'image/svg+xml': 'SVG',
    'video/mp4': 'MP4', 'video/quicktime': 'MOV', 'video/webm': 'WebM',
    'audio/mpeg': 'MP3', 'audio/mp4': 'M4A', 'audio/wav': 'WAV', 'audio/ogg': 'OGG',
  };
  if (!mime) return '';
  const base = mime.split(';')[0].trim();
  if (map[base]) return map[base];
  const m = base.match(/^\w+\/(.+)$/);
  return m ? m[1].toUpperCase() : base.toUpperCase();
}

/** In-flight byte progress, falling back to a percent when size is unknown. */
function byteProgress(a: Attachment, t: I18nApi['t']): string {
  const progress = Number.isFinite(a.progress) ? Math.max(0, Math.min(1, a.progress!)) : 0;
  return a.size
    ? t('transfer.bytesOf', { received: formatBytes(Math.floor(a.size * progress)), total: formatBytes(a.size) })
    : `${Math.round(progress * 100)}%`;
}

/**
 * The single status readout for a non-complete transfer — one owner for the
 * wording that previously lived twice (the card footer row and the media
 * placeholder), so the two surfaces can never disagree:
 *   failed → why it failed (resend/checksum/generic)
 *   preparing → "Preparing…"
 *   restoring → "Restoring file… NN%" (restores after a reload)
 *   cancelled → "Cancelled"
 *   interrupted → the peer dropped mid-transfer
 *   resuming / sending / receiving → "… 1.2 MB of 4.1 MB"
 */
/** Compact honest elapsed time: 14 s, 3 m 20 s — no locale burden. */
function formatElapsed(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function transferStatusText(a: Attachment, isMe: boolean, t: I18nApi['t'], peerName?: string, synced?: boolean): string {
  const partial = isMe ? partialFileDelivery(a.recipients) : undefined;
  if (partial) return t('xfer.sentSome', { sent: String(partial.sent), total: String(partial.total) });
  if ((a.status === 'sending' || a.status === 'receiving') && peerName) {
    return `${t(isMe ? 'xfer.to' : 'xfer.from', { name: peerName })} · ${byteProgress(a, t)}`;
  }
  switch (a.status) {
    case 'failed':
      if (isMe && (a.note === 'source-unavailable' || a.recipients?.some(r => r.state === 'failed' && r.error === 'source-unavailable'))) {
        return t('status.failed.source');
      }
      return a.note === 'resend-unavailable'
        ? t('status.failed.resend')
        : a.note === 'checksum-mismatch'
          ? t('status.failed.checksum')
          : a.note === 'resend-no-answer'
            ? t('status.failed.noAnswer')
            : a.note === 'resend-unreachable'
              ? t('status.failed.unreachable')
              : t('status.failed.generic');
    case 'preparing': return t('status.preparing');
    case 'waiting': {
      const waitingRows = a.recipients?.filter(r => r.state === 'waiting') ?? [];
      const recipientReason = waitingRows.some(r => r.waitingReason === 'answer') ? 'answer'
        : waitingRows.length > 0 && waitingRows.every(r => r.waitingReason === 'queue') ? 'queue'
          : undefined;
      const reason = recipientReason ?? a.waitingReason;
      if (reason === 'answer') {
        return isMe
          ? peerName ? t('status.waiting.answer.sender', { name: peerName }) : t('status.waiting.answer.senderUnknown')
          : t('status.waiting.answer.receiver');
      }
      if (reason === 'queue') return t('status.waiting.queue');
      return t('status.waiting');
    }
    case 'requesting': return t('status.requesting');
    // A synced placeholder at rest is not "restoring" anything — nothing is
    // in flight until somebody asks. The calm truth is where the bytes are
    // not; the Retrieve action beside it says how they get here.
    case 'restoring': return synced && !a.progress ? t('status.notOnDevice') : t('status.restoring', { pct: a.progress ? ` ${Math.round(a.progress * 100)}%` : '' });
    case 'cancelled':
      if (a.note === 'offer-expired' || a.recipients?.some(r => r.error === 'offer-expired')) {
        return t(isMe ? 'status.offerExpired.sender' : 'status.offerExpired.receiver');
      }
      if (a.note === 'offer-declined' || a.recipients?.some(r => r.error === 'offer-declined')) return t('status.offerDeclined');
      return t('status.cancelled');
    case 'paused': return `${t('status.paused')} · ${byteProgress(a, t)}`;
    case 'interrupted': return t('status.interrupted');
    case 'resuming': return t('status.resuming', { progress: byteProgress(a, t) });
    case 'sending': return t('status.sending', { progress: byteProgress(a, t) });
    case 'receiving': return t('status.receiving', { progress: byteProgress(a, t) });
    default: return isMe ? t('status.sendingShort') : t('status.receivingShort');
  }
}

/** Visual tone per in-flight status, for the placeholder + footer surfaces. */
const STATUS_TONE: Record<string, string> = {
  failed: 'text-status-danger',
  cancelled: 'text-apple-ink-muted',
  interrupted: 'text-apple-ink-muted',
  preparing: 'text-apple-ink-muted motion-safe:animate-pulse',
  waiting: 'text-apple-ink-muted motion-safe:animate-pulse',
  // 'restoring' at rest is a placeholder, not an operation — no pulse, or the
  // card would claim work that does not exist. The pulse belongs to states
  // where something is genuinely in flight.
  restoring: 'text-apple-ink-muted',
  requesting: 'text-apple-ink-muted motion-safe:animate-pulse',
  resuming: 'text-apple-blue',
  sending: 'text-apple-ink-muted',
  receiving: 'text-apple-ink-muted',
};

/**
 * Delivery state for MY messages — a true receipt, never guessed:
 *   Sent      — the packet left this device
 *   Delivered — the OTHER device confirmed arrival (encrypted ack)
 *   Seen      — the OTHER device's room is open with it on screen (read ack)
 */
function DeliveryTick({ state, onBlue }: { state: ItemState; onBlue: boolean }) {
  const { t } = useI18n();
  const label = t(ITEM_STATE_LABEL[state] as DictKey);
  if (state === 'seen') {
    return (
      <span data-testid="msg-state" data-state="seen" className="flex items-center gap-1 text-apple-blue">
        <span className="flex">
          <CheckCheck className="w-3.5 h-3.5" />
        </span>
        {/* The tick carries the state in colour; the word stays quiet ink.
            A 12px label in full signal-green beside 16px message text made
            the receipt shout louder than the thing it confirms. */}
        <span className="font-medium text-apple-ink-muted dark:text-white/65">{label}</span>
      </span>
    );
  }
  if (state === 'delivered') {
    return (
      <span data-testid="msg-state" data-state="delivered" className="flex items-center gap-1 text-status-success-ink dark:text-status-success-ink-dark">
        <span className="flex">
          <CheckCheck className="w-3.5 h-3.5" />
        </span>
        <span className="font-medium text-apple-ink-muted dark:text-white/65">{label}</span>
      </span>
    );
  }
  if (state === 'queued' || state === 'sending') {
    return (
      <span data-testid="msg-state" data-state={state} className="flex items-center gap-1 text-apple-ink-muted dark:text-white/65">
        <span className="flex">
          <Clock className="w-3.5 h-3.5" />
        </span>
        <span className="font-medium">{label}</span>
      </span>
    );
  }
  return (
    <span data-testid="msg-state" data-state={state} className="flex items-center gap-1 text-apple-ink-muted dark:text-white/65">
      <span className="flex">
        {state === 'failed' || state === 'expired' ? <AlertCircle className="w-3.5 h-3.5" /> : state === 'paused' ? <Pause className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
      </span>
      <span className="font-medium">{label}</span>
    </span>
  );
}

/**
 * Inner-control tab stops follow the row's roving position: the row that
 * holds the thread's one tab stop keeps its buttons and media in the order;
 * every other row's controls are reached by arrowing to that row first (or
 * by pressing Enter on it — the action menu covers copy, save, share,
 * react, select and delete). Pointer behaviour is untouched: a click still
 * lands on the control directly, and the focus it carries marks the row
 * active through the row's own focus handler.
 */
export const MessageRowTabContext = React.createContext<number | undefined>(undefined);

/** tabIndex for a control inside a message row: real in the active row,
 *  −1 everywhere else. */
export function useRowInnerTabIndex(): number | undefined {
  return React.useContext(MessageRowTabContext);
}

export interface MessageCardProps {
  msg: ChatMessage;
  isLatest?: boolean;
  isGroupStart?: boolean;
  isGroupEnd?: boolean;
  /** Selection mode (bencho selection list) — owned by ChatView. */
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  /** Long-press enters selection mode with THIS message pre-selected. */
  onLongPressStart?: (messageId: string) => void;
  /** DESIGN §19: device name and time appear only when the sender changes or
   *  after five minutes of silence — never inside every bubble. Computed by
   *  ChatView, which is the only place that can see the neighbours. */
  showMeta?: boolean;
  /** DESIGN §19: the delivery state word belongs to the most recent own
   *  message only. Older ones speak only when something is wrong. */
  showStateWord?: boolean;
  receipt?: React.ReactNode;
  /** Roving tabindex (owned by ChatView): 0 on the one row the thread keeps
   *  in the tab order, −1 on every other row. */
  rovingTabIndex?: number;
  /** ArrowUp/ArrowDown on the row ask the thread to move the stop. */
  onRovingNavigate?: (delta: -1 | 1 | 'home' | 'end') => void;
  /** Focus anywhere in the row marks it as the thread's tab stop. */
  onRovingFocus?: () => void;
}

export const MessageCard: React.FC<MessageCardProps> = ({ msg, isLatest = false, isGroupStart = true, isGroupEnd = true, selectMode = false, selected = false, onToggleSelect, onLongPressStart, showMeta = true, showStateWord = true, receipt, rovingTabIndex = 0, onRovingNavigate, onRovingFocus }) => {
  const { t, lang } = useI18n();
  const savesPhotos = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const { retryTransfer, retryText, cancelTransfer, cancelRecipient, pauseTransfer, resumeTransferById, session, peers, reactToMessage, editMessage, deleteLocalMessage, activeDeviceId } = useSession();
  const isMe = msg.sender === 'me';
  const showDelivery = isMe && (showStateWord || isFailed(messageState(msg, activeDeviceId)));
  const a = msg.attachment;
  const targetIds = msg.recipientParticipantIds ?? a?.recipients?.map(recipient => recipient.recipientId);
  const peerName = isMe
    ? targetIds?.length === 1 ? peers.find(peer => peer.id === targetIds[0])?.name : !targetIds ? session.partnerName : null
    : msg.senderDeviceName || peers.find(peer => peer.id === msg.senderParticipantId)?.name || (!msg.senderParticipantId ? session.partnerName : null);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const suppressImageClickRef = useRef(false);
  const viewerTrap = useFocusTrap(viewerOpen, () => setViewerOpen(false));
  // Decoded dimensions of the ORIGINAL image bytes (proves nothing was
  // resized) and a decode-failure flag: a received "image" that the browser
  // can't decode (HEIC/HEIF on Chrome, damaged file, …) degrades to the file
  // row with Save promoted — the original is never stranded behind a dead
  // preview box.
  const [imgMeta, setImgMeta] = useState<{ w: number; h: number } | null>(null);
  const [decodeFailed, setDecodeFailed] = useState(false);
  // Text fidelity: the text is transferred byte-for-byte (AES-GCM over UTF-8,
  // no server rewrite). The choices here are DISPLAY-only — nothing ever
  // rewrites msg.text:
  //   - structured content (code, aligned tables) renders monospace with
  //     horizontal scroll so columns keep their shape
  //   - RTL gets a dir hint; CSS bidi (plaintext) handles alignment
  //   - the >8k-char preview cuts at a grapheme boundary, never mid-emoji
  const isStructured = useMemo(() => looksLikeStructuredText(msg.text), [msg.text]);
  const codeDetection = useMemo(() => detectCode(msg.text), [msg.text]);
  const isWide = useMemo(() => maxLineLength(msg.text) > 80, [msg.text]);
  const isRtl = useMemo(() => hasStrongRtl(msg.text), [msg.text]);
  const isLargeText = msg.text.length > LARGE_TEXT_THRESHOLD;
  const preview = isLargeText && !expanded ? sliceAtGraphemeBoundary(msg.text, LARGE_TEXT_PREVIEW) : msg.text;
  // Paste a URL → LINK: a bare link gets a tappable card, not a text bubble.
  const linkUrl = useMemo(() => pureLinkUrl(msg.text), [msg.text]);
  // Web Share preparation is render-time work, not click-time work: the tap
  // must be able to spend its transient activation on navigator.share itself.
  const fileSharePlan = useMemo(
    () => planFileShare(a?.url, a?.name ?? '', a?.mimeType),
    [a?.url, a?.name, a?.mimeType],
  );
  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  // Copy on a received image puts the actual image bytes on the clipboard so
  // pasting into a chat or document works. If byte-copy isn't supported, fall
  // back to the filename — never the raw blob: URL, which is dead outside this page.
  // A text-like file's most useful copy is its CONTENT — the shared notes,
  // the config, the log — not its filename. Text-like means a text/* mime
  // or one of the plain-text extensions, small enough that the clipboard
  // is a reasonable place for it (same order as a large paste).
  const TEXT_COPY_MAX_BYTES = 2 * 1024 * 1024;
  const isTextLike = (a: Attachment) =>
    a.type === 'file' && (a.size ?? 0) <= TEXT_COPY_MAX_BYTES
    && (((a.mimeType ?? '').startsWith('text/')) || /\.(txt|md|markdown|csv|tsv|json|log|xml|yaml|yml|ini|cfg|sh|py|js|ts|jsx|tsx|html|css|sql|c|h|cpp|java|go|rs|rb|php|swift|kt)$/i.test(a.name ?? ''));
  const copyAttachment = async (a: Attachment) => {
    if (isTextLike(a)) {
      try {
        const text = await (await fetch(a.url!)).text();
        await navigator.clipboard.writeText(text);
        setCopied(true);
        announce(t('action.copied'));
        setTimeout(() => setCopied(false), 2000);
        return;
      } catch {
        // Unreadable bytes — fall through to the byte/name paths.
      }
    }
    try {
      const blob = await (await fetch(a.url!)).blob();
      // Chromium's ClipboardItem only accepts 'image/png' — hand it PNG
      // directly and convert other raster formats (JPEG/WebP/GIF) via canvas,
      // so Copy works for every received photo, not just PNGs.
      const png = await toPngClipboardBlob(blob);
      const ClipboardItemCtor = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (png && ClipboardItemCtor && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': png })]);
        setCopied(true);
        announce(t('action.copied'));
        setTimeout(() => setCopied(false), 2000);
        return;
      }
    } catch {
      // Byte copy unavailable — fall through to the filename.
    }
    await handleCopy(a.name);
  };
  const announce = (text: string) => {
    window.dispatchEvent(new CustomEvent('sharetexts:announce', { detail: text }));
  };
  const handleDownload = (url: string, filename: string) => {
    const safeName = sanitizeFilename(filename);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName;
    document.body.appendChild(link);
    setSaved(true);
    announce(t('action.saved'));
    setTimeout(() => setSaved(false), 2000);
    link.click();
    document.body.removeChild(link);
  };
  const [shared, setShared] = useState(false);
  // Selection mode still exists, but it is no longer what a long-press means:
  // it moved into the action menu as one row. A tap on one of the bubble's own
  // buttons (Copy/Retry/…) stays a button press, never a selection toggle.
  // Tapbacks (§19): a 500 ms hold opens the reaction strip and the action
  // menu; it no longer arms selection mode. Selection is one row inside the
  // menu now — a hold should react, not start a destructive multi-select.
  const [actionsOpen, setActionsOpen] = useState(false);
  const [editingText, setEditingText] = useState(false);
  // ArrowUp in an empty composer asks the newest own message to open its
  // editor — the chat pattern fingers already know. The event carries the
  // message id; only the matching bubble answers.
  useEffect(() => {
    const onExternalEdit = (e: Event) => {
      if ((e as CustomEvent<string>).detail === msg.id) setEditingText(true);
    };
    window.addEventListener('sharetexts:edit-message', onExternalEdit);
    return () => window.removeEventListener('sharetexts:edit-message', onExternalEdit);
  }, [msg.id]);
  const [actionsAnchor, setActionsAnchor] = useState<{ x: number; y: number } | null>(null);
  const [actionsSubject, setActionsSubject] = useState<{ top: number; bottom: number; left: number; right: number } | null>(null);
  const rowElRef = useRef<HTMLElement | null>(null);
  const openActions = (e?: { clientX: number; clientY: number }) => {
    if (selectMode) return;
    setActionsAnchor(e ? { x: e.clientX, y: e.clientY } : null);
    // The bubble's vertical extent — the action surface must never cover it.
    // Measured here, once, against the live layout rather than guessed from
    // the press point: the zero-dive control sits close enough above the
    // bubble that a surface hanging from the press intrudes within pixels.
    const bubble = rowElRef.current?.querySelector('[data-reaction-anchor]');
    const r = bubble?.getBoundingClientRect();
    setActionsSubject(r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null);
    setActionsOpen(true);
    // Android only; iOS Safari has no vibrate, and nothing pretends it does.
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  };
  // Inner controls ride the row's roving position: real tab stops in the
  // active row, −1 everywhere else (the row's Enter menu covers the actions).
  // Selection mode keeps the natural order it always had — its rows are not
  // focusable at all, so there is no roving position to follow.
  const innerTab = !selectMode && rovingTabIndex !== 0 ? -1 : undefined;
  const rowKeyboard = selectMode ? {} : {
    tabIndex: rovingTabIndex,
    // Focus bubbles up from any inner control, so a pointer click into an
    // inactive row also moves the thread's tab stop onto this row — the
    // control the clicker is now sitting on is never stranded at −1.
    onFocus: () => onRovingFocus?.(),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End') {
        if (!onRovingNavigate) return;
        e.preventDefault();
        onRovingNavigate(e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : e.key === 'Home' ? 'home' : 'end');
        return;
      }
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      openActions({ clientX: isMe ? r.right - 16 : r.left + 16, clientY: r.top + r.height / 2 });
    },
  };
  // The row's accessible name: who and when (plus the file's name for a
  // transfer), ending with what Enter does — so a screen reader announces a
  // message instead of a row-shaped hole. Comma composition is the house
  // pattern (the device tabs build theirs the same way).
  const rowA11yLabel = `${t('chat.messageFrom', {
    name: isMe ? t('chat.you') : peerName ?? t('chat.otherDevice'),
  })}${a ? `, ${a.name}` : ''}, ${fmtTime(lang, msg.timestamp)}. ${t('msg.enterForActions')}`;
  const longPress = useLongPress(selectMode ? undefined : () => openActions(), msg.id);
  const handleBubbleTap = (e: React.MouseEvent) => {
    if (!selectMode) return;
    if ((e.target as HTMLElement).closest('button')) return;
    onToggleSelect?.();
  };
  // Native file share has one hard constraint: navigator.share must be called
  // while the tap's transient activation is still alive. The common path below
  // has zero awaits before that call — the object-URL registry already knows
  // the backing bytes. The fetch path is only a best-effort rescue for an
  // unregistered blob URL, and it degrades to the download that is already the
  // primary fallback instead of pretending the sheet opened.
  const handleShare = async () => {
    if (!a?.url) return;
    const url = a.url;
    const name = a.name;
    const mime = a.mimeType || 'application/octet-stream';
    const downloadInstead = () => handleDownload(url, name);
    const settleShare = async (sharePromise: Promise<void>) => {
      try {
        await sharePromise;
        setShared(true);
        window.setTimeout(() => setShared(false), 2000);
      } catch (e) {
        // AbortError means the sheet was dismissed or no target was available.
        // Neither case is a failed byte transfer, so nothing falls back or
        // claims success. Other rejections leave Download as the honest path.
        if ((e as Error)?.name !== 'AbortError') downloadInstead();
      }
    };

    if (!fileSharePlan.shareable) {
      // A blob: URL only works in this browser. Never hand it to another app
      // as though it were a public download link.
      downloadInstead();
      return;
    }

    if (fileSharePlan.file) {
      try {
        // Evaluation order matters here: navigator.share is invoked before
        // the first await in the click handler, inside the activation window.
        const sharePromise = navigator.share({ files: [fileSharePlan.file], title: name });
        await settleShare(sharePromise);
      } catch {
        downloadInstead();
      }
      return;
    }

    try {
      // Last resort for a blob URL this build did not create (for example a
      // fixture or an object URL handed in by a future caller). Local blob
      // fetches are normally sub-second, but there is no platform guarantee:
      // do not even start one unless activation is explicitly live, and
      // re-check both the file gate and the activation state before calling.
      if (!transientActivationLive()) {
        downloadInstead();
        return;
      }
      const blob = await (await fetch(url)).blob();
      const file = new File([blob], name, { type: mime || blob.type || 'application/octet-stream' });
      if (!navigator.canShare({ files: [file] }) || !transientActivationLive()) {
        downloadInstead();
        return;
      }
      await settleShare(navigator.share({ files: [file], title: name }));
    } catch {
      downloadInstead();
    }
  };
  // Text-only message — a clean bubble with an in-bubble footer.
  // Psychology: messages from me feel "sent" (blue, right-aligned, tight),
  // messages from partner feel "received" (white, left-aligned, warm).
  // Grouping reduces visual noise: consecutive same-sender messages cluster
  // Swipe actions (touch rows): the SAME handlers the overflow menu dispatches.
  // Gesture position never equals business state — the revealed buttons are
  // plain buttons whose taps are the confirmation. Text rows offer Copy on the
  // start side; transfer rows offer Download when the bytes are actually in
  // hand (no url, no false promise). Delete is always the end side.
  const swipeStart: SwipeAction | undefined = !a
    ? { icon: <Copy size={18} />, label: t('action.copy'), onAction: () => { void handleCopy(msg.text); }, testId: 'swipe-copy' }
    : a.url
      ? { icon: <Download size={18} />, label: t('action.download'), onAction: () => handleDownload(a.url as string, a.name), testId: 'swipe-save' }
      : undefined;
  // Deleting is invisible once the row unmounts — a row-local live region
  // dies with it. The room owns a persistent polite announcer; the event is
  // the bridge. Same announcement whichever surface deletes (swipe, menu).
  const deleteWithAnnouncement = () => {
    deleteLocalMessage(msg.id);
    window.dispatchEvent(new CustomEvent('sharetexts:announce', { detail: t('action.deleted') }));
  };
  const swipeEnd: SwipeAction = {
    icon: <Trash2 size={18} />, label: t('action.delete'), tone: 'destructive',
    onAction: deleteWithAnnouncement, testId: 'swipe-delete',
  };
  // with tighter spacing and softer corners, like a chat thread.
  if (!a) {
    return (
      <MessageRowTabContext.Provider value={innerTab}>
    <SwipeableRow start={swipeStart} end={swipeEnd} enabled={!selectMode}>
      <div
        data-message-row={msg.id}
        data-latest-message={isLatest || undefined}
        role="group"
        aria-label={rowA11yLabel}
        className={cn(
          "group/msg relative flex w-full items-center gap-2 rounded-[10px] focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2",
          // Row-reverse for own messages puts the selection ring OUTSIDE the
          // bubble (right side) while the bubble stays flush right, exactly
          // as the plain justify-end layout renders without a ring.
          isMe ? "flex-row-reverse justify-start" : "justify-start",
          isGroupStart ? "mt-3" : "mt-0.5",
          selectMode && "st-message-selecting px-1"
        )}
        {...longPress}
        {...rowKeyboard}
        onContextMenu={(e) => { e.preventDefault(); openActions(e); }}
        ref={rowElRef as React.RefObject<HTMLDivElement>}
        onClickCapture={selectMode ? undefined : longPress.onClickCapture}
        onClick={selectMode ? handleBubbleTap : undefined}
      >
        <MessageActions
          open={actionsOpen}
          onClose={() => setActionsOpen(false)}
          anchor={actionsAnchor}
          subject={actionsSubject}
          onReact={(emoji) => reactToMessage(msg.id, emoji)}
          onCopy={() => { void handleCopy(msg.text); }}
          onEdit={isMe && !a ? () => setEditingText(true) : undefined}
          onReply={selectMode ? undefined : () => window.dispatchEvent(new CustomEvent('sharetexts:reply-message', {
            detail: { id: msg.id, preview: (msg.text || a?.name || '').replace(/\s+/g, ' ').trim().slice(0, 140) },
          }))}
          onSave={a?.url ? () => handleDownload(a.url as string, a.name) : undefined}
          onShare={typeof navigator !== 'undefined' && typeof navigator.share === 'function'
            ? () => { void navigator.share({ text: msg.text }).catch(() => {}); }
            : undefined}
          onSelect={() => onLongPressStart?.(msg.id)}
          onDelete={deleteWithAnnouncement}
          align={isMe ? 'right' : 'left'}
          canDelete
        />
        {selectMode && <SelectionRing selected={selected} />}
      {/* Reserve 44px for the reaction control and a 4px gap on phones. */}
      <div className={cn("flex flex-col min-w-0", isMe ? "items-end max-w-[82%]" : "items-start max-w-[calc(100%_-_3rem)] sm:max-w-[82%]")}>
        <div data-reaction-anchor className="relative min-w-0 max-w-full">
        <div
          onDragStart={(e) => {
            if (selectMode || !msg.text || isInteractiveDragTarget(e.target)) return;
            startTextDragOut(e, { text: msg.text, url: linkUrl });
          }}
          className={cn(
          // `min-w-0 max-w-full` is load-bearing, not decoration: a bubble is
          // an auto-width box, so a child that refuses to shrink (a 140-char
          // URL, an unbroken word) sets its width from max-content and blows
          // past the 82% column — measured at 1022 px inside a 390 px phone.
          "px-[15px] py-[10px] rounded-[16px] transition-shadow min-w-0 max-w-full",
          selected && "outline-2 outline-focus outline-offset-[-2px]",
          isMe
            /* Sent: a distinct neutral tone; alignment and the corner tail
               reinforce ownership without tinting the whole conversation. */
            ? "bg-message-sent text-apple-ink dark:text-white shadow-sm"
            /* Arrived: the product's raised card, so a received message
               sits ON the canvas instead of being a white box with a line
               drawn around it. */
            : "st-card text-apple-ink dark:text-white",
          isMe && isGroupEnd && "rounded-br-[4px]",
          !isMe && isGroupEnd && "rounded-bl-[4px]",
          isMe && !isGroupEnd && "rounded-br-[14px]",
          !isMe && !isGroupEnd && "rounded-bl-[14px]",
        )}>
          {msg.replyToPreview && !editingText ? (
        // The quote rides the wire with the reply, so it renders even when
        // the original message isn't in this device's history. Plain text,
        // clamped — it quotes, it never re-renders the whole original.
        <div data-testid="reply-quote" className="mb-1.5 border-l-2 border-current opacity-60 pl-2">
          <span className="block text-[12px] italic leading-snug line-clamp-2">{msg.replyToPreview}</span>
        </div>
      ) : null}
      {editingText ? (
            <MessageEditor
              initialText={msg.text}
              onSave={(text) => { editMessage(msg.id, text); setEditingText(false); }}
              onCancel={() => setEditingText(false)}
            />
          ) : linkUrl ? (
            <LinkCard url={linkUrl} onBlue={isMe} />
          ) : codeDetection.isCode ? (
            /* Code is not text-with-a-font: it gets the dark surface, honest
               colors and (when detection is sure) its language's real badge.
               Long code previews collapsed through the same grapheme-safe
               slice — expansion swaps the whole text in place. */
            <div dir="ltr">
              <CodeBubble text={preview} />
              {isLargeText && !expanded && (
                <button
                  tabIndex={innerTab}
                  onClick={() => setExpanded(true)}
                  className="mt-1.5 flex min-h-11 items-center gap-1 text-[14px] font-medium active:opacity-70 text-apple-blue"
                >
                  <ChevronDown className="w-4 h-4" /> {t('msg.showFull')}
                </button>
              )}
              {isLargeText && expanded && (
                <button
                  tabIndex={innerTab}
                  onClick={() => setExpanded(false)}
                  className="mt-1.5 flex min-h-11 items-center gap-1 text-[14px] font-medium active:opacity-70 text-apple-blue"
                >
                  <ChevronUp className="w-4 h-4" /> {t('msg.collapse')}
                </button>
              )}
            </div>
          ) : (
          <div
            dir={isRtl ? 'rtl' : undefined}
            style={{ unicodeBidi: 'plaintext' }}
            className={cn(
              // `anywhere` so one unbroken token (a URL, an id, a word in a
              // language without spaces) breaks instead of pushing the bubble
              // past the reading column. It only fires when there is no other
              // place to break, so ordinary sentences are untouched.
              "text-[16px] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere] st-verbatim",
              isStructured
                ? // Code / table shape: monospace + pre + horizontal scroll.
                  // overflow-x keeps columns aligned instead of wrapping and
                  // mangling the table the user pasted. break-words is OFF here.
                  "font-sans text-[13px] whitespace-pre overflow-x-auto overscroll-x-contain"
                : "break-words",
            )}
          >
            {/* Formatted text renders through an allowlist renderer (no HTML
                path): structured pastes stay literal, everything else gets
                the tiny markdown subset the composer's buttons produce. */}
            {isStructured ? preview : renderRichText(preview)}
            {isLargeText && !expanded && (
              <button
                tabIndex={innerTab}
                onClick={() => setExpanded(true)}
                className="mt-1.5 flex min-h-11 items-center gap-1 text-[14px] font-medium active:opacity-70 text-apple-blue"
              >
                <ChevronDown className="w-4 h-4" /> {t('msg.showFull')}
              </button>
            )}
            {isLargeText && expanded && (
              <button
                tabIndex={innerTab}
                onClick={() => setExpanded(false)}
                className="mt-1.5 flex min-h-11 items-center gap-1 text-[14px] font-medium active:opacity-70 text-apple-blue"
              >
                <ChevronUp className="w-4 h-4" /> {t('msg.collapse')}
              </button>
            )}
          </div>
          )}
          {/* Footer: status line + copy, optically flush with the bubble's
              right content edge. The copy button keeps its 44px hit box but
              its negative margin equals half the box minus the icon, so the
              ICON's right edge lands exactly on the text edge above — the
              old -6px left the icon floating ~7px inside the bubble. Below
              340px the utility icons take a second row instead of squeezing
              the sender's device name into an ellipsis. */}
          <div className="mt-1 flex items-center justify-end gap-1 max-[340px]:flex-wrap sm:gap-1.5">
            {msg.delivery === 'failed' ? (
              <>
                <span className="text-[12px] font-medium flex items-center gap-1 text-status-danger">
                  <AlertCircle className="w-3.5 h-3.5" /> {t('msg.couldNotSend')}
                </span>
                <button
                  tabIndex={innerTab}
                  onClick={() => { void retryText(msg.id); }}
                  className="st-tap flex min-h-11 items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-medium transition-motion active:scale-[0.97] bg-apple-parchment dark:bg-apple-tile-2 text-apple-ink dark:text-white"
                >
                  <RefreshCw className="w-3 h-3" /> {t('action.retry')}
                </button>
                <BookmarkButton msg={msg} />
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 max-[340px]:basis-full text-[12px] font-medium flex items-center gap-x-1 text-apple-ink-muted dark:text-white/65">
                  {isMe ? (
                    // One state word, one bubble: the newest own message carries
                    // the receipt; older ones stay silent unless they failed.
                    showDelivery && (
                      <DeliveryTick state={messageState(msg, activeDeviceId)} onBlue />
                    )
                  ) : msg.source === 'push' ? (
                    <span className="font-medium flex items-center gap-1">
                      <Terminal className="w-3 h-3" /> {t('msg.fromPush')}
                    </span>
                  ) : (
                    /* Attribution beats a bare "Received": the message came
                        from a DEVICE — the name makes the bridge concrete. */
                    <span className="font-medium min-w-0 truncate" title={peerName ? t('msg.fromDevice', { name: peerName }) : undefined}>
                      {/* The name alone identifies the sender on a phone, without
                          sacrificing timestamp space or the adjacent reaction gutter. */}
                      {peerName ? <>
                        <span className="sm:hidden">{peerName}</span>
                        <span className="hidden sm:inline">{t('msg.fromDevice', { name: peerName })}</span>
                      </> : t('msg.received')}
                    </span>
                  )}
                  {showMeta && (
                    <span className="shrink-0 whitespace-nowrap">
                      {(!isMe || showDelivery) && ' • '}<span data-testid="msg-time">{fmtTime(lang, msg.timestamp)}</span>
                      {msg.editedAt ? <> · <span data-testid="message-edited-marker" className="italic">{t('msg.edited')}</span></> : null}
                    </span>
                  )}
                </span>
                <BookmarkButton msg={msg} />
                <button
                  tabIndex={innerTab}
                  onClick={() => handleCopy(msg.text)}
                  aria-label={t('msg.copyMessage')}
                  title={t('msg.copy')}
                  className={cn(
                    "st-message-utility relative flex shrink-0 items-center justify-center min-w-11 min-h-11 -my-[15px] -mr-[15px] rounded-full transition-motion active:scale-[0.97]",
                    copied
                      ? "text-status-success"
                      : "text-apple-ink-muted hover:text-apple-ink dark:hover:text-white hover:bg-apple-divider/60 dark:hover:bg-apple-tile-3"
                  )}
                >
                  {/* Same contract as the attachment Copy button: the word
                      "Copied", not just an icon swap. The compact meta row has
                      no room for a persistent label, so the confirmation
                      floats above the button for its window — absolute, so
                      nothing else in the row moves. */}
                  <span
                    data-testid="text-copy-confirm"
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute -top-7 right-0 whitespace-nowrap rounded-full bg-apple-ink px-2 py-0.5 text-[11px] font-medium text-white shadow-sm transition-motion dark:bg-white dark:text-apple-ink",
                      copied ? "opacity-100 translate-y-0" : "opacity-0 translate-y-1"
                    )}
                  >{t('action.copied')}</span>
                  <span className="sr-only" role="status">{copied ? t('action.copied') : ''}</span>
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </>
            )}
          </div>
        </div>
        <ReactionBar msg={msg} disabled={selectMode} />
        </div>
        {receipt}
        </div>
      </div>
      </SwipeableRow>
      </MessageRowTabContext.Provider>
    );
  }
  // Attachment message — image/video/file card.
  // Defense-in-depth: a received file claiming image/video/audio but carrying
  // an active-content MIME (HTML/SVG/XML/JS) is NEVER rendered inline — it
  // falls through to the file row (icon + name + size + Download). Media
  // elements with blob URLs are already script-safe, but the pass rule is:
  // prefer download over inline for anything that could be active content.
  const unsafePreview = !!a.mimeType && /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)/i.test(a.mimeType);
  // An image whose bytes failed to decode (HEIC on Chrome, truncated file…)
  // is NOT an inline image anymore: it flips to the file row below.
  const isImage = a.type === 'image' && !unsafePreview && !decodeFailed;
  const isVideo = a.type === 'video' && !unsafePreview;
  const complete = a.status === 'complete' && a.url;
  // "Original" proof chip for decoded images — exact pixels, exact format.
  const fmtShort = isImage || a.type === 'image' ? shortFormat(a.mimeType) : '';
  const dimsTxt = imgMeta && a.type === 'image' && !decodeFailed ? `${imgMeta.w} × ${imgMeta.h}` : '';
  // Restored after a reload with no bytes: own sends keep 'complete' (the
  // other device holds the file — "Sent" is truthful), partner files we
  // received become 'restoring' (re-requested from the peer on reconnect).
  const lost = a.status === 'complete' && !a.url;
  // A byteless copy this device can ask for: synced history placeholders and
  // reload-restored partner files. The action is never automatic — the card
  // waits for a person to say the bytes are worth fetching.
  const canRetrieve = a.status === 'restoring' && (!isMe || !!msg.synced);
  const fileRowVisible = a.type === 'file' || a.type === 'audio' || unsafePreview || lost || (a.type === 'image' && decodeFailed);
  // The live byte readout already owns the total in these states.
  const liveTransfer = a.status === 'sending' || a.status === 'receiving' || a.status === 'resuming';
  const sizeInStatus = a.size > 0 && liveTransfer;
  // Media cards render the live status INSIDE the image/video placeholder;
  // the footer must not say it a second time on the same card.
  const mediaPlaceholderVisible = !complete
    && ((a.type === 'image' && !unsafePreview && !decodeFailed && !lost) || (a.type === 'video' && !lost));
  // iOS's Photos target is reached through the prepared Web Share file path.
  // If the real bytes are not already in hand — or canShare says this file
  // cannot go to the sheet — the primary action stays honestly named Download
  // instead of promising Photos and saving a file.
  const saveToPhotos = savesPhotos && isImage && fileSharePlan.shareable && fileSharePlan.file !== null;
  return (
    <MessageRowTabContext.Provider value={innerTab}>
    <SwipeableRow start={swipeStart} end={swipeEnd} enabled={!selectMode}>
    <div
      data-message-row={msg.id}
      data-transfer-message={msg.id}
      data-latest-message={isLatest || undefined}
      role="group"
      aria-label={rowA11yLabel}
      className={cn(
        "group/msg relative flex w-full items-center gap-2 rounded-[10px] focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2",
        isMe ? "flex-row-reverse justify-start" : "justify-start",
        isGroupStart ? "mt-3" : "mt-0.5",
        selectMode && "st-message-selecting px-1"
      )}
      {...longPress}
      {...rowKeyboard}
      onContextMenu={(e) => { e.preventDefault(); openActions(e); }}
      ref={rowElRef as React.RefObject<HTMLDivElement>}
      onClickCapture={selectMode ? undefined : longPress.onClickCapture}
      onClick={selectMode ? handleBubbleTap : undefined}
    >
      <MessageActions
        open={actionsOpen}
        onClose={() => setActionsOpen(false)}
        anchor={actionsAnchor}
        subject={actionsSubject}
        onReact={(emoji) => reactToMessage(msg.id, emoji)}
        onCopy={() => { void copyAttachment(a); }}
        onSave={a.url ? () => handleDownload(a.url as string, a.name) : undefined}
        onShare={fileSharePlan.shareable ? () => { void handleShare(); } : undefined}
        onSelect={() => onLongPressStart?.(msg.id)}
        onDelete={deleteWithAnnouncement}
        align={isMe ? 'right' : 'left'}
        canDelete
      />
      {selectMode && <SelectionRing selected={selected} />}
      <div data-reaction-anchor className={cn(
        "st-file-bubble relative flex flex-col gap-0 max-w-[calc(100%-3rem)] sm:max-w-[65%] w-full transition-shadow",
        selected && "ring-2 ring-focus",
        isMe ? "items-end" : "items-start"
      )}>
        <div className={cn(
          "flex flex-col w-full overflow-hidden rounded-[16px]",
          // Files use the same sent/received tonal hierarchy as text.
          isMe
            ? "bg-message-sent border border-apple-divider dark:border-white/10 shadow-sm"
            : "st-card shadow-[0_1px_3px_rgba(0,0,0,0.06)]",
          isMe && isGroupEnd && "rounded-br-[4px]",
          !isMe && isGroupEnd && "rounded-bl-[4px]",
          isMe && !isGroupEnd && "rounded-br-[14px]",
          !isMe && !isGroupEnd && "rounded-bl-[14px]",
        )}>
          {/* Text caption (if any) — same fidelity rules as text bubbles:
              dir hint for RTL, no grapheme splitting for huge captions. */}
          {msg.text && (
            <div
              dir={hasStrongRtl(msg.text) ? 'rtl' : undefined}
              style={{ unicodeBidi: 'plaintext' }}
              onDragStart={(e) => {
                if (selectMode || isInteractiveDragTarget(e.target)) return;
                e.stopPropagation();
                startTextDragOut(e, { text: msg.text, url: linkUrl });
              }}
              className="px-4 py-3 text-[16px] whitespace-pre-wrap leading-relaxed break-words text-apple-ink dark:text-white st-verbatim"
            >
              {/* A caption that is exactly one URL renders as the same link
                  card ("paste URL → LINK") — on a text-less attachment that
                  means the whole bubble IS the link card. */}
              {linkUrl ? <LinkCard url={linkUrl} onBlue={isMe} /> : msg.text}
            </div>
          )}
          {/* Image — tap to view full quality */}
          {isImage && !lost && (
            <div className={cn("relative w-full overflow-hidden bg-black/5 dark:bg-white/5", msg.text && "border-t border-white/10 dark:border-apple-tile-3/50")}>
              {complete ? (
                <button
                  type="button"
                  tabIndex={innerTab}
                  onClick={() => { if (!selectMode && !suppressImageClickRef.current) setViewerOpen(true); }}
                  // Bytes can finish before the browser has image dimensions.
                  // Keep the transfer's preview slot until onLoad supplies them.
                  className={cn("block w-full cursor-zoom-in group relative", !imgMeta && "aspect-video")}
                  aria-label={t('viewer.open', { name: a.name })}
                  data-testid="image-viewer-open"
                >
                  {/* Rendered from the received original bytes in place
                      (object-contain, never cropped or stretched).
                      Draggable out of the browser: drag it into a folder,
                      chat, or editor — the drop target gets the real file. */}
                  <div>
                    <DraggableImage
                      src={a.url}
                      name={a.name}
                      mimeType={a.mimeType}
                      className="w-full h-auto object-contain max-h-[60vh] block cursor-grab active:cursor-grabbing st-img-edge"
                      onDragStart={() => { suppressImageClickRef.current = true; }}
                      onDragEnd={() => { window.setTimeout(() => { suppressImageClickRef.current = false; }, 0); }}
                      onLoad={(e) => {
                        const el = e.currentTarget;
                        if (el.naturalWidth > 0) setImgMeta({ w: el.naturalWidth, h: el.naturalHeight });
                      }}
                      onError={() => setDecodeFailed(true)}
                    />
                  </div>
                  <span className="absolute bottom-2.5 right-2.5 flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-black/60 text-white text-[12px] font-medium opacity-90 group-hover:opacity-100 transition-opacity pointer-events-none">
                    <ZoomIn className="w-3.5 h-3.5" /> View
                  </span>
                </button>
              ) : isMe && a.url ? (
                /* The sender HAS the bytes — the object is already here, so
                   the card shows it. AirDrop grammar: the thing itself, with
                   the journey quiet at its foot — never a gray stand-in for
                   something we can simply show. The receiver keeps the honest
                   placeholder: their bytes genuinely have not arrived yet. */
                <div className="relative" data-testid="image-inflight-preview">
                  <img src={a.url} alt="" className="w-full h-auto object-contain max-h-[60vh] block" onError={() => setDecodeFailed(true)} />
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-center px-3 pb-2.5 pt-8 bg-gradient-to-t from-black/55 to-transparent pointer-events-none">
                    <span className="text-[12px] font-medium text-white/90">{transferStatusText(a, isMe, t, peerName, msg.synced)}</span>
                  </div>
                </div>
              ) : (
                <div className="w-full aspect-video flex flex-col items-center justify-center text-apple-ink-muted">
                  <InflightRing progress={a.progress}><ImageIcon className="w-8 h-8 opacity-50" /></InflightRing>
                  <ProgressState attachment={a} isMe={isMe} peerName={peerName} synced={msg.synced} />
                </div>
              )}
            </div>
          )}
          {/* Video — plays inline */}
          {isVideo && !lost && (
            <div
              draggable={Boolean(complete && !selectMode)}
              onDragStart={(e) => {
                if (!complete || selectMode || !a.url || isInteractiveDragTarget(e.target)) return;
                startFileDragOut(e, { url: a.url, name: a.name, mimeType: a.mimeType });
              }}
              className="relative w-full aspect-video bg-black/90 flex items-center justify-center overflow-hidden"
            >
              {complete ? (
                <m.video
                  src={a.url}
                  controls
                  tabIndex={innerTab}
                  preload="metadata"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.25, ease: 'easeOut' }}
                  className="w-full h-full object-contain bg-black"
                />
              ) : isMe && a.url ? (
                /* Sender-side, same grammar as the image: the object itself —
                   the video's first frame — with the journey quiet at its
                   foot. The receiver keeps the honest placeholder. */
                <div className="absolute inset-0" data-testid="video-inflight-preview">
                  <video src={a.url} muted playsInline preload="auto" className="w-full h-full object-contain" />
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-center px-3 pb-2.5 pt-8 bg-gradient-to-t from-black/55 to-transparent pointer-events-none">
                    <span className="text-[12px] font-medium text-white/90">{transferStatusText(a, isMe, t, peerName, msg.synced)}</span>
                  </div>
                </div>
              ) : (
                <div className="text-white/70 flex flex-col items-center">
                  <InflightRing progress={a.progress}><Play className="w-10 h-10 opacity-50" /></InflightRing>
                  <ProgressState attachment={a} isMe={isMe} peerName={peerName} synced={msg.synced} />
                </div>
              )}
            </div>
          )}
          {/* File / Audio — plus active-content MIME (HTML/SVG/XML/JS) and
              restored attachments whose bytes died with the page: all render
              as the file row, never a broken or inline preview. */}
          {fileRowVisible && (
            <div
              draggable={Boolean(complete && !selectMode)}
              onDragStart={(e) => {
                if (!complete || selectMode || !a.url || isInteractiveDragTarget(e.target)) return;
                startFileDragOut(e, { url: a.url, name: a.name, mimeType: a.mimeType });
              }}
              className={cn(
                "p-4 flex items-center gap-3.5 bg-apple-parchment/50 dark:bg-black/20",
                complete && !selectMode && "cursor-grab active:cursor-grabbing",
              )}
            >
              <TransferStamp name={a.name} mimeType={a.mimeType} complete={Boolean(complete)} active={a.status === 'sending' || a.status === 'receiving' || a.status === 'resuming' || a.status === 'preparing'} progress={a.progress} />
              <div className="flex flex-col flex-1 truncate min-w-0">
                <span className="text-[16px] font-medium truncate text-apple-ink dark:text-white" title={a.name}>{a.name}</span>
                {!sizeInStatus && <span className="text-[12px] font-medium text-apple-ink-muted">
                  {formatBytes(a.size)}
                  {a.type === 'image' && decodeFailed && (
                    <span className="hidden sm:inline"> · {t('msg.noPreview')}</span>
                  )}
                </span>}
              </div>
            </div>
          )}
          {/* Audio playback — plays once the transfer completes */}
          {a.type === 'audio' && complete && (
            <div className="px-4 pb-4 bg-apple-parchment/50 dark:bg-black/20">
              <audio src={a.url} controls tabIndex={innerTab} className="w-full" preload="metadata" />
            </div>
          )}
          {/* Footer: status info on row 1, actions on row 2 */}
          <div className={cn(
            "px-3 py-2.5 border-t",
            "border-apple-divider/30 dark:border-white/[0.06] bg-apple-canvas/30 dark:bg-black/5",
            // A card whose status lives in the media placeholder and that has
            // no actions yet (mid-restore) renders a bare border band — hide
            // the footer entirely until it has something to say. A retrievable
            // placeholder DOES have something to say: the Retrieve action.
            mediaPlaceholderVisible && a.status !== 'complete' && !canRetrieve && "hidden"
          )}>
            {/* Row 1: status / time — full width, no competing for space */}
            <div className="min-w-0">
              {a.status === 'complete' ? (
                <span className="text-[12px] font-medium flex items-center gap-1 flex-wrap break-words text-apple-ink-muted">
                  {/* File rows already name the size; media previews keep it
                      here. Duration is shown only with both real timestamps. */}
                  {a.startedAt && a.completedAt && a.completedAt > a.startedAt ? (
                    <span className="font-medium flex items-center gap-1 text-status-success-ink dark:text-status-success-ink-dark">
                      <Check className="w-3 h-3" /> {isMe
                        ? t(fileRowVisible ? 'xfer.doneInCompact' : 'xfer.doneIn', { size: formatBytes(a.size), time: formatElapsed(a.completedAt - a.startedAt) })
                        // Keep the real source and elapsed time here; only
                        // media without a file header needs the size again.
                        : peerName
                          ? t(fileRowVisible ? 'xfer.receivedInFromCompact' : 'xfer.receivedInFrom', { size: formatBytes(a.size), name: peerName, time: formatElapsed(a.completedAt - a.startedAt) })
                          : t(fileRowVisible ? 'xfer.receivedInCompact' : 'xfer.receivedIn', { size: formatBytes(a.size), time: formatElapsed(a.completedAt - a.startedAt) })}
                    </span>
                  ) : isMe ? <DeliveryTick state={messageState(msg, activeDeviceId)} onBlue /> : msg.source === 'push' ? (
                    <span className="font-medium flex items-center gap-1"><Terminal className="w-3 h-3" /> {t('msg.fromPush')}</span>
                  ) : <span className="font-medium">{t('xfer.receivedShort')}</span>}
                  {/* "Verified" explains itself in place — the term carries the
                      proof, so the footer never grows a footnote line. */}
                  {a.verified && (
                    <AnnotatedHint
                      className="text-status-success-ink dark:text-status-success-ink-dark font-medium"
                      note={t('msg.verifiedTitle')}
                    >
                      <ShieldCheck className="w-3 h-3 mr-0.5" /> {t('msg.verified')}
                    </AnnotatedHint>
                  )}
                  {/* Original-quality proof: size · exact pixel dimensions ·
                      exact format — read from the bytes that arrived. */}
                  <span className="hidden sm:inline">
                    {!fileRowVisible && !(a.startedAt && a.completedAt && a.completedAt > a.startedAt) && <>{' • '}{formatBytes(a.size)}</>}
                    {dimsTxt ? <span title={t('msg.verifiedTitle')}>{' • '}{dimsTxt}</span> : null}
                    {a.type === 'image' && fmtShort && !decodeFailed ? ` • ${fmtShort}` : ''}
                    {' • '}{fmtTime(lang, msg.timestamp)}
                  </span>
                  {/* Mobile keeps time only — size already sits under the
                      filename above, and the orphaned “• 3 MB” fragment this
                      used to render wrapped onto its own line. */}
                  <span className="sm:hidden">
                    {' • '}{fmtTime(lang, msg.timestamp)}
                  </span>
                </span>
              ) : (
                <span className={cn("text-[12px] font-medium break-words", STATUS_TONE[a.status] || 'text-apple-ink-muted')}>
                  {/* Media cards already show this status inside the image/
                      video placeholder — repeating it in the footer doubled
                      the words ("Restoring file…" twice on one card). */}
                  {!mediaPlaceholderVisible && <span>{transferStatusText(a, isMe, t, peerName, msg.synced)}</span>}
                </span>
              )}
            </div>
            {/* Row 2: action buttons — separate row, never fights with text */}
            <div className="flex items-center gap-1 sm:gap-1.5 mt-2 flex-wrap">
              {canRetrieve && (
                // The one action a byteless placeholder offers. The tap is
                // the consent — nothing fetches these bytes on its own — and
                // the same tap answers the incoming offer in advance, so the
                // file simply arrives instead of asking a second question.
                <ActionButton
                  icon={<Download />}
                  label={t('action.retrieve')}
                  onClick={() => { void retryTransfer(msg.id); }}
                  primary
                  onBlue={isMe}
                  testId="retrieve-transfer"
                />
              )}
              {complete && (
                <>
                  <ActionButton
                    icon={saved ? <Check /> : <Download />}
                    label={saved ? t('action.downloadStarted') : saveToPhotos ? t('action.savePhotos') : t('action.download')}
                    active={saved}
                    onClick={() => { if (saveToPhotos) void handleShare(); else handleDownload(a.url!, a.name); }}
                    primary
                    onBlue={isMe}
                    testId="transfer-download"
                  />
                  <div className="st-file-utilities flex min-w-0 max-w-full flex-wrap items-center gap-1 sm:gap-1.5">
                    {(a.type === 'image' || isTextLike(a)) && (
                      <ActionButton icon={copied ? <Check /> : <Copy />} label={copied ? t('action.copied') : t('action.copy')} active={copied} onClick={() => { void copyAttachment(a); }} compact onBlue={isMe} testId="transfer-copy" />
                    )}
                    <BookmarkAction msg={msg} onBlue={isMe} />
                    {fileSharePlan.shareable && (
                      <ActionButton icon={<Share2 />} label={shared ? t('action.shared') : t('action.share')} active={shared} onClick={() => { void handleShare(); }} compact onBlue={isMe} testId="transfer-share" />
                    )}
                    <span className="st-file-more"><ActionButton icon={<Ellipsis />} label={t('msg.actions')} onClick={() => openActions()} compact onBlue={isMe} testId="transfer-more" /></span>
                  </div>
                </>
              )}
              {/* Pause is the sender's throttle. The receiver sees the same
                  Paused state, but must not silently override that choice.
                  One stable control changes label/icon in place so keyboard
                  focus is not dropped when the state flips. */}
              {(!a.recipients || a.recipients.length === 1) && (a.status === 'sending' || (a.status === 'paused' && isMe)) && (
                <ActionButton
                  icon={a.status === 'sending' ? <Pause /> : <Play />}
                  label={a.status === 'sending' ? t('action.pause') : t('action.resume')}
                  onClick={() => { a.status === 'sending' ? pauseTransfer(msg.id) : resumeTransferById(msg.id); }}
                  onBlue={isMe}
                  testId={a.status === 'sending' ? 'pause-transfer' : 'resume-transfer'}
                />
              )}
              {(!a.recipients || a.recipients.length === 1) && (a.status === 'preparing' || a.status === 'waiting' || a.status === 'sending' || a.status === 'receiving' || a.status === 'paused' || a.status === 'interrupted' || a.status === 'resuming') && (
                <ActionButton icon={<X />} label={t('action.cancel')} onClick={() => { if (a.recipients?.length === 1) cancelRecipient(msg.id, a.recipients[0].recipientId); else void cancelTransfer(msg.id); }} onBlue={isMe} testId="cancel-transfer" />
              )}
              {!a.recipients && !(isMe && a.note === 'source-unavailable') && (a.status === 'failed' || (a.status === 'cancelled' && isMe) || (a.status === 'interrupted' && isMe)) && (
                <ActionButton icon={<RefreshCw />} label={t('action.retry')} onClick={() => { void retryTransfer(msg.id); }} onBlue={isMe} testId="retry" />
              )}
            </div>
          </div>
          {/* Progress bar + live rolling-window speed readout. A byteless
              placeholder ('restoring') and the pre-byte ask ('requesting')
              have no measurable progress — an empty bar would pretend they
              do. The bar appears the moment bytes actually move. */}
          {a.status !== 'complete' && a.status !== 'draft' && a.status !== 'failed' && a.status !== 'cancelled' && a.status !== 'waiting' && a.status !== 'restoring' && a.status !== 'requesting' && (
            <div className="px-3 pb-3">
              <div
                className="h-1 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10 text-ember"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.max(0, Math.min(1, a.progress || 0)) * 100)}
                aria-valuetext={transferStatusText(a, isMe, t, peerName, msg.synced)}
                aria-label={a.name}
              >
                <span className="block h-full w-full origin-left rounded-full bg-current transition-transform duration-200 ease-linear motion-reduce:transition-none" style={{ transform: `scaleX(${Math.max(0, Math.min(1, a.progress || 0))})` }} />
              </div>
              {liveTransfer && <LiveSpeed attachment={a} activeDeviceId={activeDeviceId} />}
            </div>
          )}
        </div>
        <ReactionBar msg={msg} disabled={selectMode} />
        {receipt}
        {viewerOpen && complete && (
          <ImageViewer src={a.url!} name={a.name} onClose={() => setViewerOpen(false)} trapRef={viewerTrap} />
        )}
      </div>
    </div>
    </SwipeableRow>
      </MessageRowTabContext.Provider>
  );
};

/** The same conic ring grammar the TransferStamp wears, scaled for the
 *  receiver's media placeholder: the bytes genuinely are not here yet, but
 *  the journey is real — the ring carries it on the object-to-be instead of
 *  leaving a dead gray expanse. Static information, no animation of its own. */
function InflightRing({ progress, children }: { progress?: number; children: React.ReactNode }) {
  const pct = typeof progress === 'number' && Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const ringMask = 'radial-gradient(farthest-side, transparent calc(100% - 2px), black calc(100% - 1.5px))';
  return (
    <span className="relative inline-flex mb-3" data-testid="placeholder-ring">
      <span className="absolute rounded-full pointer-events-none" style={{ inset: -6, border: '2px solid currentColor', opacity: 0.18 }} />
      <span className="absolute rounded-full pointer-events-none" style={{ inset: -6, opacity: 0.55, background: `conic-gradient(currentColor ${pct * 360}deg, transparent 0)`, WebkitMask: ringMask, mask: ringMask }} />
      {children}
    </span>
  );
}

/** Placeholder status shown in the media area while an image/video arrives. */
function ProgressState({ attachment: a, isMe, peerName, synced }: { attachment: Attachment; isMe: boolean; peerName?: string; synced?: boolean }) {
  const { t } = useI18n();
  if (a.status === 'complete') return null;
  return (
    <span className={cn("font-medium", STATUS_TONE[a.status] || 'text-apple-ink-muted')}>
      {transferStatusText(a, isMe, t, peerName, synced)}
    </span>
  );
}

/** Live speed readout under the progress bar — rolling-window throughput
 *  plus ETA, rendered only while bytes are actually moving. */
function LiveSpeed({ attachment, activeDeviceId }: { attachment: Attachment; activeDeviceId: string | null }) {
  const { transferSpeedFor } = useSession();
  const { t } = useI18n();
  const [, force] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => force(n => n + 1), 500);
    return () => clearInterval(iv);
  }, []);
  const speed = combinedTransferSpeed(transferSpeedLegs(attachment, activeDeviceId), transferSpeedFor);
  if (!speed || speed.bytesPerSec <= 0) return null;
  const txt = formatSpeed(speed.bytesPerSec);
  const eta = formatEta(speed.etaSec, t);
  return (
    <div data-testid="transfer-speed" className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 text-[12px] text-apple-ink-muted dark:text-white/65 tnum">
      <span className="font-medium">{txt}</span>
      {eta && <span>· {eta}</span>}
    </div>
  );
}

/** Bookmark toggle shared by both save surfaces (text footer icon slot and
 *  attachment action pill): persisted state straight from the store, a ref
 *  guard so a double-tap can't race a second save before the first commits,
 *  and an announcement string the consumer renders into its role="status"
 *  region. Failures keep their reason — the control never claims "Saved"
 *  for a write that didn't happen. */
function useBookmarkToggle(msg: ChatMessage) {
  const { t } = useI18n();
  const items = useSavedItems();
  const originKey = savedOriginKey(msg);
  const existing = items.find((i) => i.originKey === originKey);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const clearTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (clearTimer.current) window.clearTimeout(clearTimer.current); }, []);

  const toggle = async () => {
    if (busyRef.current) return; // rapid taps: one in-flight op per message
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (existing) {
        await removeItem(existing.id);
        setStatus(t('saved.announceRemoved'));
      } else {
        await saveMessageItem(msg);
        setStatus(t('saved.announceSaved'));
        hapticTick();
      }
    } catch (e) {
      const code: SavedErrorCode = e instanceof SavedStoreError ? e.code : 'failed';
      const key = code === 'quota' ? 'saved.errQuota' : code === 'unavailable' ? 'saved.errUnavailable' : 'saved.errGeneric';
      const msgText = t(key);
      setError(msgText);
      setStatus(msgText); // failures are announced too, not just successes
    } finally {
      busyRef.current = false;
      setBusy(false);
      if (clearTimer.current) window.clearTimeout(clearTimer.current);
      clearTimer.current = window.setTimeout(() => { setStatus(''); setError(null); }, 5000);
    }
  };

  return { saved: !!existing, busy, status, error, toggle };
}

/** Icon-only bookmark for the text bubble footer — the same 44px slot
 *  rhythm as the copy button beside it. Saved = FILLED bookmark (shape, not
 *  color alone) + aria-pressed + an accessible name that flips to the exact
 *  remove action; failure swaps the glyph to an alert so the error isn't
 *  color-only either. One click handler (not pointerdown) so keyboards work. */
function BookmarkButton({ msg }: { msg: ChatMessage }) {
  const { t } = useI18n();
  const bm = useBookmarkToggle(msg);
  const name = bm.error ?? (bm.saved ? t('saved.remove') : t('saved.save'));
  return (
    <>
      <button
        type="button"
        tabIndex={useRowInnerTabIndex()}
        onClick={() => { void bm.toggle(); }}
        aria-label={name}
        title={name}
        aria-pressed={bm.saved}
        aria-disabled={bm.busy}
        data-testid="save-item"
        className={cn(
          "st-message-utility flex shrink-0 items-center justify-center min-w-11 min-h-11 -my-[15px] rounded-full transition-motion active:scale-[0.97]",
          bm.error
            ? "text-status-danger"
            : bm.saved
              ? "text-ember"
              : "text-apple-ink-muted hover:text-apple-ink dark:hover:text-white hover:bg-apple-divider/60 dark:hover:bg-apple-tile-3",
          bm.busy && "opacity-50"
        )}
      >
        {bm.error
          ? <AlertCircle className="w-3.5 h-3.5" aria-hidden />
          : <Bookmark className="w-3.5 h-3.5" fill={bm.saved ? 'currentColor' : 'none'} aria-hidden />}
      </button>
      <span role="status" className="sr-only">{bm.status}</span>
    </>
  );
}

/** Pill form for the attachment action row — sits inside the `complete`
 *  branch next to Copy/Share/Save-file, so only byte-complete transfers are
 *  offered (there is nothing durable to copy otherwise). */
function BookmarkAction({ msg, onBlue }: { msg: ChatMessage; onBlue: boolean }) {
  const { t } = useI18n();
  const bm = useBookmarkToggle(msg);
  const name = bm.error ?? (bm.saved ? t('saved.remove') : t('saved.save'));
  return (
    <>
      <ActionButton
        icon={bm.error ? <AlertCircle className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
        activeIcon={<Bookmark className="w-3.5 h-3.5" fill="currentColor" />}
        label={bm.saved && !bm.error ? t('action.saved') : t('saved.save')}
        ariaLabel={name}
        pressed={bm.saved}
        active={bm.saved && !bm.error}
        disabled={bm.busy}
        compact
        onClick={() => { void bm.toggle(); }}
        onBlue={onBlue}
        testId="save-item-attachment"
      />
      <span role="status" className="sr-only">{bm.status}</span>
    </>
  );
}

function ActionButton({ icon, label, onClick, active, primary, onBlue, testId, activeIcon, ariaLabel, pressed, disabled, compact }: { icon: React.ReactNode, label: string, onClick: () => void, active?: boolean, primary?: boolean, onBlue?: boolean, testId?: string, activeIcon?: React.ReactNode, ariaLabel?: string, pressed?: boolean, disabled?: boolean, compact?: boolean }) {
  // OpenSourceUI CopyButton/DownloadButton keycap recipe (real sources,
  // spaceui registry notes): a raised key that SINKS on press — hairline
  // ring + downward drops + bottom shade at rest, inverts to a recess under
  // the finger, with the label/icon crossfade rhythm (icon first, label
  // 200ms later) the originals use for the copied/downloaded confirmations.
  return (
    <button
      type="button"
      tabIndex={useRowInnerTabIndex()}
      // Standard click activation: the press can still be cancelled by
      // sliding away, keyboard activation uses the same path, and the button
      // keeps normal focus behavior. Visual press feedback remains instant
      // through CSS; commitment happens only on release inside the control.
      onClick={() => { if (!disabled) onClick(); }}
      aria-label={ariaLabel ?? label}
      title={ariaLabel ?? label}
      aria-pressed={pressed}
      aria-disabled={disabled}
      data-testid={testId}
      className={cn(
        "flex max-w-full shrink-0 items-center gap-1.5 py-2 rounded-full text-[12px] font-medium transition-[background-color,box-shadow,color] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none min-h-11 select-none",
      compact ? "justify-center w-11 sm:w-auto sm:px-3" : "px-1.5 sm:px-3",
        active
          ? "bg-status-success/15 text-status-success-ink dark:text-status-success-ink-dark shadow-[0_0_0_1px_rgba(4,120,87,0.18),inset_0_1px_2px_rgba(4,120,87,0.10)]"
          : primary
            ? "bg-apple-ink dark:bg-white text-white dark:text-night-900 shadow-[0_0_0_1px_rgba(0,0,0,0.10),0_1px_1px_rgba(0,0,0,0.12),0_2px_3px_rgba(0,0,0,0.10),inset_0_1px_1px_rgba(255,255,255,0.22),inset_0_-2px_3px_rgba(0,0,0,0.28)] active:shadow-[0_0_0_1px_rgba(0,0,0,0.10),inset_0_2px_4px_rgba(0,0,0,0.35)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.14),0_1px_1px_rgba(0,0,0,0.20),inset_0_1px_1px_rgba(255,255,255,0.6),inset_0_-2px_3px_rgba(0,0,0,0.10)] dark:active:shadow-[0_0_0_1px_rgba(255,255,255,0.14),inset_0_2px_4px_rgba(0,0,0,0.18)]"
            : "bg-apple-parchment dark:bg-apple-tile-2 text-apple-ink dark:text-white shadow-[0_0_0_1px_rgba(0,0,0,0.06),0_1px_1px_rgba(0,0,0,0.10),0_2px_3px_rgba(0,0,0,0.08),inset_0_1px_1px_rgba(255,255,255,0.65),inset_0_-2px_3px_rgba(0,0,0,0.06)] active:bg-apple-divider dark:active:bg-apple-tile-3 active:shadow-[0_0_0_1px_rgba(0,0,0,0.06),inset_0_1px_2px_rgba(0,0,0,0.10)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_1px_1px_rgba(0,0,0,0.3),inset_0_1px_1px_rgba(255,255,255,0.08),inset_0_-2px_3px_rgba(0,0,0,0.22)] dark:active:shadow-[0_0_0_1px_rgba(255,255,255,0.08),inset_0_1px_2px_rgba(0,0,0,0.3)]",
        "hover:brightness-[1.02]"
      )}
    >
      <m.span
        key={active ? 'check' : 'icon'}
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.18, ease: EASE.out }}
        className="shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5"
      >
        {active ? (activeIcon ?? <Check />) : icon}
      </m.span>
      <span className={compact ? 'sr-only sm:not-sr-only' : 'min-w-0 break-words'}>{label}</span>
    </button>
  );
}

const clampViewerScale = (s: number) => Math.min(6, Math.max(1, s));

/**
 * Full-screen image viewer — same original quality, zoomable.
 * Wheel / pinch to zoom, drag to pan, double-tap or double-click to toggle,
 * Esc or backdrop to close. Touch-friendly and keyboard-friendly.
 */
function ImageViewer({ src, name, onClose, trapRef }: { src: string; name: string; onClose: () => void; trapRef: React.Ref<HTMLDivElement> }) {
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
  const scaleRef = useRef(1);
  const onCloseRef = useRef(onClose);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchDist = useRef<number | null>(null);
  const lastTap = useRef(0);
  useEffect(() => { scaleRef.current = scale; }, [scale]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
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
    if (scaleRef.current === 1 && !reducedMotion) {
      dismiss.current = { startX: e.clientX, startY: e.clientY, active: true, decided: false };
    }
    const now = Date.now();
    if (now - lastTap.current < 300) {
      // Double tap — toggle zoom
      setScale(s => (s > 1 ? 1 : 2.5));
      setPos({ x: 0, y: 0 });
      pointers.current.clear();
      pinchDist.current = null;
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
      // Unzoomed: a horizontal-dominant drag is a dismiss-in-progress, not a
      // pan. Vertical-dominant movement is never armed — scrolling the page
      // behind or a sloppy finger must not throw the photo away.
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
  // Fixed overlays must escape the row's content-visibility paint containment
  // and arrival transform, just like MessageActions does.
  return createPortal(
    <m.div
      ref={trapRef}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center"
      onPointerDown={(e) => { e.stopPropagation(); onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-label={t('viewer.title', { name })}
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
        <img
          src={src}
          alt={name}
          draggable={false}
          className="max-h-[92vh] max-w-[95vw] object-contain select-none"
          style={{
            transform: `translate(${pos.x + dismissX}px, ${pos.y}px) scale(${scale})`,
            // 1:1 while the finger is down; the transition only exists for
            // the snap-back after release.
            transition: dismiss.current.active ? 'none' : 'transform 0.25s ease',
          }}
        />
      </div>
      <button
        onPointerDown={(e) => { e.stopPropagation(); onClose(); }}
        onClick={(e) => { if (e.detail === 0) onClose(); }}
        aria-label={t('common.close')}
        className="absolute top-4 right-4 w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white flex items-center justify-center hover:bg-black/75 transition-colors active:scale-[0.97]"
      >
        <X className="w-5 h-5" />
      </button>
      <div className="absolute bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-2 px-4 py-2 rounded-full bg-black/60 border border-white/15 text-white/90 text-[13px] font-medium max-w-[90vw]">
        <span className="truncate max-w-[220px]" title={name}>{name}</span>
        <span className="w-px h-3.5 bg-white/25" />
        <span className="flex items-center gap-1 whitespace-nowrap">
          <ZoomIn className="w-3.5 h-3.5" /> {Math.round(scale * 100)}% · {t('viewer.zoomHint')}
        </span>
      </div>
    </m.div>,
    document.body,
  );
}

/** Universal composer — LINK card: a pasted URL stops being a wall of text
 *  and becomes a tappable card. When preview metadata is reachable (server-
 *  side OG fetch, see /api/preview) it grows into a rich card: thumbnail,
 *  page title, site name — the YouTube-video / article identity people
 *  recognize at a glance. When it isn't, it stays the honest plain chip:
 *  host + full URL. The href came from sanitizeUrl — http(s) only. */
function LinkCard({ url, onBlue }: { url: string; onBlue: boolean }) {
  const innerTab = useRowInnerTabIndex();
  let host = url;
  try { host = new URL(url).host; } catch { /* unreachable — sanitizeUrl validated */ }
  const [preview, setPreview] = useState<LinkPreviewData | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchLinkPreview(url).then(data => {
      if (alive && data && !data.unavailable) setPreview(data);
    });
    return () => { alive = false; };
  }, [url]);

  const title = preview?.title || host;
  const siteName = preview?.siteName || host;
  const showPreview = !!preview && (preview.title || preview.image);
  // What sits under the title: the path when there is one, otherwise the
  // site only if it says something the host does not. The old line read
  // "sharetexts.online · sharetexts.online" — the same string twice, which
  // is the tell that a card is padding itself out.
  let path = '';
  try {
    const u = new URL(url);
    path = `${u.pathname === '/' ? '' : u.pathname}${u.search}${u.hash}`;
  } catch { /* unreachable — sanitizeUrl validated */ }
  const subtitle = path && path !== '/' ? path.replace(/^\//, '') : siteName && siteName !== host ? siteName : '';

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      dir="ltr"
      tabIndex={innerTab}
      onClick={(e) => e.stopPropagation()} // never toggle selection underneath
      // No second surface: the bubble around this IS the card. A bordered,
      // shadowed tile inside a bordered, shadowed bubble was two containers
      // doing one job — the link now reads as a row inside the message, with
      // the hover tint doing the "clickable" talking.
      className={cn(
        'group/link mt-0.5 -mx-1 block w-[calc(100%+0.5rem)] max-w-[calc(100%+0.5rem)] min-w-0 overflow-hidden rounded-[8px] px-1 transition-colors',
        onBlue
          ? 'hover:bg-black/[0.045] dark:hover:bg-white/[0.07]'
          : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.06]'
      )}
    >
      {showPreview && preview?.image && (
        // Thumbnail: 16:9 band, letterboxed like YouTube renders it. The img
        // is lazy + async-decoded so a room full of links stays scroll-smooth;
        // onError collapses the band (broken hosts must not leave holes).
        <span className="block w-full aspect-video bg-black/[0.04] dark:bg-white/[0.05]">
          <img
            src={preview.image}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover st-img-edge"
            onError={(e) => { (e.currentTarget.parentElement as HTMLElement).style.display = 'none'; }}
          />
        </span>
      )}
      {/* 44 px floor: the whole row is a tap target, and a 36 px icon with
          py-0.5 measured 40 px — under the thumb minimum on a phone. */}
      <span className="flex items-center gap-2.5 py-1 min-h-[44px]">
        <span
          className={cn(
            'shrink-0 w-9 h-9 rounded-[12px] flex items-center justify-center',
            onBlue
              ? 'bg-black/[0.06] text-apple-ink dark:bg-white/10'
              : 'bg-interaction text-apple-ink',
          )}
          aria-hidden
        >
          <Link2 className="w-4 h-4" />
        </span>
        <span className="flex-1 min-w-0 flex flex-col leading-tight">
          <span className="text-[14px] font-medium text-apple-ink truncate dark:text-white" dir="auto">{title}</span>
          {showPreview && preview?.description ? (
            <span className="mt-0.5 text-[12px] font-medium text-apple-ink-muted dark:text-white/65 line-clamp-2" dir="auto">{preview.description}</span>
          ) : subtitle ? (
            <span className="mt-0.5 truncate text-[12px] font-medium text-apple-ink-muted dark:text-white/65" dir="ltr">{subtitle}</span>
          ) : null}
        </span>
        <ArrowUpRight
          className="w-4 h-4 shrink-0 text-apple-ink-muted transition-transform group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5 dark:text-white/65"
          aria-hidden
        />
      </span>
    </a>
  );
}
