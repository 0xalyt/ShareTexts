import React, { useEffect, useRef, useSyncExternalStore } from 'react';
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
  useEffect(() => { if (offer) decline.current?.focus(); }, [offer?.transferId]);
  return (
    <Sheet open={Boolean(offer)} onClose={() => offer?.respond(false)} label={t('offer.title')} maxWidth={400} z={100} testId="incoming-file-offer" dismissable={false} draggable={false} closeButton={false}>
      {offer && <div key={offer.transferId} className="text-center">
        <h2 className="text-[24px] font-medium leading-tight tracking-[-0.025em] text-apple-ink dark:text-white">{t('offer.title')}</h2>
        <p className="mt-2 break-words text-[15px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('offer.from', { name: offer.sender })}</p>
        <div className="my-6 flex min-h-36 items-center justify-center overflow-hidden rounded-[16px] bg-apple-parchment p-4 dark:bg-white/[0.06]">
          {offer.preview ? <img src={offer.preview} alt="" className="max-h-48 max-w-full rounded-[12px] object-contain" /> : <FileTypeIcon name={offer.name} mimeType={offer.mimeType} size={64} neutral />}
        </div>
        <p className="break-words text-[15px] font-medium text-apple-ink dark:text-white" dir="auto" data-testid="incoming-file-name">{offer.name}</p>
        <p className="mt-1 text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(offer.size)}</p>
        <div className="mt-6 flex gap-3">
          <button ref={decline} type="button" data-testid="incoming-file-decline" onClick={() => offer.respond(false)} className="min-h-12 flex-1 rounded-full bg-apple-parchment px-4 text-[14px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white/[0.08] dark:text-white">{t('nearby.decline')}</button>
          <button type="button" data-testid="incoming-file-accept" onClick={() => offer.respond(true)} className="min-h-12 flex-1 rounded-full bg-apple-ink px-4 text-[14px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-apple-ink">{t('offer.accept')}</button>
        </div>
      </div>}
    </Sheet>
  );
}
