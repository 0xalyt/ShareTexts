import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../lib/SessionContext';
import { copyText } from '../lib/clipboard';
import { useTheme } from '../lib/theme';
import { LANGS, useI18n } from '../lib/i18n';
import { fmtTime, localeOf } from '../lib/format';
import { NumberTicker } from './NumberTicker';
import { cn, shortCodeOf } from '../lib/utils';
import { AlloSymbol } from './AlloSymbol';
import {
  Send, Download, QrCode, Link as Link2, Copy,
  RefreshCw, LogOut, Smartphone,
  Sun, Moon, FileText,
  Info, Clock, Keyboard,
} from 'lucide-react';
import { Gauge, Activity, Languages } from 'lucide-react';
import { IconButton3D } from './IconButton3D';
import { generateTOTP } from '../lib/totp';
import { metricsSnapshot, clearTransferMetrics, type TransferRecord } from '../lib/transferMetrics';
import { formatBytes } from '../lib/utils';
import { useRoomRuntime } from '../lib/session/RoomRuntime';
import { getNetStats, describeRoute } from '../lib/netStats';
import { useScrollFade } from '../lib/useScrollFade';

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
}

export function CommandBar({ open: openProp, onOpenChange, onSpace, onEditDeviceName }: CommandBarProps = {}) {
  const { t, lang, setLang } = useI18n();
  const { session, createSession, requestReconnect, abandonSession } = useSession();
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
  const inRoom = !!session.roomId;

  const connected = session.partnerConnected && session.connectionType !== 'disconnected';

  // Global toggle. Ctrl/⌘+K is captured even while typing — it never
  // conflicts with text entry, and GitHub/Slack-style palettes do the same.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  // Focus the input on open; restore focus on close.
  useEffect(() => {
    if (open) {
      prevFocusRef.current = document.activeElement as HTMLElement;
      setQuery('');
      setIndex(0);
      setSubOpen(false);
      setShortcutsOpen(false);
      const raf = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    prevFocusRef.current?.focus?.();
    prevFocusRef.current = null;
  }, [open]);

  const close = useCallback(() => setOpen(false), [setOpen]);

  // Escape closes submenu first, then the bar. (No capture-phase pointerdown
  // closer — that was swallowing row clicks. The backdrop handles outside.)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (subOpen) setSubOpen(false);
        else if (statsOpen) setStatsOpen(false);
        else if (diagOpen) setDiagOpen(false);
        else if (shortcutsOpen) setShortcutsOpen(false);
        else close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, subOpen, statsOpen, diagOpen, shortcutsOpen, close]);

  const commands = useMemo<Cmd[]>(() => {
    const list: Cmd[] = [];
    const w = window as Window & { __stCommandSend?: () => void; __stCommandReceive?: () => void };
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
      if (!connected) {
        list.push({
          id: 'reconnect', label: t('banner.reconnect'), group: t('command.group.actions'),
          icon: <RefreshCw className="w-4 h-4" />, keywords: 'resume repair',
          run: () => { void requestReconnect(); },
        });
      }
      list.push(
        {
          id: 'link', label: t('create.shareLink'), group: t('command.group.room'),
          icon: <Link2 className="w-4 h-4" />, keywords: 'copy url invite',
          run: () => {
            const url = session.roomId
              ? `${window.location.origin}/s/${shortCodeOf(session.roomId)}`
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
            if (!session.secret) return;
            void copyText(generateTOTP(session.secret, session.createdAt));
          },
        },
        {
          id: 'disconnect', label: t('common.disconnect'), group: t('command.group.room'),
          icon: <LogOut className="w-4 h-4" />, keywords: 'close end leave session',
          run: () => { abandonSession(); },
        },
      );
    }
    list.push(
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
          icon: <Clock className="w-4 h-4" />, keywords: 'temporary space shelf 7 days create share',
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
        run: () => { window.location.assign('/docs'); },
      },
      {
        id: 'about', label: t('command.about'), group: t('command.group.settings'),
        icon: <Info className="w-4 h-4" />, keywords: 'what is sharetext story',
        run: () => { window.location.assign('/about'); },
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
      {
        id: 'shortcuts', label: t('command.shortcuts'), group: t('command.group.settings'),
        icon: <Keyboard className="w-4 h-4" />, keywords: 'keyboard shortcuts keys hotkeys enter escape arrows help',
        opensSub: true,
        run: () => setShortcutsOpen(true),
      },
    );
    return list;
  }, [inRoom, connected, t, lang, resolved, createSession, requestReconnect, abandonSession, setChoice, session.roomId, session.messages, session.deviceName, onSpace, onEditDeviceName]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return commands;
    return commands.filter(c => fuzzy(q, `${c.label} ${c.keywords ?? ''} ${c.group}`));
  }, [commands, query]);

  // Keep the selection inside bounds as the filter narrows.
  useEffect(() => { setIndex(i => Math.min(i, Math.max(0, filtered.length - 1))); }, [filtered.length]);

  // The active descendant must stay visible while arrowing through a list
  // long enough to scroll — highlight without visibility is a keyboard-only
  // dead end.
  useEffect(() => {
    if (!open) return;
    const active = filtered[index];
    if (!active) return;
    document.getElementById(`commandbar-option-${active.id}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, filtered, index]);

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
    if (subOpen || statsOpen || diagOpen || shortcutsOpen) {
      if (e.key === 'Escape' || e.key === 'ArrowLeft') { e.preventDefault(); setSubOpen(false); setStatsOpen(false); setDiagOpen(false); setShortcutsOpen(false); }
      return; // submenu owns the keys while open
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(i => (i + 1) % Math.max(1, filtered.length)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(i => (i - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length)); }
    else if (e.key === 'Enter') { e.preventDefault(); const cmd = filtered[index]; if (cmd) runCmd(cmd); }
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
    ).filter((el): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0);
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

  // Group ordering for display.
  const groups = useMemo(() => {
    const map = new Map<string, Cmd[]>();
    for (const c of filtered) {
      const arr = map.get(c.group) ?? [];
      arr.push(c);
      map.set(c.group, arr);
    }
    return [...map.entries()];
  }, [filtered]);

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
              <TransferStatsPanel onBack={() => setStatsOpen(false)} />
            ) : diagOpen ? (
              /* Connection diagnostics — live route/RTT/state-machine truth. */
              <DiagnosticsPanel onBack={() => setDiagOpen(false)} />
            ) : shortcutsOpen ? (
              /* Keyboard shortcuts — the real ones, with the real keys. */
              <ShortcutsPanel inRoom={inRoom} onBack={() => setShortcutsOpen(false)} />
            ) : subOpen ? (
              /* Language submenu — flat list, back with Esc/← or the header button */
              <div>
                <div className="flex items-center gap-2 px-4 border-b border-black/[0.05] dark:border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => setSubOpen(false)}
                    className="flex items-center gap-1 -ml-2 px-2 py-3.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white transition-colors"
                  >
                    <AlloSymbol name="left" size={16} /> {t('command.title')}
                  </button>
                </div>
                <div role="listbox" aria-label={t('lang.menu')} ref={langListRef} className="st-scroll-fade-y max-h-[52vh] overflow-y-auto p-2">
                  {LANGS.map((l) => (
                    <button
                      key={l.code}
                      lang={l.code}
                      onClick={() => { setLang(l.code); close(); }}
                      className={cn(
                        'w-full flex items-center justify-between px-3.5 py-2.5 rounded-[12px] text-[16px] transition-colors',
                        l.code === lang
                          ? 'bg-interaction font-medium text-apple-ink dark:text-white'
                          : 'text-apple-ink dark:text-white/85 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                      )}
                    >
                      <span>{l.native}</span>
                      {l.code === lang && <AlloSymbol name="check" size={16} className="text-apple-ink" />}
                    </button>
                  ))}
                </div>
              </div>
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
                    aria-expanded="true"
                    aria-controls="commandbar-list"
                    aria-activedescendant={filtered[index] ? `commandbar-option-${filtered[index].id}` : undefined}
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
                            onMouseEnter={() => setIndex(filtered.indexOf(cmd))}
                            onMouseMove={() => setIndex(filtered.indexOf(cmd))}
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
                              <span className="shrink-0 text-[12px] text-apple-ink-muted dark:text-white/65">{cmd.hint}</span>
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
