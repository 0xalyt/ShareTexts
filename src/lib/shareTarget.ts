/** Short-lived, same-origin handoff from the installed app's share target.
 * Bytes never go to the signaling server. The service worker writes this
 * dedicated cache; the composer consumes it once, before the user sends. */
import { composerIntentGeneration } from './composerIntent';
const CACHE = 'sharetexts-share-inbox-v1';
export interface SharedItems { text: string; files: File[] }
const reads = new Map<string, Promise<SharedItems>>();

/** Keep phone-only staging in this lazy module, off the landing's first load. */
async function stageSharedItems(id: string, isCurrent: () => boolean): Promise<boolean> {
  const generation = composerIntentGeneration();
  const items = await takeSharedItems(id);
  if (!isCurrent() || generation !== composerIntentGeneration()) return false;
  const w = window as Window & { __stHomeDropFiles?: File[]; __stPendingIntentText?: string };
  w.__stHomeDropFiles = items.files;
  w.__stPendingIntentText = items.text;
  window.dispatchEvent(new Event('sharetext:composer-intent'));
  return true;
}


/** Stage text carried in the URL fragment through the same composer-intent
 * channel the share-target cache uses — one mechanism, two carriers. */
function stageFragmentShare(text: string): void {
  const w = window as Window & { __stHomeDropFiles?: File[]; __stPendingIntentText?: string };
  w.__stHomeDropFiles = [];
  w.__stPendingIntentText = text;
  window.dispatchEvent(new Event('sharetext:composer-intent'));
}

/** Fragment-carried shares — `#share=<encoded text>`. The fragment never
 * reaches the server, so this is the privacy-correct channel any external
 * share source can use without an install: an iOS Shortcut, a bookmarklet,
 * another browser. No length cap is imposed — the composer's oversized-draft
 * rescue already converts big text into the file the user meant.
 *
 * One intake for both carriers: fragment text wins when present, the cache
 * handoff otherwise. Malformed encoding throws — the caller's catch shows
 * the honest failure copy. Whitespace-only shares stage nothing. */
export async function intakeShare(cacheId: string, isCurrent: () => boolean): Promise<boolean> {
  // The fragment is read and stripped here, the moment the lazy module
  // arrives: stripping earlier would empty it before the handoff could
  // consume it, and stripping later leaves content sitting in the history.
  const hash = window.location.hash;
  // Best-effort hygiene: the strip must never break the share itself (test
  // harnesses and non-browser contexts have no history object).
  try { window.history?.replaceState(null, '', window.location.pathname); } catch { /* hygiene only */ }
  if (hash.startsWith('#share=')) {
    const decoded = decodeURIComponent(hash.slice('#share='.length));
    if (!decoded.trim()) return false;
    stageFragmentShare(decoded);
    return true;
  }
  return stageSharedItems(cacheId, isCurrent);
}

export function takeSharedItems(id: string): Promise<SharedItems> {
  const existing = reads.get(id);
  if (existing) return existing;
  const read = (async () => {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('Invalid share');
    const cache = await caches.open(CACHE);
    const base = `${location.origin}/__share/${id}/`;
    try {
      const manifest = await cache.match(base + 'meta');
      if (!manifest) throw new Error('Share expired');
      const meta = await manifest.json() as { at: number; text: string; files: { name: string; type: string }[] } | null;
      if (!meta || !Number.isFinite(meta.at) || Date.now() - meta.at >= 10 * 60_000) {
        throw new Error('Share expired');
      }
      if (typeof meta.text !== 'string' || !Array.isArray(meta.files) ||
          !meta.files.every(file => file && typeof file.name === 'string' && file.name && typeof file.type === 'string')) {
        throw new Error('Invalid share');
      }
      const files = await Promise.all(meta.files.map(async (file, i) => {
        const response = await cache.match(base + i);
        if (!response) throw new Error('Missing shared file');
        return new File([await response.blob()], file.name, { type: file.type });
      }));
      return { text: meta.text, files };
    } finally {
      await Promise.all((await cache.keys()).filter(r => r.url.startsWith(base)).map(r => cache.delete(r)));
    }
  })().finally(() => { reads.delete(id); });
  reads.set(id, read);
  return read;
}
