import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, CircleAlert, Pause } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { WorkspaceTransferSummary } from '../lib/roomTransferActivity';

/**
 * GlobalTransferPill — floating live transfer indicator shown ONLY when an
 * active transfer is running in a room that is not currently on screen
 * (e.g. while reading Docs/About/Legal, viewing a Temporary Space, or
 * switched to another room in RoomWorkspace). One click returns to that room.
 */
export const GlobalTransferPill: React.FC<{
  transfer: WorkspaceTransferSummary;
  roomLabel: string;
  onReturn: () => void;
}> = ({ transfer, roomLabel, onReturn }) => {
  const { t } = useI18n();
  const status = transfer.status;
  const label = transfer.problem
    ? t(status === 'paused' ? 'status.paused' : 'activity.needsAttention')
    : transfer.pending > 1
      ? t('xfer.multi', { n: transfer.pending })
      : t(
          status === 'preparing'
            ? 'status.preparing'
            : status === 'waiting'
              ? 'status.waiting'
              : transfer.direction === 'up'
                ? 'status.sendingShort'
                : 'status.receivingShort',
          { pct: '' },
        );
  const subtitle = transfer.count > 1
    ? t('batch.files', { count: transfer.count })
    : transfer.fileName || roomLabel;
  const Icon = transfer.problem
    ? status === 'paused'
      ? Pause
      : CircleAlert
    : transfer.direction === 'both'
      ? ArrowUpDown
      : transfer.direction === 'up'
        ? ArrowUp
        : ArrowDown;

  return (
    <div
      data-testid="global-transfer-pill"
      data-state={transfer.problem ? 'attention' : 'active'}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[85] w-[min(92vw,384px)] pointer-events-none"
    >
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {label}
      </div>
      <div className="pointer-events-auto flex w-full items-center rounded-full bg-apple-ink text-white shadow-float dark:bg-white dark:text-night-900">
        <button
          type="button"
          data-testid="global-transfer-pill-return"
          onClick={onReturn}
          aria-label={t('activity.view', { name: subtitle || label })}
          className="press flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-full py-2 ps-3 pe-3 text-start focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current"
        >
          <span aria-hidden className="relative flex h-10 w-10 shrink-0 items-center justify-center">
            <span className="absolute inset-0 rounded-full opacity-25" style={{ border: '2px solid currentColor' }} />
            <span
              className="absolute inset-0 rounded-full"
              style={{
                background: `conic-gradient(currentColor ${transfer.percent * 3.6}deg, transparent 0)`,
                mask: 'radial-gradient(farthest-side, transparent calc(100% - 2px), black calc(100% - 1.5px))',
                WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 2px), black calc(100% - 1.5px))',
              }}
            />
            <Icon size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{label}</span>
            {subtitle && <span className="block truncate text-[12px] opacity-70">{subtitle}</span>}
          </span>
          <span
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={transfer.percent}
            className="shrink-0 font-medium tabular-nums text-[13px]"
          >
            {transfer.percent}%
          </span>
          <ChevronRight size={16} className="shrink-0 opacity-50 rtl:rotate-180" aria-hidden />
        </button>
      </div>
    </div>
  );
};
