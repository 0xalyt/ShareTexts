import React from 'react';
import { m } from 'motion/react';
import { Check } from 'lucide-react';
import { FileTypeIcon } from './FileTypeIcon';
import { useMotionPreference } from '../lib/useMotionPreference';
import { DUR, SPRING } from '../lib/motion/tokens';
import { usePointerMotionIntent } from '../lib/motionIntent';

/** Keep the file recognizable through the handoff. Only a real completed
 * attachment (with bytes available) earns the stamp. The spring retargets
 * from the current picture; restored/history cards don't replay a flourish.
 * In flight, the object carries its own progress: the same conic ring grammar
 * as the transfer pill, quiet ink, transform/opacity only — so the card body
 * shows the work instead of relying on text alone. */
export function TransferStamp({ name, mimeType, complete, active = false, progress }: { name: string; mimeType?: string; complete: boolean; active?: boolean; progress?: number }) {
  const reduced = useMotionPreference();
  const pointer = usePointerMotionIntent();
  const quiet = reduced || !pointer;
  const pct = typeof progress === 'number' && Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const inFlight = active && !complete;
  return (
    <span className="st-transfer-stamp" data-complete={complete} data-testid="transfer-stamp" aria-hidden="true">
      {inFlight && (
        <>
          <span className="st-transfer-stamp-track" />
          <span
            className="st-transfer-stamp-ring"
            data-testid="transfer-stamp-ring"
            style={{ background: `conic-gradient(currentColor ${pct * 360}deg, transparent 0)` }}
          />
        </>
      )}
      {/* The type tile owns its full footprint. An absolute 38px tile in a
          30px tray hid the tray and put the completion seal over its glyph. */}
      <m.span
        className="inline-flex"
        data-testid="transfer-stamp-file"
        initial={false}
        animate={{ y: active && !complete && !quiet ? -4 : 0 }}
        transition={quiet ? { duration: 0 } : { type: 'spring', ...SPRING.snap }}
      ><FileTypeIcon name={name} mimeType={mimeType} size={20} neutral /></m.span>
      <m.span
        className="st-transfer-stamp-check"
        initial={false}
        animate={{ opacity: complete ? 1 : 0, scale: quiet || complete ? 1 : .85 }}
        transition={quiet ? { duration: 0 } : {
          scale: { type: 'spring', ...SPRING.snap },
          opacity: { duration: DUR.micro / 1000 },
        }}
      ><Check strokeWidth={2.8} /></m.span>
    </span>
  );
}
