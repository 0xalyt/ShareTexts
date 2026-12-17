import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, File as FileIcon, Smartphone } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { copyText } from '../lib/clipboard';
import { formatBytes } from '../lib/utils';
import { formatSpeed, formatEta } from '../lib/speedEngine';
import { quickShareBridge, type QuickShareTransfer } from '../lib/quickShareBridge';
import { useQuickShareBridge } from '../lib/useQuickShareBridge';
import { Sheet } from './ui/Sheet';

/** Rolling receive rate over the last few snapshots — the same honest
 * throughput a room transfer shows, computed from byte deltas across the
 * companion's event stream instead of guesses. */
function useReceiveRate(transfer: QuickShareTransfer | null, received: number) {
  const samplesRef = useRef<{ at: number; bytes: number }[]>([]);
  const sessionRef = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!transfer) {
      samplesRef.current = [];
      sessionRef.current = null;
      return;
    }
    if (sessionRef.current !== transfer.sessionId) {
      sessionRef.current = transfer.sessionId;
      samplesRef.current = [];
    }
    const list = samplesRef.current;
    const at = Date.now();
    const previous = list[list.length - 1];
    if (!previous || previous.bytes !== received || at - previous.at > 1500) {
      list.push({ at, bytes: received });
      if (list.length > 12) list.shift();
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [transfer, received]);

  if (!transfer) return { bytesPerSec: 0, etaSec: null as number | null };
  const windowMs = 3000;
  const floor = now - windowMs;
  const inWindow = samplesRef.current.filter(sample => sample.at >= floor);
  let bytesPerSec = 0;
  if (inWindow.length >= 2) {
    const first = inWindow[0];
    const latest = inWindow[inWindow.length - 1];
    const dt = (latest.at - first.at) / 1000;
    if (dt > 0.4) bytesPerSec = Math.max(0, (latest.bytes - first.bytes) / dt);
  }
  const total = transfer.files.reduce((sum, file) => sum + (file.size ?? file.totalBytes ?? 0), 0)
    + transfer.texts.reduce((sum, text) => sum + (text.size ?? 0), 0) || transfer.totalBytes || 0;
  const etaSec = bytesPerSec > 0 && total > received ? (total - received) / bytesPerSec : null;
  return { bytesPerSec, etaSec };
}

function transferTotals(transfer: QuickShareTransfer) {
  const expected = transfer.files.reduce((sum, file) => sum + (file.size ?? file.totalBytes ?? 0), 0)
    + transfer.texts.reduce((sum, text) => sum + (text.size ?? 0), 0);
  const received = transfer.files.reduce((sum, file) => sum + (file.bytesReceived ?? 0), 0)
    + transfer.texts.reduce((sum, text) => sum + (text.bytesReceived ?? 0), 0);
  const total = expected || transfer.totalBytes || 0;
  return { received, total, ratio: total > 0 ? Math.min(1, received / total) : 0 };
}

const DISMISSED_KEY = 'sharetext.quickshareIncoming.dismissed.v1';
const COMPLETED_REOPEN_MS = 120_000;

function readDismissed(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string').slice(-20) : [];
  } catch {
    return [];
  }
}

function writeDismissed(ids: string[]) {
  try { window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids.slice(-20))); } catch { /* private mode */ }
}

function senderName(transfer: QuickShareTransfer, fallback: string) {
  return transfer.remoteDevice?.deviceName?.trim() || fallback;
}

/** Native Quick Share consent and receipt. The companion is the protocol
 * endpoint; this sheet is the human boundary — sender, PIN, content and the
 * explicit answer all stay visible together. */
