import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { History } from 'lucide-react';
import type { HistorySyncState } from '../types';
import { useI18n } from '../lib/i18n';
import { useMotionPreference } from '../lib/useMotionPreference';
import { DUR, EASE } from '../lib/motion/tokens';

/**
 * The room's one honest word about an in-flight history sync. It floats
 * above the top of the thread — never inside the layout — so arriving
 * history can reflow the list without the affordance itself shifting or
 * stealing a tap. It exists only while the sync is genuinely running:
 * completion, failure and legacy peers (no capability, no offer) all render
 * nothing, because a finished fact is the messages themselves.
 *
 * The count is the truth the engine knows: `received` merged so far out of
 * the offer's upper bound `total` (the real total can be lower — messages
 * this device already holds are skipped — so the number never claims more
 * than "of"). Reduced motion keeps every word and number; only the gentle
 * entrance is dropped.
 */
export const HistorySyncIndicator: React.FC<{ sync: HistorySyncState | undefined }> = ({ sync }) => {
  const { t } = useI18n();
  const reduced = useMotionPreference();
  const syncing = sync?.state === 'syncing';
  const hasBounds = syncing && sync.total > 0;
  const label = syncing
    ? hasBounds
      ? `${t('sync.syncing')} ${t('sync.progress', { received: String(sync.received), total: String(sync.total) })}`
      : t('sync.syncing')
    : '';
  const transition = { duration: reduced ? 0 : DUR.medium / 1000, ease: EASE.out };
  return (
    <>
      {/* The state itself is announced once; the per-batch counter ticks
          stay out of the live region so a screen reader is not read every
          batch. The visible pill carries the numbers for sighted readers. */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {syncing ? t('sync.syncing') : ''}
      </div>
      <AnimatePresence initial={false}>
        {syncing && (
          <motion.div
            key="history-sync"
            data-testid="history-sync-indicator"
            initial={{ opacity: 0, y: reduced ? 0 : -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={transition}
            className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center"
          >
            <span className="flex items-center gap-1.5 rounded-full bg-apple-canvas/85 dark:bg-night-800/85 px-3 py-1.5 text-[12px] font-medium text-apple-ink-muted dark:text-white/65 shadow-sm border border-apple-divider/50 dark:border-white/10 backdrop-blur-sm">
              <History className="w-3.5 h-3.5" aria-hidden />
              <span aria-hidden>{label}</span>
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
