import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { WifiOff } from 'lucide-react';
import { cn } from '../lib/utils';
import { useI18n } from '../lib/i18n';

/**
 * AnnouncementBar — the thin system-status strip, and the one announcement
 * a tool app is allowed to run: the truth about the connection it needs.
 *
 * The bar pattern usually decays into marketing (a dismissible ad for
 * whatever shipped last week). ShareTexts has nothing to sell and nothing
 * new to shout about, so the pattern is used for the one message that is
 * always true when it appears: this device has no network, and a
 * device-to-device transfer — whatever the marketing says — still needs
 * one. Until this existed, going offline was silent: the room just stopped
 * answering and every failure surfaced later, one action at a time.
 *
 * Live rooms reserve a row below their header; their status must never
 * cover a destination, tab or composer. Other screens use a compact pill
 * below the navigation. It appears and disappears with the
 * browser's own online/offline events — no dismiss button, because the
 * way to make it leave is to come back online, which is also the fix.
 */
export function OfflineBanner({ className, inline = false }: { className?: string; inline?: boolean }) {
  const { t } = useI18n();
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );

  useEffect(() => {
    const up = () => setOffline(false);
    const down = () => setOffline(true);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  return (
    <AnimatePresence>
      {offline && (
        <motion.div
          key="net"
          role="status"
          data-testid={inline ? 'room-offline-banner' : 'offline-banner'}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className={cn(
            'mx-auto flex w-max items-center gap-2 rounded-full bg-apple-ink px-3.5 py-2 shadow-lg dark:bg-apple-tile-3',
            inline
              ? 'relative my-2 max-w-[calc(100%_-_24px)] shrink-0'
              : 'st-offline-floating fixed left-0 right-0 top-[calc(env(safe-area-inset-top)_+_5rem)] z-[85] max-w-[92vw]',
            className
          )}
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-white/70 dark:text-white/60" aria-hidden />
          <span className="min-w-0 text-center text-[12px] font-medium leading-snug text-white dark:text-white/90">
            {t('net.offline')}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default OfflineBanner;
