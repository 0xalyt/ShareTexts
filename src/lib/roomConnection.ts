import type { ChatMessage, ConnectionType, PeerDevice } from '../types';
import type { MsgKey } from './messages/types';

/**
 * Room connection truth, projected for people.
 *
 * This module is deliberately separate from the WebRTC state machine. The
 * machine knows lifecycle events; the room UI needs one small, honest answer
 * about what those events mean right now. Every room surface derives that
 * answer here instead of re-interpreting `partnerConnected`, roster links and
 * socket flags differently.
 *
 * The important distinction is evidence, not optimism:
 *  - `live` means a usable direct/relay transport is currently evidenced.
 *  - `present` means signaling says the device is in the room, but this pair
 *    has no warm transport yet (valid in multi-device rooms).
 *  - `away-returning` means a previously usable link dropped inside the
 *    recovery/grace window and no active renegotiation is evident yet.
 *  - `reconnecting` means re-establishment is actively in flight.
 *  - `offline-terminal` means this connection episode is over: the seat was
 *    confirmed gone, grace expired, or the link failed and needs a retry.
 */
export type RoomConnectionState =
  | 'idle'
  | 'waiting-first-join'
  | 'connecting'
  | 'present'
  | 'live'
  | 'away-returning'
  | 'reconnecting'
  | 'offline-terminal';

export type RoomConnectionTone = 'positive' | 'calm' | 'warning';

export interface RoomConnectionSignals {
  /** A room credential is currently seated/restoring in this provider. */
  roomSeated: boolean;
  /** Roster mirror, including historical offline device-tab rows. */
  peers: readonly PeerDevice[];
  /** Legacy two-device aggregate flags. They are fallback evidence only;
   *  roster entries win whenever a roster exists. */
  legacyConnected: boolean;
  legacyConnecting: boolean;
  legacyType: ConnectionType | 'establishing';
  /** This room has had another participant at some point in this page's
   *  session (or the restored record proves it was linked before reload). */
  peerEverJoined: boolean;
  /** A real channel has opened at least once in this room episode. */
  linkEverConnected: boolean;
  /** The room signaling/relay transport is currently open. For Cloudflare this
   *  is the room WebSocket, not merely the command-ready deferred transport. */
  signalingConnected: boolean;
  deviceOnline: boolean;
  /** A user-initiated or server-triggered repair is in its short feedback
   *  window. This is evidence of active reconnection even before ICE emits. */
  repairActive?: boolean;
  /** Durable text outbox rows still awaiting a recipient acknowledgement. */
  queueDepth?: number;
  /** Optional target scope. Empty/undefined means the room aggregate. */
  targetIds?: readonly string[];
}

export interface RoomConnectionModel {
  state: RoomConnectionState;
  tone: RoomConnectionTone;
  /** Counts describe non-self devices in the selected scope. They are facts
   *  for secondary copy; they never redefine per-message delivery state. */
  totalCount: number;
  liveCount: number;
  presentCount: number;
  connectingCount: number;
  awayCount: number;
  reconnectingCount: number;
  offlineCount: number;
  queueDepth: number;
  /** There is somebody this content belongs to, even if they are currently
   *  away. This is the composer queueing predicate. */
  hasDestination: boolean;
  /** At least one scoped destination has a live usable transport right now. */
  hasLiveDestination: boolean;
  /** This device's room signaling/relay path is being restored. */
  localTransportRecovering: boolean;
  /** Browser network truth, carried so banners never install a second
   *  online/offline listener or disagree with the canonical inputs. */
  deviceOnline: boolean;
}

const toneFor = (state: RoomConnectionState): RoomConnectionTone => {
  if (state === 'live') return 'positive';
  if (state === 'offline-terminal') return 'warning';
  return 'calm';
};

const legacyLive = (signals: RoomConnectionSignals): boolean =>
  signals.legacyConnected && ['direct', 'local', 'relay'].includes(signals.legacyType);

const legacyConnecting = (signals: RoomConnectionSignals): boolean =>
  signals.legacyType === 'connecting' || signals.legacyType === 'establishing' || signals.legacyConnecting;

/**
 * Derive the room's connection state once. `targetIds` scopes the same
 * derivation to a device conversation; it does not create a second model.
 */
