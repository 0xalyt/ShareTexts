import { previewTarget } from './previewTarget';

export interface LinkPreviewData {
  title: string | null;
  description: string | null;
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

export async function fetchLinkPreview(url: string): Promise<LinkPreviewData | null> {
  const target = browserPreviewTarget(url);
  if (!target) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/api/preview', {
      method: 'POST',
      body: JSON.stringify({ url: target.href }),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    if (response.status !== 200) return null;
    const data = await response.json();
    const title = typeof data?.title === 'string' ? data.title : null;
    const description = typeof data?.description === 'string' ? data.description : null;
    return title || description ? { title, description } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
