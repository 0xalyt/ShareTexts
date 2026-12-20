import React, { useState } from 'react';
import { Check, X, RotateCw, ChevronDown, CircleSlash, Pause, Play } from 'lucide-react';
import { SpinLoader } from './SpinLoader';
import { useI18n } from '../lib/i18n';
import { cn } from '../lib/utils';
import { useRowInnerTabIndex } from './MessageCard';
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
  onPause,
  onResume,
  focusedDeviceId,
}: {
  message: ChatMessage;
  recipients: RecipientTransfer[];
  nameOf: (id: string) => string;
  onRetry: (messageId: string, recipientId: string) => void;
  onCancel: (messageId: string, recipientId: string) => void;
  onPause: (messageId: string, recipientId: string) => void;
  onResume: (messageId: string, recipientId: string) => void;
  focusedDeviceId?: string | null;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // Roving tabindex: the strip rides inside the message row, so its buttons
  // are real tab stops only while that row is the thread's active one.
  const innerTab = useRowInnerTabIndex();
  const sent = recipients.filter(r => r.state === 'sent').length;
  const failed = recipients.filter(r => r.state === 'failed' || r.state === 'cancelled').length;
  const waiting = recipients.filter(r => r.state === 'waiting');
  const active = recipients.filter(r => r.state === 'sending' || r.state === 'waiting').length;
  const allActiveWaiting = active > 0 && waiting.length === active;
  const waitingForAnswer = waiting.some(r => r.waitingReason === 'answer');
  const allWaitingQueued = waiting.length > 0 && waiting.every(r => r.waitingReason === 'queue');
  const paused = recipients.some(r => r.state === 'paused') && active === 0;
  const allSent = sent === recipients.length;
  const noneSent = sent === 0 && active === 0 && !paused;
  // The selected destination is already named by the tab and composer.
  // Focused files have their own live controls; only failures add detail here.
  if (focusedDeviceId && recipients.length === 1 && recipients[0].recipientId === focusedDeviceId
    && (allSent || (message.attachment && failed === 0))) return null;
  // One recipient, everything sent: the delivery ticks underneath already
  // say exactly that — "Sent to <the only device>" restates the obvious and
  // doubles the metadata lines under every bubble.
  if (!focusedDeviceId && recipients.length === 1 && allSent) return null;

  const summary = paused ? t('status.paused') : allSent
    ? recipients.length === 1 ? t('xfer.sentTo', { name: nameOf(recipients[0].recipientId) }) : t('xfer.sentAll', { count: String(recipients.length) })
    : noneSent && failed > 0
      ? t('xfer.sentNone', { failed: String(failed), total: String(recipients.length) })
      : sent > 0
        ? t('xfer.sentSome', { sent: String(sent), total: String(recipients.length) })
        : allActiveWaiting
          ? waitingForAnswer
            ? recipients.length === 1 ? t('status.waiting.answer.sender', { name: nameOf(recipients[0].recipientId) }) : t('status.waiting.answer.senderUnknown')
            : allWaitingQueued ? t('status.waiting.queue') : t('status.waiting')
          : recipients.length === 1 ? t('xfer.sendingToDevice', { name: nameOf(recipients[0].recipientId) }) : t('xfer.sendingTo', { count: String(recipients.length) });

  return (
    <div className="mt-0.5 flex max-w-full flex-col items-end self-end">
      <button
        type="button"
        tabIndex={innerTab}
        onClick={() => setOpen(o => !o)}
        className="flex min-h-8 max-w-full items-center gap-1 text-left [@media(pointer:coarse)]:min-h-11"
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
      {/* Outgoing delivery progress, announced politely — but only the part
          the room's own transfer announcer cannot say. The announcer (in
          ChatView) speaks the start and the terminal states of every own
          transfer, so echoing those here would read the same sentence twice.
          What it cannot see is the fan-out middle — one device of three
          done while the rest still fly — or a pause, which has no message
          status of its own. Those are the words this region carries;
          per-percent ticks stay visual either way. */}
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {paused || (sent > 0 && !allSent) ? summary : ''}
      </span>
      {open && (
        <ul id={`recipient-details-${message.id}`} className="w-64 max-w-full min-w-0 space-y-0.5 rounded-xl border border-apple-divider p-2 dark:border-white/10" role="list">
          {recipients.map((r) => (
            <li key={r.recipientId} className="relative flex items-center gap-2 rounded-lg px-2 py-1.5" role="listitem">
              <StateIcon state={r.state} />
              <span className="min-w-0 flex-1 text-xs text-neutral-700 dark:text-neutral-200">
                <span className="block truncate">{nameOf(r.recipientId)}</span>
                {r.state === 'waiting' && (
                  <span className="block truncate text-[11px] leading-snug text-apple-ink-muted dark:text-white/65">
                    {t(r.waitingReason === 'answer' ? 'status.waiting.answer.senderUnknown' : r.waitingReason === 'queue' ? 'status.waiting.queue' : 'status.waiting')}
                  </span>
                )}
              </span>
              {/* Progress as a hairline under the row: real bytes moving, legible
                  at a glance — the % number stays for precision. */}
              {r.state === 'sending' && typeof r.progress === 'number' && (
                <span aria-hidden className="absolute inset-x-2 -bottom-px h-[2px] rounded-full overflow-hidden bg-black/8 dark:bg-white/10">
                  <span
                    className="block h-full w-full origin-left rounded-full bg-status-success transition-transform duration-200 ease-linear motion-reduce:transition-none"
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
                  tabIndex={innerTab}
                  onClick={() => onRetry(message.id, r.recipientId)}
                  aria-label={t('xfer.retryFor', { name: nameOf(r.recipientId) })}
                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs text-apple-ink hover:bg-black/5 dark:text-white dark:hover:bg-white/10"
                >
                  <RotateCw className="h-3 w-3" aria-hidden="true" />
                  {t('action.retry')}
                </button>
              )}
              {(r.state === 'sending' || r.state === 'paused') && (
                <button
                  type="button"
                  tabIndex={innerTab}
                  onClick={() => { r.state === 'sending' ? onPause(message.id, r.recipientId) : onResume(message.id, r.recipientId); }}
                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs text-apple-ink hover:bg-black/5 dark:text-white dark:hover:bg-white/10"
                >
                  {r.state === 'sending' ? <Pause className="h-3 w-3" aria-hidden="true" /> : <Play className="h-3 w-3" aria-hidden="true" />}
                  {r.state === 'sending' ? t('action.pause') : t('action.resume')}
                </button>
              )}
              {(r.state === 'sending' || r.state === 'waiting' || r.state === 'paused') && (
                <button
                  type="button"
                  tabIndex={innerTab}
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