export function deriveRoomConnection(signals: RoomConnectionSignals): RoomConnectionModel {
  const others = signals.peers.filter(peer => !peer.isSelf);
  const wanted = signals.targetIds?.length ? new Set(signals.targetIds) : null;
  const scoped = wanted ? others.filter(peer => wanted.has(peer.id)) : others;

  const liveCount = scoped.filter(peer => peer.link === 'connected').length;
  const presentCount = scoped.filter(peer => peer.link === 'none').length;
  const connectingRows = scoped.filter(peer => peer.link === 'connecting');
  // A restored classic room may know that its one peer had a channel before
  // the reload even though the fresh roster episode has not opened one yet.
  // Multi-device rooms keep this per-row: an aggregate success must never
  // relabel a never-connected neighbour as a repair.
  const reconnectingCount = connectingRows.filter(peer =>
    peer.everConnected === true || (signals.linkEverConnected && others.length === 1)
  ).length;
  const connectingCount = connectingRows.length - reconnectingCount;
  const awayCount = scoped.filter(peer => peer.link === 'reconnecting').length;
  const offlineCount = scoped.filter(peer => peer.link === 'offline' || peer.link === 'failed').length;
  const totalCount = scoped.length;
  const rostered = signals.peers.length > 0;
  // The classic two-device link is mirrored into the roster when it opens,
  // but the mirror is not the only evidence: before the first open (and in
  // legacy rooms) the aggregate transport flags are the evidence. Once a
  // multi-device roster exists those aggregate flags cannot identify WHICH
  // participant they describe, so scoped device state stays roster-only.
  const legacyRelevant = !rostered || others.length <= 1;

  const hasLiveDestination = liveCount > 0 || (legacyRelevant && legacyLive(signals));
  const localTransportRecovering = signals.roomSeated && (!signals.deviceOnline || !signals.signalingConnected);
  const peerKnown = signals.peerEverJoined || totalCount > 0 || (!rostered && (signals.legacyConnected || signals.legacyConnecting));
  const scopedTerminal = totalCount > 0 && scoped.every(peer => peer.link === 'offline' || peer.link === 'failed');
  const legacyTerminal = legacyRelevant && signals.peerEverJoined && signals.legacyType === 'disconnected';
  const legacyInitialConnecting = legacyRelevant && !signals.linkEverConnected && legacyConnecting(signals);
  const legacyReconnecting = legacyRelevant && signals.linkEverConnected && (
    signals.repairActive === true
    || signals.legacyType === 'establishing'
    || (signals.legacyConnecting && legacyConnecting(signals))
  );
  const legacyAway = legacyRelevant && signals.linkEverConnected && signals.legacyType === 'connecting' && !legacyReconnecting;

  let state: RoomConnectionState;
  if (!signals.roomSeated) {
    state = 'idle';
  } else if (!peerKnown) {
    // A seated room with no evidence that anyone ever joined is the one true
    // first-join wait. Local transport work does not rewrite that fact.
    state = 'waiting-first-join';
  } else if (scopedTerminal || legacyTerminal || (totalCount === 0 && rostered && signals.peerEverJoined && !legacyConnecting(signals) && !hasLiveDestination)) {
    // Terminal means this episode ended. A roster that has answered and seats
    // nobody else is evidence; an EMPTY pre-snapshot mirror is not — during a
    // reload it only means membership has not arrived yet.
    state = 'offline-terminal';
  } else if (hasLiveDestination) {
    state = 'live';
  } else if (localTransportRecovering || signals.repairActive === true || reconnectingCount > 0 || legacyReconnecting) {
    state = 'reconnecting';
  } else if (awayCount > 0 || legacyAway) {
    state = 'away-returning';
  } else if (connectingCount > 0 || legacyInitialConnecting) {
    state = 'connecting';
  } else if (presentCount > 0) {
    state = 'present';
  } else if (peerKnown && totalCount === 0 && !rostered) {
    // Reload/restore before the first roster answer: the room is known to
    // have had a peer, but membership evidence has not arrived yet. That is
    // repair uncertainty, not a terminal departure.
    state = signals.linkEverConnected ? 'reconnecting' : 'connecting';
  } else {
    state = 'offline-terminal';
  }

  return {
    state,
    tone: toneFor(state),
    totalCount,
    liveCount,
    presentCount,
    connectingCount,
    awayCount,
    reconnectingCount,
    offlineCount,
    queueDepth: Math.max(0, signals.queueDepth ?? 0),
    hasDestination: peerKnown || wanted !== null,
    hasLiveDestination,
    localTransportRecovering,
    deviceOnline: signals.deviceOnline,
  };
}

