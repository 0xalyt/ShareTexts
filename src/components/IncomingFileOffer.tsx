import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FileTypeIcon } from './FileTypeIcon';
import { Sheet } from './ui/Sheet';
import { useI18n } from '../lib/i18n';
import { formatBytes } from '../lib/utils';
import { FILE_OFFER_VISIBLE_MS, pendingFileOffers, subscribeFileOffers } from '../lib/fileOffers';

function OfferFileName({ name }: { name: string }) {
  const label = useRef<HTMLParagraphElement>(null);
  const [shown, setShown] = useState(name);
  useLayoutEffect(() => {
    const el = label.current;
    if (!el) return;
    const visual = name.replace(/\s/g, ' ');
    const characters = typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(visual), part => part.segment)
      : Array.from(visual);
    const fit = () => {
      if (!el.isConnected || !el.clientWidth) return;
      // Measure real wrapping in the same font, without narrowing either line.
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;display:block;inset:0 0 auto;pointer-events:none';
      probe.setAttribute('aria-hidden', 'true');
      el.appendChild(probe);
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
      const fits = (text: string, lines = 2) => { probe.textContent = text; return probe.offsetHeight <= Math.ceil(lineHeight * lines); };
      let result = visual;
      if (!fits(visual)) {
        let low = 1;
        let high = characters.length - 1;
        while (low <= high) {
          const keep = Math.floor((low + high) / 2);
          if (fits(characters.slice(0, keep).join(''), 1)) low = keep + 1;
          else high = keep - 1;
        }
        // Put the cut inside line two, separate from the natural line break.
        const start = Math.min(high + 2, characters.length - 2);
        const head = characters.slice(0, start).join('');
        result = `${head}…${characters.at(-1)}`;
        low = 1;
        high = characters.length - start - 1;
        while (low <= high) {
          const keep = Math.floor((low + high) / 2);
          const candidate = `${head}…${characters.slice(-keep).join('')}`;
          if (fits(candidate)) { result = candidate; low = keep + 1; }
          else high = keep - 1;
        }
      }
      probe.remove();
      setShown(result);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    void document.fonts.ready.then(fit);
    return () => observer.disconnect();
  }, [name]);
  return <p ref={label} className="relative whitespace-break-spaces break-words text-center text-[15px] font-medium text-apple-ink dark:text-white" dir="auto" title={name} data-testid="incoming-file-name">
    <span className="sr-only">{name}</span>
    <span aria-hidden className="line-clamp-2">{shown}</span>
  </p>;
}

/** The preview is offered before the sender starts sending the file. */
export function IncomingFileOffer() {
  const { t } = useI18n();
  const offers = useSyncExternalStore(subscribeFileOffers, pendingFileOffers);
  const offer = offers[0];
  const decline = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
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
          <OfferFileName name={offer.name} />
          <p className="mt-1 text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(offer.size)}</p>
          <p className="mt-3 text-[13px] leading-snug text-apple-ink-muted dark:text-white/65">{t('offer.expiry', { minutes: String(Math.round(FILE_OFFER_VISIBLE_MS / 60_000)) })}</p>
        </div>
        <div className="flex shrink-0 gap-3 pt-4">
          <button ref={decline} type="button" data-testid="incoming-file-decline" onClick={() => offer.respond(false)} className="min-h-12 flex-1 rounded-full bg-apple-parchment px-4 text-[14px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white/[0.08] dark:text-white">{t('nearby.decline')}</button>
          <button type="button" data-testid="incoming-file-accept" onClick={() => { void import('../lib/transferNotify').then(({ maybeRequestNotificationPermission }) => maybeRequestNotificationPermission()).catch(() => undefined); offer.respond(true); }} className="min-h-12 flex-1 rounded-full bg-apple-ink px-4 text-[14px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-night-900">{t('offer.accept')}</button>
        </div>
      </div>}
    </Sheet>
  );
}
