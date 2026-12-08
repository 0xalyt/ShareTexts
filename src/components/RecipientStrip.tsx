import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, X, RotateCw, ChevronDown, CircleSlash, Pause } from 'lucide-react';
import { SpinLoader } from './SpinLoader';
import { useI18n } from '../lib/i18n';
import { cn } from '../lib/utils';
import type { ChatMessage, RecipientTransfer } from '../types';

/**
 * RecipientStrip — the sender's per-recipient delivery summary.
 *
 * ONE logical share renders ONCE; this strip carries the fan-out truth:
 * per-device states with real progress, per-recipient retry, per-recipient
 * cancel. Partial success is a first-class display state ("2 of 3 sent"),
 * never flattened into one global pass/fail. Progressive disclosure: the
 * compact row shows the summary; expanding reveals per-device detail.
 */

function StateIcon({ state }: { state: RecipientTransfer['state'] }) {
  switch (state) {
    case 'sent':
      return <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" strokeWidth={3} aria-hidden="true" />;
    case 'sending':
    case 'waiting':
      return <SpinLoader size={14} className="text-[--ember]" aria-hidden="true" />;
    case 'failed':
      return <X className="h-3.5 w-3.5 text-red-600 dark:text-red-400" strokeWidth={3} aria-hidden="true" />;
    case 'cancelled':
      return <CircleSlash className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />;
    case 'paused':
      return <Pause className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />;
    default:
      return <span className="h-3.5 w-3.5 rounded-full border border-neutral-300 dark:border-neutral-600" aria-hidden="true" />;
  }
}

export function RecipientStrip({
  message,
  recipients,
  nameOf,
  onRetry,
  onCancel,
  focusedDeviceId,
}: {
  message: ChatMessage;
  recipients: RecipientTransfer[];
  nameOf: (id: string) => string;
  onRetry: (messageId: string, recipientId: string) => void;
  onCancel: (messageId: string, recipientId: string) => void;
  focusedDeviceId?: string | null;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    // Expansion belongs to the item, not a popover behind the composer.
    // Reveal the rows after layout so the last item's Retry remains usable.
    if (open) details.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [open]);
  const sent = recipients.filter(r => r.state === 'sent').length;
  const failed = recipients.filter(r => r.state === 'failed' || r.state === 'cancelled').length;
  const active = recipients.filter(r => r.state === 'sending' || r.state === 'waiting').length;
  const paused = recipients.some(r => r.state === 'paused') && active === 0;
  const allSent = sent === recipients.length;
  const noneSent = sent === 0 && active === 0 && !paused;
  // The selected destination is already named by the tab and composer.
  // Focused files have their own live controls; only failures add detail here.
  if (focusedDeviceId && recipients.length === 1 && recipients[0].recipientId === focusedDeviceId
    && (allSent || (message.attachment && failed === 0))) return null;

  const summary = paused ? t('status.paused') : allSent
    ? recipients.length === 1 ? t('xfer.sentTo', { name: nameOf(recipients[0].recipientId) }) : t('xfer.sentAll', { count: String(recipients.length) })
    : noneSent && failed > 0
      ? t('xfer.sentNone', { failed: String(failed), total: String(recipients.length) })
      : sent > 0
        ? t('xfer.sentSome', { sent: String(sent), total: String(recipients.length) })
        : recipients.length === 1 ? t('xfer.sendingToDevice', { name: nameOf(recipients[0].recipientId) }) : t('xfer.sendingTo', { count: String(recipients.length) });

  return (
    <div className="mt-1 flex w-full min-w-0 flex-col items-stretch" data-testid="recipient-strip">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="flex min-h-11 max-w-full items-center gap-1 text-start"
        aria-expanded={open}
        aria-controls={open ? `recipient-details-${message.id}` : undefined}
        data-testid="delivery-summary"
      >
        <span className={cn(
          'inline-flex min-w-0 items-center gap-1 text-xs',
          noneSent && failed > 0 ? 'text-red-600 dark:text-red-400' : 'text-apple-ink-muted dark:text-white/65'
        )}>
          {!allSent && (paused ? <Pause className="h-3 w-3 shrink-0" aria-hidden="true" /> : active > 0 ? <SpinLoader size={12} aria-hidden="true" /> : <X className="h-3 w-3 shrink-0" aria-hidden="true" />)}
          <span className="truncate">{summary}</span>
        </span>
        <ChevronDown className={cn('h-3 w-3 shrink-0 text-apple-ink-muted transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && (
        <ul ref={details} id={`recipient-details-${message.id}`} className="max-h-52 w-full min-w-0 space-y-0.5 overflow-y-auto overscroll-contain rounded-xl border border-apple-divider p-2 dark:border-white/10" role="list">
          {recipients.map((r) => (
            <li key={r.recipientId} className="relative flex items-center gap-2 rounded-lg px-2 py-1.5" role="listitem">
              <StateIcon state={r.state} />
              <span className="min-w-0 flex-1 truncate text-xs text-neutral-700 dark:text-neutral-200">
                {nameOf(r.recipientId)}
              </span>
              {/* Progress as a hairline under the row: real bytes moving, legible
                  at a glance — the % number stays for precision. */}
              {r.state === 'sending' && typeof r.progress === 'number' && (
                <span aria-hidden className="absolute inset-x-2 -bottom-px h-[2px] rounded-full overflow-hidden bg-black/8 dark:bg-white/10">
                  <span
                    className="block h-full w-full origin-left rounded-full bg-status-success"
                    style={{ transform: `scaleX(${Math.max(0, Math.min(1, r.progress))})` }}
                  />
                </span>
              )}
              {r.state === 'sending' && typeof r.progress === 'number' && (
                <span className="text-[12px] tabular-nums text-neutral-400">
                  {Math.round(r.progress * 100)}%
                </span>
              )}
              {(r.state === 'failed' || r.state === 'cancelled') && r.retryable !== false && (
                <button
                  type="button"
                  onClick={() => onRetry(message.id, r.recipientId)}
                  aria-label={t('xfer.retryFor', { name: nameOf(r.recipientId) })}
                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs text-apple-ink hover:bg-black/5 dark:text-white dark:hover:bg-white/10"
                >
                  <RotateCw className="h-3 w-3" aria-hidden="true" />
                  {t('action.retry')}
                </button>
              )}
              {(r.state === 'sending' || r.state === 'waiting' || r.state === 'paused') && (
                <button
                  type="button"
                  onClick={() => onCancel(message.id, r.recipientId)}
                  aria-label={t('xfer.cancelFor', { name: nameOf(r.recipientId) })}
                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-2 text-xs text-apple-ink-muted hover:bg-black/5 dark:text-white/65 dark:hover:bg-white/10"
                >
                  {t('action.cancel')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