export function QuickShareIncoming() {
  const { t } = useI18n();
  const bridge = useQuickShareBridge();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = useState<string[]>(readDismissed);
  const [responding, setResponding] = useState(false);
  const [decisionFailed, setDecisionFailed] = useState(false);
  const [copiedPayload, setCopiedPayload] = useState<string | null>(null);
  const declineRef = useRef<HTMLButtonElement>(null);

  const pending = bridge.snapshot?.pending?.[0];
  const transfers = useMemo(() => [
    ...(bridge.snapshot?.pending ?? []),
    ...(bridge.snapshot?.recent ?? []),
  ], [bridge.snapshot]);
  const selected = transfers.find(transfer => transfer.sessionId === selectedId) ?? null;

  useEffect(() => {
    if (!pending || dismissedIds.includes(pending.sessionId)) return;
    if (!selectedId) setSelectedId(pending.sessionId);
  }, [pending, dismissedIds, selectedId]);

  useEffect(() => {
    if (selectedId && !transfers.some(transfer => transfer.sessionId === selectedId)) setSelectedId(null);
  }, [selectedId, transfers]);

  const activeRecent = bridge.snapshot?.recent?.find(transfer => transfer.state === 'receiving') ?? null;
  const completedRecent = bridge.snapshot?.recent?.find(transfer => transfer.state === 'completed'
    && Date.now() - Date.parse(transfer.updatedAt) < COMPLETED_REOPEN_MS) ?? null;
  const fallbackTransfer = [pending, activeRecent, completedRecent].find(transfer => transfer && !dismissedIds.includes(transfer.sessionId)) ?? null;
  const transfer = (selected && !dismissedIds.includes(selected.sessionId) ? selected : null) ?? fallbackTransfer;

  useEffect(() => {
    if (transfer?.state === 'waiting-consent') declineRef.current?.focus();
  }, [transfer?.sessionId, transfer?.state]);
  const close = () => {
    if (!transfer) return;
    const nextDismissed = dismissedIds.includes(transfer.sessionId) ? dismissedIds : [...dismissedIds, transfer.sessionId];
    setDismissedIds(nextDismissed);
    writeDismissed(nextDismissed);
    setSelectedId(null);
    setDecisionFailed(false);
  };

  const respond = async (accepted: boolean) => {
    if (!transfer || responding) return;
    setResponding(true);
    setDecisionFailed(false);
    try {
      await quickShareBridge.decideConsent(transfer.sessionId, accepted);
      if (!accepted) close();
    } catch {
      setDecisionFailed(true);
    } finally {
      setResponding(false);
    }
  };

  const copyPayload = async (payloadId: string, text: string) => {
    if (await copyText(text)) {
      setCopiedPayload(payloadId);
      window.setTimeout(() => setCopiedPayload(current => current === payloadId ? null : current), 1800);
    }
  };

  const name = transfer ? senderName(transfer, t('quickshare.senderUnknown')) : '';
  const waiting = transfer?.state === 'waiting-consent';
  const complete = transfer?.state === 'completed';
  const failed = !!transfer && ['rejected', 'error', 'disconnected', 'cancelled'].includes(transfer.state);
  const inProgress = !!transfer && !waiting && !complete && !failed;
  const totals = transfer ? transferTotals(transfer) : { received: 0, total: 0, ratio: 0 };
  const rate = useReceiveRate(inProgress ? transfer : null, totals.received);

  // Attention, honestly earned: a share request that arrives while the tab is
  // hidden would sit unanswered forever if nothing reached the user. The tab
  // title carries it (no permission needed) and, when the browser already
  // allows notifications — never asked here, a prompt has no gesture to live
  // in — a single tagged notification joins it. Both clear the moment the
  // tab is visible again or the consent is answered.
  const waitingKey = waiting && transfer ? transfer.sessionId : null;
  const [tabHidden, setTabHidden] = useState(() => document.hidden);
  useEffect(() => {
    const onChange = () => setTabHidden(document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  useEffect(() => {
    if (!waitingKey || !transfer || !tabHidden) return;
    const title = `● ${t('quickshare.incoming.title', { name })}`;
    const previous = document.title;
    document.title = title;
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      if (document.title === title) document.title = previous;
    };
    const onVisible = () => { if (!document.hidden) restore(); };
    document.addEventListener('visibilitychange', onVisible);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(t('quickshare.incoming.title', { name }), {
          body: t('quickshare.pinLabel'),
          tag: `quickshare-incoming-${waitingKey}`,
        });
      } catch { /* a notification must never break consent */ }
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      restore();
    };
  }, [waitingKey, transfer, tabHidden, name, t]);

  return (
    <Sheet
      open={!!transfer}
      onClose={close}
      label={waiting ? t('quickshare.incoming.title', { name }) : complete ? t('quickshare.complete') : t('quickshare.title')}
      maxWidth={430}
      z={110}
      testId="quickshare-incoming"
      dismissable={!waiting && !inProgress}
      closeButton={!waiting && !inProgress}
      draggable={!waiting && !inProgress}
      scroll="panel"
      panelClassName="px-5 sm:px-6 sm:pb-6"
    >
      {transfer && <div className="flex flex-col text-left">
        <div className="flex items-start gap-3">
          <span data-testid={complete ? 'quickshare-complete' : undefined} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-interaction text-apple-ink dark:text-white" aria-hidden>
            {complete ? <Check className="h-5 w-5" strokeWidth={2} /> : <Smartphone className="h-5 w-5" strokeWidth={1.8} />}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-balance text-[24px] font-medium leading-tight tracking-[-0.025em] text-apple-ink dark:text-white">
              {waiting ? t('quickshare.incoming.title', { name }) : complete ? t('quickshare.complete') : failed ? t('quickshare.failed') : t('quickshare.receiving')}
            </h2>
            {waiting && <p className="mt-1 text-pretty text-[14px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('quickshare.pinLabel')}</p>}
          </div>
        </div>

        {waiting && (
          <div className="mt-4 rounded-[18px] bg-apple-parchment px-4 py-3 text-center dark:bg-white/[0.06]">
            <p data-testid="quickshare-pin" className="text-[32px] font-semibold leading-none tracking-[0.18em] tabular-nums text-apple-ink dark:text-white" aria-label={t('quickshare.pinLabel')}>{transfer.pinCode}</p>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2">
          {transfer.files.map(file => (
            <div key={`file-${file.payloadId}`} className="flex min-h-11 items-center gap-3 rounded-[14px] bg-black/[0.035] px-3 py-2 dark:bg-white/[0.055]">
              <FileIcon className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" strokeWidth={1.8} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium text-apple-ink dark:text-white" title={file.name}>{file.name || file.sanitizedName}</p>
                <p className="text-[12.5px] tabular-nums text-apple-ink-muted dark:text-white/65">
                  {waiting
                    ? formatBytes(file.size ?? file.totalBytes ?? 0)
                    : `${formatBytes(file.bytesReceived ?? 0)}${(file.size ?? 0) > 0 ? ` / ${formatBytes(file.size ?? 0)}` : ''}`}
                </p>
              </div>
              {complete && <a
                data-testid="quickshare-download-file"
                href={quickShareBridge.fileUrl(transfer.sessionId, file.payloadId)}
                download={file.sanitizedName || file.name || true}
                className="press inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-apple-ink px-3.5 text-[13px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-night-900"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />{t('action.download')}
              </a>}
            </div>
          ))}
          {transfer.texts.map(text => (
            <div key={`text-${text.payloadId}`} className="rounded-[14px] bg-black/[0.035] px-3 py-2.5 dark:bg-white/[0.055]">
              <div className="flex items-center gap-3">
                <Copy className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" strokeWidth={1.8} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-apple-ink dark:text-white">{text.textTitle || t('quickshare.copyText')}</p>
                  {!waiting && !complete && <p className="text-[12.5px] tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(text.bytesReceived ?? text.size ?? 0)}</p>}
                </div>
                {complete && text.text !== undefined && <button
                  type="button"
                  data-testid="quickshare-copy-text"
                  onClick={() => void copyPayload(text.payloadId, text.text ?? '')}
                  className="press min-h-11 shrink-0 rounded-full bg-apple-parchment px-3.5 text-[13px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white/[0.08] dark:text-white"
                >{copiedPayload === text.payloadId ? t('action.copied') : t('quickshare.copyText')}</button>}
              </div>
              {complete && text.text !== undefined && <p className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-[10px] bg-white/65 p-2 text-[13px] leading-relaxed text-apple-ink dark:bg-black/[0.16] dark:text-white/85">{text.text}</p>}
            </div>
          ))}
        </div>

        {!waiting && !complete && !failed && (
          <div className="mt-5" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(totals.ratio * 100)} aria-label={t('quickshare.receiving')}>
            <div className="h-1.5 overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.10]">
              <div className="h-full origin-left rounded-full bg-apple-ink transition-transform duration-200 ease-out dark:bg-white motion-reduce:transition-none" style={{ transform: `scaleX(${totals.ratio})` }} />
            </div>
            <p className="mt-2 text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">
              {formatBytes(totals.received)} / {formatBytes(totals.total)}
              {rate.bytesPerSec > 0 && <span data-testid="quickshare-speed"> · {formatSpeed(rate.bytesPerSec)}{rate.etaSec !== null ? ` · ${formatEta(rate.etaSec, t)}` : ''}</span>}
            </p>
          </div>
        )}

        {(decisionFailed || failed) && <p role="alert" className="mt-4 text-[14px] leading-relaxed text-red-600 dark:text-red-300">{t('quickshare.failed')}</p>}

        {waiting && (
          <div className="mt-5 flex shrink-0 gap-3">
            <button
              ref={declineRef}
              type="button"
              data-testid="quickshare-decline"
              disabled={responding}
              onClick={() => void respond(false)}
              className="press min-h-12 flex-1 rounded-full bg-apple-parchment px-4 text-[14px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-55 dark:bg-white/[0.08] dark:text-white"
            >{t('nearby.decline')}</button>
            <button
              type="button"
              data-testid="quickshare-accept"
              disabled={responding}
              onClick={() => void respond(true)}
              className="press min-h-12 flex-1 rounded-full bg-apple-ink px-4 text-[14px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-55 dark:bg-white dark:text-night-900"
            >{t('offer.accept')}</button>
          </div>
        )}
      </div>}
    </Sheet>
  );
}
