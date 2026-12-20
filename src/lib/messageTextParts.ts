import { pureLinkUrl } from './linkUrl';
import { hasRichMarkup } from './richText';
import { looksLikeStructuredText } from './textFidelity';

export interface MessageTextPart { text: string; url: string | null }

/** Display only. The original message remains the source for whole-message actions. */
export function messageTextParts(text: string): MessageTextPart[] {
  const whole = () => [{ text, url: pureLinkUrl(text) }];
  if (looksLikeStructuredText(text) || hasRichMarkup(text) || /(?:^|[\r\n])[ \t]*(?:```|~~~|> )/.test(text)) return whole();
  const parts: MessageTextPart[] = [];
  let paragraph = '';
  const flush = () => {
    if (paragraph.trim()) parts.push({ text: paragraph.replace(/(?:\r\n|\r|\n)$/, ''), url: null });
    paragraph = '';
  };
  for (const [, line, ending] of text.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    const url = pureLinkUrl(line);
    if (url) {
      flush();
      parts.push({ text: line, url });
    } else if (!line.trim()) flush();
    else paragraph += line + ending;
    // shortcut: very large pastes keep the existing full-message preview and
    // copy, rather than creating an unbounded number of action buttons.
    if (parts.length > 200) return whole();
  }
  flush();
  return parts.length > 1 && parts.length <= 200 ? parts : whole();
}
