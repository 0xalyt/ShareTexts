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
      {/* The type tile owns its full footprint. An absolute 38px tile in a
          30px tray hid the tray and put the completion seal over its glyph. */}
      <motion.span
        className="inline-flex"
        data-testid="transfer-stamp-file"
        initial={false}
        animate={{ y: active && !complete && !quiet ? -4 : 0 }}
        transition={quiet ? { duration: 0 } : { type: 'spring', ...SPRING.snap }}
      ><FileTypeIcon name={name} mimeType={mimeType} size={20} neutral /></motion.span>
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
