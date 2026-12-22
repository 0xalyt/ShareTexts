export type ConnectionType = 'connecting' | 'establishing' | 'local' | 'direct' | 'relay' | 'disconnected' | 'waiting';

/** Per-device link state mirrored into React for the device picker/roster UI.
 *  Membership (being in the room) is separate from link health — a device
 *  can be a room member with no open link, and one link failing says
 *  nothing about the others. */
export type DeviceLinkState = 'none' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'failed';

export interface PeerDevice {
  id: string;
  name: string;
  platform: string;
  joinedAt: number;
  link: DeviceLinkState;
  /** A data channel has opened for this participant at least once in the
   *  current room episode. This separates a first handshake from a repair. */
  everConnected?: boolean;
  isSelf: boolean;
}

/** Delivery state of ONE recipient's copy of a multi-recipient send. The
 *  overall operation is a partial-success first-class object: some
 *  recipients succeed while others fail or stay pending — the room is never
 *  globally "failed" because one device dropped. */
export interface RecipientTransfer {
  recipientId: string; // stable participant id
  state: 'pending' | 'waiting' | 'sending' | 'paused' | 'sent' | 'failed' | 'cancelled';
  progress?: number; // 0..1 real byte progress
  startedAt?: number;
  completedAt?: number;
  error?: string;
  retryable?: boolean;
  /** Why a waiting row is waiting: consent is the next human boundary, or
   *  consent is done and this device is behind other bulk transfers. */
  waitingReason?: 'answer' | 'queue';
  /** Explicit receipts from this device, separate from local send progress. */
  delivered?: boolean;
  seen?: boolean;
}

export interface Attachment {
  id: string; // unique transfer id
  /** Explicit retry revision. Resume/checksum metadata keeps the revision so
   *  a late packet cannot revive a cancelled attempt. Missing = first try. */
  attempt?: number;
  type: 'image' | 'file' | 'video' | 'audio'; // maps onto protocol ObjectType (see lib/protocol.ts)
  name: string;
  size: number;
  mimeType: string;
  encoding?: string; // 'utf-8' | 'binary' — protocol metadata (optional today)
  url?: string; // object URL for preview/download
  /** 'requesting' = the recipient explicitly asked a peer for the bytes
   *  behind a metadata-only bubble (history sync / reload restore) and the
   *  answer has not started arriving yet. A user action is genuinely in
   *  flight — unlike bare 'restoring', which only means "bytes are not on
   *  this device". Never persists as-is: a reload kills the in-flight
   *  request, so the persistence layer rewrites it to 'restoring'. */
  status?: 'draft' | 'waiting' | 'preparing' | 'sending' | 'receiving' | 'interrupted' | 'resuming' | 'paused' | 'complete' | 'failed' | 'cancelled' | 'restoring' | 'requesting';
  progress?: number;
  /** Wall-clock moments for the honest transfer story: when bytes actually
   *  started moving (status left waiting/preparing) and when the transfer
   *  finished. Powers the "Sent · 2.0 GB in 18 s" summary. */
  startedAt?: number;
  completedAt?: number;
  /** SHA-256 hex of the original bytes, computed by the sender before the
   *  transfer. The receiver hashes what arrived and compares — a mismatch is
   *  surfaced as a failed transfer, never a silent corruption. */
  checksum?: string;
  /** Receiver-side: the received bytes hashed to the sender's checksum. */
  verified?: boolean;
  /** Honest failure reason when a transfer can't complete.
   *  'resend-unavailable' = a restored file was re-requested but the peer no
   *  longer holds the bytes (e.g. it also reloaded) — the user must ask the
   *  sender to send it again. Also used when every connected peer explicitly
   *  answered that it does not hold the file.
   *  'checksum-mismatch' = the bytes arrived but don't match the original
   *  (corruption mid-flight) — retry restarts the transfer from zero.
   *  'source-unavailable' = this sender no longer has the original file and
   *  must choose it again before sending a new copy.
   *  'resend-unreachable' = a byte re-request could not even be asked: no
   *  link to any peer that might hold the file was open. Not a verdict on
   *  the bytes — they may exist once a device is back.
   *  'resend-no-answer' = the re-request left this device but no answer came
   *  within the honest wait. Also not a verdict: the peer may be wedged or
   *  the frame may have died with a flapping link.
   *  'offer-expired' = the receiver's visible consent lease ended without an
   *  answer — neither person actively cancelled the file.
   *  'offer-declined' = the receiver actively declined consent. */
  note?: 'resend-unavailable' | 'checksum-mismatch' | 'source-unavailable' | 'resend-unreachable' | 'resend-no-answer' | 'offer-expired' | 'offer-declined';
  /** Local truth behind an otherwise ambiguous 'waiting' state. Undefined
   *  means the transport cannot yet prove which boundary comes first. */
  waitingReason?: 'answer' | 'queue';
  /** Multi-recipient fan-out (sender side): one sub-transfer per recipient,
   *  each with its OWN real state. `transferIds` maps participant id → the
   *  fresh wire transfer id that recipient receives (fresh per recipient so
   *  reassembly/cancel/retry stay per-device addressable). Absent on a
   *  plain 1-to-1 send and on every receiver-side card. */
  recipients?: RecipientTransfer[];
  transferIds?: Record<string, string>;
}

