import type { ChatMessage, RecipientTransfer } from '../types';

/** The card and its recipient strip describe the same transfer, not two
 * independent state machines. A failed leg never resets a successful one. */
export function withRecipientState(message: ChatMessage, participantId: string, patch: Partial<RecipientTransfer>): ChatMessage {
  const previous = message.attachment?.recipients ?? message.textRecipients;
  if (!previous) return message;
  // Replacing a link aborts its loop; it must not erase an intentional pause.
  if (patch.state === 'failed' && patch.error === 'interrupted'
    && previous.some(recipient => recipient.recipientId === participantId && recipient.state === 'paused')) return message;
  const recipients = previous.map(recipient => recipient.recipientId === participantId ? { ...recipient, ...patch } : recipient);
  if (!message.attachment) return { ...message, textRecipients: recipients };
  const busy = recipients.some(recipient => ['pending', 'waiting', 'sending', 'paused'].includes(recipient.state));
  const status = busy
    ? recipients.some(recipient => recipient.state === 'sending') ? 'sending'
    : recipients.some(recipient => ['pending', 'waiting'].includes(recipient.state)) ? 'waiting' : 'paused'
    : recipients.every(recipient => recipient.state === 'sent') ? 'complete'
    : recipients.some(recipient => recipient.state === 'failed') ? 'failed' : 'cancelled';
  const starts = recipients.flatMap(recipient => recipient.startedAt == null ? [] : [recipient.startedAt]);
  const ends = recipients.flatMap(recipient => recipient.completedAt == null ? [] : [recipient.completedAt]);
  return { ...message, attachment: { ...message.attachment, recipients, status,
    progress: recipients.reduce((sum, recipient) => sum + (recipient.state === 'sent' ? 1 : recipient.progress ?? 0), 0) / Math.max(1, recipients.length),
    startedAt: starts.length ? Math.min(...starts) : undefined,
    completedAt: !busy && ends.length ? Math.max(...ends) : undefined,
  } };
}
