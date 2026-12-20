import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import type { NearbyDevice } from '../lib/nearby';
import { useI18n } from '../lib/i18n';
import { DevicePortrait } from './DevicePortrait';
import { FeedbackAction } from './ui/FeedbackAction';
import { cn } from '../lib/utils';

/** One tap sends an invitation; the receiver must still approve it. Waiting
 * and recovery stay beside the same device, not below unrelated settings. */
export function NearbyDeviceCard({ device, trusted, busy, disabled, error,
  available = true, onConnect, onUseCode, onCancel,
}: {
  device: NearbyDevice;
  key?: React.Key;
  trusted: boolean;
  busy: boolean;
  disabled: boolean;
  error?: string;
  available?: boolean;
  onConnect: () => void;
  onUseCode: () => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const primary = 'flex min-h-11 w-full items-center justify-between gap-2 rounded-full bg-[#202123] px-4 text-sm font-medium text-white dark:bg-[#ededee] dark:text-[#202123] active:scale-[0.96] transition-transform duration-150 motion-reduce:transform-none disabled:cursor-default disabled:transform-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:focus-visible:outline-white';

  return (
    <article
      style={{ borderRadius: 24 }}
      data-testid="nearby-device-card"
      aria-busy={busy}
      className={cn(
        'relative min-w-0 border bg-white p-2 text-left shadow-[0_2px_6px_rgba(0,0,0,0.03)] dark:bg-[#202123]',
        error ? 'border-status-danger/30' : 'border-black/[0.08] dark:border-white/10',
        disabled && !busy && 'opacity-50'
      )}
    >
      <button
        type="button"
        data-testid="nearby-device-row"
        onClick={onConnect}
        disabled={disabled || busy || !!error}
        // No aria-label: the row already speaks itself (name, model, browser,
        // the Connect action). Overriding it hid visible words from the
        // accessible name — voice control could not target what eyes could see
        // (WCAG 2.5.3 label-in-name).
        aria-busy={busy}
        className="group flex min-h-[72px] w-full min-w-0 items-center gap-3 rounded-2xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink disabled:cursor-default dark:focus-visible:outline-white"
      >
        <span className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-[#f0f1f2] dark:bg-[#2b2d30]" aria-hidden>
          <DevicePortrait kind={device.kind} className="h-full w-full object-contain transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.03] motion-reduce:transform-none" />
          {trusted && <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-white text-status-success dark:bg-[#202123]" title={t('nearby.trusted')}><Check className="h-3.5 w-3.5" aria-hidden /></span>}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-2 pe-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="break-words text-base font-medium leading-snug text-apple-ink dark:text-white">{device.name}</span>
            <span className="mt-1 break-words text-xs leading-snug text-apple-ink-muted dark:text-white/65">{[device.model, device.browser, trusted ? t('nearby.trusted') : ''].filter(Boolean).join(' · ') || t('nearby.nearby')}</span>
          </span>
        </span>
        <span data-testid="nearby-card-connect" className="flex shrink-0 items-center gap-1.5 pe-2 text-[13px] font-medium text-apple-ink dark:text-white">
          {busy ? t('nearby.waiting') : t('nearby.connect')}
          {!busy && <ArrowUpRight className="h-4 w-4" aria-hidden />}
        </span>
      </button>
          {(busy || error) && (
            <div className="px-2 pb-2 pt-3">
              <div data-testid={error ? 'nearby-failure-card' : undefined}>
                  <FeedbackAction busy={busy} label={error || t('nearby.waiting')} />
                  {busy && onCancel && <button type="button" data-testid="nearby-cancel-invite" onClick={onCancel}
                    className="mt-2 min-h-11 w-full rounded-full px-3 text-sm font-medium text-apple-ink-muted hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:text-white/65 dark:hover:bg-white/[0.06] dark:focus-visible:outline-white">
                    {t('nearby.overlay.cancel')}
                  </button>}
                  {error && <p className="my-2 text-[13px] text-apple-ink-muted dark:text-white/65">{available ? t('nearby.retryHint') : t('nearby.gone')}</p>}
                  {error && available && <button type="button" data-testid="nearby-fail-retry" onClick={onConnect} disabled={disabled} className={primary}>{t('nearby.failRetry')}</button>}
                  {error && <button type="button" data-testid="nearby-fail-code" onClick={onUseCode} className={available
                    ? 'mt-2 min-h-11 w-full rounded-full px-3 text-sm font-medium text-apple-ink-muted hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:text-white/65 dark:hover:bg-white/[0.06] dark:focus-visible:outline-white'
                    : primary}>
                    {t('nearby.useCode')}
                  </button>}
              </div>
            </div>
          )}
    </article>
  );
}
