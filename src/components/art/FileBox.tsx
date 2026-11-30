import { useState } from 'react';
import { motion } from 'motion/react';
import { SPRING, fade } from '../../lib/motion/tokens';
import { useI18n } from '../../lib/i18n';
import { ArtInteraction } from './ArtInteraction';

/** Original open-box drawing. Blank dividers, never fabricated saved files.
 * Hover previews the lift; tap/Enter keeps it open, and a second tap settles it.
 * The label names the drawing so it cannot be mistaken for stored content. */
export function FileBox({ size = 160, className }: { size?: number; className?: string }) {
  const { t } = useI18n();
  const [lifted, setLifted] = useState(false);
  return (
    <ArtInteraction size={size} className={className} label={t('art.fileBoxLift')}
      selected={lifted} onActivate={() => setLifted((value) => !value)}>
    {({ engaged, down, reduce }) => {
      const lift = reduce ? 0 : down ? 1.15 : lifted ? 1 : engaged ? 0.6 : 0;
      return (
    <svg viewBox="0 0 220 160" width={size} height={size * 160 / 220}
      fill="none" stroke="var(--st-art-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" data-art="file-box">
      {/* Open back and interior. Faces use the same light in both themes. */}
      <path d="m34 69 68-32 86 25-66 35Z" className="st-art-shade" stroke="none" />
      <path d="M102 37v66l86 26V62Z" className="st-art-shade" />
      {/* Blank dividers: a saved collection, not a fabricated file list. */}
      <motion.g data-art-moving data-art-folder="back" initial={false}
        animate={{ y: -16 * lift, x: 3 * lift }} transition={SPRING.snap}>
      <path d="M79 41v53l82 24V47l-19-6-9 8-30-9-7-12-17-5Z" className="st-art-body" />
      <path d="m87 53 64 19m-64-8 64 19" opacity=".18" />
      </motion.g>
      <motion.g data-art-moving data-art-folder="middle" initial={false}
        animate={{ y: -12 * lift }} transition={SPRING.snap}>
      <path d="M61 54v54l83 24V66l-38-11-6-12-20-6-8 8-11-3Z" className="st-art-shade" />
      <path d="m71 67 63 19" opacity=".18" />
      </motion.g>
      <motion.g data-art-moving data-art-folder="front" initial={false}
        animate={{ y: -8 * lift, x: -3 * lift }} transition={SPRING.snap}>
      <path d="M44 67v53l82 24V79l-18-5-7-12-22-7-8 8-27-8Z" className="st-art-body" />
      {/* One small orange tab, with no orange wash across the entire box. */}
      <path d="m78 57 20 6 5 9-32-9Z" fill="var(--st-art-accent)" stroke="none" />
      <motion.path d="m78 57 20 6 5 9-32-9Z" fill="none" stroke="var(--st-art-ink)"
        initial={false} animate={{ opacity: lifted ? 1 : engaged ? 0.35 : 0 }} transition={fade()} />
      </motion.g>
      {/* Front lip occludes the lower dividers, so they sit inside the box. */}
      <path d="m34 69 88 27v56l-88-27Z" className="st-art-body" />
      <path d="m122 96 66-34v66l-66 24Z" className="st-art-shade" />
      <path d="m34 69 88 27 66-34m-66 34v56" />
      <path d="m142 104 24-12" strokeWidth="4" />
      <path d="m68 105 20 6v11l-20-6Z" className="st-art-shade" />
      <path d="m74 112 8 2.5" opacity=".3" />
    </svg>
      );
    }}
    </ArtInteraction>
  );
}
