import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Share2, X } from 'lucide-react';
import './ui/task-surfaces.css';
import { Sheet } from './ui/Sheet';
import { Segmented } from './ui/Segmented';
import { useI18n, LANGS, type Lang } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { useSession } from '../lib/SessionContext';
import { isApplePlatform, readNoGlassPreference, setNoGlass } from '../lib/device';
import { HAPTICS_IOS, HAPTICS_STORE, haptic } from '../lib/haptics';
import { ensureAutomaticVisibility, isPresenceHidden, setPresenceHidden } from '../lib/nearbyVisibility';
import { copyText } from '../lib/clipboard';
import { isAutoConnectEnabled, setAutoConnectEnabled } from './NearbyDevices';
import { typingIndicatorEnabled, setTypingIndicatorEnabled } from '../lib/typing';
import { cn } from '../lib/utils';
import { StandardSwitch } from './StandardSwitch';

/**
 * SettingsOverlay — one grouped sheet (§18, P3).
 *
 * Six groups, in the order a person actually asks: which device am I, how does
 * it look, what language is it in, do I want feedback, who can find me, and
 * what version is this. Every row is a 52px ListRow with an inset hairline —
 * the same grammar the Home doors use, so Settings reads as the same product
 * rather than a control panel bolted on.
 *
 * Real controls only: switches are `role="switch"` buttons with names, the
 * theme is the shared segmented control (Light | Auto | Dark), Language opens
 * a second sheet listing "Automatic (device language)" first and then every
 * language IN ITS OWN NAME, and the version comes from the build marker the
 * deploy stamps into the page.
 */

const APP_VERSION = (() => {
  if (typeof document === 'undefined') return 'dev';
  const meta = document.querySelector('meta[name="sharetexts-build"]');
  const value = meta?.getAttribute('content') || '';
  return value || 'dev';
})();

function readHapticsPreference(): boolean {
  try { return localStorage.getItem(HAPTICS_STORE) !== '0'; }
  catch { return true; }
}

/** 52px row with an inset hairline above it (never under the last row). */
function Row({
  children,
  onClick,
  as = 'button',
  first = false,
  className,
  testId,
  ariaLabel,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  as?: 'button' | 'div' | 'a';
  first?: boolean;
  className?: string;
  testId?: string;
  ariaLabel?: string;
  href?: string;
}) {
  const Tag = as as 'button';
  const cls = cn(
    'relative flex w-full min-h-[52px] items-center gap-3 px-4 text-left',
    'text-[16px] text-apple-ink dark:text-white transition-colors',
    onClick || as === 'a' ? 'active:bg-black/[0.04] dark:active:bg-white/[0.06]' : '',
    className,
  );
  return (
    <div className={cn('relative', !first && 'before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-black/[0.07] dark:before:bg-white/10')}>
      <Tag type={as === 'button' ? 'button' : undefined} onClick={onClick} className={cls} data-testid={testId} aria-label={ariaLabel}>
        {children}
      </Tag>
    </div>
  );
}

function Switch({ checked, onChange, label, testId }: { checked: boolean; onChange: (v: boolean) => void; label: string; testId?: string }) {
  return (
    <StandardSwitch
      className="min-h-[44px]"
      checked={checked}
      ariaLabel={label}
      testId={testId}
      onChange={(next) => {
        onChange(next);
        haptic('select');
      }}
    />
  );
}

function Group({ title, children, testId }: { title?: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className="st-task-settings-group mt-5 first:mt-2" data-testid={testId}>
      {title && <h4 className="px-4 pb-2 text-[13px] font-normal tracking-normal text-apple-ink-muted dark:text-white/65">
        {title}
      </h4>}
      <div className="overflow-hidden rounded-[16px] bg-white/80 dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/10">
        {children}
      </div>
    </section>
  );
}

