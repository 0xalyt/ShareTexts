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

import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { SessionState, ChatMessage } from '../../types';
import { TransferCancelledError, TransferInterruptedError, hasSendProgress, chunkCountForSize, sendQueueDepth, clearTransferState } from '../webrtc';
import type { PeerManager } from '../webrtc';
import { diag } from '../diag';
import { speedTrackerFor, dropSpeedTracker } from '../speedEngine';
import { beginTransferRecord, finishTransferRecord } from '../transferMetrics';
import { productEvent } from '../telemetry';
import { createAttachmentUrl, revokeAttachmentUrl } from '../attachmentUrls';
import { noteCompletedItem } from '../completedItems';
import { saveSendable, getSendable, deleteSendable, saveTransferState, deleteTransferState, saveReceivedFile, getReceivedFile, deleteReceivedFile } from '../transferStore';
import { sanitizeFilename, sanitizeDeviceName } from '../utils';
import { recordTransferBytes } from '../pairing';
import { normalizePastedText } from '../textFidelity';
import { sha256Hex } from './fileIntegrity';
import { ReceivedFileIntegrity } from './receivedFileIntegrity';
// Multi-device fan-out: one logical share → N independent per-recipient
// transfers, scheduled through a bounded bulk-lane scheduler so a big send
// never opens dozens of encryption pipelines at once (and text keeps its
// own fast lane).
import { TransferScheduler } from '../transferScheduler';
import { roomRoster as defaultRoster, type RoomRoster } from '../roomRoster';
import { withRecipientReceipt, withRecipientState } from '../recipientState';
import { messagePeerIds } from '../roomTabs';
import type { RecipientTransfer } from '../../types';
import { addFileOffer, removeFileOffer } from '../fileOffers';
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
  sendMessage(text: string, attachment?: ChatMessage['attachment'], file?: File, batchIndex?: number): Promise<void>;
  retryText(messageId: string): Promise<void>;
  retryTransfer(messageId: string): Promise<void>;
  cancelTransfer(messageId: string): void;
  pauseTransfer(messageId: string): void;
  resumeTransferById(messageId: string): void;
  transferSpeedFor(transferId: string): { bytesPerSec: number; etaSec: number | null } | null;
  /** Clear all per-session runtime maps (reset path). */
  clearRuntimeState(): void;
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
  /** Rolling speed readings per transfer, consumed by MessageCard rows. */
  const lastSpeedReadings = useRef<Map<string, { bytesPerSec: number; etaSec: number | null; progressAt: number }>>(new Map());
  /** Fixed chunk grid of the wire protocol (mirrors webrtc.ts CHUNK_SIZE). */
  const CHUNK_BYTES = 128 * 1024;
  const SPEED_IDLE_MS = 3000;
  // In-memory File references for failed transfers, so "Retry" can resend
  // the actual bytes. Files aren't serializable (JSON.stringify drops them),
  // so they can't live on the message; this map is keyed by message id and
  // cleared when the session resets.
  const pendingFilesRef = useRef<Map<string, File>>(new Map());
  // Control frames can overtake metadata on the separate channels.
  const fileOfferStates = useRef(new Map<string, 'waiting' | 'receiving' | 'cancelled'>());
  const sourceFor = async (message: ChatMessage) => pendingFilesRef.current.get(message.id)
    ?? (message.attachment ? await getSendable(message.attachment.id) : null);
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
          console.error('Could not persist received file bytes — a reload will need a re-send', message.attachment!.id);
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
          const url = createAttachmentUrl(blob);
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
          const url = createAttachmentUrl(blob);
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
          console.error('Push file assembly failed', e);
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

  const wirePeerHandlers = (pm: PeerManager) => {
    const senderId = () => pm.boundId ?? (roomRoster.otherEntries().length === 1 ? roomRoster.otherEntries()[0].id : undefined);
    const offerStatus = (transferId: string, status: 'waiting' | 'receiving' | 'cancelled') => {
      fileOfferStates.current.set(transferId, status);
      setSession(s => ({ ...s, messages: s.messages.map(m => {
        const recipientId = Object.entries(m.attachment?.transferIds ?? {}).find(([, id]) => id === transferId)?.[0];
        if (recipientId) return withRecipientState(m, recipientId, { state: status === 'receiving' ? 'sending' : status });
        return m.attachment?.id === transferId ? { ...m, attachment: { ...m.attachment, status } } : m;
      }) }));
    };
    pm.onFileOffer = (offer, respond) => {
      offerStatus(offer.transferId, 'waiting');
      addFileOffer({ ...offer, name: sanitizeFilename(offer.name), sender: sanitizeDeviceName(pm.remoteDisplayName || roomRoster.get(senderId() ?? '')?.name || ''), respond });
    };
    pm.onFileOfferEnd = (transferId, accepted) => {
      removeFileOffer(transferId);
      offerStatus(transferId, accepted ? 'receiving' : 'cancelled');
    };
    pm.onFileOfferWait = (transferId) => offerStatus(transferId, 'waiting');
    const previousHello = pm.onHello;
    pm.onHello = (name, platform) => {
      const id = senderId();
        if (id) {
          roomRoster.setDisplayName(id, sanitizeDeviceName(name), platform);
          roomRoster.setLink(id, 'connected'); // authenticated hello is real proof this participant returned
        }
      previousHello?.(name, platform);
    };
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
        if (parsed.kind === 'resend_unavailable') { updateMessageAttachment(parsed.id, { status: 'failed', note: 'resend-unavailable' }); return; }
        // OD-4: typing is a control frame, never content. Nothing is stored or
        // logged; the receiver keeps it only as long as its TTL allows.
        if (parsed.kind === 'typing') {
          if (parsed.state === 'start' || parsed.state === 'stop') {
            receiveTyping(parsed.state);
          }
          return;
        }
        if (parsed.id && parsed.sender) {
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
            // A peer's 'sending' is our 'receiving'.
            // Sanitize the sender-provided filename to prevent path traversal,
            // control characters, and other injection vectors.
            const incoming = parsed.attachment && ['sending', 'preparing', 'resuming'].includes(parsed.attachment.status)
              ? { ...parsed, attachment: { ...parsed.attachment, attempt, status: 'receiving', name: sanitizeFilename(parsed.attachment.name || 'file') } }
              : parsed.attachment ? { ...parsed, attachment: { ...parsed.attachment, attempt, name: sanitizeFilename(parsed.attachment.name || 'file') } } : parsed;
            if (incoming.attachment && fileOfferStates.current.has(incoming.attachment.id)) incoming.attachment.status = fileOfferStates.current.get(incoming.attachment.id);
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
            // retry must restore receiving controls, not keep Cancelled.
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
                    || parsed.attachment.id !== m.attachment.id
                    || (attempt > (m.attachment.attempt ?? 0) && m.attachment.status !== 'complete');
                  return {
                    ...m,
                    attachment: {
                      ...m.attachment,
                      ...parsed.attachment,
                      ...(restarted ? { url: undefined, verified: undefined, note: undefined, completedAt: undefined } : {}),
                      status: restarted ? 'receiving' : m.attachment.status,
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
      // Throttle to ~1% steps: every chunk otherwise triggers a full React
      // re-render + scrollIntoView, which drags large transfers to a crawl.
      const last = progressRef.current.get(transferId) ?? -1;
      if (pct - last < 0.01 && pct < 1) return;
      progressRef.current.set(transferId, pct);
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
          console.error('Could not persist the receive progress floor — resume diagnostics lose their backing');
        }
      });
      setSession(s => ({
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
                ...(m.attachment.status === 'waiting' ? { status: 'receiving' as const } : {}),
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
      }));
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
      const url = createAttachmentUrl(finalBlob);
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

    // The peer confirmed one of our messages arrived.
    pm.onReceipt = (messageId) => {
      const message = getMessages().find(message => message.id === messageId);
      if (message && withRecipientReceipt(message, senderId(), false) !== message) {
        noteCompletedItem(messageId, false, deps.getRoomId());
      }
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === messageId ? withRecipientReceipt(m, senderId(), false) : m)
      }));
    };

    // Installed for EVERY link, including peers added after the first pair.
    pm.onSeen = (messageId) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === messageId ? withRecipientReceipt(m, senderId(), true) : m)
      }));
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

    // The peer cancelled a transfer (or cancelled ours mid-send). Mark the
    // matching bubble cancelled on this side too.
    pm.onCancel = (transferId) => {
      finishTransferRecord(transferId, 'received', 0, 'cancelled', { kind: 'file' });
      void deleteTransferState(transferId);
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => {
          if (m.attachment?.id === transferId) {
            return { ...m, attachment: { ...m.attachment, status: 'cancelled' } };
          }
          return m;
        })
      }));
    };

    // Protocol HASH_VERIFY arriving on its own (control channel): stash it on
    // the attachment like the metadata-borne checksum, and if the file already
    // finished unverified, verify immediately with the bytes we hold.
    pm.onFileHash = (transferId, sha256) => {
      receivedIntegrityRef.current.checksum(transferId, sha256);
    };

    // Transfer queue: the peer's queue freed a slot for this transfer —
    // flip our bubble from 'Waiting…' to a live percentage.
    pm.onQueuedSendStart = (transferId) => {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.attachment?.id === transferId && m.attachment.status === 'waiting'
          ? { ...m, attachment: { ...m.attachment, status: 'receiving', startedAt: Date.now() } }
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
          if (rid) return withRecipientState(m, rid, { state: 'sending', startedAt: Date.now() });
          return m.attachment?.id === transferId && m.attachment.status === 'waiting'
            ? { ...m, attachment: { ...m.attachment, status: 'sending', startedAt: Date.now() } } : m;
        }),
      }));
    };
  };

  const handleChannelOpen = async (pm: PeerManager) => {
    const roomId = deps.getRoomId();
    const restored = await restoreReceivedMessages();
    if (deps.getRoomId() !== roomId || pm.isDestroyed()) return;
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
      if (m.sender === 'partner' && (m.attachment?.status === 'complete' || !m.attachment)) {
        pm.sendReceipt(m.id);
      }
      // Restored files we received but no longer hold bytes for: ask the
      // peer to re-send them now that the channel is open.
      if (m.sender === 'partner' && m.attachment?.status === 'restoring' && !restored.has(m.id)) {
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
          attachment: { ...a, status: 'sending', progress: a.progress }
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
      updateMessageAttachment(msgId, { url: createAttachmentUrl(file) });
      const persisted = await saveSendable(attachment.id, file);
      // Same durability truth as the single-recipient path: the fan-out
      // proceeds either way, but a refresh can only resume what persisted.
      if (!persisted) {
        diag('transfer.sendable_unpersisted', false, attachment.id.slice(0, 8));
        console.error('Could not persist the file bytes — a refresh will lose resume for this send', attachment.id);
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
            ? { ...baseAttachment, id: wireId, checksum, url: undefined, status: file ? 'sending' as const : baseAttachment.status }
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

  // A synchronous queue acknowledgement releases the draft, not the later
  // transfer promise. A missing destination never acknowledges a no-op.
  const sendMessage = async (rawText: string, attachment?: ChatMessage['attachment'], file?: File, batchIndex = 0, onQueued?: () => void) => {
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
        if (e.link !== 'offline') rids.push(e.id);
      }
    }
    if (rids.length >= 1) {
      await sendToRecipients(normalizePastedText(rawText), attachment, file, rids, onQueued);
      return;
    }
    if (!pm) return;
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
      // Multi-file queue: files beyond the 3 concurrent slots start as
      // 'Waiting…' until their slot frees (onLocalQueueStart flips locally,
      // the queued_start control packet flips the peer's bubble). Batch
      // position decides because the whole batch's sendMessage calls run
      // before any transfer acquires a slot — the live depth is 0 for all.
      attachment: attachment ? { ...attachment, status: file ? (batchIndex + sendQueueDepth() >= 3 ? 'waiting' : 'preparing') : 'complete' } : undefined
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
          console.error('Could not persist the file bytes — a refresh will lose resume for this send', attachment!.id);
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
      const localUrl = createAttachmentUrl(file);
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

      // Queued files KEEP 'Waiting…' — their send loop is parked in the slot
      // queue, and onLocalQueueStart flips the bubble the moment a slot
      // frees. Only files that own a slot right now move to 'sending'.
      if (msg.attachment?.status !== 'waiting') {
        updateMessageAttachment(msg.id, { status: 'sending', startedAt: Date.now() });
      }

      // The peer's bubble must mirror ours: a queued file arrives as
      // 'waiting' (so their card renders Waiting… too), and the queued_start
      // control packet flips it to 'receiving' when the transfer actually
      // leaves the queue.
      const partnerMsg = { ...msg, sender: 'partner', attachment: { ...msg.attachment!, status: msg.attachment!.status === 'waiting' ? 'waiting' : 'sending' } };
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

    // Plain text: metadata (the text itself) goes immediately — no hash step.
    const partnerMsg = { ...msg, sender: 'partner' };
    const payload = JSON.stringify(partnerMsg);
    try {
      await pm.send(payload);
    } catch {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === msg.id ? { ...m, delivery: 'failed' } : m)
      }));
    }
  };

  /**
   * Re-send a failed text message. The original bubble is replaced by a
   * fresh message with a new id — the receiver dedupes by message id, so
   * re-sending the same id would be silently swallowed.
   */
  const retryText = async (messageId: string) => {
    const pm = getPeer();
    const msg = getRenderMessages().find(m => m.id === messageId);
    if (!pm || !msg) return;
    const fresh: ChatMessage = {
      id: crypto.randomUUID(),
      sender: 'me',
      text: normalizePastedText(msg.text),
      timestamp: Date.now()
    };
    setSession(s => ({
      ...s,
      messages: [...s.messages.filter(m => m.id !== messageId), fresh]
    }));
    try {
      await pm.send(JSON.stringify({ ...fresh, sender: 'partner' }));
    } catch {
      setSession(s => ({
        ...s,
        messages: s.messages.map(m => m.id === fresh.id ? { ...m, delivery: 'failed' } : m)
      }));
    }
  };

  /**
   * A peer that reloaded lost the bytes of a file we sent them and is asking
   * us to re-send it. Uses retained memory or the local durable File;
   * otherwise we tell them honestly it's gone (resend_unavailable) so
   * their card fails cleanly instead of spinning forever.
   */
  const handleResendRequest = async (messageId: string, pm: PeerManager) => {
    const msg = getMessages().find(m => m.id === messageId);
    if (!msg?.attachment || msg.sender !== 'me' || !pm.boundId
      || !messagePeerIds(msg, getPeer()?.boundId).includes(pm.boundId)) return;
    const rid = pm.boundId;
    const wireId = msg.attachment.transferIds?.[rid] || msg.attachment.id;
    // Automatic recovery and repeated requests must not compete for the
    // same transfer's controller and acknowledgement waiter.
    const opId = messageId + ':' + rid;
    if (activeRecipientOps.current.has(opId) || pm.isSendLoopActive(wireId)) return;
    activeRecipientOps.current.add(opId);
    try {
    const file = await sourceFor(msg);
    if (!file) {
      try { await pm.send(JSON.stringify({ kind: 'resend_unavailable', id: messageId })); } catch { /* channel gone */ }
      return;
    }
    const update = (state: 'sending' | 'sent' | 'interrupted') => {
      if (msg.attachment?.recipients && rid) {
        setSession(s => ({ ...s, messages: s.messages.map(m => m.id === messageId ? withRecipientState(m, rid, { state: state === 'interrupted' ? 'failed' : state, error: state === 'interrupted' ? 'interrupted' : undefined, retryable: state === 'interrupted', progress: state === 'sent' ? 1 : 0, completedAt: state === 'sending' ? undefined : Date.now() }) : m) }));
      } else if (state === 'interrupted') markTransferInterrupted(messageId);
      else updateMessageAttachment(messageId, { status: state === 'sent' ? 'complete' : state, progress: state === 'sent' ? 1 : 0, completedAt: state === 'sent' ? Date.now() : undefined });
    };
    update('sending');
    const partnerMsg: ChatMessage = {
      ...msg,
      sender: 'partner',
      attachment: { ...msg.attachment, id: wireId, recipients: undefined, transferIds: undefined, status: 'sending', progress: 0 }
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
    const participantId = msg.sender === 'partner' ? msg.senderParticipantId : messagePeerIds(msg, getPeer()?.boundId)[0];
    const pm = participantId ? getPeerForRecipient(participantId) : getPeer();
    if (!pm) return;
    // Receiver-side recovery: the peer said it no longer holds the bytes, or
    // we restored this file and never got it back — ask again now. For a
    // checksum mismatch the partial receive must be discarded so the resend
    // restarts from zero instead of the corrupted position.
    if (msg.sender === 'partner' && (msg.attachment.note === 'resend-unavailable' || msg.attachment.status === 'restoring' || msg.attachment.note === 'checksum-mismatch')) {
      if (msg.attachment.note === 'checksum-mismatch') {
        clearTransferState(msg.attachment.id);
        diag('transfer.restart', true, msg.attachment.name);
      }
      updateMessageAttachment(messageId, { status: 'restoring', note: undefined });
      try { await pm.send(JSON.stringify({ kind: 'resend_request', id: messageId })); } catch { /* channel gone */ }
      return;
    }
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
      attachment: { ...msg.attachment, status: 'sending', progress, attempt }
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
    if (st !== 'sending' && st !== 'receiving' && st !== 'interrupted' && st !== 'resuming' && st !== 'waiting' && st !== 'paused') return;
    finishTransferRecord(msg.attachment.id, 'sent', 0, 'cancelled', { name: msg.attachment.name, kind: 'file' });
    updateMessageAttachment(messageId, { status: 'cancelled' });
    pm.cancelTransfer(msg.attachment.id);
  };

  /** Pause/resume the addressed upload, keeping the same send loop. */
  const setTransferPaused = (messageId: string, paused: boolean) => {
    const msg = getRenderMessages().find(m => m.id === messageId);
    const attachment = msg?.attachment;
    if (!msg || !attachment || attachment.status !== (paused ? 'sending' : 'paused')) return;
    const recipient = attachment.recipients?.[0];
    if (attachment.recipients && attachment.recipients.length !== 1) return;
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
  const pauseTransfer = (messageId: string) => setTransferPaused(messageId, true);
  const resumeTransferById = (messageId: string) => setTransferPaused(messageId, false);

  /** Live rolling-window speed for an in-flight transfer (MessageCard). */
  const transferSpeedFor = useCallback((transferId: string) => {
    const reading = lastSpeedReadings.current.get(transferId);
    return reading && Date.now() - reading.progressAt < SPEED_IDLE_MS ? reading : null;
  }, []);

  const clearRuntimeState = useCallback(() => {
    runtimeGeneration.current++;
    pendingFilesRef.current.clear();
    fileOfferStates.current.clear();
    cancelledRecipients.current.clear();
    activeRecipientOps.current.clear();
    receivedIdsRef.current.clear();
    progressRef.current.clear();
    pushBuffersRef.current.clear();
    receivedIntegrityRef.current.clear();
    localRestores.current.clear();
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
          ? { ...msg.attachment, id: wireId, url: undefined, recipients: undefined, transferIds: undefined, attempt, status: file ? 'sending' as const : msg.attachment.status }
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
            setRecipientState({ state: 'cancelled', completedAt: Date.now() });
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
    if (message?.attachment?.url) revokeAttachmentUrl(message.attachment.url);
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

  /** Cancel ONE recipient's leg of a multi-recipient message. Other legs
   *  keep moving; a slow device never holds the others hostage. */
  const cancelRecipient = (messageId: string, recipientId: string): void => {
    cancelledRecipients.current.add(messageId + ':' + recipientId);
    schedulerRef.current.cancelOp(messageId + ':' + recipientId);
    const pm = getPeerForRecipient(recipientId);
    const msg = getRenderMessages().find(m => m.id === messageId);
    const wireId = msg?.attachment?.transferIds?.[recipientId];
    if (pm && wireId) pm.cancelTransfer(wireId);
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
    setPcm,
    retryRecipient,
    cancelRecipient,
    reactToMessage,
    deleteLocalMessage,
    sendTyping,
    onTyping,
  };
}
