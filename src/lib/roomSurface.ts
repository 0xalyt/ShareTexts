import type { ChatMessage } from '../types';
import { pureLinkUrl } from './linkUrl';
import { sliceAtGraphemeBoundary } from './textFidelity';

export function roomItemKind(message: ChatMessage) {
  return message.attachment?.type ?? (pureLinkUrl(message.text) ? 'link' : 'text');
}

/** A readable quotation, not a new wire format. Older peers and exports keep
 * the context too, without a second packet that could arrive out of order. */
export function roomReplyQuote(message: ChatMessage): string {
  const content = message.attachment?.name || message.text;
  const excerpt = sliceAtGraphemeBoundary(content, 240);
  return excerpt.split(/\r?\n/).map(line => `> ${line}`).join('\n') + (content.length > excerpt.length ? '…' : '');
}
