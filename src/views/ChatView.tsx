import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import '../components/ui/task-surfaces.css';
import { DUR, EASE } from '../lib/motion/tokens';
import { useMotionPreference } from '../lib/useMotionPreference';
import { usePointerMotionIntent } from '../lib/motionIntent';
import { MotionSurface } from '../components/ui/MotionSurface';
import { useSession } from '../lib/SessionContext';
import { useOverscroll } from '../lib/useOverscroll';
import { PullToRefresh } from '../components/PullToRefresh';
import { m, AnimatePresence } from 'motion/react';
import { deviceIconFor } from '../components/deviceIcons';
import { RoomRail } from '../components/RoomRail';
import { currentDeviceKind } from '../lib/deviceKind';
import { MAX_TEXT_BYTES } from '../lib/transferShared';
import { AttachmentPanel, AttachmentTrigger } from '../components/AttachmentPanel';
import { MessageComposer } from '../components/MessageComposer';
import { OfflineBanner } from '../components/AnnouncementBar';
// lucide icons under the local names this file already uses (all icons are
// lucide since Phase 3; the shared app default supplies strokeWidth 1.5).
import {
  X as X, Plus, Copy, Check, Play, CircleAlert as AlertCircle,
  ChevronDown, ArrowUp, ShieldCheck, Pencil,
  ArrowLeftRight as ArrowRightLeft, Info,
  RefreshCw, Link as Link2, FileText, Download,
} from 'lucide-react';
import { ClipboardPaste } from 'lucide-react';
import { FileTypeIcon } from '../components/FileTypeIcon';
import { isInternalDragActive, onDragSessionReset } from '../lib/dragOut';
import { AnimatedIcon } from '../components/AnimatedIcon';
import { DisconnectGlyph } from '../components/TransferIcons';
import { IconButton3D } from '../components/IconButton3D';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { FolderArchiveSheet, type FolderArchivePhase } from '../components/FolderArchiveSheet';
import { entriesFromDirectoryInput, folderNameFromInput, folderPickerSupport, pickDirectoryHandle, scanDirectoryHandle } from '../lib/folderIntake';
import type { FolderArchiveEntryInput, FolderArchivePlan, FolderArchiveSession } from '../lib/folderArchiveTypes';
import { StayConnectedToggle, StayBadge } from '../components/StayConnectedToggle';
import { Tooltip } from '../components/spaceui/tooltip';
import { cn, formatBytes, sanitizeDeviceName } from '../lib/utils';
import { Attachment, pairingSeedFor } from '../types';
import { MessageCard, pureLinkUrl } from '../components/MessageCard';
import { RoomFileGroup } from '../components/RoomFileGroup';
import { RoomTransferPill } from '../components/RoomTransferPill';
import { HistorySyncIndicator } from '../components/HistorySyncIndicator';
import { roomMessageGroups, dateKeyOf } from '../lib/roomMessageGroups';
import { TypingGhostBubble } from '../components/TypingIndicator';
import { createTypingSender, typingIndicatorEnabled, TYPING_TIMING } from '../lib/typing';
import { SettingsOverlay } from '../components/SettingsOverlay';
import { OverlaySheet } from '../components/OverlaySheet';
import { Settings as SettingsIcon } from 'lucide-react';
import { generateTOTP, getTOTPRemainingSeconds } from '../lib/totp';
import { clearDraft, discardDraftArchives, type DraftAttachment } from '../lib/draftStore';
import { discardDraftArchive } from '../lib/fileArchive';
import { useRoomDraft } from '../lib/useRoomDraft';
import { messageInDeviceTab, roomDraftKey } from '../lib/roomTabs';
import { DeviceTabs } from '../components/DeviceTabs';
import { DevicePicker, RecipientSummary } from '../components/DevicePicker';
import { composerIntentGeneration } from '../lib/composerIntent';
import { useFocusTrap } from '../lib/useFocusTrap';
import { hasOpenLayer } from '../lib/layers';
import { useI18n } from '../lib/i18n';
import { fmtDayHeading, fmtShortDate, fmtTime } from '../lib/format';
import { applyFormat, type FormatKind } from '../lib/richText';
import { deriveDeviceConnection, deviceConnectionLabelKey, roomConnectionDotClass, roomConnectionLabelKey, roomConnectionTextClass } from '../lib/roomConnection';
import { isActiveTransfer } from '../lib/roomTransferActivity';

const SavedItemsOverlay = React.lazy(() => import('../components/SavedItemsOverlay').then(m => ({ default: m.SavedItemsOverlay })));

/** Shortcut hint glyph for tooltips and kbd chips — ⌘ on Apple platforms,
 *  Ctrl everywhere else (the handlers accept either). */
const modKey = /Mac|iPhone|iPad|iPod/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '') ? '⌘' : 'Ctrl';
const ATTACHMENT_FILE_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;
const ATTACHMENT_FILE_LIMIT_LABEL = `${ATTACHMENT_FILE_LIMIT_BYTES / (1024 ** 3)} GiB`;

type FolderJob = {
  phase: FolderArchivePhase;
  session: FolderArchiveSession | null;
  plan: FolderArchivePlan | null;
  scanIssues: string[];
  progress: { done: number; total: number };
  controller: AbortController | null;
};

/** A coarse pointer means a phone keyboard: Return makes a new line there and
 *  the orange circle sends (DESIGN §19). Desktop keeps Enter-to-send. */
const isTouchDevice = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
import { hapticArrive } from '../lib/haptics';
import { HopRoomOffer } from '../components/hop/HopRoomOffer';
import { RecipientStrip } from '../components/RecipientStrip';

/** Text carried in from the landing intent field (SingleScreenApp parks it
 *  right before creating the room). Consumed once, so a later room in the
 *  same tab never inherits it. */
import { noteConnectedRoom } from '../lib/completedItems';
import { ShortcutHints } from '../components/ShortcutHints';

