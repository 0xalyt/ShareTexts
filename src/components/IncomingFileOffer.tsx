import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FileTypeIcon } from './FileTypeIcon';
import { Sheet } from './ui/Sheet';
import { useI18n } from '../lib/i18n';
import { formatBytes } from '../lib/utils';
import { offerSenderKey, pendingFileOffers, respondToSenderOffers, subscribeFileOffers } from '../lib/fileOffers';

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
  const senderKey = offer ? offerSenderKey(offer) : '';
  const senderOffers = offer ? offers.filter(item => offerSenderKey(item) === senderKey) : [];
  const extraCount = Math.max(0, senderOffers.length - 1);
  const totalSize = senderOffers.reduce((sum, item) => sum + item.size, 0);
  const decline = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [rememberSender, setRememberSender] = useState(true);
  useEffect(() => { setRememberSender(true); }, [senderKey]);
  useLayoutEffect(() => {
    const el = details.current;
    if (!el) return;
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [offer?.transferId, extraCount]);
  useEffect(() => { if (offer) decline.current?.focus(); }, [offer?.transferId]);
  const title = extraCount > 0 ? t('offer.titleMultiple', { count: senderOffers.length }) : t('offer.title');
  const subtitle = offer
    ? (extraCount > 0
      ? t('offer.fromMultiple', { name: offer.sender, count: senderOffers.length })
      : t('offer.from', { name: offer.sender }))
    : '';
  return (
    <Sheet open={Boolean(offer)} onClose={() => { if (offer) respondToSenderOffers(offer, false); }} label={title} maxWidth={400} z={100} testId="incoming-file-offer" dismissable={false} draggable={false} closeButton={false} scroll="none" panelClassName="px-5 sm:px-6 sm:pb-6">
      {offer && <div key={offer.transferId} className="flex min-h-0 flex-col text-center">
        <div ref={details} tabIndex={overflowing ? 0 : undefined} role="region" aria-label={title} data-testid="incoming-file-details" className="min-h-0 overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus">
          <h2 className="text-[24px] font-medium leading-tight tracking-[-0.025em] text-apple-ink dark:text-white">{title}</h2>
          <p className="mt-2 break-words text-[15px] leading-relaxed text-apple-ink-muted dark:text-white/65">{subtitle}</p>
          <div className="my-4 flex min-h-24 items-center justify-center overflow-hidden rounded-[16px] bg-apple-parchment p-3 dark:bg-white/[0.06]">
            {offer.preview ? <img src={offer.preview} alt="" className="max-h-[min(24dvh,192px)] max-w-full rounded-[12px] object-contain" /> : <FileTypeIcon name={offer.name} mimeType={offer.mimeType} size={64} neutral />}
          </div>
          <OfferFileName name={offer.name} />
          {extraCount > 0 && (
            <p className="mt-1 text-[13px] font-medium text-apple-ink-muted dark:text-white/65" data-testid="incoming-file-more">
              {t('offer.moreFiles', { count: extraCount })}
            </p>
          )}
          <p className="mt-1 text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(totalSize)}</p>
          <label className="mt-4 inline-flex min-h-11 cursor-pointer items-center justify-center gap-2.5 px-2 text-left text-[13px] leading-snug text-apple-ink-muted select-none dark:text-white/65">
            <input
              type="checkbox"
              data-testid="incoming-file-remember"
              checked={rememberSender}
              onChange={event => setRememberSender(event.target.checked)}
              className="h-4 w-4 shrink-0 rounded-[4px] accent-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:accent-white"
            />
            <span>{t('offer.rememberSender', { name: offer.sender })}</span>
          </label>
        </div>
        <div className="flex shrink-0 gap-3 pt-4">
          <button ref={decline} type="button" data-testid="incoming-file-decline" onClick={() => respondToSenderOffers(offer, false)} className="min-h-12 flex-1 rounded-full bg-apple-parchment px-4 text-[14px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white/[0.08] dark:text-white">{t('nearby.decline')}</button>
          <button type="button" data-testid="incoming-file-accept" onClick={() => respondToSenderOffers(offer, true, rememberSender)} className="min-h-12 flex-1 rounded-full bg-apple-ink px-4 text-[14px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-night-900">{t('offer.accept')}</button>
        </div>
      </div>}
    </Sheet>
  );
}
