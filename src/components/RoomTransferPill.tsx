import React, { useEffect } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronRight, CircleAlert, Pause, X } from 'lucide-react';
import type { ChatMessage } from '../types';
import { useI18n } from '../lib/i18n';
import { useMotionPreference } from '../lib/useMotionPreference';
import { DUR, EASE } from '../lib/motion/tokens';
import { transferActivitySummary } from '../lib/roomTransferActivity';

/** Lives outside the feed: scrolling and switching device tabs cannot hide work.
 * Only state changes are announced; percent ticks stay outside the live region. */
export const RoomTransferPill: React.FC<{ activity: ChatMessage[]; onDismiss: () => void; onReveal: (message: ChatMessage) => void }> = ({ activity, onDismiss, onReveal }) => {
  const { t } = useI18n();
  const reduced = useMotionPreference();
  const summary = transferActivitySummary(activity);
  const lead = summary.lead;
  const status = lead?.attachment?.status;
  const label = summary.complete ? t('activity.complete')
    : summary.problem ? t(activity.length > 1 && summary.pending > 0 ? 'activity.needsAttention' : status === 'paused' ? 'status.paused' : status === 'cancelled' ? 'status.cancelled' : 'activity.needsAttention')
    : summary.pending > 1 ? t('xfer.multi', { n: summary.pending })
    : t(status === 'preparing' ? 'status.preparing' : status === 'waiting' ? 'status.waiting' : status === 'restoring' ? 'status.restoring'
      : lead?.sender === 'me' ? 'status.sendingShort' : 'status.receivingShort', { pct: '' });
  const Icon = summary.complete ? Check : summary.problem ? status === 'paused' ? Pause : CircleAlert
    : activity.length > 1 ? ArrowUpDown : lead?.sender === 'me' ? ArrowUp : ArrowDown;
  const transition = { duration: reduced ? 0 : DUR.short / 1000, ease: EASE.out };
  // Completion is a beat, not a permanent state: the pill announces it, holds
  // long enough to be noticed, then yields — the card already carries the
  // durable truth, so a lingering pill is duplicate chrome. Problems and
  // in-flight work stay until resolved or dismissed; only completion fades.
  const complete = summary.complete;
  useEffect(() => {
    if (!complete) return;
    const timer = setTimeout(onDismiss, 4000);
    return () => clearTimeout(timer);
  }, [complete, onDismiss]);
  return <>
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{lead ? label : ''}</div>
    <AnimatePresence initial={false}>
      {lead && <m.div
        key="activity" data-testid="room-transfer-pill" data-state={summary.complete ? 'complete' : summary.problem ? 'attention' : 'active'}
        initial={{ opacity: 0, y: reduced ? 0 : -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={transition}
        className="shrink-0 flex justify-center px-4 py-2"
      >
        <div className="flex w-full max-w-sm items-center rounded-full bg-apple-ink text-white shadow-float dark:bg-white dark:text-night-900">
          <button type="button" data-testid="transfer-pill-reveal" onClick={() => onReveal(lead)} aria-label={t('activity.view', { name: lead.attachment!.name })}
            className="press flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-full py-2 ps-3 pe-2 text-start focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current">
            <span aria-hidden className="relative flex h-10 w-10 shrink-0 items-center justify-center">
              <span className="absolute inset-0 rounded-full opacity-25" style={{ border: '2px solid currentColor' }} />
              <span className="absolute inset-0 rounded-full" style={{ background: `conic-gradient(currentColor ${summary.percent * 3.6}deg, transparent 0)`, mask: 'radial-gradient(farthest-side, transparent calc(100% - 2px), black calc(100% - 1.5px))', WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 2px), black calc(100% - 1.5px))' }} />
              <AnimatePresence initial={false} mode="popLayout"><m.span key={summary.complete ? 'complete' : summary.problem ? 'attention' : 'moving'} initial={{ opacity: 0, scale: reduced ? 1 : 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={transition}><Icon size={18} /></m.span></AnimatePresence>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{label}</span>
              <span className="block truncate text-[12px] opacity-70">{activity.length > 1 ? t('batch.files', { count: activity.length }) : lead.attachment!.name}</span>
            </span>
            {summary.pending > 0 && <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.percent} className="flex shrink-0 items-baseline font-medium tabular-nums text-[13px]">
              <span aria-hidden className="relative inline-block h-[1.2em] w-[2ch] overflow-hidden text-end">
                <AnimatePresence initial={false} mode="popLayout"><m.span key={summary.percent} initial={{ y: reduced ? 0 : '65%', opacity: reduced ? 1 : 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: reduced ? 0 : '-65%', opacity: 0 }} transition={transition} className="block">{summary.percent}</m.span></AnimatePresence>
              </span><span aria-hidden>%</span>
            </span>}
            <ChevronRight size={16} className="shrink-0 opacity-50 rtl:rotate-180" aria-hidden />
          </button>
          {!summary.pending && <button type="button" data-testid="transfer-pill-dismiss" onClick={onDismiss} aria-label={t('activity.dismiss')}
            className="press me-1 flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/10 dark:hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-current"><X size={16} aria-hidden /></button>}
        </div>
      </m.div>}
    </AnimatePresence>
  </>;
}
