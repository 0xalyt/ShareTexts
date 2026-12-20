import React, { useState } from 'react';
import { ArrowUpRight, Link2 } from 'lucide-react';
import { canPreviewLink, fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview';
import { sharedLinkUrls } from '../lib/linkUrl';
import { sanitizeUrl } from '../lib/utils';
import { useI18n } from '../lib/i18n';
import { startTextDragOut } from '../lib/dragOut';

type Status = 'idle' | 'loading' | 'shown' | 'unavailable';

/** The destination always works. Metadata and artwork load only after consent. */
export function LinkCard({ url, tabIndex, disabled = false }: { key?: string; url: string; tabIndex?: number; disabled?: boolean }) {
  const { t } = useI18n();
  const [result, setResult] = useState<{ url: string; status: Status; data: LinkPreviewData | null } | null>(null);
  const [brokenImage, setBrokenImage] = useState<string | null>(null);
  const safe = sanitizeUrl(url);
  if (!safe) return null;
  const current = result?.url === url ? result : null;
  const status = current?.status || 'idle';
  const preview = current?.data;
  const image = preview?.image !== brokenImage ? preview?.image : null;
  const destination = new URL(safe);
  const host = destination.hostname.replace(/^www\./, '');
  const path = (destination.pathname === '/' ? '' : destination.pathname) + destination.search + destination.hash;
  const subtitle = preview?.title ? host : path.replace(/^\//, '');
  const requestPreview = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (disabled || status !== 'idle') return;
    setResult({ url, status: 'loading', data: null });
    const data = await fetchLinkPreview(safe);
    setResult({ url, status: data ? 'shown' : 'unavailable', data });
  };
  return (
    <div className="w-[300px] max-w-full min-w-0 text-apple-ink dark:text-white">
      <a
        href={disabled ? undefined : safe} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
        tabIndex={disabled ? -1 : tabIndex} dir="ltr" data-link-preview
        onClick={e => { if (!disabled) e.stopPropagation(); }} draggable={!disabled}
        onDragStart={e => { e.stopPropagation(); if (!disabled) startTextDragOut(e, { text: url, url: safe }); }}
        className="block min-w-0 overflow-hidden rounded-[8px] transition-colors hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 dark:hover:bg-white/[0.06]"
      >
        {image && <span className="block aspect-video w-full overflow-hidden rounded-[8px] bg-black/[0.04] dark:bg-white/[0.05]">
          <img src={image} alt="" draggable={false} loading="lazy" decoding="async" referrerPolicy="no-referrer"
            className="h-full w-full object-cover st-img-edge" onError={() => setBrokenImage(image)} />
        </span>}
        <span className="flex min-h-[44px] items-center gap-2.5 py-2">
          {!preview?.title && <Link2 className="h-5 w-5 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />}
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            {preview?.siteName && preview.siteName.toLowerCase() !== host.toLowerCase() && <span className="truncate text-[12px] text-apple-ink-muted dark:text-white/65" dir="auto">{preview.siteName}</span>}
            <span className="line-clamp-2 text-[14px] font-medium leading-snug [overflow-wrap:anywhere]" dir="auto">{preview?.title || host}</span>
            {preview?.description && <span className="line-clamp-2 text-[12px] leading-snug text-apple-ink-muted dark:text-white/65 [overflow-wrap:anywhere]" dir="auto">{preview.description}</span>}
            {subtitle && <span className="truncate text-[12px] leading-snug text-apple-ink-muted dark:text-white/65">{subtitle}</span>}
          </span>
          <ArrowUpRight className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
        </span>
        <span className="sr-only">{t('footer.externalHint')}</span>
      </a>
      {!disabled && canPreviewLink(safe) && <button
        type="button" tabIndex={tabIndex} aria-disabled={status !== 'idle'} onClick={requestPreview}
        className="min-h-[44px] max-w-full rounded-[8px] px-2 text-start text-[12px] font-medium text-apple-ink-muted aria-disabled:cursor-default focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 dark:text-white/65"
      ><span aria-live="polite">{t(status === 'idle' ? 'room.linkPreview.idle' : status === 'loading' ? 'room.linkPreview.loading' : status === 'shown' ? 'room.linkPreview.shown' : 'room.linkPreview.unavailable')}</span></button>}
    </div>
  );
}

/** Keep prose unchanged; add at most three deduplicated, opt-in preview cards. */
export function LinkPreviews({ text, tabIndex, disabled }: { text: string; tabIndex?: number; disabled?: boolean }) {
  const urls = sharedLinkUrls(text);
  return urls.length ? <div className="mt-2.5 grid min-w-0 gap-2" data-link-previews>
    {urls.map(url => <LinkCard key={url} url={url} tabIndex={tabIndex} disabled={disabled} />)}
  </div> : null;
}
