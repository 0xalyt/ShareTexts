import { getSocket, type SignalingSocket } from './socket';
import { encryptText, decryptText, generateKey, decryptBinaryChunk } from './crypto';
import { uuidToBytes, bytesToUuid } from './binaryUtils';
import { createTransferChunkEncryptor, type TransferChunkEncryptor } from './transferChunkCrypto';
import { diag } from './diag';
import { logDebug, logError } from './logRedaction';
import { beginTransferRecord, finishTransferRecord, recordTransferProgress, setCurrentTransport } from './transferMetrics';
import { productEvent } from './telemetry';
import type { ChunkEnvelope } from './protocol';
import { setDataChannel } from './netStats';
import type { RelayBinaryAssembler } from './relayBinary';
import { currentDeviceKind } from './deviceKind';
import { filePreview, safeFilePreview, MAX_PENDING_FILE_OFFERS, type FileOffer } from './fileOffers';
import { deleteOpfsReceiveState, getOpfsReceiveState, saveOpfsReceiveState, sweepExpiredOpfsReceiveStates, type OpfsReceiveStateRecord } from './transferStoreLazy';
import {
  CHUNK_SIZE, MAX_TEXT_BYTES,
  TransferCancelledError,
  TransferInterruptedError,
  ackWaiters,
  chunkCountForSize,
  getAckedPosition,
  registerTransferStateHooks,
  sendProgress,
  type SendProgress,
  type TransferCancelReason,
} from './transferShared';
import { fileSendSlots, globalSendSlots } from './transferSlots';
import { emitTransferNotice, maybeRequestNotificationPermission } from './transferNotify';
import { getDeviceNameOverride } from './deviceNameOverride';

export {
  TransferCancelledError,
  TransferInterruptedError,
  chunkCountForSize,
  clearAllTransferState,
  clearTransferState,
  getAckedPosition,
  getPartialInfo,
  hasSendProgress,
} from './transferShared';
export { setDeviceNameOverride } from './deviceNameOverride';

const loadRelayCodec = () => import('./relayBinary');

type SignalData = { type: 'offer' | 'answer'; sdp: string } | { type: 'candidate'; candidate: RTCIceCandidateInit };

/** The on-the-wire chunk envelope (see protocol.ts). Text transfers use this
 *  JSON form; file transfers use the compact binary variant. */
export type TransferPayload = ChunkEnvelope;

let compatibleIceServers: RTCIceServer[] | undefined;

/**
 * ICE servers: Google STUN for direct NAT traversal, plus a free public TURN
 * relay (openrelay.metered.ca) so restrictive networks (symmetric NAT, hotel
 * Wi-Fi, some mobile carriers) can still connect when STUN alone can't. The
 * relay is used only as a last resort. Encryption-in-transit either way —
 * see PROTOCOL.md: the Worker mints the room secret, so this is not E2E.
 *
 * Self-host a TURN server (e.g. coturn) and point VITE_ICE_SERVERS at it as
 * JSON: [{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]
 */
function iceServers(): RTCIceServer[] {
  try {
    const custom = import.meta.env.VITE_ICE_SERVERS as string | undefined;
    if (custom) {
      const parsed = JSON.parse(custom);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch { /* fall back to defaults */ }
  return [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    {
      urls: [
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:443',
        'turn:openrelay.metered.ca:443?transport=tcp',
      ],
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
  ];
}

// 4 GB ceiling. Files stream in 64KB slices (never whole-file arrayBuffers),
// so the sender's memory stays flat. The receiver assembles chunks in RAM for
// files under OPFS_THRESHOLD; anything larger streams straight to the Origin
// Private File System (disk-backed) chunk by chunk, so a multi-GB movie lands
// on a phone without ever filling its memory. Where OPFS isn't available the
// in-memory path still works up to ~2 GB on a desktop.
// 1 TB ceiling: well beyond any real file, and cheap to reason about —
// 32-bit sequence numbers allow ~549 TB, so this is a guard, not a bottleneck.
const MAX_TRANSFER_SIZE = 1024 ** 4; // 1 TB max total
const MAX_CHUNKS = Math.ceil(MAX_TRANSFER_SIZE / CHUNK_SIZE);
const OFFER_RETRY_DELAY = 2500;
const OFFER_RETRY_MAX = 3;
const ICE_CONNECT_CEILING = 20_000;

/**
 * Control types whose loss strands the peer's transfer state machine — acks
 * (the resume floor), cancel, and the file-offer handshake (the `file_offer`
 * metadata packet and its `file_offer_result` consent answer). A lost
 * typing/receipt/reaction frame is cosmetic and stays silent; a lost one of
 * THESE leaves the other device waiting on a signal that never comes, so
 * sendControl reports their failures loudly.
 */
const CRITICAL_CONTROL_TYPES = new Set(['ack', 'cancel', 'file_offer', 'file_offer_result']);

/**
 * Receive path threshold: files at or above this size stream to disk via OPFS
 * instead of accumulating 64KB buffers in RAM. Chosen low enough that even a
 * 1 GB phone can receive a full-length movie without pressure.
 */
const OPFS_THRESHOLD = 64 * 1024 * 1024;
/** Production threshold is 64 MiB. A dev-only test hook lets the reload gate
 *  exercise the same OPFS machinery with a small deterministic file; it is
 *  inert in production builds. */
function opfsThresholdBytes(): number {
  if (import.meta.env.DEV) {
    const override = (globalThis as { __SHARETEXT_OPFS_THRESHOLD_BYTES__?: unknown }).__SHARETEXT_OPFS_THRESHOLD_BYTES__;
    if (typeof override === 'number' && Number.isSafeInteger(override) && override > 0) return override;
  }
  return OPFS_THRESHOLD;
}
// Checkpointing every 32 chunks means at most 4 MiB of progress is replayed
// after an untimely death, while a gigabyte receive needs only ~256 tiny IDB
// writes instead of thousands of per-chunk transactions.
const OPFS_CHECKPOINT_CHUNKS = 32;
const OPFS_RECEIVE_TTL = 24 * 60 * 60 * 1000;

/** The small writable surface the receive loop needs. The sync worker and
 *  the legacy FileSystemWritableFileStream fallback both satisfy it. */
interface OpfsWritableLike {
  write(chunk: { type: 'write'; position: number; data: ArrayBuffer }): Promise<unknown>;
  close(): Promise<void>;
}

interface OpfsSink {
  handle: FileSystemFileHandle;
  writable: OpfsWritableLike;
  /** 0 = absent, 1 = position-write acknowledged, 2 = reserved/in flight. */
  bitmap: Uint8Array;
  fileName: string;
  /** Byte high-water mark written to the backing file (including positions
   *  later underclaimed by the conservative restore backoff). */
  highWater: number;
  /** Sync access writes are in-place and may be checkpointed as durable.
   *  The legacy stream fallback is a swap file until close(), so new bits are
   *  NOT persisted through it; underclaiming is safe, overclaiming is not. */
  persistProgress: boolean;
  flush?: () => Promise<void>;
  /** Set after the terminal close; retransmitted late chunks must not write. */
  closed: boolean;
  /** Completion is triggered by the unique successful-write count exactly once. */
  completeQueued: boolean;
}

interface RestoredOpfsBytes {
  bitmap: Uint8Array;
  receivedChunks: number;
  verifiedBytes: number;
  fileSize: number;
  floor: number;
}

/**
 * Whether this browser can stream large receives to disk. The File System
 * Access API (OPFS) is available in every evergreen browser (Chrome 86+,
 * Edge, Firefox 111+, Safari 15.2+); anything else falls back to memory.
 */
function canStreamToOpfs(): boolean {
  try {
    return typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;
  } catch {
    return false;
  }
}

function opfsFileNameFor(transferId: string): string {
  // Binary transfer ids are UUIDs emitted by bytesToUuid, so this name cannot
  // contain a path separator. The worker validates the final shape again.
  return `sharetext-${transferId}.bin`;
}

async function openOpfsSink(transferId: string, totalChunks: number, restored?: RestoredOpfsBytes): Promise<OpfsSink> {
  const fileName = opfsFileNameFor(transferId);
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle(fileName, { create: true });
  const bitmap = restored?.bitmap ?? new Uint8Array(totalChunks);

  let syncError: unknown = null;
  try {
    // Large-receive machinery stays out of the room startup chunk: this sink
    // opens only after a transfer at or above the OPFS threshold has arrived.
    const { openOpfsSyncWriter } = await import('./opfsSyncWriter');
    const sync = await openOpfsSyncWriter(fileName, restored ? 'restore' : 'fresh');
    return {
      handle,
      writable: {
        write: ({ position, data }) => sync.write(position, data),
        close: () => sync.close(),
      },
      bitmap,
      fileName,
      highWater: restored?.fileSize ?? 0,
      persistProgress: true,
      flush: () => sync.flush(),
      closed: false,
      completeQueued: false,
    };
  } catch (error) {
    syncError = error;
  }

  try {
    // Compatibility fallback for a browser with OPFS but without worker sync
    // access handles. The stream itself is transactional, so the wrapper's
    // flush() is a close/reopen commit point. Checkpoints therefore remain
    // honest on this path too: the witness is written only after its bytes
    // have been committed to the backing file.
    const { openOpfsStreamWriter } = await import('./opfsStreamWriter');
    const writable = await openOpfsStreamWriter(handle, restored ? 'restore' : 'fresh');
    return {
      handle,
      writable,
      bitmap,
      fileName,
      highWater: restored?.fileSize ?? 0,
      persistProgress: true,
      flush: () => writable.flush(),
      closed: false,
      completeQueued: false,
    };
  } catch (fallbackError) {
    throw fallbackError instanceof Error ? fallbackError : syncError;
  }
}

/** Close only the writer (used on unload); the backing file must survive. */
async function closeOpfsWritable(sink: OpfsSink | null | undefined) {
  if (!sink) return;
  try { await sink.writable.close(); } catch { /* already closed */ }
}

/** Clean up a completed/cancelled OPFS sink — close the stream, delete the file. */
async function closeOpfsSink(sink: OpfsSink | null | undefined) {
  if (!sink) return;
  await closeOpfsWritable(sink);
  await removeOpfsFile(sink.fileName);
}

async function removeOpfsFile(fileName: string): Promise<void> {
  try {
    const dir = await navigator.storage.getDirectory();
    await dir.removeEntry(fileName, { recursive: false });
  } catch { /* already gone or locked by a live writer */ }
}

/**
 * Completed OPFS files stay on disk until their blob URL is done being used;
 * a one-shot timer sweeps them a few minutes later so the browser's OPFS
 * quota never fills with finished transfers. Tracked per sink so a sweep
 * only touches its own file.
 */
function scheduleOpfsSweep(sink: OpfsSink) {
  setTimeout(() => { void closeOpfsSink(sink); }, 5 * 60 * 1000);
}

/**
 * The contiguous received prefix (first missing index). `received` is a
 * COUNT — with out-of-order arrival (dc + relay interleave) it is NOT a safe
 * resume position. Only everything below the first hole is guaranteed present,
 * so acks must report the prefix, never the raw count.
 */
function firstMissing(chunks: ArrayBuffer[]): number {
  let i = 0;
  // A zero-length entry is an in-flight decryption RESERVATION (see the
  // memory receive path), not arrived data — the ack must not overstate.
  while (i < chunks.length && chunks[i] && (chunks[i] as ArrayBuffer).byteLength > 0) i++;
  return i;
}

/** Same prefix computation for the OPFS disk-backed bitmap. Only state 1 is
 *  present-on-disk; state 2 is a reservation whose write has not completed. */
function firstMissingBitmap(bitmap: Uint8Array): number {
  let i = 0;
  while (i < bitmap.length && bitmap[i] === 1) i++;
  return i;
}

function chunkLengthAt(sequence: number, fileSize: number): number {
  return Math.max(0, Math.min(CHUNK_SIZE, fileSize - sequence * CHUNK_SIZE));
}

/** Bit-pack only acknowledged positions. In-flight reservations (2) are
 *  deliberately zero in the durable witness: they may still fail or die. */
function packOpfsBitmap(bitmap: Uint8Array): ArrayBuffer {
  const packed = new Uint8Array(Math.ceil(bitmap.length / 8));
  for (let i = 0; i < bitmap.length; i++) {
    if (bitmap[i] === 1) packed[i >> 3] |= 1 << (i & 7);
  }
  return packed.buffer;
}

function unpackOpfsBitmap(packed: ArrayBuffer, totalChunks: number, fileSize: number): {
  bitmap: Uint8Array;
  receivedChunks: number;
  verifiedBytes: number;
  bitmapHighWater: number;
} | null {
  const expectedLength = Math.ceil(totalChunks / 8);
  if (!(packed instanceof ArrayBuffer) || packed.byteLength !== expectedLength) return null;
  const bytes = new Uint8Array(packed);
  const bitmap = new Uint8Array(totalChunks);
  let receivedChunks = 0;
  let verifiedBytes = 0;
  let bitmapHighWater = 0;
  for (let i = 0; i < totalChunks; i++) {
    if ((bytes[i >> 3] & (1 << (i & 7))) !== 0) {
      bitmap[i] = 1;
      receivedChunks++;
      verifiedBytes += chunkLengthAt(i, fileSize);
      bitmapHighWater = Math.max(bitmapHighWater, Math.min((i + 1) * CHUNK_SIZE, fileSize));
    }
  }
  return { bitmap, receivedChunks, verifiedBytes, bitmapHighWater };
}

/**
 * Transfer state lives OUTSIDE PeerManager instances. WebRTC teardown on a
 * reconnect (peer re-offer) destroys the old PeerManager — if the partially
 * received chunks lived on the instance they would be lost and a reconnect
 * could never resume, only restart from zero.
 */
interface PartialReceive {
  chunks: ArrayBuffer[] | null;
  /** When set, chunks stream to OPFS (disk) instead of RAM; `chunks` stays null. */
  opfs: OpfsSink | null;
  /** Resolves once the receive sink (OPFS or memory) is ready for writes. */
  ready: Promise<void>;
  received: number;
  /** Authenticated plaintext bytes represented by `received` chunks. */
  receivedBytes: number;
  /** Exact metadata size when known; otherwise the grid upper bound. */
  fileSize: number;
  total: number;
  updatedAt: number;
  /** OPFS witness bookkeeping. Dirty means completed writes are newer than
   *  the last checkpoint; writing/again serialize asynchronous IDB puts. */
  opfsPersistDirty: boolean;
  /** Successful-write epoch. A checkpoint clears `dirty` only when no newer
   *  write arrived while its asynchronous flush/IDB transaction was in flight. */
  opfsPersistSerial: number;
  opfsPersistWriting: boolean;
  opfsPersistAgain: boolean;
  opfsPersistGeneration: number;
  opfsPersistFailureLoud: boolean;
  restoredFromDisk: boolean;
}
const partialReceives = new Map<string, PartialReceive>();
const completedReceives = new Map<string, number>();
// Consent is consent: the person accepted THIS transfer id, and a link
// dropping and re-forming underneath it (the sender reloaded, the network
// flapped) must not ask them again — the re-formed PeerManager would
// otherwise hold an empty set, the byte gate at the chunk handler would
// drop every resumed chunk, and the offer dialog would reappear for a
// file already accepted. Module scope, like the partial state it guards;
// bounded, and cancelled ids are forgotten so a re-offer asks honestly.
const acceptedFileOffers = new Set<string>();
// Cancellation identity survives a link replacement: a frozen page can drain
// a cancel on the old transport object and the matching offer on its
// replacement. Like accepted consent above, that truth belongs to the page's
// transfer state, not to one SCTP/WebSocket incarnation.
const cancelledFileOfferNonces = new Set<string>();
const rememberCancelledFileOfferNonce = (nonce: string) => {
  cancelledFileOfferNonces.add(nonce);
  if (cancelledFileOfferNonces.size > 128) cancelledFileOfferNonces.delete(cancelledFileOfferNonces.values().next().value!);
};
// Attempt ordering is also page transfer state: reconnecting replaces the
// PeerManager object, but must not reset the order of consent retries or
// forget which nonce is newest. Incoming and outgoing watermarks stay
// separate because a device can serve bytes it received under the same wire id.
const incomingFileOfferAttemptStates = new Map<string, { nonce?: string; attempt?: number }>();
const rememberIncomingFileOfferAttemptState = (transferId: string, nonce: string | undefined, attempt: number | undefined) => {
  const prior = incomingFileOfferAttemptStates.get(transferId);
  const priorAttempt = prior?.attempt ?? 0;
  const nextAttempt = Math.max(priorAttempt, attempt ?? 0);
  const next: { nonce?: string; attempt?: number } = {};
  if (nextAttempt > 0) next.attempt = nextAttempt;
  if (!prior || attempt === undefined || attempt >= priorAttempt) next.nonce = nonce ?? prior?.nonce;
  else if (prior?.nonce) next.nonce = prior.nonce;
  incomingFileOfferAttemptStates.set(transferId, next);
  if (incomingFileOfferAttemptStates.size > 512) incomingFileOfferAttemptStates.delete(incomingFileOfferAttemptStates.keys().next().value!);
};
const outgoingFileOfferAttemptWatermarks = new Map<string, number>();
const nextOutgoingFileOfferAttempt = (transferId: string) => {
  const next = Math.max(Date.now(), (outgoingFileOfferAttemptWatermarks.get(transferId) ?? 0) + 1);
  outgoingFileOfferAttemptWatermarks.set(transferId, next);
  if (outgoingFileOfferAttemptWatermarks.size > 512) outgoingFileOfferAttemptWatermarks.delete(outgoingFileOfferAttemptWatermarks.keys().next().value!);
  return next;
};

/** Metadata needed by the OPFS witness. `expectBinaryTransfer` intentionally
 *  stays a small transport API, so the transport captures the same metadata
 *  already flowing through it (file_offer and the decrypted chat payload). */
interface ReceiveFileMeta {
  name: string;
  size: number;
  mimeType: string;
  updatedAt: number;
}
const receiveFileMeta = new Map<string, ReceiveFileMeta>();

function rememberReceiveFileMeta(transferId: string, name: unknown, size: unknown, mimeType: unknown): void {
  if (typeof transferId !== 'string' || transferId.length > 64) return;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return;
  receiveFileMeta.set(transferId, {
    name: typeof name === 'string' ? name.slice(0, 255) : '',
    size,
    mimeType: typeof mimeType === 'string' ? mimeType.slice(0, 128) : '',
    updatedAt: Date.now(),
  });
  if (receiveFileMeta.size > 256) receiveFileMeta.delete(receiveFileMeta.keys().next().value!);
}

/** The file metadata is an application message, but it is already decrypted
 *  inside this transport. Remembering it here avoids widening the session
 *  layer's transfer API and covers both ordinary and multi-recipient sends. */
function rememberAttachmentMetadata(decryptedJson: unknown): void {
  const attachment = (decryptedJson as { attachment?: unknown } | null)?.attachment as {
    id?: unknown; name?: unknown; size?: unknown; mimeType?: unknown;
  } | undefined;
  if (!attachment || typeof attachment.id !== 'string') return;
  rememberReceiveFileMeta(attachment.id, attachment.name, attachment.size, attachment.mimeType);
}

/**
 * Queue one serialized OPFS witness checkpoint. Snapshot first, flush second,
 * persist third. If newer chunks land while the asynchronous flush/put is in
 * flight, one follow-up pass is enough; completion/cancel bumps the
 * generation so a late put can never resurrect a row after its delete.
 */
function queueOpfsStatePersist(transferId: string, transfer: PartialReceive, force = false): void {
  const sink = transfer.opfs;
  if (!sink?.persistProgress) return;
  if (!force && !transfer.opfsPersistDirty) return;
  if (transfer.opfsPersistWriting) {
    transfer.opfsPersistAgain = true;
    return;
  }
  transfer.opfsPersistWriting = true;
  const generation = transfer.opfsPersistGeneration;
  void (async () => {
    try {
      do {
        transfer.opfsPersistAgain = false;
        if (partialReceives.get(transferId) !== transfer || transfer.opfsPersistGeneration !== generation) break;
        const liveSink = transfer.opfs;
        const meta = receiveFileMeta.get(transferId);
        if (!liveSink?.persistProgress || !meta) break;
        const serial = transfer.opfsPersistSerial;
        const bitmap = packOpfsBitmap(liveSink.bitmap);
        const contiguousFloor = firstMissingBitmap(liveSink.bitmap);
        const receivedChunks = transfer.received;
        const verifiedBytes = transfer.receivedBytes;
        const fileSize = liveSink.highWater;
        if (liveSink.flush) {
          try { await liveSink.flush(); } catch (error) {
            if (!transfer.opfsPersistFailureLoud) {
              transfer.opfsPersistFailureLoud = true;
              diag('transfer.opfs_flush_failed', false, `${transferId.slice(0, 8)} — ${String((error as Error)?.message ?? error).slice(0, 100)}`);
            }
            // The snapshot was taken before this flush. If the flush did not
            // complete, those bits are not a crash-durable witness; skipping
            // the IDB write is conservative and honest.
            break;
          }
        }
        if (partialReceives.get(transferId) !== transfer || transfer.opfsPersistGeneration !== generation) break;
        const ok = await saveOpfsReceiveState({
          version: 1,
          transferId,
          name: meta.name,
          size: meta.size,
          mimeType: meta.mimeType,
          totalChunks: transfer.total,
          bitmap,
          contiguousFloor,
          receivedChunks,
          verifiedBytes,
          fileName: liveSink.fileName,
          fileSize,
        });
        // Completion/cancel can win the race while this asynchronous flush+put
        // is in flight. Deleting only before the put would let the older put
        // resurrect a completed witness, so retire it again after the put has
        // ordered itself in IndexedDB.
        if (partialReceives.get(transferId) !== transfer || transfer.opfsPersistGeneration !== generation) {
          void deleteOpfsReceiveState(transferId);
          break;
        }
        if (ok) {
          if (transfer.opfsPersistSerial === serial) transfer.opfsPersistDirty = false;
        } else if (!transfer.opfsPersistFailureLoud) {
          transfer.opfsPersistFailureLoud = true;
          diag('transfer.opfs_state_unpersisted', false, `receiver bitmap write failed at ${transferId.slice(0, 8)}`);
          logError('Could not persist the OPFS receive bitmap — a restart will replay already-received bytes', transferId);
        }
      } while (transfer.opfsPersistAgain);
    } finally {
      transfer.opfsPersistWriting = false;
    }
  })();
}

async function discardOpfsReceiveWitness(transferId: string, fileName: string, removeFile: boolean, reason: string): Promise<null> {
  diag('transfer.opfs_restore', false, `${transferId.slice(0, 8)} — ${reason}`);
  await deleteOpfsReceiveState(transferId);
  // Invalidation and the fresh writer use the same deterministic filename.
  // Ordering the removal first prevents a fire-and-forget delete from racing
  // the replacement file and deleting the new attempt underneath its writer.
  if (removeFile) await removeOpfsFile(fileName);
  return null;
}

/**
 * Read and validate a durable OPFS witness, then make it conservative.
 *
 * INTEGRITY ANSWER: yes, the transfer already has final content
 * verification. The sender computes SHA-256 over the original File and sends
 * it as `file_hash`/metadata; `ReceivedFileIntegrity` hashes the completed
 * Blob and only then marks the attachment Verified. Each chunk is also
 * AES-GCM-authenticated before it is written. We therefore do not pay for
 * restore-time sampling reads/hashes of a multi-GB file. The residual risk is
 * not wire corruption; it is OUR bitmap overclaiming a positional write at a
 * crash boundary. The bitmap is set only after the writer acknowledges a
 * complete write, and the durable checkpoint is written after that, so an
 * interrupted in-flight write is naturally absent. As belt-and-braces for a
 * partial write exactly at the boundary, the contiguous floor is moved one
 * chunk backwards on restore: that boundary chunk is rewritten even though
 * its bytes are probably intact. Holes/out-of-order positions above the floor
 * are still reused, and the final SHA-256 is the content verifier.
 */
async function readRestorableOpfsReceive(transferId: string, totalChunks: number): Promise<RestoredOpfsBytes | null> {
  const row = await getOpfsReceiveState(transferId);
  if (!row) return null;
  const fileName = opfsFileNameFor(transferId);
  const meta = receiveFileMeta.get(transferId);
  const invalid = (reason: string, removeFile = true) => discardOpfsReceiveWitness(transferId, fileName, removeFile, reason);

  if (row.version !== 1) return invalid('unknown witness version');
  if (row.fileName !== fileName) return invalid('file name mismatch');
  if (row.totalChunks !== totalChunks) return invalid('chunk count mismatch');
  if (!Number.isSafeInteger(row.size) || row.size < 0) return invalid('invalid byte size');
  if (!Number.isSafeInteger(row.fileSize) || row.fileSize < 0 || row.fileSize > row.size) return invalid('invalid high-water size');
  if (meta) {
    if (meta.size !== row.size) return invalid('offered byte size mismatch');
    if (meta.name && row.name && meta.name !== row.name) return invalid('offered file name mismatch');
    if ((meta.mimeType || row.mimeType) && meta.mimeType !== row.mimeType) return invalid('offered MIME mismatch');
  }
  if (Date.now() - row.updatedAt > OPFS_RECEIVE_TTL) return invalid('expired');

  let diskSize: number;
  try {
    const dir = await navigator.storage.getDirectory();
    const handle = await dir.getFileHandle(fileName, { create: false });
    diskSize = (await handle.getFile()).size;
  } catch {
    return invalid('OPFS backing file missing', false);
  }
  // A checkpoint can lag behind acknowledged writes. Underclaiming is safe,
  // so the physical file may be NEWER (larger) than the witness high-water;
  // it may never be smaller, nor larger than the exact offered file size.
  if (diskSize < row.fileSize || diskSize > row.size) return invalid('OPFS size mismatch');

  const unpacked = unpackOpfsBitmap(row.bitmap, totalChunks, row.size);
  if (!unpacked) return invalid('corrupt bitmap');
  if (unpacked.bitmapHighWater > row.fileSize) return invalid('bitmap beyond file high-water');

  const bitmap = unpacked.bitmap;
  let receivedChunks = unpacked.receivedChunks;
  let verifiedBytes = unpacked.verifiedBytes;
  const floor = firstMissingBitmap(bitmap);
  // The redundant counters are not authoritative — the bitmap is — but they
  // are a cheap consistency witness. A row whose count, byte total, or floor
  // disagrees with its exact bitmap is corrupt local state, not something to
  // optimistically repair by trusting the more flattering number.
  if (row.receivedChunks !== receivedChunks
    || row.verifiedBytes !== verifiedBytes
    || row.contiguousFloor !== floor) {
    return invalid('bitmap counter mismatch');
  }
  if (floor > 0) {
    const boundary = floor - 1;
    if (bitmap[boundary] === 1) {
      bitmap[boundary] = 0;
      receivedChunks--;
      verifiedBytes = Math.max(0, verifiedBytes - chunkLengthAt(boundary, row.size));
    }
  }
  const safeFloor = firstMissingBitmap(bitmap);
  return { bitmap, receivedChunks, verifiedBytes, fileSize: row.fileSize, floor: safeFloor };
}

async function openOpfsReceiveSink(transferId: string, totalChunks: number): Promise<{ sink: OpfsSink; restored: RestoredOpfsBytes | null }> {
  const restored = await readRestorableOpfsReceive(transferId, totalChunks);
  const sink = await openOpfsSink(transferId, totalChunks, restored ?? undefined);
  return { sink, restored };
}

/** Best-effort checkpoint of every dirty OPFS receive (tab hide/unload). */
function persistDirtyOpfsReceives(): void {
  for (const [transferId, transfer] of partialReceives) {
    if (transfer.opfs && transfer.opfsPersistDirty) queueOpfsStatePersist(transferId, transfer, true);
  }
}

/** Delete expired witnesses and their backing files, plus orphaned old
 *  sharetext OPFS files whose witness row is already gone. Runs opportunistically
 *  — the normal completion/cancel paths clean up immediately. */
async function sweepAbandonedOpfsReceives(): Promise<void> {
  if (!canStreamToOpfs()) return;
  const activeNames = new Set<string>();
  for (const transfer of partialReceives.values()) {
    if (transfer.opfs) activeNames.add(transfer.opfs.fileName);
  }
  // A receive still open in this page is interrupted/stalled, not abandoned:
  // its user can still cancel or resume it. Only rows with no live owner age out.
  const expired = await sweepExpiredOpfsReceiveStates(OPFS_RECEIVE_TTL, new Set(partialReceives.keys()));
  for (const row of expired) {
    if (!activeNames.has(row.fileName)) await removeOpfsFile(row.fileName);
  }
  try {
    const dir = await navigator.storage.getDirectory();
    const entries = (dir as unknown as { entries?: () => AsyncIterableIterator<[string, FileSystemHandle]> }).entries;
    if (typeof entries !== 'function') return;
    const cutoff = Date.now() - OPFS_RECEIVE_TTL;
    for await (const [name, handle] of entries.call(dir)) {
      if (!/^sharetext-[0-9a-f-]+\.bin$/i.test(name) || activeNames.has(name) || handle.kind !== 'file') continue;
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        if (file.lastModified < cutoff) await dir.removeEntry(name, { recursive: false });
      } catch { /* a live writer may hold it; the next sweep retries */ }
    }
  } catch { /* OPFS sweep is opportunistic */ }
}

let opfsMaintenanceInstalled = false;
function installOpfsMaintenance(): void {
  if (opfsMaintenanceInstalled || typeof window === 'undefined') return;
  opfsMaintenanceInstalled = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistDirtyOpfsReceives();
  });
  window.addEventListener('pagehide', (event) => {
    persistDirtyOpfsReceives();
    // A real unload can leave the replacement page racing an exclusive OPFS
    // access lock, so close best-effort. A bfcache pagehide is different: the
    // same page may resume and must not find its writer silently dead.
    if (!event.persisted) {
      for (const transfer of partialReceives.values()) void closeOpfsWritable(transfer.opfs);
    }
  });
  setTimeout(() => { void sweepAbandonedOpfsReceives(); }, 2500);
  window.setInterval(() => { void sweepAbandonedOpfsReceives(); }, 6 * 60 * 60 * 1000);
}

