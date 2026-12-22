import { previewTarget } from './previewTarget';

export interface LinkPreviewData {
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

function browserPreviewTarget(url: string): URL | null {
  if (typeof window === 'undefined' || import.meta.env.VITE_LINK_PREVIEW_AVAILABLE === false) return null;
  const target = previewTarget(url, window.location.hostname);
  if (!target || target.hostname.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(target.hostname)) return null;
  return target;
}

export function canPreviewLink(url: string): boolean {
  return browserPreviewTarget(url) !== null;
}

function postPreview(target: URL, signal: AbortSignal, image = false) {
  return fetch('/api/preview', {
    method: 'POST',
    body: JSON.stringify(image ? { url: target.href, image: true } : { url: target.href }),
    headers: { Accept: image ? 'image/*' : 'application/json', 'Content-Type': 'application/json' },
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal,
  });
}

async function fetchArtwork(raw: string, signal: AbortSignal): Promise<string | null> {
  const target = browserPreviewTarget(raw);
  if (!target) return null;
  try {
    const response = await postPreview(target, signal, true);
    if (response.status !== 200) return null;
    const blob = await response.blob();
    if (blob.size > 2 * 1024 * 1024 || !/^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type)) return null;
    // No GET containing an artwork address, third-party browser request,
    // shared object-URL lifetime, or persistent preview cache.
    return await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch { return null; }
}

/** Called only by the card's explicit Load link preview action. Never cached. */
export async function fetchLinkPreview(url: string): Promise<LinkPreviewData | null> {
  const target = browserPreviewTarget(url);
  if (!target) return null;
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await postPreview(target, controller.signal);
    if (response.status !== 200) return null;
    const data = await response.json();
    const clean = (value: unknown) => typeof value === 'string' ? value.slice(0, 300) : null;
    const title = clean(data?.title);
    const description = clean(data?.description);
    const siteName = clean(data?.siteName);
    let image: string | null = null;
    if (typeof data?.image === 'string') {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 8000);
      image = await fetchArtwork(data.image, controller.signal);
    }
    return title || description || image ? { title, description, siteName, image } : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}
