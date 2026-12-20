import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, Share2 } from 'lucide-react';
import { Sheet } from './ui/Sheet';
import { TactileButton } from './TactileButton';
import { useI18n } from '../lib/i18n';
import { hapticSuccess, hapticTap } from '../lib/haptics';
import { IOS_SHARE_URL_PREFIX, isIosPlatform } from '../lib/iosShareActivation';
import { hasInstallPrompt, initInstallCapture, isStandalone, promptInstall } from '../lib/pwaInstall';

export function ShareTargetSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [canInstall, setCanInstall] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [copied, setCopied] = useState(false);
  const isIos = isIosPlatform();

  useEffect(() => {
    if (!open) return;
    initInstallCapture();
    const sync = () => {
      setCanInstall(hasInstallPrompt());
      setInstalled(isStandalone());
    };
    sync();
    window.addEventListener('sharetext:installable', sync);
    window.addEventListener('sharetext:installed', sync);
    return () => {
      window.removeEventListener('sharetext:installable', sync);
      window.removeEventListener('sharetext:installed', sync);
    };
  }, [open]);

  const handleInstall = async () => {
    hapticTap();
    const accepted = await promptInstall();
    if (accepted) {
      setInstalled(true);
      hapticSuccess();
    }
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(IOS_SHARE_URL_PREFIX);
      setCopied(true);
      hapticSuccess();
      window.setTimeout(() => setCopied(false), 2400);
    } catch { /* clipboard unavailable — link remains visible to copy by hand */ }
  };

  return (
    <Sheet open={open} onClose={onClose} labelledBy="share-target-title" maxWidth={480} testId="ios-share-activation">
      <div className="flex flex-col gap-4" data-testid="share-target-sheet">
        <div className="pr-9">
          <div className="flex items-center gap-2">
            <Share2 className="h-5 w-5 text-apple-ink-muted dark:text-white/65" strokeWidth={1.6} aria-hidden />
            <h2 id="share-target-title" className="text-[20px] font-medium tracking-[-0.01em] text-balance text-apple-ink dark:text-white">
              {t('shareTarget.title')}
            </h2>
          </div>
          <p className="mt-1.5 text-[14px] leading-relaxed text-pretty text-apple-ink-muted dark:text-white/65">
            {t('shareTarget.subtitle')}
          </p>
        </div>

        {/* Android & Desktop PWA Share Target */}
        <section className="rounded-[16px] border border-black/[0.06] bg-white/80 p-4 dark:border-white/10 dark:bg-white/[0.05]">
          <h3 className="text-[15px] font-medium text-apple-ink dark:text-white">
            {t('shareTarget.pwaHeading')}
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-pretty text-apple-ink-muted dark:text-white/65">
            {installed ? t('shareTarget.pwaInstalled') : t('shareTarget.pwaBody')}
          </p>
          {canInstall && !installed && (
            <TactileButton
              onClick={() => void handleInstall()}
              data-testid="share-target-install-btn"
              className="mt-3 w-full justify-center bg-apple-ink text-white hover:bg-apple-ink/90 dark:bg-white dark:text-apple-ink dark:hover:bg-white/90"
            >
              <Download className="h-4 w-4" aria-hidden />
              {t('install.cta')}
            </TactileButton>
          )}
        </section>

        {/* iPhone & iPad Shortcuts Share Sheet */}
        <section className={`rounded-[16px] border p-4 ${isIos ? 'border-apple-ink/15 bg-white dark:border-white/20 dark:bg-white/[0.07]' : 'border-black/[0.06] bg-white/80 dark:border-white/10 dark:bg-white/[0.05]'}`}>
          <h3 className="text-[15px] font-medium text-apple-ink dark:text-white">
            {t('shareTarget.iosHeading')}
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-pretty text-apple-ink-muted dark:text-white/65">
            {t('iosActivation.body')}
          </p>
          <ol className="mt-3 flex flex-col gap-2 text-[13px] leading-relaxed text-apple-ink dark:text-white/85">
            {(['iosActivation.step1', 'iosActivation.step2', 'iosActivation.step3', 'iosActivation.step4', 'iosActivation.step5'] as const).map((key, i) => (
              <li key={key} className="flex gap-2.5">
                <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-[11px] font-semibold tabular-nums text-apple-ink-muted dark:bg-white/[0.08] dark:text-white/65">
                  {i + 1}
                </span>
                <span className="min-w-0">{t(key)}</span>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex items-center gap-2 rounded-[10px] bg-black/[0.04] px-3 py-2 dark:bg-white/[0.06]">
            <code className="min-w-0 flex-1 truncate text-[12px] text-apple-ink dark:text-white/85" data-testid="share-target-ios-url">
              {IOS_SHARE_URL_PREFIX}
            </code>
            <button
              type="button"
              onClick={() => void handleCopyUrl()}
              data-testid="share-target-copy-url"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold text-ember-ink transition-colors hover:bg-black/[0.04] active:scale-[0.96] dark:text-ember dark:hover:bg-white/[0.06]"
            >
              {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
              {copied ? t('action.copied') : t('iosActivation.copyUrl')}
            </button>
          </div>
          <p className="mt-2.5 text-[12px] leading-relaxed text-apple-ink-muted dark:text-white/55">
            {t('iosActivation.limit')}
          </p>
        </section>
      </div>
    </Sheet>
  );
}
