import React, { useEffect, useState } from 'react';
import { useI18n } from '../lib/i18n';
import { generateTOTP, getTOTPRemainingSeconds } from '../lib/totp';
import { cn } from '../lib/utils';

/** Compact live pairing code — used inside Connection details, so a dropped
 *  device can rejoin without reopening the Connect screen, without exposing
 *  the code continuously on screen. Re-ticks every second. */
export function PairingMini({ secret, createdAt, className }: { secret: string, createdAt?: number, className?: string }) {
  const { t } = useI18n();
  const [code, setCode] = useState(() => generateTOTP(secret, createdAt));
  const [remaining, setRemaining] = useState(() => getTOTPRemainingSeconds(createdAt));
  useEffect(() => {
    const t = setInterval(() => {
      setCode(generateTOTP(secret, createdAt));
      setRemaining(getTOTPRemainingSeconds(createdAt));
    }, 1000);
    return () => clearInterval(t);
  }, [secret, createdAt]);
  return (
    <div className={cn("rounded-[12px] bg-apple-parchment/60 dark:bg-apple-tile-1 border border-apple-divider/60 dark:border-apple-tile-3 p-3", className)}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-[13px] font-medium tracking-normal text-apple-ink-muted">{t('details.rejoinLabel')}</span>
        <span className={cn("text-[12px] font-medium tnum", remaining <= 3 ? "text-status-danger" : "text-apple-ink-muted")}>
          {Math.ceil(remaining)}s
        </span>
      </div>
      <div className="flex justify-between gap-1">
        {code.split('').map((d, i) => (
          <React.Fragment key={i}>
            <span className="flex-1 aspect-[3/4] bg-white dark:bg-black rounded-[8px] border border-apple-divider/50 dark:border-apple-tile-3 flex items-center justify-center st-code text-[16px] font-medium text-apple-ink dark:text-white">
              {d}
            </span>
            {i === 2 && <span className="w-1.5" />}
          </React.Fragment>
        ))}
      </div>
      <p className="text-[12px] text-apple-ink-muted mt-2 leading-snug">
        {t('details.rejoinNote')}
      </p>
    </div>
  );
}
