/**
 * TypingIndicator — the peer is typing, said quietly.
 *
 * The dots only change opacity while typing is live. The label remains
 * readable with motion off and is announced by the room's live status.
 * ChatView reserves this row even when idle so the thread never jumps.
 */
import React from 'react';
import { motion } from 'motion/react';
import { useMotionPreference } from '../lib/useMotionPreference';
import { useI18n } from '../lib/i18n';
import { DUR, EASE } from '../lib/motion/tokens';

/** One quiet live-state wave, not three bouncing entrances. */
export function TypingDots({ className = '' }: { className?: string }) {
  const reduced = useMotionPreference();
  return (
    <span className={`inline-flex items-center gap-[3px] shrink-0 ${className}`} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="block h-[5px] w-[5px] rounded-full bg-current"
          animate={{ opacity: reduced ? 0.65 : [0.4, 1, 0.4] }}
          transition={reduced ? { duration: 0 } : {
            duration: DUR.hero * 2 / 1000, repeat: Infinity, ease: EASE.inOut, delay: i * DUR.micro / 1000,
          }}
        />
      ))}
    </span>
  );
}

/** Text does the explaining; the dots only confirm that the state is live. */
export function TypingGhostBubble({ align, label }: { align: 'left' | 'right'; label?: string }) {
  const { t } = useI18n();
  const reduced = useMotionPreference();
  return (
    <motion.div
      data-testid="typing-bubble"
      initial={reduced ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reduced ? 0 : DUR.micro / 1000, ease: EASE.out }}
      className={align === 'right' ? 'flex w-full justify-end pr-1' : 'flex w-full justify-start'}
    >
      <div className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] px-3 py-2 text-[12px] leading-4 text-apple-ink-muted dark:text-white/65">
        <TypingDots />
        <span className="truncate" title={label}>{label || t('chat.typing')}</span>
      </div>
    </motion.div>
  );
}
