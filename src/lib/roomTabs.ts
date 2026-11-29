import type { ChatMessage } from '../types';

/** Known conversation peers; legacy records belong only to the classic peer. */
export function messagePeerIds(message: ChatMessage, legacyPeerId?: string | null): readonly string[] {
  if (message.sender === 'partner') return message.senderParticipantId ? [message.senderParticipantId] : legacyPeerId ? [legacyPeerId] : [];
  return message.recipientParticipantIds
    ?? (message.attachment?.recipients ?? message.textRecipients)?.map(recipient => recipient.recipientId)
    ?? (legacyPeerId ? [legacyPeerId] : []);
}

/** Null is the room-wide view. Device views contain only this device's
 * exchange with that participant, never a neighbour's targeted send. */
export function messageInDeviceTab(message: ChatMessage, participantId: string | null): boolean {
  if (!participantId) return true;
  return messagePeerIds(message).includes(participantId);
}

export function roomDraftKey(roomId: string | null, participantId: string | null): string | null {
  return roomId ? participantId ? `${roomId}:device:${participantId}` : roomId : null;
}
