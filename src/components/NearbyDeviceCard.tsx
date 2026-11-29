import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import type { NearbyDevice } from '../lib/nearby';
import { useI18n } from '../lib/i18n';
import { DevicePortrait } from './DevicePortrait';
import { LogoTraceLoader } from './LogoTraceLoader';
import { cn } from '../lib/utils';

/** One target, one action. The entire card is a keyboard/touch target. */
export function NearbyDeviceCard({ device, trusted, busy, disabled, onConnect }: {
  device: NearbyDevice;
  key?: React.Key;
  trusted: boolean;
  busy: boolean;
  disabled: boolean;
  onConnect: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-testid="nearby-device-row"
      onClick={onConnect}
      disabled={disabled}
      aria-label={t('nearby.connectAria', { name: device.name })}
      aria-busy={busy}
      className={cn(
        'group relative flex min-w-0 flex-col rounded-[24px] border p-2 text-left',
        'border-black/[0.08] bg-white shadow-[0_2px_6px_rgba(0,0,0,0.03)] dark:border-white/10 dark:bg-[#202123]',
        'transition-[transform,box-shadow] duration-150 hover:shadow-[0_6px_20px_rgba(0,0,0,0.08)]',
        'active:scale-[0.96] motion-reduce:transform-none motion-reduce:transition-none',
        'disabled:cursor-default disabled:shadow-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-apple-ink dark:focus-visible:outline-white',
        disabled && !busy && 'opacity-50'
      )}
    >
      <span className="relative flex h-[148px] w-full items-center justify-center overflow-hidden rounded-[16px] bg-[#f0f1f2] dark:bg-[#2b2d30]">
        <DevicePortrait kind={device.kind} className="h-full w-full max-w-[240px]" />
        {trusted && <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-white text-status-success dark:bg-[#202123]" title={t('nearby.trusted')}><Check className="h-3.5 w-3.5" aria-hidden /></span>}
      </span>
      <span className="flex w-full min-w-0 flex-1 flex-col px-2 pb-2 pt-3">
        <span className="break-words text-[15px] font-medium leading-snug text-apple-ink dark:text-white">{device.name}</span>
        <span className="mt-1 truncate text-[12px] leading-snug text-apple-ink-muted dark:text-white/65">{device.model || device.browser || t('nearby.nearby')}</span>
        <span className="mt-4 flex min-h-11 items-center justify-between gap-2 rounded-full bg-[#202123] px-4 text-[13px] font-medium text-white dark:bg-[#ededee] dark:text-[#202123]">
          <span role={busy ? 'status' : undefined}>{busy ? t('nearby.waiting') : t('nearby.connect')}</span>
          {busy ? <LogoTraceLoader size={18} aria-hidden /> : <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden />}
        </span>
      </span>
    </button>
  );
}