export interface ChatMessage {
  id: string;
  sender: 'me' | 'partner';
  /** Local roster attribution, never trusted from the incoming payload. */
  senderDeviceName?: string;
  /** Bound locally to the link that delivered it; never trusted from payloads. */
  senderParticipantId?: string;
  /** Local destination snapshot for the classic two-device send path. */
  recipientParticipantIds?: string[];
  /** 'push' = arrived via the agent push API (script/AI agent), not typed on
   *  the partner device. Renders like an incoming message with a small
   *  "From your push link" tag instead of the partner's name. */
  source?: 'push';
  text: string;
  timestamp: number;
  attachment?: Attachment;
  /** Set when a text message fails to leave this device, so the bubble can
   *  say "Couldn't send" honestly and offer Retry (attachments use
   *  attachment.status instead). */
  delivery?: 'failed';
  /** Multi-recipient TEXT delivery and receipts (sender side only).
   *  `delivered`/`seen` summarize all addressed copies. */
  textRecipients?: RecipientTransfer[];
  /** True only after the OTHER device confirms (via encrypted receipt) that
   *  this message actually arrived. Set by the sender; never guessed. */
  delivered?: boolean;
  /** True only after the OTHER device confirms its room is open with this
   *  message on screen (a 'seen' receipt — the message was actually looked
   *  at, not just stored). Set by the sender; never guessed. */
  seen?: boolean;
  /** Set when the sender edited this message after sending — the honest
   *  "edited" marker. The timestamp never moves: order stays truthful. */
  editedAt?: number;
  // Reply threading: the quoted message's id plus a short plain-text preview
  // captured at send time. The preview rides the wire so the quote survives
  // even when the original isn't in this device's history (late joins).
  replyToId?: string;
  replyToPreview?: string;
  /** Emoji reactions, keyed by emoji glyph. `count` = how many REMOTE
   *  devices reacted (own reaction is `mine`, kept separate so the two
   *  counters never fight over one number). Absent = no reactions. */
  reactions?: Record<string, { count: number; mine: boolean }>;
  /** HISTORY-SYNC: this message arrived through peer-to-peer history sync,
   *  not live traffic. Purely local bookkeeping (never trusted from the
   *  wire, never re-exported): the UI may distinguish history from live
   *  arrivals, but the message renders as ordinary room content. Synced
   *  messages never emit receipts, seen claims, or notifications — the
   *  original sender's copy already carries the true receipt state. */
  synced?: boolean;
}

/** UI-facing progress of an incoming peer-to-peer history sync. Exposed so
 *  the room can render an honest "Syncing history…" affordance; absent when
 *  no sync has run in this session. */
export interface HistorySyncState {
  state: 'syncing' | 'complete' | 'failed';
  /** Messages merged so far in this sync session. */
  received: number;
  /** Upper bound announced in the offer; the true total can be lower because
   *  messages this device already holds are skipped. */
  total: number;
  updatedAt: number;
}

