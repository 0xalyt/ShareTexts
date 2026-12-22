import { sanitizeUrl } from './utils';

/** Universal composer — LINK detection: a message (or caption) that is
 *  EXACTLY one URL — nothing else — renders as a tappable link card instead
 *  of naked text ("paste URL → LINK"). Text containing a link plus other
 *  words stays a normal text bubble. No global flag: .test() must stay
 *  stateless. www. hosts get an https:// prefix so they open, not 404.
 *
 *  Extracted from MessageCard so Saved Items classifies links with the exact
 *  same policy the chat renders with — one definition, not two that drift. */
const PURE_URL_RE = /^(https?:\/\/|www\.)\S+$/i;

export function pureLinkUrl(text: string): string | null {
  const raw = text.trim();
  if (!PURE_URL_RE.test(raw)) return null;
  return sanitizeUrl(raw.replace(/^www\./i, 'https://www.'));
}

/** Extract at most three distinct prose links, excluding code and preserving Markdown destinations. */
export function sharedLinkUrls(text: string): string[] {
  const pure = pureLinkUrl(text);
  if (pure) return pure.length <= 2048 ? [pure] : [];
  const urls = new Set<string>();
  const source = text.slice(0, 32_000).replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, '');
  let prose = '';
  let last = 0;
  // Prefer a Markdown destination over its label, including URL labels and
  // balanced parentheses in paths. Each candidate is bounded by the URL cap.
  for (const match of source.matchAll(/\[[^\]\n]+\]\((?=https?:\/\/|www\.)/gi)) {
    if (match.index < last) continue;
    const start = match.index + match[0].length;
    let end = start;
    let depth = 1;
    while (end < source.length && end - start <= 2048 && !/\s/.test(source[end])) {
      if (source[end] === '(') depth++;
      if (source[end] === ')' && --depth === 0) break;
      end++;
    }
    if (depth !== 0) continue;
    prose += `${source.slice(last, match.index)} ${source.slice(start, end)} `;
    last = end + 1;
  }
  prose += source.slice(last);
  // Strip matched emphasis, not literal stars inside an address.
  prose = prose.replace(/(^|[\s(\[])(\*\*|~~|\*)(\S(?:[^\n]*?\S)?)\2/g, '$1$3');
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
