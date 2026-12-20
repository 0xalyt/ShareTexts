import React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'motion/react';
import { ArrowUp } from 'lucide-react';
import { DUR, SPRING } from '../lib/motion/tokens';
import { useMotionPreference } from '../lib/useMotionPreference';

/**
 * Full-viewport drag-and-drop overlay rendered via portal so the entire screen
 * gives immediate, calm, consistent drop feedback across Home, Rooms, and Spaces.
 */
export function GlobalDropOverlay({
  open,
  title,
  subtitle,
  itemCount = 0,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  itemCount?: number;
}) {
  const quiet = useMotionPreference();
  if (typeof document === 'undefined') return null;

  const badgeLabel = itemCount > 1 ? `${itemCount}` : null;

  return createPortal(
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {open ? title : ''}
      </div>
      <AnimatePresence>
        {open && (
          <m.div
            key="global-drop-overlay"
            data-testid="global-drop-overlay"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: quiet ? 0 : DUR.micro / 1000 }}
            className="fixed inset-0 z-[85] pointer-events-none flex items-center justify-center bg-apple-canvas/80 backdrop-blur-[6px] dark:bg-night-950/82"
          >
            <div className="pointer-events-none absolute inset-3 sm:inset-5 rounded-[24px] border-2 border-dashed border-ember/65 dark:border-azure-400/65" />
            <m.div
              initial={quiet ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={quiet ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 4 }}
              transition={quiet ? { duration: 0 } : { type: 'spring', ...SPRING.snap }}
              className="relative flex flex-col items-center gap-2.5 rounded-[24px] border border-black/[0.08] bg-white/95 px-8 py-6 text-center shadow-[0_20px_60px_rgba(0,0,0,0.14)] dark:border-white/[0.12] dark:bg-[#202123]/95"
            >
              <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-ember/12 text-ember dark:bg-azure-400/15 dark:text-azure-400">
                <ArrowUp className="h-5 w-5" strokeWidth={2.4} />
                {badgeLabel && (
                  <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#202123] px-1 text-[11px] font-medium text-white tabular-nums dark:bg-[#ededee] dark:text-[#202123]">
                    {badgeLabel}
                  </span>
                )}
              </span>
              <span className="text-[17px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">
                {title}
              </span>
              {subtitle && (
                <span className="text-[13px] text-apple-ink-muted dark:text-white/65">
                  {subtitle}
                </span>
              )}
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
    </>,
    document.body,
  );
}