export function ChatView({ panelMode, intakeError }: { panelMode?: 'embedded' | 'standalone'; intakeError?: string } = {}) {
  const reducedMotion = useMotionPreference();
  const pointerIntent = usePointerMotionIntent();
  const quietMotion = reducedMotion || !pointerIntent;
  const { t, lang } = useI18n();
  const { transferActivity, dismissTransferActivity } = useSession();
  // Stable translator for effects: effects fire on session changes, not on
  // locale changes — routing through a ref means an announcement/toast that
  // lands later still speaks the CURRENT language.
  const tRef = useRef(t);
  tRef.current = t;
  const { session, roomConnection, connectionForTargets, sendMessage, closeSession, cancelTransfer, requestReconnect, setDeviceName, registerRoomViewer, claimSeen, peers, recipients, toggleRecipient, selectAllRecipients, clearRecipients, retryRecipient, cancelRecipient, pauseTransfer, resumeTransferById, sendTyping, activeDeviceId, selectDeviceTab, isRestoringSession } = useSession();
  const messages = useMemo(() => session.messages.filter(message => messageInDeviceTab(message, activeDeviceId)), [session.messages, activeDeviceId]);
  // A receive is not complete when an attachment tile first appears: the
  // bytes still have to land. Text is complete on arrival; files count only
  // at their completed state. Until this device answers once, the composer
  // itself carries the quiet two-way hint instead of adding another surface.
  const hasConfirmedReceivedItem = useMemo(() => messages.some(message =>
    message.sender === 'partner' && (!message.attachment || message.attachment.status === 'complete'),
  ), [messages]);
  const hasSentAnyItem = useMemo(() => messages.some(message => message.sender === 'me'), [messages]);
  const inviteReply = hasConfirmedReceivedItem && !hasSentAnyItem;
  const activeDevice = peers.find(peer => peer.id === activeDeviceId);
  const draftKey = roomDraftKey(session.roomId, activeDeviceId);
  const { inputText, setInputText, attachments, setAttachments, pendingShares, setPendingShares, draftReady } = useRoomDraft(draftKey);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Multi-device room state (calm defaults): the picker opens on demand; the
  // rest of the room doesn't change just because the roster grew.
  // The scroll pane itself, so the pull gesture can attach native listeners.
  const [pullEl, setPullEl] = useState<HTMLDivElement | null>(null);
  const others = useMemo(() => peers.filter(p => !p.isSelf), [peers]);
  const connected = roomConnection.liveCount || (roomConnection.hasLiveDestination ? 1 : 0);
  const connectedLabel = t(connected === 1 ? 'room.oneConnected' : 'room.connectedCount', { count: connected });
  const isMultiRoom = others.length > 1;
  const replyName = activeDevice?.name ?? (!isMultiRoom ? others[0]?.name ?? session.partnerName : null);
  const replyHint = inviteReply
    ? replyName ? t('composer.replyTo', { name: replyName }) : t('composer.reply')
    : null;
  const showRoomCount = peers.length > 0 && others.length !== 1;
  // A phone on phones, a screen on desktops — the "who am I talking to" chips
  // in the standalone header must match the device the user is actually on.
  const ThisDeviceIcon = deviceIconFor(currentDeviceKind());
  // The other device reports its own platform. It is not necessarily the
  // opposite of this one (two computers and two phones are ordinary rooms).
  const partnerPlatform = others[0]?.platform;
  const PartnerDeviceIcon = deviceIconFor(showRoomCount ? 'group' : partnerPlatform);
  // Rename-this-device lives inside the connection details popover in
  // standalone mode (the paired screen owns it on desktop instead).
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  // Bottom-sheet confirmation before really ending the session.
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  // Android back-guard bookkeeping (see the guard effect below): which
  // generation of the guard is live, and how many synthetic entries it owns.
  const backGuardGenRef = useRef(0);
  const backGuardDepthRef = useRef(0);
  // The settings overlay — one surface for theme, language, stay connected,
  // and reconnection, on desktop and mobile alike.
  const [showSettings, setShowSettings] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const startEditName = () => { setDraftName(session.deviceName); setEditingName(true); };
  const saveName = () => {
    const clean = sanitizeDeviceName(draftName);
    if (clean) setDeviceName(clean);
    setEditingName(false);
  };
  // Completion notifications: the listener is lazy and module-singleton; the
  // latest `t` wins so a language switch rewrites future notifications. The
  // receiver-side wire never learns file names, so the listener resolves them
  // here — through a render-time ref, never a stale closure.
  const notifyMessagesRef = useRef(session.messages);
  notifyMessagesRef.current = session.messages;
  useEffect(() => {
    const resolveName = (transferId: string | undefined) => transferId
      ? notifyMessagesRef.current.find(message => message.attachment?.id === transferId)?.attachment?.name
      : undefined;
    void import('../lib/transferNotify')
      .then(({ initTransferNotifications }) => initTransferNotifications(t, resolveName))
      .catch(() => undefined);
  }, [t]);
  useEffect(() => {
    const pasteShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'v' || hasOpenLayer()) return;
      const target = document.activeElement;
      if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
      textareaRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', pasteShortcut);
    return () => window.removeEventListener('keydown', pasteShortcut);
  }, []);
  const [showAttachmentMenu, setShowAttachmentMenu] = useState(false);
  const [showConnectionDetails, setShowConnectionDetails] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Phone shares can be rejected while this restored room is already open.
  // Reuse the visible composer's alert rather than an off-screen home alert.
  useEffect(() => {
    if (intakeError) setErrorMsg(intakeError);
  }, [intakeError]);
  // Message selection (bencho selection-list): long-press a bubble to enter,
  // tap to toggle, floating bar copies or exits. Long-press keeps the copy
  // button free; a fresh selection always starts with the pressed message.
  const [selectMode, setSelectMode] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [selectionCopied, setSelectionCopied] = useState(false);
  const enterSelectMode = (firstId?: string) => {
    setSelectMode(true);
    setSelection(firstId ? new Set([firstId]) : new Set());
  };
  const exitSelectMode = () => {
    setSelectMode(false);
    setSelection(new Set());
    setSelectionCopied(false);
  };
  const toggleSelected = (id: string) => {
    setSelection(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  // Roving tabindex on the thread — the EmojiReaction house pattern scaled to
  // a feed: exactly one message row sits in the tab order. It is the latest
  // message until the keyboard touches a row, then that row, remembered by
  // message id so new arrivals never steal the position. ArrowUp/ArrowDown
  // on a row move the stop and the focus together. A row's inner controls
  // stay out of the tab order unless their row holds the stop — Enter on the
  // row opens the same action menu a long-press does, so nothing is lost.
  const [rowFocusId, setRowFocusId] = useState<string | null>(null);
  const rowTabstopId = useMemo(() => {
    if (messages.length === 0) return null;
    if (rowFocusId && messages.some(message => message.id === rowFocusId)) return rowFocusId;
    return messages[messages.length - 1].id;
  }, [messages, rowFocusId]);
  const focusMessageRow = useCallback((id: string) => {
    setRowFocusId(id);
    // The rows always render with a tabindex (0 or −1), so the target can
    // take focus before the state write lands; the next render then moves
    // the stop onto the row the keyboard is actually sitting on.
    requestAnimationFrame(() => {
      scrollRef.current?.querySelector<HTMLElement>(`[data-message-row="${id}"]`)?.focus();
    });
  }, []);
  const handleRowNavigate = useCallback((id: string, delta: -1 | 1 | 'home' | 'end') => {
    const index = messages.findIndex(message => message.id === id);
    if (index < 0) return;
    const next = delta === 'home' ? messages[0]
      : delta === 'end' ? messages[messages.length - 1]
      : messages[index + delta];
    if (!next) return;
    focusMessageRow(next.id);
  }, [messages, focusMessageRow]);
  // Escape leaves selection mode (after closing menus — same handler below).
  useEffect(() => {
    if (selectMode && messages.length === 0) exitSelectMode();
  }, [selectMode, messages.length]);
  // One-time notice when the auto-disambiguation renamed this device. On
  // desktop the pairing summary shows it; on mobile (fullscreen room, no
  // summary) the details sheet is the honest place to explain the rename.
  const [nameNoticeOpen, setNameNoticeOpen] = useState(false);
  useEffect(() => {
    if (session.nameAutoAdjusted) setNameNoticeOpen(true);
  }, [session.nameAutoAdjusted]);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const onAnnounce = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (typeof detail === 'string' && detail) setAnnouncement(detail);
    };
    window.addEventListener('sharetexts:announce', onAnnounce);
    return () => window.removeEventListener('sharetexts:announce', onAnnounce);
  }, []);
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  // Composer teaching: once the user has interacted with the composer in any
  // way (typed, pasted, dropped, attached), the hint row never returns.
  const [composerTouched, setComposerTouched] = useState(false);
  // Formatting is not chrome any more: it lives in the Add sheet and appears
  // only when it was asked for (DESIGN §19 — no toolbar in the default view).
  const [showFormat, setShowFormat] = useState(false);

  /**
   * Formatting buttons operate on the textarea's OWN value and selection —
   * the editor stays a plain textarea, so undo, autocorrect, dictation and
   * paste all keep working natively, and formatting is just text it inserts.
   * The caret is restored inside the new markers on the next frame.
   */
  const applyFormatting = React.useCallback((kind: FormatKind) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? inputText.length;
    const end = el?.selectionEnd ?? start;
    const next = applyFormat(inputText, start, end, kind);
    setComposerTouched(true);
    setInputText(next.value);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      try { ta.setSelectionRange(next.selStart, next.selEnd); } catch { /* detached */ }
    });
  }, [inputText]);
  // "Other device connected" toast — the alert both sides get when the
  // room opens, so the creator sees the joiner arrive even when the
  // handshake was too fast to catch on the pairing screen.
  const initialMessageIds = useRef(new Set(messages.map(m => m.id)));
  const arrivalIds = useRef(new Set<string>());
  const [arrivalPulse, setArrivalPulse] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // Composer textarea — auto-grows as the user types (rows=1 + height sync),
  // capped at 30vh so long messages scroll instead of eating the screen.
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [replyDraft, setReplyDraft] = useState<{ id: string; preview: string } | null>(null);
  useEffect(() => {
    const onReplyRequest = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; preview: string }>).detail;
      if (d?.id) {
        setReplyDraft(d);
        textareaRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('sharetexts:reply-message', onReplyRequest);
    return () => window.removeEventListener('sharetexts:reply-message', onReplyRequest);
  }, []);
  const closeFormatting = useCallback(() => {
    setShowFormat(false);
    textareaRef.current?.focus({ preventScroll: true });
  }, []);
  // Messages scroll container — tracks whether the reader is at the bottom so
  // an incoming message can offer a "jump to newest" pill instead of yanking
  // the scroll position (the small thing chat apps get right).
  const scrollRef = useRef<HTMLDivElement>(null);
  // iOS rubber band on the thread (see lib/useOverscroll): pull past the last
  // message and the list answers with resistance instead of hitting a wall.
  useOverscroll(scrollRef);
  const atBottomRef = useRef(true);
  // Following is an intent: a tall batch is temporarily far from the bottom
  // while its programmatic scroll is still travelling there.
  const scrollingToEndRef = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const prevCountRef = useRef(messages.length);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const directoryInputRef = useRef<HTMLInputElement>(null);
  const plusButtonRef = useRef<HTMLButtonElement>(null);
  // The command palette acts through the composer's real owners, never by
  // guessing at DOM structure. `/` is the room's direct writing shortcut:
  // it is ignored inside every editable control, so it can never eat text.
  useEffect(() => {
    const w = window as Window & { __stFocusComposer?: () => void; __stOpenAttachmentMenu?: () => void };
    w.__stFocusComposer = () => textareaRef.current?.focus({ preventScroll: true });
    w.__stOpenAttachmentMenu = () => setShowAttachmentMenu(true);
    return () => { delete w.__stFocusComposer; delete w.__stOpenAttachmentMenu; };
  }, []);
  useEffect(() => {
    const writeShortcut = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || hasOpenLayer()) return;
      const target = document.activeElement;
      if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
      event.preventDefault();
      textareaRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', writeShortcut);
    return () => window.removeEventListener('keydown', writeShortcut);
  }, []);
  const folderSupport = useMemo(() => folderPickerSupport(), []);
  const [folderJob, setFolderJob] = useState<FolderJob | null>(null);
  const folderJobRef = useRef<FolderJob | null>(null);
  const folderBuildRunningRef = useRef(false);
  useEffect(() => { folderJobRef.current = folderJob; }, [folderJob]);
  useEffect(() => () => { folderJobRef.current?.controller?.abort(); }, []);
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
  useEffect(() => {
    return () => { previewUrls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [previewUrls]);
  // ONE canonical connection projection. The scoped projection answers the
  // composer/banner question for the selected conversation; the aggregate
  // projection owns the room header. Neither re-interprets socket flags here.
  const scopedTargetIds = activeDeviceId ? [activeDeviceId] : recipients.length > 0 ? recipients : undefined;
  const destinationConnection = connectionForTargets(scopedTargetIds);
  const destinationReady = destinationConnection.hasLiveDestination;
  // A dead channel is not a missing destination. The durable outbox exists
  // precisely so something composed while a known peer is away is queued —
  // visibly waiting, never falsely delivered — and flushed when that peer's
  // link returns. Only a room nobody ever joined has no destination at all.
  const destinationExists = destinationConnection.hasDestination;
  // Recoverable absence is deliberately calm and gets no alarm banner. The
  // banner belongs to the terminal projection alone: a confirmed leave, a
  // failed link, or grace expiring without an answer.
  const disconnected = destinationConnection.state === 'offline-terminal' && !isRestoringSession;
  const disconnectedDeviceName = activeDeviceId ? activeDevice?.name : others.length === 1 ? others[0].name : peers.length === 0 ? session.partnerName : undefined;
  const deviceOnline = roomConnection.deviceOnline;
  const partnerLinkHealthy = roomConnection.state === 'live';
  // "Keep these devices linked?" is only honest once something has actually
  // ARRIVED on the other side — never merely because a local composer message
  // exists. Two proofs count: an item the partner sent reaching this device
  // (it is here — arrival needs no further witness), or an own item whose
  // delivery receipt came back (delivered/seen, per-recipient included — for
  // files that receipt fires only after the whole file landed). A message
  // sitting in the outbox proves nothing, so the offer stays quiet until the
  // room has genuinely carried something.
  const linkCarriedSomething = useMemo(() => session.messages.some((m) => {
    if (m.sender === 'partner') return true;
    if (m.delivered || m.seen) return true;
    const copies = [...(m.textRecipients ?? []), ...(m.attachment?.recipients ?? [])];
    return copies.some(r => r.delivered || r.seen);
  }), [session.messages]);
  // The header speaks only the canonical aggregate. Route details (direct,
  // local, relay) remain secondary connection details, never a second status.
  const headerState = roomConnection.state;
  const headerHealthy = headerState === 'live';
  const headerStatusLabel = t(roomConnectionLabelKey[headerState]);
  // Queueing copy is part of the composer's availability contract: writing is
  // still meaningful while a known destination is temporarily away. The same
  // sentence carries the durable queue count once content is actually waiting.
  const queueReturnName = activeDevice?.name ?? (!isMultiRoom ? others[0]?.name ?? session.partnerName : null);
  const queueName = queueReturnName ?? t('chat.pairedDevice');
  const composerConnectionHint = destinationConnection.queueDepth > 0 && !destinationConnection.hasLiveDestination
    ? queueReturnName && !isMultiRoom
      ? t(destinationConnection.queueDepth === 1 ? 'conn.queue.one' : 'conn.queue.many', { count: destinationConnection.queueDepth, name: queueName })
      : t(destinationConnection.queueDepth === 1 ? 'conn.queue.room.one' : 'conn.queue.room.many', { count: destinationConnection.queueDepth })
    : destinationConnection.state === 'away-returning' || destinationConnection.state === 'reconnecting'
      ? queueReturnName ? t('conn.composeWhenAway', { name: queueReturnName }) : t('conn.composeWhenAwayRoom')
      : null;
  // Details can use a whole sentence because they have room to explain. The
  // compact header still uses the single canonical state word above.
  const roomDetailLabel = headerState !== 'live'
    ? headerState === 'waiting-first-join'
      ? t('conn.detail.waiting')
      : headerState === 'away-returning' && !isMultiRoom
        ? t('conn.detail.away', { name: queueName })
        : headerState === 'reconnecting'
          ? t('conn.detail.reconnecting')
          : headerState === 'offline-terminal' && !isMultiRoom
            ? t('conn.detail.offline', { name: queueName })
            : headerStatusLabel
    : null;
  // The session's start, as people say it: "07:24 PM" today, else "Sep 19,
  // 07:24 PM" — shaped by the APP language via format.ts (B16). Computed
  // once per room — createdAt never changes mid-room, lang can.
  const startedAtLabel = useMemo(() => {
    if (!session.createdAt) return null;
    try {
      const d = new Date(session.createdAt);
      const now = new Date();
      const time = fmtTime(lang, d);
      if (d.toDateString() === now.toDateString()) return time;
      return `${fmtShortDate(lang, d)}, ${time}`;
    } catch { return null; }
  }, [session.roomId, session.createdAt, lang]);
  // Localized day keys for the date separators — recomputed per render is
  // fine (two string builds), and they must be fresh so midnight rolls over.
  const now = Date.now();
  const todayKey = dateKeyOf(now);
  // DESIGN §19: one state word, on the most recent own message. Computed once
  // per render over the whole thread rather than per bubble, so a 300-message
  // thread does one pass, not 300.
  // Typing (OD-4): one ephemeral frame each way, nothing stored. The engine
  // writes the expiry into session state, so the UI has one source of truth
  // and no listener to lose; the tick makes the TTL visible without a frame.
  const [typingTick, setTypingTick] = useState(0);
  const typingPeers = others.filter(peer =>
    (!activeDeviceId || peer.id === activeDeviceId) && (session.peerTypingById?.[peer.id] ?? 0) > now);
  const peerTyping = typingPeers.length > 0;
  const peerTypingLabel = isMultiRoom
    ? typingPeers.map(peer => t('chat.typingName', { name: peer.name })).join(' · ')
    : undefined;
  const typingSender = useRef<ReturnType<typeof createTypingSender> | null>(null);
  if (!typingSender.current) {
    typingSender.current = createTypingSender((state) => {
      if (!typingIndicatorEnabled()) return;
      sendTyping(state);
    });
  }
  useEffect(() => {
    const stopWhenHidden = () => {
      if (document.visibilityState === 'hidden') typingSender.current?.stop();
    };
    document.addEventListener('visibilitychange', stopWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', stopWhenHidden);
      typingSender.current?.stop();
    };
  }, []);
  useEffect(() => {
    // A tick, not a listener: session state carries the expiry, and this only
    // re-renders often enough for the TTL to become visible when a `stop`
    // never arrives.
    const timer = setInterval(() => setTypingTick((n) => n + 1), TYPING_TIMING.ttl / 2);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    typingSender.current?.stop();
    setSelection(new Set());
    setSelectMode(false);
    setErrorMsg(null);
    setComposerTouched(false);
    setShowAttachmentMenu(false);
  }, [activeDeviceId]);
  const lastOwnId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender === 'me') return messages[i].id;
    }
    return null;
  }, [messages]);
  const yesterdayKey = dateKeyOf(now - 86_400_000);
  // Keep the composer exactly as tall as its content (1 line = 44px), growing
  // smoothly up to 30vh. Without this the textarea sits at its default
  // rows=2 height (68px), which is the "extra height / misaligned buttons"
  // the old composer had — the + and ↑ were pinned to the bottom while the
  // text floated at the top.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // Size from the VALUE, never the placeholder: a long placeholder that
    // wraps on a narrow phone must not inflate the pill (scrollHeight
    // counts wrapped placeholder lines too). Empty composer = one line.
    el.style.height = 'auto';
    const next = inputText
      ? Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.3))
      : 44;
    el.style.height = Math.max(44, next) + 'px';
  }, [inputText]);
  // A keyboard can cover part of 100dvh without resizing the layout viewport.
  // Track the visible bottom in layout coordinates, including viewport panning;
  // subtract the covered area from this pane, which already excludes its header.
  const [visibleBottom, setVisibleBottom] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setVisibleBottom(Math.max(0, vv.offsetTop + vv.height));
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    // Android can fire blur before the viewport restores — re-measure shortly
    // after focus/blur so a stale shrunken height never leaves a dead gap.
    const onFocus = () => setTimeout(update, 120);
    const onBlur = () => setTimeout(update, 120);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
  // Jump-to-latest pill: one handler for pointer and keyboard alike. The
  // pointerdown fires for the finger; the detail===0 click is the keyboard's
  // Enter/Space, which pointerdown never sees.
  const jumpToLatest = () => {
    setShowJump(false);
    atBottomRef.current = true;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };
  const onMessagesScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (scrollingToEndRef.current) {
      if (remaining > 1) return;
      scrollingToEndRef.current = false;
    }
    const nearBottom = remaining < 120;
    atBottomRef.current = nearBottom;
    if (nearBottom) setShowJump(false);
  };
  useEffect(() => {
    // Settle an automatic follow at its destination, never halfway through a
    // sent batch. A reader's own scroll stays exactly where they left it.
    const el = scrollRef.current;
    if (quietMotion && el) {
      el.scrollTo({ top: scrollingToEndRef.current ? el.scrollHeight : el.scrollTop, behavior: 'instant' });
      scrollingToEndRef.current = false;
    }
  }, [quietMotion]);
  useEffect(() => {
    const prev = prevCountRef.current;
    const count = messages.length;
    prevCountRef.current = count;
    if (count <= prev) return;
    const last = messages[count - 1];
    if (last?.sender === 'partner') {
      // The one receive moment that earns a pulse: something arrived.
      if (!last.attachment) { hapticArrive(); setArrivalPulse(last.id); }
      if (!atBottomRef.current && !disconnected) setShowJump(true);
    }
    // (Own sends stay visually confirmed by the card appearing — no extra
    // pulse needed.) Autoscroll only when the reader is already at the bottom
    // — never yank
    // the scroll position out from under them.
    if (!disconnected && atBottomRef.current) {
      scrollingToEndRef.current = !quietMotion;
      const el = scrollRef.current;
      el?.scrollTo({ top: el.scrollHeight, behavior: quietMotion ? 'instant' : 'smooth' });
    }
  }, [messages, disconnected, quietMotion]);
  // Honest seen receipts: THIS component is the room viewer. Register on
  // mount; claim seen whenever the message list changes while mounted — the
  // context side double-checks visibility, so a backgrounded tab never lies.
  useEffect(() => {
    registerRoomViewer(true);
    return () => registerRoomViewer(false);
  }, [registerRoomViewer]);
  useEffect(() => {
    claimSeen();
  }, [claimSeen, messages, activeDeviceId]);
  useEffect(() => {
    const arrivals = messages.filter(message => message.sender === 'partner'
      && message.attachment?.status === 'complete'
      && !initialMessageIds.current.has(message.id) && !arrivalIds.current.has(message.id));
    if (!arrivals.length) return;
    arrivals.forEach(message => arrivalIds.current.add(message.id));
    hapticArrive();
    setArrivalPulse(arrivals[arrivals.length - 1].id);
  }, [messages]);
  // Announce every new inbound item once, with its actual sender's name.
  // Arrival feedback above owns the haptic so a completion never ticks twice.
  // Own transfers speak too — the start and the terminal states (complete,
  // failed, cancelled), never the progress ticks in between, so a screen
  // reader hears the same arc a sighted user watches in the bubble.
  const announcedStatuses = useRef(new Map(messages.map(message => [message.id, message.attachment?.status ?? 'text'])));
  useEffect(() => {
    const tr = tRef.current;
    const arrivals: string[] = [];
    for (const message of messages) {
      const status = message.attachment?.status ?? 'text';
      if (announcedStatuses.current.get(message.id) === status) continue;
      announcedStatuses.current.set(message.id, status);
      if (message.sender === 'me') {
        if (!message.attachment) continue;
        const targetIds = message.recipientParticipantIds ?? message.attachment.recipients?.map(recipient => recipient.recipientId);
        const destName = targetIds?.length === 1
          ? peers.find(peer => peer.id === targetIds[0])?.name
          : !targetIds ? session.partnerName : undefined;
        if (status === 'sending') {
          arrivals.push(destName
            ? tr('xfer.sendingToDevice', { name: destName })
            : tr('xfer.sendingTo', { count: targetIds?.length ?? 1 }));
        } else if (status === 'complete') {
          arrivals.push(destName
            ? tr('xfer.sentTo', { name: destName })
            : targetIds && targetIds.length > 1
              ? tr('xfer.sentAll', { count: targetIds.length })
              : tr('xfer.sentShort'));
        } else if (status === 'failed') arrivals.push(tr('chat.couldNotSend'));
        else if (status === 'cancelled') {
          const expired = message.attachment.note === 'offer-expired' || message.attachment.recipients?.some(recipient => recipient.error === 'offer-expired');
          const declined = message.attachment.note === 'offer-declined' || message.attachment.recipients?.some(recipient => recipient.error === 'offer-declined');
          arrivals.push(tr(expired ? 'status.offerExpired.sender' : declined ? 'status.offerDeclined' : 'chat.transferCancelled'));
        }
        continue;
      }
      const name = message.senderDeviceName || session.partnerName;
      if (status === 'complete') {
        const file = message.attachment!;
        const item = file.type === 'image' ? tr('chat.photoReceived') : file.type === 'video' ? tr('chat.videoReceived') : file.type === 'audio' ? tr('chat.audioReceived') : tr('chat.fileReceived', { name: file.name });
        arrivals.push(name ? tr('chat.receivedFrom', { item, name }) : item);
      } else if (status === 'failed') arrivals.push(tr('chat.couldNotSend'));
      else if (status === 'cancelled') arrivals.push(tr(message.attachment?.note === 'offer-expired' ? 'status.offerExpired.receiver' : message.attachment?.note === 'offer-declined' ? 'status.offerDeclined' : 'chat.transferCancelled'));
      else if (status === 'text') arrivals.push(name ? tr('chat.messageFrom', { name }) : tr('chat.messageReceived'));
    }
    if (arrivals.length) setAnnouncement(arrivals.join(' '));
  }, [messages, peers, session.partnerName]);
  // "Connected" toast — fire ONCE per room, the moment the channel first
  // opens (room entry), never again for the life of the room. The old
  // condition re-ran on every message/connection-type blip, so the toast
  // seemed to appear when sending instead of when entering.
  const connectedToastRoomRef = useRef<string | null>(null);
  useEffect(() => {
    const tr = tRef.current;
    if (headerState === 'live') {
      if (session.roomId) noteConnectedRoom(session.roomId);
      setAnnouncement(tr('common.connected'));
      if (connectedToastRoomRef.current !== session.roomId) {
        connectedToastRoomRef.current = session.roomId;
        // The physical "someone's here" moment — fires once per room,
        // alongside the toast. No-op where vibrate doesn't exist.
      }
    } else if (headerState === 'away-returning') {
      setAnnouncement(tr('conn.detail.away', { name: others[0]?.name ?? session.partnerName ?? tr('chat.pairedDevice') }));
    } else if (headerState === 'reconnecting') {
      setAnnouncement(tr('conn.detail.reconnecting'));
    } else if (headerState === 'offline-terminal') {
      setAnnouncement(tr('chat.peerDisconnected'));
    }
  }, [headerState, session.roomId, others, session.partnerName]);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showAttachmentMenu) {
          e.preventDefault();
          setShowAttachmentMenu(false);
          plusButtonRef.current?.focus({ preventScroll: true });
          return;
        }
        // Layered exits: image viewer, then menus/sheets, then the room itself.
        // One press peels exactly ONE layer — dismissing a menu must never
        // simultaneously open the disconnect confirmation (that punished a
        // simple dismissal with a destructive dialog).
        const ivOpen = !!(window as Window & { __stImageViewerOpen?: boolean }).__stImageViewerOpen;
        const hadLayer =
          showAttachmentMenu || showConnectionDetails || showSettings || selectMode || ivOpen ||
          // A sheet owned by a sibling view is open; this view's state cannot
          // see it, the DOM can (src/lib/layers.ts).
          hasOpenLayer();
        if (!hadLayer && showFormat) {
          e.preventDefault();
          closeFormatting();
          return;
        }
        setShowAttachmentMenu(false);
        setShowConnectionDetails(false);
        setShowSettings(false);
        if (selectMode) exitSelectMode();
        if (hadLayer) return;
        if (confirmDisconnect) return;
        setConfirmDisconnect(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // exitSelectMode is deliberately omitted: it's recreated every render but
    // only calls stable setters, so any render's copy behaves identically —
    // including it would resubscribe this listener on every keystroke.
  }, [selectMode, confirmDisconnect, showSettings, showAttachmentMenu, showConnectionDetails, showFormat, closeFormatting]);

  /* --- mobile back button = Esc -------------------------------
     While seated in a room, the Android back gesture/gesture-bar pops a
     synthetic history entry instead of leaving ShareTexts: the FIRST back
     press opens the same disconnect confirmation Esc opens, and the
     SECOND leaves (system default) if the user still wants out. */
  useEffect(() => {
    if (!session.roomId) return;
    const w = window as Window & { __stEscDisconnect?: boolean };
    // Room generation tag: only a popstate that unwinds OUR OWN pushed
    // entries re-arms the guard. StrictMode's dev double-mount, a re-render
    // effect cycle, or the dismissal path each push a fresh entry — without
    // the tag, a replayed/stray popstate re-opens the disconnect sheet
    // (the self-healing dialog bug seen in e2e). Matches the depth the
    // effect pushed; entries beyond it belong to other surfaces.
    const gen = ++backGuardGenRef.current;
    const depth = backGuardDepthRef.current;
    w.__stEscDisconnect = false; // re-arm per room
    history.pushState({ stRoom: gen }, '');
    backGuardDepthRef.current = depth + 1;
    const onPop = (e: PopStateEvent) => {
      const st = (e.state ?? null) as { stRoom?: number } | null;
      // Not our own entry (initial load, external navigation): ignore, and
      // leave the stack alone — the room keeps its guard entry on top.
      if (!st || typeof st.stRoom !== 'number' || st.stRoom > gen) return;
      if (st.stRoom < gen) { history.go(backGuardDepthRef.current); return; }
      if (!w.__stEscDisconnect) {
        w.__stEscDisconnect = true; // consume the press
        setConfirmDisconnect(true);
        // Push the guard back so the NEXT back still lands here, not off-page.
        history.pushState({ stRoom: gen }, '');
        return;
      }
      w.__stEscDisconnect = false;
      // Second back within the confirmation → let the system navigation
      // happen (real departure); the sheet's Cancel re-arms instead.
      setConfirmDisconnect(false);
      history.back();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
    };
  }, [session.roomId]);
  // Cancel in the back-triggered sheet re-arms the guard (the user chose
  // to stay) — a plain state write, no history surgery, no popstate races.
  useEffect(() => {
    if (!confirmDisconnect) {
      (window as Window & { __stEscDisconnect?: boolean }).__stEscDisconnect = false;
    }
  }, [confirmDisconnect]);
  const MAX_ATTACHMENTS = 20;
  // Stage one or more files (menu pick or drag-drop) into the composer strip.
  // Per-file limits with honest messages: images above 100 MB can't preview
  // in the browser but still arrive as files; anything over 4 GiB is rejected
  // up-front instead of failing mid-transfer.
  // Drop-to-send handoff: files dropped on the idle home screen were parked
  // here by SingleScreenApp right before the room was created. Consume once,
  // staged as attachments the moment the composer exists.
  const addFiles = useCallback((files: FileList | File[], type: 'image' | 'file' | 'video' | 'audio', archiveStorageId?: string) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setComposerTouched(true);
    const roomLeft = MAX_ATTACHMENTS - attachments.length;
    if (roomLeft <= 0) {
      setErrorMsg(t('attach.max', { max: MAX_ATTACHMENTS }));
      return;
    }
    const accepted: DraftAttachment[] = [];
    let notice: string | null = null;
    for (const file of list) {
      if (accepted.length >= roomLeft) {
        notice = t('attach.overflow', { max: MAX_ATTACHMENTS, left: list.length - accepted.length });
        break;
      }
      let kind = type;
      // A media file picked through the generic File picker (or pasted) still
      // gets the right card: video/audio/images play or preview inline instead
      // of arriving as a dead generic file tile. The original bytes are never
      // touched — this only chooses the card layout.
      if (kind === 'file' && file.type.startsWith('video/')) kind = 'video';
      else if (kind === 'file' && file.type.startsWith('audio/')) kind = 'audio';
      else if (kind === 'file' && file.type.startsWith('image/')) kind = 'image';
      // Oversized images transfer too — they just skip the inline preview
      // (a 400MB RAW decode attempt would freeze the card anyway). The copy
      // below is a heads-up, not a rejection: quality is never compromised.
      if (kind === 'image' && file.size > 100 * 1024 * 1024) {
        kind = 'file';
        notice = t('attach.largeImage', { name: file.name });
      }
      if (file.size > ATTACHMENT_FILE_LIMIT_BYTES) {
        notice = t('attach.tooLarge', { name: file.name, size: ATTACHMENT_FILE_LIMIT_LABEL });
        continue;
      }
      accepted.push({
        id: crypto.randomUUID(),
        type: kind,
        name: file.name,
        size: file.size,
        mimeType: file.type,
        file,
        ...(archiveStorageId && { archiveStorageId }),
        status: 'draft'
      });
    }
    setErrorMsg(notice);
    if (accepted.length > 0) {
      setAttachments(prev => [...prev, ...accepted]);
      setShowAttachmentMenu(false);
    }
  }, [attachments.length, t]);

  const folderIntake = useRef({ addFiles, draftKey, slots: 0 });
  folderIntake.current = { addFiles, draftKey, slots: draftReady ? MAX_ATTACHMENTS - attachments.length : 0 };

  /** The folder picker is only an intake. This function turns its file list
   *  into the pre-generation report; archive bytes are not read here. */
  const prepareFolderArchive = useCallback(async (
    entries: FolderArchiveEntryInput[],
    folderName: string,
    scanIssues: string[] = [],
    controller: AbortController | null = null,
  ) => {
    try {
      if (controller?.signal.aborted) return;
      const archive = await import('../lib/folderArchive.js');
      if (controller?.signal.aborted) return;
      const archiveName = archive.archiveFileName(folderName);
      const session = archive.createFolderArchiveSession(entries, {
        maxFileBytes: ATTACHMENT_FILE_LIMIT_BYTES,
        maxArchiveBytes: ATTACHMENT_FILE_LIMIT_BYTES,
        archiveName,
      });
      const plan = session.review();
      setFolderJob({
        phase: 'review',
        session,
        plan,
        scanIssues,
        progress: { done: 0, total: plan.includedBytes },
        controller,
      });
    } catch {
      setErrorMsg(tRef.current('folder.readFailed'));
      setFolderJob(null);
    }
  }, []);

  const cancelFolderArchive = useCallback(() => {
    setFolderJob((current) => {
      current?.controller?.abort();
      return null;
    });
  }, []);

  const pickFolder = useCallback(async () => {
    if (folderJob) return;
    setComposerTouched(true);
    if (folderSupport === 'webkitdirectory') {
      directoryInputRef.current?.click();
      return;
    }
    if (folderSupport !== 'file-system-access') return;
    try {
      const root = await pickDirectoryHandle();
      if (!root) return;
      const controller = new AbortController();
      setFolderJob({
        phase: 'scanning',
        session: null,
        plan: null,
        scanIssues: [],
        progress: { done: 0, total: 0 },
        controller,
      });
      try {
        const scan = await scanDirectoryHandle(root, { signal: controller.signal });
        await prepareFolderArchive(
          scan.entries,
          root.name || 'folder',
          scan.issues.map((issue) => issue.path),
          controller,
        );
      } catch (error) {
        if ((error as Error | null)?.name !== 'AbortError') setErrorMsg(tRef.current('folder.readFailed'));
        setFolderJob(null);
      }
    } catch {
      setErrorMsg(tRef.current('folder.readFailed'));
    }
  }, [folderJob, folderSupport, prepareFolderArchive]);

  const handleDirectorySelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files) {
      event.target.value = '';
      return;
    }
    const entries = entriesFromDirectoryInput(files);
    void prepareFolderArchive(entries, folderNameFromInput(files));
    event.target.value = ''; // allow picking the same folder again
  }, [prepareFolderArchive]);

  const confirmFolderArchive = useCallback(async () => {
    const job = folderJob;
    if (!job?.session || job.phase !== 'review' || folderBuildRunningRef.current) return;
    if (folderIntake.current.slots <= 0) {
      setErrorMsg(tRef.current('attach.max', { max: MAX_ATTACHMENTS }));
      setFolderJob(null);
      return;
    }
    folderBuildRunningRef.current = true;
    const controller = new AbortController();
    const buildDraftKey = folderIntake.current.draftKey;
    let archiveStorageId: string | undefined;
    setFolderJob({ ...job, phase: 'building', controller, progress: { done: 0, total: job.plan?.includedBytes ?? 0 } });
    try {
      const archive = await job.session.build({
        signal: controller.signal,
        onStorage(id) { archiveStorageId = id; },
        onProgress(done, total) {
          setFolderJob((current) => current?.session === job.session
            ? { ...current, progress: { done, total } }
            : current);
        },
      });
      const intake = folderIntake.current;
      if (!controller.signal.aborted && intake.draftKey === buildDraftKey) {
        if (intake.slots > 0) {
          intake.addFiles([archive], 'file', archiveStorageId);
          archiveStorageId = undefined;
        } else {
          setErrorMsg(tRef.current('attach.max', { max: MAX_ATTACHMENTS }));
        }
      }
      setFolderJob(null);
    } catch (error) {
      if ((error as Error | null)?.name !== 'AbortError') setErrorMsg(tRef.current('folder.failed'));
      setFolderJob(null);
    } finally {
      if (archiveStorageId) void discardDraftArchive(archiveStorageId);
      folderBuildRunningRef.current = false;
    }
  }, [folderJob]);

  useEffect(() => {
    // Shares can arrive after the restored room mounted. Wait for its saved
    // draft first, so asynchronous restoration cannot overwrite the intake.
    if (!draftReady) return;
    const pickUp = () => {
      const w = window as Window & { __stHomeDropFiles?: File[]; __stPendingIntentText?: string };
      const files = w.__stHomeDropFiles ?? [];
      const text = w.__stPendingIntentText ?? '';
      delete w.__stHomeDropFiles;
      delete w.__stPendingIntentText;
      // The room owns the handoff now. Save waiting batches with its draft,
      // not only in globals that disappear on refresh; later shares queue.
      if (files.length || text) setPendingShares(previous => [...previous, { files, text }]);
    };
    pickUp();
    window.addEventListener('sharetext:composer-intent', pickUp);
    return () => window.removeEventListener('sharetext:composer-intent', pickUp);
  }, [draftReady]);
  useEffect(() => {
    if (!draftReady || !pendingShares.length) return;
    const { files, text } = pendingShares[0];
    if (files.length <= MAX_ATTACHMENTS && files.length > MAX_ATTACHMENTS - attachments.length) {
      setErrorMsg(t('shareTarget.waiting'));
      return; // Keep the caption with its waiting files, not this draft.
    }
    if (files.length) addFiles(files, 'file');
    if (text) setInputText(previous => previous ? `${previous}\n${text}` : text);
    setComposerTouched(true);
    setPendingShares(previous => previous.slice(1));
  }, [draftReady, pendingShares, addFiles, attachments.length, t]);
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>, type: 'image' | 'file' | 'video' | 'audio') => {
    if (!e.target.files || e.target.files.length === 0) return;
    addFiles(e.target.files, type);
    e.target.value = ''; // allow picking the same file again after removing
  };
  // Paste-to-stage: a photo or file copied to the clipboard (screenshot,
  // copied image, copied document) lands in the composer strip like any pick —
  // the flow that makes "send a screenshot" feel instant. Plain text pastes
  // are left untouched and go into the message normally.
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (items) {
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== 'file') continue;
        const f = item.getAsFile();
        if (f && f.size > 0) files.push(f);
      }
      if (files.length > 0) {
        e.preventDefault();
        // Classification happens per file inside addFiles (type 'file' promotes
        // each media file to its right card), so mixed pastes just work.
        addFiles(files, 'file');
        return;
      }
    }
    // Plain-text paste — splice the RAW clipboard string in ourselves.
    // Text fidelity: the browser normalizes textarea values (\r\n → \n, per
    // the HTML spec) and legacy executables could also strip them, so the
    // default insertion can silently corrupt a Windows CRLF paste before it
    // is ever sent. clipboardData still holds the original bytes, so we take
    // over insertion: preventDefault stops the browser's lossy edit, state
    // holds the exact clipboard string, and the controlled re-render writes
    // it back to the textarea — exactly what a user edit does.
    const pastedText = e.clipboardData?.getData('text/plain');
    if (typeof pastedText !== 'string') return;
    e.preventDefault();
    const ta = e.currentTarget;
    const start = ta.selectionStart ?? inputText.length;
    const end = ta.selectionEnd ?? start;
    const next = inputText.slice(0, start) + pastedText + inputText.slice(end);
    setInputText(next);
    // Caret lands after the pasted content (textarea is controlled, so the
    // DOM value will be replaced by the next render anyway).
    requestAnimationFrame(() => {
      const pos = start + pastedText.length;
      try { ta.setSelectionRange(pos, pos); } catch { /* detached */ }
    });
  };
  // Drag & drop: classify the first dropped file and stage it like the menu.
  // Text drags count too: dragging a selected snippet, a link, or a whole
  // browser tab is "drop anything" — the composer takes it like a paste.
  // Same-window drags (dragging a shared item OUT of ShareTexts to another app
  // or window) are ignored so the room never hijacks its own drag or leaves
  // the drop veil stuck open.
  useEffect(() => onDragSessionReset(() => {
    dragDepth.current = 0;
    setDragOver(false);
  }), []);
  const dragHasText = (e: React.DragEvent) => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return types.includes('text/plain') || types.includes('text/uri-list');
  };
  const handleDrop = (e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const dt = e.dataTransfer;
    const files = dt?.files;
    if (files && files.length > 0) {
      const first = files[0];
      const type = first.type.startsWith('image/')
        ? 'image'
        : first.type.startsWith('video/')
          ? 'video'
          : first.type.startsWith('audio/')
            ? 'audio'
            : 'file';
      addFiles(files, type);
      return;
    }
    // No files — dropped TEXT or a dragged link: land it in the composer so
    // the user can edit before sending. A dragged link/tab arrives as
    // text/uri-list (possibly with #-comment lines); text covers everything
    // else. A bare URL pasted this way still gets the LINK card on send.
    if (!dt) return;
    const uri = dt.getData('text/uri-list').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))[0] || '';
    const text = dt.getData('text/plain').trim();
    const dropped = uri || text;
    if (!dropped) return;
    const sep = inputText && !/\s$/.test(inputText) ? '\n' : '';
    const next = inputText + sep + dropped;
    setInputText(next);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      try { textareaRef.current?.setSelectionRange(next.length, next.length); } catch { /* detached */ }
    });
  };
  // Single root-layer drop surface: covers header, thread, and composer
  // without double-counting nested enter/leave pairs.
  const handleRootDragEnter = (e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (!e.dataTransfer?.types.includes('Files') && !dragHasText(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  };
  const handleRootDragOver = (e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (e.dataTransfer?.types.includes('Files') || dragHasText(e)) e.preventDefault();
  };
  const handleRootDragLeave = (e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    dragDepth.current = 0;
    setDragOver(false);
  };
  const handleRootDrop = (e: React.DragEvent) => {
    handleDrop(e);
  };
  // The composer confirms contact, not delivery. Receipts and the file's
  // completion stamp own success; queueing locally must not earn a green tick.
  // Reconnect button feedback: true while the reconnect handshake is
  // running, so the button spins and relabels instead of going dead silent.
  // Bounded by a safety timer — requestReconnect's ack has no timeout, and a
  // hung promise must never leave the button permanently disabled.
  const [reconnecting, setReconnecting] = useState(false);
  // The attempt's OUTCOME, honestly: the button's handshake re-seats this
  // device and re-signals the room, but the link only reopens if the peer is
  // still alive to answer. When the feedback window settles and the banner
  // is still up, the room heard nothing back — say so, instead of the old
  // dead-end spinner that returned to an unchanged banner with no word.
  // The attempt memory is a timestamp, not a flip-flop: the connection
  // machinery can flap the banner's inputs mid-attempt (re-seating touches
  // every link state before anything answers), and a memory keyed on the
  // flap would wipe the outcome with it. "We tried and nothing came back"
  // stays true until the room genuinely recovers — recovery is the only
  // thing that clears it.
  const [attemptedAt, setAttemptedAt] = useState<number | null>(null);
  useEffect(() => { if (destinationReady) setAttemptedAt(null); }, [destinationReady]);
  const noAnswer = disconnected && !reconnecting && attemptedAt !== null;
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectingRef = useRef(false);
  const startReconnectFeedback = () => {
    // Re-entrant presses are a no-op — pointerdown AND click can both fire
    // for one gesture, and a restarted clock would spin past the window the
    // outcome copy is waiting for.
    if (reconnectingRef.current) return;
    reconnectingRef.current = true;
    setReconnecting(true);
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    // The window IS the attempt: re-seating answers in under a second, but
    // the peer's re-offer — the thing that actually reopens the link — only
    // arrives in the seconds after. Ending the spin at the ack declared the
    // press finished before the answer could possibly be in, which is what
    // made the button feel like a no-op. When the link does open the banner
    // itself unmounts mid-window, so the full length is only ever seen on
    // the path where the honest end state is "no answer yet".
    reconnectTimerRef.current = setTimeout(() => {
      reconnectingRef.current = false;
      setReconnecting(false);
      setAttemptedAt(Date.now());
    }, 8000);
    void requestReconnect().catch(() => {});
  };
  useEffect(() => () => { if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current); }, []);
  // Pull to refresh in the thread does what the reconnect button does — the
  // same handshake, in place — instead of reloading the page, which threw away
  // the scroll position and anything half-typed. Bounded like the button: an
  // ack that never lands must not leave the ring spinning forever.
  const pullRefresh = useCallback(async () => {
    await Promise.race([
      requestReconnect().catch(() => {}),
      new Promise<void>((resolve) => { setTimeout(resolve, 8000); }),
    ]);
  }, [requestReconnect]);
  // Double-submit guard: the send handler clears state synchronously, but
  // Enter keydown + button click can land in the same tick before the
  // textarea empties — a guard ref makes the second call a no-op. Content
  // is preserved by the guard too: a rejected send never wipes the draft.
  const sendingRef = useRef(false);
  const handleSend = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (sendingRef.current || !draftReady) return;
    if (!inputText.trim() && attachments.length === 0) return;
    if (inputOverTextBudget) {
      // One message, one budget, everywhere. The wire, the outbox and history
      // sync all enforce this same ceiling, so the honest thing is to say it
      // here — a send that cannot arrive whole must never pretend it left.
      setErrorMsg(t('composer.tooLong', { max: formatBytes(MAX_TEXT_BYTES) }));
      return;
    }
    if (!destinationExists) {
      // Nobody has ever joined this room — a send here could never belong
      // to anyone. Keep the draft silently; the composer's empty-room copy
      // is already telling that story.
      return;
    }
    // Past this point a dead channel is fine, by design: sendMessage drops
    // the item into the durable outbox first and the wire second, so what
    // is typed while the peer is away is honestly queued — never lost,
    // never falsely stamped delivered.
    sendingRef.current = true;
    try {
    let queued = false;
    const onQueued = () => { queued = true; };
    if (attachments.length > 0) {
      // Each staged file goes as its own transfer (its own bubble + progress
      // + resume), so 20 files become 20 reliable transfers — not one giant
      // multi-blob message that would restart from zero on any hiccup.
      attachments.forEach((a, i) => {
        const { file, archiveStorageId: _archiveStorageId, ...attachmentMeta } = a;
        void sendMessage(inputText, attachmentMeta, file, i, onQueued, i === 0 ? replyDraft ?? undefined : undefined);
      });
    } else {
      void sendMessage(inputText, undefined, undefined, 0, onQueued, replyDraft ?? undefined);
    }
    if (!queued) return;
    typingSender.current?.stop();
    setInputText('');
    setReplyDraft(null);
    setAttachments([]);
    setShowFormat(false);
    // A device tab stays addressed until the user chooses another tab.
    if (draftKey) void clearDraft(draftKey);
    // Dismiss the on-screen keyboard after sending — on TOUCH only. A
    // desktop click on the send button used to blur the textarea too,
    // killing the type → click → type flow.
    if (isTouchDevice()) textareaRef.current?.blur();
    else textareaRef.current?.focus({ preventScroll: true });
    } finally {
      // The messages are queued (real transfer state lives in the bubbles);
      // the composer itself is free — the guard only blocks same-tick
      // double-fires, not legitimate consecutive sends.
      sendingRef.current = false;
    }
  };
  const inputBytes = useMemo(() => new TextEncoder().encode(inputText).length, [inputText]);
  const isLargeInput = inputBytes > 50000;
  const inputOverTextBudget = inputBytes > MAX_TEXT_BYTES;
  /** Paste-too-big rescue: text over the message budget converts into a .txt
   *  file attachment in one tap — the send the user obviously meant, instead
   *  of dead-ending at a rule. The filename comes from the first line so the
   *  receiver sees "q4-ledger.txt", not "message.txt". */
  const convertOversizeToFile = () => {
    const text = inputText;
    if (!text) return;
    const firstLine = text.split('\n', 1)[0].trim();
    const slug = firstLine.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const file = new File([text], `${slug || 'message'}.txt`, { type: 'text/plain' });
    addFiles([file], 'file');
    setInputText('');
    setErrorMsg(null);
  };
  // Pre-send recognition: when the composer holds exactly one URL (trimmed),
  // the user sees the link chip BEFORE sending — "this will arrive as a
  // tappable link, not a text bubble" is answered while typing, in the same
  // visual vocabulary the receiver will see. Reuses pureLinkUrl so the
  // recognition rule (and sanitization) are identical on both ends.
  const composerLinkUrl = useMemo(() => {
    const t = inputText.trim();
    if (!t || t.length > 2048 || /\s/.test(t)) return null;
    return pureLinkUrl(t);
  }, [inputText]);
  // Copy the selected messages verbatim, in chronological order. Uses the
  // same execCommand fallback as per-message copy.
  const copySelected = async () => {
    const texts = messages.filter(m => selection.has(m.id)).map(m => m.text).filter(x => x.trim());
    if (texts.length === 0) return;
    try {
      await navigator.clipboard.writeText(texts.join('\n\n'));
    } catch {
      setErrorMsg(t('composer.copyFailed'));
    }
    setSelectionCopied(true);
    setTimeout(() => { setSelectionCopied(false); exitSelectMode(); }, 600);
  };
  // Desktop embedded: land focus in the composer the moment the room is
  // CONNECTED (not just mounted) — the right pane mounts while peers are
  // still pairing, and grabbing focus then steals keystrokes from nothing.
  //
  // Mobile standalone: focus too (the user asked for keyboard-on-connect).
  // Browsers only RAISE the keyboard from a live user gesture; the connect
  // moment is usually past one. We still put the caret in the box: on iOS
  // the first additional tap then opens the keyboard with zero extra
  // friction, and the composer reads as "ready to type" on every platform.
  // We never blur afterwards — stealing focus back would undo the benefit.
  const mountedAtRef = useRef(Date.now());
  // The retry chain lives in a ref, NOT in this effect's cleanup: during
  // connect, the canonical live projection can FLAP (true→false→true) while
  // the link settles. An effect-cleanup timer would be cancelled by that first
  // flap and a once-only guard would then block a restart — focus would
  // never land. The chain is instead restart-on-demand: any effect run with
  // a live destination and NO pending chain starts one. That stays correct
  // across live-state flaps AND StrictMode's double-mount (where a
  // once-ref would survive cleanup and eat the second mount's only chance).
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const aliveRef = useRef(true);
  useEffect(() => {
    // Reset on (re)run: React's dev double-mount runs this effect twice on
    // the SAME instance — the first cleanup would otherwise leave the flag
    // false forever and silently kill every retry.
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (focusTimerRef.current) { clearTimeout(focusTimerRef.current); focusTimerRef.current = undefined; }
    };
  }, []);
  useEffect(() => {
    if (!headerHealthy) return;
    if (panelMode !== 'embedded' && panelMode !== 'standalone') return;
    // A chain already counting down? Let it run — re-runs are for flaps.
    if (focusTimerRef.current !== undefined) return;
    // The mount sequence around a fresh connect unmounts/remounts panels
    // (takeover animation, Suspense swap, lazy-chunk load) and ANY of those
    // moves can cancel a single focus() call — or replace the composer node
    // after focus already landed. Retry gently until the caret actually
    // lands (max ~8s — the mobile takeover + lazy ChatView load can settle
    // slower than the old 2.4s window on real devices), then stop. First
    // attempt inside the gesture window may even raise the mobile keyboard.
    const fresh = Date.now() - mountedAtRef.current < 1200;
    let tries = 0;
    const attempt = () => {
      focusTimerRef.current = undefined;
      if (!aliveRef.current) return;
      const el = textareaRef.current;
      // If the user deliberately focused something else (another input, a
      // button), STOP — a longer window must never steal their choice back.
      // Only the churn state (body holding focus) is ours to correct.
      const active = document.activeElement;
      const userChoseElsewhere = active !== null && active !== document.body
        && active !== (el as HTMLTextAreaElement | null)
        && (active as HTMLElement).tagName !== 'HTML';
      if (userChoseElsewhere) return;
      if (el && active !== el) {
        el.focus({ preventScroll: true });
      }
      if (document.activeElement === el || ++tries > 40) return;
      focusTimerRef.current = setTimeout(attempt, 200);
    };
    focusTimerRef.current = setTimeout(attempt, fresh ? 380 : 320);
  }, [panelMode, headerHealthy]);

  return (
    <div
      data-app-state="connected"
      className={cn("st-room relative flex flex-col bg-apple-canvas dark:bg-night-950 font-sans", panelMode === "embedded" ? "h-full" : "h-dvh")}
      style={visibleBottom == null ? undefined : { maxHeight: `max(0px, calc(100% - max(0px, 100dvh - ${visibleBottom}px)))` }}
      // The WHOLE room is the drop surface: header, messages, composer —
      // release anywhere. The messages list keeps its own handlers too;
      // the outer ones catch everything they miss (bubbling makes both
      // fire for drops inside the list, so depth bookkeeping lives on a
      // shared ref and stopPropagation keeps the two layers honest).
      onDragEnter={handleRootDragEnter}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
    >
      {/* Screen-reader live region — invisible, announced on state changes */}
      <div aria-live="polite" role="status" className="sr-only">{announcement}</div>
      {panelMode !== "embedded" && (<>
      {/* Standalone header — the "who am I talking to" bar. The device
          relationship (this device ⇄ partner) is the identity of the room:
          names, live status, and one tap to details (rename, encryption,
          rejoin code). The parent keeps `relative` so the details popover
          anchors just under the bar. */}
      {/* The room's device bar is the top layer of the room, so it carries
          the same lens as the composer below it — the thread between them is
          visibly glass, and the two edges of the room agree. */}
      <div className="relative flex h-14 items-center justify-between gap-2 px-3 sm:px-5 shrink-0 z-30 st-lens">
        <button
          type="button"
          data-testid="connection-details"
          onPointerDown={() => setShowConnectionDetails(!showConnectionDetails)}
          onClick={(e) => { if (e.detail === 0) setShowConnectionDetails(value => !value); }}
          aria-expanded={showConnectionDetails}
          aria-label={t('details.aria')}
          className="flex min-h-11 items-center gap-2 min-w-0 max-w-full rounded-full px-1.5 py-1 -ml-1.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
        >
          {/* Phones show only the PARTNER — the other device is the room's
              identity, and two truncated names + icons cannot share 375px
              with the header controls (they collided before). Your own name
              lives one tap away in the details sheet; sm+ shows the pair. */}
          <span className="hidden sm:shrink-0 sm:flex sm:items-center sm:justify-center w-8 h-8 rounded-[12px] bg-interaction border border-apple-divider text-apple-ink">
            <ThisDeviceIcon className="w-4 h-4" />
          </span>
          <span className="hidden sm:flex flex-col items-start min-w-0 leading-tight">
            <span className="text-[12px] font-medium text-apple-ink dark:text-white truncate max-w-[160px]">
              {session.deviceName}
            </span>
            <span className="flex items-center gap-1 text-[12px] font-medium text-apple-ink-muted dark:text-white/65">
              <span className={cn("w-1.5 h-1.5 rounded-full", roomConnectionDotClass[headerState])} />
              {/* One canonical state label. The fixed minimum width is part
                  of the no-layout-shift contract as the words change. */}
              <span title={headerStatusLabel} className={cn('inline-block w-[14ch] truncate text-start', roomConnectionTextClass[headerState])}>{headerStatusLabel}</span>
            </span>
          </span>
          <ArrowRightLeft className="hidden sm:block w-3.5 h-3.5 shrink-0 text-apple-ink-muted dark:text-white/65" />
          {/* The status is steady once connected. Only an in-progress
              connection earns motion; a healthy room stays quiet to read. */}
          <span className={cn(
            "relative shrink-0 flex items-center justify-center w-8 h-8 rounded-[12px] transition-colors",
            headerState === 'offline-terminal'
              ? "bg-status-warning/10 border border-status-warning/25 text-status-warning"
              : headerState === 'live'
                ? "bg-status-success/10 border border-status-success/20 text-status-success"
                : "bg-black/[0.05] dark:bg-white/[0.06] border border-apple-divider/40 dark:border-white/[0.08] text-apple-ink-muted dark:text-white/65"
          )}>
            {(headerState === 'connecting' || headerState === 'reconnecting') && <span aria-hidden className="absolute inset-0 rounded-[12px] bg-focus/15 st-halo-ring" />}
            <PartnerDeviceIcon className="relative w-4 h-4" />
            {arrivalPulse && !quietMotion && <span key={arrivalPulse} aria-hidden className="st-peer-arrival absolute inset-0 rounded-[12px] bg-ember/20" />}
          </span>
          {/* Count reachable OTHER devices, never this device as a ready seat.
              Each device's name and individual status already live in its tab. */}
          <span className="flex flex-1 items-center gap-1.5 min-w-0">
            <m.span
              key={session.partnerName || 'paired'}
              initial={session.partnerName ? { opacity: 0, y: 3 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
              className={cn(
                'text-[13px] font-medium text-apple-ink dark:text-white truncate min-w-0 shrink-0 sm:max-w-[190px]',
                showRoomCount ? 'hidden sm:inline max-w-full' : 'max-w-[calc(100%_-_1rem)]'
              )}
            >
              {showRoomCount
                ? connectedLabel
                : (others[0]?.name || session.partnerName || t('chat.pairedDevice'))}
            </m.span>
            <span
              aria-hidden
              className={cn(
                'shrink-0 w-1 h-1 rounded-full',
                roomConnectionDotClass[headerState]
              )}
            />
            <span
              data-testid="room-device-count"
              title={headerStatusLabel}
              className={cn(
                // The fixed slot is deliberate: live → away → reconnecting
                // must change information without moving the peer's name or
                // the header controls beside it.
                'inline-block w-[14ch] text-[12px] font-medium truncate',
                roomConnectionTextClass[headerState]
              )}
            >
              {headerStatusLabel}
            </span>
          </span>
        </button>
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {/* Stay badge — tap it to open the details sheet where the toggle
              lives, so mobile can manage Stay Connected from the room bar. */}
          <StayBadge onOpenDetails={() => setShowConnectionDetails(true)} />
          {/* Settings — theme, language, stay connected, reconnection, all in
              one overlay; identical on desktop and mobile. */}
          <IconButton3D label={t('settings.title')} onClick={() => setShowSettings(true)} testId="open-settings">
            <SettingsIcon className="w-[18px] h-[18px]" aria-hidden />
          </IconButton3D>
          {/* Theme lives ONLY in Settings now: the header already carried the
              settings glyph whose sheet owns the theme switch — a second
              toggle beside it duplicated the same control one slot apart. */}
          {/* Two-press inline confirm replaces the old modal: arm fills the
              pill with a danger countdown, second press disconnects. */}
          <button
            type="button"
            data-testid="end-session"
            onClick={() => setConfirmDisconnect(true)}
            aria-label={t('common.disconnectAria')}
            className="flex min-w-11 min-h-11 items-center justify-center gap-1.5 rounded-full font-medium px-3 text-[12px] text-apple-ink-muted hover:text-status-danger hover:bg-status-danger/10 active:scale-[0.97] transition-colors"
          >
            <DisconnectGlyph size={16} />
            <span className="hidden sm:inline">{t('common.disconnect')}</span>
          </button>
        </div>
        <OverlaySheet
          open={showConnectionDetails}
          onClose={() => setShowConnectionDetails(false)}
          label={t('details.aria')}
          maxWidth={420}
          testId="devices-sheet"
        >
          <div className="flex flex-col">
              <h2 id="devices-title" className="mb-3 flex items-center gap-2 pr-9 text-[17px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">
                <ShieldCheck className="h-4 w-4 shrink-0 text-status-success" aria-hidden />
                {t('details.aria')}
              </h2>
              {/* Membership is plural; a legacy partner label isn't a roster. */}
              <div className="grid grid-cols-2 gap-2">
                <div className="flex-1 flex flex-col items-center gap-1 rounded-[12px] bg-apple-parchment border border-apple-divider/60 dark:border-apple-tile-3 p-2.5 min-w-0">
                  <ThisDeviceIcon className="w-5 h-5 text-apple-ink dark:text-white" />
                  {editingName ? (
                    <input
                      autoFocus
                      value={draftName}
                      onChange={e => setDraftName(e.target.value)}
                      onBlur={saveName}
                      onKeyDown={e => {
                        if (e.key === 'Enter') saveName();
                        else if (e.key === 'Escape') { setDraftName(session.deviceName); setEditingName(false); }
                      }}
                      aria-label={t('pair.renameField')}
                      maxLength={32}
                      className="w-full min-h-[44px] text-center text-[16px] sm:text-[12px] font-medium text-apple-ink dark:text-white bg-transparent border-b border-focus/50 outline-none"
                    />
                  ) : (
                    <button
                      onClick={startEditName}
                      title={t('pair.renameTitle')}
                      aria-label={t('pair.renameAria', { name: session.deviceName })}
                      className="group min-h-[44px] min-w-[44px] flex items-center justify-center gap-1 text-[12px] font-medium text-apple-ink dark:text-white hover:text-apple-ink/80 max-w-full"
                    >
                      <span className="truncate max-w-[96px]">{session.deviceName}</span>
                      <Pencil className="w-2.5 h-2.5 opacity-40 group-hover:opacity-100 transition-opacity shrink-0" />
                    </button>
                  )}
                  <span className="text-[12px] font-medium text-apple-ink-muted dark:text-white/65">{t('chat.you')}</span>
                </div>
                {peers.filter(peer => !peer.isSelf).map(peer => {
                  const Icon = deviceIconFor(peer.platform);
                  const deviceState = deriveDeviceConnection(peer);
                  const connected = deviceState === 'live';
                  return <div key={peer.id} data-testid="details-peer" data-connected={connected} className="flex flex-col items-center gap-1 rounded-[12px] bg-apple-parchment border border-apple-divider/60 dark:border-apple-tile-3 p-2.5 min-w-0">
                  <Icon className={cn('w-5 h-5', connected ? 'text-status-success' : 'text-apple-ink-muted')} />
                  <span className="text-[12px] font-medium text-apple-ink dark:text-white truncate max-w-full">
                    {peer.name || t('chat.pairedDevice')}
                  </span>
                  <span className="inline-block min-w-[11ch] text-[12px] font-medium text-apple-ink-muted dark:text-white/65">{t(deviceConnectionLabelKey(peer))}</span>
                </div>;
                })}
              </div>
              {pairingSeedFor(session) && <PairingMini secret={pairingSeedFor(session)!} createdAt={session.createdAt} className="mt-4" />}
              <StayConnectedToggle className="mt-3" />
              <RoomRail className="mt-4 border-t border-apple-divider/60 pt-4 lg:hidden" />
              <div className="mt-3 text-[13px] text-apple-ink-muted dark:text-white/60 leading-relaxed">
                {headerState !== 'live' ? roomDetailLabel :
                  session.connectionType === 'relay' ? t('details.relay') :
                    session.connectionType === 'local' ? t('details.local') :
                      session.connectionType === 'direct' ? t('details.direct') :
                        t('details.connecting')}
              </div>
              {/* The session as a memory, not a socket: when it started.
                  "Today, 7:24 PM" — the room has a beginning people recall. */}
              {startedAtLabel && (
                <div className="mt-1.5 text-[12px] text-apple-ink-muted dark:text-white/65">
                  {t('details.started', { when: startedAtLabel })}
                </div>
              )}
              <div className="text-[12px] text-apple-ink-muted dark:text-white/65 mt-2 pt-2 border-t border-apple-divider/50 dark:border-apple-tile-3">
                {t('details.encryptedNote')}
              </div>
              {/* One-time auto-rename explanation (mobile joiners never see
                  the desktop summary) — dismissible. */}
              {nameNoticeOpen && (
                <div role="status" className="mt-3 flex items-start gap-2 p-2.5 rounded-[12px] bg-apple-parchment border border-apple-divider text-[12px] text-apple-ink-muted dark:text-white/60 leading-snug">
                  <Info className="w-3.5 h-3.5 text-apple-ink dark:text-white shrink-0 mt-px" />
                  <span className="flex-1">{t('pair.autoRename', { name: session.deviceName })}</span>
                  <button
                    type="button"
                    onPointerDown={() => setNameNoticeOpen(false)}
                    onClick={(e) => { if (e.detail === 0) setNameNoticeOpen(false); }}
                    data-testid="dismiss-name-notice"
                    aria-label={t('pair.dismiss')}
                    className="shrink-0 w-7 h-7 -m-1.5 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
          </div>
        </OverlaySheet>
      </div>
      </>)} {/* Connected toast — the "alert" when the other device arrives. */}
      <OfflineBanner inline />
      <DeviceTabs onAddDevice={() => setInviteOpen(true)} />
      <OverlaySheet open={inviteOpen} onClose={() => setInviteOpen(false)} label={t('tabs.add')} maxWidth={420} testId="add-device-sheet">
        <h2 className="text-[20px] font-medium tracking-[-0.02em] pr-9 text-apple-ink dark:text-white">{t('tabs.add')}</h2>
        <p className="mt-2 text-[15px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('tabs.invite')}</p>
        {pairingSeedFor(session) && <PairingMini secret={pairingSeedFor(session)!} createdAt={session.createdAt} className="mt-6" />}
      </OverlaySheet>
      {/* One quiet, scoped notice; an offline tab does not close the room. */}
        {disconnected && (
          <div>
            <div data-testid="disconnect-banner" className="max-w-3xl 2xl:max-w-4xl mx-auto px-4 sm:px-6 py-2 text-[13px] text-status-warning-ink dark:text-status-warning-ink-dark">
              <div className="flex items-center justify-between gap-3">
                <span id="room-offline-notice" role="status" className="min-w-0 break-words">
                  {!deviceOnline ? t('banner.deviceOffline') : disconnectedDeviceName
                    ? t('conn.detail.offline', { name: disconnectedDeviceName })
                    : t('banner.peerGone')}
                  {/* The attempt's outcome, in the same breath: the button
                      never spins back into silence. */}
                  {noAnswer && deviceOnline ? ` ${t('banner.noAnswer')}` : ''}
                </span>
                <button
                  type="button"
                  data-testid="reconnect"
                  onPointerDown={startReconnectFeedback}
                  onClick={(e) => { if (e.detail === 0) startReconnectFeedback(); }}
                  disabled={reconnecting}
                  className="min-h-[44px] px-3 py-1.5 rounded-full text-[13px] font-medium text-apple-ink dark:text-white bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.07] dark:hover:bg-white/[0.1] disabled:opacity-60 transition-colors active:scale-[0.96] shrink-0 flex items-center gap-1.5"
                >
                  {/* In-flight acknowledgment: the arrow spins while the
                      handshake runs and the label says so — a tap always
                      answers within one beat. */}
                  <RefreshCw
                    className={cn("w-3.5 h-3.5", reconnecting && "animate-spin")}
                    aria-hidden="true"
                  />
                  {reconnecting ? t('pair.reconnecting') : t('banner.reconnect')}
                </button>
              </div>
              {/* What the code IS, in plain sight: the old explanation lived
                  only in a hover tooltip, so the phone this banner matters
                  most on showed a bare string of digits. One quiet caption
                  line — visible always, no interaction required. */}
              {pairingSeedFor(session) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-relaxed text-apple-ink-muted/80 dark:text-white/50">
                  <span
                    data-testid="banner-rejoin-code"
                    className="flex shrink-0 items-center font-sans tnum text-[11px] font-medium tracking-widest whitespace-nowrap text-apple-ink dark:text-white bg-black/[0.04] dark:bg-white/[0.06] rounded-full px-2 py-0.5"
                  >
                    <LiveRejoinCode secret={pairingSeedFor(session)!} createdAt={session.createdAt} />
                  </span>
                  <span className="min-w-0">{t('details.rejoinNote')}</span>
                </div>
              )}
            </div>
          </div>
        )}
      <HopRoomOffer ready={partnerLinkHealthy && linkCarriedSomething} partnerName={session.partnerName} />
      {/* Messages */}
      <RoomTransferPill activity={transferActivity} onDismiss={dismissTransferActivity} onReveal={(message) => {
        if (!messageInDeviceTab(message, activeDeviceId)) selectDeviceTab(null);
        requestAnimationFrame(() => {
          // The newly selected thread can start its own follow while mounting.
          // Explicit navigation wins after that handoff, even if it won't move.
          scrollingToEndRef.current = false;
          const card = Array.from<HTMLElement>(scrollRef.current?.querySelectorAll('[data-transfer-message]') ?? [])
            .find(element => element.dataset.transferMessage === message.id);
          card?.scrollIntoView({ block: 'center', behavior: quietMotion ? 'instant' : 'smooth' });
        });
      }} />
      <div className="relative flex-1 min-h-0">
      {/* History sync floats above the thread: it is the one fact about the
          room, not a message in it, so it never occupies layout the arriving
          history would have to push around — and it dismisses itself the
          moment the sync resolves either way. */}
      <HistorySyncIndicator sync={session.historySync} />
      <div
        ref={(el) => {
          scrollRef.current = el;
          if (el && el !== pullEl) setPullEl(el);
        }}
        onScroll={onMessagesScroll}
        onWheel={() => { scrollingToEndRef.current = false; }}
        onTouchStart={() => { scrollingToEndRef.current = false; }}
        onPointerDown={() => { scrollingToEndRef.current = false; }}
        onKeyDown={event => {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) scrollingToEndRef.current = false;
        }}
        className="room-scroll h-full overflow-y-auto p-4 sm:p-6 relative"
      >
        {/* New things land here while you are reading, so the room is one of
            the two places where pulling down means something: it re-opens the
            thread's link and re-syncs it, in place. Only at scrollTop 0, so
            scrolling back through a conversation never triggers it. */}
        <PullToRefresh scroller={pullEl} onRefresh={pullRefresh} />
        {/* min-h-full, not h-full: a short thread should SIT ON the composer
            instead of hanging from the top of the pane with a dead plane
            underneath. min-height (not a fixed height) is what keeps the
            first message reachable once the thread overflows. */}
        <div className="contents"
          role="tabpanel"
          id="device-thread"
          key={activeDeviceId ?? 'all'}
          aria-labelledby={activeDeviceId ? `device-tabs-tab-${activeDeviceId}` : 'device-tabs-tab-all'}
        >
        <div className={cn("max-w-3xl 2xl:max-w-4xl mx-auto flex flex-col", messages.length === 0 ? "h-full" : "min-h-full", selectMode && "pb-24")}>
        <div
          className={cn("flex flex-1 flex-col", messages.length === 0 && "min-h-0")}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label={t('chat.threadAria')}
        >
          {messages.length === 0 ? (
            <div data-testid="room-empty" className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 text-center">
              <div className="my-auto max-w-[340px] py-10">
                <p className="text-[12px] font-medium tracking-[0.01em] text-apple-ink-muted/80 dark:text-white/50">
                  {replyName ? t('chat.empty.dest', { name: replyName }) : t('chat.empty.kinds')}
                </p>
                <h2 className="mt-2 text-[24px] font-medium tracking-[-0.02em] text-apple-ink dark:text-white [text-wrap:balance]">
                  {t('chat.empty.title')}
                </h2>
                <p className="mt-2 text-[14px] leading-relaxed text-apple-ink-muted dark:text-white/65 [text-wrap:pretty]">
                  {inputText.trim() || attachments.length > 0 ? t('chat.empty.staged') : t('chat.empty.body')}
                </p>
                {replyName && !inputText.trim() && attachments.length === 0 && (
                  <p className="mt-4 text-[12px] font-medium text-apple-ink-muted/75 dark:text-white/45">
                    {t('chat.empty.kinds')}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Pushes a short thread to the bottom of the pane. It collapses
                  to 0 the moment the content is taller than the viewport, so
                  it can never clip the first message. */}
              <div aria-hidden className="grow" />
              <AnimatePresence initial={false}>
                {roomMessageGroups(messages, isMultiRoom).map(group => {
                  const { msg: first, idx: firstIndex } = group[0];
                  const sepKey = dateKeyOf(first.timestamp);
                  const showSep = firstIndex === 0 || dateKeyOf(messages[firstIndex - 1].timestamp) !== sepKey;
                  const sepLabel = sepKey === todayKey ? t('time.today') : sepKey === yesterdayKey ? t('time.yesterday') : fmtDayHeading(lang, first.timestamp);
                  return (
                  <React.Fragment key={first.id}>
                    {showSep && (
                      <div aria-hidden="true" data-testid="room-day-separator" className="flex justify-center mt-4 mb-1">
                        <span className="px-3 py-1 rounded-full bg-black/[0.04] dark:bg-white/[0.06] text-[12px] font-medium tracking-wide text-apple-ink-muted dark:text-white/60">
                          {sepLabel}
                        </span>
                      </div>
                    )}
                  <RoomFileGroup messages={group.map(item => item.msg)}>
                  {group.map(({ msg, idx }) => {
                  const prev = idx > 0 ? messages[idx - 1] : undefined;
                  // §19 grouping: a run of messages from one sender is one
                  // block. A five-minute silence breaks the block even when
                  // the sender has not changed, because the time has.
                  const silentFor = prev ? (msg.timestamp - prev.timestamp) / 60000 : Infinity;
                  const showMeta = !prev || prev.sender !== msg.sender || silentFor >= 5;
                  const isLastOwn = msg.id === lastOwnId;
                  return (
                    <React.Fragment key={msg.id}>
                      <MessageCard
                        msg={msg}
                        isLatest={idx === messages.length - 1}
                        showMeta={showMeta}
                        showStateWord={isLastOwn}
                        isGroupStart={idx === 0 || messages[idx - 1].sender !== msg.sender}
                        isGroupEnd={idx === messages.length - 1 || messages[idx + 1].sender !== msg.sender}
                        selectMode={selectMode}
                        selected={selection.has(msg.id)}
                        onToggleSelect={() => toggleSelected(msg.id)}
                        onLongPressStart={enterSelectMode}
                        rovingTabIndex={msg.id === rowTabstopId ? 0 : -1}
                        onRovingNavigate={(delta) => handleRowNavigate(msg.id, delta)}
                        onRovingFocus={() => setRowFocusId(msg.id)}
                        receipt={msg.sender === 'me' && (msg.attachment?.recipients || msg.textRecipients) ? (
                        <RecipientStrip
                          message={msg}
                          recipients={(msg.attachment?.recipients ?? msg.textRecipients)!}
                          nameOf={(id) => peers.find(p => p.id === id)?.name ?? t('picker.unknownDevice')}
                          onRetry={(mid, rid) => { void retryRecipient(mid, rid); }}
                          onCancel={cancelRecipient}
                          onPause={(mid, rid) => pauseTransfer(mid, rid)}
                          onResume={(mid, rid) => resumeTransferById(mid, rid)}
                          focusedDeviceId={activeDeviceId}
                        />
                        ) : undefined}
                      />
                    </React.Fragment>
                  );
                })}
                  </RoomFileGroup>
                  </React.Fragment>
                );
                })}
              </AnimatePresence>
            </>
          )}
        </div>
          {/* Typing changes in place; keep its live status outside the additions-only message log. */}
          <div className="min-h-10 shrink-0 flex items-center pt-2" data-testid="typing-slot" role="status" aria-live="polite" aria-atomic="true" aria-relevant="additions text">
            {peerTyping && <TypingGhostBubble align="left" label={peerTypingLabel} />}
          </div>
          <AnimatePresence>
            {showJump && (
              <m.button
                initial={{ opacity: 0, y: 8, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.9 }}
                transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
                onPointerDown={jumpToLatest}
                onClick={(e) => { if (e.detail === 0) jumpToLatest(); }}
                className="self-center flex items-center gap-1.5 px-4 py-2 rounded-full bg-apple-ink dark:bg-white text-white dark:text-night-900 shadow-float text-[13px] font-medium active:scale-[0.97] transition-motion"
              >
                <ChevronDown className="w-3.5 h-3.5" /> {t('chat.newMessage')}
              </m.button>
            )}
          </AnimatePresence>
          <div ref={messagesEndRef} />
        </div>
        </div>
      </div>
        {/* Selection-mode floating bar (bencho selection list): count, copy,
            exit. Outside the scroller; the log reserves space beneath it. */}
        <AnimatePresence>
          {selectMode && (
            <m.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
              role="toolbar"
              aria-label={t('select.title')}
              data-testid="selection-bar"
              className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1 px-1.5 py-1.5 rounded-full bg-apple-ink dark:bg-white text-white dark:text-night-900 shadow-float"
            >
              <span className="pl-2.5 pr-1 text-[13px] font-medium whitespace-nowrap">
                {selectionCopied ? t('select.copied') : t('select.selectedCount', { count: selection.size })}
              </span>
              <button
                type="button"
                onClick={copySelected}
                disabled={selection.size === 0}
                className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-full bg-white/15 dark:bg-black/10 text-[12px] font-medium disabled:opacity-40 active:scale-[0.97] transition-motion"
              >
                <Copy className="w-3.5 h-3.5" /> {t('select.copySelected')}
              </button>
              <button
                type="button"
                onClick={exitSelectMode}
                aria-label={t('select.clear')}
                className="flex items-center justify-center w-11 h-11 rounded-full hover:bg-white/15 dark:hover:bg-black/10 active:scale-[0.97] transition-motion"
              >
                <X className="w-4 h-4" />
              </button>
            </m.div>
          )}
        </AnimatePresence>
        {dragOver && (
          <div className="absolute inset-0 z-20 m-2 rounded-[24px] border-2 border-dashed border-ember dark:border-azure-400 bg-interaction pointer-events-none flex items-center justify-center">
            <div className="flex flex-col items-center gap-2 px-8 py-6 bg-white dark:bg-surface-dark rounded-[24px] border border-apple-divider dark:border-white/10">
              <div className="w-12 h-12 rounded-full bg-interaction flex items-center justify-center">
                <ArrowUp className="w-5 h-5 text-apple-ink dark:text-white" />
              </div>
              <span className="text-[16px] font-medium text-apple-ink dark:text-white">{t('chat.drop.title')}</span>
              <span className="text-[13px] text-apple-ink-muted dark:text-white/65">{t('chat.drop.subtitle')}</span>
            </div>
          </div>
        )}
      </div>
      {/* Input Area — on phones the composer floats just above the bottom
          edge (breathing room + safe area) instead of gluing to it, where
          thumbs and browser chrome crowd it. */}
      <div className="p-3 sm:p-5 bg-white/85 dark:bg-night-900/92 border-t border-black/[0.06] dark:border-white/[0.04] shadow-[0_-12px_28px_-20px_rgba(31,27,21,0.45)] dark:shadow-[0_-12px_30px_-18px_rgba(0,0,0,0.75)] z-10 pb-[max(env(safe-area-inset-bottom),10px)] sm:pb-5 relative">
        <form onSubmit={handleSend} onKeyDown={event => {
          if (event.key === 'Escape' && showFormat && !showAttachmentMenu) {
            event.preventDefault();
            event.stopPropagation();
            closeFormatting();
          }
        }} inert={!draftReady || undefined} aria-busy={!draftReady} className="max-w-3xl 2xl:max-w-4xl mx-auto flex flex-col gap-2">
          {/* Multi-device recipient row — visible the moment the room has
              more than one other device. The user always knows WHERE content
              will go BEFORE pressing send; one-recipient rooms never see it. */}
          {!activeDeviceId && others.length >= 2 && (
            <div className="relative" data-testid="recipient-row">
              <RecipientSummary
                peers={peers}
                selected={recipients}
                onOpen={() => setPickerOpen(o => !o)}
                onRemove={toggleRecipient}
              />
              <AnimatePresence>
                {pickerOpen && (
                  <m.div
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.18 }}
                    className="absolute bottom-full left-0 right-0 mb-2 z-40"
                  >
                    <DevicePicker
                      peers={peers}
                      selected={recipients}
                      onToggle={toggleRecipient}
                      onSelectAll={selectAllRecipients}
                      onClear={clearRecipients}
                      onClose={() => setPickerOpen(false)}
                    />
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          )}
          <AnimatePresence>
            {errorMsg && (
              <m.div role="alert" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                <div data-testid="error-message" className="px-4 py-3 bg-status-danger/10 text-status-danger text-[16px] font-medium rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" /> {errorMsg}
                </div>
              </m.div>
            )}
          </AnimatePresence>
          {/* Oversize rescue — proactive on every viewport the moment the
              draft crosses the budget, not after a failed send attempt. The
              rule is stated once and the way out is one tap: the text becomes
              the .txt file the user obviously meant to send. */}
          {inputOverTextBudget && (
            <div data-testid="composer-oversize-offer" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 rounded-xl bg-status-warning/10 dark:bg-status-warning/15" role="status">
              <span className="flex-1 min-w-[10rem] text-[13px] font-medium leading-snug text-status-danger-ink dark:text-status-danger-ink-dark">
                {t('composer.tooLong', { max: formatBytes(MAX_TEXT_BYTES) })}
              </span>
              <button
                type="button"
                data-testid="composer-send-as-file"
                onClick={convertOversizeToFile}
                className="shrink-0 min-h-[36px] px-3 rounded-full bg-apple-ink text-white text-[13px] font-semibold transition-transform duration-150 active:scale-[0.97] dark:bg-white dark:text-apple-ink"
              >
                {t('composer.sendAsFile')}
              </button>
            </div>
          )}
          {/* Payload size readout — appears once the composer holds ≥1 KB so
              multi-KB pastes get honest feedback; ≥50 KB marks a large
              payload (it will travel chunked over the wire). */}
          {inputText.length >= 1024 && (
            <div className="hidden sm:flex items-center justify-end gap-1.5 text-[12px] font-medium text-apple-ink-muted dark:text-white/65 px-1" aria-live="polite">
              {isLargeInput && (
                <span className="text-apple-ink dark:text-white font-medium">{t('composer.largePayload')}</span>
              )}
              <span className={cn('tnum', isLargeInput && 'font-medium', inputOverTextBudget && 'text-status-danger-ink dark:text-status-danger-ink-dark')}>{formatBytes(inputBytes)}</span>
            </div>
          )}
          <div className="relative">
            <input type="file" ref={imageInputRef} accept="image/*" multiple className="hidden" onChange={(e) => handleFileSelect(e, 'image')} />
            <input type="file" ref={videoInputRef} accept="video/*" multiple className="hidden" onChange={(e) => handleFileSelect(e, 'video')} />
            <input type="file" ref={audioInputRef} accept="audio/*" multiple className="hidden" onChange={(e) => handleFileSelect(e, 'audio')} />
            <input type="file" ref={fileInputRef} multiple className="hidden" onChange={(e) => handleFileSelect(e, 'file')} />
            {folderSupport === 'webkitdirectory' && (
              <input
                type="file"
                ref={directoryInputRef}
                multiple
                className="hidden"
                onChange={handleDirectorySelect}
                {...({ webkitdirectory: '' } as Record<string, string>)}
              />
            )}
          </div>
          {/* Composer — one calm row: a circular + beside the input pill.
              The pill (and the + with it) sits above the attachment panel's
              full-screen backdrop while the menu is open, so the dismissal
              click is never eaten. */}
          <div className={cn("relative flex items-end gap-2", showAttachmentMenu ? "z-[45]" : "z-20")}>
            <AttachmentTrigger isOpen={showAttachmentMenu} onToggle={() => setShowAttachmentMenu(open => !open)} buttonRef={plusButtonRef} />
            {/* No `layout` here: the pill resizes on every keystroke (auto-grow
                textarea), and FLIP measurement per keystroke was real jank on
                phones. Attachment previews keep their own small layout anims. */}
            {/* The composer is CHROME, not content — it floats over the
                thread, so it is the one surface in the room that should read
                as glass (st-lens). Same material as the header cluster: the
                messages scroll UNDER it and tint it, which is the point. */}
            {/* The composer is CHROME, not content — it floats over the
                thread, so it wears the lens. `st-lens-quiet` because it sits
                ON an animating list: a backdrop blur here re-samples the
                region under the bar on every message frame and took INP from
                ~100ms to as much as 2000ms (measured, verify-quality). The
                rim, specular and graded fill cost a single paint and read
                the same at this size; the blur stays on static chrome. */}
            <m.div className="relative flex-1 min-w-0 rounded-[24px] st-lens st-lens-quiet overflow-visible focus-within:outline-2 focus-within:outline-focus focus-within:outline-offset-2 transition-shadow">
            <ShortcutHints />

            {/* Multi-attachment preview strip — up to 20 files, each with a
                circular remove button that's always visible and tappable. */}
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
                          {a.type === 'video' && a.file && previewUrls.has(a.id) ? (
                            <div className="relative w-[88px] h-[88px] sm:w-[104px] sm:h-[104px] rounded-[12px] overflow-hidden bg-black border border-apple-divider dark:border-apple-tile-3 shadow-sm">
                              <video src={previewUrls.get(a.id)} muted playsInline preload="metadata" className="w-full h-full object-cover" />
                              <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                <span className="w-6 h-6 rounded-full bg-black/60 flex items-center justify-center">
                                  <Play className="w-3 h-3 text-white ml-0.5" />
                                </span>
                              </span>
                            </div>
                          ) : a.type === 'image' && a.file && previewUrls.has(a.id) ? (
                            <div className="w-[88px] h-[88px] sm:w-[104px] sm:h-[104px] rounded-[12px] overflow-hidden bg-apple-canvas dark:bg-black border border-apple-divider dark:border-apple-tile-3 shadow-sm">
                              <img src={previewUrls.get(a.id)!} alt={a.name} draggable={false} className="w-full h-full object-cover" />
                            </div>
                          ) : (
                            <div className="w-[88px] h-[88px] sm:w-[104px] sm:h-[104px] rounded-[12px] bg-apple-parchment dark:bg-surface-dark-2 border border-apple-divider dark:border-apple-tile-3 flex flex-col items-center justify-center gap-0.5 p-1.5">
                              <FileTypeIcon name={a.name} mimeType={a.mimeType} size={15} />
                              <span className="text-[12px] font-medium text-apple-ink dark:text-white truncate max-w-full">{a.name}</span>
                              <span className="text-[9px] text-apple-ink-muted">{formatBytes(a.size)}</span>
                            </div>
                          )}
                          <RemoveAttachmentButton onClick={() => {
                            discardDraftArchives([a]);
                            setAttachments(prev => prev.filter(x => x.id !== a.id));
                            if (!pointerIntent) plusButtonRef.current?.focus({ preventScroll: true });
                          }} />
                        </MotionSurface>
                      ))}
                    </AnimatePresence>
                  </div>
                  <p className="text-[12px] font-normal text-apple-ink-muted mt-1">
                    {t('attach.count', { count: attachments.length, max: MAX_ATTACHMENTS })}
                  </p>
                </MotionSurface>
              )}
            </AnimatePresence>
            {/* One centerline: the pill row is items-center and the textarea's
                padding is symmetric, so +, input, and send all share an exact
                optical center at every height (1 line or grown) — and the
                single-line pill is a tight 44px, not a padded 51px. The send
                button hugs the pill's right edge (5px optical margin, same as
                iMessage) instead of floating mid-pill. */}
            {/* Pre-send link recognition: when the text is exactly one URL,
                a compact chip above the input mirrors the receiver's LinkCard
                (same host identity, same sanitize rule). It says "this will
                arrive as a link" — the question a user typing a URL used to
                carry unanswered until the other screen lit up. */}
            <AnimatePresence>
              {composerLinkUrl && (
                <MotionSurface
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, transition: { duration: 0 } }}
                  transition={{ duration: DUR.micro / 1000, ease: EASE.out }}
                  data-testid="composer-link"
                  className="overflow-hidden"
                >
                  <div aria-hidden="true" className="flex items-center gap-2 mx-3 mt-2.5 mb-1 rounded-[12px] px-2.5 py-1.5 bg-interaction border border-apple-divider dark:border-white/10">
                    <Link2 className="w-3.5 h-3.5 text-apple-ink shrink-0" />
                    <span className="text-[12px] font-medium text-apple-ink truncate">{(() => { try { return new URL(composerLinkUrl).host; } catch { return composerLinkUrl; } })()}</span>
                    <span className="text-[12px] font-medium text-apple-ink-muted dark:text-white/65 truncate flex-1 min-w-0" dir="ltr">{composerLinkUrl}</span>
                  </div>
                </MotionSurface>
              )}
            </AnimatePresence>
            {/* Formatting is opt-in and leaves with a send or dismissal,
                so the composer stays a single quiet
                pill for the common case (type, send). Four 44px keys, each
                with its own accessible name; the same four glyphs the demo's
                laptop screen shows, because it IS this editor. */}
            <AnimatePresence>
              {showFormat && (
                <MotionSurface
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, transition: { duration: 0 } }}
                  transition={{ duration: DUR.micro / 1000, ease: EASE.out }}
                  className="overflow-hidden"
                >
                  <div
                    role="group"
                    aria-label={t('edit.group')}
                    data-testid="composer-format"
                    className="flex items-center gap-0.5 px-1.5 pt-1.5"
                  >
                    {([
                      ['bold', t('edit.bold'), <span key="b" className="text-[16px] font-bold leading-none">B</span>, [modKey, 'B']],
                      ['italic', t('edit.italic'), <span key="i" className="text-[16px] font-medium italic leading-none">I</span>, [modKey, 'I']],
                      ['code', t('edit.code'), <span key="c" className="font-sans text-[12px] leading-none">{'</>'}</span>, [modKey, 'E']],
                      ['list', t('edit.list'), <span key="l" className="text-[16px] leading-none">≡</span>, [modKey, '⇧', 'L']],
                    ] as const).map(([kind, label, glyph, keys]) => (
                      <Tooltip key={kind} label={label} keys={[...keys]}>
                        <button
                          type="button"
                          aria-label={label}
                          data-testid={`format-${kind}`}
                          onClick={() => applyFormatting(kind)}
                          className="w-11 h-11 rounded-[12px] flex items-center justify-center text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity]"
                        >
                          {glyph}
                        </button>
                      </Tooltip>
                    ))}
                    <button
                      type="button"
                      aria-label={t('common.close')}
                      onClick={closeFormatting}
                      className="ml-auto w-11 h-11 rounded-[12px] flex items-center justify-center text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </MotionSurface>
              )}
            </AnimatePresence>
            {/* items-end, not items-center: the input grows UPWARD, so the
                send circle must hold the bottom edge it had at one line.
                Centring it in a grown row walked it 65px up the screen the
                longer the message got (verify-composer measures this). */}
            {replyHint && (
              <span id="composer-reply-hint" className="sr-only">
                {replyHint}
              </span>
            )}
            {/* The slot is always reserved, so live → away → reconnecting
                changes words without moving the composer or the thread. */}
            <div className="min-h-[18px] px-4 pb-1 text-center" aria-live="polite">
              {composerConnectionHint && (
                <span
                  id="composer-connection-hint"
                  data-testid="composer-connection-hint"
                  title={composerConnectionHint}
                  className="block truncate text-[11px] leading-[18px] text-apple-ink-muted dark:text-white/60"
                >
                  {composerConnectionHint}
                </span>
              )}
            </div>
            {replyDraft ? (
              // The reply context strip: what you're answering, one tap to
              // drop it. It never steals the draft — cancelling keeps text.
              <div data-testid="composer-reply-strip" className="mx-4 mb-1 flex items-center gap-2 rounded-xl bg-apple-gray-6/80 dark:bg-white/[0.07] px-3 py-2">
                <div className="min-w-0 flex-1 border-l-2 border-apple-blue pl-2">
                  <span className="block truncate text-[12px] italic text-apple-ink-muted dark:text-white/60">{replyDraft.preview}</span>
                </div>
                <button
                  type="button"
                  data-testid="composer-reply-cancel"
                  aria-label={t('cancel')}
                  onClick={() => setReplyDraft(null)}
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-apple-ink-muted active:opacity-60 dark:text-white/60"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : null}
            <MessageComposer
              inputRef={textareaRef}
              input={{
                'data-testid': 'composer',
                value: inputText,
                // Match native editability to the asynchronous draft gate.
                disabled: !draftReady,
                onChange: (e) => {
                  const value = e.target.value;
                  setComposerTouched(true);
                  setInputText(value);
                  if (value.trim()) typingSender.current?.pulse();
                  else typingSender.current?.stop();
                },
                onBlur: () => typingSender.current?.stop(),
                onPaste: (e) => { setComposerTouched(true); handlePaste(e); },
                onKeyDown: (e) => {
                  // ArrowUp in an empty composer edits your newest message —
                  // the one keyboard shortcut every chat user already knows.
                  if (e.key === 'ArrowUp' && !inputText) {
                    const lastOwn = [...messages].reverse().find((m) => m.sender === 'me' && !m.attachment);
                    if (lastOwn) {
                      e.preventDefault();
                      window.dispatchEvent(new CustomEvent('sharetexts:edit-message', { detail: lastOwn.id }));
                      return;
                    }
                  }
                  // Formatting shortcuts, the ones every editor shares.
                  if ((e.metaKey || e.ctrlKey) && !e.altKey) {
                    const k = e.key.toLowerCase();
                    if (k === 'b') { e.preventDefault(); applyFormatting('bold'); return; }
                    if (k === 'i') { e.preventDefault(); applyFormatting('italic'); return; }
                    if (k === 'e') { e.preventDefault(); applyFormatting('code'); return; }
                    if (k === 'l' && e.shiftKey) { e.preventDefault(); applyFormatting('list'); return; }
                  }
                  // Never send while an IME composition is active (Hindi,
                  // Chinese, Japanese, Korean…): Enter there commits the
                  // candidate, it doesn't submit the message.
                  if (e.key === 'Enter' && !e.shiftKey && !isTouchDevice() && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                    e.preventDefault();
                    handleSend(e);
                  }
                },
                // After something has genuinely arrived and before this
                // device answers, say the quiet part in the composer itself:
                // receiving did not end the exchange. Once the person types,
                // the placeholder yields to the text; once they send, the
                // ordinary destination hint returns.
                placeholder: replyHint
                  ?? (activeDevice || (!isMultiRoom && session.partnerName)
                    ? t('composer.to', { name: activeDevice?.name ?? session.partnerName })
                    : t('composer.placeholderShort')),
                'aria-label': t('composer.aria'),
                'aria-describedby': [disconnected ? 'room-offline-notice' : null, composerConnectionHint ? 'composer-connection-hint' : null, replyHint ? 'composer-reply-hint' : null].filter(Boolean).join(' ') || undefined,
                'aria-keyshortcuts': 'Enter Control+V Meta+V',
                title: t('composer.title'),
              }}
              onSend={handleSend}
              sendDisabled={!draftReady || !destinationExists || inputOverTextBudget || (!inputText.trim() && attachments.length === 0)}
              sendLabel={t('composer.send')}
              sendTestId="send"
            />

            </m.div>
          {/* Anchored to this row (absolute, above the +) — mounts instantly
              with isOpen, immune to the open/close race. */}
          <AttachmentPanel
            isOpen={showAttachmentMenu}
            onFormatting={() => setShowFormat(true)}
            onClose={() => setShowAttachmentMenu(false)}
            folderAvailable={folderSupport !== 'none'}
            onSelectFolder={() => void pickFolder()}
            onSelectType={(type) => {
              // Trigger the matching hidden input in ChatView
              if (type === 'image') imageInputRef.current?.click();
              else if (type === 'video') videoInputRef.current?.click();
              else if (type === 'audio') audioInputRef.current?.click();
              else fileInputRef.current?.click();
            }}
            buttonRef={plusButtonRef}
          />
          </div>
        </form>
      </div>
      {/* Settings — theme, language, stay connected, reconnection. */}
      {/* Keep the parent sheet mounted so Saved can return focus to its
          opener, just like Settings' other nested sheets. */}
      <SettingsOverlay open={showSettings} onClose={() => setShowSettings(false)} onOpenSaved={() => setShowSaved(true)} />
      <React.Suspense fallback={null}>
        <SavedItemsOverlay open={showSaved} onClose={() => setShowSaved(false)} />
      </React.Suspense>
      <FolderArchiveSheet
        open={Boolean(folderJob)}
        phase={folderJob?.phase ?? 'scanning'}
        plan={folderJob?.plan ?? null}
        scanIssues={folderJob?.scanIssues ?? []}
        progress={folderJob?.progress ?? { done: 0, total: 0 }}
        onConfirm={() => void confirmFolderArchive()}
        onCancel={cancelFolderArchive}
      />
      {/* Apple-style bottom-sheet confirmation before really ending the session. */}
      <ConfirmSheet
        open={confirmDisconnect}
        title={t('common.disconnect')}
        body={session.messages.some(isActiveTransfer) ? t('end.activeBody') : t('end.body')}
        confirmLabel={t('common.disconnect')}
        cancelLabel={t('cancel')}
        onConfirm={() => { setConfirmDisconnect(false); closeSession(); }}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </div>
  );
}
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
/** Live rejoin code for the disconnect banner — same TOTP the connect screen
 *  shows, ticking with the 30s window so the code on the waiting device is
 *  always the one a returning device should enter in Receive. */
