import { motion } from 'motion/react';
import { SPRING, fade } from '../../lib/motion/tokens';
import { ArtInteraction } from './ArtInteraction';

/** Original Pin UI-inspired drawing. The screen is a second, real way to
 * show the linking QR, not a miniature pretend browser. No idle animation. */
export function DeskComputer({ size = 208, className, onActivate, label, disabled }: {
  size?: number; className?: string; onActivate?: () => void; label?: string; disabled?: boolean;
}) {
  return (
    <ArtInteraction size={size} className={className} onActivate={onActivate} label={label} disabled={disabled}>
    {({ engaged, down, reduce }) => (
    <svg viewBox="0 0 260 168" width={size} height={size * 168 / 260}
      fill="none" stroke="var(--st-art-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" data-art="desk-computer">
      {/* Tower: three flat planes, lit by the existing illustration palette. */}
      <path d="m178 18 37-10 29 16-37 11Z" className="st-art-body" />
      <path d="m178 18 29 17v84l-29-17Z" className="st-art-shade" />
      <path d="m207 35 37-11v84l-37 11Z" className="st-art-body" />
      <path d="m215 47 21-6m-21 15 21-6m-21 47 21-6m-21 12 21-6" opacity=".25" />
      <circle cx="224" cy="74" r="3" />
      <motion.circle cx="224" cy="74" r="2" fill="var(--st-art-accent)" stroke="none"
        initial={false} animate={{ opacity: engaged ? 1 : 0 }} transition={fade()} />
      <path d="m183 89 16 9m-16-3 16 9" opacity=".25" />
      {/* Cable is behind the monitor, not a separate moving signal. */}
      <path d="M181 106c-10 12-5 21-24 24l-24 5" opacity=".3" />
      <path d="m77 106-1 18-18 9 30 11 28-11-23-8 1-16" className="st-art-shade" />
      {/* Monitor casing and inset glass retain concentric corners. */}
      <path d="m31 25 92 18a8 8 0 0 1 6 8v64a5 5 0 0 1-7 5l-92-19a8 8 0 0 1-6-8V30a5 5 0 0 1 7-5Z" className="st-art-shade" />
      <path d="m36 23 92 18a8 8 0 0 1 6 8v64a5 5 0 0 1-7 5l-92-19a8 8 0 0 1-6-8V28a5 5 0 0 1 7-5Z" className="st-art-body" />
      <path d="m39 34 85 17v52L39 86Z" className="st-art-shade" />
      <path d="m39 45 85 17" opacity=".2" />
      <path d="m47 40 1 .2m5 1 1 .2m5 1 1 .2" strokeWidth="2.5" opacity=".4" />
      {/* The ShareTexts two-tile mark is the only brand-coloured detail. */}
      <g className="st-art-accent" stroke="currentColor" transform="matrix(1 .2 0 1 68 57)">
        <motion.g data-art-moving initial={false}
          animate={{ x: reduce || !engaged || down ? 0 : -3, y: reduce || !engaged || down ? 0 : -2 }} transition={SPRING.snap}>
        <rect width="13" height="13" rx="4" />
        </motion.g>
        <motion.g data-art-moving initial={false}
          animate={{ x: reduce || !engaged || down ? 0 : 3, y: reduce || !engaged || down ? 0 : 2 }} transition={SPRING.snap}>
        <rect x="11" y="11" width="13" height="13" rx="4" />
        </motion.g>
        <motion.path d="m9 9 6 6" initial={false} animate={{ opacity: engaged ? 1 : 0.45 }} transition={fade()} />
      </g>
      <path d="m74 101 12 2.5" opacity=".3" />
      {/* Keyboard and mouse ground the desk without adding tiny fake text. */}
      <motion.g data-art-moving initial={false} animate={{ y: reduce || !down ? 0 : 2 }} transition={SPRING.snap}>
      <path d="m139 127 66 13-31 18-66-14Z" className="st-art-shade" />
      <path d="m139 123 66 13v4l-66-13-31 17v-4Z" className="st-art-body" />
      <path d="m139 123 66 13-31 18-66-14Z" className="st-art-body" />
      <path d="m139 130 45 9m-52-5 45 9m-30-9 6-4m7 7 6-4m7 7 6-4m-35 4 20 4" opacity=".3" />
      </motion.g>
      <motion.g data-art-moving initial={false}
        animate={{ x: reduce || !engaged ? 0 : 2, y: reduce || !engaged ? 0 : -1 }} transition={SPRING.snap}>
      <path d="m217 126 9-5c7-4 19 3 12 8l-9 5c-7 4-19-3-12-8Z" className="st-art-shade" />
      <path d="m225 124 5 1" opacity=".4" />
      </motion.g>
    </svg>
    )}
    </ArtInteraction>
  );
}