export interface SessionState {
  roomId: string | null;
  /** Invitation shown while the server registers the room. Not a seated room. */
  pendingRoomId?: string;
  secret: string | null; // AES key-derivation input (v1: the room secret; v2: contentSecret)
  /** Pairing-code seed. v1: same as secret. v2 creator: pairingSecret.
   *  v2 non-creator: null — joiners cannot re-share access; the pairing
   *  surface must handle absence honestly. Consumers generating TOTP read
   *  this field, never `secret` — the v2 separation makes them different. */
  pairingSeed?: string | null;
  /** Room credential version per docs/paul-room-v2.md. Undefined/1 = legacy
   *  single-secret rooms; 2 = scoped-secret enrolment. */
  credentialVersion?: 1 | 2;
  /** Phase B slice B4: joiner enrolled in a v2 room with no online member yet.
   *  The room stays open in an honest waiting state until a keyed member returns
   *  and delivers the wrapped content key. */
  contentKeyPending?: boolean;
  /** v2 share-link enrolment ticket — carried in the URL fragment, never
   *  sent to the server outside the one-time enrolment. Present so the share
   *  sheet can rebuild the full link; absent for v1 rooms. */
  linkSecret?: string;
  /** Room creation time — anchors the 40s pairing-code window. */
  createdAt?: number;
  isCreator: boolean;
  partnerConnected: boolean;
  /** Ephemeral episode facts used by the canonical room connection model:
   *  somebody joined this room at least once, and a usable link opened at
   *  least once. They intentionally survive a transient disconnect so the UI
   *  can distinguish a first wait from a return/repair. */
  peerEverJoined?: boolean;
  linkEverConnected?: boolean;
  /** OD-4: when the peer's typing state expires (ms since epoch). 0 = not
   *  typing. Ephemeral: never persisted, never logged, cleared by its own TTL. */
  peerTypingUntil?: number;
  peerTypingById?: Record<string, number>;
  /** True from the moment a peer joins until the data channel actually opens —
   *  lets the creator's pairing screen react the instant the joiner arrives. */
  partnerConnecting: boolean;
  connectionType: ConnectionType;
  messages: ChatMessage[];
  closedReason?: string | null;
  deviceName: string;
  partnerName: string | null;
  /** True after this device auto-renamed itself ("Guest iPhone" → "Guest
   *  iPhone 2") because both peers still had the same default name at first
   *  connect. The UI can surface a one-time, dismissible notice about it. */
  nameAutoAdjusted?: boolean;
  /** Historical name assigned at collision time, not the mutable current name. */
  autoAdjustedName?: string;
  /** Stay Connected: the room is exempt from the ordinary idle sweep and
   *  can be re-entered after normal disconnects. An empty room still has a
   *  bounded server lifetime; explicit close ends the promise immediately. */
  stayConnected: boolean;
  /** Multi-device room roster (this device INCLUDED, isSelf marks it).
   *  Mirrored from the authoritative RoomRoster store; absent in legacy
   *  snapshots → the UI falls back to the two-device model. */
  peers?: PeerDevice[];
  /** Recipients the composer will send to (participant ids, this device
   *  excluded). Empty = classic single-partner room. */
  recipients?: string[];
  /** Credentials for the last Stay Connected room this device was in, kept
   *  after a normal disconnect so the landing page can offer re-entry with
   *  history. Cleared when the user explicitly closes the room. The display
   *  facts are local hints only; membership and Stay truth come back from
   *  the server during re-entry. */
  lastStayRoom?: {
    roomId: string;
    secret: string;
    messages?: ChatMessage[];
    partnerName?: string | null;
    messageCount?: number;
    lastActiveAt?: number;
  } | null;
  /** Incoming history-sync progress for the UI ("Syncing history…"). Set
   *  when an offer is accepted; reaches 'complete' or 'failed'. Ephemeral —
   *  never persisted to storage. */
  historySync?: HistorySyncState;
}

/** The seed pairing codes are generated from. v1 rooms: the room secret
 *  itself. v2 rooms: the creator's pairingSecret — and null for every other
 *  member, because v2 joiners cannot re-share access (blast-radius
 *  separation, docs/paul-room-v2.md). `undefined` means a session shape
 *  that predates the split — fall back to the secret, which for all such
 *  rooms IS the correct seed. Consumers must treat null as "no pairing
 *  surface", never as "fall back to secret". */
export function pairingSeedFor(session: Pick<SessionState, 'secret' | 'pairingSeed'>): string | null {
  if (session.pairingSeed !== undefined) return session.pairingSeed;
  return session.secret;
}