function LiveRejoinCode({ secret, createdAt }: { secret: string, createdAt?: number }) {
  const [code, setCode] = useState(() => generateTOTP(secret, createdAt));
  useEffect(() => {
    const t = setInterval(() => setCode(generateTOTP(secret, createdAt)), 1000);
    return () => clearInterval(t);
  }, [secret, createdAt]);
  return <>{code.slice(0, 3)}&thinsp;{code.slice(3)}</>;
}

/** Compact live pairing code — used inside Connection details, so a dropped
 *  device can rejoin without reopening the Connect screen, without exposing
 *  the code continuously on screen. Re-ticks every second. */
function PairingMini({ secret, createdAt, className }: { secret: string, createdAt?: number, className?: string }) {
  const { t } = useI18n();
  const [code, setCode] = useState(() => generateTOTP(secret, createdAt));
  const [remaining, setRemaining] = useState(() => getTOTPRemainingSeconds(createdAt));
  useEffect(() => {
    const t = setInterval(() => {
      setCode(generateTOTP(secret, createdAt));
      setRemaining(getTOTPRemainingSeconds(createdAt));
    }, 1000);
    return () => clearInterval(t);
  }, [secret, createdAt]);
  return (
    <div className={cn("rounded-[12px] bg-apple-parchment/60 dark:bg-apple-tile-1 border border-apple-divider/60 dark:border-apple-tile-3 p-3", className)}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-[13px] font-medium tracking-normal text-apple-ink-muted">{t('details.rejoinLabel')}</span>
        <span className={cn("text-[12px] font-medium tnum", remaining <= 3 ? "text-status-danger" : "text-apple-ink-muted")}>
          {Math.ceil(remaining)}s
        </span>
      </div>
      <div className="flex justify-between gap-1">
        {code.split('').map((d, i) => (
          <React.Fragment key={i}>
            <span className="flex-1 aspect-[3/4] bg-white dark:bg-black rounded-[8px] border border-apple-divider/50 dark:border-apple-tile-3 flex items-center justify-center st-code text-[16px] font-medium text-apple-ink dark:text-white">
              {d}
            </span>
            {i === 2 && <span className="w-1.5" />}
          </React.Fragment>
        ))}
      </div>
      <p className="text-[12px] text-apple-ink-muted mt-2 leading-snug">
        {t('details.rejoinNote')}
      </p>
    </div>
  );
}