// Reaping is storage hygiene, not something that should wait for the next
// large receive: expired witnesses and orphaned sharetext OPFS files are
// swept shortly after every app boot and then periodically.
installOpfsMaintenance();

function rememberCompletedReceive(transferId: string, total: number) {
  completedReceives.set(transferId, total);
  if (completedReceives.size > 256) completedReceives.delete(completedReceives.keys().next().value!);
}

// Chunks can race ahead of their metadata: metadata is a chunk-envelope text
// message that decrypts asynchronously, so a fast 1-chunk file can have its
// binary packet arrive before expectBinaryTransfer() registers the receive.
// Old behavior dropped those chunks, permanently stalling the transfer at 0%
// (visible with multi-file sends — the first files would never finish). These
// buffers hold them until the metadata lands, then flush through the normal
// path. Bounded: a metadata message always follows, so 4 MB per transfer is
// far more than a real race ever needs; total orphans are capped too.
interface OrphanBuffer {
  sequences: number[];
  chunks: ArrayBuffer[];
  bytes: number;
}
const orphanChunks = new Map<string, OrphanBuffer>();
const ORPHAN_MAX_BYTES = 4 * 1024 * 1024;
const ORPHAN_MAX_ENTRIES = 64;
// Up to 20 attachments ship as concurrent transfers, and the LRU must never
// evict one whose chunks are still in flight — evicting a live registration
// strands its chunks (they arrive to a missing record). 24 covers a full
// batch plus a little headroom; memory is still bounded because big files
// stream to disk via OPFS, so this only guards the in-RAM small-file path.
const MAX_PARTIALS = 24;

/**
 * Drop a stale partial receive (room closed, peer gone). Called by the app
 * when a session resets so memory isn't held forever.
 */
function clearTransferStateImpl(transferId: string) {
  orphanChunks.delete(transferId);
  completedReceives.delete(transferId);
  const p = partialReceives.get(transferId);
  if (p) p.opfsPersistGeneration++;
  // Only clean up disk sinks that never completed — a finished OPFS file's
  // blob URL may still be live for the user to download.
  if (p && p.received < p.total) void p.ready.then(() => closeOpfsSink(p.opfs));
  // An explicit cancel/room reset is abandonment, not an interruption: the
  // witness and backing bytes must not resurrect on a later re-offer.
  void deleteOpfsReceiveState(transferId);
  receiveFileMeta.delete(transferId);
  partialReceives.delete(transferId);
  acceptedFileOffers.delete(transferId);
  sendProgress.delete(transferId);
  ackWaiters.delete(transferId);
}

/** Forget all transfer state — used on full session reset. */
function clearAllTransferStateImpl() {
  diag('transfer.state_cleared', true, `${partialReceives.size} partials, ${sendProgress.size} sends`);
  for (const [transferId, p] of partialReceives) {
    p.opfsPersistGeneration++;
    if (p.received < p.total) void p.ready.then(() => closeOpfsSink(p.opfs));
    void deleteOpfsReceiveState(transferId);
  }
  partialReceives.clear();
  completedReceives.clear();
  acceptedFileOffers.clear();
  receiveFileMeta.clear();
  sendProgress.clear();
  ackWaiters.clear();
  orphanChunks.clear();
}

/** Dev/diagnostic view of a partial receive — which sequences are missing. */
function getPartialInfoImpl(transferId: string): { received: number; total: number; missing: number[] } | null {
  const p = partialReceives.get(transferId);
  if (!p) return null;
  const missing: number[] = [];
  for (let i = 0; i < p.total; i++) {
    if (p.opfs ? !p.opfs.bitmap[i] : !p.chunks![i]) missing.push(i);
  }
  return { received: p.received, total: p.total, missing: missing.slice(0, 20) };
}

registerTransferStateHooks({
  clearTransferState: clearTransferStateImpl,
  clearAllTransferState: clearAllTransferStateImpl,
  getPartialInfo: getPartialInfoImpl,
});

/**
 * Multi-device signal router. In a multi-device room SEVERAL PeerManagers
 * are alive at once, all sharing the page's ONE signaling socket. A blanket
 * socket.on('signal') per manager would deliver EVERY peer's offers to
 * EVERY manager — offers meant for device B would tear down device C's
 * negotiation. The router dispatches by participant id: each link gets
 * exactly the frames addressed to it, and destroy() detaches only its own
 * handler. `relay_message` follows the same rule; unaddressed relay frames
 * (legacy 1-to-1 servers/peers) go to the FIRST registered link so the
 * existing two-device flow is untouched.
 */
interface LinkFrame {
  from?: string;
  data?: string | ArrayBuffer;
  signal?: SignalData;
  /** Room-scoped relay sequence, stamped by the server. Present on every
   *  frame once the room runs the gapless relay; absent only from a server
   *  that predates it. */
  s?: number;
}
function makeSignalRouter(getTransport: () => SignalingSocket) { return {
  links: new Map<string, PeerManager>(),
  /** The answering side constructs its link BEFORE it knows the peer's id
   *  (the offer carries it). That unbound link is the fallback target for
   *  unaddressed/unknown frames — the classic 1-to-1 receive path. Without
   *  it, the first offer would arrive with NO registered handler and both
   *  devices would sit on "Connecting…" forever. The single-registered-link
   *  shortcut is SAFE only while exactly one bound link exists — never
   *  misroute a stranger's frame into it once several links live. */
  fallback: null as PeerManager | null,
  installed: false,
  /** Rolling window of relay sequence numbers already delivered — the
   *  dedupe memory for the gapless relay (see the relay_message handler). */
  seenSeqs: new Set<number>(),
  seqOrder: [] as number[],
  /** Bounded hold for relay/signal frames that arrive during the brief async
   *  window after resume_room ack while createPeerManager() derives crypto
   *  keys and registers the link. Without this, Worker gap-frame flushes on
   *  reload/rejoin are dropped on the floor after the Worker already deleted
   *  them from storage. */
  earlyRelays: [] as Array<{ from: string; data: string | ArrayBuffer; s?: number; at: number }>,
  earlySignals: [] as Array<{ from: string; signal: SignalData; at: number }>,
  recordSeq(s?: number): boolean {
    if (typeof s !== 'number') return true;
    if (this.seenSeqs.has(s)) return false;
    this.seenSeqs.add(s);
    this.seqOrder.push(s);
    if (this.seqOrder.length > 1024) {
      const drop = this.seqOrder.splice(0, this.seqOrder.length - 1024);
      for (const n of drop) this.seenSeqs.delete(n);
    }
    return true;
  },
  pruneEarly(now = Date.now()): void {
    while (this.earlyRelays.length && now - this.earlyRelays[0].at > 15_000) this.earlyRelays.shift();
    while (this.earlySignals.length && now - this.earlySignals[0].at > 10_000) this.earlySignals.shift();
  },
  drainEarlyFor(pm: PeerManager, peerId?: string): void {
    if (pm.isDestroyed()) return;
    this.pruneEarly();
    const targetPeer = peerId ?? pm.boundId ?? undefined;
    let fallbackFrom: string | null = null;
    if (this.earlySignals.length) {
      const remaining: typeof this.earlySignals = [];
      for (const entry of this.earlySignals) {
        let matches = false;
        if (targetPeer) {
          matches = entry.from === targetPeer;
        } else if (this.fallback === pm) {
          if (fallbackFrom === null) fallbackFrom = entry.from;
          matches = entry.from === fallbackFrom;
        }
        if (matches && !pm.isDestroyed()) {
          void pm.acceptSignal({ from: entry.from, signal: entry.signal });
        } else {
          remaining.push(entry);
        }
      }
      this.earlySignals = remaining;
    }
    if (this.earlyRelays.length) {
      const remaining: typeof this.earlyRelays = [];
      for (const entry of this.earlyRelays) {
        let matches = false;
        if (targetPeer) {
          matches = entry.from === targetPeer || (!entry.from && entry.data instanceof ArrayBuffer && this.classicBinaryTarget() === pm);
        } else if (this.fallback === pm && this.links.size === 0) {
          if (fallbackFrom === null && entry.from) fallbackFrom = entry.from;
          matches = !entry.from || entry.from === fallbackFrom;
        }
        if (matches && !pm.isDestroyed()) {
          if (this.recordSeq(entry.s)) void pm.acceptRelay(entry.data);
        } else {
          remaining.push(entry);
        }
      }
      this.earlyRelays = remaining;
    }
  },
  ensure(): void {
    if (this.installed) return;
    this.installed = true;
    const socket = getTransport();
    const targetFor = (from: string): PeerManager | undefined => {
      const bound = from ? this.links.get(from) : undefined;
      if (bound) return bound;
      // STRICT routing: an unknown sender's frame goes to the parked
      // answering link (which binds itself on accept) — NEVER to "whatever
      // single link happens to exist". That shortcut misrouted a third
      // device's answer into another pair's negotiation and silently hung
      // the fan-out. When nothing matches, the frame is buffered briefly for
      // a link that is still hydrating; a stale generation stays dead.
      return this.fallback ?? undefined;
    };
    socket.on('signal', (msg: LinkFrame) => {
      const from = typeof msg?.from === 'string' ? msg.from : '';
      const target = targetFor(from);
      if (target && msg.signal) {
        target.acceptSignal({ from, signal: msg.signal });
      } else if (msg?.signal) {
        this.pruneEarly();
        this.earlySignals.push({ from, signal: msg.signal, at: Date.now() });
        if (this.earlySignals.length > 64) this.earlySignals.shift();
      }
    });
    socket.on('relay_message', (msg: LinkFrame) => {
      // Gapless-relay dedupe. A frame can legitimately arrive TWICE: it was
      // delivered live just as the socket dropped (the server then stored it
      // for the reconnect flush), or a resume flush raced a live re-send.
      // Only record the sequence number once a target actually receives it so
      // an undelivered frame during link hydration is never poisoned.
      if (typeof msg?.s === 'number' && this.seenSeqs.has(msg.s)) return;
      const from = typeof msg?.from === 'string' ? msg.from : '';
      const target = !from && msg.data instanceof ArrayBuffer
        ? this.classicBinaryTarget()
        : targetFor(from);
      if (target && msg.data !== undefined) {
        if (!this.recordSeq(msg.s)) return;
        target.acceptRelay(msg.data);
      } else if (msg?.data !== undefined) {
        this.pruneEarly();
        this.earlyRelays.push({ from, data: msg.data, s: msg.s, at: Date.now() });
        if (this.earlyRelays.length > 256) this.earlyRelays.shift();
      }
    });
  },
  classicBinaryTarget(): PeerManager | undefined {
    const candidates = new Set<PeerManager>(this.links.values());
    if (this.fallback) candidates.add(this.fallback);
    const classic = [...candidates].filter(pm => {
      if (pm.isDestroyed()) return false;
      const peer = pm.resolveRelayPeer?.();
      return peer && (!pm.boundId || pm.boundId === peer);
    });
    return classic.length === 1 ? classic[0] : undefined;
  },
  register(peerId: string, pm: PeerManager): void {
    this.ensure();
    this.links.set(peerId, pm);
    if (this.fallback === pm) this.fallback = null;
    queueMicrotask(() => this.drainEarlyFor(pm, peerId));
  },
  /** Park an unbound (answering) link as the unaddressed-frames target. */
  registerFallback(pm: PeerManager): void {
    this.ensure();
    if (!this.fallback || this.fallback.isDestroyed()) {
      this.fallback = pm;
      queueMicrotask(() => {
        if (this.fallback === pm && !pm.boundId) this.drainEarlyFor(pm);
      });
    }
  },
  unregister(peerId: string, pm: PeerManager): void {
    if (this.links.get(peerId) === pm) this.links.delete(peerId);
  },
  has(peerId: string, pm: PeerManager): boolean {
    return this.links.get(peerId) === pm;
  },
  clear(): void {
    this.links.clear();
    this.earlyRelays.length = 0;
    this.earlySignals.length = 0;
  },
}; }

