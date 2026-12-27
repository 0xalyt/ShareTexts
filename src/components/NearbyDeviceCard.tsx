import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import type { NearbyDevice } from '../lib/nearby';
import { useI18n } from '../lib/i18n';
import { DevicePortrait } from './DevicePortrait';
import { BrowserBadge } from './BrowserBadge';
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

  // The exact model is what people recognise, so it leads whenever the
  // announced name is only a generic platform label ("Linux PC", "Android").
  // A name the owner chose stays the title, with the model underneath.
  const model = device.model?.trim() ?? '';
  const genericName = /^(linux|windows|mac|android|chrome ?os|iphone|ipad)?\s*(pc|phone|tablet|desktop|laptop|device)?$/i.test(device.name.trim())
    || /^(android|iphone|ipad|mac|windows|linux|desktop|laptop|phone|tablet)\b/i.test(device.name.trim()) && device.name.trim().split(/\s+/).length <= 2;
  const modelLeads = Boolean(model) && model.toLowerCase() !== device.name.toLowerCase() && genericName;
  const title = modelLeads ? model : device.name;
  const modelDistinct = model && model.toLowerCase() !== title.toLowerCase() ? model : '';
  const hasMeta = Boolean(modelDistinct || trusted || device.browser || modelLeads);

  return (
    <article
      style={{ borderRadius: 24 }}
      data-testid="nearby-device-card"
      aria-busy={busy}
      className={cn(
        'relative min-w-0 border bg-white p-2 text-left shadow-[0_2px_8px_rgba(0,0,0,0.035)] transition-[border-color,box-shadow,background-color] duration-150 dark:bg-[#202123]',
        error
          ? 'border-status-danger/30'
          : 'border-black/[0.08] [@media(hover:hover)_and_(pointer:fine)]:hover:border-black/[0.14] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_4px_14px_rgba(0,0,0,0.055)] dark:border-white/10 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:border-white/[0.18]',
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
        className="group flex min-h-[92px] w-full min-w-0 items-center gap-3.5 rounded-[20px] px-0.5 text-left transition-transform duration-150 active:scale-[0.985] motion-reduce:transform-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink disabled:cursor-default disabled:active:scale-100 dark:focus-visible:outline-white"
      >
        {/* Device stage: the real device photo is the first thing people read. */}
        <span className="relative flex h-[84px] w-[84px] shrink-0">
        <span
          className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[20px] bg-gradient-to-b from-[#f7f7f8] to-[#eceef1] p-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] ring-1 ring-inset ring-black/[0.05] dark:from-[#2c2e33] dark:to-[#24262a] dark:shadow-none dark:ring-white/[0.07]"
          aria-hidden
        >
          <DevicePortrait
            kind={device.kind}
            model={device.model}
            name={device.name}
            className="h-full w-full transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.04] motion-reduce:transform-none"
          />
          {trusted && (
            <span
              className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-white text-status-success shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#202123]"
              title={t('nearby.trusted')}
            >
              <Check className="h-3 w-3" strokeWidth={2.6} aria-hidden />
            </span>
          )}
        </span>
        {device.browser && (
          <span
            className="absolute -bottom-1 -end-1 grid h-[26px] w-[26px] place-items-center rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.06] dark:bg-[#2f3136] dark:ring-white/[0.10]"
          >
            <BrowserBadge browser={device.browser} size={16} />
          </span>
        )}
        </span>

        <span className="flex min-w-0 flex-1 flex-col justify-center ps-0.5 pe-1">
          <span
            data-testid={modelLeads ? 'nearby-device-model' : undefined}
            className="break-words text-[16px] font-semibold leading-snug tracking-[-0.012em] text-apple-ink dark:text-white"
          >
            {title}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] leading-snug text-apple-ink-muted dark:text-white/65">
            {modelDistinct && (
              <span data-testid="nearby-device-model" className="truncate font-normal text-apple-ink-muted dark:text-white/70">
                {modelDistinct}
              </span>
            )}
            {trusted && (
              <>
                {modelDistinct && <span aria-hidden className="text-apple-ink-muted/45 dark:text-white/30">·</span>}
                <span className="text-[12px] font-medium text-status-success">{t('nearby.trusted')}</span>
              </>
            )}
            {!hasMeta && <span>{t('nearby.nearby')}</span>}
          </span>
        </span>

        <span
          data-testid="nearby-card-connect"
          className={cn(
            'flex min-h-9 shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 me-1 text-[13px] font-medium transition-[color,background-color,transform] duration-150 group-active:scale-[0.97] motion-reduce:transform-none motion-reduce:group-active:transform-none',
            busy
              ? 'bg-black/[0.04] text-apple-ink-muted dark:bg-white/[0.06] dark:text-white/70'
              : 'bg-black/[0.045] text-apple-ink [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-[#202123] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-white dark:bg-white/[0.08] dark:text-white dark:[@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-[#ededee] dark:[@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[#202123]'
          )}
        >
          {busy ? t('nearby.waiting') : t('nearby.connect')}
          {!busy && (
            <ArrowUpRight
              className="h-3.5 w-3.5 transition-transform duration-150 [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-[1px] [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-[1px] motion-reduce:transform-none"
              aria-hidden
            />
          )}
        </span>
      </button>

      {(busy || error) && (
        <div className="px-2 pb-2 pt-3">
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
