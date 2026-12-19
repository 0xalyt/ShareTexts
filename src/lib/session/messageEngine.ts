/**
 * Message + transfer engine. Extracted from SessionContext (Round 03);
 * every function body is moved verbatim — semantics unchanged.
 *
 * Owns: message ingestion/dedupe, sender-receiver progress/completion,
 * checksums, push reassembly, send/retry/cancel/pause/resume actions, the
 * in-memory File map for retries, and progress throttling + speed readings.
 *
 * Wiring stays in SessionProvider (setupPeerManager assigns these callbacks
 * onto each PeerManager instance) so the peer-lifecycle code keeps its shape.
 *
 * Closure-semantics note (deliberate, matches the original): handlers
 * installed on a PeerManager read the LIVE mirror (getMessages → messagesRef)
 * so they never see a stale first-render list, while the UI-facing actions
 * read the CURRENT render's messages (getRenderMessages) exactly as the
 * original closures did.
 */

import { startTransition, useCallback, useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { SessionState, ChatMessage } from '../../types';
import { CHUNK_SIZE, MAX_TEXT_BYTES, TransferCancelledError, TransferInterruptedError, hasSendProgress, chunkCountForSize, clearTransferState, type TransferCancelReason } from '../transferShared';
import type { PeerManager } from '../webrtc';
import { diag } from '../diag';
import { logError } from '../logRedaction';
import { speedTrackerFor, dropSpeedTracker } from '../speedEngine';
import { beginTransferRecord, finishTransferRecord } from '../transferMetrics';
import { productEvent } from '../telemetry';
import { noteCompletedItem } from '../completedItems';
import { saveSendable, getSendable, deleteSendable, saveTransferState, deleteTransferState, saveReceivedFile, getReceivedFile, deleteReceivedFile, enqueueMessageOutbox, listMessageOutbox, writeMessageOutboxState, deleteMessageOutbox, sweepExpiredMessageOutbox, deleteMessageOutboxRoom, advanceMessageOutboxBase, rememberMessageInbox, getMessageInboxCursor, advanceMessageInboxCursor, sweepExpiredMessageInbox, deleteMessageInboxRoom } from '../transferStoreLazy';
import { sanitizeFilename, sanitizeDeviceName } from '../utils';

const persistBytesLostMsg = 'Could not persist the file bytes — a refresh will lose resume for this send';

import { recordTransferBytes } from '../pairing';
import { normalizePastedText } from '../textFidelity';
import { sha256Hex } from './fileIntegrity';
import { ReceivedFileIntegrity } from './receivedFileIntegrity';
import { createTrackedObjectUrl, revokeTrackedObjectUrl } from '../objectUrlBlobs';
// Multi-device fan-out: one logical share → N independent per-recipient
// transfers, scheduled through a bounded bulk-lane scheduler so a big send
// never opens dozens of encryption pipelines at once (and text keeps its
// own fast lane).
import { TransferScheduler } from '../transferScheduler';
import { roomRoster as defaultRoster, type RoomRoster } from '../roomRoster';
import { withRecipientReceipt, withRecipientState } from '../recipientState';
import { messagePeerIds } from '../roomTabs';
import type { RecipientTransfer } from '../../types';
import { HOP_OFFER_EVENT, setRoomHopSender } from '../hop/flag';
/** Partial patch shape for one recipient's state row. */
type RecipientTransferPatch = RecipientTransfer;

export interface MessageEngineDeps {
  roster?: RoomRoster;
  getRoomId: () => string | null;
  setSession: Dispatch<SetStateAction<SessionState>>;
  /** Live mirror of session.messages (fresh at all times). */
  getMessages: () => ChatMessage[];
  /** The current render's messages (closure-equivalent for UI actions). */
  getRenderMessages: () => ChatMessage[];
  getPeer: () => PeerManager | null;
  /** Seen confirmation gated on page visibility (session/seenReceipts.ts). */
  sendSeenWhenVisible: (send: () => void, messageId?: string) => void;
  /** Multi-device: recipients for the next send (participant ids), and a
   *  per-participant link resolver. Absent/empty in the classic 1-to-1
   *  flow, which keeps its exact existing behavior. */
  getRecipients?: () => string[];
  ensureLink?: (participantId: string) => Promise<boolean>;
  /** Stay Connected promise state of the current room — the mailbox lane
   *  for offline members exists only while the promise does. */
  getStayConnected?: () => boolean;
  /** Build the per-recipient link WITHOUT opening it — the lane to a member
   *  whose screen is dark. Relay frames written into it are stored by the
   *  worker and handed over when the member returns; an offer cycle would
   *  be signaling into nobody. */
  ensureLane?: (participantId: string) => Promise<boolean>;
}

/** Apply one reaction delta to a message's tally. `mine` is our own state
 *  (toggled locally, never accepted from the wire); `delta` moves the count
 *  of OTHER devices — the two are independent so a room where both sides
 *  tapped the same emoji shows 1 + 1 rather than collapsing into one.
 *  A tally that reaches zero/off is deleted, so the row only exists while
 *  somebody means it. */
const applyReaction = (
  reactions: ChatMessage['reactions'],
  emoji: string,
  patch: { mine?: boolean; delta?: number }
): ChatMessage['reactions'] => {
  const next: NonNullable<ChatMessage['reactions']> = { ...(reactions ?? {}) };
  const entry = next[emoji] ?? { count: 0, mine: false };
  const count = Math.max(0, entry.count + (patch.delta ?? 0));
  const mine = patch.mine ?? entry.mine;
  if (count === 0 && !mine) delete next[emoji];
  else next[emoji] = { count, mine };
  return Object.keys(next).length ? next : undefined;
};

const TYPING_TTL_MS = 6000;
/** First proof timeout is short because a dead-but-open SCTP pipe accepts
 *  bytes immediately and says nothing. Later retries back off; the durable
 *  row — never this timer — is the guarantee. */
const TEXT_ACK_FIRST_TIMEOUT_MS = 2200;
const TEXT_ACK_SECOND_TIMEOUT_MS = 8000;
const TEXT_ACK_SLOW_TIMEOUT_MS = 30000;
/** Out-of-order text is bounded memory. A hole is repaired by resync, not by
 *  silently releasing newer messages ahead of their sender order. */
const RELIABLE_REORDER_CAP = 64;
/** Room history persists through a 300ms debounce in SessionContext. The
 *  receipt delay is intentionally several times that horizon; heavy event-loop
 *  delay affects both timers, but this ordering strongly favors retransmission
 *  over retiring the sender's durable copy too early. */
const RELIABLE_ACCEPTANCE_ACK_DELAY_MS = 1_200;

interface ReliableTextMeta {
  seq: number;
  baseSeq: number;
  from?: string;
}


export interface MessageEngine {
  updateMessageAttachment(messageId: string, updates: Partial<NonNullable<ChatMessage['attachment']>>): void;
  /** Retry ONE failed recipient of a multi-recipient message (never resends
   *  to recipients that already succeeded). */
  retryRecipient(messageId: string, recipientId: string): Promise<void>;
  /** Cancel ONE recipient's leg (others keep moving). */
  cancelRecipient(messageId: string, recipientId: string): void;
  /** Toggle THIS device's reaction under one message — ours to send, theirs
   *  to receive — and tell every live link in the room. Tapping the same
   *  emoji again removes it. */
  reactToMessage(messageId: string, emoji: string): void;
  /** Edit one of this device's own messages in place — the new text reaches
   *  every device holding the message, with the honest edited marker. */
  editMessage(messageId: string, text: string): void;
  /** Send the ephemeral typing frame to every live link (OD-4). */
  sendTyping(state: 'start' | 'stop'): void;
  /** Hear the peer's typing frames. Returns an unsubscribe function. */
  onTyping(listener: (state: 'start' | 'stop') => void): () => void;
  /** Remove ONE message from THIS device's thread. Nothing is recalled from
   *  the other device — the protocol has no recall, so the menu says exactly
   *  that instead of implying the message disappears for everyone. */
  deleteLocalMessage(messageId: string): void;
  /** Assign the message/transfer callbacks onto a PeerManager. */
  wirePeerHandlers(pm: PeerManager): void;
  /** Channel-open consequences: resume interrupted transfers, then honest
   *  late DELIVERED receipts + resend requests for lost bytes. */
  handleChannelOpen(pm: PeerManager): void;
  /** Agent push API ingestion (text + chunked file reassembly). */
  handlePushMessage(payload: unknown): void;
  sendMessage(text: string, attachment?: ChatMessage['attachment'], file?: File, batchIndex?: number, onQueued?: () => void, replyTo?: { id: string; preview: string }): Promise<void>;
  retryText(messageId: string): Promise<void>;
  retryTransfer(messageId: string): Promise<void>;
  cancelTransfer(messageId: string): void;
  pauseTransfer(messageId: string, recipientId?: string): void;
  resumeTransferById(messageId: string, recipientId?: string): void;
  transferSpeedFor(transferId: string): { bytesPerSec: number; etaSec: number | null } | null;
  /** Clear all per-session runtime maps (reset path). */
  clearRuntimeState(): void;
  /** Flush durable text outbox lanes immediately after network or signaling recovery. */
  flushPendingOutbox(): void;
  /** Bind the room's PeerConnectionManager (multi-device fan-out routing).
   *  Pass null on room teardown to restore pure classic routing. */
  setPcm(pcm: { get(participantId: string): PeerManager | null } | null): void;
}
export function useMessageEngine(deps: MessageEngineDeps): MessageEngine {
  const roomRoster = deps.roster ?? defaultRoster;
  const { setSession, getMessages, getRenderMessages, getPeer, sendSeenWhenVisible } = deps;
  const getRecipients = deps.getRecipients ?? (() => []);
  const ensureLink = deps.ensureLink ?? (async () => false);
  /** Multi-device room manager accessor — resolved lazily so the engine can
   *  route per-recipient legs to their own PeerManager links. MUST be a ref,
   *  not a render-scoped `let`: a plain variable is re-created (null) on
   *  every render, silently discarding the provider's setPcm assignment and
   *  falling every fan-out leg back onto the classic single peer — recipient
   *  2+ then never receives anything while the sender's strip claims
   *  success. Null in the classic flow. */
  const getPcmRef = useRef<{ get(participantId: string): PeerManager | null } | null>(null);
  /** Assigns the room's manager (see the note above). Writes the REF — the
   *  assignment survives every render. */
  const setPcm = (pcm: { get(participantId: string): PeerManager | null } | null) => { getPcmRef.current = pcm; };
  /** The fan-out scheduler lives per engine instance; a lane budget of 3
   *  bulk jobs matches the page's global send-slot budget. CONTROL jobs
   *  (text) are unbounded by design. */
  const schedulerRef = useRef(new TransferScheduler(3));

  // Last-published progress per transfer, for throttling onFileProgress.
  const progressRef = useRef<Map<string, number>>(new Map());
  const progressPublishedAtRef = useRef<Map<string, number>>(new Map());
  /** Rolling speed readings per transfer, consumed by MessageCard rows. */
  const lastSpeedReadings = useRef<Map<string, { bytesPerSec: number; etaSec: number | null; progressAt: number }>>(new Map());
  const CHUNK_BYTES = CHUNK_SIZE;
  const SPEED_IDLE_MS = 3000;
  // In-memory File references for failed transfers, so "Retry" can resend
  // the actual bytes. Files aren't serializable (JSON.stringify drops them),
  // so they can't live on the message; this map is keyed by message id and
  // cleared when the session resets.
  const pendingFilesRef = useRef<Map<string, File>>(new Map());
  // Control frames can overtake metadata on the separate channels. Keep the
  // whole user-visible truth, not just the coarse status: a late metadata
  // merge must still say whose answer is awaited, why consent ended, or that
  // the file in fact already completed.
  const fileOfferStates = useRef(new Map<string, { status: 'waiting' | 'receiving' | 'cancelled' | 'complete'; waitingReason?: 'answer' | 'queue'; note?: 'offer-expired' | 'offer-declined'; blob?: Blob; completedAt?: number }>());
  const sourceFor = async (message: ChatMessage) => pendingFilesRef.current.get(message.id)
    ?? (message.attachment ? await getSendable(message.attachment.id) : null);
  // Bytes recovered from the verified-receive store are Blobs: the store
  // keeps bytes/checksum/type, while the filename lives in the message
  // metadata. A resend still owes the peer a real file offer — including the
  // name — so re-wrap those bytes instead of offering `undefined` and having
  // the receiver correctly reject the malformed consent frame.
  const fileForResend = (source: Blob, message: ChatMessage): File => {
    if (source instanceof File && source.name) return source;
    return new File([source], message.attachment?.name || 'file', {
      type: source.type || message.attachment?.mimeType || 'application/octet-stream',
      lastModified: message.timestamp,
    });
  };
  const cancelledRecipients = useRef(new Set<string>());
  const activeRecipientOps = useRef(new Set<string>());
  // Synchronous received-id ledger. The mirror above only updates on RENDER,
  // so two deliveries of the same message inside one batch (the classic case:
  // the data channel opens mid-transfer and BOTH it and the relay fallback
  // deliver the same payload) both pass a `messagesRef`-based check and append
  // twice — duplicate bubbles and duplicate React keys. A Set updated in the
  // handler itself is immune to batching. Keep the retry revision too: an
  // older attempt's metadata must not undo a newer attempt or its cancel.
  const receivedIdsRef = useRef<Map<string, number>>(new Map());
  // In-flight agent-push file chunks, keyed by push message id. The server
  // delivers files as ~45KB base64 chunks (to fit WS frame caps on both
  // transports); this buffer reassembles them before the bubble appears.
  const pushBuffersRef = useRef<Map<string, { name: string; mimeType: string; size: number; chunkCount: number; timestamp: number; chunks: string[]; filled: number }>>(new Map());
  /** One-shot latch for resume-floor persistence failures: the floor is
   *  rewritten every progress percent, so an unlatched warning would flood
   *  the log when IndexedDB is systematically unavailable. */
  const resumeFloorLossLatched = useRef(false);
  const runtimeGeneration = useRef(0);
  /** Reliable text runtime. Lanes are per recipient so one slow device cannot
   *  reorder or starve another; rows themselves are durable in IndexedDB. */
  const outboxLanes = useRef(new Set<string>());
  const outboxActiveSends = useRef(new Set<string>());
  /** Rows already handed to a dormant Stay Connected mailbox lane. The worker
   *  holds those frames durably — handing them again before the member returns
   *  would only photocopy duplicates into the worker's capped mailbox. Cleared
   *  when the row retires; memory-only by design, so a reload re-hands once,
   *  which durable id dedupe absorbs. */
  const outboxMailboxedKeys = { current: new Set<string>() };
  const outboxTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Receipts for newly accepted reliable text are deliberately delayed past
   *  the room-history persistence debounce. ACKing earlier would let the
   *  sender retire its only durable copy before the receiver's visible copy
   *  was itself reload-safe. */
  const acceptanceReceiptTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const incomingReliable = useRef(new Map<string, { next: number; buffered: Map<number, { parsed: ChatMessage & Record<string, unknown>; meta: ReliableTextMeta }> }>());
  const incomingReliableChains = useRef(new Map<string, Promise<void>>());

  /* ==================== PEER-TO-PEER HISTORY SYNC ====================
   * Rooms deliberately store no history server-side, so the only place a
   * room's past exists is the browsers that lived it. When a link comes up
   * and both sides negotiate `history-sync-v1`, each side that holds history
   * OFFERS it; the joiner auto-accepts (joining a room is itself consent to
   * receive the room's content — nothing new leaves the room, everything is
   * encrypted exactly like live traffic, and the offer/accept frames keep
   * the protocol's explicit consent vocabulary at the negotiation layer).
   *
   * Correctness invariants:
   *  - Merge is idempotent by stable message id: exactly-once even when a
   *    sync is interrupted and re-offered, or several devices offer at once.
   *  - Resume is delta-based: the accept frame carries the ids the joiner
   *    already holds (haveIds), so a re-offer after interruption streams
   *    only what is missing — never a restart, never duplicates.
   *  - Completeness is honest: the final batch carries the exact count the
   *    sender streamed; a shortfall surfaces 'failed', not silent gaps.
   *  - Sync never blocks live traffic: batches are small, paced, and yield
   *    whenever the reliable-text outbox for this recipient is non-empty.
   *  - Scope: text/link messages sync fully; file attachments sync as
   *    metadata bubbles whose bytes are fetched lazily (existing honest
   *    restoring → resend_request path), never re-transferred in bulk. */
  const HISTORY_SYNC_CAP = 100;              // mirrors the localStorage persistence cap — sync never exceeds what a reload would keep
  const HISTORY_SYNC_BATCH_BYTES = 24 * 1024; // serialized cap per batch → one encrypted envelope on channel AND relay, live frames interleave
  const HISTORY_SYNC_BATCH_MAX_MESSAGES = 24;
  const HISTORY_SYNC_PACE_MS = 120;
  const HISTORY_SYNC_LIVE_WAIT_MS = 400;
  /** Capability intersection per link (set when the peer's hello arrives). */
  const historyCaps = useRef(new WeakMap<PeerManager, boolean>());
  /** Outgoing sync state per link. Re-offers are deliberate, not exceptional:
   *  a channel that flapped mid-stream renegotiates onto the SAME PeerManager
   *  object, so correctness cannot depend on fresh objects — every channel
   *  open re-offers unless a stream is provably live, and the accept frame's
   *  haveIds makes the re-offer convergent instead of duplicative. */
  const outgoingSyncs = useRef(new WeakMap<PeerManager, { syncId: string; state: 'offered' | 'streaming' | 'done' | 'declined'; generation: number; roomId: string; offeredAt: number; loopActive: boolean }>());
  const incomingSyncs = useRef(new WeakMap<PeerManager, { syncId: string; merged: number; roomId: string; stallTimer?: ReturnType<typeof setTimeout> }>());
  /** Channel-open generation per link. A flap mid-stream means frames may
   *  have died in the dead window even though the stream loop itself kept
   *  pacing — the end-of-stream re-offer converges the delta honestly. */
  const channelOpenCounts = useRef(new WeakMap<PeerManager, number>());

  /* ==================== EXPLICIT BYTE RETRIEVAL ====================
   * Metadata-only bubbles (history-sync placeholders and reload restores)
   * fetch their bytes through the same resend_request machinery — but only
   * ever on an explicit user action. One tap = one attempt that walks an
   * ordered candidate list: the original author first, then every other
   * live room peer, because any history-holding peer can serve — not just
   * the author. A candidate is skipped only on PROOF it cannot serve: its
   * explicit resend_unavailable answer, or a send that never left this
   * device. A silent candidate is never followed by another ask — it may
   * still be alive and about to serve, and two concurrent serves of one
   * transfer id would double the bytes on the wire — so a no-answer wait
   * ends the attempt honestly instead of compounding it. Terminal states:
   *   - every connected peer definitively declined → resend-unavailable
   *   - nobody could be asked at all               → resend-unreachable
   *   - asked, silence                           → resend-no-answer
   * Bytes arriving at any point hand the bubble to the ordinary transfer
   * machinery and this state becomes irrelevant: the answer-wait timer
   * re-checks the live status before doing anything. */
  /** Generous upper bound for a metadata/offer round trip even on a relayed,
   *  degraded link — the serving peer writes the first frame before any of
   *  its byte-queue waiting, so a longer silence means the answer is not
   *  coming, not that it is slow. */
  const RETRIEVE_ANSWER_WAIT_MS = 20_000;
  /** The tap IS the consent, so the serve's consent prompt is answered
   *  automatically — scoped to the exact transfer id, consumed on first
   *  use, and expired on a short leash: an offer arriving a minute later
   *  is no longer obviously the serve the user asked for, and earns its
   *  own prompt. Checksum verification still pins the bytes either way. */
  const RETRIEVE_CONSENT_TTL_MS = 60_000;
  interface PendingRetrieve {
    roomId: string;
    generation: number;
    timer: ReturnType<typeof setTimeout> | null;
    /** Stays true while every skipped candidate answered with a definitive
     *  negative — the only chain of evidence that justifies "no longer
     *  available" over "couldn't reach". A send-failure never claims that. */
    negativesOnly: boolean;
    /** Peers already asked inside THIS chain. Send-failures land here (not
     *  in the negative set — a dead write proves nothing about the bytes)
     *  so the chain always makes progress and terminates. */
    skips: Set<PeerManager>;
  }
  const pendingRetrieves = useRef(new Map<string, PendingRetrieve>());
  /** Peers that answered resend_unavailable for one message — remembered
   *  for the page life so re-taps never re-ask a definitive no. */
  const retrieveNegativePeers = useRef(new Map<string, Set<PeerManager>>());
  /** transfer id → consent expiry (ms epoch) for auto-answering the serve's
   *  file offer — see the consent note above. */

  /** Ordered peers worth asking for one message's bytes: the author's link
   *  first (it is the most likely byte-holder), then every other rostered
   *  link, with the classic single peer as the catch-all. Dedupe is by
   *  resolved PeerManager — in a classic room every id resolves to the same
   *  one link. */
  const resolveRetrievePeers = (msg: ChatMessage): PeerManager[] => {
    const ordered: PeerManager[] = [];
    const seen = new Set<PeerManager>();
    const consider = (pm: PeerManager | null) => {
      if (pm && !pm.isDestroyed() && !seen.has(pm)) { seen.add(pm); ordered.push(pm); }
    };
    if (msg.sender === 'partner' && msg.senderParticipantId) consider(getPeerForRecipient(msg.senderParticipantId));
    for (const e of roomRoster.otherEntries()) consider(getPeerForRecipient(e.id));
    consider(getPeer());
    return ordered;
  };

  const endRetrieve = (messageId: string) => {
    const pending = pendingRetrieves.current.get(messageId);
    if (pending?.timer) clearTimeout(pending.timer);
    pendingRetrieves.current.delete(messageId);
  };

  const failRetrieve = (messageId: string, note: 'resend-unavailable' | 'resend-unreachable' | 'resend-no-answer') => {
    endRetrieve(messageId);
    updateMessageAttachment(messageId, { status: 'failed', note, progress: 0 });
  };

  /** Ask the next untried candidate in the chain. Re-entry replaces the
   *  attempt state: the caller is always the user's tap, a definitive
   *  negative answer, or a provably undelivered write — never a parallel
   *  second ask, so the wire can never carry two serves of one transfer. */
  const askNextRetrieveCandidate = async (messageId: string, negativesOnly: boolean, skips: Set<PeerManager> = new Set()): Promise<void> => {
    const generation = runtimeGeneration.current;
    const roomId = deps.getRoomId();
    const msg = getMessages().find(m => m.id === messageId);
    if (!msg?.attachment || !roomId) { endRetrieve(messageId); return; }
    const negatives = retrieveNegativePeers.current.get(messageId);
    const candidates = resolveRetrievePeers(msg);
    const untried = candidates.filter(pm => !negatives?.has(pm) && !skips.has(pm));
    if (!untried.length) {
      // Nobody left to ask. "No longer available" is claimed only when the
      // chain is pure definitive negatives — anything else only proves the
      // bytes could not be reached this time.
      const allProvenNegative = negativesOnly && !!negatives && candidates.length > 0 && candidates.every(pm => negatives.has(pm));
      failRetrieve(messageId, allProvenNegative ? 'resend-unavailable' : 'resend-unreachable');
      return;
    }
    const pm = untried[0];
    skips.add(pm);
    const pending: PendingRetrieve = { roomId, generation, timer: null, negativesOnly, skips };
    pendingRetrieves.current.set(messageId, pending);
    updateMessageAttachment(messageId, { status: 'requesting', note: undefined });
    let via: 'dc' | 'relay' | 'none' = 'none';
    try { via = await pm.send(JSON.stringify({ kind: 'resend_request', id: messageId })); } catch { via = 'none'; }
    if (pendingRetrieves.current.get(messageId) !== pending) return; // superseded or ended while the write was in flight
    if (runtimeGeneration.current !== generation || deps.getRoomId() !== roomId) return;
    if (via === 'none') {
      // The frame provably never left this device — asking the next peer
      // cannot duplicate anything. Not a byte verdict, so the chain loses
      // its negativesOnly proof even if every other answer was a no.
      void askNextRetrieveCandidate(messageId, false, skips);
      return;
    }
    pending.timer = setTimeout(() => {
      if (pendingRetrieves.current.get(messageId) !== pending) return;
      if (runtimeGeneration.current !== generation || deps.getRoomId() !== roomId) return;
      const st = getMessages().find(m => m.id === messageId)?.attachment?.status;
      // Anything past the pre-byte states means an answer DID arrive (the
      // offer's 'waiting', live 'receiving', completion, a wire failure) —
      // the transfer machinery owns the story from there.
      if (st !== 'requesting' && st !== 'restoring') { endRetrieve(messageId); return; }
      failRetrieve(messageId, 'resend-no-answer');
    }, RETRIEVE_ANSWER_WAIT_MS);
  };

  /** The peer says it cannot serve this file. Definitive for THAT peer —
   *  never a verdict on the room — so the chain advances to the next
   *  candidate. Only when the chain runs out of untried peers does the
   *  bubble fail, with the honesty the evidence supports. */
  const handleResendUnavailable = (messageId: string, pm: PeerManager) => {
    const pending = pendingRetrieves.current.get(messageId);
    if (!pending) {
      // No user-initiated retrieve in flight: this answers an automatic
      // restore re-request — the long-standing honest terminal failure.
      updateMessageAttachment(messageId, { status: 'failed', note: 'resend-unavailable' });
      return;
    }
    endRetrieve(messageId);
    let neg = retrieveNegativePeers.current.get(messageId);
    if (!neg) { neg = new Set(); retrieveNegativePeers.current.set(messageId, neg); }
    neg.add(pm);
    // A negative answer keeps the chain's purity whatever it was: the
    // skipped peer is proof-shaped, unlike a dead write.
    void askNextRetrieveCandidate(messageId, pending.negativesOnly, pending.skips);
  };

  const receivedIntegrityRef = useRef(new ReceivedFileIntegrity(
    (message, checksum) => updateMessageAttachment(message.id, { checksum }),
    async (message, expected, actual, blob) => {
      const ok = actual === expected;
      const roomId = deps.getRoomId();
      const generation = runtimeGeneration.current;
      if (ok && roomId) {
        const stored = await saveReceivedFile(roomId, message.attachment!.id, expected, blob,
          () => deps.getRoomId() === roomId && runtimeGeneration.current === generation && getMessages().some(m => m.id === message.id));
        // A false return means the verified bytes did NOT become durable:
        // after a reload this file card hits the restoring/resend path
        // instead of instant local recovery. The transfer itself is fine —
        // but the durability loss must be observable, not silent. Only
        // while the context is still current: a false caused by the
        // staleness abort (room switched, message deleted) is a deliberate
        // drop, never a durability failure.
        if (!stored && deps.getRoomId() === roomId && runtimeGeneration.current === generation && getMessages().some(m => m.id === message.id)) {
          diag('transfer.received_unpersisted', false, message.attachment!.id.slice(0, 8));
          logError('Could not persist received file bytes — a reload will need a re-send', message.attachment!.id);
        }
      }
      if (!ok && roomId) await deleteReceivedFile(roomId, message.attachment!.id);
      if (deps.getRoomId() !== roomId || runtimeGeneration.current !== generation) return;
      diag('transfer.checksum', ok, ok ? 'verified' : `mismatch expected ${expected.slice(0, 12)}… got ${actual.slice(0, 12)}…`);
      if (!ok) finishTransferRecord(message.attachment!.id, 'received', 0, 'checksum-mismatch', { name: message.attachment?.name, kind: 'file', verified: false });
      updateMessageAttachment(message.id, ok
        ? { verified: true }
        : { status: 'failed', note: 'checksum-mismatch', progress: 1, verified: false });
    },
  ));

  const localRestores = useRef(new Map<string, Promise<boolean>>());
  const restoreReceivedMessages = async (): Promise<Set<string>> => {
    const roomId = deps.getRoomId();
    const generation = runtimeGeneration.current;
    const restored = new Set<string>();
    if (!roomId) return restored;
    await Promise.all(getMessages().map(async m => {
      const a = m.attachment;
      if (m.sender !== 'partner' || !a || a.url || a.status === 'cancelled' || a.note === 'checksum-mismatch') return;
      const key = `${roomId}/${a.id}`;
      let pending = localRestores.current.get(key);
      if (!pending) {
        pending = getReceivedFile(roomId, a.id, a.checksum, a.size).then(blob => {
          if (!blob || deps.getRoomId() !== roomId || runtimeGeneration.current !== generation || localRestores.current.get(key) !== pending || !getMessages().some(item => item.id === m.id)) return false;
          const url = createTrackedObjectUrl(blob);
          updateMessageAttachment(m.id, { status: 'complete', progress: 1, verified: true, url, note: undefined });
          return true;
        });
        localRestores.current.set(key, pending);
      }
      if (await pending) restored.add(m.id);
    }));
    return restored;
  };
  const roomId = deps.getRoomId();
  const messages = getRenderMessages();
  useEffect(() => { void restoreReceivedMessages(); }, [roomId, messages]);

  const updateMessageAttachment = (messageId: string, updates: Partial<NonNullable<ChatMessage['attachment']>>) => {
    setSession(s => {
      return {
        ...s,
        messages: s.messages.map(m => {
          if (m.id === messageId && m.attachment) {
            return {
              ...m,
              attachment: { ...m.attachment, ...updates }
            };
          }
          return m;
        })
      };
    });
  };

  const markTransferInterrupted = (messageId: string) => {
    setSession(s => ({
      ...s,
      messages: s.messages.map(m => {
        if (m.id !== messageId || !m.attachment || ['cancelled', 'complete', 'paused'].includes(m.attachment.status ?? '')) return m;
        if (getPeer()?.isSendLoopActive(m.attachment.id)) return m;
        return { ...m, attachment: { ...m.attachment, status: 'interrupted' } };
      }),
    }));
  };

  const handlePushMessage = (payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const id = (payload as any).id;
    if (typeof id !== 'string' || !id) return;
    if (getMessages().some(m => m.id === id)) return; // dedupe

    if ((payload as any).kind === 'text') {
      const msg: ChatMessage = {
        id,
        sender: 'partner',
        source: 'push',
        text: String((payload as any).text ?? ''),
        timestamp: typeof (payload as any).timestamp === 'number' ? (payload as any).timestamp : Date.now(),
      };
      setSession(s => ({ ...s, messages: [...s.messages, msg] }));
      return;
    }

    if ((payload as any).kind === 'file') {
      const chunkIndex = (payload as any).chunkIndex;
      const chunkCount = (payload as any).chunkCount;
      const dataBase64 = (payload as any).dataBase64;
      if (typeof chunkIndex !== 'number' || typeof chunkCount !== 'number' || typeof dataBase64 !== 'string') return;

      let buf = pushBuffersRef.current.get(id);
      if (!buf) {
        buf = {
          name: sanitizeFilename(String((payload as any).name ?? 'file')),
          mimeType: String((payload as any).mimeType ?? 'application/octet-stream'),
          size: typeof (payload as any).size === 'number' ? (payload as any).size : 0,
          chunkCount,
          timestamp: typeof (payload as any).timestamp === 'number' ? (payload as any).timestamp : Date.now(),
          chunks: new Array(chunkCount),
          filled: 0,
        };
        pushBuffersRef.current.set(id, buf);
      }
      if (!buf.chunks[chunkIndex]) {
        buf.chunks[chunkIndex] = dataBase64;
        buf.filled++;
      }
      if (buf.filled >= buf.chunkCount) {
        pushBuffersRef.current.delete(id);
        const mime = buf.mimeType.toLowerCase();
        const type: NonNullable<ChatMessage['attachment']>['type'] = mime.startsWith('image/')
          ? 'image'
          : mime.startsWith('video/')
            ? 'video'
            : mime.startsWith('audio/')
              ? 'audio'
              : 'file';
        try {
          const binary = atob(buf.chunks.join(''));
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: buf.mimeType });
          const url = createTrackedObjectUrl(blob);
          const msg: ChatMessage = {
            id,
            sender: 'partner',
            source: 'push',
            text: '',
            timestamp: buf.timestamp,
            attachment: {
              id,
              type,
              name: buf.name,
              size: buf.size,
              mimeType: buf.mimeType,
              url,
              status: 'complete',
              progress: 1,
            },
          };
          setSession(s => ({ ...s, messages: [...s.messages, msg] }));
        } catch (e) {
          // Undecodable chunk data. The push was ACCEPTED and its chunks
          // consumed — dropping it silently reads as nothing-ever-arrived.
          // Surface the failure in the same place a successful file would
          // have appeared: a message row carrying the failed attachment.
          diag('push.assembly_failed', false, `${buf.name} — ${String((e as Error)?.message ?? e).slice(0, 80)}`);
          logError('Push file assembly failed', e);
          const msg: ChatMessage = {
            id,
            sender: 'partner',
            source: 'push',
            text: '',
            timestamp: buf.timestamp,
            attachment: {
              id,
              type,
              name: buf.name,
              size: buf.size,
              mimeType: buf.mimeType,
              status: 'failed',
              progress: 0,
            },
          };
          setSession(s => ({ ...s, messages: [...s.messages, msg] }));
        }
      }
      return;
    }
  };

  /** The exportable history mirror: exactly what the persistence layer
   *  would keep across a reload (newest N). Honest truncation — older
   *  messages beyond the cap are not offered, matching what the source
   *  device itself would retain. */
  const exportableHistory = (): ChatMessage[] => getMessages().slice(-HISTORY_SYNC_CAP);

  /** Role-independent wire copy of one stored message. Authorship travels
   *  explicitly as `authorPid` because 'me'/'partner' are relative to the
   *  device that wrote the history — the receiver recomputes roles against
   *  its own participant id. Ephemeral runtime fields (blob urls, fan-out
   *  bookkeeping, the synced marker itself) never cross the wire; receipt
   *  state (delivered/seen/delivery) does, because it is the honest truth
   *  of the original copy, not a claim about this sync. */
  const historyWireCopy = (m: ChatMessage, selfPid: string | null): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      id: m.id,
      text: m.text,
      timestamp: m.timestamp,
      authorPid: m.sender === 'me' ? (selfPid ?? undefined) : m.senderParticipantId,
    };
    if (m.senderDeviceName) out.senderDeviceName = m.senderDeviceName;
    if (m.source === 'push') out.source = 'push';
    if (m.delivery === 'failed') out.delivery = 'failed';
    if (m.delivered) out.delivered = true;
    if (m.seen) out.seen = true;
    if (m.reactions) out.reactions = m.reactions;
    if (m.editedAt) out.editedAt = m.editedAt;
    if (m.replyToId && m.replyToPreview) { out.replyToId = m.replyToId; out.replyToPreview = m.replyToPreview; }
    const a = m.attachment;
    if (a) {
      out.attachment = {
        id: a.id, type: a.type, name: a.name, size: a.size, mimeType: a.mimeType,
        status: a.status, progress: a.progress,
        ...(a.checksum ? { checksum: a.checksum } : {}),
        ...(a.note ? { note: a.note } : {}),
      };
    }
    return out;
  };

  /** Offer this device's history to a capable link. Called when the peer's
   *  hello arrives and on every channel open: re-offers are convergent by
   *  construction (the accept frame's haveIds covers everything the peer
   *  already merged, so a redundant offer completes at zero cost), which is
   *  what makes interruption resume possible at all. Legacy peers never see
   *  an offer: the capability gate is the backward-compatibility boundary. */
  const maybeOfferHistorySync = (pm: PeerManager) => {
    const roomId = deps.getRoomId();
    if (!roomId || pm.isDestroyed()) return;
    if (historyCaps.current.get(pm) !== true) return;
    const existing = outgoingSyncs.current.get(pm);
    if (existing) {
      // A live stream must never be doubled. Everything else re-offers: a
      // completed or interrupted stream converges at near-zero cost (the
      // peer's haveIds covers what it already merged), an unanswered offer
      // older than 15 s was almost certainly a casualty, and a decline is
      // the one answer that must be respected for the life of this link.
      if (existing.state === 'declined') return;
      if (existing.state === 'offered' && Date.now() - existing.offeredAt < 15_000) return;
      if (existing.state === 'streaming' && existing.loopActive) return;
    }
    const exportable = exportableHistory();
    if (!exportable.length) return;
    const syncId = `hs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    outgoingSyncs.current.set(pm, { syncId, state: 'offered', generation: runtimeGeneration.current, roomId, offeredAt: Date.now(), loopActive: false });
    pm.sendHistorySyncOffer(syncId, exportable.length, exportable[exportable.length - 1].timestamp);
  };

  /** Stream the delta the accept frame asked for: every exportable message
   *  minus the ids the joiner already holds, oldest-first, in small paced
   *  batches. Before every batch the loop yields to live traffic — a
   *  non-empty reliable-text outbox for this recipient means real-time
   *  content is waiting and history must never jump ahead of it. */
  const streamHistorySync = async (pm: PeerManager, syncId: string, haveIds: string[]) => {
    const rec = outgoingSyncs.current.get(pm);
    if (!rec || rec.syncId !== syncId || rec.state !== 'offered') return;
    rec.state = 'streaming';
    rec.loopActive = true;
    const openCountAtStart = channelOpenCounts.current.get(pm) ?? 0;
    const roomId = rec.roomId;
    const generation = rec.generation;
    const recipientId = recipientIdForPeer(pm);
    const selfPid = roomRoster.selfParticipantId;
    const have = new Set(haveIds);
    const queue = exportableHistory()
      .filter(m => !have.has(m.id))
      .map(m => historyWireCopy(m, selfPid));
    const stale = () => pm.isDestroyed()
      || deps.getRoomId() !== roomId
      || runtimeGeneration.current !== generation
      || outgoingSyncs.current.get(pm) !== rec;
    const batches: unknown[][] = [];
    let batch: unknown[] = [];
    let bytes = 2;
    for (const item of queue) {
      const size = JSON.stringify(item).length + 2;
      if (batch.length && (bytes + size > HISTORY_SYNC_BATCH_BYTES || batch.length >= HISTORY_SYNC_BATCH_MAX_MESSAGES)) {
        batches.push(batch);
        batch = [];
        bytes = 2;
      }
      batch.push(item);
      bytes += size;
    }
    if (batch.length) batches.push(batch);
    let seq = 0;
    let sent = 0;
    for (const b of batches) {
      // Live-traffic priority: wait while durable live text is still owed to
      // this recipient. A permanently busy lane simply keeps history
      // waiting, which is the correct priority order.
      for (;;) {
        if (stale()) { rec.loopActive = false; return; }
        let livePending = outboxLanes.current.has(recipientId) || outboxActiveSends.current.size > 0;
        if (!livePending) {
          try { livePending = (await listMessageOutbox(roomId, recipientId)).length > 0; } catch { livePending = false; }
        }
        if (!livePending) break;
        await new Promise(r => setTimeout(r, HISTORY_SYNC_LIVE_WAIT_MS));
      }
      pm.sendHistorySyncBatch(syncId, seq++, false, b);
      sent += b.length;
      await new Promise(r => setTimeout(r, HISTORY_SYNC_PACE_MS));
    }
    if (stale()) { rec.loopActive = false; return; }
    // The completion marker carries the exact streamed count. If any batch
    // died with its link the receiver's count falls short and the sync
    // surfaces 'failed' — partial history is honest, silent gaps are not.
    pm.sendHistorySyncBatch(syncId, seq, true, [], sent);
    rec.state = 'done';
    rec.loopActive = false;
    // If the channel flapped while this stream was pacing, frames may have
    // died in the dead window even though the loop completed — the receiver
    // can only mark the shortfall 'failed'. One fresh offer converges the
    // delta: haveIds covers everything that truly landed, so the re-stream
    // is exactly the missing tail, never a restart.
    if ((channelOpenCounts.current.get(pm) ?? 0) !== openCountAtStart) maybeOfferHistorySync(pm);
  };

  /** Synced attachments are metadata bubbles only: the bytes stay on the
   *  source device until the recipient explicitly acts (the honest lazy
   *  scope). Anything non-terminal becomes 'restoring' — the existing
   *  resend machinery fetches it on demand; terminal states (cancelled,
   *  failed) are informational history and sync as-is. */
  const normalizeSyncedAttachment = (raw: unknown): ChatMessage['attachment'] | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || r.id.length > 80) return undefined;
    if (typeof r.name !== 'string' || typeof r.size !== 'number' || !Number.isSafeInteger(r.size) || r.size < 0) return undefined;
    const type: NonNullable<ChatMessage['attachment']>['type'] = r.type === 'image' || r.type === 'video' || r.type === 'audio' ? r.type : 'file';
    const base = {
      id: r.id,
      type,
      name: sanitizeFilename(r.name || 'file'),
      size: r.size,
      mimeType: typeof r.mimeType === 'string' ? r.mimeType : 'application/octet-stream',
      ...(typeof r.checksum === 'string' && r.checksum.length === 64 ? { checksum: r.checksum } : {}),
    };
    if (r.status === 'cancelled') return { ...base, status: 'cancelled' as const, progress: 0, ...(r.note === 'offer-expired' || r.note === 'offer-declined' ? { note: r.note } : {}) };
    if (r.status === 'failed') {
      const note = r.note === 'resend-unavailable' || r.note === 'resend-unreachable' || r.note === 'resend-no-answer' || r.note === 'checksum-mismatch' || r.note === 'source-unavailable' ? r.note : undefined;
      return { ...base, status: 'failed' as const, progress: 0, ...(note ? { note } : {}) };
    }
    return { ...base, status: 'restoring' as const, progress: 0 };
  };

  /** Deep-validate one wire message and recompute its roles for THIS device.
   *  A message authored by this device's own current participant id renders
   *  as 'me' again (the stay-connected rejoin case); everything else is a
   *  partner message attributed to its original author. Legacy history
   *  without authorship falls back to partner attribution — honest, never
   *  guessed as own. The `synced` marker is assigned HERE, locally: it is
   *  never trusted from the wire. */
  const normalizeSyncedMessage = (raw: unknown, selfPid: string | null): ChatMessage | null => {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || r.id.length > 80) return null;
    if (typeof r.text !== 'string' || new Blob([r.text]).size > MAX_TEXT_BYTES) return null;
    if (typeof r.timestamp !== 'number' || !Number.isFinite(r.timestamp) || r.timestamp <= 0 || r.timestamp > Date.now() + 5 * 60_000) return null;
    const authorPid = typeof r.authorPid === 'string' && r.authorPid.length > 0 && r.authorPid.length <= 80 ? r.authorPid : undefined;
    const mine = !!authorPid && !!selfPid && authorPid === selfPid;
    const msg: ChatMessage = {
      id: r.id,
      text: r.text,
      timestamp: r.timestamp,
      sender: mine ? 'me' : 'partner',
      ...(mine ? {} : { senderParticipantId: authorPid }),
      ...(!mine && typeof r.senderDeviceName === 'string' ? { senderDeviceName: sanitizeDeviceName(r.senderDeviceName) } : {}),
      ...(r.source === 'push' ? { source: 'push' as const } : {}),
      ...(r.delivery === 'failed' ? { delivery: 'failed' as const } : {}),
      ...(r.delivered === true ? { delivered: true } : {}),
      ...(r.seen === true ? { seen: true } : {}),
      // Seen-claim suppression without touching the receipt state of the
      // original: for copies that render as PARTNER messages on this device
      // the local `seen` flag has no display meaning (read receipts are a
      // sender-side surface), so setting it here only prevents the seen
      // catch-up machinery from emitting a fresh claim for a message this
      // device was never addressed. Own-role copies keep the honest wire
      // value untouched.
      ...(mine ? {} : { seen: true }),
      synced: true,
    };
    if (typeof r.editedAt === 'number' && Number.isSafeInteger(r.editedAt) && r.editedAt > 0) msg.editedAt = r.editedAt;
    if (typeof r.replyToId === 'string' && typeof r.replyToPreview === 'string' && r.replyToPreview.length <= 200) {
      msg.replyToId = r.replyToId; msg.replyToPreview = r.replyToPreview;
    }
    if (r.reactions && typeof r.reactions === 'object') {
      // Reaction ownership ('mine') is per-device and meaningless across a
      // sync — fold every reaction into the remote count, honestly.
      const reactions: Record<string, { count: number; mine: boolean }> = {};
      for (const [emoji, val] of Object.entries(r.reactions as Record<string, unknown>)) {
        if (!emoji || emoji.length > 8 || !val || typeof val !== 'object') continue;
        const v = val as { count?: unknown; mine?: unknown };
        const count = (typeof v.count === 'number' && Number.isSafeInteger(v.count) ? v.count : 0) + (v.mine === true ? 1 : 0);
        if (count > 0 && count <= 100) reactions[emoji] = { count, mine: false };
      }
      if (Object.keys(reactions).length) msg.reactions = reactions;
    }
    const attachment = normalizeSyncedAttachment(r.attachment);
    if (attachment) msg.attachment = attachment;
    return msg;
  };

  /** Answer an offer. Acceptance is automatic BY DESIGN: joining a room is
   *  consent to receive the room's content, and nothing here leaves the
   *  room — the frames are encrypted exactly like live traffic and the
   *  server relays ciphertext it cannot read, learning nothing new. The
   *  explicit offer/accept negotiation still exists at the protocol layer:
   *  it carries the resume set (haveIds) and keeps a future user-facing
   *  consent affordance possible without a wire-format change. */
  const handleHistorySyncOffer = (pm: PeerManager, offer: { syncId: string; count: number; newestTs: number }) => {
    const roomId = deps.getRoomId();
    if (!roomId || pm.isDestroyed()) return;
    const existing = incomingSyncs.current.get(pm);
    if (!existing || existing.syncId !== offer.syncId) {
      const rec: { syncId: string; merged: number; roomId: string; stallTimer?: ReturnType<typeof setTimeout> } = { syncId: offer.syncId, merged: 0, roomId };
      // Stall honesty: if the offerer dies after the offer (or its accept
      // frame was the casualty), 'syncing' must not hang forever — the room
      // surfaces the incomplete state and the next link re-offers cleanly.
      rec.stallTimer = setTimeout(() => {
        if (incomingSyncs.current.get(pm) !== rec) return;
        incomingSyncs.current.delete(pm);
        if (rec.merged === 0) {
          setSession(s => s.historySync?.state === 'syncing'
            ? { ...s, historySync: { state: 'failed', received: 0, total: s.historySync.total, updatedAt: Date.now() } }
            : s);
        }
      }, 30_000);
      incomingSyncs.current.set(pm, rec);
      setSession(s => ({ ...s, historySync: { state: 'syncing', received: 0, total: offer.count, updatedAt: Date.now() } }));
    }
    const haveIds = getMessages().map(m => m.id).slice(-2_000);
    pm.sendHistorySyncAccept(offer.syncId, true, haveIds);
  };

  /** Merge one batch into the room. Dedupe is by stable message id against
   *  the live message list — the same ids live traffic uses — so a sync
   *  interrupted mid-stream and resumed, overlapping offers from several
   *  devices, or a race with a live redelivery can never duplicate. Order
   *  is the original timestamp order (stable sort), so the merged room
   *  renders exactly as the source room did. Synced messages never emit
   *  receipts, seen claims, typing state, or notifications. */
  const mergeHistoryBatch = (pm: PeerManager, batch: { syncId: string; seq: number; done: boolean; messages: unknown[]; total?: number }) => {
    const roomId = deps.getRoomId();
    if (!roomId) return;
    let rec = incomingSyncs.current.get(pm);
    if (rec && rec.syncId !== batch.syncId) {
      // A newer stream supersedes: the sender re-offered (flap recovery) and
      // this runtime answered or is simply seeing the fresh batches first.
      if (rec.stallTimer) clearTimeout(rec.stallTimer);
      rec = undefined;
    }
    if (!rec) {
      // Auto-adoption: batches only ever follow an accept, and acceptance is
      // automatic by design — so a batch without local offer state simply
      // means this runtime reloaded mid-sync. Adopting is what makes resume
      // seamless; dedupe by message id keeps it exactly-once.
      rec = { syncId: batch.syncId, merged: 0, roomId };
      rec.stallTimer = setTimeout(() => {
        if (incomingSyncs.current.get(pm) !== rec) return;
        incomingSyncs.current.delete(pm);
        setSession(s => s.historySync?.state === 'syncing'
          ? { ...s, historySync: { state: 'failed', received: rec?.merged ?? 0, total: s.historySync.total, updatedAt: Date.now() } }
          : s);
      }, 30_000);
      incomingSyncs.current.set(pm, rec);
      if (!batch.done) {
        setSession(s => s.historySync?.state === 'syncing' ? s : ({ ...s, historySync: { state: 'syncing', received: 0, total: 0, updatedAt: Date.now() } }));
      }
    }
    if (rec.roomId !== roomId) return;
    const selfPid = roomRoster.selfParticipantId;
    const additions: ChatMessage[] = [];
    for (const raw of batch.messages) {
      const msg = normalizeSyncedMessage(raw, selfPid);
      if (msg) additions.push(msg);
    }
    // Every arriving batch is proof of life: re-arm the stall timer so a
    // slow stream (live-traffic yields, big history) is never declared dead
    // mid-way, while a genuinely silent one still fails honestly.
    if (rec.stallTimer) {
      clearTimeout(rec.stallTimer);
      rec.stallTimer = setTimeout(() => {
        if (incomingSyncs.current.get(pm) !== rec) return;
        incomingSyncs.current.delete(pm);
        setSession(s => s.historySync?.state === 'syncing'
          ? { ...s, historySync: { state: 'failed', received: rec.merged, total: s.historySync.total, updatedAt: Date.now() } }
          : s);
      }, 30_000);
    }
    if (additions.length) {
      // Feed the synchronous received-id ledger too: a live redelivery of
      // one of these ids in the same render batch must dedupe as well.
      for (const a of additions) receivedIdsRef.current.set(a.id, 0);
      setSession(s => {
        const existing = new Set(s.messages.map(m => m.id));
        const fresh = additions.filter(a => !existing.has(a.id));
        if (!fresh.length) return s;
        return { ...s, messages: [...s.messages, ...fresh].sort((x, y) => x.timestamp - y.timestamp) };
      });
      rec.merged += additions.length;
    }
    if (batch.done) {
      const expected = typeof batch.total === 'number' ? batch.total : rec.merged;
      const complete = rec.merged >= expected;
      if (rec.stallTimer) clearTimeout(rec.stallTimer);
      incomingSyncs.current.delete(pm);
      setSession(s => ({
        ...s,
        historySync: { state: complete ? 'complete' : 'failed', received: rec.merged, total: expected, updatedAt: Date.now() },
      }));
    } else if (additions.length) {
      setSession(s => s.historySync?.state === 'syncing'
        ? { ...s, historySync: { ...s.historySync, received: rec.merged, updatedAt: Date.now() } }
        : s);
    }
  };

  const wirePeerHandlers = (pm: PeerManager) => {

    const senderId = () => pm.boundId ?? (roomRoster.otherEntries().length === 1 ? roomRoster.otherEntries()[0].id : undefined);
    const offerStatus = (transferId: string, status: 'waiting' | 'cancelled', reason?: TransferCancelReason, waitingReason?: 'answer' | 'queue') => {
      const outcome = status === 'cancelled'
        ? reason === 'expired' ? 'offer-expired' as const : reason === 'declined' ? 'offer-declined' as const : undefined
        : undefined;
      const waiting = status === 'waiting' ? waitingReason : undefined;
      fileOfferStates.current.set(transferId, { status, waitingReason: waiting, note: outcome });
      setSession(s => ({ ...s, messages: s.messages.map(m => {
        const recipientId = Object.entries(m.attachment?.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
        if (recipientId) return withRecipientState(m, recipientId, { state: status, waitingReason: waiting, error: outcome });
        return m.attachment?.id === transferId ? { ...m, attachment: { ...m.attachment, status, waitingReason: waiting, ...(status === 'cancelled' ? { note: outcome } : {}) } } : m;
      }) }));
    };
    const noteFileMovement = (transferId: string) => {
      // Byte movement is proof, not a consent guess. Remember it even when
      // metadata has not arrived yet, but never resurrect a terminal cancel.
      const prior = fileOfferStates.current.get(transferId);
      if (prior?.status !== 'cancelled' && prior?.status !== 'complete') {
        fileOfferStates.current.set(transferId, { status: 'receiving' });
      }
    };
    pm.onFileOffer = (offer, respond) => {
      // Pairing IS the consent. Every offer that can arrive here comes from
      // a device this one deliberately opened the room with — the code or
      // the QR was the handshake, the way two of your own devices already
      // trust each other. Asking "accept this file?" afterwards re-asks a
      // question that was answered when the room opened, so the answer is
      // yes, immediately, the way Retrieve taps always answered themselves.
      // The consent machinery underneath is untouched: the answer still
      // flows through the same respond() channel, the sender still sees
      // consent arrive as a distinct moment, the checksum verdict still
      // decides whether the arriving bytes are the file, and cancelling an
      // in-flight transfer remains the way to refuse bytes you don't want.
      respond(true);
    };
    pm.onFileOfferEnd = (transferId, accepted, reason) => {
      // Consent is settled, but acceptance is not byte movement. Stay in an
      // honest generic wait until queue_wait/queued_start/first bytes prove
      // which boundary comes next.
      offerStatus(transferId, accepted ? 'waiting' : 'cancelled', reason);
    };
    pm.onFileOfferWait = (transferId) => offerStatus(transferId, 'waiting', undefined, 'answer');
    pm.onFileSendReady = (transferId) => {
      setSession(s => ({ ...s, messages: s.messages.map(m => {
        const recipientId = Object.entries(m.attachment?.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
        if (recipientId) {
          const recipient = m.attachment?.recipients?.find(row => row.recipientId === recipientId);
          return recipient && (recipient.state === 'waiting' || recipient.state === 'pending')
            ? withRecipientState(m, recipientId, { state: 'waiting', waitingReason: 'queue' })
            : m;
        }
        return m.attachment?.id === transferId && (m.attachment.status === 'waiting' || m.attachment.status === 'preparing')
          ? { ...m, attachment: { ...m.attachment, status: 'waiting' as const, waitingReason: 'queue' as const } }
          : m;
      }) }));
    };
    pm.onFileQueueWait = (transferId) => {
      const prior = fileOfferStates.current.get(transferId);
      if (prior?.status === 'waiting') fileOfferStates.current.set(transferId, { ...prior, waitingReason: 'queue' });
      setSession(s => ({ ...s, messages: s.messages.map(m => m.attachment?.id === transferId && m.attachment.status === 'waiting'
        ? { ...m, attachment: { ...m.attachment, waitingReason: 'queue' as const } }
        : m) }));
    };
    const previousHello = pm.onHello;
    pm.onHello = (name, platform) => {
      const id = senderId();
        if (id) {
          roomRoster.setDisplayName(id, sanitizeDeviceName(name), platform);
          roomRoster.setLink(id, 'connected'); // authenticated hello is real proof this participant returned
          // Identity is authoritative only after hello; flushing earlier can
          // fall back to the anonymous classic key in a multi-device room.
          void flushOutboxRecipient(id, pm);
        }
      previousHello?.(name, platform);
    };
    pm.onMessageResync = () => {
      void flushOutboxRecipient(senderId() ?? recipientIdForPeer(pm), pm);
    };
    // History sync: capability-gated (legacy peers never see a frame, and
    // we never offer to them). Chained like onHello because SessionContext
    // installs its own capability hook first.
    const previousCapsHook = pm.onPeerCapabilities;
    pm.onPeerCapabilities = (info) => {
      historyCaps.current.set(pm, info.featureMask.includes('history-sync-v1'));
      previousCapsHook?.(info);
      maybeOfferHistorySync(pm);
    };
    pm.onHistorySyncOffer = (offer) => handleHistorySyncOffer(pm, offer);
    pm.onHistorySyncAccept = (answer) => {
      if (!answer.accepted) {
        const rec = outgoingSyncs.current.get(pm);
        if (rec?.syncId === answer.syncId) rec.state = 'declined';
        return;
      }
      void streamHistorySync(pm, answer.syncId, answer.haveIds);
    };
    pm.onHistorySyncBatch = (batch) => mergeHistoryBatch(pm, batch);
    const receiveTyping = (state: 'start' | 'stop') => {
      const id = senderId();
      const until = state === 'start' ? Date.now() + TYPING_TTL_MS : 0;
      setSession(s => ({ ...s, peerTypingUntil: until, peerTypingById: id ? { ...s.peerTypingById, [id]: until } : s.peerTypingById }));
    };
    pm.onTyping = (state) => {
      receiveTyping(state);
    };
    pm.onHop = (link) => { window.dispatchEvent(new CustomEvent(HOP_OFFER_EVENT, { detail: link })); };
    pm.onMessage = (dataStr) => {
      try {
        const parsed = JSON.parse(dataStr);
        // Control packets: a peer that reloaded asks us to re-send a file it
        // previously received (its bytes died with the page), or tells us it
        // no longer holds the bytes so we can fail honestly instead of waiting.
        if (parsed.kind === 'resend_request') { void handleResendRequest(parsed.id, pm); return; }
        if (parsed.kind === 'resend_unavailable') { handleResendUnavailable(parsed.id, pm); return; }
        // OD-4: typing is a control frame, never content. Nothing is stored or
        // logged; the receiver keeps it only as long as its TTL allows.
        if (parsed.kind === 'typing') {
          if (parsed.state === 'start' || parsed.state === 'stop') {
            receiveTyping(parsed.state);
          }
          return;
        }
        if (parsed.id && parsed.sender) {
          const reliableMeta = reliableMetaOf(parsed);
          if (!parsed.attachment && reliableMeta) {
            acceptReliableText(parsed as ChatMessage & Record<string, unknown>, reliableMeta, pm, senderId() ?? recipientIdForPeer(pm));
            return;
          }
          // New structured format. Dedupe by message id so a retried transfer
          // (metadata re-sent after a failure) doesn't create a duplicate
          // bubble, while still (re)registering the binary expectation.
          const previous = getMessages().find(m => m.id === parsed.id);
          const attempt = Number.isSafeInteger(parsed.attachment?.attempt) && parsed.attachment.attempt >= 0 ? parsed.attachment.attempt : 0;
          const previousAttempt = Math.max(receivedIdsRef.current.get(parsed.id) ?? 0, previous?.attachment?.attempt ?? 0);
          if (attempt < previousAttempt) return;
          const isDuplicate = receivedIdsRef.current.has(parsed.id) || !!previous;
          receivedIdsRef.current.set(parsed.id, attempt);
          if (!isDuplicate) {
            // Metadata itself is not byte movement: even an active sender-side
            // label must arrive as a wait until consent/queued_start/first bytes.
            // Sanitize the sender-provided filename to prevent path traversal,
            // control characters, and other injection vectors.
            const incoming = parsed.attachment && ['sending', 'preparing', 'resuming'].includes(parsed.attachment.status)
              ? { ...parsed, attachment: { ...parsed.attachment, attempt, status: 'waiting', name: sanitizeFilename(parsed.attachment.name || 'file') } }
              : parsed.attachment ? { ...parsed, attachment: { ...parsed.attachment, attempt, name: sanitizeFilename(parsed.attachment.name || 'file') } } : parsed;
            const priorOfferState = incoming.attachment ? fileOfferStates.current.get(incoming.attachment.id) : undefined;
            if (incoming.attachment && priorOfferState) {
              // This bridge exists only until metadata catches up. Consume it so
              // a later checksum retry or explicit resend starts from a clean slate.
              fileOfferStates.current.delete(incoming.attachment.id);
              incoming.attachment.status = priorOfferState.status;
              if (priorOfferState.status === 'complete') {
                const completedBlob = priorOfferState.blob;
                const typedBlob = completedBlob && incoming.attachment.mimeType && completedBlob.type !== incoming.attachment.mimeType
                  ? new Blob([completedBlob], { type: incoming.attachment.mimeType })
                  : completedBlob;
                incoming.attachment.url = typedBlob ? createTrackedObjectUrl(typedBlob) : undefined;
                incoming.attachment.progress = 1;
                incoming.attachment.completedAt = priorOfferState.completedAt;
              } else {
                incoming.attachment.waitingReason = priorOfferState.waitingReason;
                incoming.attachment.note = priorOfferState.note;
              }
            }
            setSession(s => ({
              ...s,
              messages: [...s.messages, { ...incoming, sender: 'partner', senderParticipantId: senderId(), senderDeviceName: pm.remoteDisplayName || roomRoster.get(senderId() ?? '')?.name }]
            }));
            if (!parsed.attachment) noteCompletedItem(parsed.id, true, deps.getRoomId());
          } else if (parsed.attachment) {
            // A re-sent metadata for a message we already have (e.g. the
            // checksum arrives after the sender finished hashing). Merge the
            // new fields into the existing bubble — never duplicate it — and
            // keep our status intact for the SAME attempt. A new explicit
            // retry must restore actionable controls, not keep Cancelled —
            // but it still cannot claim byte movement before consent/bytes.
            // The merge runs INSIDE the updater against current state so a
            // stale snapshot can never clobber a newer one (e.g. completion).
            setSession(s => {
              if (!s.messages.some(m => m.id === parsed.id && m.attachment)) return s;
              return {
                ...s,
                messages: s.messages.map(m => {
                  if (m.id !== parsed.id || !m.attachment) return m;
                  if (attempt < (m.attachment.attempt ?? 0)) return m;
                  // A disk restore becomes a live receive once peer metadata
                  // arrives, including resends that reuse the same attempt.
                  const restarted = m.attachment.status === 'restoring'
                    || m.attachment.status === 'requesting'
                    || parsed.attachment.id !== m.attachment.id
                    || (attempt > (m.attachment.attempt ?? 0) && m.attachment.status !== 'complete');
                  return {
                    ...m,
                    attachment: {
                      ...m.attachment,
                      ...parsed.attachment,
                      ...(restarted ? { url: undefined, verified: undefined, note: undefined, completedAt: undefined } : {}),
                      status: restarted ? 'waiting' : m.attachment.status,
                      progress: restarted ? parsed.attachment.progress ?? 0 : m.attachment.progress,
                      attempt,
                      name: sanitizeFilename(m.attachment.name || parsed.attachment.name || 'file')
                    }
                  };
                })
              };
            });
          }
          if (parsed.attachment) {
            receivedIntegrityRef.current.metadata(parsed);
            // The chunk count comes from the SAME grid the sender uses
            // (chunkCountForSize) — a mismatch here would leave the receiver
            // waiting for chunks that never come or rejecting real ones.
            pm.expectBinaryTransfer(parsed.attachment.id, chunkCountForSize(parsed.attachment.size));
            // Metrics: a file transfer is now officially in flight on THIS
            // device. Duration/throughput are computed when it finishes.
            beginTransferRecord({
              transferId: parsed.attachment.id,
              kind: 'file',
              direction: 'received',
              name: parsed.attachment.name,
              bytes: parsed.attachment.size,
            });
          } else {
            // Text arrived — confirm receipt immediately so the sender can
            // show a true "Delivered" (not a guessed one).
            pm.sendReceipt(parsed.id);
            // SEEN is NOT claimed here: a message that just landed in state
            // may be below the fold, on another screen, or the tab may be in
            // the background. The room viewer (claimSeen / the ChatView
            // visibility effect) marks it seen only when it is actually
            // rendered on a visible screen.
          }
          return;
        }
      } catch (e) {
        // Fallback
      }
      setSession(s => ({
        ...s,
        messages: [...s.messages, { id: crypto.randomUUID(), sender: 'partner', senderParticipantId: senderId(), text: dataStr, timestamp: Date.now() }]
      }));
    };

    pm.onFileProgress = (transferId, progress, total) => {
      noteFileMovement(transferId);
      const pct = progress / total;
      const now = Date.now();
      const previousSpeed = lastSpeedReadings.current.get(transferId);
      if (previousSpeed && now - previousSpeed.progressAt >= SPEED_IDLE_MS) {
        // A resumed stream needs a fresh window, not its pre-interruption ETA.
        dropSpeedTracker(transferId);
        progressRef.current.delete(transferId);
      } else if (previousSpeed) {
        // Track real bytes even when the UI's 1% render throttle skips them.
        previousSpeed.progressAt = now;
      }
      // Throttle to ~1% steps and at most five visible updates per second:
      // every chunk otherwise triggers a full React re-render + scrollIntoView,
      // which drags large transfers to a crawl. The final state always lands.
      const last = progressRef.current.get(transferId) ?? -1;
      if (pct - last < 0.01 && pct < 1) return;
      const publishedAt = progressPublishedAtRef.current.get(transferId) ?? 0;
      if (pct < 1 && now - publishedAt < 200) return;
      progressRef.current.set(transferId, pct);
      progressPublishedAtRef.current.set(transferId, now);
      // Speed engine: rolling-window throughput + ETA. The peer reports
      // progress in CHUNKS (chunk grid is fixed), so bytes = chunks × chunk size.
      const totalBytes = total * CHUNK_BYTES;
      const reading = speedTrackerFor(transferId, totalBytes).update(progress * CHUNK_BYTES);
      lastSpeedReadings.current.set(transferId, { ...reading, progressAt: now });
      // Durable resume floor (receiver side): every ~1% we persist the
      // progress. HONEST SCOPE (audit reconciliation): nothing in the app
      // reads this row back for resume decisions — after a restart this
      // device's received bytes are gone (RAM path) or unverifiable (the
      // OPFS bitmap that says WHICH positions landed died with the page),
      // so answering a sender's resume_query from this row would overstate
      // what we hold. The live resume floor is always the peer-negotiated
      // one (resume_query → ack in webrtc.ts); this row is diagnostic
      // evidence — the reload-resume tests probe it as the progress truth —
      // and forward-looking insurance. See transferStore.ts for the full
      // write-only rationale. Failure is latched once: a systematically
      // failing store (quota, blocked upgrade) must not spam every percent.
      void saveTransferState({ transferId, status: 'receiving', ackedChunks: progress, totalChunks: total }).then(ok => {
        if (!ok && !resumeFloorLossLatched.current) {
          resumeFloorLossLatched.current = true;
          diag('transfer.floor_unpersisted', false, `receiver floor write failed at ${transferId.slice(0, 8)}`);
          logError('Could not persist the receive progress floor — resume diagnostics lose their backing');
        }
      });
      // Progress is non-urgent: rendering it must yield to socket reads,
      // timers, cancellation, and the next chunk. Without the transition the
      // room's whole React tree can monopolize the same main thread that the
      // transfer loop depends on, especially on low-powered devices.
      startTransition(() => setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          const recipientId = m.sender === 'me' && Object.entries(m.attachment?.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
          if (recipientId) {
            const recipient = m.attachment?.recipients?.find(recipient => recipient.recipientId === recipientId);
            return recipient && ['pending', 'waiting', 'sending'].includes(recipient.state)
              ? withRecipientState(m, recipientId, { state: 'sending', progress: pct }) : m;
          }
          if (m.attachment?.id === transferId) {
            return {
              ...m,
              attachment: {
                ...m.attachment,
                // Queued self-heal: queued_start (control channel) can race
                // ahead of the metadata (data channel), leaving a 'waiting'
                // bubble that never flips. The first chunk is proof the
                // transfer is live — promote it here.
                ...(m.attachment.status === 'waiting' ? { status: 'receiving' as const, waitingReason: undefined } : {}),
                // First byte moving: start the honest clock (used by the
                // "Received · size in time" summary). Kept from the first
                // attempt if this is a resume — the story stays true.
                ...(m.attachment.startedAt == null && (m.attachment.status === 'waiting' || m.attachment.status === 'receiving') ? { startedAt: Date.now() } : {}),
                // Progress never changes the state label: the sender stays
                // 'sending', the receiver 'receiving', and a cancelled/failed
                // transfer must not be resurrected by late progress events.
                progress: pct
              }
            };
          }
          return m;
        })
      })));
    };

    pm.onFileComplete = (transferId, blob) => {
      // The reassembled blob carries no MIME type — attach the one from the
      // metadata so previews, downloads and clipboard copy get the correct
      // type. Blob composition references the original bytes, so this stays
      // cheap even for large disk-backed (OPFS) files.
      const srcMsg = receivedIntegrityRef.current.message(transferId)
        ?? getMessages().find(m => m.attachment?.id === transferId);
      const mime = srcMsg?.attachment?.mimeType;
      const finalBlob = mime && blob.type !== mime ? new Blob([blob], { type: mime }) : blob;
      // Metadata normally wins the race and owns the object URL immediately.
      // When completion wins it instead, defer URL creation until that metadata
      // arrives so the late bubble still gets the corrected MIME type and no
      // unreachable blob URL is leaked for a row that does not exist.
      const url = srcMsg ? createTrackedObjectUrl(finalBlob) : undefined;
      if (!srcMsg && fileOfferStates.current.get(transferId)?.status !== 'cancelled') {
        fileOfferStates.current.set(transferId, { status: 'complete', blob: finalBlob, completedAt: Date.now() });
      }
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          if (m.attachment?.id === transferId) {
            return {
              ...m,
              attachment: {
                ...m.attachment,
                status: 'complete',
                url,
                progress: 1,
                completedAt: m.attachment.completedAt ?? Date.now()
              }
            };
          }
          return m;
        })
      }));
      // Mark that this user has completed at least one transfer, so the
      // install prompt can appear after meaningful use.
      try { localStorage.setItem('sharetext.hasTransfer', '1'); } catch { /* ignore */ }
      // Lifetime device stats: only REAL completed bytes count — the same
      // truth bar as the rooms counter.
      recordTransferBytes(blob.size);
      // Metrics: bytes on disk, duration done. Outcome upgrades to
      // 'checksum-mismatch' later if verification fails.
      finishTransferRecord(transferId, 'received', blob.size, 'ok', { name: srcMsg?.attachment?.name, kind: 'file' });
      productEvent('product.transfer_completed');
      productEvent('product.activation');
      noteCompletedItem(srcMsg?.id ?? transferId, true, deps.getRoomId());
      void deleteTransferState(transferId);
      dropSpeedTracker(transferId);
      lastSpeedReadings.current.delete(transferId);
      // The whole file arrived — only now confirm receipt (metadata alone
      // would be a lie if the transfer later failed).
      const msg = srcMsg;
      if (msg && msg.sender === 'partner') {
        pm.sendReceipt(msg.id);
        // The completed file card is on screen in the open room — confirm
        // seen too (same honesty rule as text: only after it's rendered).
        // Only claim seen if the page is actually visible.
        setTimeout(() => sendSeenWhenVisible(() => pm.sendSeen(msg.id), msg.id), 450);
      }

      receivedIntegrityRef.current.complete(transferId, finalBlob);
    };

    // The receiver's completion witness: they reassembled every chunk — each
    // AEAD-verified — so completion is the truth even when it arrives late.
    // The exact failure this heals: a network outage outlasts the sender's
    // EOF-proof watchdog, the send loop dies honestly 'interrupted', yet the
    // receiver afterwards completes the transfer through chunk-level resend
    // healing. On a relay lane nothing ever re-opens (the server mediates —
    // there is no channel to re-establish), so no resume trigger fires and
    // without this writeback the sender would sit on a false terminal
    // "disconnected — Retry" state forever while the receiver already holds
    // the verified file. Only genuinely stuck states are healed: a live
    // send/resume loop writes its own completion; cancelled stays cancelled.
    pm.onTransferCompleteAck = (transferId) => {
      let healed = false;
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          if (m.sender !== 'me' || !m.attachment) return m;
          const a = m.attachment;
          if (a.id === transferId && (a.status === 'interrupted' || a.status === 'failed')) {
            healed = true;
            return { ...m, attachment: { ...a, status: 'complete' as const, progress: 1, completedAt: Date.now() } };
          }
          const recipientId = Object.entries(a.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
          const recipient = recipientId ? a.recipients?.find(r => r.recipientId === recipientId) : undefined;
          if (recipientId && recipient && recipient.state === 'failed' && recipient.error === 'interrupted') {
            healed = true;
            return withRecipientState(m, recipientId, { state: 'sent', progress: 1, error: undefined, retryable: false, completedAt: Date.now() });
          }
          return m;
        })
      }));
      if (healed) {
        diag('transfer.completion_writeback', true, `${transferId.slice(0, 8)} healed from interrupted by receiver completion witness`);
      }
    };

    // The peer confirmed one of our messages arrived.
    pm.onReceipt = (messageId) => {
      const recipientId = senderId() ?? recipientIdForPeer(pm);
      const message = getMessages().find(message => message.id === messageId);
      if (message && withRecipientReceipt(message, recipientId, false) !== message) {
        noteCompletedItem(messageId, false, deps.getRoomId());
      }
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === messageId ? withRecipientReceipt(m, recipientId, false) : m)
      }));
      // A peer receipt is the ONLY retirement authority. Handoff, SCTP state
      // and relay flush are transport facts; none of them prove the application
      // accepted this stable message id.
      completeOutboxLeg(messageId, recipientId);
    };

    // Installed for EVERY link, including peers added after the first pair.
    pm.onSeen = (messageId) => {
      const recipientId = senderId() ?? recipientIdForPeer(pm);
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === messageId ? withRecipientReceipt(m, recipientId, true) : m)
      }));
      // Seen is strictly stronger proof than arrival: the peer not only
      // accepted the stable id but rendered it in a visible room. If the
      // lighter receipt frame was the one that died, this receipt must still
      // retire the durable leg — otherwise a true delivery would retransmit
      // forever behind the scenes.
      completeOutboxLeg(messageId, recipientId);
    };

    // A device in the room added or removed a reaction under one message.
    // The tally counts OTHER devices only; `mine` is ours and is never
    // written from the wire, so both sides can hold the same emoji and each
    // sees its own chip lit.
    pm.onReaction = (messageId, emoji, on) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === messageId
          ? { ...m, reactions: applyReaction(m.reactions, emoji, { delta: on ? 1 : -1 }) }
          : m),
      }));
    };

    // The author edited their message. Same rule as a reaction: the frame
    // carries the whole new text, never a diff — one truthful state, no
    // ordering algebra. Unknown ids are dropped (a sync race resolves them:
    // history carries the final text either way).
    pm.onMessageEdit = (messageId, text, editedAt) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === messageId
          ? { ...m, text, editedAt: Math.max(editedAt, m.editedAt ?? 0) }
          : m),
      }));
    };

    // The peer cancelled a transfer (or cancelled ours mid-send). Mark the
    // matching bubble cancelled on this side too.
    pm.onCancel = (transferId, reason) => {
      const priorOfferState = fileOfferStates.current.get(transferId);
      const outcome = reason === 'expired' ? 'offer-expired' as const : reason === 'declined' ? 'offer-declined' as const : undefined;
      const priorOutcome = priorOfferState?.note === 'offer-expired' || priorOfferState?.note === 'offer-declined' ? priorOfferState.note : undefined;
      fileOfferStates.current.set(transferId, { status: 'cancelled', note: priorOutcome ?? outcome });
      finishTransferRecord(transferId, 'received', 0, 'cancelled', { kind: 'file' });
      void deleteTransferState(transferId);
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          if (m.attachment?.id === transferId) {
            const outcome = reason === 'expired' ? 'offer-expired' as const : reason === 'declined' ? 'offer-declined' as const : undefined;
            const existingOutcome = m.attachment.note === 'offer-expired' || m.attachment.note === 'offer-declined' ? m.attachment.note : undefined;
            return { ...m, attachment: { ...m.attachment, status: 'cancelled', note: existingOutcome ?? outcome } };
          }
          return m;
        })
      }));
    };

    const applyWirePauseState = (transferId: string, paused: boolean) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          const attachment = m.attachment;
          if (!attachment) return m;
          const recipientId = Object.entries(attachment.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
          if (recipientId) {
            const recipient = attachment.recipients?.find(r => r.recipientId === recipientId);
            if (!recipient) return m;
            if (paused && recipient.state === 'sending') return withRecipientState(m, recipientId, { state: 'paused' });
            if (!paused && recipient.state === 'paused') return withRecipientState(m, recipientId, { state: 'sending' });
            return m;
          }
          if (attachment.id !== transferId) return m;
          if (paused && ['sending', 'receiving', 'resuming'].includes(attachment.status ?? '')) {
            return { ...m, attachment: { ...attachment, status: 'paused' } };
          }
          if (!paused && attachment.status === 'paused') {
            return { ...m, attachment: { ...attachment, status: m.sender === 'me' ? 'sending' : 'receiving' } };
          }
          return m;
        })
      }));
    };
    pm.onTransferPause = transferId => applyWirePauseState(transferId, true);
    pm.onTransferResume = transferId => applyWirePauseState(transferId, false);

    // Protocol HASH_VERIFY arriving on its own (control channel): stash it on
    // the attachment like the metadata-borne checksum, and if the file already
    // finished unverified, verify immediately with the bytes we hold.
    pm.onFileHash = (transferId, sha256) => {
      receivedIntegrityRef.current.checksum(transferId, sha256);
    };

    // Transfer queue: the peer's queue freed a slot for this transfer —
    // flip our bubble from 'Waiting…' to a live percentage.
    pm.onQueuedSendStart = (transferId) => {
      noteFileMovement(transferId);
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.attachment?.id === transferId && m.attachment.status === 'waiting'
          ? { ...m, attachment: { ...m.attachment, status: 'receiving', waitingReason: undefined, startedAt: Date.now() } }
          : m),
      }));
    };

    // Transfer queue, sender side: THIS device's queue freed a slot — flip
    // our 'Waiting…' bubble to 'sending' (the send loop owns it from here:
    // hash ran in parallel at send time, chunks are already flowing). Sender
    // bubbles hold their label until completion — same as a non-queued send.
    pm.onLocalQueueStart = (transferId) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          const rid = Object.entries(m.attachment?.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
          if (rid) return withRecipientState(m, rid, { state: 'sending', waitingReason: undefined, startedAt: Date.now() });
          return m.attachment?.id === transferId && (m.attachment.status === 'waiting' || m.attachment.status === 'preparing')
            ? { ...m, attachment: { ...m.attachment, status: 'sending', waitingReason: undefined, startedAt: Date.now() } } : m;
        }),
      }));
    };
  };

  const handleChannelOpen = async (pm: PeerManager) => {
    const roomId = deps.getRoomId();
    const restored = await restoreReceivedMessages();
    if (deps.getRoomId() !== roomId || pm.isDestroyed()) return;
    // A return/reopen is an outbox flush trigger on BOTH sides. The durable
    // rows are the authority; this event only supplies a fresh transport.
    void flushOutboxRecipient(recipientIdForPeer(pm), pm);
    channelOpenCounts.current.set(pm, (channelOpenCounts.current.get(pm) ?? 0) + 1);
    // History sync: a fresh link is exactly when a blind joiner needs the
    // room's past. No-op unless the peer negotiated history-sync-v1 and
    // this device actually holds history.
    maybeOfferHistorySync(pm);
    // If a transfer was interrupted by the drop, resume it from the
    // position the peer actually received — never from zero.
    void resumeInterruptedTransfers(pm);
    // Honest late receipts: after a reload/rejoin, the OTHER device may
    // still be open with messages it sent us that never got confirmed. We
    // genuinely hold them (restored from localStorage), so confirm
    // DELIVERED now — but never SEEN here: nobody has looked at them yet.
    // Seen is claimed only by the room-viewer when the message is
    // actually rendered on a visible screen.
    for (const m of getMessages()) {
      if (m.sender === 'partner' && m.senderParticipantId && m.senderParticipantId !== pm.boundId) continue;
      // Synced history copies NEVER emit receipts: the original sender's
      // copy already carries the true receipt state of the original
      // delivery, and this device was not that delivery's recipient.
      if (m.sender === 'partner' && !m.synced && (m.attachment?.status === 'complete' || !m.attachment)) {
        pm.sendReceipt(m.id);
      }
      // Restored files we received but no longer hold bytes for: ask the
      // peer to re-send them now that the channel is open.
      // Synced history files are deliberately EXCLUDED here: their bytes
      // transfer lazily when the recipient explicitly acts (retryTransfer),
      // never in bulk on channel open — a joiner with fifty synced file
      // bubbles must not trigger fifty automatic re-transfers.
      if (m.sender === 'partner' && m.attachment?.status === 'restoring' && !restored.has(m.id) && !m.synced) {
        try { void pm.send(JSON.stringify({ kind: 'resend_request', id: m.id })); } catch { /* channel closed */ }
      }
    }
  };

  /**
   * After the data channel reopens (reconnect / recovery), walk the message
   * list and resume anything that was interrupted. Own sends re-send metadata
   * + the missing chunk range; inbound transfers just flip back to
   * "Receiving…" — the sender re-registers and resumes on its side.
   */
  const resumeInterruptedTransfers = async (openedPeer?: PeerManager) => {
    const pm = openedPeer ?? getPeer();
    if (!pm) return;
    for (const m of getMessages()) {
      const a = m.attachment;
      if (!a) continue;
      if (m.sender === 'me' && !messagePeerIds(m, getPeer()?.boundId).includes(pm.boundId ?? '')) continue;
      if (m.sender === 'me' && a.recipients) {
        const recipient = a.recipients.find(r => r.recipientId === pm.boundId);
        const wireId = pm.boundId && a.transferIds?.[pm.boundId];
        if (recipient && (['pending', 'waiting', 'sending'].includes(recipient.state)
          || (recipient.state === 'failed' && recipient.error === 'interrupted'))
          && (!wireId || !pm.isSendLoopActive(wireId))) {
          void retryRecipient(m.id, recipient.recipientId, true);
        }
        continue;
      }
      if (m.sender === 'partner' && m.senderParticipantId && m.senderParticipantId !== pm.boundId) continue;
      // A 'sending' attachment WITHOUT active loop progress after a reload
      // is exactly the crashed-mid-send case: sendProgress (memory) died with
      // the page. The IDB sendable makes it resumable again.
      const crashedMidSend = a.status === 'sending' && !hasSendProgress(a.id) && !getPeer()?.isSendLoopActive(a.id);
      // A 'waiting' transfer with NO live send loop lost its page (refresh/
      // crash) while queued — restore it from the IndexedDB sendable and
      // re-queue. An ALIVE queued transfer has a controller registered in
      // its PeerManager, so isSendLoopActive keeps a mere reconnect from
      // resuming (and double-sending) it.
      const queuedButDead = a.status === 'waiting' && !getPeer()?.isSendLoopActive(a.id);
      if (m.sender === 'me' && (a.status === 'interrupted' || a.status === 'resuming' || (a.status === 'sending' && hasSendProgress(a.id)) || crashedMidSend || queuedButDead)) {
        const opId = m.id + ':' + pm.boundId;
        if (activeRecipientOps.current.has(opId) || pm.isSendLoopActive(a.id)) continue;
        activeRecipientOps.current.add(opId);
        try {
        const file = await sourceFor(m);
        if (!file) continue; // no bytes anywhere — nothing safe to re-send
        pendingFilesRef.current.set(m.id, file);
        updateMessageAttachment(m.id, { status: 'resuming', progress: a.progress });
        const partnerMsg: ChatMessage = {
          ...m,
          sender: 'partner',
          attachment: { ...a, status: 'waiting', progress: a.progress }
        };
        try {
          await pm.resumeTransfer(JSON.stringify(partnerMsg), file, a.id);
          updateMessageAttachment(m.id, { status: 'complete', progress: 1, completedAt: Date.now() });
          void deleteSendable(a.id);
          void deleteTransferState(a.id);
        } catch (e) {
          if (e instanceof TransferInterruptedError) {
            markTransferInterrupted(m.id);
          } else if (!(e instanceof TransferCancelledError)) {
            updateMessageAttachment(m.id, { status: 'failed' });
          }
        }
        } finally { activeRecipientOps.current.delete(opId); }
      } else if (m.sender === 'partner' && (a.status === 'interrupted' || a.status === 'receiving')) {
        // The peer is back and will re-send; surface it as plain receiving.
        updateMessageAttachment(m.id, { status: 'receiving' });
      }
    }
  };

  /**
   * MULTI-RECIPIENT SEND. One user action = ONE logical share that fans out
   * to N recipients, each with its own real state (partial success is
   * first-class). The source work is shared: one File, one checksum, one
   * metadata template; only the wire transfer id and delivery state are per
   * recipient (fresh UUID per recipient so reassembly/cancel/retry stay
   * independently addressable). The scheduler's bounded bulk lane provides
   * the controlled fan-out — 30 recipients queue, they don't stampede.
   * Receivers are UNAWARE of the fan-out: each gets the ordinary 1-to-1
   * message shape.
   */
  const sendToRecipients = async (
    text: string,
    attachment: ChatMessage['attachment'],
    file: File | undefined,
    recipientIds: string[],
    onQueued?: () => void,
    replyTo?: { id: string; preview: string },
  ): Promise<void> => {
    const generation = runtimeGeneration.current;
    const msgId = crypto.randomUUID();
    const baseAttachment = attachment
      ? { ...attachment, status: file ? ('preparing' as const) : ('complete' as const), url: undefined }
      : undefined;
    const perRecipient = new Map(recipientIds.map(id => [id, {
      recipientId: id,
      state: 'pending' as const,
      progress: 0,
    }]));
    const transferIds: Record<string, string> = {};
    for (const id of recipientIds) transferIds[id] = crypto.randomUUID();

    const msg: ChatMessage = {
      id: msgId,
      sender: 'me',
      text,
      timestamp: Date.now(),
      recipientParticipantIds: [...recipientIds],
      attachment: baseAttachment
        ? { ...baseAttachment, recipients: [...perRecipient.values()], transferIds }
        : undefined,
      textRecipients: baseAttachment ? undefined : [...perRecipient.values()],
      ...(replyTo ? { replyToId: replyTo.id, replyToPreview: replyTo.preview } : {}),
    };

    if (file && attachment) {
      pendingFilesRef.current.set(msgId, file);
      if (pendingFilesRef.current.size > 20) {
        const oldest = pendingFilesRef.current.keys().next().value;
        if (oldest !== undefined) pendingFilesRef.current.delete(oldest);
      }
    }
    for (const rid of recipientIds) activeRecipientOps.current.add(msgId + ':' + rid);
    setSession(s => ({ ...s, messages: [...s.messages, msg] }));
    onQueued?.();
    if (file && attachment) {
      updateMessageAttachment(msgId, { url: createTrackedObjectUrl(file) });
      const persisted = await saveSendable(attachment.id, file);
      // Same durability truth as the single-recipient path: the fan-out
      // proceeds either way, but a refresh can only resume what persisted.
      if (!persisted) {
        diag('transfer.sendable_unpersisted', false, attachment.id.slice(0, 8));
        logError(persistBytesLostMsg, attachment.id);
      }
      if (generation !== runtimeGeneration.current) return;
    }

    const setRecipientState = (rid: string, patch: Partial<RecipientTransferPatch>) => {
      if (cancelledRecipients.current.has(msgId + ':' + rid) && patch.state !== 'cancelled') return;
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          if (m.id !== msgId) return m;
          return withRecipientState(m, rid, patch);
        })
      }));
    };

    // One honest checksum, computed once for all recipients.
    let checksum: string | undefined;
    if (file && attachment) {
      void sha256Hex(file).then(c => {
        checksum = c;
        updateMessageAttachment(msgId, { checksum: c });
        for (const rid of recipientIds) {
          if (cancelledRecipients.current.has(msgId + ':' + rid)) continue;
          const pm = getPeerForRecipient(rid);
          void pm?.sendFileHash(transferIds[rid], c);
        }
      }).catch(() => { /* per-recipient transfer reports its own failure */ });
    }

    // Plain text uses the durable reliable lane, not the fan-out scheduler's
    // fire-and-forget metadata write. The row exists before the first wire
    // attempt, so a reload, a dead channel, or the Worker's seat-grace window
    // cannot turn it into a phantom success.
    if (!baseAttachment) {
      await Promise.all(recipientIds.map(async (rid) => {
        try {
          if (!cancelledRecipients.current.has(msgId + ':' + rid)) await queueReliableText(msg, rid);
        } finally {
          activeRecipientOps.current.delete(msgId + ':' + rid);
        }
      }));
      return;
    }

    await Promise.all(recipientIds.map(async (rid) => {
      try {
      if (cancelledRecipients.current.has(msgId + ':' + rid)) return;
      setRecipientState(rid, { state: file ? 'waiting' : 'sending', startedAt: Date.now() });
      const ok = await schedulerRef.current.enqueue({
        opId: msgId + ':' + rid,
        recipientId: rid,
        // This stage includes the recipient's consent wait, not just bytes.
        // PeerManager takes the existing page-wide 3-file budget AFTER
        // acceptance, so unanswered offers must not reserve a second budget.
        lane: 'control',
        run: async () => {
          const pm = await getOrCreateLink(rid);
          if (generation !== runtimeGeneration.current) return;
          if (cancelledRecipients.current.has(msgId + ':' + rid)) return;
          if (!pm) {
            setRecipientState(rid, { state: 'failed', error: 'unavailable', completedAt: Date.now(), retryable: true });
            return;
          }
          const wireId = transferIds[rid];
          const myAttachment = baseAttachment
            ? { ...baseAttachment, id: wireId, checksum, url: undefined, status: file ? 'waiting' as const : baseAttachment.status }
            : undefined;
          const payloadMsg: ChatMessage = { ...msg, id: msgId, sender: 'partner', attachment: myAttachment, textRecipients: undefined };
          try {
            await pm.send(JSON.stringify(payloadMsg));
            if (cancelledRecipients.current.has(msgId + ':' + rid)) { pm.cancelTransfer(wireId); return; }
            if (file && attachment) {
              // The receiver registers by attachment.id — which is now the
              // recipient's fresh wire id.
              await pm.sendFile(file, wireId);
            }
            if (cancelledRecipients.current.has(msgId + ':' + rid)) return;
            setRecipientState(rid, { state: 'sent', progress: 1, completedAt: Date.now() });
          } catch (e) {
            if (e instanceof TransferInterruptedError) {
              setRecipientState(rid, { state: 'failed', error: 'interrupted', completedAt: Date.now(), retryable: true });
            } else if (e instanceof TransferCancelledError) {
              setRecipientState(rid, { state: 'cancelled', completedAt: Date.now() });
            } else {
              setRecipientState(rid, { state: 'failed', error: (e as Error)?.message?.slice(0, 80), completedAt: Date.now(), retryable: true });
            }
          }
        },
      });
      if (!ok) setRecipientState(rid, { state: 'cancelled', completedAt: Date.now() });
      } finally { activeRecipientOps.current.delete(msgId + ':' + rid); }
    }));
    // Durable copies only matter for retry; keep them (pendingFilesRef) —
    // per-recipient retries below reuse the same File.
  };

  /** Resolve the link for one recipient through the multi-device manager.
   *  Returns the classic single peer in the 1-to-1 flow. When the classic
   *  peer is BOUND to this recipient (its `boundId` matches), it IS the
   *  direct channel — reuse it rather than building a duplicate parallel
   *  link to the same device. */
  const getPeerForRecipient = (rid: string): PeerManager | null => {
    const single = getPeer();
    if (single && !single.isDestroyed() && single.boundId === rid) return single;
    if (single && !getPcmRef.current) return single;
    return getPcmRef.current?.get(rid) ?? null;
  };

  /** Open (or reuse) the link to one recipient before a fan-out leg. */
  const getOrCreateLink = async (rid: string): Promise<PeerManager | null> => {
    const existing = getPeerForRecipient(rid);
    if (existing) {
      const ok = await existing.ensureOpen().catch(() => false);
      if (ok) return existing;
    }
    const ok = await ensureLink(rid);
    if (!ok) return null;
    return getPcmRef.current?.get(rid) ?? null;
  };

  /** Participant key used for BOTH the outbox row and the receipt path. The
   *  classic answering link can be momentarily unbound; the stable fallback
   *  keeps those two lookups from diverging while the first offer arrives. */
  const recipientIdForPeer = (pm: PeerManager): string =>
    pm.boundId ?? (roomRoster.otherEntries().length === 1 ? roomRoster.otherEntries()[0].id : 'legacy-peer');

  const setTextRecipientState = (messageId: string, recipientId: string, patch: Partial<RecipientTransferPatch>) => {
    setSession(s => ({
      ...s,
      messages: s.messages.map(m => {
        if (m.id !== messageId) return m;
        const next = withRecipientState(m, recipientId, patch);
        // Preserve the legacy single-recipient failure surface. Partial
        // fan-out failure is deliberately NOT flattened into this word — the
        // recipient strip is the truthful partial-success surface there.
        const rows = next.textRecipients;
        const whollyFailed = !!rows?.length && rows.every(row => row.state === 'failed');
        return { ...next, delivery: whollyFailed ? 'failed' : undefined };
      }),
    }));
  };

  const clearOutboxTimer = (rowKey: string) => {
    const timer = outboxTimers.current.get(rowKey);
    if (timer) clearTimeout(timer);
    outboxTimers.current.delete(rowKey);
  };

  /**
   * Build the exact plaintext wire payload once, at sequence allocation time.
   * Local-only delivery bookkeeping is stripped; the stable message id and the
   * per-link sequence are the receiver's authority. Retransmissions reuse the
   * same plaintext (encryption gets a fresh nonce inside PeerManager).
   */
  const reliablePayloadFor = (msg: ChatMessage, recipientId: string, seq: number, baseSeq: number): string => JSON.stringify({
    ...msg,
    sender: 'partner',
    recipientParticipantIds: [recipientId],
    textRecipients: undefined,
    delivered: undefined,
    seen: undefined,
    reactions: undefined,
    reliability: {
      v: 1,
      seq,
      baseSeq,
      ...(roomRoster.selfParticipantId ? { from: roomRoster.selfParticipantId } : {}),
    },
  });

  const scheduleOutboxRetry = (row: { key: string; messageId: string; attempts: number }, recipientId: string, delayMs: number) => {
    clearOutboxTimer(row.key);
    const timer = setTimeout(() => {
      outboxTimers.current.delete(row.key);
      // A timeout is not failure — it is uncertainty made visible. Only a
      // peer ACK can retire the row; expiry/refusal are the terminal states.
      setTextRecipientState(row.messageId, recipientId, { state: 'waiting' });
      void flushOutboxRecipient(recipientId);
    }, delayMs);
    // In a JS runtime with unref-able timers (node test harnesses) a pending
    // retry must never be the reason the process stays alive; in browsers
    // timers are plain numbers and this is a no-op.
    if (typeof timer === 'object' && typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
      (timer as unknown as { unref: () => void }).unref();
    }
    outboxTimers.current.set(row.key, timer);
  };

  const ackTimeoutFor = (attempts: number) =>
    attempts <= 1 ? TEXT_ACK_FIRST_TIMEOUT_MS : attempts === 2 ? TEXT_ACK_SECOND_TIMEOUT_MS : TEXT_ACK_SLOW_TIMEOUT_MS;

  /**
   * FIFO sender lane for one recipient. The first unacknowledged row is the
   * only row in flight; that makes ordering the common case instead of a
   * repair job. A handoff success is never a delivery transition — the lane
   * waits for the receiver's receipt, then deletes the durable row and only
   * then admits the next sequence.
   */
  const flushOutboxRecipient = (recipientId: string, openedPeer?: PeerManager): void => {
    if (!recipientId || outboxLanes.current.has(recipientId)) return;
    outboxLanes.current.add(recipientId);
    void (async () => {
      try {
        for (;;) {
          const generation = runtimeGeneration.current;
          const roomId = deps.getRoomId();
          if (!roomId) return;
          const streamBase = await advanceMessageOutboxBase(roomId, recipientId);
          const rows = await listMessageOutbox(roomId, recipientId);
          const row = rows[0];
          if (!row || generation !== runtimeGeneration.current) return;
          if (row.expiresAt <= Date.now()) {
            const expired = await sweepExpiredMessageOutbox();
            for (const item of expired) {
              if (item.roomId === roomId) {
                clearOutboxTimer(item.key);
                setTextRecipientState(item.messageId, item.recipientId, { state: 'failed', error: 'expired', retryable: true, completedAt: Date.now() });
              }
            }
            continue;
          }
          if (outboxActiveSends.current.has(row.key)) {
            scheduleOutboxRetry(row, recipientId, TEXT_ACK_FIRST_TIMEOUT_MS);
            return;
          }
          const pm = openedPeer && recipientIdForPeer(openedPeer) === recipientId && !openedPeer.isDestroyed()
            ? openedPeer
            : getPeerForRecipient(recipientId);
          if (!pm || pm.isDestroyed()) {
            // Stay Connected mailbox lane: the room promised this member may
            // return, so the frame must travel NOW — the worker stores it and
            // hands it over on their resume. Build the lane without opening it
            // (nobody is there to answer an offer), then flush again against it.
            const member = deps.getStayConnected?.() === true && roomRoster.otherEntries().some(e => e.id === recipientId);
            if (member && deps.ensureLane && !outboxActiveSends.current.has(row.key + ':lane')) {
              outboxActiveSends.current.add(row.key + ':lane');
              void deps.ensureLane(recipientId).then(ok => {
                outboxActiveSends.current.delete(row.key + ':lane');
                if (ok && runtimeGeneration.current === generation) void flushOutboxRecipient(recipientId);
              });
            }
            setTextRecipientState(row.messageId, recipientId, { state: 'waiting' });
            return;
          }

          // Dormant mailbox drain. A lane whose member is offline cannot wait
          // on an acknowledgement only the return can produce — the strict
          // one-row FIFO would mean exactly ONE message per absence. The
          // worker's mailbox preserves handoff order end to end, so draining
          // the queue in one in-order pass keeps the exact ordering the FIFO
          // exists for. No retry ladder either: a successful handoff here is
          // durable server-side, and retries would photocopy duplicates into
          // the worker's capped mailbox, evicting real frames.
          // Dormant means: this handoff will travel the worker's relay plane,
          // not a confident direct channel. The seat-grace window makes roster
          // link state useless for the decision — a member whose screen went
          // dark ten seconds ago still reads 'connected', but their socket is
          // closed and the worker is already storing their frames. What the
          // relay plane does with a frame is the worker's correct domain in
          // both cases: live-deliver or store durably. Either way a successful
          // handoff no longer needs the retry ladder, and the queue may drain
          // in order. Direct-channel lanes keep the strict FIFO exactly as it
          // was — there the acknowledgement really is the only proof.
          const dormant = deps.getStayConnected?.() === true && !pm.hasConfidentDirectChannel();
          if (dormant) {
            for (const item of rows) {
              if (item.expiresAt <= Date.now() || outboxActiveSends.current.has(item.key) || outboxMailboxedKeys.current.has(item.key)) continue;
              outboxActiveSends.current.add(item.key);
              let itemFailed = false;
              try {
                const updatedItem = await writeMessageOutboxState(item.key, {
                  state: 'sending',
                  attempts: item.attempts + 1,
                  lastAttemptAt: Date.now(),
                });
                if (!updatedItem || generation !== runtimeGeneration.current) return;
                setTextRecipientState(updatedItem.messageId, recipientId, { state: 'sending', error: undefined, startedAt: Date.now() });
                let itemPayload = updatedItem.payload;
                try {
                  const plain = JSON.parse(updatedItem.payload) as Record<string, unknown>;
                  const reliability = plain.reliability as Record<string, unknown> | undefined;
                  if (reliability && typeof reliability === 'object') {
                    reliability.baseSeq = Math.max(Number(reliability.baseSeq) || 1, streamBase);
                    itemPayload = JSON.stringify(plain);
                  }
                } catch { /* generated by us; send unchanged if somehow malformed */ }
                const plane = await pm.send(itemPayload, { preferRelay: true });
                if (plane === 'none') itemFailed = true;
              } catch {
                itemFailed = true;
              } finally {
                outboxActiveSends.current.delete(item.key);
              }
              if (itemFailed) {
                await writeMessageOutboxState(item.key, { state: 'queued' });
                setTextRecipientState(item.messageId, recipientId, { state: 'waiting' });
                scheduleOutboxRetry(item, recipientId, TEXT_ACK_FIRST_TIMEOUT_MS);
                break; // ordering: nothing may overtake a row that did not travel
              }
              outboxMailboxedKeys.current.add(item.key);
            }
            return;
          }
          const updated = await writeMessageOutboxState(row.key, {
            state: 'sending',
            attempts: row.attempts + 1,
            lastAttemptAt: Date.now(),
          });
          if (!updated || generation !== runtimeGeneration.current) return;
          setTextRecipientState(updated.messageId, recipientId, { state: 'sending', error: undefined, startedAt: Date.now() });
          outboxActiveSends.current.add(updated.key);
          let handoffFailed = false;
          try {
            // The first attempt may use a confident direct pipe. Any doubt —
            // a previous ACK timeout, relay fallback, uncertain ICE — moves the
            // retry to the Worker's sequenced store-forward plane.
            const preferRelay = updated.attempts > 1 || !pm.hasConfidentDirectChannel();
            // Base advances when a prefix is ACKed, expired or cancelled. The
            // stored payload is immutable content; this small control field is
            // refreshed at each attempt so a later row can explicitly skip an
            // abandoned hole instead of looping on resync forever.
            let payload = updated.payload;
            try {
              const plain = JSON.parse(updated.payload) as Record<string, unknown>;
              const reliability = plain.reliability as Record<string, unknown> | undefined;
              if (reliability && typeof reliability === 'object') {
                reliability.baseSeq = Math.max(Number(reliability.baseSeq) || 1, streamBase);
                payload = JSON.stringify(plain);
              }
            } catch { /* stored payloads are generated by us; send unchanged if somehow malformed */ }
            const plane = await pm.send(payload, { preferRelay });
            if (plane === 'none') handoffFailed = true;
          } catch {
            handoffFailed = true;
          } finally {
            outboxActiveSends.current.delete(updated.key);
          }
          if (generation !== runtimeGeneration.current) return;
          if (handoffFailed) {
            await writeMessageOutboxState(updated.key, { state: 'queued' });
            setTextRecipientState(updated.messageId, recipientId, { state: 'waiting' });
          }
          // Whether the handoff succeeded or failed, the row remains durable
          // and the same bounded retry ladder applies. A successful handoff is
          // merely one attempt; it is never proof of arrival.
          scheduleOutboxRetry(updated, recipientId, ackTimeoutFor(updated.attempts));
          return;
        }
      } finally {
        outboxLanes.current.delete(recipientId);
      }
    })();
  };

  /** Write before wire. If durability is refused (quota/cap/blocked upgrade),
   *  the bubble becomes failed immediately and NOTHING is transmitted — a
   *  reload-proof promise we cannot keep must never silently degrade into
   *  optimistic fire-and-forget. */
  const queueReliableText = async (msg: ChatMessage, recipientId: string): Promise<boolean> => {
    const roomId = deps.getRoomId();
    if (!roomId) {
      setTextRecipientState(msg.id, recipientId, { state: 'failed', error: 'room-unavailable', retryable: false, completedAt: Date.now() });
      return false;
    }
    const result = await enqueueMessageOutbox({
      roomId,
      recipientId,
      messageId: msg.id,
      payloadForSeq: (seq, baseSeq) => reliablePayloadFor(msg, recipientId, seq, baseSeq),
    });
    if (result.ok === false) {
      const error = result.reason === 'count-cap' || result.reason === 'bytes-cap' || result.reason === 'too-large'
        ? `outbox-${result.reason}`
        : 'outbox-unavailable';
      setTextRecipientState(msg.id, recipientId, {
        state: 'failed',
        error,
        retryable: result.reason !== 'too-large',
        completedAt: Date.now(),
      });
      diag('message.outbox_refused', false, `${msg.id.slice(0, 8)} ${result.reason}`);
      return false;
    }
    setTextRecipientState(msg.id, recipientId, { state: 'waiting', error: undefined, startedAt: Date.now() });
    void flushOutboxRecipient(recipientId);
    return true;
  };

  const completeOutboxLeg = (messageId: string, recipientId: string | undefined): void => {
    if (!recipientId) return;
    void (async () => {
      const roomId = deps.getRoomId();
      if (!roomId) return;
      const rows = await listMessageOutbox(roomId, recipientId);
      const row = rows.find(item => item.messageId === messageId);
      const current = getMessages().find(item => item.id === messageId);
      const recipientState = current?.textRecipients?.find(item => item.recipientId === recipientId)?.state;
      if (recipientState !== 'cancelled') {
        setTextRecipientState(messageId, recipientId, { state: 'sent', progress: 1, error: undefined, completedAt: Date.now() });
      }
      if (!row) return;
      clearOutboxTimer(row.key);
      outboxMailboxedKeys.current.delete(row.key);
      await deleteMessageOutbox(row.key, roomId, recipientId);
      // FIFO: only the ACK opens the lane for the next sequence.
      void flushOutboxRecipient(recipientId);
    })();
  };

  const flushPendingOutbox = useCallback(() => {
    const roomId = deps.getRoomId();
    if (!roomId) return;
    void listMessageOutbox(roomId).then(rows => {
      if (deps.getRoomId() !== roomId) return;
      for (const recipientId of [...new Set(rows.map(row => row.recipientId))]) {
        const pm = getPeerForRecipient(recipientId);
        if (!pm || pm.isDestroyed()) continue;
        const head = rows.find(row => row.recipientId === recipientId);
        if (head) clearOutboxTimer(head.key);
        void flushOutboxRecipient(recipientId, pm);
      }
    }).catch(() => { /* periodic reconcile retries */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Expiry/capacity reconciliation is deliberately periodic as well as
   *  event-driven: a sender can reload while the peer is still gone, and no
   *  channel-open event exists in that state. */
  useEffect(() => {
    let stopped = false;
    const reconcile = async () => {
      const expired = await sweepExpiredMessageOutbox();
      if (stopped) return;
      if (expired.length) {
        diag('message.outbox_expired', false, `${expired.length} row(s)`);
        const roomId = deps.getRoomId();
        for (const row of expired) {
          if (row.roomId !== roomId) continue;
          clearOutboxTimer(row.key);
          setTextRecipientState(row.messageId, row.recipientId, { state: 'failed', error: 'expired', retryable: true, completedAt: Date.now() });
        }
      }
      void sweepExpiredMessageInbox();
      const roomId = deps.getRoomId();
      if (!roomId) return;
      const rows = await listMessageOutbox(roomId);
      if (stopped) return;
      for (const recipientId of [...new Set(rows.map(row => row.recipientId))]) {
        const pm = getPeerForRecipient(recipientId);
        if (pm && !pm.isDestroyed()) void flushOutboxRecipient(recipientId);
      }
    };
    void reconcile();
    const interval = setInterval(() => { void reconcile(); }, 30_000);
    return () => { stopped = true; clearInterval(interval); };
  }, []);

  const reliableMetaOf = (parsed: unknown): ReliableTextMeta | null => {
    if (!parsed || typeof parsed !== 'object') return null;
    const raw = (parsed as { reliability?: unknown }).reliability;
    if (!raw || typeof raw !== 'object') return null;
    const meta = raw as Record<string, unknown>;
    if (meta.v !== 1) return null;
    if (!Number.isSafeInteger(meta.seq) || (meta.seq as number) < 1 || (meta.seq as number) > 1_000_000_000) return null;
    const baseSeq = Number.isSafeInteger(meta.baseSeq) && (meta.baseSeq as number) >= 1 ? meta.baseSeq as number : 1;
    if (baseSeq > (meta.seq as number)) return null;
    return {
      seq: meta.seq as number,
      baseSeq,
      ...(typeof meta.from === 'string' ? { from: meta.from } : {}),
    };
  };

  /** Rebuild ordering after a reload from the persisted stream cursor. If the
   *  cursor itself is unavailable (older profile/cleared site data), visible
   *  history gives a conservative continuation point; durable id dedupe still
   *  prevents a replay from rendering twice. */
  const derivedNextSeqFor = (senderId: string): number => {
    const metas = getMessages().flatMap(message => {
      if (message.sender !== 'partner' || message.senderParticipantId !== senderId) return [];
      const meta = reliableMetaOf(message);
      return meta ? [meta] : [];
    }).sort((a, b) => a.seq - b.seq);
    if (!metas.length) return 1;
    let next = Math.max(1, ...metas.map(meta => meta.baseSeq));
    for (const meta of metas) {
      if (meta.seq === next) next++;
      else if (meta.seq > next) break;
    }
    return next;
  };

  const sendAcceptanceReceipt = (pm: PeerManager, messageId: string) => {
    const timer = setTimeout(() => {
      acceptanceReceiptTimers.current.delete(timer);
      if (!pm.isDestroyed()) pm.sendReceipt(messageId);
    }, RELIABLE_ACCEPTANCE_ACK_DELAY_MS);
    acceptanceReceiptTimers.current.add(timer);
  };

  const appendReliableText = (
    parsed: ChatMessage & Record<string, unknown>,
    pm: PeerManager,
    senderParticipantId: string,
  ) => {
    receivedIdsRef.current.set(parsed.id, 0);
    const incoming = {
      ...parsed,
      sender: 'partner' as const,
      senderParticipantId,
      senderDeviceName: pm.remoteDisplayName || roomRoster.get(senderParticipantId)?.name,
      textRecipients: undefined,
      delivered: undefined,
      seen: undefined,
      reactions: undefined,
    };
    setSession(s => ({ ...s, messages: [...s.messages, incoming] }));
    noteCompletedItem(parsed.id, true, deps.getRoomId());
  };

  const ingestReliableText = async (
    parsed: ChatMessage & Record<string, unknown>,
    meta: ReliableTextMeta,
    pm: PeerManager,
    senderParticipantId: string,
  ): Promise<void> => {
    const roomId = deps.getRoomId();
    if (!roomId) return;
    let stream = incomingReliable.current.get(senderParticipantId);
    if (!stream) {
      const storedNext = await getMessageInboxCursor(roomId, senderParticipantId);
      stream = { next: Math.max(storedNext, derivedNextSeqFor(senderParticipantId)), buffered: new Map() };
      incomingReliable.current.set(senderParticipantId, stream);
    }

    // The sender's base is an explicit abandoned-prefix declaration (expired
    // or cancelled rows are terminal on the sender), never silent reordering.
    if (meta.baseSeq > stream.next) {
      for (const seq of [...stream.buffered.keys()]) if (seq < meta.baseSeq) stream.buffered.delete(seq);
      stream.next = meta.baseSeq;
      void advanceMessageInboxCursor(roomId, senderParticipantId, stream.next);
    }

    const alreadyVisible = receivedIdsRef.current.has(parsed.id) || getMessages().some(message => message.id === parsed.id);
    if (alreadyVisible || meta.seq < stream.next) {
      // Duplicates are how loss recovery works. Always re-ACK them: the first
      // receipt may have been the packet that died.
      pm.sendReceipt(parsed.id);
      return;
    }

    if (meta.seq > stream.next) {
      if (!stream.buffered.has(meta.seq)) {
        if (stream.buffered.size >= RELIABLE_REORDER_CAP) {
          diag('message.reorder_overflow', false, `${senderParticipantId.slice(0, 8)} next ${stream.next}`);
        } else {
          stream.buffered.set(meta.seq, { parsed, meta });
        }
      }
      diag('message.sequence_gap', false, `${senderParticipantId.slice(0, 8)} want ${stream.next} got ${meta.seq}`);
      pm.requestMessageResync(stream.next - 1);
      return;
    }

    let item: { parsed: ChatMessage & Record<string, unknown>; meta: ReliableTextMeta } | undefined = { parsed, meta };
    while (item) {
      const witness = await rememberMessageInbox({
        roomId,
        senderId: senderParticipantId,
        messageId: item.parsed.id,
        seq: item.meta.seq,
      });
      const duplicate = receivedIdsRef.current.has(item.parsed.id)
        || getMessages().some(message => message.id === item!.parsed.id);
      if (!duplicate) {
        appendReliableText(item.parsed, pm, senderParticipantId);
        // A first acceptance is ACKed only after the visible copy has had
        // time to enter the debounced durable room snapshot. If this tab dies
        // before then, the sender keeps its outbox row and retransmits; the
        // durable witness is a dedupe aid, never a reason to suppress the
        // recovered copy when history did not capture it.
        sendAcceptanceReceipt(pm, item.parsed.id);
      } else {
        // Duplicates are already represented in visible/durable history, so
        // their ACK can leave immediately — losing it is precisely why the
        // retransmission arrived.
        pm.sendReceipt(item.parsed.id);
      }
      if (witness === 'unavailable') {
        diag('message.inbox_witness_unavailable', false, `${senderParticipantId.slice(0, 8)} seq ${item.meta.seq}`);
      }
      stream.next = item.meta.seq + 1;
      void advanceMessageInboxCursor(roomId, senderParticipantId, stream.next);
      const buffered = stream.buffered.get(stream.next);
      if (buffered) stream.buffered.delete(stream.next);
      item = buffered;
    }
  };

  /** Serialize ingestion per sender stream. Chunk reassembly can complete two
   *  small texts in either order even when their wire order was correct; the
   *  sequence state machine must still compare them one at a time. */
  const acceptReliableText = (
    parsed: ChatMessage & Record<string, unknown>,
    meta: ReliableTextMeta,
    pm: PeerManager,
    senderParticipantId: string,
  ): void => {
    const previous = incomingReliableChains.current.get(senderParticipantId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      try {
        await ingestReliableText(parsed, meta, pm, senderParticipantId);
      } catch (error) {
        diag('message.reliable_ingest_error', false, String((error as Error)?.message ?? error).slice(0, 100));
      }
    });
    incomingReliableChains.current.set(senderParticipantId, next);
  };

  // A synchronous queue acknowledgement releases the draft, not the later
  // transfer promise. A missing destination never acknowledges a no-op.
  const sendMessage = async (rawText: string, attachment?: ChatMessage['attachment'], file?: File, batchIndex = 0, onQueued?: () => void, replyTo?: { id: string; preview: string }) => {
    const pm = getPeer();
    // Multi-recipient path: any targeted leg in a 3+ device room goes through
    // the fan-out scheduler (1 selected → targeted; none → every other live
    // device; 2+ → the chosen set). Only the classic TWO-device room keeps
    // the direct single-peer flow EXACTLY as it was (fast path, no scheduling
    // overhead — the common case must not regress). Defaulting here — not in
    // the UI — means a send in a seated multi-device room can never depend on
    // the picker having been opened, and can never silently no-op on a
    // deferred classic link.
    const rids = getRecipients().filter(id => id !== roomRoster.selfParticipantId);
    const multiRoom = roomRoster.size > 2;
    if ((multiRoom || !pm || pm.isDestroyed()) && rids.length === 0) {
      for (const e of roomRoster.otherEntries()) {
        // Stay Connected: an offline member is a recipient, not an exclusion —
        // the worker holds the frame until their return. That IS the promise.
        if (e.link !== 'offline' || deps.getStayConnected?.()) rids.push(e.id);
      }
    }
    if (rids.length >= 1) {
      await sendToRecipients(normalizePastedText(rawText), attachment, file, rids, onQueued, replyTo);
      return;
    }
    if (!pm) return;
    const classicRecipientId = recipientIdForPeer(pm);
    // Text fidelity: normalize ONCE on the sender so both devices hold the
    // exact same JS string. Valid text (emoji, RTL, tabs, CRLF, all unicode)
    // is untouched — only lone surrogates (which cannot survive the UTF-8
    // wire anyway) become a deterministic U+FFFD instead of differing
    // silently between devices.
    const text = normalizePastedText(rawText);
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      sender: 'me',
      text,
      timestamp: Date.now(),
      recipientParticipantIds: pm.boundId ? [pm.boundId] : roomRoster.otherEntries().map(entry => entry.id),
      // Even the classic fast path carries one explicit recipient row for
      // text. That row is the honest lifecycle surface: pending/waiting until
      // the peer's receipt, never instant-sent optimism.
      textRecipients: attachment ? undefined : [{ recipientId: classicRecipientId, state: 'pending', progress: 0 }],
      // Multi-file queue: files beyond the 3 concurrent slots start as
      // 'Waiting…' until their slot frees (onLocalQueueStart flips locally,
      // the queued_start control packet flips the peer's bubble). Batch
      // position decides: 'preparing' is the truthful pre-boundary state for
      // the rest, because consent/queue proof (onFileOfferWait, queue_wait)
      // replaces it within microseconds of the transfer actually starting.
      attachment: attachment ? { ...attachment, status: file ? (batchIndex >= 3 ? 'waiting' : 'preparing') : 'complete' } : undefined,
      ...(replyTo ? { replyToId: replyTo.id, replyToPreview: replyTo.preview } : {}),
    };

    if (file) {
      pendingFilesRef.current.set(msg.id, file);
      // Keep the map bounded — only recent transfers can be retried anyway.
      if (pendingFilesRef.current.size > 20) {
        const oldest = pendingFilesRef.current.keys().next().value;
        if (oldest !== undefined) pendingFilesRef.current.delete(oldest);
      }
      // Durable resume: persist the bytes in IndexedDB so a refresh (or a
      // closed tab) can still RESUME instead of failing. Cleaned up when the
      // transfer completes or is cancelled below.
      void saveSendable(attachment!.id, file).then(ok => {
        // The send itself proceeds either way — but if the bytes are not
        // durable, a refresh silently loses the one thing a resume needs.
        // That trade must be observable, never swallowed.
        if (!ok) {
          diag('transfer.sendable_unpersisted', false, attachment!.id.slice(0, 8));
          logError(persistBytesLostMsg, attachment!.id);
        }
      });
      void saveTransferState({ transferId: attachment!.id, status: 'sending', ackedChunks: 0, totalChunks: chunkCountForSize(file.size) }).then(ok => {
        if (!ok && !resumeFloorLossLatched.current) {
          resumeFloorLossLatched.current = true;
          diag('transfer.floor_unpersisted', false, `sender floor write failed at ${attachment!.id.slice(0, 8)}`);
        }
      });
    }

    setSession(s => ({
      ...s,
      messages: [...s.messages, msg]
    }));
    onQueued?.();

    if (file && attachment) {
      const localUrl = createTrackedObjectUrl(file);
      updateMessageAttachment(msg.id, { url: localUrl });

      // SHA-256 of the original bytes — computed in the background so the
      // transfer starts immediately. The hash runs in parallel with the first
      // chunks; for small files it finishes before the transfer does.
      let checksum: string | undefined;
      const hashPromise = sha256Hex(file).then(c => {
        checksum = c;
        diag('transfer.hash_ok', true, c.slice(0, 12));
        updateMessageAttachment(msg.id, { checksum: c });
        // Protocol: the final HASH_VERIFY step. A tiny control packet (rides
        // the dedicated control channel when open) tells the receiver the
        // SHA-256 directly — verification no longer depends on the chunked
        // metadata update also landing.
        void getPeer()?.sendFileHash(attachment.id, c);
        // Re-send the metadata with the checksum so the peer can verify the
        // bytes that land on its side. The receiver dedupes by message id and
        // merges the checksum into the existing bubble.
        void getPeer()?.send(JSON.stringify({
          ...partnerMsg,
          attachment: { ...partnerMsg.attachment!, checksum: c }
        })).catch(() => { /* peer may be gone — the transfer itself will fail */ });
        return c;
      }).catch(e => {
        diag('transfer.hash_failed', false, String(e));
        return undefined;
      });

      // File metadata is sent before consent and before any byte movement.
      // It must therefore arrive as a wait, never as fake receiving; consent,
      // queue_wait/queued_start, or the first byte supplies the next truth.
      const partnerMsg = { ...msg, sender: 'partner', attachment: { ...msg.attachment!, status: 'waiting', waitingReason: undefined } };
      const payload = JSON.stringify(partnerMsg);
      try {
        await pm.send(payload);
      } catch (error) {
        if (error instanceof TransferInterruptedError) markTransferInterrupted(msg.id);
        else updateMessageAttachment(msg.id, { status: 'failed' });
        return;
      }

      try {
        if (getMessages().find(m => m.id === msg.id)?.attachment?.status === 'cancelled') throw new TransferCancelledError();
        await pm.sendFile(file, attachment.id);
        updateMessageAttachment(msg.id, { status: 'complete', progress: 1, completedAt: Date.now() });
        // Transfer done — the durable copies are no longer needed.
        void deleteSendable(attachment.id);
        void deleteTransferState(attachment.id);
        pendingFilesRef.current.delete(msg.id);
      } catch (e) {
        // A user cancel stops the loop cleanly — don't overwrite 'cancelled'.
        if (e instanceof TransferInterruptedError) {
          markTransferInterrupted(msg.id);
        } else if (!(e instanceof TransferCancelledError)) {
          updateMessageAttachment(msg.id, { status: 'failed' });
          finishTransferRecord(attachment.id, 'sent', 0, 'failed', { name: file.name, kind: 'file' });
          productEvent('product.transfer_failed');
        } else {
          finishTransferRecord(attachment.id, 'sent', 0, 'cancelled', { name: file.name, kind: 'file' });
          // Cancelled is final — drop the durable copies too.
          void deleteSendable(attachment.id);
          void deleteTransferState(attachment.id);
          pendingFilesRef.current.delete(msg.id);
        }
      }
      return;
    }

    // Plain text: durable outbox first, wire second. The local bubble stays
    // pending/waiting/sending until the peer's receipt — never merely because
    // a data-channel buffer accepted the bytes.
    await queueReliableText(msg, classicRecipientId);
  };

  /**
   * Re-send a failed text message. The logical message keeps its original id:
   * a retry is another attempt at the SAME user utterance, not a new one. If
   * an earlier attempt arrived but its receipt died, the receiver's durable
   * dedupe turns the retry into another ACK rather than a second bubble.
   */
  const retryText = async (messageId: string) => {
    const msg = getRenderMessages().find(m => m.id === messageId);
    if (!msg || msg.attachment) return;
    const direct = getPeer();
    const recipients = msg.textRecipients?.length
      ? msg.textRecipients.map(row => row.recipientId)
      : direct ? [recipientIdForPeer(direct)] : [];
    if (!recipients.length) return;
    // Exactly-once means the stable id survives retry. If an earlier attempt
    // did arrive but its receipt died, the receiver's durable dedupe turns
    // this into another ACK rather than a second bubble.
    const normalized = normalizePastedText(msg.text);
    const retryMsg: ChatMessage = { ...msg, text: normalized };
    setSession(s => ({
      ...s,
      messages: s.messages.map(m => {
        if (m.id !== messageId) return m;
        const rows = recipients.map(recipientId => {
          const previous = m.textRecipients?.find(row => row.recipientId === recipientId);
          return { ...previous, recipientId, state: 'pending' as const, progress: 0, error: undefined, completedAt: undefined };
        });
        return { ...m, text: normalized, delivery: undefined, textRecipients: rows };
      }),
    }));
    await Promise.all(recipients.map(recipientId => queueReliableText(retryMsg, recipientId)));
  };

  /**
   * A peer that reloaded lost the bytes of a file we sent them and is asking
   * us to re-send it. Uses retained memory or the local durable File;
   * otherwise we tell them honestly it's gone (resend_unavailable) so
   * their card fails cleanly instead of spinning forever.
   */
  const handleResendRequest = async (messageId: string, pm: PeerManager) => {
    const msg = getMessages().find(m => m.id === messageId);
    // Classic path: original sender serving an original recipient. Sync path:
    // a room peer we offered/synced history to asks for bytes behind a
    // metadata bubble we disclosed — serving them is the honest completion
    // of that disclosure (room membership is the trust boundary; the bytes
    // are room content). This also covers files this device RECEIVED and
    // still holds, so any history-holding peer can serve, not just authors.
    const classicServe = msg?.sender === 'me' && !!pm.boundId
      && messagePeerIds(msg, getPeer()?.boundId).includes(pm.boundId);
    const syncServe = !!pm.boundId && outgoingSyncs.current.has(pm);
    const authorized = !!pm.boundId && (classicServe || syncServe);
    if (!msg?.attachment) {
      // This device simply does not know the bubble. The requester already
      // holds the id (it is their own history), so the honest negative
      // leaks nothing — and it ends their wait fast instead of leaving the
      // full no-answer timeout to run.
      if (authorized) {
        try { await pm.send(JSON.stringify({ kind: 'resend_unavailable', id: messageId })); } catch { /* channel gone */ }
      }
      return;
    }
    if (!authorized) return;
    const rid = pm.boundId;
    const wireId = msg.attachment.transferIds?.[rid] || msg.attachment.id;
    // Automatic recovery and repeated requests must not compete for the
    // same transfer's controller and acknowledgement waiter.
    const opId = messageId + ':' + rid;
    if (activeRecipientOps.current.has(opId) || pm.isSendLoopActive(wireId)) return;
    activeRecipientOps.current.add(opId);
    try {
    const resendRoomId = deps.getRoomId();
    const source = await sourceFor(msg)
      ?? (resendRoomId && msg.attachment ? await getReceivedFile(resendRoomId, msg.attachment.id, msg.attachment.checksum, msg.attachment.size) : null);
    const file = source ? fileForResend(source, msg) : null;
    if (!file) {
      try { await pm.send(JSON.stringify({ kind: 'resend_unavailable', id: messageId })); } catch { /* channel gone */ }
      return;
    }
    const update = (state: 'waiting' | 'sent' | 'interrupted') => {
      const terminal = state === 'sent' || state === 'interrupted';
      if (msg.attachment?.recipients && rid) {
        setSession(s => ({ ...s, messages: s.messages.map(m => m.id === messageId ? withRecipientState(m, rid, { state: state === 'interrupted' ? 'failed' : state, error: state === 'interrupted' ? 'interrupted' : undefined, retryable: state === 'interrupted', progress: state === 'sent' ? 1 : 0, completedAt: terminal ? Date.now() : undefined }) : m) }));
      } else if (state === 'interrupted') markTransferInterrupted(messageId);
      else updateMessageAttachment(messageId, { status: state === 'sent' ? 'complete' : state, progress: state === 'sent' ? 1 : 0, completedAt: state === 'sent' ? Date.now() : undefined });
    };
    update('waiting');
    const partnerMsg: ChatMessage = {
      ...msg,
      sender: 'partner',
      attachment: { ...msg.attachment, id: wireId, recipients: undefined, transferIds: undefined, status: 'waiting', progress: 0 }
    };
    try {
      try {
        await pm.resumeTransfer(JSON.stringify(partnerMsg), file, wireId);
      } catch (error) {
        // A relay can return before EOF proof times out. One renegotiation
        // fills the chunks missed during the outage; it never retries cancel.
        if (!(error instanceof TransferInterruptedError) || !pm.isReady()) throw error;
        await pm.resumeTransfer(JSON.stringify(partnerMsg), file, wireId);
      }
      update('sent');
    } catch (e) {
      if (e instanceof TransferInterruptedError) {
        update('interrupted');
      } else if (!(e instanceof TransferCancelledError)) {
        try { await pm.send(JSON.stringify({ kind: 'resend_unavailable', id: messageId })); } catch { /* noop */ }
      }
    }
    } finally { activeRecipientOps.current.delete(opId); }
  };

  const retryTransfer = async (messageId: string) => {
    const msg = getRenderMessages().find(m => m.id === messageId);
    if (!msg?.attachment) return;
    // Receiver-side byte retrieval: the peer said it no longer holds the
    // bytes, or this bubble is a metadata-only placeholder (synced history,
    // or a reload restore the user is retrying) — ask for them now. The
    // retrieve state machine owns the asking: candidate order, provable
    // advancement, bounded waiting, honest terminal failure. It runs BEFORE
    // the single-peer resolution below on purpose: the whole point of the
    // chain is that the original sender may be gone while another room peer
    // still holds the bytes. Synced copies of OWN files take the same path —
    // their bytes live on room peers this device no longer holds either.
    // For a checksum mismatch the partial receive must be discarded so the
    // resend restarts from zero instead of the corrupted position.
    if ((msg.sender === 'partner' || msg.synced) && (
      msg.attachment.note === 'resend-unavailable'
      || msg.attachment.note === 'resend-unreachable'
      || msg.attachment.note === 'resend-no-answer'
      || msg.attachment.status === 'restoring'
      || msg.attachment.status === 'requesting'
      || msg.attachment.note === 'checksum-mismatch'
    )) {
      if (pendingRetrieves.current.has(messageId)) return; // one tap = one attempt; the timer owns the wait
      if (msg.attachment.note === 'checksum-mismatch') {
        clearTransferState(msg.attachment.id);
        diag('transfer.restart', true, msg.attachment.name);
      }
      // The tap is consent to receive exactly these bytes: the serve's
      // offer would ask the same question a second time, so it is answered
      // automatically — scoped to this transfer id, once, on a short leash.
      void askNextRetrieveCandidate(messageId, true);
      return;
    }
    const participantId = msg.sender === 'partner' ? msg.senderParticipantId : messagePeerIds(msg, getPeer()?.boundId)[0];
    const pm = participantId ? getPeerForRecipient(participantId) : getPeer();
    if (!pm) return;
    const generation = runtimeGeneration.current;
    // A new explicit Retry clears an earlier cancellation before restoring
    // bytes; a NEW Cancel during the await still wins below.
    const attempt = (msg.attachment.attempt ?? 0) + 1;
    const progress = msg.attachment.status === 'cancelled' ? 0 : msg.attachment.progress || 0;
    updateMessageAttachment(messageId, { status: 'resuming', progress, attempt });
    const file = await sourceFor(msg);
    if (generation !== runtimeGeneration.current || getMessages().find(m => m.id === messageId)?.attachment?.status === 'cancelled') return;
    if (!file) {
      updateMessageAttachment(messageId, { status: 'failed', note: msg.sender === 'me' ? 'source-unavailable' : msg.attachment.note });
      return;
    }

    const partnerMsg: ChatMessage = {
      ...msg,
      sender: 'partner',
      attachment: { ...msg.attachment, status: 'waiting', progress, attempt }
    };
    try {
      await pm.resumeTransfer(JSON.stringify(partnerMsg), file, msg.attachment.id);
      if (generation !== runtimeGeneration.current || getMessages().find(m => m.id === messageId)?.attachment?.status === 'cancelled') return;
      updateMessageAttachment(messageId, { status: 'complete', progress: 1, completedAt: Date.now() });
    } catch (e) {
      if (e instanceof TransferInterruptedError) {
        markTransferInterrupted(messageId);
      } else if (!(e instanceof TransferCancelledError)) {
        updateMessageAttachment(messageId, { status: 'failed' });
      }
    }
  };

  /**
   * Cancel an in-flight file transfer. Works from either side: the local
   * bubble flips to 'cancelled' immediately, the send loop (if ours) stops,
   * and the peer is told via an encrypted control packet.
   */
  const cancelTransfer = (messageId: string) => {
    const msg = getRenderMessages().find(m => m.id === messageId);
    if (!msg?.attachment) return;
    const participantId = msg.sender === 'partner' ? msg.senderParticipantId : messagePeerIds(msg, getPeer()?.boundId)[0];
    const pm = participantId ? getPeerForRecipient(participantId) : getPeer();
    if (!pm) return;
    const st = msg.attachment.status;
    if (st !== 'preparing' && st !== 'sending' && st !== 'receiving' && st !== 'interrupted' && st !== 'resuming' && st !== 'waiting' && st !== 'paused') return;
    finishTransferRecord(msg.attachment.id, 'sent', 0, 'cancelled', { name: msg.attachment.name, kind: 'file' });
    updateMessageAttachment(messageId, { status: 'cancelled', note: undefined, waitingReason: undefined });
    pm.cancelTransfer(msg.attachment.id);
  };

  /** Pause/resume the addressed upload, keeping the same send loop. In a
   *  fan-out the recipient id selects exactly one leg; without it the classic
   *  single-recipient card keeps its one obvious control. */
  const setTransferPaused = (messageId: string, paused: boolean, recipientId?: string) => {
    const msg = getRenderMessages().find(m => m.id === messageId);
    const attachment = msg?.attachment;
    if (!msg || !attachment) return;
    if (!recipientId && attachment.status !== (paused ? 'sending' : 'paused')) return;
    if (!recipientId && attachment.recipients && attachment.recipients.length !== 1) return;
    const recipient = recipientId
      ? attachment.recipients?.find(r => r.recipientId === recipientId)
      : attachment.recipients?.[0];
    if (recipientId && !recipient) return;
    if (recipient && recipient.state !== (paused ? 'sending' : 'paused')) return;
    const participantId = recipient?.recipientId ?? messagePeerIds(msg, getPeer()?.boundId)[0];
    const pm = participantId ? getPeerForRecipient(participantId) : getPeer();
    const wireId = recipient ? attachment.transferIds?.[recipient.recipientId] : attachment.id;
    if (!pm || !wireId) return;
    if (!paused && !pm.isSendLoopActive(wireId)) {
      if (recipient) void retryRecipient(messageId, recipient.recipientId, true);
      else void retryTransfer(messageId);
      return;
    }
    pm[paused ? 'pauseTransfer' : 'resumeTransferById'](wireId);
    const state = paused ? 'paused' : 'sending';
    if (recipient) setSession(s => ({ ...s, messages: s.messages.map(m => m.id === messageId ? withRecipientState(m, recipient.recipientId, { state }) : m) }));
    else updateMessageAttachment(messageId, { status: state });
  };
  const pauseTransfer = (messageId: string, recipientId?: string) => setTransferPaused(messageId, true, recipientId);
  const resumeTransferById = (messageId: string, recipientId?: string) => setTransferPaused(messageId, false, recipientId);

  /** Live rolling-window speed for an in-flight transfer (MessageCard). */
  const transferSpeedFor = useCallback((transferId: string) => {
    const reading = lastSpeedReadings.current.get(transferId);
    return reading && Date.now() - reading.progressAt < SPEED_IDLE_MS ? reading : null;
  }, []);

  const clearRuntimeState = useCallback(() => {
    runtimeGeneration.current++;
    const closingRoomId = deps.getRoomId();
    // A closed/expired room must not leave an immortal queue behind. Rows for
    // a live room survive reloads precisely because this teardown path is not
    // run on reload — it only runs when the session itself is deliberately
    // reset or the server says the room is gone.
    if (closingRoomId) {
      void deleteMessageOutboxRoom(closingRoomId);
      void deleteMessageInboxRoom(closingRoomId);
    }
    for (const timer of outboxTimers.current.values()) clearTimeout(timer);
    outboxTimers.current.clear();
    for (const timer of acceptanceReceiptTimers.current.values()) clearTimeout(timer);
    acceptanceReceiptTimers.current.clear();
    outboxLanes.current.clear();
    outboxActiveSends.current.clear();
    incomingReliable.current.clear();
    incomingReliableChains.current.clear();
    pendingFilesRef.current.clear();
    fileOfferStates.current.clear();
    cancelledRecipients.current.clear();
    activeRecipientOps.current.clear();
    receivedIdsRef.current.clear();
    progressRef.current.clear();
    pushBuffersRef.current.clear();
    receivedIntegrityRef.current.clear();
    localRestores.current.clear();
    for (const pending of pendingRetrieves.current.values()) { if (pending.timer) clearTimeout(pending.timer); }
    pendingRetrieves.current.clear();
    retrieveNegativePeers.current.clear();
  }, []);

  /**
   * Retry ONE failed recipient of a multi-recipient message. The content is
   * resent ONLY to this recipient — a fresh wire transfer id is minted so
   * the receiver's reassembly is clean; recipients that already succeeded
   * are never touched (idempotent by recipient id on the logical message).
   */
  const retryRecipient = async (messageId: string, recipientId: string, resume = false): Promise<void> => {
    const msg = getMessages().find(m => m.id === messageId);
    if (!msg) return;
    const recs = msg.attachment?.recipients ?? msg.textRecipients;
    const rec = recs?.find(r => r.recipientId === recipientId);
    if (!rec || (!resume && rec.state !== 'failed' && rec.state !== 'cancelled')) return;
    const opId = messageId + ':' + recipientId;
    if (activeRecipientOps.current.has(opId)) return;
    activeRecipientOps.current.add(opId);
    const generation = runtimeGeneration.current;
    try {
    cancelledRecipients.current.delete(messageId + ':' + recipientId);
    const attempt = (msg.attachment?.attempt ?? 0) + (resume ? 0 : 1);
    if (msg.attachment && !resume) updateMessageAttachment(messageId, { attempt });
    const setRecipientState = (patch: Partial<RecipientTransferPatch>) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          if (m.id !== messageId) return m;
          return withRecipientState(m, recipientId, patch);
        })
      }));
    };
    if (!msg.attachment) {
      // Text retry keeps the stable id and re-enters the durable lane. Minting
      // a replacement id would hide an ambiguous delivery instead of letting
      // receiver dedupe make it exactly-once.
      await queueReliableText(msg, recipientId);
      return;
    }
    const file = msg.attachment ? await sourceFor(msg) : undefined;
    if (generation !== runtimeGeneration.current || cancelledRecipients.current.has(opId)) return;
    if (msg.attachment && !file) {
      setRecipientState({ state: 'failed', error: 'source-unavailable', retryable: false, completedAt: Date.now() });
      return;
    }
    setRecipientState({ state: 'waiting', progress: resume ? rec.progress : 0, error: undefined, startedAt: Date.now() });
    const ok = await schedulerRef.current.enqueue({
      opId: messageId + ':' + recipientId,
      recipientId,
      lane: 'control', // byte concurrency is bounded inside PeerManager, after consent
      run: async () => {
        const pm = await getOrCreateLink(recipientId);
        if (generation !== runtimeGeneration.current) return;
        if (cancelledRecipients.current.has(messageId + ':' + recipientId)) return;
        if (!pm) {
          setRecipientState({ state: 'failed', error: 'unavailable', completedAt: Date.now(), retryable: true });
          return;
        }
        const wireId = resume && msg.attachment?.transferIds?.[recipientId] || crypto.randomUUID();
        setSession(s => ({
          ...s,
          messages: s.messages.map(m => {
            if (m.id !== messageId || !m.attachment?.transferIds) return m;
            return { ...m, attachment: { ...m.attachment, transferIds: { ...m.attachment.transferIds, [recipientId]: wireId } } };
          })
        }));
        const myAttachment = msg.attachment
          ? { ...msg.attachment, id: wireId, url: undefined, recipients: undefined, transferIds: undefined, waitingReason: undefined, attempt, status: file ? 'waiting' as const : msg.attachment.status }
          : undefined;
        const payloadMsg: ChatMessage = { ...msg, sender: 'partner', attachment: myAttachment, textRecipients: undefined };
        try {
          if (resume && file) {
            await pm.resumeTransfer(JSON.stringify(payloadMsg), file, wireId);
          } else {
          await pm.send(JSON.stringify(payloadMsg));
          if (cancelledRecipients.current.has(messageId + ':' + recipientId)) { pm.cancelTransfer(wireId); return; }
          if (file && myAttachment) await pm.sendFile(file, wireId);
          }
          if (cancelledRecipients.current.has(opId)) return;
          setRecipientState({ state: 'sent', progress: 1, completedAt: Date.now() });
        } catch (e) {
          if (e instanceof TransferInterruptedError) {
            setRecipientState({ state: 'failed', error: 'interrupted', completedAt: Date.now(), retryable: true });
          } else if (e instanceof TransferCancelledError) {
            setRecipientState({ state: 'cancelled', error: e.reason === 'expired' ? 'offer-expired' : e.reason === 'declined' ? 'offer-declined' : undefined, completedAt: Date.now() });
          } else {
            setRecipientState({ state: 'failed', error: (e as Error)?.message?.slice(0, 80), completedAt: Date.now(), retryable: true });
          }
        }
      },
    });
    if (!ok) setRecipientState({ state: 'cancelled', completedAt: Date.now() });
    } finally { activeRecipientOps.current.delete(opId); }
  };

  /** Delete this device's copy of one message. Local only, on purpose: a
   *  frameless "delete" that implied recall would be a lie the wire cannot
   *  keep. */
  const deleteLocalMessage = (messageId: string): void => {
    if (!messageId) return;
    const message = getMessages().find(m => m.id === messageId);
    const roomId = deps.getRoomId();
    if (roomId && message?.attachment) void deleteReceivedFile(roomId, message.attachment.id);
    if (roomId && message?.attachment) localRestores.current.delete(`${roomId}/${message.attachment.id}`);
    if (message?.attachment?.url) revokeTrackedObjectUrl(message.attachment.url);
    setSession(s => ({ ...s, messages: s.messages.filter(m => m.id !== messageId) }));
  };

  setRoomHopSender((link) => {
    const direct = getPeer();
    if (!direct || direct.isDestroyed()) return false;
    direct.sendHop(link);
    return true;
  });
  const onTyping = (_listener: (state: 'start' | 'stop') => void): (() => void) => () => {};
  const sendTyping = (state: 'start' | 'stop'): void => {
    const targets = getRecipients();
    const told = new Set<string>();
    const direct = getPeer();
    if (direct && !direct.isDestroyed() && (!targets.length || targets.includes(direct.boundId ?? ''))) {
      if (direct.boundId) told.add(direct.boundId);
      try { direct.sendTyping(state); } catch { /* channel closed; TTL covers it */ }
    }
    for (const e of roomRoster.otherEntries()) {
      if (targets.length && !targets.includes(e.id)) continue;
      if (told.has(e.id)) continue;
      const pm = getPeerForRecipient(e.id);
      if (!pm) continue;
      try { pm.sendTyping(state); } catch { /* best-effort */ }
    }
  };

  /** Toggle our reaction under one message. Reactions are room-wide and
   *  attach to the message id (shared on the wire), so they land on every
   *  device's copy of that bubble regardless of who sent it. Returns nothing
   *  — the local toggle is instant, the wire is best-effort. */
  const reactToMessage = (messageId: string, emoji: string): void => {
    if (!messageId || emoji.length < 1 || emoji.length > 8) return;
    const msg = getRenderMessages().find(m => m.id === messageId);
    if (!msg) return;
    const mine = msg.reactions?.[emoji]?.mine ?? false;
    const on = !mine;
    setSession(s => ({
      ...s,
      messages: s.messages.map(m => m.id === messageId
        ? { ...m, reactions: applyReaction(m.reactions, emoji, { mine: on }) }
        : m),
    }));
    // Fan the toggle out to every live link — the classic single peer, plus
    // each seated participant in a multi-device room. Deduplicated by bound
    // id so a recipient never hears the same reaction twice.
    const told = new Set<string>();
    const direct = getPeer();
    const audience = new Set(messagePeerIds(msg, direct?.boundId));
    if (direct?.boundId && audience.has(direct.boundId) && !direct.isDestroyed()) {
      if (direct.boundId) told.add(direct.boundId);
      try { direct.sendReaction(messageId, emoji, on); } catch { /* best-effort */ }
    }
    for (const e of roomRoster.otherEntries()) {
      if (told.has(e.id) || !audience.has(e.id)) continue;
      const pm = getPeerForRecipient(e.id);
      if (!pm) continue;
      try { pm.sendReaction(messageId, emoji, on); } catch { /* best-effort */ }
    }
  };

  /** Edit one of OUR OWN messages in place. The whole new text travels —
   *  never a diff — so every device converges to one truthful state however
   *  the frames interleave. Only text messages can be edited (an attachment
   *  is bytes, not words); only the author edits. */
  const editMessage = (messageId: string, rawText: string): void => {
    const text = normalizePastedText(rawText);
    if (!text) return;
    if (new Blob([text]).size > MAX_TEXT_BYTES) return;
    const msg = getRenderMessages().find(m => m.id === messageId);
    if (!msg || msg.sender !== 'me' || msg.attachment) return;
    if (msg.text === text) return;
    const editedAt = Date.now();
    setSession(s => ({
      ...s,
      messages: s.messages.map(m => m.id === messageId ? { ...m, text, editedAt } : m),
    }));
    // Same fan-out as a reaction: every live link that holds this message.
    const told = new Set<string>();
    const direct = getPeer();
    const audience = new Set(messagePeerIds(msg, direct?.boundId));
    if (direct?.boundId && audience.has(direct.boundId) && !direct.isDestroyed()) {
      told.add(direct.boundId);
      try { direct.sendMessageEdit(messageId, text, editedAt); } catch { /* best-effort */ }
    }
    for (const e of roomRoster.otherEntries()) {
      if (told.has(e.id) || !audience.has(e.id)) continue;
      const pm = getPeerForRecipient(e.id);
      if (!pm) continue;
      try { pm.sendMessageEdit(messageId, text, editedAt); } catch { /* best-effort */ }
    }
  };

  /** Cancel ONE recipient's leg of a multi-recipient message. Other legs
   *  keep moving; a slow device never holds the others hostage. */
  const cancelRecipient = (messageId: string, recipientId: string): void => {
    cancelledRecipients.current.add(messageId + ':' + recipientId);
    schedulerRef.current.cancelOp(messageId + ':' + recipientId);
    const pm = getPeerForRecipient(recipientId);
    const msg = getRenderMessages().find(m => m.id === messageId);
    const wireId = msg?.attachment?.transferIds?.[recipientId];
    if (pm && wireId) pm.cancelTransfer(wireId);
    if (!msg?.attachment) {
      const roomId = deps.getRoomId();
      if (roomId) void (async () => {
        const row = (await listMessageOutbox(roomId, recipientId)).find(item => item.messageId === messageId);
        if (row) {
          clearOutboxTimer(row.key);
          await deleteMessageOutbox(row.key, roomId, recipientId);
        }
      })();
    }
    setSession(s => ({
      ...s,
      messages: s.messages.map(m => {
        if (m.id !== messageId) return m;
        const rs = m.attachment?.recipients ?? m.textRecipients;
        if (!rs) return m;
        const recipient = rs.find(recipient => recipient.recipientId === recipientId);
        return recipient && ['pending', 'waiting', 'sending', 'paused'].includes(recipient.state)
          ? withRecipientState(m, recipientId, { state: 'cancelled', completedAt: Date.now() }) : m;
      })
    }));
  };

  return {
    updateMessageAttachment,
    wirePeerHandlers,
    handleChannelOpen,
    handlePushMessage,
    sendMessage,
    retryText,
    retryTransfer,
    cancelTransfer,
    pauseTransfer,
    resumeTransferById,
    transferSpeedFor,
    clearRuntimeState,
    flushPendingOutbox,
    setPcm,
    retryRecipient,
    cancelRecipient,
    reactToMessage,
    editMessage,
    deleteLocalMessage,
    sendTyping,
    onTyping,
  };
}
