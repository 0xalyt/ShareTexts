import React, { lazy } from 'react';
const QrArt = lazy(() => import('../qr/QrArt').then(m => ({ default: m.QrArt })));

/** Watermelon's show-qr reveal, using our QR renderer and live invitation.
 * Reference: https://registry.watermelon.sh/r/show-qr.json */
export function ShowQr({ value, label, caption }: { value: string; label: string; caption: string }) {
  return <div className="st-send-qr" data-testid="pairing-qr">
    <div className="mx-auto flex w-[252px] justify-center" data-testid="qr-plate">
      <QrArt value={value} size={252} label={label}
        className="block h-auto w-full drop-shadow-[0_16px_28px_rgba(11,11,12,0.16)] dark:drop-shadow-[0_22px_38px_rgba(0,0,0,0.72)]" />
    </div>
    <p className="mt-3 text-center text-[13px] text-apple-ink-muted dark:text-white/70">{caption}</p>
  </div>;
}
