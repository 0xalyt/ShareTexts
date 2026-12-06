import type { ChatMessage, PeerDevice } from '../types';

/** Display-only labels, including this device in duplicate detection. Joining
 * order survives reconnect and differs from roster-array/self-first order. */
export function roomDeviceLabel(peers: readonly PeerDevice[], id: string | null | undefined, fallback: string): string {
  const peer = peers.find(item => item.id === id);
  if (!peer?.name.trim()) return fallback;
  const key = peer.name.trim().toLowerCase();
  const same = peers.filter(item => item.name.trim().toLowerCase() === key)
    .sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  return same.length > 1 ? `${peer.name} · ${same.findIndex(item => item.id === id) + 1}` : peer.name || fallback;
}

/** Known link state wins over the legacy room-wide connected flag. */
export function roomHasReadyRecipient(peers: readonly PeerDevice[], recipients: readonly string[], classicConnected: boolean): boolean {
  const others = peers.filter(peer => !peer.isSelf);
  return peers.length > 0
    ? others.some(peer => peer.link === 'connected' && (recipients.length === 0 || recipients.includes(peer.id)))
    : recipients.length === 0 && classicConnected;
}

/** Keep room navigation/history separate from authoritative wire presence. */
export function mergeDeviceTabPeers(previous: readonly PeerDevice[], current: readonly PeerDevice[], selfName?: string): PeerDevice[] {
  const known = new Map<string, PeerDevice>();
  for (const peer of previous) known.set(peer.id, { ...peer, link: 'offline' });
  for (const peer of current) known.set(peer.id, peer);
  // We never receive our own hello; signaling may still call us "Device".
  return [...known.values()].map(peer => peer.isSelf && selfName ? { ...peer, name: selfName } : peer).sort((a, b) => a.isSelf !== b.isSelf
    ? a.isSelf ? -1 : 1
    : a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
}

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
