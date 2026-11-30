import type { ChatMessage, RecipientTransfer } from '../types';

/** A finished broadcast can have successful copies without whole-share success. */
export function partialFileDelivery(recipients?: RecipientTransfer[]): { sent: number; total: number } | undefined {
  if (!recipients?.length || recipients.some(recipient => !['sent', 'failed', 'cancelled'].includes(recipient.state))) return;
  const sent = recipients.filter(recipient => recipient.state === 'sent').length;
  if (sent > 0 && sent < recipients.length) return { sent, total: recipients.length };
}

/** A bound peer may confirm only its own copy. Never infer that its neighbours
 * read the broadcast, or turn a file receipt into transfer completion proof. */
export function withRecipientReceipt(message: ChatMessage, participantId: string | undefined, seen: boolean): ChatMessage {
  if (message.sender !== 'me') return message;
  const recipients = message.attachment?.recipients ?? message.textRecipients;
  const targets = message.recipientParticipantIds ?? recipients?.map(recipient => recipient.recipientId);
  if (targets?.length && (!participantId || !targets.includes(participantId))) return message;
  const receipt = seen ? { delivered: true, seen: true } : { delivered: true };
  if (!recipients?.length) return { ...message, ...receipt };
  if (!recipients.some(recipient => recipient.recipientId === participantId)) return message;
  const next = recipients.map(recipient => recipient.recipientId === participantId ? { ...recipient, ...receipt } : recipient);
  return { ...message,
    ...(message.attachment ? { attachment: { ...message.attachment, recipients: next } } : { textRecipients: next }),
    delivered: next.every(recipient => recipient.delivered || recipient.seen),
    seen: next.every(recipient => recipient.seen),
  };
}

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
