import React from 'react';
import { motion } from 'motion/react';
import { Check } from 'lucide-react';
import { FileTypeIcon } from './FileTypeIcon';
import { useMotionPreference } from '../lib/useMotionPreference';
import { DUR, SPRING } from '../lib/motion/tokens';
import { usePointerMotionIntent } from '../lib/motionIntent';

/** Keep the file recognizable through the handoff. Only a real completed
 * attachment (with bytes available) earns the stamp. The spring retargets
 * from the current picture; restored/history cards don't replay a flourish. */
export function TransferStamp({ name, mimeType, complete, active = false }: { name: string; mimeType?: string; complete: boolean; active?: boolean }) {
  const reduced = useMotionPreference();
  const pointer = usePointerMotionIntent();
  const quiet = reduced || !pointer;
  return (
    <span className="st-transfer-stamp" data-complete={complete} data-testid="transfer-stamp" aria-hidden="true">
      {/* File-box reference: a recognizable file lifts out of a fixed tray
          while bytes move, then rests when they really finish. No loop,
          pretend progress, or replay for already-complete history. */}
      <svg width="30" height="30" viewBox="0 0 30 30" className="text-apple-ink-muted dark:text-white/65" aria-hidden>
        <path d="M3 21v5a2 2 0 0 0 2 2h20a2 2 0 0 0 2-2v-5M3 21h7l2 3h6l2-3h7" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      </svg>
      <motion.span
        className="absolute left-[5px] top-[2px]"
        data-testid="transfer-stamp-file"
        initial={false}
        animate={{ y: active && !complete && !quiet ? -4 : 0 }}
        transition={quiet ? { duration: 0 } : { type: 'spring', ...SPRING.snap }}
      ><FileTypeIcon name={name} mimeType={mimeType} size={20} /></motion.span>
      <motion.span
        className="st-transfer-stamp-check"
        initial={false}
        animate={{ opacity: complete ? 1 : 0, scale: quiet || complete ? 1 : .85 }}
        transition={quiet ? { duration: 0 } : {
          scale: { type: 'spring', ...SPRING.snap },
          opacity: { duration: DUR.micro / 1000 },
        }}
      ><Check strokeWidth={2.8} /></motion.span>
    </span>
  );
}