const signalRouter = makeSignalRouter(getSocket);
const roomRouters = new WeakMap<() => SignalingSocket, ReturnType<typeof makeSignalRouter>>([[getSocket, signalRouter]]);

export class PeerManager {
  private readonly router: ReturnType<typeof makeSignalRouter>;
  private pc: RTCPeerConnection | null = null;
  /** Bulk channel: chat text + file chunks (the heavy pipe). */
  private dc: RTCDataChannel | null = null;
  /** Control channel: tiny encrypted control packets (cancel, ack, receipts,
   *  seen, pause/resume, hash-verify). Kept SEPARATE from the bulk channel so
   *  a 2 GB video flooding the send buffer can never delay a Cancel press or
   *  a Seen receipt — SCTP gives each channel its own queue. */
  private cc: RTCDataChannel | null = null;
  /** True once the control channel is open on BOTH sides; until then control
   *  packets ride the legacy path (inside the chat channel) for compatibility
   *  with a peer still running the previous build. */
  private ccOpen = false;
  private roomId: string;
  private peerId: string | null = null;
  private secret: string;
  private cryptoKey: CryptoKey | null = null;
  private cryptoPromise: Promise<CryptoKey>;
  private destroyed = false;
  private peerRelayFragments: boolean | null = null;
  private peerDcFragments: boolean | null = null;
  private peerFileAcks: boolean | null = null;
  private peerFileOffers: boolean | null = null;
  private linkTransport: 'local' | 'direct' | 'relay' | undefined;
  private outgoingFileOffers = new Map<string, (accepted: boolean, reason?: TransferCancelReason) => void>();
  // Consent frames are encrypted concurrently, so a cancel can overtake the
  // exact offer it closes. The nonce makes that inversion safe without
  // poisoning a later retry that reuses the same transfer id.
  private outgoingFileOfferNonces = new Map<string, string>();
  private incomingFileOffers = new Map<string, { respond: (accepted: boolean, reason?: TransferCancelReason) => void; offerNonce?: string; offerAttempt?: number }>();
  private offeredBinaryTransfers = new Map<string, number>();
  public onFileOffer: ((offer: FileOffer, respond: (accepted: boolean, reason?: TransferCancelReason) => void) => void) | null = null;
  public onFileOfferEnd: ((transferId: string, accepted: boolean, reason?: TransferCancelReason) => void) | null = null;
  public onFileOfferWait: ((transferId: string) => void) | null = null;
  /** Consent (when required) is settled and the bulk queue really is occupied. */
  public onFileSendReady: ((transferId: string) => void) | null = null;
  /** The sender proved this accepted file is behind other bulk transfers. */
  public onFileQueueWait: ((transferId: string) => void) | null = null;
  private pendingAcks = new Set<string>();
  private relayCapabilityWaiters = new Set<() => void>();
  private relayAssembly: RelayBinaryAssembler | null = null;
  private dcAssembly: RelayBinaryAssembler | null = null;
  /** Invocation FIFO for relay-bound bulk packets. Only preparation and the
   *  ordered handoff into the socket lane are chained; socket acceptance is
   *  tracked separately so one frame's turnaround cannot idle the next one. */
  private relayBinaryTail: Promise<void> = Promise.resolve();
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private relayFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bandwidth samples (bytes/sec) for adaptive PIPELINE DEPTH pacing.
   *  Depth never touches byte offsets, so it can adapt freely without
   *  corrupting the chunk grid. */
  private bandwidthSamples: number[] = [];
  /** Stall watchdog for transient ICE 'disconnected' states: a connection
   *  blip (backgrounded tab, brief network hiccup) must not kill an active
   *  transfer while data is still flowing. We only declare a disconnect
   *  after the channel has been down AND silent for a while. */
  private disconnectStallTimer: ReturnType<typeof setTimeout> | null = null;
  private lastIncomingActivity = 0;
  /** Wall-clock moment the data channel last opened (0 = never). Feeds
   *  openSince() — the honest per-link "ready" readout for multi-device UI. */
  private channelOpenedAt = 0;

  public onMessage: ((data: string) => void) | null = null;
  /** OD-4 typing: an ephemeral control frame, never content, never stored. */
  public onTyping: ((state: 'start' | 'stop') => void) | null = null;
  public onHop: ((link: string) => void) | null = null;
  public onFileProgress: ((transferId: string, progress: number, total: number) => void) | null = null;
  public onFileComplete: ((transferId: string, blob: Blob) => void) | null = null;
  /** A complete=true ack arrived from the peer. Fires for every such ack,
   *  including ones no waiter consumed — the sender's EOF-proof waiter dies
   *  with an interrupted send loop, but the receiver can still complete the
   *  transfer afterwards through chunk-level resend healing (relay lanes
   *  survive a peer outage server-side, so nothing re-opens and no resume
   *  trigger ever fires). This callback is the completion writeback path
   *  that lets the room correct a falsely terminal 'interrupted' state. */
  public onTransferCompleteAck: ((transferId: string) => void) | null = null;
  public onCancel: ((transferId: string, reason?: TransferCancelReason) => void) | null = null;
  /** Pause/resume control arrived from the peer. Transport state alone is
   *  not enough: the room must show the same truth on both devices. */
  public onTransferPause: ((transferId: string) => void) | null = null;
  public onTransferResume: ((transferId: string) => void) | null = null;
  public onConnectionTypeChange: ((type: 'local' | 'direct' | 'relay') => void) | null = null;
  /** Fired once the ICE route is first classified (local/direct/relay) —
   *  the hook for starting the richer getStats() diagnostics sampler. */
  public onTransportReady: (() => void) | null = null;
  /** Read-only access to the underlying RTCPeerConnection for diagnostics. */
  public getPeerConnection(): RTCPeerConnection | null { return this.pc; }
  public onDisconnect: (() => void) | null = null;
  /** Fired when the drop is CONFIRMED — the server told us the peer really
   *  left (grace elapsed / clean leave) and no calm window should apply. */
  public onDisconnectImmediate: (() => void) | null = null;
  public onHello: ((name: string, platform?: string) => void) | null = null;
  /** The actual peer's hello name, not a server roster placeholder. */
  public remoteDisplayName: string | null = null;
  /** The peer's hello handshake (name + protocol capabilities) arrived.
   *  featureMask: which of OUR features the peer also supports — the
   *  intersection both sides must respect (capability negotiation). */
  public onPeerCapabilities: ((info: { name: string; protocolVersion: number; features: string[]; featureMask: string[] }) => void) | null = null;
  public onOpen: (() => void) | null = null;
  /** Transfer ids the PEER asked us to pause (resume lifts them). */
  private pauseSends = new Set<string>();
  /** A chat message we sent was confirmed received by the peer (true ack). */
  public onReceipt: ((messageId: string) => void) | null = null;
  /** The peer's ordered-text receiver is missing a sequence at or after this
   *  point and asks the sender's durable outbox to replay that stream. */
  public onMessageResync: ((afterSeq: number) => void) | null = null;
  /** HISTORY-SYNC: the peer holds room history and offers to sync it to us.
   *  count is the honest upper bound of messages the peer would stream. */
  public onHistorySyncOffer: ((offer: { syncId: string; count: number; newestTs: number }) => void) | null = null;
  /** HISTORY-SYNC: the peer answered our offer — accepted carries the ids it
   *  already holds (the resume/dedup set); false means it declined. */
  public onHistorySyncAccept: ((answer: { syncId: string; accepted: boolean; haveIds: string[] }) => void) | null = null;
  /** HISTORY-SYNC: one batch of exported history messages arrived. done=true
   *  on the final batch, whose `total` is the exact count of messages the
   *  sender streamed in this sync — the receiver compares it against what
   *  it merged so a lost batch is detected, never silent. Messages are
   *  shallow-validated here; the session engine deep-validates each entry
   *  before merging it. */
  public onHistorySyncBatch: ((batch: { syncId: string; seq: number; done: boolean; messages: unknown[]; total?: number }) => void) | null = null;
  /** A chat message we sent was SEEN by the peer — their room is open with
   *  it on screen (true read receipt, distinct from mere arrival). */
  public onSeen: ((messageId: string) => void) | null = null;
  /** The peer reacted to one of OUR messages: emoji toggled on/off.
   *  `on=false` means the peer withdrew that reaction. */
  public onReaction: ((messageId: string, emoji: string, on: boolean) => void) | null = null;
  public onMessageEdit: ((messageId: string, text: string, editedAt: number) => void) | null = null;
  /** The peer sent the final SHA-256 of a finished file transfer — verify.
   *  (Also fires for the legacy path via the metadata route.) */
  public onFileHash: ((transferId: string, sha256: string) => void) | null = null;
  /** A queued send reached the head of the transfer queue and starts now.
   *  SessionContext flips the bubble from 'waiting' to 'preparing'/'sending'.
   *  Fires for LOCAL sends at slot-acquire; the PEER is notified separately
   *  via the queued_start control packet (they must not share the callback). */
  public onQueuedSendStart: ((transferId: string) => void) | null = null;
  /** Fires locally when THIS device's queue frees a slot for the transfer. */
  public onLocalQueueStart: ((transferId: string) => void) | null = null;
  /** Live transfer pacing state for the UI/metrics: bytes/sec, pipeline
   *  depth, buffer occupancy. Written by the send loop, read by telemetry. */
  public lastPace: { transferId: string; bytesPerSec: number; depth: number; buffered: number } | null = null;

  private isRelayFallback = false;
  private opening: Promise<boolean> | null = null;
  private iceCandidatesQueue: RTCIceCandidateInit[] = [];
  /** Wall-clock bookkeeping for the room-level connection manager: when the
   *  channel last left the open state, and when this manager was created.
   *  Never used for user-visible state — the honest per-link states come
   *  from the RTCPeerConnection itself. */
  private notOpenSince = 0;
  private readonly createdAt = Date.now();
  /** Machine-readable cause of the last connection failure, for the error
   *  taxonomy (src/lib/errors.ts). Read by the session layer when the UI
   *  needs to explain WHAT failed; null while the link is healthy. */
  public lastFailureCode: 'ICE_FAILED' | 'DATA_CHANNEL_FAILED' | 'WEBRTC_FAILED' | null = null;

  private incomingTextTransfers: Map<string, { chunks: string[]; received: number; total: number }> = new Map();
  /** Abort handles for in-flight file sends, keyed by transfer id. */
  private transferControllers = new Map<string, AbortController>();

  /** @param precomputedKey Optional pre-derived crypto key to skip the
   *  PBKDF2 derivation (~100ms saved on reconnect/refresh). */
  constructor(roomId: string, secret: string, private readonly isInitiator: boolean, precomputedKey?: CryptoKey, private readonly getTransport = getSocket) {
    this.roomId = roomId;
    this.secret = secret;
    let router = roomRouters.get(getTransport);
    if (!router) { router = makeSignalRouter(getTransport); roomRouters.set(getTransport, router); }
    this.router = router;
    // Register signaling listeners SYNCHRONOUSLY. The peer's offer can arrive
    // while crypto is still being derived; if we waited, we would miss it and
    // the two devices would hang on "Connecting..." forever.
    this.setupSocketListeners();
    if (precomputedKey) {
      this.cryptoKey = precomputedKey;
      this.cryptoPromise = Promise.resolve(precomputedKey);
    } else {
      this.cryptoPromise = this.initCrypto();
    }
  }

  private async initCrypto(): Promise<CryptoKey> {
    const key = await generateKey(this.secret);
    this.cryptoKey = key;
    return key;
  }

  private async waitForCrypto(): Promise<CryptoKey> {
    return this.cryptoPromise;
  }

  /**
   * Manual re-offer for the stuck-handshake UI: tears down and re-runs the
   * whole offer cycle exactly like the automatic retry, resetting the retry
   * budget so a user-timed retry gets a fresh set of attempts. No-op when
   * the channel is already open (the button only shows while stuck).
   */
  public retryConnection(): void {
    if (this.destroyed || !this.peerId) return;
    if (this.isReady()) return;
    if (this.retryTimer) { clearInterval(this.retryTimer); this.retryTimer = null; }
    diag('webrtc.retry_manual', true);
    this.teardownPeerConnection();
    this.armRelayFallback();
    this.startOfferCycle();
  }

  public initiateConnection(peerId: string) {
    if (this.destroyed) return;
    this.peerId = peerId;
    // Bound late: initiateConnection can be the first moment the link learns
    // its participant id (the router entry must exist before any answer can
    // find its way back).
    this.router.register(peerId, this);
    diag('webrtc.initiate', true, `to ${(peerId || '').slice(0, 8)}`);
    this.startOfferCycle();
  }

  /** Shared offer + bounded auto-retry loop (used by initiate and manual retry). */
  private startOfferCycle() {
    this.createPeerConnection();
    if (!this.pc) return;
    this.dc = this.pc!.createDataChannel('chat', { negotiated: false });
    this.setupDataChannel(this.dc);
    this.openControlChannel();

    this.sendOffer();

    // If the peer never answers (lost signal, transient drop), tear down and
    // re-offer. Only the initiating side retries, so no SDP glare is created.
    let attempts = 0;
    let attemptStartedAt = Date.now();
    if (this.retryTimer) { clearInterval(this.retryTimer); this.retryTimer = null; }
    this.retryTimer = setInterval(() => {
      if (this.destroyed || !this.peerId) {
        if (this.retryTimer) { clearInterval(this.retryTimer); this.retryTimer = null; }
        return;
      }
      if (this.dc && this.dc.readyState === 'open') {
        if (this.retryTimer) { clearInterval(this.retryTimer); this.retryTimer = null; }
        return;
      }
      const pc = this.pc;
      if (pc?.remoteDescription && pc.connectionState !== 'failed' && pc.connectionState !== 'closed'
          && pc.iceConnectionState !== 'failed' && pc.iceConnectionState !== 'closed'
          && Date.now() - attemptStartedAt < ICE_CONNECT_CEILING) return;
      attempts++;
      if (attempts >= OFFER_RETRY_MAX) {
        if (this.retryTimer) { clearInterval(this.retryTimer); this.retryTimer = null; }
        return;
      }
      this.teardownPeerConnection();
      this.startOfferCycleBody();
      attemptStartedAt = Date.now();
    }, OFFER_RETRY_DELAY);
  }

  /** Rebuild the peer connection + data channel and send a fresh offer
   *  (shared body of the automatic retry). */
  private startOfferCycleBody() {
    this.createPeerConnection();
    if (!this.pc) return;
    this.dc = this.pc!.createDataChannel('chat', { negotiated: false });
    this.setupDataChannel(this.dc);
    this.openControlChannel();
    this.sendOffer();
  }

