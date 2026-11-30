import React from 'react';

/** Original local studio renders, made from our own geometry and materials.
 * The announced category selects the object; the browser does not reveal an
 * exact chassis/model, so these are decorative, not model-identification photos.
 * Keep the real name/model as text. No external image service or Apple artwork.
 * Source: scripts/render-nearby-devices.py. Alpha works on either theme. */
export function DevicePortrait({ kind, className = '' }: {
  kind: 'phone' | 'tablet' | 'desktop';
  className?: string;
}) {
  return <img src={`/devices/${kind}.webp`} width={720} height={576} alt="" aria-hidden="true" draggable={false} decoding="async" className={className} />;
}
