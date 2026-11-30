import React, { useEffect, useId, useState } from 'react';
import { Download } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { cn } from '../lib/utils';
import { hasInstallPrompt, initInstallCapture, INSTALL_STATE_EVENT, isManualInstallPlatform, isStandalone, promptInstall } from '../lib/pwaInstall';

/**
 * InstallLink — the quiet, permanent way to install.
 *
 * The nudge is the ask; this is the answer for people who said "not now" and
 * then changed their mind. It only exists when the browser can actually do it
 * (a real `beforeinstallprompt` is parked, or Safari has its manual path).
 * An explicit help link stays available after declining the automatic offer.
 */
export function InstallLink({ className }: { className?: string }) {
  const { t } = useI18n();
  const [available, setAvailable] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const manual = isManualInstallPlatform() && !hasInstallPrompt();

  useEffect(() => {
    initInstallCapture();
    const sync = () => setAvailable((hasInstallPrompt() || isManualInstallPlatform()) && !isStandalone());
    sync();
    window.addEventListener('sharetext:installable', sync);
    window.addEventListener('sharetext:installed', sync);
    window.addEventListener(INSTALL_STATE_EVENT, sync);
    return () => {
      window.removeEventListener('sharetext:installable', sync);
      window.removeEventListener('sharetext:installed', sync);
      window.removeEventListener(INSTALL_STATE_EVENT, sync);
    };
  }, []);

  if (!available) return null;

  return (
    <div className="relative">
    <button
      type="button"
      data-testid="footer-install"
      aria-expanded={manual ? helpOpen : undefined}
      aria-controls={manual ? helpId : undefined}
      onClick={async () => {
        if (manual) { setHelpOpen(open => !open); return; }
        const shown = await promptInstall();
        if (!shown) setAvailable(false);
      }}
      className={cn(
        'inline-flex min-h-[44px] items-center gap-1.5 text-[13px] font-medium text-apple-ink-muted transition-colors',
        'hover:text-apple-ink dark:text-white/60 dark:hover:text-white',
        className,
      )}
    >
      <Download className="h-3.5 w-3.5" aria-hidden />
      {manual ? t('install.manual') : t('install.cta')}
    </button>
    {manual && helpOpen && (
      <p id={helpId} className="max-w-[280px] pb-3 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">
        {t('install.iosBody')}
      </p>
    )}
    </div>
  );
}
