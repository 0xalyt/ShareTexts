/* Extracted verbatim from SessionContext.tsx — the context value's type
 * surface. Lives outside the provider module because SessionContext.tsx is
 * under a shrink-only line ratchet (scripts/verify-ratchets.mjs) and types
 * are the safest possible extraction: pure compile-time, zero behavior. */
import type { ChatMessage, SessionState, PeerDevice } from '../../types';
import type { RoomConnectionModel } from '../roomConnection';
import type { makeInvitation } from '../invitation';

export interface SessionContextValue {
  session: SessionState;
  /** Canonical room-wide connection projection. Every calm/alarm surface
   *  consumes this instead of re-interpreting transport flags locally. */
  roomConnection: RoomConnectionModel;
  /** Same canonical derivation scoped to selected recipient ids (an empty or
   *  omitted list means the room aggregate). */
  connectionForTargets: (targetIds?: readonly string[]) => RoomConnectionModel;
  transferActivity: ChatMessage[];
  dismissTransferActivity: () => void;
  /** The saved room has not yet been accepted or rejected by the server. */
  isRestoringSession: boolean;
  /** A stale disconnected room held back from auto-restoring: the visit is
   *  new, the room is hours old, so the user CHOOSES — resume the handoff
   *  or start new. Null during live reload restoration and in fresh visits. */
  staleRoom: {
    roomId: string;
    partnerName: string | null;
    messageCount: number;
    lastActiveAt?: number;
    linked: boolean;
  } | null;
  /** Consume the stale offer by re-entering the room (history intact). */
  resumeStaleRoom: () => void;
  /** Consume the stale offer by letting the old room go — credentials die. */
  discardStaleRoom: () => void;
  /** Creates a room; resolves with the fresh credentials once the server
   *  acknowledges (callers that don't need them may ignore the value). */
  createSession: (invitation?: ReturnType<typeof makeInvitation>, preview?: boolean, preparedV2?: import('./roomEnrolmentV2').V2CreatePreparation) => Promise<{ roomId: string; secret: string; linkSecret?: string }>;
  isLandingPreview: boolean;
  promoteLandingPreview: () => void;
  joinWithCode: (code: string, method?: 'code' | 'qr') => Promise<{ success: boolean; error?: string; code?: string }>;
  joinWithLink: (roomId: string, secret: string | undefined, linkSecret?: string) => Promise<{ success: boolean; error?: string }>;
  joinWithShortCode: (code: string, method?: 'link' | 'qr') => Promise<{
    success: boolean;
    error?: string;
    /** 'not_found' = the room is gone; anything else = we could not ask. */
    reason?: 'not_found' | 'unreachable' | 'timeout' | 'config';
  }>;
  sendMessage: (text: string, attachment?: import('../../types').Attachment, file?: File, batchIndex?: number, onQueued?: () => void, replyTo?: { id: string; preview: string }) => Promise<void>;
  updateMessageAttachment: (messageId: string, updates: Partial<ChatMessage['attachment']>) => void;
  retryTransfer: (messageId: string) => Promise<void>;
  retryText: (messageId: string) => Promise<void>;
  cancelTransfer: (messageId: string) => void;
  /** Multi-device: retry / cancel ONE recipient's leg of a fan-out send. */
  retryRecipient: (messageId: string, recipientId: string) => Promise<void>;
  cancelRecipient: (messageId: string, recipientId: string) => void;
  /** Emoji reactions: toggle THIS device's reaction under one message. The
   *  local chip flips instantly; the room is told on the control channel. */
  reactToMessage: (messageId: string, emoji: string) => void;
  editMessage: (messageId: string, text: string) => void;
  deleteLocalMessage: (messageId: string) => void;
  sendTyping: (state: 'start' | 'stop') => void;
  onTyping: (listener: (state: 'start' | 'stop') => void) => () => void;
  /** Pause one of OUR in-flight uploads (receiver is told; resume lifts it).
   *  recipientId selects one leg of a fan-out. */
  pauseTransfer: (messageId: string, recipientId?: string) => void;
  /** Resume a paused upload. */
  resumeTransferById: (messageId: string, recipientId?: string) => void;
  setDeviceName: (name: string) => void;
  /** Live rolling-window speed + ETA for an in-flight transfer id, or null
   *  when nothing is moving yet. Read by MessageCard for the live readout. */
  transferSpeedFor: (transferId: string) => { bytesPerSec: number; etaSec: number | null } | null;
  requestReconnect: () => Promise<void>;
  /** Drains the durable outbox into whatever lanes exist — the pull-to-refresh
   *  catch-up flushes queued messages, not just the connection. */
  flushPendingOutbox: () => void;
  refreshCode: () => Promise<void>;
  rotateLink: () => Promise<{ success: boolean; error?: string }>;
  closeSession: () => void;
  leaveView: () => void;
  abandonSession: (onlyRoom?: string) => void;
  /** Flip this room's Stay Connected promise. Resolves true only after the
   *  service acknowledges the new state; false means the UI must not keep
   *  painting a promise the server never accepted. */
  setStayConnected: (enabled: boolean) => Promise<boolean>;
  /** Room viewer registration: ChatView calls this on mount/unmount and
   *  whenever the tab's visibility flips. Seen receipts are ONLY claimed
   *  while a viewer is registered and the page is visible. */
  registerRoomViewer: (mounted: boolean) => void;
  /** Mark every currently-rendered partner text message as seen — call only
   *  from the room viewer while mounted + visible. */
  claimSeen: () => void;
  /** Re-enter the last Stay Connected room from the landing page. The verdict
   *  is three-way because the honest answer differs: 'gone' means the server
   *  definitively rejected the room (it cannot come back — the credential is
   *  already destroyed); 'unreachable' means we could not even ask, so the
   *  room may still be alive and the offer must survive for a retry. */
  rejoinStayRoom: () => Promise<'ok' | 'gone' | 'unreachable'>;
  /** Known room devices, including offline tabs; wire presence stays in RoomRoster. */
  peers: PeerDevice[];
  /** This device's stable participant id in the current room (or null). */
  selfParticipantId: string | null;
  /** Recipients for the NEXT send (participant ids). */
  recipients: string[];
  activeDeviceId: string | null;
  readMessageIds: ReadonlySet<string>;
  markDeviceMessagesRead: (messageIds: string[]) => void;
  selectDeviceTab: (participantId: string | null) => void;
  toggleRecipient: (participantId: string) => void;
  selectAllRecipients: () => void;
  clearRecipients: () => void;
  /** Open (or warm) the direct link to a participant on demand — used by
   *  the device picker and by the send path. NEVER builds a full mesh: only
   *  links the user's choices actually require. */
  ensureLink: (participantId: string) => Promise<boolean>;
}
