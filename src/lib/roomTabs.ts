import type { ChatMessage } from '../types';

/** Null is the room-wide view. Device views contain only this device's
 * exchange with that participant, never a neighbour's targeted send. */
export function messageInDeviceTab(message: ChatMessage, participantId: string | null): boolean {
  if (!participantId) return true;
  if (message.sender === 'partner') return message.senderParticipantId === participantId;
  const recipients = message.attachment?.recipients ?? message.textRecipients;
  return Boolean(message.recipientParticipantIds?.includes(participantId) || recipients?.some(recipient => recipient.recipientId === participantId));
}

export function roomDraftKey(roomId: string | null, participantId: string | null): string | null {
  return roomId ? participantId ? `${roomId}:device:${participantId}` : roomId : null;
}
