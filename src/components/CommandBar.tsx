import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pairingSeedFor } from '../types';
import { useSession } from '../lib/SessionContext';
import { copyText } from '../lib/clipboard';
import { useTheme } from '../lib/theme';
import { LANGS, useI18n } from '../lib/i18n';
import { navigateInApp } from '../lib/navigation';
import { fmtTime, localeOf } from '../lib/format';
import { NumberTicker } from './NumberTicker';
import { cn, sanitizeFilename, shortCodeOf } from '../lib/utils';
import { AlloSymbol } from './AlloSymbol';
import {
  Send, Download, QrCode, Link as Link2, Copy,
  RefreshCw, LogOut, Smartphone,
  Sun, Moon, FileText,
  Info, Clock, Keyboard, Paperclip, Bookmark,
  MessageSquare, Zap, Settings,
} from 'lucide-react';
import { Gauge, Activity, Languages } from 'lucide-react';
import { IconButton3D } from './IconButton3D';
import { generateTOTP } from '../lib/totp';
import { metricsSnapshot, clearTransferMetrics, type TransferRecord } from '../lib/transferMetrics';
import { formatBytes } from '../lib/utils';
import { useRoomRuntime } from '../lib/session/RoomRuntime';
import { getNetStats, describeRoute } from '../lib/netStats';
import { useScrollFade } from '../lib/useScrollFade';
import { useRoomList } from '../lib/useRoomList';
import { roomConnectionLabelKey } from '../lib/roomConnection';

/**
 * CommandBar — the app's whole surface, one ⌘K away.
 *
 * Reliability contract: actions are REAL callbacks (create/join/copy/disconnect
 * via SessionContext + theme via useTheme) — no DOM scraping. The overlay
 * closes on backdrop click only; rows are plain buttons whose click handlers
 * always run before any teardown. Keyboard-first (⌘K/Ctrl+K, ↑↓, Enter, Esc)
 * with full pointer support; focus is trapped while open.
 */

interface Cmd {
  id: string;
  label: string;
  group: string;
  hint?: string;
  icon: React.ReactNode;
  keywords?: string;
  run: () => void;
  /** Submenu entry (language picker) opens a panel instead of running. */
  opensSub?: boolean;
}

/** Tiny fuzzy match: every query char appears in order (case-insensitive). */
function fuzzy(needle: string, hay: string): boolean {
  let i = 0;
  const h = hay.toLowerCase();
  for (const ch of needle.toLowerCase()) {
    i = h.indexOf(ch, i);
    if (i === -1) return false;
    i += 1;
  }
  return true;
}

export interface CommandBarProps {
  /** Controlled open state; uncontrolled when omitted. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Temporary Spaces are owned by the landing screen's own state, so the
   *  palette asks for them through a real callback instead of guessing at
   *  the DOM (the file's contract: every action is a real handler). */
  onSpace?: (which: 'create' | 'join') => void;
  onEditDeviceName?: () => void;
  onSettings?: () => void;
  /** Open the root's Cancel-first confirmation; never disconnect directly. */
  onDisconnect?: () => void;
  /** Personal/discovery surfaces are owned by the root screen; expose them
   *  through the same explicit callback contract as Spaces. */
  onSettings?: () => void;
  onSaved?: () => void;
  onDevices?: () => void;
  onNearby?: () => void;
  /** True only when the room composer is actually mounted. Pairing screens
   *  have a room id but no composer, so they must not offer dead actions. */
  composerAvailable?: boolean;
}

