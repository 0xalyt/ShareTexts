/**
 * linkPreview — OG metadata for shared web links.
 *
 * The receiving browser can't read a shared page's HTML (CORS), so the
 * preview service fetches it (SSRF-guarded, rate-limited, cached — see
 * src/lib/server/linkPreview.ts). This module is the thin client: requests
 * are cached by URL and in-flight deduped, failures cached briefly so
 * a dead link doesn't get re-probed on every re-render.
 *
 * Endpoint discovery: try same-origin first (Express and Vercel carry
 * /api/preview). If same-origin misses on older/self-hosted deployments,
 * fall back to the ACTIVE signaling HTTP base (the worker in cloudflare
 * transport mode). Successful results expire after ten minutes.
 */

import { signalingHttpBase } from './socket';
import { sanitizeUrl } from './utils';

export interface LinkPreviewData {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
  /** True when the fetch failed/unavailable — the card stays a plain link. */
  unavailable?: boolean;
}

const cache = new Map<string, { data: LinkPreviewData; expires: number }>();
const inflight = new Map<string, Promise<LinkPreviewData | null>>();

/** Bases to try, in order. Computed lazily (window may not exist at import). */
function candidateBases(): string[] {
  const bases: string[] = [];
  if (typeof window !== 'undefined') bases.push(window.location.origin);
  const signal = signalingHttpBase();
  if (signal && !bases.includes(signal)) bases.push(signal);
  return bases;
}

async function tryFetch(base: string, url: string, signal: AbortSignal): Promise<LinkPreviewData | null> {
  try {
    const target = new URL(url);
    if (target.username || target.password) return null;
    target.hash = ''; // room/enrolment secrets must never reach the preview service
    const res = await fetch(`${base.replace(/\/+$/, '')}/api/preview?url=${encodeURIComponent(target.href)}`, {
      signal,
      credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    const data = await res.json();
    if (!data || typeof data.url !== 'string') return null;
    const clean = (s: unknown) => typeof s === 'string' ? s.slice(0, 300) : null;
    const image = typeof data.image === 'string' && data.image.length <= 2048 ? sanitizeUrl(data.image) : null;
    return {
      url, title: clean(data.title), description: clean(data.description), siteName: clean(data.siteName),
      // Fetch raster images through our bounded proxy, not the visitor's browser.
      image: image ? `${base.replace(/\/+$/, '')}/api/preview?image=1&url=${encodeURIComponent(image)}` : null,
      unavailable: data.unavailable === true,
    };
  } catch {
    return null;
  }
}

/**
 * Fetch preview metadata for a URL, or mark it unavailable (the UI keeps the
 * plain link card — no fake data). Invalid URLs return null. Pass `refresh`
 * to bypass the short-lived failure cache.
 */
export function fetchLinkPreview(url: string, refresh = false): Promise<LinkPreviewData | null> {
  if (!sanitizeUrl(url) || url.length > 2048) return Promise.resolve(null);
  if (!refresh) {
    const hit = cache.get(url);
    if (hit && hit.expires > Date.now()) return Promise.resolve(hit.data);
    const pending = inflight.get(url);
    if (pending) return pending;
  }
  const job = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      for (const base of candidateBases()) {
        const data = await tryFetch(base, url, controller.signal);
        if (data) {
          cache.delete(url);
          cache.set(url, { data, expires: Date.now() + (data.unavailable ? 30_000 : 600_000) });
          if (cache.size > 100) cache.delete(cache.keys().next().value!);
          return data;
        }
        // A same-origin 404 (static host without the endpoint) is fast;
        // keep trying the next base unless the caller aborted.
        if (controller.signal.aborted) break;
      }
      const miss: LinkPreviewData = { url, title: null, description: null, image: null, siteName: null, unavailable: true };
      cache.delete(url);
      cache.set(url, { data: miss, expires: Date.now() + 30_000 });
      if (cache.size > 100) cache.delete(cache.keys().next().value!);
      return miss;
    } finally {
      clearTimeout(timer);
      inflight.delete(url);
    }
  })();
  inflight.set(url, job);
  return job;
}

/** Test hook: clear all memoized previews. */
export function resetLinkPreviews(): void {
  cache.clear();
  inflight.clear();
}
