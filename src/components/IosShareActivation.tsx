import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { X, Copy, Check } from 'lucide-react';
import { MotionSurface } from './ui/MotionSurface';
import { DUR, SPRING } from '../lib/motion/tokens';
import { useMotionPreference } from '../lib/useMotionPreference';
import { useI18n } from '../lib/i18n';
import { COMPLETED_EVENT } from '../lib/completedItems';
import {
  IOS_ACTIVATION_EVENT, IOS_SHARE_URL_PREFIX, isIosPlatform,
  shouldOfferIosActivation, silenceIosActivation,
} from '../lib/iosShareActivation';

/** Same calm law as the install nudge: never compete with pairing, a room,
 *  a sheet, or someone's keyboard. */
function calm(): boolean {
  if (document.visibilityState !== 'visible') return false;
  if (!document.querySelector('[data-install-idle="true"]')) return false;
  // One quiet offer at a time: never stack on the install nudge.
  if (document.querySelector('[data-testid="install-nudge"]')) return false;
  for (const dialog of document.querySelectorAll('[role="dialog"], [role="listbox"], [role="menu"], dialog[open]')) {
    if (!dialog.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
  }
  const active = document.activeElement as HTMLElement | null;
  return !active?.closest('input, textarea, select, [contenteditable="true"]');
}

/**
 * The iOS share activation offer — the Apple half of universal sharing.
 * iOS has no Web Share Target, so the honest path is a two-action Shortcut
 * that opens sharetexts.online/#share=… from the system share sheet. The
 * offer is earned (first completed item), quiet (only on a calm home
 * screen), and final (every dismissal is permanent). The guide steps are
 * verified against Apple's Shortcuts documentation — see
 * docs/ios-share-activation-spec.md.
 */
export default function IosShareActivation() {
  const { t } = useI18n();
  const reduced = useMotionPreference();
  const card = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  // The chunk downloads on every platform (entry bytes are scarce, lazy
  // fetches are cheap) — but on anything that isn't iOS it mounts nothing,
  // listens to nothing, and renders nothing.
  const isIos = isIosPlatform();

  useEffect(() => {
    if (!isIos) return;
    let timer = 0;
    let finished = false;
    let showing = false;
    let calmSince = 0;
    let shownAt = 0;
    let earnedAt = 0;

    const check = () => {
      window.clearTimeout(timer);
      if (finished) return;
      if (!shouldOfferIosActivation() || !earnedAt) {
        showing = false;
        calmSince = 0;
        setVisible(false);
        return;
      }
      const now = performance.now();
      if (!calm()) {
        showing = false;
        calmSince = 0;
        setVisible(false);
      } else if (!showing) {
        if (!calmSince) calmSince = now;
        // The surface waits for a quiet beat after the earned moment — the
        // success of the transfer owns the moment first.
        if (now - earnedAt >= 6_000 && now - calmSince >= 4_000) {
          setVisible(true);
          showing = true;
          shownAt = now;
        }
      } else if (now - shownAt >= 40_000 &&
        !card.current?.contains(document.activeElement) && !card.current?.matches(':hover')) {
        // Ignoring the card isn't a refusal — but a guide nobody reads for
        // 40s is in the way. Withdraw; the offer may be re-earned later.
        finished = true;
        showing = false;
        setVisible(false);
        return;
      }
      timer = window.setTimeout(check, showing ? 500 : 1000);
    };
    const earned = () => {
      if (!earnedAt) earnedAt = performance.now();
      check();
    };
    const escape = (event: KeyboardEvent) => {
      if (showing && event.key === 'Escape' && !event.defaultPrevented && calm()) silenceIosActivation();
    };
    const screen = document.querySelector('[data-install-idle]');
    const observer = new MutationObserver(check);
    if (screen) observer.observe(screen, { attributes: true, attributeFilter: ['data-install-idle'] });
    window.addEventListener(COMPLETED_EVENT, earned);
    window.addEventListener(IOS_ACTIVATION_EVENT, check);
    document.addEventListener('visibilitychange', check);
    document.addEventListener('focusin', check);
    document.addEventListener('keydown', escape);
    check();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener(COMPLETED_EVENT, earned);
      window.removeEventListener(IOS_ACTIVATION_EVENT, check);
      document.removeEventListener('visibilitychange', check);
      document.removeEventListener('focusin', check);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(IOS_SHARE_URL_PREFIX);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch { /* clipboard unavailable — the link is visible to copy by hand */ }
  };

  return (
    <AnimatePresence initial={false}>
      {isIos && visible && (
        <MotionSurface
          ref={card}
          role="status"
          data-testid="ios-share-activation"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
          transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.short / 1000 } }}
          className="fixed z-[80] rounded-[16px] border border-black/[0.08] bg-white p-4 shadow-[0_16px_44px_-16px_rgba(0,0,0,0.3)] dark:border-white/[0.1] dark:bg-apple-tile-2 left-4 right-4 bottom-[max(env(safe-area-inset-bottom),16px)] sm:left-auto sm:right-4 sm:bottom-4 sm:w-[360px] max-h-[70vh] overflow-y-auto"
        >
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-[15px] font-medium leading-snug text-apple-ink dark:text-white">
              {t('iosActivation.title')}
            </span>
            <button
              type="button"
              aria-label={t('iosActivation.dismiss')}
              data-testid="ios-activation-close"
              onClick={() => silenceIosActivation()}
              className="-my-2 -mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-apple-ink-muted transition-colors hover:bg-black/[0.05] hover:text-apple-ink dark:text-white/65 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-pretty text-apple-ink-muted dark:text-white/65">
            {t('iosActivation.body')}
          </p>
          <ol className="mt-3 flex flex-col gap-2 text-[13px] leading-relaxed text-apple-ink dark:text-white/85">
            {(['iosActivation.step1', 'iosActivation.step2', 'iosActivation.step3', 'iosActivation.step4', 'iosActivation.step5'] as const).map((key, i) => (
              <li key={key} className="flex gap-2.5">
                <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-[11px] font-semibold text-apple-ink-muted dark:bg-white/[0.08] dark:text-white/65">{i + 1}</span>
                <span className="min-w-0">{t(key)}</span>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex items-center gap-2 rounded-[10px] bg-black/[0.04] px-3 py-2 dark:bg-white/[0.06]">
            <code className="min-w-0 flex-1 truncate text-[12px] text-apple-ink dark:text-white/85" data-testid="ios-activation-url">{IOS_SHARE_URL_PREFIX}</code>
            <button
              type="button"
              onClick={() => void copyUrl()}
              data-testid="ios-activation-copy"
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-2 text-[12px] font-semibold text-ember-ink hover:bg-black/[0.04] dark:text-ember dark:hover:bg-white/[0.06]"
            >
              <span className="inline-grid items-center justify-items-center">
                <span aria-hidden={copied || undefined} className={copied ? 'col-start-1 row-start-1 flex items-center gap-1.5 translate-y-1 opacity-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none' : 'col-start-1 row-start-1 flex items-center gap-1.5 translate-y-0 opacity-100 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none'}>
                  <Copy className="h-3.5 w-3.5" aria-hidden />{t('iosActivation.copyUrl')}
                </span>
                <span aria-hidden={!copied || undefined} className={copied ? 'col-start-1 row-start-1 flex items-center gap-1.5 translate-y-0 opacity-100 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none' : 'col-start-1 row-start-1 flex items-center gap-1.5 -translate-y-1 opacity-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none'}>
                  <Check className="h-3.5 w-3.5" aria-hidden />{t('action.copied')}
                </span>
              </span>
            </button>
          </div>
          <p className="mt-2.5 text-[12px] leading-relaxed text-apple-ink-muted dark:text-white/55">
            {t('iosActivation.limit')}
          </p>
        </MotionSurface>
      )}
    </AnimatePresence>
  );
}