export function CommandBar({ open: openProp, onOpenChange, onSpace, onEditDeviceName, onSettings, onDisconnect, onSaved, onDevices, onNearby, composerAvailable = false }: CommandBarProps = {}) {
  const { t, lang, setLang } = useI18n();
  const { session, roomConnection, createSession, requestReconnect, retryText, retryTransfer } = useSession();
  const { rooms, hasMultiple, selectRoom } = useRoomList();
  const { resolved, setChoice } = useTheme();
  const [internalOpen, setInternalOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const open = openProp ?? internalOpen;
  const setOpen = useCallback((v: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof v === 'function' ? (v as (p: boolean) => boolean)(openProp ?? internalOpen) : v;
    if (onOpenChange) onOpenChange(next);
    else setInternalOpen(next);
  }, [onOpenChange, openProp, internalOpen]);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [subOpen, setSubOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // This frequent keyboard surface opens and closes without choreography.
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const inRoom = !!session.roomId;

  // Command availability follows the canonical projection: temporary absence
  // still allows queue-compatible actions, but only a live usable link counts
  // as "connected" for actions that need an answer now.
  const connected = roomConnection.state === 'live';

  // The Ctrl/⌘+K chord is owned by the HOST view, not here: this palette
  // mounts lazily on first open, so a listener inside it could never perform
  // the first open — the shortcut would be dead until the mouse opened it.
  // (The host's listener toggles; it captures the chord even while typing,
  // which is GitHub/Slack palette grammar.)

  // Focus the input on open; restore focus on close.
  useEffect(() => {
    if (open) {
      prevFocusRef.current = document.activeElement as HTMLElement;
      setQuery('');
      setIndex(0);
      pointerRef.current = null;
      setSubOpen(false);
      setStatsOpen(false);
      setDiagOpen(false);
      setShortcutsOpen(false);
      const raf = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    prevFocusRef.current?.focus?.();
    prevFocusRef.current = null;
  }, [open]);

  const close = useCallback(() => setOpen(false), [setOpen]);
  // Returning from a submenu remounts the combobox. Focus must make the same
  // round trip the visual surface does; otherwise the keyboard user comes
  // back to a palette whose only key target is no longer focused.
  const backToCommands = useCallback(() => {
    setSubOpen(false);
    setStatsOpen(false);
    setDiagOpen(false);
    setShortcutsOpen(false);
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }, []);

  // Escape closes submenu first, then the bar. (No capture-phase pointerdown
  // closer — that was swallowing row clicks. The backdrop handles outside.)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (subOpen || statsOpen || diagOpen || shortcutsOpen) backToCommands();
        else close();
      } else if (e.key === 'ArrowLeft' && (subOpen || statsOpen || diagOpen || shortcutsOpen)) {
        e.preventDefault();
        backToCommands();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, subOpen, statsOpen, diagOpen, shortcutsOpen, close, backToCommands]);

  const commands = useMemo<Cmd[]>(() => {
    const list: Cmd[] = [];
    const w = window as Window & {
      __stCommandSend?: () => void;
      __stCommandReceive?: () => void;
      __stFocusComposer?: () => void;
      __stOpenAttachmentMenu?: () => void;
    };
    if (!inRoom) {
      list.push(
        {
          id: 'send', label: t('home.send'), group: t('command.group.actions'),
          hint: t('home.sendHint'),
          icon: <Send className="w-4 h-4" />, keywords: 'create room start new session host share',
          run: () => {
            // Same handler as the hero button (panel-mode flips to 'sending'
            // immediately, so the "Creating room…" state is visible the
            // instant ⌘K closes). The hook is registered by SingleScreenApp;
            // createSession is the direct fallback when it isn't mounted.
            if (w.__stCommandSend) w.__stCommandSend();
            else void createSession();
          },
        },
        {
          id: 'receive', label: t('home.receive'), group: t('command.group.actions'),
          hint: t('home.receiveHint'),
          icon: <Download className="w-4 h-4" />, keywords: 'join enter code pair',
          run: () => {
            // Same handler as the hero Receive button — one panel-mode path.
            w.__stCommandReceive?.();
          },
        },
        {
          id: 'qr', label: t('create.showQr'), group: t('command.group.actions'),
          icon: <QrCode className="w-4 h-4" />, keywords: 'scan camera pair invite',
          run: () => {
            // Owned by SingleScreenApp's registered hook (same one the
            // fallback chips use). Rooms hold two devices, so QR lives on
            // the pairing surface only — never listed while seated.
            const w2 = window as Window & { __stOpenSendQr?: () => void };
            w2.__stOpenSendQr?.();
          },
        },
      );
    } else {
      if (!connected && roomConnection.hasDestination) {
        list.push({
          id: 'reconnect', label: t('banner.reconnect'), group: t('command.group.actions'),
          icon: <RefreshCw className="w-4 h-4" />, keywords: 'resume repair',
          run: () => { void requestReconnect(); },
        });
      }
      const newestFirst = [...session.messages].reverse();
      const latestIncomingText = newestFirst.find(message => message.sender === 'partner' && !message.attachment && message.text.trim());
      const latestIncomingFile = newestFirst.find(message => message.sender === 'partner' && message.attachment?.status === 'complete' && message.attachment.url);
      const latestRetryable = newestFirst.find(message => {
        if (message.delivery === 'failed') return true;
        const attachment = message.attachment;
        if (!attachment || attachment.recipients) return false;
        if (message.sender === 'me' && attachment.note === 'source-unavailable') return false;
        return attachment.status === 'failed'
          || (message.sender === 'me' && (attachment.status === 'cancelled' || attachment.status === 'interrupted'));
      });
      // A connected panel can still be waiting on the room chunk. The root
      // prop is the first half of the truth; the registered composer owners
      // are the second. Until both exist these would be dead rows.
      const composerReady = composerAvailable
        && typeof w.__stFocusComposer === 'function'
        && typeof w.__stOpenAttachmentMenu === 'function';
      list.push(
        ...(composerReady ? [
          {
            id: 'write', label: t('command.writeMessage'), group: t('command.group.actions'),
            icon: <Keyboard className="w-4 h-4" />, keywords: 'compose type focus input message write',
            run: () => w.__stFocusComposer?.(),
          },
          {
            id: 'attach', label: t('attach.add'), group: t('command.group.actions'),
            icon: <Paperclip className="w-4 h-4" />, keywords: 'photo file video audio upload attach send',
            run: () => w.__stOpenAttachmentMenu?.(),
          },
        ] : []),
        ...(latestIncomingText ? [{
          id: 'copy-latest', label: t('command.copyLatest'), group: t('command.group.room'),
          hint: latestIncomingText.text.trim().replace(/\s+/g, ' '),
          icon: <Copy className="w-4 h-4" />, keywords: 'clipboard newest received text message',
          run: () => { void copyText(latestIncomingText.text); },
        }] : []),
        ...(latestIncomingFile?.attachment ? [{
          id: 'download-latest', label: t('command.downloadLatest'), group: t('command.group.room'),
          hint: latestIncomingFile.attachment.name,
          icon: <Download className="w-4 h-4" />, keywords: 'save newest received file photo video document',
          run: () => {
            const attachment = latestIncomingFile.attachment;
            if (!attachment?.url) return;
            const link = document.createElement('a');
            link.href = attachment.url;
            link.download = sanitizeFilename(attachment.name || 'download');
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          },
        }] : []),
        ...(latestRetryable ? [{
          id: 'retry-latest', label: t('command.retryLatest'), group: t('command.group.room'),
          hint: latestRetryable.attachment?.name ?? latestRetryable.text.trim().replace(/\s+/g, ' '),
          icon: <RefreshCw className="w-4 h-4" />, keywords: 'failed interrupted cancelled transfer send again retry',
          run: () => {
            if (latestRetryable.delivery === 'failed') void retryText(latestRetryable.id);
            else void retryTransfer(latestRetryable.id);
          },
        }] : []),
      );
      list.push(
        {
          id: 'link', label: t('create.shareLink'), group: t('command.group.room'),
          icon: <Link2 className="w-4 h-4" />, keywords: 'copy url invite',
          run: () => {
            const url = session.roomId
              ? `${window.location.origin}/s/${shortCodeOf(session.roomId)}${session.linkSecret ? `#${session.linkSecret}` : ''}`
              : window.location.origin;
            void copyText(url);
          },
        },
        {
          id: 'copyall', label: t('chat.copyAll'), group: t('command.group.room'),
          icon: <Copy className="w-4 h-4" />, keywords: 'clipboard everything',
          run: () => {
            // Copy the room's text straight from session state — works even
            // if the "Copy All" pill is scrolled away or unmounted.
            const texts = session.messages.map(m => m.text).filter(s => s.trim());
            if (texts.length > 0) void copyText(texts.join('\n\n'));
          },
        },
        {
          id: 'copycode', label: t('command.copyCode'), group: t('command.group.room'),
          icon: <Copy className="w-4 h-4" />, keywords: 'totp digits code share invite pair',
          // The LIVE code (same generator the pairing screen renders) —
          // stale digits are the #1 pairing frustration; this always reads
          // the current window.
          run: () => {
            const seed = pairingSeedFor(session);
            if (!seed) return;
            void copyText(generateTOTP(seed, session.createdAt));
          },
        },
        ...(onDisconnect ? [{
          id: 'disconnect', label: t('common.disconnect'), group: t('command.group.room'),
          icon: <LogOut className="w-4 h-4" />, keywords: 'close end leave session',
          run: onDisconnect,
        }] : []),
      );
    }
    list.push(
      ...(hasMultiple ? rooms.filter(room => !room.active).map(room => {
        const position = rooms.findIndex(candidate => candidate.id === room.id);
        const name = room.label || `${t('room.title')} ${position + 1}`;
        return {
          id: `switch-room-${room.id}`, label: t('command.switchRoom', { name }), group: t('command.group.room'),
          hint: `${t(roomConnectionLabelKey[room.connectionState])} · ${t('room.connectedCompact', { count: room.connectedCount })}`,
          icon: <MessageSquare className="w-4 h-4" />, keywords: 'room switch workspace conversation',
          run: () => selectRoom(room.id),
        };
      }) : []),
      ...(onSaved ? [{
        id: 'saved', label: t('nav.saved'), group: t('command.group.actions'),
        icon: <Bookmark className="w-4 h-4" />, keywords: 'saved items library bookmark collection',
        run: onSaved,
      }] : []),
      ...(onDevices ? [{
        id: 'devices', label: t('hop.title'), group: t('command.group.actions'),
        icon: <Smartphone className="w-4 h-4" />, keywords: 'my devices hop linked trusted devices',
        run: onDevices,
      }] : []),
      ...(onNearby ? [{
        id: 'nearby', label: t('nearby.title'), group: t('command.group.actions'),
        icon: <Zap className="w-4 h-4" />, keywords: 'nearby devices local network discover airdrop quick share',
        run: onNearby,
      }] : []),
      ...(onSettings ? [{
        id: 'settings', label: t('settings.title'), group: t('command.group.settings'),
        icon: <Settings className="w-4 h-4" />, keywords: 'preferences options accessibility',
        run: onSettings,
      }] : []),
      ...(onEditDeviceName ? [{
        id: 'devicename', label: t('command.deviceName'), group: t('command.group.settings'),
        hint: session.deviceName,
        icon: <Smartphone className="w-4 h-4" />, keywords: 'identity rename device name visible',
        run: onEditDeviceName,
      }] : []),
      {
        id: 'theme', label: resolved === 'dark' ? t('command.lightMode') : t('command.darkMode'),
        group: t('command.group.settings'),
        icon: resolved === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />,
        keywords: 'appearance dark light theme toggle',
        run: () => setChoice(resolved === 'dark' ? 'light' : 'dark'),
      },
      {
        id: 'language', label: t('lang.menu'), group: t('command.group.settings'),
        icon: <Languages className="w-4 h-4" />, keywords: 'locale translate',
        opensSub: true,
        run: () => setSubOpen(true),
      },
      // Spaces from anywhere: the feature only had one door (the landing
      // page), so the palette opens it too — same two verbs, same sheets.
      ...(onSpace ? [
        {
          id: 'space-create', label: t('space.createCta'), group: t('command.group.actions'),
          icon: <Clock className="w-4 h-4" />, keywords: 'temporary space shelf 30 days create share',
          run: () => onSpace('create'),
        },
        {
          id: 'space-join', label: t('space.joinTitle'), group: t('command.group.actions'),
          icon: <Link2 className="w-4 h-4" />, keywords: 'temporary space link code join open',
          run: () => onSpace('join'),
        },
      ] : []),
      {
        id: 'docs', label: t('nav.docs'), group: t('command.group.settings'),
        icon: <FileText className="w-4 h-4" />, keywords: 'help about how it works',
        run: () => { navigateInApp('/docs'); },
      },
      {
        id: 'about', label: t('command.about'), group: t('command.group.settings'),
        icon: <Info className="w-4 h-4" />, keywords: 'what is sharetext story',
        run: () => { navigateInApp('/about'); },
      },
      {
        id: 'stats', label: t('command.transferStats'), group: t('command.group.settings'),
        icon: <Gauge className="w-4 h-4" />, keywords: 'speed throughput metrics diagnostics proof transfers',
        opensSub: true,
        run: () => setStatsOpen(true),
      },
      {
        id: 'diagnostics', label: t('command.diagnostics'), group: t('command.group.settings'),
        icon: <Activity className="w-4 h-4" />, keywords: 'route rtt ice relay direct webrtc diagnostics debug state machine',
        opensSub: true,
        run: () => setDiagOpen(true),
      },
      ...(onSettings ? [{
        id: 'settings', label: t('settings.title'), group: t('command.group.settings'),
        icon: <Settings className="w-4 h-4" />, keywords: 'preferences options theme language device name',
        run: onSettings,
      }] : []),
      {
        id: 'shortcuts', label: t('command.shortcuts'), group: t('command.group.settings'),
        icon: <Keyboard className="w-4 h-4" />, keywords: 'keyboard shortcuts keys hotkeys enter escape arrows help',
        opensSub: true,
        run: () => setShortcutsOpen(true),
      },
    );
    return list;
  }, [inRoom, connected, roomConnection.hasDestination, t, lang, resolved, createSession, requestReconnect, retryText, retryTransfer, setChoice, session.roomId, session.messages, session.deviceName, rooms, hasMultiple, selectRoom, onSpace, onEditDeviceName, onSettings, onDisconnect, onSaved, onDevices, onNearby, composerAvailable]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return commands;
    return commands.filter(c => fuzzy(q, `${c.label} ${c.keywords ?? ''} ${c.group}`));
  }, [commands, query]);

  // Group ordering for display; keyboard selection uses this exact painted order.
  const groups = useMemo(() => {
    const map = new Map<string, Cmd[]>();
    for (const c of filtered) {
      const arr = map.get(c.group) ?? [];
      arr.push(c);
      map.set(c.group, arr);
    }
    return [...map.entries()];
  }, [filtered]);
  const results = useMemo(() => groups.flatMap(([, cmds]) => cmds), [groups]);

  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => { setIndex(i => Math.min(i, Math.max(0, results.length - 1))); }, [results.length]);

  useEffect(() => {
    if (!open) return;
    const active = results[index];
    if (!active) return;
    document.getElementById(`commandbar-option-${active.id}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, results, index]);

  // Edge-aware fades for the two list views (language menu + command list):
  // armed only while the view can actually scroll, never mid-list.
  const langListRef = useScrollFade<HTMLDivElement>();
  const cmdListRef = useScrollFade<HTMLDivElement>();

  const runCmd = (cmd: Cmd) => {
    if (cmd.opensSub) {
      if (cmd.id === 'stats') setStatsOpen(true);
      else if (cmd.id === 'diagnostics') setDiagOpen(true);
      else if (cmd.id === 'shortcuts') setShortcutsOpen(true);
      else setSubOpen(true);
      return;
    }
    // Close FIRST (synchronously), then run — the action targets state that
    // assumes the palette is gone, and focus restoration happens before the
    // command's own focus changes. The run lands on the NEXT frame so the
    // palette's exit is already underway when the room panel appears.
    close();
    requestAnimationFrame(() => cmd.run());
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
    if (subOpen || statsOpen || diagOpen || shortcutsOpen) {
      if (e.key === 'Escape' || e.key === 'ArrowLeft') { e.preventDefault(); setSubOpen(false); setStatsOpen(false); setDiagOpen(false); setShortcutsOpen(false); }
      return; // submenu owns the keys while open
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(i => (i + 1) % Math.max(1, results.length)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(i => (i - 1 + Math.max(1, results.length)) % Math.max(1, results.length)); }
    else if (e.key === 'Home') { e.preventDefault(); setIndex(0); }
    else if (e.key === 'End') { e.preventDefault(); setIndex(Math.max(0, results.length - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const cmd = results[index]; if (cmd) runCmd(cmd); }
  };

  // Tab never leaves the open palette for the covered page: it wraps from
  // the last control back to the first (and Shift+Tab the other way), the
  // same contract the sheets' focus trap keeps.
  const onDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = Array.from(
      panel.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'),
    ).filter((el): el is HTMLElement => el instanceof HTMLElement && el.tabIndex >= 0 && el.getClientRects().length > 0);
    if (focusable.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !panel.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !panel.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  // Flat index space for arrow keys across groups.
  let flatIdx = -1;

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-[80] bg-black/25 dark:bg-black/55 flex items-start justify-center pt-[10vh] sm:pt-[12vh] px-4"
          role="dialog"
          aria-modal="true"
          aria-label={t('command.title')}
          onKeyDown={onDialogKeyDown}
          // Backdrop click closes; clicks inside the panel stop propagation.
          onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}
        >
          <div
            ref={panelRef}
            className="w-full max-w-[560px] rounded-[24px] bg-apple-canvas dark:bg-surface-dark border border-apple-divider/60 dark:border-white/[0.08] shadow-sheet overflow-hidden"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {statsOpen ? (
              /* Transfer stats submenu — lifetime totals + the recent ring. */
              <TransferStatsPanel onBack={backToCommands} />
            ) : diagOpen ? (
              /* Connection diagnostics — live route/RTT/state-machine truth. */
              <DiagnosticsPanel onBack={backToCommands} />
            ) : shortcutsOpen ? (
              /* Keyboard shortcuts — the real ones, with the real keys. */
              <ShortcutsPanel inRoom={inRoom} onBack={backToCommands} />
            ) : subOpen ? (
              /* Language submenu — one roving option stop, arrows inside the
                 list, Esc/← back to the combobox with focus intact. */
              <LanguagePanel onBack={backToCommands} onClose={close} listRef={langListRef} />
            ) : (
              <>
                <div className="flex items-center gap-3 px-4 border-b border-black/[0.05] dark:border-white/[0.06]">
                  <AlloSymbol name="search" size={18} className="text-apple-ink-muted dark:text-white/65" />
                  <input
                    ref={inputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder={t('command.placeholder')}
                    aria-label={t('command.placeholder')}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-haspopup="listbox"
                    aria-expanded="true"
                    aria-controls="commandbar-list"
                    aria-activedescendant={results[index] ? `commandbar-option-${results[index].id}` : undefined}
                    className="w-full bg-transparent py-4 text-[16px] text-apple-ink dark:text-white placeholder:text-apple-ink-muted dark:placeholder:text-white/65 outline-none"
                  />
                  <kbd className="shrink-0 px-1.5 py-0.5 rounded-[8px] border border-black/[0.08] dark:border-white/[0.09] text-[12px] font-medium text-apple-ink-muted dark:text-white/65">Esc</kbd>
                </div>
                <div id="commandbar-list" role="listbox" ref={cmdListRef} className="st-scroll-fade-y max-h-[46vh] overflow-y-auto p-2">
                  {filtered.length === 0 && (
                    <p className="px-3.5 py-8 text-[13px] text-apple-ink-muted dark:text-white/65 text-center">{t('command.noResults')}</p>
                  )}
                  {groups.map(([group, cmds]) => (
                    <div key={group} role="group" aria-label={group} className="mb-1.5 last:mb-0">
                      <p className="px-3 pt-2 pb-1.5 text-[13px] font-normal tracking-normal text-apple-ink-muted dark:text-white/65">{group}</p>
                      {cmds.map((cmd) => {
                        flatIdx += 1;
                        const active = flatIdx === index;
                        return (
                          <button
                            key={cmd.id}
                            id={`commandbar-option-${cmd.id}`}
                            role="option"
                            aria-selected={active}
                            // The combobox owns keyboard interaction through
                            // aria-activedescendant. Pointer activation still
                            // works with the option outside the tab order.
                            tabIndex={-1}
                            onPointerMove={(e) => {
                              if (e.pointerType === 'touch') return;
                              const last = pointerRef.current;
                              pointerRef.current = { x: e.clientX, y: e.clientY };
                              if (!last || last.x !== e.clientX || last.y !== e.clientY) setIndex(results.indexOf(cmd));
                            }}
                            onClick={() => runCmd(cmd)}
                            className={cn(
                              'w-full flex items-center gap-3 px-3 py-2.5 rounded-[12px] text-[16px] text-left transition-colors duration-100',
                              active
                                ? 'bg-interaction text-apple-ink dark:text-white font-medium'
                                : 'text-apple-ink/80 dark:text-white/80 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                            )}
                          >
                            <span className={cn(
                              'flex items-center justify-center w-8 h-8 rounded-[12px] shrink-0 transition-colors',
                              active
                                ? 'bg-interaction text-apple-ink'
                                : 'bg-black/[0.045] dark:bg-white/[0.06] text-apple-ink-muted dark:text-white/65'
                            )}>
                              {cmd.icon}
                            </span>
                            <span className="flex-1 min-w-0 truncate">{cmd.label}</span>
                            {cmd.hint && (
                              <span className="max-w-[140px] shrink-0 truncate text-[12px] text-apple-ink-muted dark:text-white/65">{cmd.hint}</span>
                            )}
                            {cmd.opensSub && <AlloSymbol name="next" size={14} className="text-apple-ink-muted dark:text-white/65" />}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * LanguagePanel — a real single-select menu, not a listbox-shaped column of
 * tab stops. The current language owns the one tab stop; arrows move through
 * the locales, Home/End jump, Enter/Space choose through the native button,
 * and ArrowLeft/Esc return to the command list.
 */
function LanguagePanel({ onBack, onClose, listRef }: {
  onBack: () => void;
  onClose: () => void;
  listRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { t, lang, setLang } = useI18n();
  const currentIndex = Math.max(0, LANGS.findIndex((locale) => locale.code === lang));
  const [focusIndex, setFocusIndex] = useState(currentIndex);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const initialIndex = useRef(currentIndex);
  useEffect(() => {
    const frame = requestAnimationFrame(() => optionRefs.current[initialIndex.current]?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const moveFocus = (from: number, key: string) => {
    const last = LANGS.length - 1;
    const next = key === 'Home' ? 0
      : key === 'End' ? last
      : key === 'ArrowDown' ? (from + 1) % LANGS.length
      : key === 'ArrowUp' ? (from - 1 + LANGS.length) % LANGS.length
      : -1;
    if (next < 0) return false;
    setFocusIndex(next);
    optionRefs.current[next]?.focus({ preventScroll: true });
    return true;
  };
  return (
    <div>
      <div className="flex items-center gap-2 px-4 border-b border-black/[0.05] dark:border-white/[0.06]">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 -ml-2 px-2 py-3.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white transition-colors"
        >
          <AlloSymbol name="left" size={16} /> {t('command.title')}
        </button>
      </div>
      <div
        role="menu"
        aria-label={t('lang.menu')}
        ref={listRef}
        className="st-scroll-fade-y max-h-[52vh] overflow-y-auto p-2"
        onKeyDown={(event) => {
          const options = optionRefs.current.filter((option): option is HTMLButtonElement => !!option);
          const from = options.indexOf(document.activeElement as HTMLButtonElement);
          if (from >= 0 && moveFocus(from, event.key)) event.preventDefault();
        }}
      >
        {LANGS.map((locale, index) => (
          <button
            key={locale.code}
            ref={(element) => { optionRefs.current[index] = element; }}
            type="button"
            role="menuitemradio"
            aria-checked={locale.code === lang}
            tabIndex={index === focusIndex ? 0 : -1}
            lang={locale.code}
            onFocus={() => setFocusIndex(index)}
            onClick={() => { setLang(locale.code); onClose(); }}
            className={cn(
              'w-full flex items-center justify-between px-3.5 py-2.5 rounded-[12px] text-[16px] transition-colors',
              locale.code === lang
                ? 'bg-interaction font-medium text-apple-ink dark:text-white'
                : 'text-apple-ink dark:text-white/85 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
            )}
          >
            <span>{locale.native}</span>
            {locale.code === lang && <AlloSymbol name="check" size={16} className="text-apple-ink" />}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * DiagnosticsPanel — real measurements, not guesses: the live connection
 * state machine position (plus the last hops it took), the ICE route
 * (direct P2P / NAT-traversed / TURN relay), RTT and cumulative bytes
 * straight from getStats(). Samples at 1 Hz while open; zero cost closed.
 */
function DiagnosticsPanel({ onBack }: { onBack: () => void }) {
  const { connection: connMachine } = useRoomRuntime();
  const { t, lang } = useI18n();
  const bodyRef = useScrollFade<HTMLDivElement>();
  const { session } = useSession();
  const [, force] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => force(n => n + 1), 1000);
    return () => clearInterval(iv);
  }, []);
  const s = getNetStats();
  const state = connMachine.current();
  const inState = connMachine.msInState();
  const history = connMachine.transitions();
  const row = (k: string, v: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-[12px] bg-black/[0.02] dark:bg-white/[0.04]">
      <span className="text-[12px] text-apple-ink-muted dark:text-white/65">{k}</span>
      <span className="text-[12px] font-medium text-apple-ink dark:text-white/85 text-right tnum">{v}</span>
    </div>
  );
  return (
    <div>
      <div className="flex items-center justify-between px-4 border-b border-black/[0.05] dark:border-white/[0.06]">
        <button
          type="button"
          autoFocus
          onClick={onBack}
          className="flex items-center gap-1 -ml-2 px-2 py-3.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white transition-colors"
        >
          <AlloSymbol name="left" size={16} /> {t('command.title')}
        </button>
      </div>
      <div ref={bodyRef} className="st-scroll-fade-y max-h-[52vh] overflow-y-auto p-4 flex flex-col gap-4">
        <section aria-label="Connection">
          <h4 className="text-[13px] font-medium tracking-normal text-apple-ink-muted dark:text-white/65 mb-1.5">Connection</h4>
          <div className="flex flex-col gap-1">
            {row('State', <span className="font-medium text-apple-blue">{state}</span>)}
            {row('In state', `${(inState / 1000).toFixed(1)} s`)}
            {row('Route', s.available ? describeRoute(s.route) : '—')}
            {row('RTT', s.rttMs !== null ? `${s.rttMs} ms` : '—')}
            {row('Peer', session.partnerName || '—')}
          </div>
        </section>
        <section aria-label="DataChannel">
          <h4 className="text-[13px] font-medium tracking-normal text-apple-ink-muted dark:text-white/65 mb-1.5">DataChannel</h4>
          <div className="flex flex-col gap-1">
            {row('State', s.dcState ?? '—')}
            {row('Buffered', s.bufferedBytes !== null ? formatBytes(s.bufferedBytes, 1) : '—')}
          </div>
        </section>
        <section aria-label="Transfer">
          <h4 className="text-[13px] font-medium tracking-normal text-apple-ink-muted dark:text-white/65 mb-1.5">Transfer</h4>
          <div className="flex flex-col gap-1">
            {row('Bytes sent', formatBytes(s.bytesSent, 1))}
            {row('Bytes received', formatBytes(s.bytesReceived, 1))}
          </div>
        </section>
        <section aria-label="State history">
          <h4 className="text-[13px] font-medium tracking-normal text-apple-ink-muted dark:text-white/65 mb-1.5">Recent transitions</h4>
          {history.length === 0 ? (
            <p className="text-[12px] text-apple-ink-muted dark:text-white/65 px-3 py-2">{t('diag.noTransitions')}</p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {[...history].reverse().slice(0, 8).map((h, i) => (
                <div key={h.at + '-' + i} className="flex items-center gap-2 px-3 py-1.5 rounded-[8px] bg-black/[0.02] dark:bg-white/[0.03] text-[12px]">
                  <span className="text-apple-ink-muted dark:text-white/65 font-medium">{h.from}</span>
                  <span aria-hidden>→</span>
                  <span className="font-medium text-apple-ink dark:text-white/85">{h.to}</span>
                  <span className="ml-auto text-apple-ink-muted dark:text-white/65 tnum">{fmtTime(lang, h.at)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * TransferStatsPanel — the measurable face of the transfer protocol: lifetime
 * totals plus the last 40 transfers with their real throughput, transport,
 * and outcome. All local; wipe with one tap.
 */
function TransferStatsPanel({ onBack }: { onBack: () => void }) {
  const { t, lang } = useI18n();
  const bodyRef = useScrollFade<HTMLDivElement>();
  const [, force] = useState(0);
  const snap = metricsSnapshot();
  const { totals, recent } = snap;
  const speed = (b?: number) => (b && b > 0 ? `${formatBytes(b)}/s` : '—');
  return (
    <div>
      <div className="flex items-center justify-between px-4 border-b border-black/[0.05] dark:border-white/[0.06]">
        <button
          type="button"
          autoFocus
          onClick={onBack}
          className="flex items-center gap-1 -ml-2 px-2 py-3.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white transition-colors"
        >
          <AlloSymbol name="left" size={16} /> {t('command.title')}
        </button>
        <button
          type="button"
          onClick={() => { clearTransferMetrics(); force(n => n + 1); }}
          className="px-2.5 py-1.5 rounded-full text-[12px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-status-danger hover:bg-status-danger/10 transition-colors"
        >
          {t('command.clearStats')}
        </button>
      </div>
      <div ref={bodyRef} className="st-scroll-fade-y max-h-[52vh] overflow-y-auto p-4">
        {/* Lifetime totals */}
        <div className="grid grid-cols-3 gap-2 mb-4">
          {/* The three figures roll their digits in when the panel opens
              (first sight) and again whenever a total moves. Units ride
              along as static characters. */}
          <div className="rounded-[12px] bg-black/[0.03] dark:bg-white/[0.05] px-3 py-2.5">
            <div className="text-[17px] font-medium text-apple-ink dark:text-white tnum leading-tight">
              <NumberTicker value={totals.transfers} locale={localeOf(lang)} />
            </div>
            <div className="text-[12px] text-apple-ink-muted dark:text-white/65">{t('stats.transfers')}</div>
          </div>
          <div className="rounded-[12px] bg-black/[0.03] dark:bg-white/[0.05] px-3 py-2.5">
            <div className="text-[17px] font-medium text-apple-ink dark:text-white tnum leading-tight">
              <NumberTicker text={formatBytes(totals.bytes, 1)} locale={localeOf(lang)} />
            </div>
            <div className="text-[12px] text-apple-ink-muted dark:text-white/65">{t('stats.dataMoved')}</div>
          </div>
          <div className="rounded-[12px] bg-black/[0.03] dark:bg-white/[0.05] px-3 py-2.5">
            <div className="text-[17px] font-medium text-apple-ink dark:text-white tnum leading-tight">
              <NumberTicker text={speed(totals.bestBytesPerSec)} locale={localeOf(lang)} />
            </div>
            <div className="text-[12px] text-apple-ink-muted dark:text-white/65">{t('stats.bestSpeed')}</div>
          </div>
        </div>
        {recent.length === 0 ? (
          <p className="text-[13px] text-apple-ink-muted dark:text-white/65 text-center py-6">{t('stats.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label={t('command.transferStats')}>
            {[...recent].reverse().slice(0, 12).map((r: TransferRecord) => (
              <li key={r.transferId + r.startedAt} className="flex items-center gap-2.5 px-3 py-2 rounded-[12px] bg-black/[0.02] dark:bg-white/[0.04]">
                <span className={cn(
                  'w-1.5 h-1.5 rounded-full shrink-0',
                  r.outcome === 'ok' ? 'bg-status-success' : r.outcome === 'cancelled' ? 'bg-apple-ink-muted/50' : 'bg-status-danger'
                )} aria-hidden />
                <span className="text-[12px] font-medium text-apple-ink dark:text-white/85 shrink-0 w-9">
                  {r.direction === 'sent' ? '↑' : '↓'}
                </span>
                <span className="flex-1 min-w-0 truncate text-[12px] text-apple-ink dark:text-white/80" title={r.name}>
                  {r.name || (r.kind === 'text' ? 'Text' : 'File')}
                </span>
                <span className="text-[12px] text-apple-ink-muted dark:text-white/65 tnum shrink-0">{formatBytes(r.bytes, 0)}</span>
                <span className="text-[12px] text-apple-ink-muted dark:text-white/65 tnum shrink-0 w-[72px] text-right">{speed(r.avgBytesPerSec)}</span>
                {r.transport && <span className="text-[13px] tracking-normal text-apple-ink-muted dark:text-white/65 shrink-0">{r.transport}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Platform modifier glyph — the same one the composer format row shows. */
const modGlyph = /Mac|iPhone|iPad|iPod/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '') ? '⌘' : 'Ctrl';

/**
 * ShortcutsPanel — the keyboard map, honest by construction: every row is a
 * shortcut the app actually wires (composer keydown handlers, the room's
 * paste jump, the thread's roving arrows, this palette's own ⌘K). Room rows
 * only appear in a room, because that is the only place they work.
 */
function ShortcutsPanel({ inRoom, onBack }: { inRoom: boolean; onBack: () => void }) {
  const { t } = useI18n();
  const bodyRef = useScrollFade<HTMLDivElement>();
  // The key caps are real text, not decoration: in a shortcuts list the keys
  // ARE the content, so screen readers must announce them with the label.
  const kbd = (keys: string[]) => (
    <span className="flex items-center gap-1 shrink-0">
      {keys.map((k) => (
        <kbd key={k} className="min-w-[26px] px-1.5 py-0.5 rounded-[8px] border border-black/[0.08] dark:border-white/[0.09] text-center text-[12px] font-medium text-apple-ink-muted dark:text-white/65">
          {k}
        </kbd>
      ))}
    </span>
  );
  const rows: Array<{ keys: string[]; label: string }> = [
    { keys: [modGlyph, 'K'], label: t('shortcut.palette') },
    { keys: ['Esc'], label: t('shortcut.escape') },
    ...(inRoom ? [
      { keys: ['/'], label: t('shortcut.write') },
      { keys: ['Enter'], label: t('composer.send') },
      { keys: ['Shift', 'Enter'], label: t('shortcut.newline') },
      { keys: [modGlyph, 'V'], label: t('shortcut.paste') },
      { keys: [modGlyph, 'B'], label: t('edit.bold') },
      { keys: [modGlyph, 'I'], label: t('edit.italic') },
      { keys: [modGlyph, 'E'], label: t('edit.code') },
      { keys: [modGlyph, 'Shift', 'L'], label: t('edit.list') },
      { keys: ['↑', '↓'], label: t('shortcut.thread') },
      { keys: ['Enter'], label: t('shortcut.messageActions') },
    ] : []),
  ];
  return (
    <div>
      <div className="flex items-center justify-between px-4 border-b border-black/[0.05] dark:border-white/[0.06]">
        <button
          type="button"
          autoFocus
          onClick={onBack}
          className="flex items-center gap-1 -ml-2 px-2 py-3.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white transition-colors"
        >
          <AlloSymbol name="left" size={16} /> {t('command.title')}
        </button>
      </div>
      <div ref={bodyRef} className="st-scroll-fade-y max-h-[52vh] overflow-y-auto p-3">
        <ul className="flex flex-col" aria-label={t('command.shortcuts')}>
          {rows.map((row, i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-2.5 py-2.5 rounded-[12px]">
              <span className="text-[14px] text-apple-ink dark:text-white/85">{row.label}</span>
              {kbd(row.keys)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Quiet header chip advertising the shortcut (desktop pointers only). */
// The chip moved to `CommandBarChip.tsx` so the landing header stops dragging
// this whole palette into the entry chunk. Re-exported for existing callers.
export { CommandBarChip } from './CommandBarChip';