export function SettingsOverlay({
  open,
  onClose,
  onOpenSaved,
  editDeviceName = false,
}: {
  open: boolean;
  onClose: () => void;
  onOpenSaved?: () => void;
  editDeviceName?: boolean;
}) {
  const { t, lang, auto, setLang, useDeviceLanguage } = useI18n();
  const { choice, setChoice } = useTheme();
  const { session, setDeviceName } = useSession();
  // Sheet owns the trap. Follow the actual column only for its focus handoff.
  const columnRef = useRef<HTMLDivElement>(null);
  const nameButtonRef = useRef<HTMLButtonElement>(null);

  const [languageOpen, setLanguageOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(session.deviceName || '');
  const [noGlass, setNoGlassState] = useState(() => readNoGlassPreference());
  const [hapticsOn, setHapticsOn] = useState(readHapticsPreference);
  const [visible, setVisible] = useState(() => !isPresenceHidden());
  const [autoConnect, setAutoConnect] = useState(() => isAutoConnectEnabled());
  const [typingOn, setTypingOn] = useState(() => typingIndicatorEnabled());
  const [shareStatus, setShareStatus] = useState<'copied' | 'failed' | null>(null);

  useEffect(() => {
    const sync = () => setVisible(!isPresenceHidden());
    window.addEventListener('sharetext:nearby-visibility', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('sharetext:nearby-visibility', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Mobile and desktop keep separate Settings instances mounted. Read the
  // current preferences on entry, before painting another instance's defaults.
  useLayoutEffect(() => {
    if (!open) return;
    ensureAutomaticVisibility();
    setNoGlassState(readNoGlassPreference());
    setHapticsOn(readHapticsPreference());
    setVisible(!isPresenceHidden());
    setAutoConnect(isAutoConnectEnabled());
    setTypingOn(typingIndicatorEnabled());
  }, [open]);

  useEffect(() => {
    if (!open) {
      setLanguageOpen(false);
      setEditingName(false);
      setShareStatus(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || shareStatus !== 'copied') return;
    const timer = window.setTimeout(() => setShareStatus(null), 1800);
    return () => window.clearTimeout(timer);
  }, [open, shareStatus]);

  useEffect(() => {
    if (open && editDeviceName) {
      // Snapshot on entry; do not replace a draft when the peer updates.
      setDraftName(session.deviceName || '');
      setEditingName(true);
    }
  }, [open, editDeviceName]);

  // Swapping the column unmounts whatever had focus, which would drop focus to
  // <body> — outside the trap, so the next Tab would restart at the top of the
  // document. Move focus with the change and give it back on the way out
  // (APPLE-DNA §6.4: a back path restores focus, not just state).
  const wasLanguageOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      wasLanguageOpen.current = false;
      return;
    }
    if (languageOpen) {
      wasLanguageOpen.current = true;
      const raf = requestAnimationFrame(() => {
        columnRef.current?.querySelector<HTMLElement>('[data-testid="settings-language-back"]')?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (!wasLanguageOpen.current) return;
    wasLanguageOpen.current = false;
    const raf = requestAnimationFrame(() => {
      columnRef.current?.querySelector<HTMLElement>('[data-testid="settings-language-row"]')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [languageOpen, open]);

  const commitName = useCallback((viaKeyboard = false) => {
    const next = draftName.trim().slice(0, 40);
    if (next && next !== session.deviceName) setDeviceName(next);
    setEditingName(false);
    // Committing with Enter unmounts the input mid-trap: focus would drop to
    // <body> while the sheet stays open. Hand it to the row the input stood
    // in for — the same back-path rule the language column follows. Blur
    // commits leave focus wherever the user sent it.
    if (viaKeyboard) {
      requestAnimationFrame(() => {
        columnRef.current?.querySelector<HTMLElement>('[data-testid="settings-device-name"]')?.focus();
      });
    }
  }, [draftName, session.deviceName, setDeviceName]);

  const languageLabel = auto ? t('settings.languageAutomatic') : LANGS.find((l) => l.code === lang)?.native ?? 'English';
  const modifier = isApplePlatform() ? '⌘' : 'Ctrl+';
  const productUrl = 'https://sharetexts.online/';
  const shareProduct = async () => {
    setShareStatus(null);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'ShareTexts', text: t('settings.shareProductText'), url: productUrl });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    setShareStatus(await copyText(productUrl) ? 'copied' : 'failed');
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      onEscape={() => {
        if (editingName) setEditingName(false);
        else if (languageOpen) setLanguageOpen(false);
        else onClose();
      }}
      labelledBy="settings-title"
      maxWidth={440}
      z={90}
      closeButton={false}
      scroll="none"
      testId="settings-overlay"
      panelClassName="st-task-sheet sm:pb-2"
    >
              <div className="flex items-center justify-between px-4 pt-2 pb-1">
                <div className="st-task-sheet-heading">
                  <h3 id="settings-title" className="st-task-sheet-title text-apple-ink dark:text-white">{t('settings.title')}</h3>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t('common.close')}
                  className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-full text-apple-ink-muted dark:text-white/70 active:scale-[0.97] transition-transform"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Language is a second COLUMN, not a dialog on top of a dialog:
                  the sheet slides and the list is replaced, so Back (or this
                  chevron) is one gesture, in the same surface. */}
              {languageOpen ? (
                <div ref={columnRef} className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-4" data-testid="settings-language-list" data-sheet-scroll>
                  <button
                    type="button"
                    onClick={() => setLanguageOpen(false)}
                    data-testid="settings-language-back"
                    className="flex min-h-[44px] min-w-[44px] items-center gap-1 px-1 text-[15px] font-medium text-[#9a3a08] dark:text-[#ffb340]"
                  >
                    <ChevronRight className="h-4 w-4 rotate-180" aria-hidden /> {t('settings.title')}
                  </button>
                  <div className="mb-3 rounded-[16px] bg-white/70 dark:bg-white/[0.06] ring-1 ring-black/[0.04] dark:ring-white/[0.06]">
                  <div role="menu" aria-label={t('settings.language')} data-testid="settings-language-group" onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
                    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
                    e.preventDefault();
                    const rows = Array.from((e.currentTarget as HTMLDivElement).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
                    const current = rows.indexOf(document.activeElement as HTMLButtonElement);
                    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : (current + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length;
                    rows[next]?.focus();
                  }}>
                  <LanguageRow
                    label={t('settings.languageAutomatic')}
                    selected={auto}
                    onClick={() => {
                      useDeviceLanguage();
                      setLanguageOpen(false);
                    }}
                    testId="language-automatic"
                  />
                  {LANGS.map((l) => (
                    <React.Fragment key={l.code}>
                      <LanguageRow
                        language={l.code}
                        label={l.native}
                        badge={l.status === 'reviewed' ? undefined : 'Beta'}
                        selected={!auto && lang === l.code}
                        onClick={() => {
                          setLang(l.code as Lang);
                          setLanguageOpen(false);
                        }}
                        testId={`language-${l.code}`}
                      />
                    </React.Fragment>
                  ))}
                  </div>
                  </div>
                </div>
              ) : (
                <div ref={columnRef} className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-4 room-scroll" data-sheet-scroll>
                  {/* ── Device ─────────────────────────────────────── */}
                  <Group title={t('settings.device')} testId="settings-device">
                    <Row first as="div" className="justify-between">
                      <span className="text-apple-ink-muted dark:text-white/70">{t('settings.deviceName')}</span>
                      {editingName ? (
                        <input
                          autoFocus
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          onBlur={() => commitName()}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                            if (e.key !== 'Enter' && e.key !== 'Escape') return;
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.key === 'Enter') commitName(true);
                            else {
                              setEditingName(false);
                              // The editor unmounts; keep focus in this dialog.
                              requestAnimationFrame(() => nameButtonRef.current?.focus({ preventScroll: true }));
                            }
                          }}
                          maxLength={40}
                          aria-label={t('settings.deviceName')}
                          className="min-w-0 flex-1 rounded bg-transparent text-right text-[16px] font-medium text-apple-ink dark:text-white outline-none focus-visible:ring-2 focus-visible:ring-focus"
                          data-testid="settings-device-input"
                        />
                      ) : (
                        <button
                          ref={nameButtonRef}
                          type="button"
                          onClick={() => {
                            setDraftName(session.deviceName || '');
                            setEditingName(true);
                          }}
                          className="min-w-0 flex-1 truncate text-right min-h-[44px] text-[15px] font-medium text-apple-ink dark:text-white"
                          data-testid="settings-device-name"
                        >
                          {session.deviceName || t('common.connected')}
                        </button>
                      )}
                    </Row>
                  </Group>

                  {/* ── Appearance ─────────────────────────────────── */}
                  <Group title={t('settings.theme')} testId="settings-appearance">
                    <Row first as="div" className="justify-between pr-3">
                      <span className="text-apple-ink-muted dark:text-white/70">{t('settings.themeMode')}</span>
                      <Segmented<'light' | 'system' | 'dark'>
                        label={t('settings.theme')}
                        value={choice}
                        onChange={setChoice}
                        testId="theme-segments"
                        options={[
                          { value: 'light', label: t('settings.light') },
                          { value: 'system', label: t('settings.auto') },
                          { value: 'dark', label: t('settings.dark') },
                        ]}
                      />
                    </Row>
                    <Row as="div" className="justify-between">
                      <span className="text-apple-ink-muted dark:text-white/70">{t('settings.reduceTransparency')}</span>
                      <Switch
                        checked={noGlass === '1'}
                        label={t('settings.reduceTransparency')}
                        testId="settings-no-glass"
                        onChange={(v) => {
                          setNoGlass(v ? true : null);
                          setNoGlassState(v ? '1' : null);
                        }}
                      />
                    </Row>
                  </Group>

                  {/* ── Language ───────────────────────────────────── */}
                  <Group testId="settings-language">
                    <Row first onClick={() => setLanguageOpen(true)} testId="settings-language-row">
                      <span className="flex-1">{t('settings.language')}</span>
                      <span className="truncate text-[13px] text-apple-ink-muted dark:text-white/70">{languageLabel}</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
                    </Row>
                  </Group>

                  {/* ── Feedback ───────────────────────────────────── */}
                  <Group title={t('settings.feedback')} testId="settings-feedback">
                    <Row first as="div" className="justify-between">
                      <span className="flex flex-col">
                        <span>{t('settings.haptics')}</span>
                        <span className="mt-0.5 text-[12px] text-apple-ink-muted dark:text-white/60">
                          {HAPTICS_IOS ? t('settings.hapticsHintIos') : t('settings.hapticsHint')}
                        </span>
                      </span>
                      <Switch
                        checked={hapticsOn}
                        label={t('settings.haptics')}
                        testId="settings-haptics"
                        onChange={(v) => {
                          setHapticsOn(v);
                          try {
                            localStorage.setItem(HAPTICS_STORE, v ? '1' : '0');
                          } catch {
                            /* private mode */
                          }
                        }}
                      />
                    </Row>
                    <Row as="div" className="justify-between">
                      <span>{t('settings.typing')}</span>
                      <Switch
                        checked={typingOn}
                        label={t('settings.typing')}
                        testId="settings-typing"
                        onChange={(v) => {
                          setTypingOn(v);
                          setTypingIndicatorEnabled(v);
                        }}
                      />
                    </Row>
                  </Group>

                  {/* ── Nearby ─────────────────────────────────────── */}
                  <Group title={t('settings.nearby')} testId="settings-nearby">
                    <Row first as="div" className="justify-between">
                      <span>{t('nearby.visibleTitle')}</span>
                      <Switch
                        checked={visible}
                        label={t('nearby.visibleTitle')}
                        testId="settings-nearby-visible"
                        onChange={(v) => {
                          setVisible(v);
                          setPresenceHidden(!v);
                        }}
                      />
                    </Row>
                    <Row as="div" className="justify-between">
                      <span className="flex flex-col">
                        <span>{t('nearby.autoTitle')}</span>
                        <span className="mt-0.5 text-[12px] text-apple-ink-muted dark:text-white/60">{t('nearby.autoHint')}</span>
                      </span>
                      <Switch
                        checked={autoConnect}
                        label={t('nearby.autoTitle')}
                        testId="settings-auto-connect"
                        onChange={(v) => {
                          setAutoConnect(v);
                          setAutoConnectEnabled(v);
                        }}
                      />
                    </Row>
                  </Group>

                  <Group title={t('settings.shortcuts')} testId="settings-shortcuts">
                    <p className="px-4 pt-3 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('settings.shortcutsHint')}</p>
                    <dl className="px-4 py-2 text-[14px]">
                      {[
                        [t('command.title'), `${modifier}K / ?`],
                        [t('settings.title'), `${modifier},`],
                        [t('common.close'), 'Esc'],
                      ].map(([label, keys]) => (
                        <div key={label} className="flex min-h-11 items-center justify-between gap-3">
                          <dt className="min-w-0">{label}</dt>
                          <dd className="shrink-0"><kbd className="rounded-md bg-black/[0.04] px-2 py-1 text-[12px] dark:bg-white/[0.07]">{keys}</kbd></dd>
                        </div>
                      ))}
                    </dl>
                    <p className="border-t border-black/[0.06] px-4 py-3 text-[13px] leading-relaxed text-apple-ink-muted dark:border-white/[0.07] dark:text-white/65">{t('composer.title')}</p>
                  </Group>

                  {/* ── About ──────────────────────────────────────── */}
                  <Group title={t('settings.about')} testId="settings-about">
                    {[
                      [t('nav.docs'), '/docs'],
                      [t('nav.guides'), '/guides'],
                      [t('nav.privacy'), '/privacy'],
                      [t('nav.terms'), '/terms'],
                    ].map(([label, href], i) => (
                      <a
                        key={href}
                        href={href}
                        className={cn(
                          'relative flex min-h-[52px] w-full items-center gap-3 px-4 text-[16px] text-apple-ink dark:text-white active:bg-black/[0.04] dark:active:bg-white/[0.06]',
                          i > 0 && 'before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-black/[0.07] dark:before:bg-white/10',
                        )}
                      >
                        <span className="flex-1">{label}</span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
                      </a>
                    ))}
                    <Row onClick={() => void shareProduct()} testId="settings-share-product">
                      <span className="flex-1">{t('settings.shareProduct')}</span>
                      <span role="status" className="text-[13px] text-apple-ink-muted dark:text-white/65">
                        {shareStatus === 'copied' ? t('action.copied') : null}
                      </span>
                      {shareStatus === 'copied'
                        ? <Check className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
                        : <Share2 className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />}
                    </Row>
                    {shareStatus === 'failed' && (
                      <p role="alert" className="px-4 pb-3 text-[13px] text-apple-ink-muted dark:text-white/65">
                        {t('composer.copyFailed')} <bdi dir="ltr">{productUrl}</bdi>
                      </p>
                    )}
                    {/* P7: the maker's inbox. One row, X only — no repository
                        link anywhere in the product (owner decision). */}
                    <a
                      href="https://x.com/0xalyt"
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="settings-feedback-x"
                      className="relative flex min-h-[52px] w-full items-center gap-3 px-4 text-[16px] text-apple-ink dark:text-white active:bg-black/[0.04] dark:active:bg-white/[0.06] before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-black/[0.07] dark:before:bg-white/10"
                    >
                      <span className="flex-1">{t('settings.messageMaker')}</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
                    </a>
                    <Row as="div" className="justify-between">
                      <span>{t('settings.version')}</span>
                      <span className="text-[13px] tabular-nums text-apple-ink-muted dark:text-white/70" data-testid="settings-version">
                        {APP_VERSION}
                      </span>
                    </Row>
                  </Group>

                  {onOpenSaved && (
                    <Group testId="settings-saved">
                      <Row first onClick={onOpenSaved} testId="settings-open-saved">
                        <span className="flex-1">{t('saved.title')}</span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
                      </Row>
                    </Group>
                  )}
                </div>
              )}
    </Sheet>
  );
}

function LanguageRow({ label, selected, onClick, testId, badge, language }: { label: string; selected: boolean; onClick: () => void; testId: string; badge?: string; language?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="menuitemradio"
      lang={language}
      aria-checked={selected}
      data-testid={testId}
      className={cn(
        'flex min-h-[52px] w-full items-center gap-3 rounded-[12px] px-3 text-left text-[16px] transition-colors',
        selected ? 'font-medium text-apple-ink dark:text-white' : 'text-apple-ink dark:text-white/85',
        'active:bg-black/[0.04] dark:active:bg-white/[0.06]',
      )}
    >
      <span className="flex-1">{label}</span>
      {badge && (
        <span
          data-testid={testId ? `${testId}-badge` : undefined}
          className="shrink-0 rounded-full bg-apple-divider/70 px-2 py-[3px] text-[10px] font-medium tracking-normal text-apple-ink-muted dark:bg-white/[0.10] dark:text-white/60"
        >
          {badge}
        </span>
      )}
      {selected && <Check className="h-4 w-4 text-[#f06413]" aria-hidden />}
    </button>
  );
}

export default SettingsOverlay;
