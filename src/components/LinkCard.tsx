import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Link2 } from 'lucide-react';
import { fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview';
import { sharedLinkUrls } from '../lib/sharedLinkUrls';
import { sanitizeUrl } from '../lib/utils';
import { useI18n } from '../lib/i18n';
import { startTextDragOut } from '../lib/dragOut';

/** One focusable link, an honest destination, and decorative artwork on every surface. */
export function LinkCard({ url, tabIndex, disabled = false }: { key?: string; url: string; tabIndex?: number; disabled?: boolean }) {
  const { t } = useI18n();
  const anchor = useRef<HTMLAnchorElement>(null);
  const [result, setResult] = useState<{ url: string; data: LinkPreviewData | null } | null>(null);
  const [brokenImage, setBrokenImage] = useState<string | null>(null);
  const safe = sanitizeUrl(url);
  const preview = result?.url === url && !result.data?.unavailable ? result.data : null;
  useEffect(() => {
    if (!safe) return;
    let alive = true;
    const load = () => { void fetchLinkPreview(safe).then(data => { if (alive) setResult({ url, data }); }); };
    const node = anchor.current;
    if (!node || typeof IntersectionObserver === 'undefined') { load(); return () => { alive = false; }; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { observer.disconnect(); load(); }
    }, { rootMargin: '160px' });
    observer.observe(node);
    return () => { alive = false; observer.disconnect(); };
  }, [url, safe]);
  if (!safe) return null;
  const destination = new URL(safe);
  const host = destination.host;
  const title = preview?.title || host;
  const image = preview?.image;
  const path = `${destination.pathname === '/' ? '' : destination.pathname}${destination.search}${destination.hash}`;
  return (
    <a
      ref={anchor} href={disabled ? undefined : safe} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
      tabIndex={disabled ? -1 : tabIndex} dir="ltr" data-link-preview
      onClick={e => { if (!disabled) e.stopPropagation(); }}
      draggable={!disabled}
      onDragStart={e => {
        e.stopPropagation();
        if (disabled) { e.preventDefault(); return; }
        startTextDragOut(e, { text: url, url: safe });
      }}
      className="block w-[300px] max-w-full min-w-0 overflow-hidden rounded-[8px] text-apple-ink transition-colors hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2 dark:text-white dark:hover:bg-white/[0.06]"
    >
      {image && brokenImage !== image && (
        <span className="block aspect-video w-full overflow-hidden rounded-[8px] bg-black/[0.04] dark:bg-white/[0.05]">
          <img src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
            className="h-full w-full object-cover st-img-edge" onError={() => setBrokenImage(image)} />
        </span>
      )}
      <span className="flex min-h-[44px] items-center gap-2.5 py-2">
        {!preview?.title && <Link2 className="h-5 w-5 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="line-clamp-2 text-[14px] font-medium leading-snug [overflow-wrap:anywhere]" dir="auto">{title}</span>
          {preview?.description && <span className="line-clamp-2 text-[12px] leading-snug text-apple-ink-muted dark:text-white/65 [overflow-wrap:anywhere]" dir="auto">{preview.description}</span>}
          <span className="truncate text-[12px] leading-snug text-apple-ink-muted dark:text-white/65">{preview?.title ? host : `${host}${path}`}</span>
        </span>
        <ArrowUpRight className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/65" aria-hidden />
      </span>
      <span className="sr-only">{t('footer.externalHint')}</span>
    </a>
  );
}

/** URLs in prose/captions leave the sender's words untouched. */
export function LinkPreviews({ text, tabIndex, disabled }: { text: string; tabIndex?: number; disabled?: boolean }) {
  const urls = sharedLinkUrls(text);
  return urls.length ? <div className="mt-2 flex min-w-0 flex-col gap-3 whitespace-normal">
    {urls.map(url => <LinkCard key={url} url={url} tabIndex={tabIndex} disabled={disabled} />)}
  </div> : null;
}
