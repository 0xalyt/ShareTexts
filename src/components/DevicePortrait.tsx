import React from 'react';

const galaxyPhotos: Record<string, string> = {
  '1': 'galaxy-s23', '6': 'galaxy-s23-plus', '8': 'galaxy-s23-ultra',
};

/** Existing model hints may select a local reference photo, never a guessed
 * model or colour. Unknown hardware keeps our original category artwork.
 * No high-entropy APIs or remote lookups. Credits: /devices/credits.txt. */
export function DevicePortrait({ kind, model = '', className = '' }: {
  kind: 'phone' | 'tablet' | 'desktop';
  model?: string;
  className?: string;
}) {
  const hint = model.trim().replace(/^SAMSUNG\s+/i, '');
  const galaxy = /^SM-S91([168])(?:B|E|N|U1?|W|0)(?:\/DS)?$/i.exec(hint);
  const photo = kind === 'phone'
    ? /^Pixel 8$/i.test(hint) ? 'pixel-8' : galaxy ? galaxyPhotos[galaxy[1]] : null
    : null;
  const fallback = `/devices/${kind}.webp`;
  return <img src={photo ? `/devices/${photo}.webp` : fallback} width={720} height={576} alt="" aria-hidden="true" draggable={false} decoding="async" className={className}
    onError={({ currentTarget }) => {
      if (currentTarget.getAttribute('src') !== fallback) currentTarget.src = fallback;
    }} />;
}
