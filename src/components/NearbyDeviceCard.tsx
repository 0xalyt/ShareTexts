import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import type { NearbyDevice } from '../lib/nearby';
import { useI18n } from '../lib/i18n';
import { DevicePortrait } from './DevicePortrait';
import { BrowserBadge, hasBrowserLogo } from './BrowserBadge';
import { FeedbackAction } from './ui/FeedbackAction';
import { cn } from '../lib/utils';

/**
 * Hardware-hero Nearby device card.
 * One tap sends an invitation; the receiver must still approve it.
 * Waiting and recovery stay beside the same device, spanning full width
 * when active so controls keep generous 44px touch targets.
 */
export function NearbyDeviceCard({ device, trusted, busy, disabled, error,
  available = true, compact = false, onConnect, onUseCode, onCancel,
}: {
  device: NearbyDevice;
  key?: React.Key;
  trusted: boolean;
  busy: boolean;
  disabled: boolean;
  error?: string;
  available?: boolean;
  compact?: boolean;
  onConnect: () => void;
  onUseCode: () => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const primary = 'flex min-h-11 w-full items-center justify-between gap-2 rounded-full bg-[#202123] px-4 text-sm font-medium text-white dark:bg-[#ededee] dark:text-[#202123] motion-safe:active:scale-[0.96] transition-transform duration-150 motion-reduce:transition-none disabled:cursor-default disabled:transform-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:focus-visible:outline-white';

  const modelDistinct = device.model && device.model.toLowerCase() !== device.name.toLowerCase() ? device.model : '';
  const expandedState = busy || Boolean(error);

  return (
    <article
      data-testid="nearby-device-card"
      aria-busy={busy}
      className={cn(
        'relative min-w-0 rounded-[22px] bg-white p-2 text-left ring-1 transition-[transform,translate,box-shadow,background-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none dark:bg-[#1d1f23]',
        expandedState && 'col-span-full',
        error
          ? 'ring-status-danger/35 shadow-[0_2px_10px_rgba(220,38,38,0.08)]'
          : 'ring-black/[0.06] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_6px_18px_rgba(0,0,0,0.045)] [@media(hover:hover)_and_(pointer:fine)]:motion-safe:hover:-translate-y-[1.5px] [@media(hover:hover)_and_(pointer:fine)]:hover:ring-black/[0.11] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_2px_6px_rgba(0,0,0,0.05),0_12px_28px_rgba(0,0,0,0.085)] dark:ring-white/[0.08] dark:shadow-[0_2px_10px_rgba(0,0,0,0.32)] dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-[#22252b] dark:[@media(hover:hover)_and_(pointer:fine)]:hover:ring-white/[0.16]',
        disabled && !busy && 'opacity-50 pointer-events-none'
      )}
    >
      <button
        type="button"
        data-testid="nearby-device-row"
        onClick={onConnect}
        disabled={disabled || busy || !!error}
        // No aria-label: the card already speaks itself (name, model,
        // Connect action). Overriding it hides visible words from the
        // accessible name (WCAG 2.5.3 label-in-name).
        aria-busy={busy}
        className="group flex w-full min-w-0 flex-col rounded-[16px] text-left transition-transform duration-150 motion-safe:active:scale-[0.96] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink disabled:cursor-default disabled:active:scale-100 dark:focus-visible:outline-white"
      >
        {/* Studio-lit hardware showcase stage — concentric 14px radius inside 22px card with 8px padding */}
        <span
          className={cn(
            'relative flex w-full items-center justify-center overflow-hidden rounded-[14px] px-2 py-1.5 ring-1 ring-inset ring-black/[0.05] dark:ring-white/[0.07]',
            'bg-[radial-gradient(ellipse_at_50%_38%,#ffffff_0%,#f4f5f7_62%,#eaedf1_100%)]',
            'dark:bg-[radial-gradient(ellipse_at_50%_36%,#31343d_0%,#24262d_62%,#1b1d22_100%)]',
            compact ? 'h-[116px] sm:h-[124px]' : 'h-[132px]'
          )}
        >
          <DevicePortrait
            kind={device.kind}
            model={device.model}
            name={device.name}
            className={cn(
              'h-full w-full transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:scale-[1.05] [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:-translate-y-[1px] motion-reduce:transition-none',
              compact ? 'max-w-[164px]' : 'max-w-[196px]'
            )}
          />

          {/* Trusted peer checkmark — top-left corner only when paired before */}
          {trusted && (
            <span
              className="absolute left-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-white/92 text-status-success shadow-[0_1px_4px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.06] dark:bg-[#1a1c20]/90 dark:ring-white/[0.1]"
              title={t('nearby.trusted')}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={2.6} aria-hidden />
            </span>
          )}

          {/* Official colored browser SVG badge — top-right corner, icon only, never text */}
          {hasBrowserLogo(device.browser) && (
            <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-white/92 shadow-[0_1px_4px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.06] dark:bg-[#1a1c20]/90 dark:ring-white/[0.1]">
              <BrowserBadge browser={device.browser} size={14} />
            </span>
          )}
        </span>

        {/* Clean device identity + tactile connect affordance */}
        <span
          className={cn(
            'flex w-full min-w-0 px-1.5 pt-2.5 pb-1',
            compact ? 'flex-col gap-2' : 'items-center justify-between gap-2'
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13.5px] sm:text-[14px] font-medium leading-tight tracking-[-0.012em] text-apple-ink dark:text-white">
              {device.name}
            </span>
            {modelDistinct ? (
              <span
                data-testid="nearby-device-model"
                className="mt-0.5 truncate text-[12px] font-normal leading-snug text-apple-ink-muted dark:text-white/60"
              >
                {modelDistinct}
              </span>
            ) : trusted ? (
              <span className="mt-0.5 truncate text-[12px] font-medium leading-snug text-status-success">
                {t('nearby.trusted')}
              </span>
            ) : null}
          </span>

          <span
            data-testid="nearby-card-connect"
            className={cn(
              'flex shrink-0 items-center justify-center gap-1 rounded-full text-[12px] font-medium transition-colors duration-150',
              compact ? 'w-full py-1.5' : 'px-3 py-1.5',
              busy
                ? 'bg-black/[0.045] text-apple-ink-muted dark:bg-white/[0.07] dark:text-white/70'
                : 'bg-black/[0.05] text-apple-ink [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-[#202123] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-white dark:bg-white/[0.09] dark:text-white dark:[@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-[#ededee] dark:[@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[#202123]'
            )}
          >
            {busy ? t('nearby.waiting') : t('nearby.connect')}
            {!busy && (
              <ArrowUpRight
                className="h-3 w-3 transition-transform duration-150 [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:translate-x-[1px] [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:-translate-y-[1px] motion-reduce:transition-none"
                aria-hidden
              />
            )}
          </span>
        </span>
      </button>

      {expandedState && (
        <div className="px-1.5 pb-1.5 pt-2.5">
          <div data-testid={error ? 'nearby-failure-card' : undefined}>
            <FeedbackAction busy={busy} label={error || t('nearby.waiting')} />
            {busy && onCancel && (
              <button
                type="button"
                data-testid="nearby-cancel-invite"
                onClick={onCancel}
                className="mt-2 min-h-11 w-full rounded-full px-3 text-sm font-medium text-apple-ink-muted hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:text-white/65 dark:hover:bg-white/[0.06] dark:focus-visible:outline-white"
              >
                {t('nearby.overlay.cancel')}
              </button>
            )}
            {error && (
              <p className="my-2 text-[13px] text-apple-ink-muted dark:text-white/65">
                {available ? t('nearby.retryHint') : t('nearby.gone')}
              </p>
            )}
            {error && available && (
              <button type="button" data-testid="nearby-fail-retry" onClick={onConnect} disabled={disabled} className={primary}>
                {t('nearby.failRetry')}
              </button>
            )}
            {error && (
              <button
                type="button"
                data-testid="nearby-fail-code"
                onClick={onUseCode}
                className={available
                  ? 'mt-2 min-h-11 w-full rounded-full px-3 text-sm font-medium text-apple-ink-muted hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:text-white/65 dark:hover:bg-white/[0.06] dark:focus-visible:outline-white'
                  : primary}
              >
                {t('nearby.useCode')}
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
