import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { X, Download } from 'lucide-react';
import { MotionSurface } from './ui/MotionSurface';
import { DUR, SPRING } from '../lib/motion/tokens';
import { useMotionPreference } from '../lib/useMotionPreference';
import { useI18n } from '../lib/i18n';
import { ShareTextsLogo } from './ShareTextsLogo';
import { COMPLETED_EVENT } from '../lib/completedItems';
import {
  hasInstallPrompt, initInstallCapture, isManualInstallPlatform,
  INSTALL_STATE_EVENT, promptInstall, shouldOfferInstall, silenceInstall,
} from '../lib/pwaInstall';

/** Never compete with pairing, a room, a sheet, or someone's keyboard. */
function calm(): boolean {
  if (document.visibilityState !== 'visible') return false;
  if (!document.querySelector('[data-install-idle="true"]')) return false;
  // One quiet offer at a time: never stack on the iOS share activation.
  if (document.querySelector('[data-testid="ios-share-activation"]')) return false;
  for (const dialog of document.querySelectorAll('[role="dialog"], [role="listbox"], [role="menu"], dialog[open]')) {
    if (!dialog.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
  }
  const active = document.activeElement as HTMLElement | null;
  return !active?.closest('input, textarea, select, [contenteditable="true"]');
}

/** Earned by two completed items, offered on the next quiet home screen.
 * No backdrop, focus grab, or automatic browser prompt. Every "no" is final. */
export function InstallNudge() {
  const { t } = useI18n();
  const reduced = useMotionPreference();
  const card = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [manual, setManual] = useState(false);

  useEffect(() => {
    initInstallCapture();
    let timer = 0;
    let finished = false;
    let showing = false;
    let calmSince = 0;
    let shownAt = 0;
    let eligibleAt = performance.now() + 12_000;

    const check = () => {
      window.clearTimeout(timer);
      if (finished) return;
      if (!shouldOfferInstall()) {
        showing = false;
        calmSince = 0;
        setVisible(false);
        return;
      }
      const now = performance.now();
      if (!calm()) {
        // Withdraw, not refuse. A full quiet interval is needed to return.
        showing = false;
        calmSince = 0;
        setVisible(false);
      } else if (!showing) {
        if (!calmSince) calmSince = now;
        if (now >= eligibleAt && now - calmSince >= 4_000) {
          setManual(isManualInstallPlatform() && !hasInstallPrompt());
          setVisible(true);
          showing = true;
          shownAt = now;
        }
      } else if (now - shownAt >= 26_000 &&
        !card.current?.contains(document.activeElement) && !card.current?.matches(':hover')) {
        // Ignoring the card isn't a refusal. Never time out a focused action.
        finished = true;
        showing = false;
        setVisible(false);
        return;
      }
      timer = window.setTimeout(check, showing ? 500 : 1000);
    };
    const earned = () => {
      if (!showing) eligibleAt = performance.now() + 4_000;
      check();
    };
    const escape = (event: KeyboardEvent) => {
      if (showing && event.key === 'Escape' && !event.defaultPrevented && calm()) silenceInstall();
    };
    // Observe only the owning screen's state, not every frame of the film.
    const screen = document.querySelector('[data-install-idle]');
    const observer = new MutationObserver(check);
    if (screen) observer.observe(screen, { attributes: true, attributeFilter: ['data-install-idle'] });
    window.addEventListener(COMPLETED_EVENT, earned);
    window.addEventListener('sharetext:installable', earned);
    window.addEventListener(INSTALL_STATE_EVENT, check);
    document.addEventListener('visibilitychange', check);
    document.addEventListener('focusin', check);
    document.addEventListener('keydown', escape);
    check();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener(COMPLETED_EVENT, earned);
      window.removeEventListener('sharetext:installable', earned);
      window.removeEventListener(INSTALL_STATE_EVENT, check);
      document.removeEventListener('visibilitychange', check);
      document.removeEventListener('focusin', check);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  return (
    <AnimatePresence initial={false}>
      {visible && (
        <MotionSurface
          ref={card}
          role="status"
          data-testid="install-nudge"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
          transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.short / 1000 } }}
          className="fixed z-[80] rounded-[16px] border border-black/[0.08] bg-white p-4 shadow-[0_16px_44px_-16px_rgba(0,0,0,0.3)] dark:border-white/[0.1] dark:bg-apple-tile-2 left-4 right-4 bottom-[max(env(safe-area-inset-bottom),16px)] sm:left-auto sm:right-4 sm:bottom-4 sm:w-[360px]"
        >
          <div className="flex items-center gap-2">
            <ShareTextsLogo size={24} />
            <span className="min-w-0 flex-1 text-[15px] font-medium leading-snug text-apple-ink dark:text-white">
              {t('install.title')}
            </span>
            <button
              type="button"
              aria-label={t('install.never')}
              data-testid="install-close"
              onClick={() => silenceInstall()}
              className="-my-2 -mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-apple-ink-muted transition-colors hover:bg-black/[0.05] hover:text-apple-ink dark:text-white/65 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-pretty text-apple-ink-muted dark:text-white/65">
            {manual ? t('install.iosBody') : t('install.body')}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {!manual && (
              <button
                type="button"
                data-testid="install-cta"
                onClick={async () => {
                  const shown = await promptInstall();
                  if (!shown) silenceInstall();
                  setVisible(false);
                }}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-apple-ink px-4 text-[12px] font-medium text-white transition-colors hover:bg-apple-ink/90 dark:bg-white dark:text-night-900 dark:hover:bg-white/90"
              >
                <Download className="h-4 w-4" aria-hidden />
                {t('install.cta')}
              </button>
            )}
            <button
              type="button"
              data-testid="install-never"
              onClick={() => silenceInstall()}
              className="inline-flex min-h-11 items-center justify-center rounded-full px-3 text-[12px] font-medium text-apple-ink-muted transition-colors hover:bg-black/[0.05] hover:text-apple-ink dark:text-white/65 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              {t('install.never')}
            </button>
          </div>
        </MotionSurface>
      )}
    </AnimatePresence>
  );
}

export default InstallNudge;