/** Count distinct outgoing user messages still intentionally waiting for a
 *  recipient. This is not delivery proof and it is not a second queue model:
 *  it is a projection of the durable outbox/transfer states already rendered
 *  on the messages themselves. Sending rows are excluded because bytes are in
 *  flight; pending/waiting rows are the content that will leave when a link
 *  accepts them. */
export function countQueuedOutgoing(messages: readonly ChatMessage[], targetIds?: readonly string[]): number {
  const wanted = targetIds?.length ? new Set(targetIds) : null;
  const rowInScope = (row: { recipientId: string; state: string }) =>
    (!wanted || wanted.has(row.recipientId)) && (row.state === 'pending' || row.state === 'waiting');
  return messages.filter(message => {
    if (message.sender !== 'me') return false;
    const attachment = message.attachment;
    if (attachment) {
      if (attachment.recipients?.length) return attachment.recipients.some(rowInScope);
      if (wanted && message.recipientParticipantIds?.length && !message.recipientParticipantIds.some(id => wanted.has(id))) return false;
      return attachment.status === 'waiting' || attachment.status === 'preparing';
    }
    if (message.textRecipients?.length) return message.textRecipients.some(rowInScope);
    if (wanted && message.recipientParticipantIds?.length && !message.recipientParticipantIds.some(id => wanted.has(id))) return false;
    return false;
  }).length;
}

/** Canonical per-device projection. Device rows retain their own truth even
 *  when the room aggregate is healthy because another device is live. */
export function deriveDeviceConnection(peer: Pick<PeerDevice, 'link' | 'everConnected'>): RoomConnectionState {
  switch (peer.link) {
    case 'connected': return 'live';
    case 'connecting': return peer.everConnected ? 'reconnecting' : 'connecting';
    case 'reconnecting': return 'away-returning';
    case 'none': return 'present';
    case 'offline':
    case 'failed':
    default: return 'offline-terminal';
  }
}

export const roomConnectionLabelKey: Record<RoomConnectionState, MsgKey> = {
  idle: 'conn.state.idle',
  'waiting-first-join': 'conn.state.waiting',
  connecting: 'conn.state.connecting',
  present: 'conn.state.present',
  live: 'conn.state.live',
  'away-returning': 'conn.state.away',
  reconnecting: 'conn.state.reconnecting',
  'offline-terminal': 'conn.state.offline',
};

/** Stable visual vocabulary. Recoverable work is neutral/calm; only the
 *  terminal state earns warning color. The fixed dot size is part of the
 *  no-layout-shift contract. */
export const roomConnectionDotClass: Record<RoomConnectionState, string> = {
  idle: 'bg-apple-ink-muted/35 dark:bg-white/25',
  'waiting-first-join': 'bg-apple-ink-muted/35 dark:bg-white/25',
  connecting: 'bg-focus/70',
  present: 'bg-apple-ink-muted/45 dark:bg-white/35',
  live: 'bg-status-success',
  'away-returning': 'bg-apple-ink-muted/45 dark:bg-white/35',
  reconnecting: 'bg-focus/70',
  'offline-terminal': 'bg-status-warning',
};

export const roomConnectionTextClass: Record<RoomConnectionState, string> = {
  idle: 'text-apple-ink-muted dark:text-white/65',
  'waiting-first-join': 'text-apple-ink-muted dark:text-white/65',
  connecting: 'text-apple-ink-muted dark:text-white/65',
  present: 'text-apple-ink-muted dark:text-white/65',
  live: 'text-status-success-ink dark:text-status-success-ink-dark',
  'away-returning': 'text-apple-ink-muted dark:text-white/65',
  reconnecting: 'text-apple-ink-muted dark:text-white/65',
  'offline-terminal': 'text-status-warning-ink dark:text-status-warning-ink-dark',
};

export function deviceConnectionLabelKey(peer: Pick<PeerDevice, 'link' | 'everConnected'>): MsgKey {
  const state = deriveDeviceConnection(peer);
  if (state === 'live') return 'picker.ready';
  if (state === 'connecting') return 'picker.connecting';
  if (state === 'reconnecting') return 'picker.reconnecting';
  if (state === 'away-returning') return 'picker.away';
  if (state === 'present') return 'picker.idle';
  return peer.link === 'failed' ? 'picker.failed' : 'picker.offline';
}
