import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FileTypeIcon } from './FileTypeIcon';
import { Sheet } from './ui/Sheet';
import { useI18n } from '../lib/i18n';
import { formatBytes } from '../lib/utils';
import { pendingFileOffers, subscribeFileOffers } from '../lib/fileOffers';

/** The preview is offered before the sender starts sending the file. */
export function IncomingFileOffer() {
  const { t } = useI18n();
  const offers = useSyncExternalStore(subscribeFileOffers, pendingFileOffers);
  const offer = offers[0];
  const decline = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const name = Array.from((offer?.name ?? '').replace(/\s/g, ' '));
  useLayoutEffect(() => {
    const el = details.current;
    if (!el) return;
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [offer?.transferId]);
  useEffect(() => { if (offer) decline.current?.focus(); }, [offer?.transferId]);
  return (
    <Sheet open={Boolean(offer)} onClose={() => offer?.respond(false)} label={t('offer.title')} maxWidth={400} z={100} testId="incoming-file-offer" dismissable={false} draggable={false} closeButton={false} scroll="none" panelClassName="px-5 sm:px-6 sm:pb-6">
      {offer && <div key={offer.transferId} className="flex min-h-0 flex-col text-center">
        <div ref={details} tabIndex={overflowing ? 0 : undefined} role="region" aria-label={t('offer.title')} data-testid="incoming-file-details" className="min-h-0 overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus">
          <h2 className="text-[24px] font-medium leading-tight tracking-[-0.025em] text-apple-ink dark:text-white">{t('offer.title')}</h2>
          <p className="mt-2 break-words text-[15px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('offer.from', { name: offer.sender })}</p>
          <div className="my-4 flex min-h-24 items-center justify-center overflow-hidden rounded-[16px] bg-apple-parchment p-3 dark:bg-white/[0.06]">
            {offer.preview ? <img src={offer.preview} alt="" className="max-h-[min(24dvh,192px)] max-w-full rounded-[12px] object-contain" /> : <FileTypeIcon name={offer.name} mimeType={offer.mimeType} size={64} neutral />}
          </div>
          <p className="flex items-end justify-center text-[15px] font-medium text-apple-ink dark:text-white" dir="auto" title={offer.name} data-testid="incoming-file-name">
            <span className="sr-only">{offer.name}</span>
            <span aria-hidden className="min-w-0 whitespace-break-spaces break-all text-start line-clamp-2">{name.slice(0, -16).join('')}</span>
            <span aria-hidden className="shrink-0 whitespace-pre">{name.slice(-16).join('')}</span>
          </p>
          <p className="mt-1 text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(offer.size)}</p>
        </div>
        <div className="flex shrink-0 gap-3 pt-4">
          <button ref={decline} type="button" data-testid="incoming-file-decline" onClick={() => offer.respond(false)} className="min-h-12 flex-1 rounded-full bg-apple-parchment px-4 text-[14px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white/[0.08] dark:text-white">{t('nearby.decline')}</button>
          <button type="button" data-testid="incoming-file-accept" onClick={() => offer.respond(true)} className="min-h-12 flex-1 rounded-full bg-apple-ink px-4 text-[14px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-night-900">{t('offer.accept')}</button>
        </div>
      </div>}
    </Sheet>
  );
}
