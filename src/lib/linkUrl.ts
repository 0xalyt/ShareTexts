import { sanitizeUrl } from './utils';

/** Universal composer — LINK detection: a message (or caption) that is
 *  EXACTLY one URL — nothing else — renders as a tappable link card instead
 *  of naked text ("paste URL → LINK"). Text containing a link plus other
 *  words stays a normal text bubble. No global flag: .test() must stay
 *  stateless. www. hosts get an https:// prefix so they open, not 404.
 *
 *  Extracted from MessageCard so Saved Items classifies links with the exact
 *  same policy the chat renders with — one definition, not two that drift. */
const PURE_URL_RE = /^(https?:\/\/\S+|www\.\S+)$/i;

export function pureLinkUrl(text: string): string | null {
  const raw = text.trim();
  if (!PURE_URL_RE.test(raw)) return null;
  const candidate = /^www\./i.test(raw) ? `https://${raw}` : raw;
  return sanitizeUrl(candidate);
}

/** Three distinct previews at most. Keep the original text, and skip code examples. */
export function sharedLinkUrls(text: string): string[] {
  const pure = pureLinkUrl(text);
  if (pure) return pure.length <= 2048 ? [pure] : [];
  const urls = new Set<string>();
  const prose = text.slice(0, 32_000)
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, '')
    // A URL used as a Markdown label is not the destination. Strip only
    // matched formatting wrappers, never literal stars inside a web address.
    .replace(/\[[^\]\n]+\]\(([^)\s]+)\)/g, ' $1 ')
    .replace(/(^|[\s(\[])(\*\*|~~|\*)(\S(?:[^\n]*?\S)?)\2/g, '$1$3');
  for (const match of prose.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'`]+/gi)) {
    let raw = match[0].replace(/[.,!?;:]+$/, '');
    while (/[)\]}]$/.test(raw)) {
      const close = raw.at(-1)!;
      const open = { ')': '(', ']': '[', '}': '{' }[close]!;
      if (raw.split(close).length <= raw.split(open).length) break;
      raw = raw.slice(0, -1);
    }
    const url = pureLinkUrl(raw);
    if (url && url.length <= 2048) urls.add(url);
    if (urls.size === 3) break;
  }
  return [...urls];
}