  private teardownPeerConnection() {
    this.stopDisconnectStallWatch();
    const pc = this.pc;
    const channels = [this.dc, this.cc];
    this.pc = null;
    this.dc = null;
    this.cc = null;
    this.ccOpen = false;
    this.dcAssembly?.clear();
    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.ondatachannel = null;
    }
    for (const channel of channels) {
      if (!channel) continue;
      channel.onopen = channel.onmessage = channel.onclose = null;
      try { channel.close(); } catch { /* noop */ }
    }
    try { pc?.close(); } catch { /* noop */ }
  }

  public onNegotiating?: () => void;
  public resolveRelayPeer?: () => string | null;

  /** Reachability is the union of usable routes, not the ICE probe's state. */
  public isReady(): boolean {
    if (this.destroyed) return false;
    return (this.dc?.readyState === 'open' && this.pc?.connectionState === 'connected')
      || (this.isRelayFallback && this.getTransport().connected);
  }

  /**
   * A data channel whose state is strong enough to be worth one attempt.
   * This is deliberately NOT a delivery guarantee: browsers can keep SCTP
   * open for seconds after the peer is gone. The reliable-text layer owns
   * acknowledgement/retry; this predicate merely stops the transport from
   * knowingly choosing a disconnected or half-closed direct pipe.
   */
  public hasConfidentDirectChannel(): boolean {
    if (this.destroyed || this.dc?.readyState !== 'open') return false;
    // A null PC with an already-open channel is not a real browser state; it
    // is how focused transfer-protocol tests inject a channel. Treating it as
    // absent would needlessly force every control frame onto the relay there.
    // In the real manager an open channel cannot predate its PeerConnection.
    if (!this.pc) return true;
    if (this.pc.connectionState !== 'connected') return false;
    return this.pc.iceConnectionState === 'connected' || this.pc.iceConnectionState === 'completed';
  }

  private notifyDirectDisconnect() {
    if (!this.isReady()) this.onDisconnect?.();
  }

  private sendOffer() {
    if (!this.pc || !this.peerId) return;
    // Real signal, not a timer: negotiation genuinely started (ICE is about
    // to run) — the UI moves from "Connecting…" to "Establishing secure
    // connection…" at this exact moment on both devices.
    if (!this.isReady()) this.onNegotiating?.();
    this.pc.createOffer()
      .then(offer => this.pc!.setLocalDescription(offer))
      .then(() => {
        if (this.destroyed || !this.pc?.localDescription) return;
        this.getTransport().emit('signal', {
          roomId: this.roomId,
          to: this.peerId,
          signal: { type: 'offer', sdp: this.pc.localDescription.sdp }
        });
        diag('webrtc.offer_sent', true, `to ${(this.peerId || '').slice(0, 8)}`);
        // (emit targets the participant id; the server resolves it to the
        // peer's CURRENT socket — the routing is symmetric with incoming.)
      })
      .catch(() => { /* connection may have been torn down */ });
  }

  private createPeerConnection() {
    if (this.destroyed) return;
    if (compatibleIceServers?.length === 0) return;
    const servers = compatibleIceServers ?? iceServers();
    try {
      this.pc = new RTCPeerConnection({ iceServers: servers, bundlePolicy: 'max-bundle' });
    } catch {
      if (compatibleIceServers) return;
      compatibleIceServers = servers.flatMap(server => {
        const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter(url => {
          try {
            const probe = new RTCPeerConnection({ iceServers: [{ ...server, urls: url }], bundlePolicy: 'max-bundle' });
            probe.close();
            return true;
          } catch {
            diag('webrtc.ice_url_rejected', false);
            return false;
          }
        });
        return urls.length ? [{ ...server, urls }] : [];
      });
      diag('webrtc.ice_config_filtered', true, `${compatibleIceServers.length} server(s)`);
      if (!compatibleIceServers.length) return;
      try {
        this.pc = new RTCPeerConnection({ iceServers: compatibleIceServers, bundlePolicy: 'max-bundle' });
      } catch { return; }
    }

    if (!this.pc) return;
    const pc = this.pc;
    this.pc.onicecandidate = (event) => {
      if (this.destroyed || this.pc !== pc) return;
      if (event.candidate && this.peerId) {
        this.getTransport().emit('signal', {
          roomId: this.roomId,
          to: this.peerId,
          signal: { type: 'candidate', candidate: event.candidate.toJSON() }
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc) return;
      const st = this.pc.connectionState;
      if (st === 'connected') {
        this.stopDisconnectStallWatch();
        this.determineConnectionType();
      } else if (st === 'disconnected') {
        // Transient: consent freshness can fail for a backgrounded tab or a
        // brief network blip while the data channel still delivers queued
        // bytes. Watch for a real stall (no incoming data) before declaring
        // a disconnect; 'failed'/'closed' below still fire immediately.
        this.startDisconnectStallWatch();
      } else if (st === 'failed' || st === 'closed') {
        this.stopDisconnectStallWatch();
        if (st === 'failed') {
          diag('webrtc.ice_failed', false);
          // Taxonomy: the P2P link itself failed (server was fine). The UI
          // maps this code to copy that offers the code/QR/link fallback.
          this.lastFailureCode = 'ICE_FAILED';
        }
        if (st !== 'closed') this.notifyDirectDisconnect();
        // Route change recovery: if ICE failed while our signaling transport
        // is still connected, re-offer a fresh PeerConnection without falsely
        // declaring relay readiness. If the peer is still reachable on the new
        // route it answers and recovers immediately; if it is truly gone the
        // offers go unanswered and the grace window stays honest.
        if (st === 'failed' && this.isInitiator && this.peerId && this.getTransport().connected && !this.retryTimer && !this.destroyed) {
          this.teardownPeerConnection();
          this.startOfferCycle();
        }
      }
    };

    this.pc.ondatachannel = (event) => {
      if (this.destroyed || this.pc !== pc) return;
      if (event.channel.label === 'control') {
        // The answering side receives the control channel here.
        this.cc = event.channel;
        this.setupControlChannel(this.cc);
        return;
      }
      this.dc = event.channel;
      this.setupDataChannel(this.dc);
    };
  }

  /**
   * While ICE is 'disconnected', re-check every ~2s: if no data has arrived
   * for 10s, the link is genuinely dead — fire onDisconnect. Any incoming
   * chunk resets the clock, so a slow-but-live drain never interrupts.
   */
  private startDisconnectStallWatch() {
    if (this.disconnectStallTimer) return;
    const check = () => {
      this.disconnectStallTimer = null;
      if (this.destroyed) return;
      if (this.pc?.connectionState === 'connected') return;
      const idle = Date.now() - this.lastIncomingActivity;
      if (idle >= 10_000) {
        diag('webrtc.stall_disconnect', true, `idle ${idle}ms while disconnected`);
        this.stopDisconnectStallWatch();
        this.notifyDirectDisconnect();
        return;
      }
      this.disconnectStallTimer = setTimeout(check, Math.min(2000, 10_000 - idle + 250));
    };
    this.disconnectStallTimer = setTimeout(check, 2000);
  }

  private stopDisconnectStallWatch() {
    if (this.disconnectStallTimer) {
      clearTimeout(this.disconnectStallTimer);
      this.disconnectStallTimer = null;
    }
  }

  private setupDataChannel(channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    // Hint to the browser: fire the bufferedamountlow event when the send
    // buffer drops to 1 MB, so we can resume sending without polling.
    channel.bufferedAmountLowThreshold = 1024 * 1024;
    // Diagnostics: keep the Network Lab's live DC state/buffered readouts
    // pointed at the current channel (re-created on renegotiation).
    setDataChannel(channel);
    channel.onopen = () => {
      if (this.destroyed || this.dc !== channel) return;
      this.isRelayFallback = false;
      this.channelOpenedAt = Date.now();
      diag('webrtc.channel_open', true);
      this.determineConnectionType();
      void this.sendHello();
      if (this.onOpen) this.onOpen();
    };
    channel.onmessage = (event) => {
      if (this.destroyed || this.dc !== channel) return;
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        if (bytes.length >= 8 &&
            bytes[0] === 0x53 && bytes[1] === 0x54 && bytes[2] === 0x46 && bytes[3] === 0x52 &&
            bytes[4] === 0x41 && bytes[5] === 0x47 && bytes[6] === 0x30 && bytes[7] === 0x31) {
          void this.acceptDirectFragment(event.data);
          return;
        }
      }
      void this.handleIncomingData(event.data);
    };
    channel.onclose = () => {
      if (this.destroyed || this.dc !== channel) return;
      diag('webrtc.channel_closed', true);
      this.notOpenSince = Date.now();
      // If the PC didn't already record an ICE failure, a closed channel
      // before any open means the SCTP association died — classify it.
      if (!this.lastFailureCode && !this.isRelayFallback) this.lastFailureCode = 'DATA_CHANNEL_FAILED';
      this.notifyDirectDisconnect();
    };
  }

  /**
   * The dedicated control channel. Only the initiating side opens it (one
   * offer/answer negotiation covers both directions once it's open). Ordered
   * + reliable like the chat channel, but its send buffer is its OWN — a
   * cancel/receipt/seen never waits behind megabytes of file chunks.
   */
  private openControlChannel() {
    try {
      this.cc = this.pc!.createDataChannel('control', { negotiated: false, ordered: true });
      this.setupControlChannel(this.cc);
    } catch { /* control is an optimization — the legacy path still works */ }
  }

  private setupControlChannel(channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 64 * 1024;
    channel.onopen = () => {
      if (this.destroyed || this.cc !== channel) return;
      this.ccOpen = true;
      diag('webrtc.control_open', true);
    };
    channel.onmessage = (event) => {
      if (this.destroyed || this.cc !== channel) return;
      if (typeof event.data !== 'string') return;
      void this.handleControlMessage(event.data);
    };
    channel.onclose = () => {
      if (this.destroyed || this.cc !== channel) return;
      this.ccOpen = false;
    };
  }

  /**
   * Control packets on the dedicated channel are SMALL JSON strings (they
   * carry ids and numbers, never payloads), encrypted with the same E2E key
   * as everything else. Format: 'C' prefix + encrypted JSON — distinguishable
   * at a glance from bulk-channel traffic in packet captures.
   */
  private async handleControlMessage(serialized: string) {
    if (!serialized.startsWith('C')) return;
    let inner: { type?: string; [k: string]: unknown };
    try {
      const key = await this.waitForCrypto();
      inner = JSON.parse(await decryptText(serialized.slice(1), key));
    } catch (e) {
      // Malformed control packets are dropped — they can be adversarial
      // input or wire corruption, so this stays at debug level and out of
      // the diagnostics ring (a flooding peer must not evict real events).
      logDebug('Dropping malformed control packet', e);
      return;
    }
    try {
      this.routeControl(inner);
    } catch (e) {
      // Decrypt+parse SUCCEEDED, so this exception came from our own
      // handler or a callback it invoked — a real bug, never adversarial
      // input. It must be loud: swallowing it here used to make application
      // errors indistinguishable from bad input.
      diag('control.handler_error', false, `${String(inner?.type ?? '?')} — ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      logError('Control handler threw', e);
    }
  }

  /** One routing table for control semantics, used by BOTH the dedicated
   *  channel and the legacy in-chat path — so old and new peers interop. */
  private routeControl(inner: { type?: string; [k: string]: unknown }) {
    if (!inner || typeof inner.type !== 'string') return;
    const validOfferNonce = (value: unknown) => typeof value === 'string' && value.length <= 64 ? value : undefined;
    const validOfferAttempt = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
    switch (inner.type) {
      case 'cancel':
        if (typeof inner.transferId === 'string') {
          const offerNonce = validOfferNonce(inner.offerNonce);
          diag('fileoffer.cancel_rx', true, `${inner.transferId.slice(0, 8)}:${offerNonce ? offerNonce.slice(0, 8) : 'legacy'}:${this.incomingFileOffers.has(inner.transferId) ? 'pending' : 'none'}`);
          if (offerNonce) {
            rememberCancelledFileOfferNonce(offerNonce);
          }
          const currentNonce = incomingFileOfferAttemptStates.get(inner.transferId)?.nonce;
          if (!(offerNonce && currentNonce && offerNonce !== currentNonce)) {
            this.incomingFileOffers.get(inner.transferId)?.respond(false, 'cancelled');
            this.offeredBinaryTransfers.delete(inner.transferId);
            acceptedFileOffers.delete(inner.transferId);
            diag('transfer.cancelled', true, inner.transferId.slice(0, 8));
            clearTransferStateImpl(inner.transferId);
            this.transferControllers.get(inner.transferId)?.abort();
            if (this.onCancel) this.onCancel(inner.transferId, 'cancelled');
          }
        }
        return;
      case 'file_offer_result':
        if (typeof inner.transferId === 'string' && typeof inner.accepted === 'boolean') {
          const reason = inner.reason === 'declined' || inner.reason === 'expired' || inner.reason === 'cancelled' ? inner.reason : undefined;
          const offerNonce = validOfferNonce(inner.offerNonce);
          const expectedNonce = this.outgoingFileOfferNonces.get(inner.transferId);
          // A missing nonce is the legacy-compatible form. A present but
          // different nonce belongs to an older attempt of this transfer id
          // and must not settle the fresh consent wait.
          if (!(expectedNonce && offerNonce && offerNonce !== expectedNonce)) {
            this.outgoingFileOffers.get(inner.transferId)?.(inner.accepted, reason);
          }
        }
        return;
      case 'queue_wait':
        if (typeof inner.transferId === 'string') this.onFileQueueWait?.(inner.transferId);
        return;
      case 'file_offer': {
        if (typeof inner.transferId !== 'string' || inner.transferId.length > 64 || typeof inner.name !== 'string' || typeof inner.size !== 'number' || !Number.isSafeInteger(inner.size) || inner.size < 0 || inner.size > MAX_TRANSFER_SIZE) return;
        const transferId = inner.transferId;
        const offerNonce = validOfferNonce(inner.offerNonce);
        const offerAttempt = validOfferAttempt(inner.offerAttempt);
        const latestOfferAttempt = incomingFileOfferAttemptStates.get(transferId)?.attempt ?? 0;
        if (offerAttempt && offerAttempt < latestOfferAttempt) {
          // A lower numbered attempt can only be a stale frame. Answer it so
          // its sender settles, but never let it displace the newer consent.
          void this.sendControl({ type: 'file_offer_result', transferId, accepted: false, reason: 'cancelled', ...(offerNonce ? { offerNonce } : {}) });
          return;
        }
        if (offerNonce && cancelledFileOfferNonces.has(offerNonce)) {
          diag('fileoffer.offer_rx', true, `${transferId.slice(0, 8)}:${offerNonce.slice(0, 8)}:suppressed`);
          // The cancel arrived first. Close the already-visible metadata row
          // honestly, but never present consent for an offer the sender
          // already withdrew.
          this.onFileOfferEnd?.(transferId, false, 'cancelled');
          void this.sendControl({ type: 'file_offer_result', transferId, accepted: false, reason: 'cancelled', offerNonce });
          return;
        }
        rememberReceiveFileMeta(transferId, inner.name, inner.size, inner.mimeType);
        const pendingOffer = this.incomingFileOffers.get(transferId);
        if (pendingOffer) {
          // Retry commonly reuses the transfer id. A fresh nonce is a new
          // attempt, so if it overtakes the old cancel it replaces the stale
          // prompt instead of disappearing behind it. Same-nonce duplicates
          // and legacy duplicates remain idempotent.
          const newerAttempt = offerAttempt !== undefined && offerAttempt > (pendingOffer.offerAttempt ?? 0);
          // Pre-attempt peers still carry unique nonces. Treat a different
          // nonce as newer there; an attempts-aware peer gets deterministic
          // ordering instead of that compatibility heuristic.
          const legacyRetry = offerAttempt === undefined && !!offerNonce && pendingOffer.offerNonce !== offerNonce;
          if (!(newerAttempt || legacyRetry)) return;
          pendingOffer.respond(false, 'cancelled');
        }
        if (offerNonce || offerAttempt) rememberIncomingFileOfferAttemptState(transferId, offerNonce, offerAttempt);
        // A fresh link may be recovering a lost final acknowledgement, not
        // delivering another file. Keep the existing download intact.
        if (acceptedFileOffers.has(transferId) || completedReceives.has(transferId)) { void this.sendControl({ type: 'file_offer_result', transferId, accepted: true, ...(offerNonce ? { offerNonce } : {}) }); return; }
        if (!this.onFileOffer || this.incomingFileOffers.size >= MAX_PENDING_FILE_OFFERS) {
          // Even an automatic refusal must close the metadata bubble honestly;
          // there is no consent sheet left to answer in this path.
          this.onFileOfferEnd?.(transferId, false, 'cancelled');
          void this.sendControl({ type: 'file_offer_result', transferId, accepted: false, reason: 'cancelled', ...(offerNonce ? { offerNonce } : {}) });
          return;
        }
        // Expiry is deliberately owned by the presentation store, not by a
        // transport wall-clock timer: only the sheet that can actually be
        // presented starts a consent lease, and queued sheets wait behind it.
        const respond = (accepted: boolean, reason?: TransferCancelReason) => {
          const current = this.incomingFileOffers.get(transferId);
          if (current?.respond !== respond) return;
          this.incomingFileOffers.delete(transferId);
          if (accepted) {
            acceptedFileOffers.add(transferId);
            if (acceptedFileOffers.size > 128) acceptedFileOffers.delete(acceptedFileOffers.values().next().value!);
            // Consent must not allocate a bounded receive sink: accepting a
            // large batch would evict older in-flight transfers before their
            // first byte. The resume_query handler lazy-registers on demand —
            // a query means the sender is actively resuming, so the sink open
            // and witness restore happen exactly when they are needed, never
            // circularly: fresh sends skip the query and register at first byte.
            // The durable witness is only *read* after consent, and this consent
            // gate remains the authorization boundary for that read.
          } else {
            this.offeredBinaryTransfers.delete(transferId);
          }
          const outcomeReason = accepted ? undefined : reason ?? 'declined';
          this.onFileOfferEnd?.(transferId, accepted, outcomeReason);
          void this.sendControl({ type: 'file_offer_result', transferId, accepted, ...(accepted ? {} : { reason: outcomeReason }), ...(offerNonce ? { offerNonce } : {}) });
        };
        this.incomingFileOffers.set(transferId, { respond, ...(offerNonce ? { offerNonce } : {}), ...(offerAttempt ? { offerAttempt } : {}) });
        diag('fileoffer.offer_rx', true, `${transferId.slice(0, 8)}:${offerNonce ? offerNonce.slice(0, 8) : 'legacy'}:presented`);
        this.onFileOffer({ transferId, name: inner.name.slice(0, 255), size: inner.size, mimeType: typeof inner.mimeType === 'string' ? inner.mimeType.slice(0, 128) : '', preview: safeFilePreview(inner.preview) }, respond);
        return;
      }
      case 'ack':
        if (typeof inner.transferId === 'string' && typeof inner.received === 'number' && Number.isSafeInteger(inner.received) && inner.received >= 0) {
          const p = sendProgress.get(inner.transferId);
          if (p && inner.received > p.total) return;
          if (p) {
            p.acked = Math.max(p.acked, inner.received);
            // Confirmed progress is the progress that matters — emit here as
            // well as at write time, because a fast sender finishes writing
            // long before the final acks arrive.
            if (this.onFileProgress) this.onFileProgress(inner.transferId, Math.min(p.acked, p.total), p.total);
          }
          const waiter = ackWaiters.get(inner.transferId);
          waiter?.(inner.received, typeof inner.requestId === 'string' ? inner.requestId : undefined, inner.complete === true);
          if (inner.complete === true) this.onTransferCompleteAck?.(inner.transferId);
        }
        return;
      case 'pause':
        if (typeof inner.transferId === 'string') {
          this.pauseSends.add(inner.transferId);
          this.onTransferPause?.(inner.transferId);
        }
        return;
      case 'resume':
        if (typeof inner.transferId === 'string') {
          this.pauseSends.delete(inner.transferId);
          this.onTransferResume?.(inner.transferId);
        }
        return;
      case 'resume_query': {
        // The peer is re-sending a transfer after a reconnect and wants to
        // know where to start. Answer with our contiguous prefix — the first
        // missing index is the safe resume point (RAM and OPFS paths alike).
        if (typeof inner.transferId !== 'string') return;
        const transferId = inner.transferId;
        const completed = completedReceives.get(transferId);
        let partial = partialReceives.get(transferId);
        if (!partial && acceptedFileOffers.has(transferId)) {
          const rememberedSize = receiveFileMeta.get(transferId)?.size;
          const total = this.offeredBinaryTransfers.get(transferId)
            ?? (typeof rememberedSize === 'number' && rememberedSize > 0 ? chunkCountForSize(rememberedSize) : undefined);
          if (total !== undefined) {
            this.registerBinaryTransfer(transferId, total);
            partial = partialReceives.get(transferId);
          }
        }
        const requestId = typeof inner.requestId === 'string' && inner.requestId.length <= 64 ? inner.requestId : undefined;
        const answer = (prefix: number, complete: boolean) => {
          void this.sendControl({ type: 'ack', transferId, received: prefix, complete, ...(requestId ? { requestId } : {}) });
        };
        if (completed !== undefined) {
          answer(completed, true);
          return;
        }
        if (!partial) {
          answer(0, false);
          return;
        }
        // OPFS restoration reads IndexedDB and reopens the backing file
        // asynchronously. A resume query can legally arrive in that narrow
        // window; answering zero would discard bytes we are in the middle of
        // proving. `ready` always settles (including the memory fallback), so
        // wait for it and then answer the honest, current contiguous floor.
        void partial.ready.then(() => {
          if (this.destroyed) return;
          const live = partialReceives.get(transferId);
          if (live !== partial) {
            answer(0, false);
            return;
          }
          const prefix = partial.opfs
            ? firstMissingBitmap(partial.opfs.bitmap)
            : partial.chunks ? firstMissing(partial.chunks) : 0;
          answer(prefix, false);
        });
        return;
      }
      case 'file_hash':
        if (typeof inner.transferId === 'string' && typeof inner.sha256 === 'string') {
          if (this.onFileHash) this.onFileHash(inner.transferId, inner.sha256);
        }
        return;
      case 'queued_start':
        // The peer's queue freed a slot for this transfer — flip our
        // 'waiting' bubble to 'receiving'. Rides the control channel, so
        // it's never delayed by bulk traffic (that's the point of the queue).
        if (typeof inner.transferId === 'string' && this.onQueuedSendStart) {
          this.onQueuedSendStart(inner.transferId);
        }
        return;
      case 'receipt':
        if (typeof inner.messageId === 'string' && this.onReceipt) this.onReceipt(inner.messageId);
        return;
      case 'message_resync':
        if (typeof inner.afterSeq === 'number' && Number.isSafeInteger(inner.afterSeq)
            && inner.afterSeq >= 0 && inner.afterSeq <= 1_000_000_000) {
          this.onMessageResync?.(inner.afterSeq);
        }
        return;
      case 'history_sync_offer':
        if (typeof inner.syncId === 'string' && inner.syncId.length > 0 && inner.syncId.length <= 64
            && typeof inner.count === 'number' && Number.isSafeInteger(inner.count) && inner.count >= 0 && inner.count <= 100_000
            && typeof inner.newestTs === 'number' && Number.isFinite(inner.newestTs)) {
          this.onHistorySyncOffer?.({ syncId: inner.syncId, count: inner.count, newestTs: inner.newestTs });
        }
        return;
      case 'history_sync_accept':
        if (typeof inner.syncId === 'string' && inner.syncId.length > 0 && inner.syncId.length <= 64
            && typeof inner.accepted === 'boolean'
            && Array.isArray(inner.haveIds) && inner.haveIds.length <= 2_000
            && inner.haveIds.every((id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 80)) {
          this.onHistorySyncAccept?.({ syncId: inner.syncId, accepted: inner.accepted, haveIds: inner.haveIds as string[] });
        }
        return;
      case 'history_sync_batch':
        if (typeof inner.syncId === 'string' && inner.syncId.length > 0 && inner.syncId.length <= 64
            && typeof inner.seq === 'number' && Number.isSafeInteger(inner.seq) && inner.seq >= 0 && inner.seq <= 1_000_000
            && typeof inner.done === 'boolean'
            && Array.isArray(inner.messages) && inner.messages.length <= 64
            && (inner.total === undefined || (typeof inner.total === 'number' && Number.isSafeInteger(inner.total) && inner.total >= 0 && inner.total <= 100_000))) {
          this.onHistorySyncBatch?.({ syncId: inner.syncId, seq: inner.seq, done: inner.done, messages: inner.messages as unknown[], total: typeof inner.total === 'number' ? inner.total : undefined });
        }
        return;
      case 'seen':
        if (typeof inner.messageId === 'string' && this.onSeen) this.onSeen(inner.messageId);
        return;
      case 'typing':
        if (inner.state === 'start' || inner.state === 'stop') this.onTyping?.(inner.state);
        return;
      case 'hop':
        // An offer to stay linked. Nothing happens until the person accepts.
        if (typeof inner.link === 'string' && inner.link.length <= 400) this.onHop?.(inner.link);
        return;
      case 'reaction':
        if (typeof inner.messageId === 'string' && typeof inner.emoji === 'string'
            && inner.emoji.length > 0 && inner.emoji.length <= 8) {
          this.onReaction?.(inner.messageId, inner.emoji, inner.on === 1);
        }
        return;
      case 'message_edit':
        if (typeof inner.messageId === 'string' && inner.messageId.length <= 80
            && typeof inner.text === 'string' && new Blob([inner.text]).size <= MAX_TEXT_BYTES
            && typeof inner.editedAt === 'number' && Number.isSafeInteger(inner.editedAt) && inner.editedAt > 0) {
          this.onMessageEdit?.(inner.messageId, inner.text, inner.editedAt);
        }
        return;
      case 'bye':
        // The peer is leaving ON PURPOSE (closed the tab, hit Disconnect).
        // Arrives ~instantly over the still-open channel — far ahead of the
        // server's 60s seat-grace peer_disconnected — so the UI skips the
        // calm "Reconnecting…" window entirely: an intentional goodbye is
        // not a stall, there is nothing to wait for.
        diag('peer.bye', true);
        if (this.onDisconnectImmediate) this.onDisconnectImmediate();
        return;
      case 'hello':
        // A refreshed page lost our hello, even if this surviving link still
        // knows its capabilities. Reply once, never bounce replies forever.
        if (this.peerRelayFragments === null || inner.requestReply === true) void this.sendHello(false);
        this.peerRelayFragments = Array.isArray(inner.features) && inner.features.includes('relay-fragments-v1');
        this.peerDcFragments = Array.isArray(inner.features) && inner.features.includes('dc-fragments-v1');
        this.peerFileAcks = Array.isArray(inner.features) && inner.features.includes('file-ack-v1');
        this.peerFileOffers = this.peerFileOffers === true || (Array.isArray(inner.features) && inner.features.includes('file-offer-v1'));
        // Metadata can arrive while the hello is still in flight. Those
        // expectations were parked instead of opening a possibly consented
        // OPFS restore; now that the capability answer is known, activate the
        // legacy ones immediately and the consent-gated ones only after Accept.
        for (const [transferId, total] of [...this.offeredBinaryTransfers]) {
          if (this.peerFileOffers === false || acceptedFileOffers.has(transferId)) {
            this.registerBinaryTransfer(transferId, total);
          }
        }
        for (const done of this.relayCapabilityWaiters) done();
        if (typeof inner.name === 'string') {
          this.remoteDisplayName = inner.name;
          this.onHello?.(inner.name, typeof inner.platform === 'string' && ['phone', 'tablet', 'desktop'].includes(inner.platform) ? inner.platform : undefined);
        }
        if (this.onPeerCapabilities) {
          // Capability negotiation: intersect our features with the peer's so
          // both sides agree on the usable protocol surface. A legacy peer
          // (no protocolVersion field) reports v1 with an empty feature set —
          // every optional feature degrades to the legacy path.
          const peerFeatures = Array.isArray(inner.features)
            ? inner.features.filter((f: unknown): f is string => typeof f === 'string')
            : [];
          const mask = PeerManager.FEATURES.filter(f => peerFeatures.includes(f));
          this.onPeerCapabilities({
            name: typeof inner.name === 'string' ? inner.name : '',
            protocolVersion: typeof inner.protocolVersion === 'number' ? inner.protocolVersion : 1,
            features: peerFeatures,
            featureMask: mask,
          });
        }
        return;
      default:
        return;
    }
  }

  /**
   * Inbound signaling for THIS link, dispatched by the multi-device router
   * (signalRouter) by participant id. The old per-instance socket listeners
   * are gone: with N links alive, a blanket socket.on('signal') delivered
   * every peer's offers to every manager. `from` still binds an unbound
   * link (the 1-to-1 flow where the answerer learns its peer from the
   * first offer).
   */
  public acceptSignal = async ({ from, signal }: { from: string; signal: SignalData }) => {
    if (this.destroyed) return;
    if (!this.peerId) this.peerId = from;
    if (!this.router.has(from, this)) this.router.register(from, this);

    if (!this.pc) {
      this.createPeerConnection();
    } else if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed') {
      // A stale connection from a previous attempt — rebuild so we can
      // accept a fresh offer (e.g. after the peer recovered).
      this.teardownPeerConnection();
      this.createPeerConnection();
    }

    if (!this.pc) return;
    try {
      if (signal.type === 'offer') {
        diag('webrtc.offer_received', true, `from ${(from || '').slice(0, 8)}`);
        // The handshake is live on the receiving side too.
        if (!this.isReady()) this.onNegotiating?.();
        // Handle SDP glare defensively (both sides offered) by rolling back
        // our local offer before accepting theirs.
        if (this.pc!.signalingState !== 'stable') {
          try {
            await this.pc!.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
          } catch { /* already stable */ }
        }
        await this.pc!.setRemoteDescription(new RTCSessionDescription(signal as RTCSessionDescriptionInit));

        for (const candidate of this.iceCandidatesQueue) {
          try { await this.pc!.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* stale */ }
        }
        this.iceCandidatesQueue = [];

        const answer = await this.pc!.createAnswer();
        await this.pc!.setLocalDescription(answer);
        this.getTransport().emit('signal', {
          roomId: this.roomId,
          to: from,
          signal: { type: 'answer', sdp: this.pc!.localDescription!.sdp }
        });
        diag('webrtc.answer_sent', true, `to ${(from || '').slice(0, 8)}`);
      } else if (signal.type === 'answer') {
        diag('webrtc.answer_received', true, `from ${(from || '').slice(0, 8)}`);
        await this.pc!.setRemoteDescription(new RTCSessionDescription(signal as RTCSessionDescriptionInit));
      } else if (signal.type === 'candidate') {
        if (this.pc!.remoteDescription) {
          try { await this.pc!.addIceCandidate(new RTCIceCandidate(signal.candidate)); } catch { /* stale */ }
        } else {
          this.iceCandidatesQueue.push(signal.candidate);
        }
      }
    } catch {
      // Signaling is best-effort; the initiator retry loop recovers.
    }
  };

  /** Reassemble STFRAG01 frames sent over a direct DataChannel whose SCTP
   *  maxMessageSize (RFC 8831 §6.6) is smaller than a 128 KiB chunk packet. */
  private async acceptDirectFragment(frame: ArrayBuffer) {
    if (this.destroyed) return;
    if (!this.dcAssembly) {
      const { RelayBinaryAssembler } = await loadRelayCodec();
      if (this.destroyed) return;
      this.dcAssembly ??= new RelayBinaryAssembler();
    }
    const packet = this.dcAssembly.push(frame);
    if (!packet) return;
    void this.handleIncomingData(packet);
  }

  private directMaxMessageSize(): number | null {
    const max = this.pc?.sctp?.maxMessageSize;
    return typeof max === 'number' && Number.isFinite(max) && max > 0 ? Math.floor(max) : null;
  }

  /** Relay chunks addressed to THIS link (routed by participant id) — inert
   *  once destroyed. */
  public acceptRelay = async (data: string | ArrayBuffer) => {
    if (this.destroyed) return;
    // Incoming relay traffic is the one wake source a backgrounded tab never
    // throttles — every arriving frame re-checks the send budget early, so a
    // clamped timer can never cap the lane below the rate acknowledgements
    // and peer traffic already sustain.
    void loadRelayCodec().then(({ notifyRelayActivity }) => notifyRelayActivity()).catch(() => {});
    if (data instanceof ArrayBuffer) {
      if (!this.relayAssembly) {
        const { RelayBinaryAssembler } = await loadRelayCodec();
        if (this.destroyed) return;
        this.relayAssembly ??= new RelayBinaryAssembler();
      }
      const packet = this.relayAssembly.push(data);
      if (!packet) return;
      data = packet;
    }
    void this.handleIncomingData(data);
  };

  private async sendRelay(data: string | ArrayBuffer, signal?: AbortSignal): Promise<void> {
    const socket = this.getTransport();
    const payload = { roomId: this.roomId, to: this.peerId || undefined, data };
    try {
      if (socket.sendRelay) await socket.sendRelay(payload, signal);
      else socket.emit('relay_message', payload);
    } catch {
      throw signal?.aborted && !(signal.reason instanceof TransferInterruptedError)
        ? new TransferCancelledError() : new TransferInterruptedError();
    }
  }

  private async sendRelayBinary(packet: ArrayBuffer, signal?: AbortSignal): Promise<void> {
    let resolveDone!: () => void;
    let rejectDone!: (error: unknown) => void;
    const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    const invoked = this.relayBinaryTail.then(async () => {
      try {
        const { relayBinaryFrames, relayFrameDelay, waitRelayBudget, RELAY_PACKET_LIMIT, waitForRelayCapability } = await loadRelayCodec();
        const socket = this.getTransport();
        const advertisedFrameLimit = await socket.relayBinaryFrameLimit?.();
        const frameLimit = typeof advertisedFrameLimit === 'number' && advertisedFrameLimit > 0
          ? advertisedFrameLimit
          : RELAY_PACKET_LIMIT;
        const exceedsWorkerFrame = packet.byteLength > frameLimit;
        if (exceedsWorkerFrame && packet.byteLength > RELAY_PACKET_LIMIT && this.peerRelayFragments === null) {
          void this.sendHello();
          await waitForRelayCapability(this.relayCapabilityWaiters);
        }
        if (this.destroyed) throw new TransferInterruptedError();
        const frames = exceedsWorkerFrame && this.peerRelayFragments ? relayBinaryFrames(packet) : [packet];
        const sends: Promise<void>[] = [];
        for (const data of frames) {
          // Every frame that enters the lane must consume exactly one token.
          // A deficit sleep only waits for a refill — it does not pay — so
          // re-check after waking: concurrent senders that wake together
          // cannot double-spend the same token, and the shared-lane budget
          // stays exact under any number of concurrent recipients.
          let delay = relayFrameDelay();
          while (delay > 0) {
            if (this.destroyed) throw new TransferInterruptedError();
            if (signal?.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
            await waitRelayBudget(delay);
            delay = relayFrameDelay();
          }
          if (this.destroyed) throw new TransferInterruptedError();
          if (signal?.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
          sends.push(this.sendRelay(data, signal));
        }
        // Frame order is fixed by the time each send enters the socket lane.
        // Completion is allowed to trail invocation; the file loop bounds how
        // far it trails, so backpressure still reaches the reader honestly.
        Promise.all(sends).then(() => resolveDone(), rejectDone);
      } catch (error) {
        rejectDone(error);
      }
    });
    // A failed or cancelled packet must not poison the invocation lane for
    // later packets/retries; the caller still receives the original rejection.
    this.relayBinaryTail = invoked.catch(() => {});
    return done;
  }

  private setupSocketListeners() {
    // Register with the shared multi-device router instead of touching the
    // socket directly — one socket, N links, frames dispatched by participant
    // id. A link that does not know its peer yet (the answering side) parks
    // itself as the router's fallback so the FIRST offer finds a handler;
    // acceptSignal binds the id and promotes it to a full registration.
    if (this.peerId) this.router.register(this.peerId, this);
    else if (!this.isInitiator) this.router.registerFallback(this);
    this.armRelayFallback();
  }

  private armRelayFallback() {
    if (this.relayFallbackTimer) clearTimeout(this.relayFallbackTimer);
    // Fallback: if WebRTC never opens within the probe window, switch the
    // connection badge to relay. Only surface the partner as reachable if
    // a peer has actually joined (peerId set) — a creator waiting alone
    // must stay on the pairing screen. The timer is staggered: we first
    // show "Establishing connection…" (no relay badge) at 2s, then actually
    // fall back to relay at 5s if the data channel still isn't open. This
    // avoids prematurely showing relay on a slow ICE negotiation while
    // still catching real connectivity failures quickly.
    this.relayFallbackTimer = setTimeout(() => {
      if (this.destroyed) return;
      if (!this.dc || this.dc.readyState !== 'open') {
        // Staggered approach: first attempt at 5s, second at 8s
        if (!this.isRelayFallback) {
          this.isRelayFallback = true;
          diag('webrtc.relay_fallback', true);
          if (this.onConnectionTypeChange) this.onConnectionTypeChange('relay');
          if (!this.peerId) {
            const peer = this.resolveRelayPeer?.();
            if (peer) this.attach(peer);
          }
          void this.sendHello();
          if (this.peerId && this.onOpen) this.onOpen();
        }
      }
    }, 5000);
  }

  public expectBinaryTransfer(transferId: string, totalChunks: number) {
    if (completedReceives.has(transferId)) return;
    // A malicious peer can claim an astronomical file and watch the receiver
    // allocate itself to death — the OPFS bitmap alone costs one byte per
    // chunk, so a fake 500 TiB file is a 4 GiB allocation. The protocol
    // maximum (1 TB) is enforced here, before anything stores or allocates.
    if (!Number.isSafeInteger(totalChunks) || totalChunks <= 0 || totalChunks > MAX_CHUNKS) return;
    if (this.peerFileOffers !== false) {
      // Metadata/consent can lead actual bytes by many queued files. While
      // capability state is unknown (null), do not open an OPFS restore yet:
      // if the peer does support consent, the durable bitmap may be read only
      // after Accept. A legacy peer is retroactively registered when its
      // hello proves that file-offer consent does not exist.
      this.offeredBinaryTransfers.set(transferId, totalChunks);
      if (this.offeredBinaryTransfers.size > 128) this.offeredBinaryTransfers.delete(this.offeredBinaryTransfers.keys().next().value!);
      // Consent alone must not allocate a bounded receive sink: a large
      // accepted batch would evict older in-flight transfers before their
      // first byte. Registration happens when bytes actually exist — either
      // orphaned chunks that preceded consent, or the first post-consent
      // packet through the data path. OPFS restore is unaffected either way:
      // the witness is read when the sink opens, whenever that happens.
      if (this.peerFileOffers === true && acceptedFileOffers.has(transferId) && orphanChunks.has(transferId)) this.registerBinaryTransfer(transferId, totalChunks);
      return;
    }
    this.registerBinaryTransfer(transferId, totalChunks);
  }

  private registerBinaryTransfer(transferId: string, totalChunks: number) {
    // The allocation boundary is the last line of defense: nothing may turn
    // a peer's claim into memory without passing the protocol maximum, no
    // matter which upstream path carried it here.
    if (!Number.isSafeInteger(totalChunks) || totalChunks <= 0 || totalChunks > MAX_CHUNKS) return;
    this.offeredBinaryTransfers.delete(transferId);
    const existing = partialReceives.get(transferId);
    const totalBytes = totalChunks * CHUNK_SIZE;
    // Stream to disk for large files when the browser supports it; small files
    // stay in RAM (faster, no OPFS cleanup needed). This is what lets a phone
    // receive a multi-GB movie: the file never accumulates in memory.
    const useOpfs = totalBytes >= opfsThresholdBytes() && canStreamToOpfs();
    // An initializing disk writer has no opfs value yet; a quota fallback
    // may stay in RAM. Repeated metadata must preserve either in-flight sink.
    if (!existing || existing.total !== totalChunks) {
      let resolveReady!: () => void;
      const ready = new Promise<void>(r => { resolveReady = r; });
      const exactSize = receiveFileMeta.get(transferId)?.size;
      const rec: PartialReceive = {
        chunks: useOpfs ? null : new Array(totalChunks),
        opfs: null,
        ready,
        received: 0,
        receivedBytes: 0,
        fileSize: typeof exactSize === 'number' && exactSize >= 0 ? exactSize : totalBytes,
        total: totalChunks,
        updatedAt: Date.now(),
        opfsPersistDirty: false,
        opfsPersistSerial: 0,
        opfsPersistWriting: false,
        opfsPersistAgain: false,
        opfsPersistGeneration: 0,
        opfsPersistFailureLoud: false,
        restoredFromDisk: false,
      };
      if (useOpfs) {
        installOpfsMaintenance();
        // Fire the sink open asynchronously; the first chunk handler awaits
        // `ready` before writing, so nothing is lost to the race. Opening is
        // also the restore boundary: the durable witness and the physical OPFS
        // file must agree before one post-reload byte is accepted.
        openOpfsReceiveSink(transferId, totalChunks).then(({ sink, restored }) => {
          if (partialReceives.get(transferId) !== rec) {
            // The LRU/cancel path may retire the record while IndexedDB and
            // the exclusive OPFS lock are still opening. Do not leak a live
            // writer or backing file into that already-forgotten receive.
            void closeOpfsSink(sink);
            resolveReady();
            return;
          }
          rec.opfs = sink;
          if (restored) {
            rec.received = restored.receivedChunks;
            rec.receivedBytes = restored.verifiedBytes;
            rec.restoredFromDisk = true;
            diag('transfer.opfs_restore', true, `${transferId.slice(0, 8)} floor=${restored.floor}/${totalChunks} chunks=${restored.receivedChunks}`);
          }
          resolveReady();
          if (rec.received === totalChunks) this.finalizeOpfsReceive(transferId, rec);
        }).catch((error) => {
          // OPFS failed (quota, a missing/corrupt backing file, or no worker
          // support) — this page falls back to memory for the rest of its
          // lifetime. Memory bytes still cannot survive a browser restart.
          diag('transfer.opfs_open_failed', false, `${transferId.slice(0, 8)} — ${String((error as Error)?.message ?? error).slice(0, 100)}`);
          rec.opfs = null;
          rec.chunks = new Array(totalChunks);
          void deleteOpfsReceiveState(transferId);
          resolveReady();
        });
      } else {
        resolveReady();
      }
      partialReceives.set(transferId, rec);
      // Flush chunks that raced ahead of this metadata (the metadata is a
      // chunk-envelope text message whose decrypt completes in a later task,
      // so a fast binary packet can land first). Re-inject them through the
      // normal binary handler — the record now exists, so they process with
      // full progress/ack/completion logic; the duplicate check skips repeats.
      const orphans = orphanChunks.get(transferId);
      if (orphans) {
        orphanChunks.delete(transferId);
        const idBytes = uuidToBytes(transferId);
        for (let i = 0; i < orphans.sequences.length; i++) {
          const payload = orphans.chunks[i];
          const packet = new Uint8Array(16 + 4 + payload.byteLength);
          packet.set(idBytes, 0);
          new DataView(packet.buffer).setUint32(16, orphans.sequences[i], true);
          packet.set(new Uint8Array(payload), 20);
          void this.handleIncomingData(packet.buffer);
        }
        diag('transfer.orphans_flushed', true, `${orphans.sequences.length} chunks for ${transferId.slice(0, 8)}`);
      }
    } else {
      existing.updatedAt = Date.now();
    }
    // Bound memory: keep only the newest few partials (LRU by touch time).
    // A completed OPFS entry is left in place (its blob URL may be live) —
    // only incomplete disk sinks are closed + removed on eviction.
    if (partialReceives.size > MAX_PARTIALS) {
      const oldest = [...partialReceives.entries()]
        .sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
      if (oldest) {
        const [id, rec] = oldest;
        rec.opfsPersistGeneration++;
        if (rec.opfs && rec.received < rec.total) void closeOpfsSink(rec.opfs);
        void deleteOpfsReceiveState(id);
        partialReceives.delete(id);
      }
    }
  }

  /**
   * Finalize an OPFS receive exactly once its count says every position is
   * present. The count is only incremented after that position's sync write
   * returns, and this close is chained behind the same FIFO writer queue, so
   * a File is never exposed while an accepted chunk is still merely queued.
   * The durable receive row is removed before the completion callback: after
   * this point a reload must offer the finished file as completed-or-missing,
   * not "resume" it by writing into a closed backing file.
   */
  private finalizeOpfsReceive(transferId: string, transfer: PartialReceive) {
    const opfs = transfer.opfs;
    if (!opfs || opfs.completeQueued) return;
    opfs.completeQueued = true;
    void (async () => {
      try {
        if (transfer.received !== transfer.total) return;
        // The count only reaches total after every unique write has been
        // acknowledged, so there is no still-queued chunk behind this close.
        let file: File | null = null;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 2 && !file; attempt++) {
          try {
            if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 800));
            await opfs.writable.close();
            file = await opfs.handle.getFile();
          } catch (e) {
            lastError = e;
          }
        }
        if (!file) throw lastError instanceof Error ? lastError : new Error('OPFS finalization failed');
        opfs.closed = true;
        transfer.opfsPersistGeneration++;
        transfer.opfsPersistDirty = false;
        transfer.opfsPersistAgain = false;
        await deleteOpfsReceiveState(transferId);
        rememberCompletedReceive(transferId, transfer.total);
        // Unsolicited completion witness: a sender whose EOF-proof waiter
        // already died (interrupted send loop) still learns the truth.
        void this.sendControl({ type: 'ack', transferId, received: transfer.total, complete: true });
        transfer.updatedAt = Date.now();
        scheduleOpfsSweep(opfs);
        diag('transfer.received_complete', true, transferId.slice(0, 8));
        emitTransferNotice('received', undefined, transferId);
        this.onFileComplete?.(transferId, file);
      } catch (e) {
        // Leave every bitmap bit intact. A duplicate/retransmitted final chunk
        // can re-enter finalization later; if the tab is abandoned instead,
        // the checkpointed bytes + IndexedDB bitmap remain an honest resume.
        opfs.completeQueued = false;
        logError('Failed to finalize OPFS receive', e);
      }
    })();
  }

  private async handleIncomingData(data: string | ArrayBuffer) {
    this.lastIncomingActivity = Date.now();
    if (!this.cryptoKey) {
      await this.waitForCrypto();
    }

    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as TransferPayload;
        if (parsed.type === 'chunk') {
          if (parsed.version !== 1) return;
          if (parsed.total > MAX_CHUNKS || parsed.total <= 0) return;
          if (!Number.isInteger(parsed.sequence) || parsed.sequence < 0 || parsed.sequence >= parsed.total) return;
          if (typeof parsed.payload !== 'string') return;

          let transfer = this.incomingTextTransfers.get(parsed.transferId);
          if (!transfer) {
            transfer = { chunks: new Array(parsed.total), received: 0, total: parsed.total };
            this.incomingTextTransfers.set(parsed.transferId, transfer);
          }

          if (!transfer.chunks[parsed.sequence]) {
            transfer.chunks[parsed.sequence] = parsed.payload;
            transfer.received++;

            if (transfer.received === transfer.total) {
              const fullEncryptedText = transfer.chunks.join('');
              this.incomingTextTransfers.delete(parsed.transferId);
              let decrypted = '';
              let inner: unknown;
              try {
                decrypted = await decryptText(fullEncryptedText, this.cryptoKey);
                inner = JSON.parse(decrypted);
              } catch (e) {
                // A COMPLETE, structurally valid chunk series that fails
                // decrypt/parse is never adversarial-normal input — every
                // frame already passed the envelope checks. This is real
                // data loss the sender never hears about (the protocol has
                // no nack), so it must be loud here, not a quiet drop.
                diag('transfer.payload_lost', false, `${parsed.transferId.slice(0, 8)} — ${String((e as Error)?.message ?? e).slice(0, 120)}`);
                logError("Failed to decrypt text", e);
                return;
              }
              rememberAttachmentMetadata(inner);
              // Legacy control packets route through the SAME table as the
              // dedicated channel — one semantics, two transports.
              if (inner && typeof (inner as { type?: unknown }).type === 'string') {
                try {
                  this.routeControl(inner as { type?: string; [k: string]: unknown });
                } catch (e) {
                  // Same rule as the dedicated control channel: a handler
                  // exception after a clean decrypt is our own bug, never
                  // bad input — loud, and never re-delivered as chat text.
                  diag('control.handler_error', false, `${String((inner as { type?: unknown }).type)} — ${String((e as Error)?.message ?? e).slice(0, 120)}`);
                  logError('Control handler threw', e);
                }
                return;
              }
              try {
                if (this.onMessage) this.onMessage(decrypted);
              } catch (e) {
                // The decrypted payload was fine — a throwing message
                // handler is an application bug. It must not escape: the
                // outer fallback below would re-deliver the raw encrypted
                // envelope to onMessage as if it were chat text.
                diag('message.handler_error', false, String((e as Error)?.message ?? e).slice(0, 120));
                logError('Message handler threw', e);
              }
            }
          }
          return;
        }
        // Plain (unstructured) text message — handled below.
        if (this.onMessage) this.onMessage(data);
      } catch (e) {
        if (this.onMessage) this.onMessage(data);
      }
    } else if (data instanceof ArrayBuffer) {
      // Binary chunk
      if (data.byteLength < 20) return;
      const view = new DataView(data);
      const transferIdBytes = new Uint8Array(data, 0, 16);
      const transferId = bytesToUuid(transferIdBytes);
      // Enforce consent here, not just in a cooperative sender's byte loop.
      // Drop early chunks rather than buffering and replaying them on Accept.
      if (this.peerFileOffers === true && !acceptedFileOffers.has(transferId)) return;
      if (completedReceives.has(transferId)) return;
      const sequence = view.getUint32(16, true);
      const payload = data.slice(20);

      const total = this.offeredBinaryTransfers.get(transferId);
      if (total !== undefined && sequence < total) this.registerBinaryTransfer(transferId, total);

      let transfer = partialReceives.get(transferId);
      if (!transfer) {
        // The metadata (an async-decrypting text message) hasn't registered
        // this transfer yet. Buffer the chunk instead of dropping it — the
        // next expectBinaryTransfer() flushes it through the normal path.
        let orphan = orphanChunks.get(transferId);
        if (!orphan) {
          orphan = { sequences: [], chunks: [], bytes: 0 };
          orphanChunks.set(transferId, orphan);
        }
        if (orphan.bytes < ORPHAN_MAX_BYTES && !orphan.sequences.includes(sequence)) {
          orphan.sequences.push(sequence);
          orphan.chunks.push(payload);
          orphan.bytes += payload.byteLength;
          diag('transfer.chunk_orphaned', true, `${sequence} for ${transferId.slice(0, 8)}`);
        }
        if (orphanChunks.size > ORPHAN_MAX_ENTRIES) {
          const oldest = orphanChunks.keys().next().value;
          if (oldest !== undefined) orphanChunks.delete(oldest);
        }
        return;
      }
      if (sequence < 0 || sequence >= transfer.total) return;
      await transfer.ready;
      if (partialReceives.get(transferId) !== transfer) return;

      // Disk-backed path: mark the bitmap and stream the decrypted chunk to
      // the OPFS file at its byte offset. Out-of-order arrival is fine —
      // position-based sync writes land wherever they belong.
      if (transfer.opfs) {
        const opfs = transfer.opfs;
        if (opfs.closed) return;
        if (opfs.bitmap[sequence] !== 0) return; // duplicate or in-flight reservation

        let decrypted: ArrayBuffer;
        try {
          decrypted = await decryptBinaryChunk(payload, this.cryptoKey);
        } catch (e) {
          logError('Failed to decrypt binary chunk', e);
          return;
        }
        if (partialReceives.get(transferId) !== transfer || opfs.closed) return;
        if (opfs.bitmap[sequence] !== 0) return; // a concurrent duplicate won the decrypt race

        // Reserve BEFORE the write await, exactly like the memory path. The
        // sync writer serializes actual writes internally; this small bitmap
        // state machine is the receiver's dedupe/ownership record. A failed
        // write rolls 2 back to 0, so the sender can heal the hole.
        opfs.bitmap[sequence] = 2;
        // The sync worker TRANSFERS `decrypted` (neutering the main-thread
        // buffer) to avoid a per-chunk copy. Capture the plaintext length
        // before the write; reading byteLength after the await would be zero.
        const plaintextBytes = decrypted.byteLength;
        const writeDone = opfs.writable.write({ type: 'write', position: sequence * CHUNK_SIZE, data: decrypted });
        try {
          await writeDone;
          if (partialReceives.get(transferId) !== transfer) return;
          opfs.bitmap[sequence] = 1;
          opfs.highWater = Math.max(opfs.highWater, sequence * CHUNK_SIZE + plaintextBytes);
          transfer.received = Math.min(transfer.total, transfer.received + 1);
          // `plaintextBytes` is the number actually authenticated and written.
          // For a well-formed sender it equals the chunk grid length; using the
          // real length keeps the witness honest even for a malformed final chunk.
          transfer.receivedBytes = Math.min(transfer.fileSize, transfer.receivedBytes + plaintextBytes);
          transfer.updatedAt = Date.now();
          // The witness is dirty for lifecycle flushing after every write, but
          // the timer/IDB checkpoint itself is cadenced. No hot-loop write is
          // allowed to become one IndexedDB transaction per chunk.
          transfer.opfsPersistDirty = true;
          transfer.opfsPersistSerial++;

          if (this.onFileProgress) {
            this.onFileProgress(transferId, transfer.received, transfer.total);
          }
          // Ack cadence matches the memory path (every 4 chunks), not the
          // checkpoint cadence: acks only ever claim the contiguous floor,
          // and a crash simply resumes from the last PERSISTED position —
          // the design already heals ack/persist divergence, so the tighter
          // cadence costs nothing but tiny control frames while cutting the
          // sender's first-visible-progress latency by up to 8x. The
          // checkpointing itself stays at 32 — durability cadence and
          // feedback cadence are independent decisions.
          if (transfer.received % 4 === 0) {
            void this.sendControl({ type: 'ack', transferId, received: firstMissingBitmap(opfs.bitmap) });
          }
          if (transfer.received % 64 === 0) diag('transfer.received', true, `${transfer.received}/${transfer.total}`);
          if (transfer.received % OPFS_CHECKPOINT_CHUNKS === 0) queueOpfsStatePersist(transferId, transfer);

          if (transfer.received === transfer.total) this.finalizeOpfsReceive(transferId, transfer);
        } catch (e) {
          // Release the reservation: the chunk never landed on disk, so the
          // bit must not claim it did. The sender retransmits whatever the
          // ACK floor has not passed — a transient write failure heals
          // instead of permanently stalling the receive.
          if (opfs.bitmap[sequence] === 2) opfs.bitmap[sequence] = 0;
          logError('Failed to write binary chunk to OPFS', e);
        }
        return;
      }

      if (transfer.chunks && !transfer.chunks[sequence]) {
        // Reserve the slot BEFORE the await. Two peers can share the
        // module-level partialReceives map after join churn (a duplicate
        // PeerManager briefly exists); if the check ran after the decrypt
        // await, both instances would see the slot empty, both decrypt, and
        // both increment `received` — the transfer would "complete" with a
        // count that reached `total` while chunks were still missing, and the
        // reassembled file would fail its checksum (observed: 4-chunk relay
        // transfer assembled with only 2 present). Reserving synchronously
        // makes the second arrival a plain duplicate.
        transfer.chunks[sequence] = new Uint8Array(0); // placeholder reservation
        try {
          const decrypted = await decryptBinaryChunk(payload, this.cryptoKey);
          transfer.chunks[sequence] = decrypted;
          transfer.received++;
          transfer.updatedAt = Date.now();

          if (this.onFileProgress) {
            this.onFileProgress(transferId, transfer.received, transfer.total);
          }

          // Confirm progress to the sender every 4 chunks (~512 KB) so a
          // reconnect resumes from where the peer actually has data — and so
          // the sender's progress bar, which now moves ONLY with these
          // confirmations, reads as live motion rather than long freezes.
          // The ack is the contiguous prefix (first missing index) — a count
          // can overstate the safe resume position when chunks arrived out of
          // order, leaving a permanent hole. Acks are tiny control frames;
          // even a multi-GB transfer costs less than a percent overhead.
          if (transfer.received % 4 === 0) {
            void this.sendControl({ type: 'ack', transferId, received: firstMissing(transfer.chunks) });
          }

          if (transfer.received % 64 === 0) diag('transfer.received', true, `${transfer.received}/${transfer.total}`);

          if (transfer.received === transfer.total) {
            // Belt-and-braces before assembly: a reserved-but-unfilled slot
            // (a decrypt that never landed) must not become a hole in the
            // blob. Block assembly; the checksum never lies to the user.
            if (transfer.chunks.some(c => !c || c.byteLength === 0)) {
              diag('transfer.assembly_blocked', false, `${transferId.slice(0, 8)} has empty reservations at completion`);
              return;
            }
            diag('transfer.received_complete', true, transferId.slice(0, 8));
            const blob = new Blob(transfer.chunks);
            rememberCompletedReceive(transferId, transfer.total);
            // Unsolicited completion witness — same reasoning as the OPFS path.
            void this.sendControl({ type: 'ack', transferId, received: transfer.total, complete: true });
            partialReceives.delete(transferId);
            emitTransferNotice('received', undefined, transferId);
            if (this.onFileComplete) {
              this.onFileComplete(transferId, blob);
            }
          }
        } catch (e) {
          // Release the reservation so a retransmitted chunk can retry.
          transfer.chunks[sequence] = null;
          logError("Failed to decrypt binary chunk", e);
        }
      }
    }
  }

  private determineConnectionType() {
    if (!this.pc || this.pc.connectionState !== 'connected') return;

    this.pc.getStats().then(stats => {
      let activeCandidatePair: any = null;
      try {
        stats.forEach(report => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            activeCandidatePair = report;
          }
        });
      } catch {
        // Transient: a stats snapshot can be internally inconsistent right at
        // connection time (a 'succeeded' pair whose candidate refs aren't in
        // the same snapshot). Don't let that misreport the link as relay —
        // re-run stats on the next tick instead.
        setTimeout(() => this.determineConnectionType(), 150);
        return;
      }

      if (activeCandidatePair) {
        const localCandidate = stats.get(activeCandidatePair.localCandidateId);
        if (localCandidate && localCandidate.candidateType === 'host') {
          diag('webrtc.link', true, 'host (same network)');
          this.linkTransport = 'local';
          setCurrentTransport('local');
          if (this.onConnectionTypeChange) this.onConnectionTypeChange('local');
          if (this.onTransportReady) { this.onTransportReady(); this.onTransportReady = null; }
        } else {
          diag('webrtc.link', true, 'non-host candidate');
          this.linkTransport = 'direct';
          setCurrentTransport('direct');
          if (this.onConnectionTypeChange) this.onConnectionTypeChange('direct');
          if (this.onTransportReady) { this.onTransportReady(); this.onTransportReady = null; }
        }
      } else {
        // No succeeded pair yet (mid-negotiation / glare). Keep the current
        // type — never regress an accurate report to a wrong one.
        diag('webrtc.link', false, 'no succeeded pair yet — keeping current type');
      }
    }).catch(e => {
      diag('webrtc.stats_error', false, String(e));
    });
  }

  /**
   * Capability set exchanged in the hello handshake. Bump TRANSFER_PROTOCOL
   * when a peer-visible behavior changes; features list what THIS build can
   * do, so a newer client talking to an older one degrades cleanly instead
   * of guessing (the receiver simply never uses features the peer lacks).
   */
  public static readonly TRANSFER_PROTOCOL = 2;
  private static readonly FEATURES = ['resume', 'hash', 'pause', 'control-channel', 'relay-fragments-v1', 'dc-fragments-v1', 'file-ack-v1', 'file-offer-v1', 'reliable-text-v1', 'history-sync-v1'] as const;

  /**
   * Announce this device's name + capabilities (reads localStorage at send
   * time). Public so the session layer can re-announce after an
   * auto-disambiguation rename or a user edit — the peer updates its "who am
   * I talking to" label and learns which protocol features we share.
   */
  public async sendHello(requestReply = true) {
    try {
      // The stored value is the source of truth; the override only covers
      // the case where the rename write to storage failed (see the module
      // level note) — the peer must never announce a name the UI no longer
      // shows, nor a stale one the UI already replaced.
      const name = getDeviceNameOverride() ?? (typeof window !== 'undefined'
        ? (window.localStorage.getItem('sharetext.deviceName') || undefined)
        : undefined);
      const key = await this.waitForCrypto();
      if (!this.peerId) return;
      const hello = JSON.stringify({
        type: 'hello',
        requestReply,
        name: name || 'Device',
        platform: currentDeviceKind(),
        protocolVersion: PeerManager.TRANSFER_PROTOCOL,
        features: PeerManager.FEATURES,
      });
      const encrypted = await encryptText(hello, key);
      const transferId = crypto.randomUUID();
      const packet: TransferPayload = {
        version: 1,
        type: 'chunk',
        transferId,
        sequence: 0,
        total: 1,
        payload: encrypted
      };
      const serialized = JSON.stringify(packet);
      if (this.dc && this.dc.readyState === 'open') {
        this.dc.send(serialized);
      } else {
        await this.sendRelay(serialized);
      }
    } catch { /* hello is best-effort */ }
  }

  /**
   * Send an encrypted structured payload. The return value names the plane
   * that accepted the LAST chunk — a handoff truth, never delivery proof.
   * Reliable text uses that distinction to prefer the worker-backed relay
   * after an acknowledgement timeout instead of repeatedly writing into a
   * dead-but-open SCTP pipe.
   */
  public async send(text: string, options: { preferRelay?: boolean } = {}): Promise<'dc' | 'relay' | 'none'> {
    const key = await this.waitForCrypto();
    if (!key) return 'none';

    const encrypted = await encryptText(text, key);
    const transferId = crypto.randomUUID();

    const numChunks = Math.ceil(encrypted.length / CHUNK_SIZE);
    let used: 'dc' | 'relay' | 'none' = 'none';

    for (let i = 0; i < numChunks; i++) {
      const payload = encrypted.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      const packet: TransferPayload = {
        version: 1,
        type: 'chunk',
        transferId,
        sequence: i,
        total: numChunks,
        payload
      };

      const serialized = JSON.stringify(packet);

      let sentViaDc = false;
      if (!options.preferRelay && this.hasConfidentDirectChannel() && this.dc) {
        if (this.dc.bufferedAmount > 2 * 1024 * 1024) {
          const drained = await this.waitForBufferLow(1024 * 1024, 8000);
          if (!drained) this.isRelayFallback = true;
        }
        if (this.hasConfidentDirectChannel()) {
          try { this.dc.send(serialized); sentViaDc = true; } catch { /* fall through to relay */ }
        }
      }
      if (!sentViaDc) {
        this.isRelayFallback = true;
        if (this.onConnectionTypeChange) this.onConnectionTypeChange('relay');
        await this.sendRelay(serialized);
        used = 'relay';
      } else {
        used = 'dc';
      }
    }
    return used;
  }

  /**
   * Announce an INTENTIONAL leave over the data channel before it closes.
   * Fire-and-forget: best-effort delivery while the channel is still open,
   * so the peer can skip its 60s "maybe they'll come back" window and show
   * the true disconnected state immediately. Called on pagehide and on an
   * explicit Disconnect — never on mere tab blurs (a background tab is not
   * a goodbye).
   */
  public notifyLeaving() {
    if (this.dc?.readyState === 'open' || this.ccOpen) {
      void this.sendControl({ type: 'bye' });
    }
  }

  /** Local closeout only. Consent answers already carry their own terminal
   *  truth, so they must not be overwritten by a lesser cancel echo. */
  private cancelTransferLocally(transferId: string, reason?: TransferCancelReason) {
    this.incomingFileOffers.get(transferId)?.respond(false, reason ?? 'cancelled');
    this.offeredBinaryTransfers.delete(transferId);
    acceptedFileOffers.delete(transferId);
    this.transferControllers.get(transferId)?.abort(reason ? new TransferCancelledError(reason) : undefined);
    clearTransferStateImpl(transferId);
    this.incomingTextTransfers.delete(transferId);
  }

  /** A person's explicit cancel is the boundary that DOES belong on the wire:
   *  abort locally, then tell the peer through the encrypted control lane. */
  public cancelTransfer(transferId: string) {
    // Aborting synchronously settles the pending consent promise and removes
    // its nonce, so capture the exact offer identity before local cleanup.
    const offerNonce = this.outgoingFileOfferNonces.get(transferId);
    diag('fileoffer.cancel_tx', true, `${transferId.slice(0, 8)}:${offerNonce ? offerNonce.slice(0, 8) : 'none'}`);
    this.cancelTransferLocally(transferId, 'cancelled');
    void this.sendControl({ type: 'cancel', transferId, ...(offerNonce ? { offerNonce } : {}) });
  }

  /** Send a tiny encrypted control packet (hello/cancel) via channel or relay.
   *  Resolves true once the packet is handed to a transport, false when every
   *  path failed (crypto, channel, relay). Callers stay fire-and-forget —
   *  this never throws — but a failure is no longer invisible: critical
   *  control types log loudly, and a lost ack gets exactly one deferred
   *  retry (acks are idempotent and monotone, the receiver takes the max). */
  private async sendControl(
    payload: { type: string; [k: string]: unknown },
    retried = false,
    options: { preferRelay?: boolean } = {},
  ): Promise<boolean> {
    const ackKey = payload.type === 'ack' ? `${payload.transferId}:${payload.requestId ?? ''}` : null;
    // An identical ack is already heading out — the intent is satisfied, so
    // this is not a failure even though nothing new touches the wire.
    if (ackKey && this.pendingAcks.has(ackKey)) return true;
    if (ackKey) this.pendingAcks.add(ackKey);
    try {
      const key = await this.waitForCrypto();
      const encrypted = await encryptText(JSON.stringify(payload), key);
      // Oversized control payloads — a history-sync batch can carry one long
      // text of up to MAX_TEXT_BYTES — fragment into the SAME chunk
      // envelope the bulk lane uses. Reassembly is generic on every peer
      // (one-chunk control has always routed through it), so this is a
      // sender-side change only: the wire shape is unchanged, ordering and
      // completion semantics are preserved at the reassembled message.
      const numChunks = Math.ceil(encrypted.length / CHUNK_SIZE);
      if (numChunks > 1) {
        const bigId = crypto.randomUUID();
        for (let seq = 0; seq < numChunks; seq++) {
          const piece: TransferPayload = {
            version: 1,
            type: 'chunk',
            transferId: bigId,
            sequence: seq,
            total: numChunks,
            payload: encrypted.slice(seq * CHUNK_SIZE, (seq + 1) * CHUNK_SIZE),
          };
          const frame = JSON.stringify(piece);
          let sent = false;
          if (this.dc && this.dc.readyState === 'open') {
            try { this.dc.send(frame); sent = true; } catch { /* relay below */ }
          }
          if (!sent) await this.sendRelay(frame);
        }
        return true;
      }
      // Legacy/interop path: wrap in a one-chunk envelope on the bulk
      // channel (or relay) — peers on the previous build understand this.
      const packet: TransferPayload = {
        version: 1,
        type: 'chunk',
        transferId: crypto.randomUUID(),
        sequence: 0,
        total: 1,
        payload: encrypted
      };
      const serialized = JSON.stringify(packet);
      const pcConfident = !this.pc || (this.pc.connectionState === 'connected'
        && (this.pc.iceConnectionState === 'connected' || this.pc.iceConnectionState === 'completed'));

      // ACK-shaped control traffic (receipts especially) is the proof on
      // which reliable text retires durable state. When the caller asks for
      // the relay, try that plane first: the Worker can store-forward it
      // while the peer's socket seat is inside grace. A relay failure still
      // falls through to a healthy direct path rather than failing closed.
      if (options.preferRelay) {
        try {
          await this.sendRelay(serialized);
          return true;
        } catch { /* a live direct path may still carry it */ }
      }

      // Preferred direct path: the dedicated control channel — never queues
      // behind bulk chunks. The PC state must be confident too; SCTP's open
      // bit alone can outlive the peer by many seconds.
      if (pcConfident && this.ccOpen && this.cc && this.cc.readyState === 'open') {
        try { this.cc.send('C' + encrypted); return true; } catch { /* fall through */ }
      }
      if (pcConfident && this.dc && this.dc.readyState === 'open') {
        try { this.dc.send(serialized); return true; } catch { /* fall through */ }
      }
      await this.sendRelay(serialized);
      return true;
    } catch (e) {
      // Control traffic is fire-and-forget by design, but fire-and-forget
      // must not mean invisible: a lost ack/cancel/offer-result leaves the
      // peer's transfer state machine waiting on a signal that never comes.
      if (payload.type === 'ack' && !retried && !this.destroyed) {
        setTimeout(() => { if (!this.destroyed) void this.sendControl(payload, true, options); }, 600);
      }
      if (CRITICAL_CONTROL_TYPES.has(payload.type)) {
        const id = typeof payload.transferId === 'string' ? ` ${payload.transferId.slice(0, 8)}` : '';
        diag('control.send_failed', false, `${payload.type}${id} — ${String((e as Error)?.message ?? e).slice(0, 100)}`);
        logError(`Failed to send control packet (${payload.type})`, e);
      }
      return false;
    }
    finally { if (ackKey) this.pendingAcks.delete(ackKey); }
  }

  /**
   * Pause one of OUR outgoing transfers at the next chunk boundary. The peer
   * is told (so it can show 'Paused' honestly); the send loop checks the flag
   * every chunk and idles without exiting — resume continues the same loop,
   * cancel still works while paused.
   */
  public pauseTransfer(transferId: string) {
    this.pauseSends.add(transferId);
    void this.sendControl({ type: 'pause', transferId });
  }

  public resumeTransferById(transferId: string) {
    this.pauseSends.delete(transferId);
    void this.sendControl({ type: 'resume', transferId });
  }

  /** Whether one of our sends is currently paused. */
  public isSendPaused(transferId: string): boolean {
    return this.pauseSends.has(transferId);
  }

  /** True while THIS manager has a live send loop for the transfer (no loop
   *  after a reload — used to distinguish crashed-mid-send from active). */
  public isSendLoopActive(transferId: string): boolean {
    return this.transferControllers.has(transferId);
  }

  /** Protocol HASH_VERIFY: tell the peer the final SHA-256 of a transfer.
   *  Tiny, control-channel-first (falls back to the legacy envelope). */
  public async sendFileHash(transferId: string, sha256: string) {
    await this.sendControl({ type: 'file_hash', transferId, sha256 });
  }

  /**
   * Tell the peer that one of their chat messages arrived on this device.
   * AEAD-encrypted like every other packet, over the channel or relay.
   */
  public sendReceipt(messageId: string) {
    // Receipts retire durable sender state, so they prefer the store-forward
    // relay rather than trusting a merely-open SCTP pipe during grace.
    void this.sendControl({ type: 'receipt', messageId }, false, { preferRelay: true });
  }

  /** Ask the peer's reliable-text outbox to replay everything after a
   *  contiguous sequence hole. Older peers ignore the unknown control type. */
  public requestMessageResync(afterSeq: number) {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) return;
    void this.sendControl({ type: 'message_resync', afterSeq }, false, { preferRelay: true });
  }

  /** HISTORY-SYNC: offer this device's persisted room history to the peer.
   *  count is the exportable history size at offer time — the true stream
   *  shrinks once the accept frame's haveIds delta is applied, so treat it
   *  as an honest upper bound, not a promise. Older peers never receive
   *  this frame: offers are gated on the negotiated history-sync-v1
   *  capability by the session engine. */
  public sendHistorySyncOffer(syncId: string, count: number, newestTs: number) {
    if (!syncId || syncId.length > 64 || !Number.isSafeInteger(count) || count < 0) return;
    void this.sendControl({ type: 'history_sync_offer', syncId, count, newestTs });
  }

  /** HISTORY-SYNC: answer an offer. haveIds is the bounded resume/dedup set —
   *  the sender skips every id in it, so an interrupted sync resumes instead
   *  of restarting, and overlapping offers from several devices converge
   *  instead of duplicating. */
  public sendHistorySyncAccept(syncId: string, accepted: boolean, haveIds: string[]) {
    if (!syncId || syncId.length > 64) return;
    const ids = haveIds.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 80).slice(0, 2_000);
    void this.sendControl({ type: 'history_sync_accept', syncId, accepted, haveIds: ids });
  }

  /** HISTORY-SYNC: stream one batch of exported messages. Batches are small
   *  on purpose (the session engine caps the serialized size) so they fit a
   *  single encrypted envelope on both the data channel and the relay, and
   *  so live traffic interleaves between them instead of queueing behind
   *  one giant frame. */
  public sendHistorySyncBatch(syncId: string, seq: number, done: boolean, messages: unknown[], total?: number) {
    if (!syncId || syncId.length > 64 || !Number.isSafeInteger(seq) || seq < 0 || messages.length > 64) return;
    void this.sendControl({ type: 'history_sync_batch', syncId, seq, done, messages, total });
  }

  /**
   * Tell the peer that one of their messages is ON SCREEN on this device
   * (the room is open and the message is rendered). A true read receipt —
   * sent only when the ChatView is actually mounted, never pre-emptively.
   */
  public sendSeen(messageId: string) {
    // Seen can retire reliable text when the lighter arrival receipt is the
    // frame that died, so it deserves the same store-forward preference.
    void this.sendControl({ type: 'seen', messageId }, false, { preferRelay: true });
  }

  /**
   * React to one of the PEER's messages (or withdraw, with on=false).
   * Rides the encrypted control channel like receipts: tiny, ordered,
   * and never delayed by bulk traffic. The emoji is a bounded string
   * (≤ 8 UTF-16 units) — validation lives here so every caller is safe.
   */
  /** Typing rides the control channel: tiny, ordered, never queued behind
   *  bulk traffic — the same reason reactions do. */
  public sendTyping(state: 'start' | 'stop') {
    if (state !== 'start' && state !== 'stop') return;
    void this.sendControl({ type: 'typing', state });
  }

  /** Offer the paired device a Hop link ("keep these devices linked"). Older
   *  clients ignore the frame, exactly as they ignore any unknown type. */
  public sendHop(link: string) {
    void this.sendControl({ type: 'hop', link });
  }

  public sendReaction(messageId: string, emoji: string, on: boolean) {
    if (typeof messageId !== 'string' || !messageId) return;
    if (typeof emoji !== 'string' || !emoji || emoji.length > 8) return;
    void this.sendControl({ type: 'reaction', messageId, emoji, on: on ? 1 : 0 });
  }

  /** One edit to one message, riding the control lane like a reaction: the
   *  text is validated to the same ceiling every other text path enforces,
   *  so an edit can never smuggle in what a send cannot. */
  public sendMessageEdit(messageId: string, text: string, editedAt: number) {
    if (typeof messageId !== 'string' || !messageId || messageId.length > 80) return;
    if (typeof text !== 'string' || new Blob([text]).size > MAX_TEXT_BYTES) return;
    if (!Number.isSafeInteger(editedAt) || editedAt <= 0) return;
    void this.sendControl({ type: 'message_edit', messageId, text, editedAt });
  }

  private async supportsFileAcks(): Promise<boolean> {
    if (this.peerFileAcks === null) {
      const { waitForRelayCapability } = await loadRelayCodec();
      void this.sendHello();
      await waitForRelayCapability(this.relayCapabilityWaiters);
    }
    return this.peerFileAcks === true;
  }

  /** New clients ask before sending bytes; an older peer keeps its original
   * flow. The wait owns no bulk slot, so text and other recipients stay live. */
  private async requestFileAcceptance(file: File, transferId: string, signal: AbortSignal): Promise<void> {
    if (this.peerFileOffers === null) await this.supportsFileAcks();
    // Capability negotiation is asynchronous. A cancel that lands inside it
    // must win before the UI is told consent is pending, whether the peer
    // turns out to support offers or keeps the legacy implicit flow.
    if (signal.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
    if (this.peerFileOffers !== true) return;
    this.onFileOfferWait?.(transferId);
    const preview = await filePreview(file);
    if (signal.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
    const offerNonce = crypto.randomUUID();
    // Date.now keeps the order monotonic across a sender reload; the prior
    // watermark plus one breaks same-millisecond ties inside one page.
    const offerAttempt = nextOutgoingFileOfferAttempt(transferId);
    this.outgoingFileOfferNonces.set(transferId, offerNonce);
    const answer = await new Promise<{ accepted: boolean; reason?: TransferCancelReason }>((resolve, reject) => {
      const finish = (ok: boolean, reason?: TransferCancelReason) => { cleanup(); resolve({ accepted: ok, reason }); };
      const onAbort = () => { cleanup(); reject(signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError()); };
      // There is deliberately no sender-side consent timeout: time passing
      // while the receiver is frozen is not a human answer. Once the offer is
      // processed, the receiver's visible-offer lease answers or declines it;
      // disconnect/abort remains this side's honesty boundary.
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        this.outgoingFileOffers.delete(transferId);
        if (this.outgoingFileOfferNonces.get(transferId) === offerNonce) this.outgoingFileOfferNonces.delete(transferId);
      };
      this.outgoingFileOffers.set(transferId, finish);
      signal.addEventListener('abort', onAbort, { once: true });
      // A false resolution means the offer never left this device — fail the
      // consent wait fast instead of sitting out the 120s timeout for an
      // answer that cannot come. (sendControl never rejects; the boolean is
      // the honest signal, the catch is just belt-and-braces.)
      diag('fileoffer.offer_tx', true, `${transferId.slice(0, 8)}:${offerNonce.slice(0, 8)}`);
      void this.sendControl({ type: 'file_offer', transferId, offerNonce, offerAttempt, name: file.name, size: file.size, mimeType: file.type, preview })
        .then(ok => { if (!ok) finish(false, 'cancelled'); })
        .catch(() => finish(false, 'cancelled'));
    });
    if (!answer.accepted) {
      // A peer's negative answer is already the terminal closeout, and a
      // local send failure never created peer consent state. Either way there
      // is nothing truthful to echo back as a separate cancel.
      this.cancelTransferLocally(transferId, answer.reason);
      this.onCancel?.(transferId, answer.reason);
      throw new TransferCancelledError(answer.reason);
    }
  }

  /** A fresh nonce excludes ACKs from older attempts. EOF proof requires a
   * closed OPFS file / assembled Blob, not just a drained local send queue. */
  private queryFileProgress(transferId: string, signal: AbortSignal, expectedTotal?: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const requestId = crypto.randomUUID();
      let settled = false;
      let querying = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAck = (received: number, replyId?: string, complete?: boolean) => {
        if (replyId !== requestId) return;
        if (expectedTotal === undefined || (complete && received === expectedTotal)) finish(received);
      };
      const onAbort = () => finish(undefined, signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError());
      const finish = (received?: number, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearInterval(poll);
        signal.removeEventListener('abort', onAbort);
        if (ackWaiters.get(transferId) === onAck) ackWaiters.delete(transferId);
        if (error) reject(error); else resolve(received!);
      };
      const query = async () => {
        if (settled || querying) return;
        querying = true;
        try {
          await this.sendControl({ type: 'resume_query', transferId, requestId });
          if (!settled && timer === undefined) {
            timer = setTimeout(() => finish(undefined, new TransferInterruptedError()), expectedTotal === undefined ? 5000 : 30000);
          }
        } finally { querying = false; }
      };
      const poll = setInterval(() => { void query(); }, 1000);
      ackWaiters.set(transferId, onAck);
      if (signal.aborted) onAbort();
      else { signal.addEventListener('abort', onAbort, { once: true }); void query(); }
    });
  }

  /**
   * Send a file, optionally resuming from a chunk index. The receiver stores
   * chunks by sequence and dedupes, so re-sending from a confirmed position
   * (rather than zero) is safe even if the peer already holds earlier chunks.
   */
  public async sendFile(file: File, transferId: string, startIndex = 0, controller = new AbortController(), consentAlreadyApproved = false) {
    const previousController = this.transferControllers.get(transferId);
    if (previousController && previousController !== controller) previousController.abort(new TransferInterruptedError());
    this.transferControllers.set(transferId, controller);
    const signal = controller.signal;
    const cancellation = () => signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
    try {
    // The first send is the moment the permission's purpose is obvious — ask
    // inside the gesture's activation window, once ever, never as a nag.
    maybeRequestNotificationPermission();
    const key = await this.waitForCrypto();
    if (signal.aborted) throw cancellation();
    if (this.destroyed) throw new TransferInterruptedError();
    if (!key) return;
    // Deterministic grid: the chunk size is FIXED (CHUNK_SIZE) and every
    // offset derives from chunkCountForSize — the same function the receiver
    // uses to register its expectation and to place OPFS writes. Nothing in
    // this loop can change the grid mid-transfer, so byte offsets can never
    // skew, files can never be truncated, and resume positions stay stable.
    const numChunks = chunkCountForSize(file.size);
    let start = Math.max(0, Math.min(startIndex, numChunks));
    // A surviving receiver auto-confirms its accepted offer; a fresh link
    // must ask again even when resuming from a nonzero chunk offset.
    if (!consentAlreadyApproved) await this.requestFileAcceptance(file, transferId, signal);
    const transferIdBytes = uuidToBytes(transferId);
    const prog: SendProgress = sendProgress.get(transferId) ?? { sentUpTo: 0, total: numChunks, acked: 0, updatedAt: Date.now() };
    prog.total = numChunks;
    prog.updatedAt = Date.now();
    sendProgress.set(transferId, prog);
    diag('transfer.start', true, `${file.name} (${file.size}b, chunks=${numChunks}) from ${start}/${numChunks}`);
    beginTransferRecord({ transferId, kind: 'file', direction: 'sent', name: file.name, bytes: file.size, chunks: numChunks });
    // If the channel's flow control wedges (bufferedAmount stuck), fall back
    // to the relay for the rest of this transfer instead of hanging forever.
    let wedged = false;
    let transferTransport: 'local' | 'direct' | 'relay' | undefined = this.isRelayFallback ? 'relay' : this.linkTransport;
    let dcFragmenter: ((packet: ArrayBuffer, maxFrameBytes: number) => ArrayBuffer[]) | null = null;

    // Probe synchronously immediately before each acquisition: JavaScript
    // cannot interleave between the probe and the acquire call, so a positive
    // answer proves this transfer really is behind occupied bulk lanes.
    // Negative probes announce nothing; a lane can still fill during the
    // microtask yield after the first acquisition, so the second probe matters.
    let queueWaitSignalled = false;
    const signalQueueWait = (queued: boolean) => {
      if (!queued || queueWaitSignalled) return;
      queueWaitSignalled = true;
      this.onFileSendReady?.(transferId);
      void this.sendControl({ type: 'queue_wait', transferId });
    };
    signalQueueWait(globalSendSlots.wouldBlock() || fileSendSlots.wouldBlock());
    // Wait for BOTH budgets: the GLOBAL page-wide fan-out ceiling first, then
    // this link's own per-connection slots. A cancel that lands while queued
    // is caught right after acquisition.
    await globalSendSlots.acquire();
    signalQueueWait(fileSendSlots.wouldBlock());
    try { await fileSendSlots.acquire(); } catch (e) { globalSendSlots.release(); throw e; }
    let chunkEncryptor: TransferChunkEncryptor | null = null;
    try {
      if (signal.aborted) throw cancellation();
      // Only an uncancelled transfer may claim the lane it just acquired.
      // The local flip and the peer's queued_start are the start boundary, so
      // they must stay behind this abort check: a cancel while queued is not
      // a momentary start followed by a correction.
      if (this.onLocalQueueStart) this.onLocalQueueStart(transferId);
      void this.sendControl({ type: 'queued_start', transferId });

    // Adaptive pipeline depth: overlap read + encrypt + send. Depth is the
    // ONLY pacing knob — it bounds how much is in flight without touching
    // the chunk grid, so adapting it can never corrupt byte offsets. Starts
    // deeper than before (48 vs 32) so LAN/Wi-Fi links saturate from the
    // first seconds instead of ramping; the concurrency cap above keeps the
    // aggregate in-flight memory sane.
    let pipelineDepth = 48;
    const MIN_DEPTH = 16;
    const MAX_DEPTH = 96;
    type PipelineEntry = { index: number; packet: Uint8Array };
    const inflight: Promise<PipelineEntry | null>[] = [];
    let readIdx = start;
    let sendIdx = start;
    // Relay progress is confirmed a few packets behind issue; the loop must
    // count ISSUED chunks separately or it overruns the end of the grid.
    let issuedIdx = start;
    // Track bandwidth for adaptive pacing: bytes sent per wall-clock second.
    let lastBandwidthCheck = Date.now();
    let bytesSentSinceCheck = 0;

    chunkEncryptor = await createTransferChunkEncryptor(file, key, transferIdBytes, CHUNK_SIZE);
    if (signal.aborted) {
      chunkEncryptor.close();
      throw cancellation();
    }
    diag('transfer.chunk_crypto', true, chunkEncryptor.workerBacked ? 'worker' : 'main');
    const readAndEncrypt = async (idx: number): Promise<PipelineEntry | null> => {
      const offset = idx * CHUNK_SIZE;
      if (offset >= file.size) return null;
      if (signal.aborted) return null;
      const packet = await chunkEncryptor.encrypt(idx);
      if (signal.aborted) return null;
      return { index: idx, packet };
    };

    // Pre-fill the pipeline
    for (let p = 0; p < pipelineDepth && readIdx < numChunks; p++, readIdx++) {
      inflight.push(readAndEncrypt(readIdx));
    }

      type RelayPending = { entry: PipelineEntry; done: Promise<void> };
      const relayPending: RelayPending[] = [];
      let relayPendingBytes = 0;
      const markSent = (sentEntry: PipelineEntry) => {
        sendIdx++;
        prog.sentUpTo = sendIdx;
        prog.updatedAt = Date.now();
        bytesSentSinceCheck += sentEntry.packet.byteLength;
        if (sendIdx % 32 === 0) diag('transfer.sent', true, `${sendIdx}/${numChunks} acked=${prog.acked} acksupport=${this.peerFileAcks} (chunk=${CHUNK_SIZE}b)`);
        // Progress the user can trust: chunks the receiver has CONFIRMED, not
        // chunks written into the transport. A dead transport keeps accepting
        // writes — the audit watched a killed receiver's sender march to
        // 128/128 MB while nobody was receiving. When the peer supports acks
        // the bar moves with the ack stream; when acks stop, the bar stops,
        // which is the truth. Legacy peers without ack support keep the
        // write-driven approximation — it is the best available there.
        const confirmed = this.peerFileAcks === true ? Math.min(prog.acked, numChunks) : sendIdx;
        if (this.onFileProgress) this.onFileProgress(transferId, confirmed, numChunks);
      };
      const settleRelayHead = async () => {
        const head = relayPending.shift();
        if (!head) return;
        await head.done;
        relayPendingBytes -= head.entry.packet.byteLength;
        markSent(head.entry);
      };

      while (issuedIdx < numChunks) {
        if (signal.aborted) throw cancellation();
        // Peer- or user-requested pause: idle WITHOUT exiting the loop, so
        // resume continues seamlessly and cancel still works while paused.
        if (this.pauseSends.has(transferId)) {
          this.lastPace = { transferId, bytesPerSec: 0, depth: pipelineDepth, buffered: this.dc?.bufferedAmount ?? 0 };
          await new Promise<void>(r => setTimeout(r, 150));
          continue;
        }

        const entry = await inflight.shift() ?? null;
        // With the fixed grid a null entry means the loop overshot the file —
        // an invariant violation. Fail loudly instead of silently truncating.
        if (!entry || signal.aborted) {
          if (signal.aborted) throw cancellation();
          throw new Error('chunk pipeline produced no data (grid invariant violated)');
        }

        // Honor adaptive pipelineDepth: deepen when throughput rises, and let
        // in-flight work drain naturally when throughput drops.
        while (inflight.length < pipelineDepth && readIdx < numChunks) {
          inflight.push(readAndEncrypt(readIdx));
          readIdx++;
        }

        if (!wedged && this.dc && this.dc.readyState === 'open') {
          // Backpressure: once the browser's send buffer exceeds ~4 MB, wait
          // for it to drain below half before pushing more — otherwise we
          // queue the whole file into memory. Event-driven via
          // bufferedamountlow (plus a 100 ms fallback poll for engines that
          // don't fire it reliably).
          const drainThreshold = 8 * 1024 * 1024;
          if (this.dc.bufferedAmount > drainThreshold) {
            const drained = await this.waitForBufferLow(drainThreshold / 2, 5000);
            if (!drained) {
              wedged = true;
              diag('transfer.dc_wedged', true, `chunk ${entry.index} — finishing via relay`);
            }
          }
        }
        let sentViaDc = false;
        if (!wedged && this.dc && this.dc.readyState === 'open') {
          const maxDcBytes = this.directMaxMessageSize();
          if (maxDcBytes !== null && entry.packet.byteLength > maxDcBytes) {
            if (this.peerDcFragments === true && maxDcBytes >= 1024 + 36) {
              if (!dcFragmenter) {
                dcFragmenter = (await loadRelayCodec()).relayBinaryFrames;
              }
              if (this.dc && this.dc.readyState === 'open') {
                const frames = dcFragmenter(entry.packet.buffer as ArrayBuffer, maxDcBytes);
                let allSent = true;
                for (const frame of frames) {
                  if (!this.dc || this.dc.readyState !== 'open') { allSent = false; break; }
                  try { this.dc.send(frame); } catch { allSent = false; break; }
                }
                sentViaDc = allSent;
              }
            }
          } else {
            try { this.dc.send(entry.packet.buffer); sentViaDc = true; } catch { /* fall through */ }
          }
        }
        if (!sentViaDc) {
          this.isRelayFallback = true;
          this.linkTransport = 'relay';
          transferTransport = 'relay';
          setCurrentTransport('relay');
          if (this.onConnectionTypeChange) this.onConnectionTypeChange('relay');
          if (this.onTransportReady) { this.onTransportReady(); this.onTransportReady = null; }
          const done = this.sendRelayBinary(entry.packet.buffer as ArrayBuffer, signal);
          // Later relay packets can still be in flight when the loop leaves
          // through an earlier failure or cancellation. Observe each rejection
          // here; settling the head still rethrows it for the transfer itself.
          done.catch(() => {});
          relayPending.push({ entry, done });
          relayPendingBytes += entry.packet.byteLength;
          // In-flight bytes ARE the throughput floor when the tab is
          // backgrounded: a clamped timer wakes once a second, so the lane
          // must hold roughly a second of drain or the clamp — not the
          // network — becomes the cap. In a foreground tab the lane settles
          // in milliseconds and the queue rarely exceeds a few packets, so
          // the byte budget only ever fills when the lane is genuinely slow,
          // which is exactly when those bytes are doing the work. 3 MiB is
          // ~24 chunks of headroom, bounded per lane for memory and
          // multi-recipient fairness, while removing the serialization
          // bubble between one accepted frame and the next.
          if (relayPendingBytes >= 3 * 1024 * 1024) await settleRelayHead();
        } else {
          transferTransport ??= this.linkTransport ?? 'direct';
          markSent(entry);
        }
        issuedIdx++;

        // Adaptive pacing: every second, measure throughput and adjust only
        // the pipeline depth. Fast channels deepen the pipeline (more in
        // flight), slow ones shallow it — chunk offsets never move.
        const now = Date.now();
        if (now - lastBandwidthCheck > 1000) {
          const elapsed = (now - lastBandwidthCheck) / 1000;
          const throughput = bytesSentSinceCheck / elapsed; // bytes/sec
          lastBandwidthCheck = now;
          bytesSentSinceCheck = 0;
          // Live telemetry for the UI (speed readout) + the metrics record.
          this.lastPace = { transferId, bytesPerSec: Math.round(throughput), depth: pipelineDepth, buffered: this.dc?.bufferedAmount ?? 0 };
          recordTransferProgress(transferId, throughput, pipelineDepth);
          this.bandwidthSamples.push(throughput);
          if (this.bandwidthSamples.length > 5) this.bandwidthSamples.shift();
          const avgThroughput = this.bandwidthSamples.reduce((a, b) => a + b, 0) / this.bandwidthSamples.length;
          if (avgThroughput > 8 * 1024 * 1024 && pipelineDepth < MAX_DEPTH) {
            pipelineDepth = Math.min(MAX_DEPTH, pipelineDepth + 8);
          } else if (avgThroughput < 2 * 1024 * 1024 && pipelineDepth > MIN_DEPTH) {
            pipelineDepth = Math.max(MIN_DEPTH, pipelineDepth - 4);
          }
        }
      }
      while (relayPending.length) await settleRelayHead();
      if (await this.supportsFileAcks()) await this.queryFileProgress(transferId, signal, numChunks);
      if (signal.aborted) throw cancellation();
      diag('transfer.complete', true, file.name);
      emitTransferNotice('sent', file.name);
      finishTransferRecord(transferId, 'sent', file.size, 'ok', {
        transport: transferTransport,
        finalDepth: pipelineDepth,
        chunks: numChunks,
      });
      productEvent('product.transfer_completed');
      productEvent('product.activation');
    } finally {
      chunkEncryptor?.close();
      globalSendSlots.release();
      fileSendSlots.release();
    }
    } finally {
      if (this.transferControllers.get(transferId) === controller) this.transferControllers.delete(transferId);
      this.pauseSends.delete(transferId);
      this.lastPace = null;
      if (!signal.aborted) sendProgress.delete(transferId);
    }
  }

  /**
   * Wait for the data channel's send buffer to drain below `min` bytes.
   * Resolves false after `maxMs` or when the channel is no longer open, so
   * the caller can fall back to the relay instead of hanging.
   *
   * Primary signal: the bufferedamountlow event (the browser tells us the
   * buffer dropped below the threshold) — no hot polling. A 100 ms fallback
   * poll covers engines that don't fire the event reliably; both paths
   * resolve the same promise exactly once, then restore the threshold.
   */
  private waitForBufferLow(min: number, maxMs: number): Promise<boolean> {
    return new Promise(resolve => {
      const channel = this.dc;
      if (!channel || channel.readyState !== 'open') { resolve(false); return; }
      if (channel.bufferedAmount <= min) { resolve(true); return; }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let poll: ReturnType<typeof setInterval> | null = null;
      const prevThreshold = channel.bufferedAmountLowThreshold;
      const onLow = () => finish(true);
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (poll) clearInterval(poll);
        if (this.dc === channel) {
          channel.removeEventListener('bufferedamountlow', onLow);
          channel.bufferedAmountLowThreshold = prevThreshold;
        }
        resolve(ok);
      };
      // Point the threshold below `min` so the event fires when we're ready
      // to resume; setupDataChannel sets the steady-state threshold.
      channel.bufferedAmountLowThreshold = Math.max(min - 64 * 1024, 64 * 1024);
      channel.addEventListener('bufferedamountlow', onLow);
      timer = setTimeout(() => finish(channel.bufferedAmount <= min), maxMs);
      poll = setInterval(() => {
        if (!this.dc || this.dc.readyState !== 'open' || channel.bufferedAmount <= min) finish(true);
      }, 100);
    });
  }

  /**
   * Resume an interrupted binary transfer after a reconnect: re-send the
   * metadata packet (so the peer re-registers the expectation, preserving
   * whatever it already received), ask the peer where it is, then send from
   * that confirmed position.
   */
  public async resumeTransfer(metadataJson: string, file: File, transferId: string) {
    // Cancel/destroy must cover offset negotiation too, not just the byte loop.
    // Replacing a loop for the same transfer id must retire that loop as well:
    // two same-id ciphertext generations interleaving through relay fragments
    // can otherwise mix slices and look like random decrypt corruption.
    const controller = new AbortController();
    this.transferControllers.get(transferId)?.abort(new TransferInterruptedError());
    this.transferControllers.set(transferId, controller);
    try {
    await this.send(metadataJson);
    // A browser restart intentionally clears receiver-side consent. The
    // resume floor is consent-sensitive state too: ask the person first, and
    // only then query which bytes they are willing to admit they still hold.
    // Otherwise a reloaded receiver that restored an OPFS bitmap would answer
    // zero merely because no Accept click had happened yet.
    await this.requestFileAcceptance(file, transferId, controller.signal);
    const known = sendProgress.get(transferId)?.acked ?? 0;
    const start = await this.supportsFileAcks() ? await this.queryFileProgress(transferId, controller.signal) : await new Promise<number>((resolve) => {
      let settled = false;
      const finish = (n: number) => { if (!settled) { settled = true; ackWaiters.delete(transferId); resolve(n); } };
      const timer = setTimeout(() => finish(known), 2500);
      ackWaiters.set(transferId, (n) => { clearTimeout(timer); finish(n); });
      void this.sendControl({ type: 'resume_query', transferId });
    });
    if (controller.signal.aborted) throw controller.signal.reason instanceof TransferInterruptedError ? controller.signal.reason : new TransferCancelledError();
    diag('transfer.resuming', true, `from chunk ${start}`);
    await this.sendFile(file, transferId, start, controller, true);
    } finally {
      if (this.transferControllers.get(transferId) === controller) this.transferControllers.delete(transferId);
    }
  }

  /** True once destroy() ran. The room-level manager uses this to decide
   *  whether a stored link is still usable. */
  public isDestroyed(): boolean {
    return this.destroyed;
  }

  /** Milliseconds since the data channel last left the open state (0 while
   *  open). Feeds the idle-link reaper — a resource policy, never a cap. */
  public idleSince(): number {
    if (this.dc && this.dc.readyState === 'open') return 0;
    return this.notOpenSince ? Date.now() - this.notOpenSince : Date.now() - this.createdAt;
  }

  /** Milliseconds since the data channel FIRST opened on this link (0 while
   *  never opened). Honest per-link readiness for the UI's "ready" label. */
  public openSince(): number {
    return this.channelOpenedAt ? Date.now() - this.channelOpenedAt : 0;
  }

  /** The participant id this link is bound to (null until bound). The session
   *  layer uses it to recognize when the CLASSIC single-peer link is already
   *  the direct channel to a participant — reusing it instead of building a
   *  duplicate parallel link. */
  public get boundId(): string | null {
    return this.peerId;
  }

  /**
   * Multi-device addressing: point this link's signaling and relay frames at
   * ONE participant (and tag the room credential on relay frames so the
   * socket.io server can scope them). Called by the room-level manager right
   * after construction; a link never negotiates with "whoever is out there".
   */
  attach(participantId: string): void {
    if (this.destroyed) return;
    this.peerId = participantId;
    // Bind NOW, not on the first inbound frame: an outbound-initiated link
    // must be a ROUTED target before the peer's answer arrives. Left
    // unregistered it sat in the fallback slot, and with two links alive the
    // second link's answer was misrouted into the first one's negotiation —
    // the fan-out hang.
    this.router.register(participantId, this);
  }

  /**
   * On-demand link warm-up: the sender is about to need this link. Builds the
   * peer connection and starts the offer cycle if the channel is not already
   * open; resolves as soon as the channel is usable. Bounded wait — a peer
   * that never answers fails the send honestly instead of hanging the
   * composer (the failure is per-recipient, never room-wide).
   */
  ensureOpen(timeoutMs = 12000): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);
    if (this.isReady()) return Promise.resolve(true);
    if (!this.peerId) return Promise.resolve(false);
    if (this.opening) return this.opening;
    this.opening = new Promise<boolean>((resolve) => {
      const prev = this.onOpen;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.onOpen = prev;
        resolve(ok);
      };
      let settled = false;
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.onOpen = () => { prev?.(); finish(true); };
      if (!this.pc || this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed') {
        this.teardownPeerConnection();
        this.startOfferCycle();
      }
    }).finally(() => { this.opening = null; });
    return this.opening;
  }

  /** Test/debug hook — the underlying RTCPeerConnection (never the secret). */
  public getPc(): RTCPeerConnection | null {
    return this.pc;
  }

  /** Test/debug hook — the live data channel, for simulating a drop. */
  public getDataChannel(): RTCDataChannel | null {
    return this.dc;
  }

  public destroy() {
    this.relayAssembly?.clear();
    this.dcAssembly?.clear();
    for (const done of this.relayCapabilityWaiters) done();
    this.destroyed = true;
    this.transferControllers.forEach(c => c.abort(new TransferInterruptedError()));
    this.transferControllers.clear();
    for (const pending of this.incomingFileOffers.values()) pending.respond(false, 'cancelled');
    this.offeredBinaryTransfers.clear();
    if (this.retryTimer) { clearInterval(this.retryTimer); this.retryTimer = null; }
    if (this.relayFallbackTimer) clearTimeout(this.relayFallbackTimer);
    this.teardownPeerConnection();
    // Detach THIS link from the shared router only. Other links (multi-device
    // room) keep their dispatch entries; the socket listeners themselves are
    // installed once for the whole page.
    if (this.peerId) this.router.unregister(this.peerId, this);
  }

  /** Test/diagnostic hook — the multi-device signal router singleton. */
  public static get router() {
    return signalRouter;
  }
}
