import type { ChatMessage, PeerDevice } from '../types';

/** Known link state wins over the legacy room-wide connected flag. */
export function roomHasReadyRecipient(peers: readonly PeerDevice[], recipients: readonly string[], classicConnected: boolean): boolean {
  const others = peers.filter(peer => !peer.isSelf);
  return peers.length > 0
    ? others.some(peer => peer.link === 'connected' && (recipients.length === 0 || recipients.includes(peer.id)))
    : recipients.length === 0 && classicConnected;
}

/** Keep room navigation/history separate from authoritative wire presence. */
export function mergeDeviceTabPeers(previous: readonly PeerDevice[], current: readonly PeerDevice[]): PeerDevice[] {
  const known = new Map<string, PeerDevice>();
  for (const peer of previous) known.set(peer.id, { ...peer, link: 'offline' });
  for (const peer of current) known.set(peer.id, peer);
  return [...known.values()].sort((a, b) => a.isSelf !== b.isSelf
    ? a.isSelf ? -1 : 1
    : a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
}

/** Known conversation peers; legacy records belong only to the classic peer. */
export function messagePeerIds(message: ChatMessage, legacyPeerId?: string | null): readonly string[] {
  if (message.sender === 'partner') return message.senderParticipantId ? [message.senderParticipantId] : legacyPeerId ? [legacyPeerId] : [];
  if (message.recipientParticipantIds?.length) return message.recipientParticipantIds;
  const rows = (message.attachment?.recipients ?? message.textRecipients)?.map(recipient => recipient.recipientId);
  if (rows?.length) return rows;
  return legacyPeerId ? [legacyPeerId] : [];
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
