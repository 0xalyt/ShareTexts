import React, { useId } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, Check, ChevronDown, RefreshCw } from 'lucide-react';
import type { NearbyDevice } from '../lib/nearby';
import { useI18n } from '../lib/i18n';
import { useMotionPreference } from '../lib/useMotionPreference';
import { usePointerMotionIntent } from '../lib/motionIntent';
import { DUR, SPRING } from '../lib/motion/tokens';
import { DevicePortrait } from './DevicePortrait';
import { LogoTraceLoader } from './LogoTraceLoader';
import { MotionSurface } from './ui/MotionSurface';
import { cn } from '../lib/utils';

/** The portrait opens the card; only its revealed action sends an invitation.
 * The same object holds waiting and recovery, so neither is below settings.
 * Layout projection uses transforms, not animated height. Text is position-only
 * to avoid scaling it while the background grows. No nested buttons. */
export function NearbyDeviceCard({ device, trusted, busy, disabled, expanded, error,
  available = true, onExpand, onConnect, onUseCode,
}: {
  device: NearbyDevice;
  key?: React.Key;
  trusted: boolean;
  busy: boolean;
  disabled: boolean;
  expanded: boolean;
  error?: string;
  available?: boolean;
  onExpand: () => void;
  onConnect: () => void;
  onUseCode: () => void;
}) {
  const { t } = useI18n();
  const quiet = useMotionPreference();
  const pointer = usePointerMotionIntent();
  const animate = !quiet && pointer;
  const detailsId = useId();
  const open = expanded || busy || !!error;
  const primary = 'flex min-h-11 w-full items-center justify-between gap-2 rounded-full bg-[#202123] px-4 text-sm font-medium text-white dark:bg-[#ededee] dark:text-[#202123] active:scale-[0.96] transition-transform duration-150 motion-reduce:transform-none disabled:cursor-default disabled:transform-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:focus-visible:outline-white';

  return (
    <motion.article
      layout={animate}
      transition={{ type: 'spring', ...SPRING.snap }}
      style={{ borderRadius: 24 }}
      data-testid="nearby-device-card"
      aria-busy={busy}
      className={cn(
        'relative min-w-0 border bg-white p-2 text-left shadow-[0_2px_6px_rgba(0,0,0,0.03)] dark:bg-[#202123] sm:max-w-[300px] sm:flex-[1_1_168px]',
        error ? 'border-status-danger/30' : 'border-black/[0.08] dark:border-white/10',
        disabled && !busy && 'opacity-50'
      )}
    >
      <motion.button
        layout={animate ? 'position' : false}
        whileTap={animate ? { scale: 0.96 } : undefined}
        type="button"
        data-testid="nearby-device-row"
        onClick={onExpand}
        disabled={disabled || busy || !!error}
        aria-label={t('nearby.previewAria', { name: device.name })}
        aria-expanded={open}
        aria-controls={detailsId}
        aria-busy={busy}
        className="group flex w-full min-w-0 items-center gap-3 rounded-2xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink disabled:cursor-default dark:focus-visible:outline-white sm:flex-col sm:gap-0"
      >
        <span className="relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-[#f0f1f2] dark:bg-[#2b2d30] sm:h-40 sm:w-full">
          <DevicePortrait kind={device.kind} className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.03] motion-reduce:transform-none" />
          {trusted && <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-white text-status-success dark:bg-[#202123]" title={t('nearby.trusted')}><Check className="h-3.5 w-3.5" aria-hidden /></span>}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-2 pr-2 sm:w-full sm:px-2 sm:pb-2 sm:pt-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="break-words text-base font-medium leading-snug text-apple-ink dark:text-white">{device.name}</span>
            <span className="mt-1 truncate text-xs leading-snug text-apple-ink-muted dark:text-white/65">{device.model || device.browser || t('nearby.nearby')}</span>
          </span>
          <motion.span animate={{ rotate: open ? 180 : 0 }} transition={{ duration: animate ? DUR.micro / 1000 : 0 }} className="shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden>
            <ChevronDown className="h-4 w-4" />
          </motion.span>
        </span>
      </motion.button>
      <div id={detailsId}>
        <AnimatePresence initial={false}>
          {open && (
            <MotionSurface
              key="connect"
              layout={animate ? 'position' : false}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.micro / 1000 } }}
              className="px-2 pb-2 pt-3"
            >
              <div data-testid={error ? 'nearby-failure-card' : undefined}>
                  {error && <div role="alert" className="mb-3 text-sm leading-snug">
                    <p className="font-medium text-apple-ink dark:text-white">{error}</p>
                    <p className="mt-1 text-apple-ink-muted dark:text-white/65">{available ? t('nearby.retryHint') : t('nearby.gone')}</p>
                  </div>}
                  {(!error || available) && <button type="button" data-testid={error ? 'nearby-fail-retry' : 'nearby-card-connect'} onClick={onConnect} disabled={disabled || busy} aria-label={error ? undefined : t('nearby.connectAria', { name: device.name })} className={primary}>
                    <span role={busy ? 'status' : undefined}>{error ? t('nearby.failRetry') : busy ? t('nearby.waiting') : t('nearby.connect')}</span>
                    {error ? <RefreshCw className="h-4 w-4 shrink-0" aria-hidden /> : busy ? <LogoTraceLoader size={18} aria-hidden /> : <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden />}
                  </button>}
                  {error && <button type="button" data-testid="nearby-fail-code" onClick={onUseCode} className={available
                    ? 'mt-2 min-h-11 w-full rounded-full px-3 text-sm font-medium text-apple-ink-muted hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:text-white/65 dark:hover:bg-white/[0.06] dark:focus-visible:outline-white'
                    : primary}>
                    {t('nearby.useCode')}
                  </button>}
              </div>
            </MotionSurface>
          )}
        </AnimatePresence>
      </div>
    </motion.article>
  );
}
