import { getSocket, type SignalingSocket } from './socket';
import { encryptText, decryptText, generateKey, encryptBinaryChunk, decryptBinaryChunk } from './crypto';
import { uuidToBytes, bytesToUuid } from './binaryUtils';
import { diag } from './diag';
import { beginTransferRecord, finishTransferRecord, recordTransferProgress, setCurrentTransport } from './transferMetrics';
import { productEvent } from './telemetry';
import type { ChunkEnvelope } from './protocol';
import { setDataChannel } from './netStats';
import type { RelayBinaryAssembler } from './relayBinary';
import { currentDeviceKind } from './nearby';
import { filePreview, safeFilePreview, MAX_PENDING_FILE_OFFERS, type FileOffer } from './fileOffers';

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
 * relay is used only as a last resort — transfer data is encrypted in transit.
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

const CHUNK_SIZE = 128 * 1024; // 128 KB — small chunks for instant progress + maximum pipeline throughput

/**
 * THE chunk grid. Every byte offset in the system derives from this one
 * function: the sender computes numChunks/offsets with it, the receiver
 * registers its expected chunk count with it, and OPFS writes land at
 * `sequence * CHUNK_SIZE`. The grid is INVARIANT — chunk sizes never adapt,
 * so a mid-transfer sizing change can never skew byte offsets, truncate a
 * file, or desync the receiver's expected count. (Adaptive pacing tunes the
 * pipeline depth instead, which cannot corrupt offsets.)
 */
export function chunkCountForSize(size: number): number {
  return Math.ceil(size / CHUNK_SIZE);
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
 * In-memory device-name override, written by the session layer when the
 * localStorage rename write fails (private browsing, quota). sendHello
 * re-reads localStorage at send time, so without this the peer would keep
 * seeing the stale stored name after a rename the UI already shows. Null =
 * read storage normally (the stored value is the source of truth).
 */
let deviceNameOverride: string | null = null;
export function setDeviceNameOverride(name: string | null) {
  deviceNameOverride = name;
}

/**
 * Receive path threshold: files at or above this size stream to disk via OPFS
 * instead of accumulating 64KB buffers in RAM. Chosen low enough that even a
 * 1 GB phone can receive a full-length movie without pressure.
 */
const OPFS_THRESHOLD = 64 * 1024 * 1024;

interface OpfsSink {
  handle: FileSystemFileHandle;
  remove: () => Promise<void>;
  writable: FileSystemWritableFileStream;
  bitmap: Uint8Array; // 1 = chunk sequence already written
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

async function openOpfsSink(transferId: string, totalChunks: number): Promise<OpfsSink> {
  const dir = await navigator.storage.getDirectory();
  const name = `sharetext-${transferId}-${crypto.randomUUID()}.bin`;
  const handle = await dir.getFileHandle(name, { create: true });
  const remove = () => dir.removeEntry(name);
  try {
    const writable = await handle.createWritable();
    return { handle, writable, remove, bitmap: new Uint8Array(totalChunks) };
  } catch (error) {
    await remove().catch(() => {});
    throw error;
  }
}

/** Clean up a completed/cancelled OPFS sink — close the stream, delete the file. */
async function closeOpfsSink(sink: OpfsSink | null | undefined) {
  if (!sink) return;
  try { await sink.writable.close(); } catch { /* already closed */ }
  try { await sink.remove(); } catch { /* already gone */ }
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
}  /** Same prefix computation for the OPFS disk-backed bitmap. */
  function firstMissingBitmap(bitmap: Uint8Array): number {
    let i = 0;
    while (i < bitmap.length && bitmap[i]) i++;
    return i;
  }

  /**
   * GLOBAL send-slot budget across the whole page. Multi-device fan-out means
   * several PeerManagers can encrypt+push at the same instant; without a
   * shared ceiling a 20-recipient send would open 20 deep encryption
   * pipelines at once. Slots are allocated first-come-first-served and held
   * for the duration of one transfer — this is the controlled fan-out that
   * keeps a big send from starving the browser. It is a RUNTIME RESOURCE
   * POLICY: queueing here delays work, it never refuses participants.
   * (Per-recipient ordering still comes from the scheduler; this only caps
   * simultaneous encryption/push pipelines.) */
  class GlobalSendSlots {
    private active = 0;
    private queue: Array<() => void> = [];
    constructor(private readonly max: number) {}
    acquire(): Promise<void> {
      if (this.active < this.max) {
        this.active++;
        return Promise.resolve();
      }
      return new Promise((resolve) => this.queue.push(resolve));
    }
    release(): void {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
  const globalSendSlots = new GlobalSendSlots(3);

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
  total: number;
  updatedAt: number;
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

interface SendProgress {
  sentUpTo: number;   // chunks the local loop has pushed this connection
  total: number;
  acked: number;      // last position the peer confirmed (via ack packets)
  updatedAt: number;
}
const sendProgress = new Map<string, SendProgress>();
const ackWaiters = new Map<string, (received: number, requestId?: string, complete?: boolean) => void>();

/** Whether a binary transfer is mid-flight on the sending side. */
export function hasSendProgress(transferId: string): boolean {
  const p = sendProgress.get(transferId);
  return !!p && p.sentUpTo > 0;
}

/** The last position the peer confirmed, for retry/resume decisions. */
export function getAckedPosition(transferId: string): number {
  return sendProgress.get(transferId)?.acked ?? 0;
}

/**
 * Drop a stale partial receive (room closed, peer gone). Called by the app
 * when a session resets so memory isn't held forever.
 */
export function clearTransferState(transferId: string) {
  orphanChunks.delete(transferId);
  completedReceives.delete(transferId);
  const p = partialReceives.get(transferId);
  // Only clean up disk sinks that never completed — a finished OPFS file's
  // blob URL may still be live for the user to download.
  if (p && p.received < p.total) void p.ready.then(() => closeOpfsSink(p.opfs));
  partialReceives.delete(transferId);
  acceptedFileOffers.delete(transferId);
  sendProgress.delete(transferId);
  ackWaiters.delete(transferId);
}

/** Forget all transfer state — used on full session reset. */
export function clearAllTransferState() {
  diag('transfer.state_cleared', true, `${partialReceives.size} partials, ${sendProgress.size} sends`);
  for (const p of partialReceives.values()) {
    if (p.received < p.total) void p.ready.then(() => closeOpfsSink(p.opfs));
  }
  partialReceives.clear();
  completedReceives.clear();
  acceptedFileOffers.clear();
  sendProgress.clear();
  ackWaiters.clear();
  orphanChunks.clear();
}

/** Dev/diagnostic view of a partial receive — which sequences are missing. */
export function getPartialInfo(transferId: string): { received: number; total: number; missing: number[] } | null {
  const p = partialReceives.get(transferId);
  if (!p) return null;
  const missing: number[] = [];
  for (let i = 0; i < p.total; i++) {
    if (p.opfs ? !p.opfs.bitmap[i] : !p.chunks![i]) missing.push(i);
  }
  return { received: p.received, total: p.total, missing: missing.slice(0, 20) };
}

/**
 * Bounded concurrency for file sends on one PeerManager. A batch of photos
 * fires one sendFile per attachment at the same moment; without a cap that
 * means N full-depth encryption pipelines in flight at once (20 photos × 8 MB
 * of pipeline each on a fast link). 3 concurrent streams saturate a LAN and
 * still keep peak in-flight memory modest, while later files start the moment
 * a slot frees — a batch still arrives as a stream, not a strict queue.
 */
class TransferSlots {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  depth(): number { return this.queue.length; }
  /** Slots in use — 3 in flight means the NEXT file must wait. */
  activeCount(): number { return this.active; }
  acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise(resolve => this.queue.push(resolve));
  }
  release(): void {
    const next = this.queue.shift();
    if (next) next(); // slot passes straight to the next waiting transfer
    else this.active--;
  }
}
const fileSendSlots = new TransferSlots(3);

/** Synchronous queue-full probe for sendMessage: are all 3 slots taken
 *  (3 in flight) right now? When a batch of files is sent in a loop, every
 *  sendMessage runs before any sendFile reaches acquire(), so the LIVE
 *  depth is 0 for the whole batch — the batch size itself decides who
 *  waits: files 4, 5, … must start as 'waiting'. SessionContext passes
 *  the batch position; this function adds the live in-flight count. */
export function sendQueueDepth(): number {
  return fileSendSlots.activeCount();
}

/** Thrown by a send loop that was cancelled (distinct from a network failure). */
export class TransferCancelledError extends Error {
  constructor() {
    super('Transfer cancelled');
    this.name = 'TransferCancelledError';
  }
}

export class TransferInterruptedError extends TransferCancelledError {
  constructor() {
    super();
    this.message = 'Transfer interrupted';
    this.name = 'TransferInterruptedError';
  }
}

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
      // the fan-out. When nothing matches, the frame is dropped: a real
      // peer re-sends; a stale generation stays dead.
      return this.fallback ?? undefined;
    };
    socket.on('signal', (msg: LinkFrame) => {
      const from = typeof msg?.from === 'string' ? msg.from : '';
      const target = targetFor(from);
      if (target && msg.signal) target.acceptSignal({ from, signal: msg.signal });
    });
    socket.on('relay_message', (msg: LinkFrame) => {
      // Gapless-relay dedupe. A frame can legitimately arrive TWICE: it was
      // delivered live just as the socket dropped (the server then stored it
      // for the reconnect flush), or a resume flush raced a live re-send.
      // The server's sequence number is the dedupe key; a small rolling
      // window of recently seen numbers is enough, because duplicates only
      // ever span the moments around one reconnection. Frames from a server
      // that predates sequencing carry no `s` and flow exactly as before.
      if (typeof msg?.s === 'number') {
        if (this.seenSeqs.has(msg.s)) return;
        this.seenSeqs.add(msg.s);
        this.seqOrder.push(msg.s);
        if (this.seqOrder.length > 1024) {
          const drop = this.seqOrder.splice(0, this.seqOrder.length - 1024);
          for (const n of drop) this.seenSeqs.delete(n);
        }
      }
      const from = typeof msg?.from === 'string' ? msg.from : '';
      const target = !from && msg.data instanceof ArrayBuffer
        ? this.classicBinaryTarget()
        : targetFor(from);
      if (target && msg.data !== undefined) target.acceptRelay(msg.data);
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
  },
  /** Park an unbound (answering) link as the unaddressed-frames target. */
  registerFallback(pm: PeerManager): void {
    this.ensure();
    if (!this.fallback || this.fallback.isDestroyed()) this.fallback = pm;
  },
  unregister(peerId: string, pm: PeerManager): void {
    if (this.links.get(peerId) === pm) this.links.delete(peerId);
  },
  has(peerId: string, pm: PeerManager): boolean {
    return this.links.get(peerId) === pm;
  },
  clear(): void {
    this.links.clear();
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
  private peerFileAcks: boolean | null = null;
  private peerFileOffers: boolean | null = null;
  private outgoingFileOffers = new Map<string, (accepted: boolean) => void>();
  private incomingFileOffers = new Map<string, (accepted: boolean) => void>();
  private offeredBinaryTransfers = new Map<string, number>();
  public onFileOffer: ((offer: FileOffer, respond: (accepted: boolean) => void) => void) | null = null;
  public onFileOfferEnd: ((transferId: string, accepted: boolean) => void) | null = null;
  public onFileOfferWait: ((transferId: string) => void) | null = null;
  private pendingAcks = new Set<string>();
  private relayCapabilityWaiters = new Set<() => void>();
  private relayAssembly: RelayBinaryAssembler | null = null;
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
  public onCancel: ((transferId: string) => void) | null = null;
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
  /** A chat message we sent was SEEN by the peer — their room is open with
   *  it on screen (true read receipt, distinct from mere arrival). */
  public onSeen: ((messageId: string) => void) | null = null;
  /** The peer reacted to one of OUR messages: emoji toggled on/off.
   *  `on=false` means the peer withdrew that reaction. */
  public onReaction: ((messageId: string, emoji: string, on: boolean) => void) | null = null;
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
  constructor(roomId: string, secret: string, isInitiator: boolean, precomputedKey?: CryptoKey, private readonly getTransport = getSocket) {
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
    void isInitiator;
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
    this.retryTimer = setInterval(() => {
      if (this.destroyed || !this.peerId) {
        if (this.retryTimer) clearInterval(this.retryTimer);
        return;
      }
      if (this.dc && this.dc.readyState === 'open') {
        if (this.retryTimer) clearInterval(this.retryTimer);
        return;
      }
      const pc = this.pc;
      if (pc?.remoteDescription && pc.connectionState !== 'failed' && pc.connectionState !== 'closed'
          && pc.iceConnectionState !== 'failed' && pc.iceConnectionState !== 'closed'
          && Date.now() - attemptStartedAt < ICE_CONNECT_CEILING) return;
      attempts++;
      if (attempts >= OFFER_RETRY_MAX) {
        if (this.retryTimer) clearInterval(this.retryTimer);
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
      console.debug('Dropping malformed control packet', e);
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
      console.error('Control handler threw', e);
    }
  }

  /** One routing table for control semantics, used by BOTH the dedicated
   *  channel and the legacy in-chat path — so old and new peers interop. */
  private routeControl(inner: { type?: string; [k: string]: unknown }) {
    if (!inner || typeof inner.type !== 'string') return;
    switch (inner.type) {
      case 'cancel':
        if (typeof inner.transferId === 'string') {
          this.incomingFileOffers.get(inner.transferId)?.(false);
          this.offeredBinaryTransfers.delete(inner.transferId);
          acceptedFileOffers.delete(inner.transferId);
          diag('transfer.cancelled', true, inner.transferId.slice(0, 8));
          clearTransferState(inner.transferId);
          this.transferControllers.get(inner.transferId)?.abort();
          if (this.onCancel) this.onCancel(inner.transferId);
        }
        return;
      case 'file_offer_result':
        if (typeof inner.transferId === 'string' && typeof inner.accepted === 'boolean') this.outgoingFileOffers.get(inner.transferId)?.(inner.accepted);
        return;
      case 'file_offer': {
        if (typeof inner.transferId !== 'string' || inner.transferId.length > 64 || typeof inner.name !== 'string' || typeof inner.size !== 'number' || !Number.isSafeInteger(inner.size) || inner.size < 0) return;
        const transferId = inner.transferId;
        if (this.incomingFileOffers.has(transferId)) return;
        // A fresh link may be recovering a lost final acknowledgement, not
        // delivering another file. Keep the existing download intact.
        if (acceptedFileOffers.has(transferId) || completedReceives.has(transferId)) { void this.sendControl({ type: 'file_offer_result', transferId, accepted: true }); return; }
        if (!this.onFileOffer || this.incomingFileOffers.size >= MAX_PENDING_FILE_OFFERS) { void this.sendControl({ type: 'file_offer_result', transferId, accepted: false }); return; }
        const timer = setTimeout(() => respond(false), 120_000);
        const respond = (accepted: boolean) => {
          if (!this.incomingFileOffers.delete(transferId)) return;
          clearTimeout(timer);
          if (accepted) {
            acceptedFileOffers.add(transferId);
            if (acceptedFileOffers.size > 128) acceptedFileOffers.delete(acceptedFileOffers.values().next().value!);
            // Consent is not a byte slot. Leave queued metadata lightweight;
            // its first chunk opens the sink when the sender actually starts.
          } else {
            this.offeredBinaryTransfers.delete(transferId);
          }
          this.onFileOfferEnd?.(transferId, accepted);
          void this.sendControl({ type: 'file_offer_result', transferId, accepted });
        };
        this.incomingFileOffers.set(transferId, respond);
        this.onFileOffer({ transferId, name: inner.name.slice(0, 255), size: inner.size, mimeType: typeof inner.mimeType === 'string' ? inner.mimeType.slice(0, 128) : '', preview: safeFilePreview(inner.preview) }, respond);
        return;
      }
      case 'ack':
        if (typeof inner.transferId === 'string' && typeof inner.received === 'number' && Number.isSafeInteger(inner.received) && inner.received >= 0) {
          const p = sendProgress.get(inner.transferId);
          if (p && inner.received > p.total) return;
          if (p) p.acked = Math.max(p.acked, inner.received);
          const waiter = ackWaiters.get(inner.transferId);
          waiter?.(inner.received, typeof inner.requestId === 'string' ? inner.requestId : undefined, inner.complete === true);
        }
        return;
      case 'pause':
        if (typeof inner.transferId === 'string') this.pauseSends.add(inner.transferId);
        return;
      case 'resume':
        if (typeof inner.transferId === 'string') this.pauseSends.delete(inner.transferId);
        return;
      case 'resume_query': {
        // The peer is re-sending a transfer after a reconnect and wants to
        // know where to start. Answer with our contiguous prefix — the first
        // missing index is the safe resume point (RAM and OPFS paths alike).
        if (typeof inner.transferId !== 'string') return;
        const partial = partialReceives.get(inner.transferId);
        const completed = completedReceives.get(inner.transferId);
        const prefix = completed ?? (partial
          ? partial.opfs
            ? firstMissingBitmap(partial.opfs.bitmap)
            : partial.chunks ? firstMissing(partial.chunks) : 0
          : 0);
        void this.sendControl({ type: 'ack', transferId: inner.transferId, received: prefix,
          complete: completed !== undefined,
          ...(typeof inner.requestId === 'string' && inner.requestId.length <= 64 ? { requestId: inner.requestId } : {}) });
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
        this.peerFileAcks = Array.isArray(inner.features) && inner.features.includes('file-ack-v1');
        this.peerFileOffers = this.peerFileOffers === true || (Array.isArray(inner.features) && inner.features.includes('file-offer-v1'));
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

  /** Relay chunks addressed to THIS link (routed by participant id) — inert
   *  once destroyed. */
  public acceptRelay = async (data: string | ArrayBuffer) => {
    if (this.destroyed) return;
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
    const { relayBinaryFrames, relayFrameDelay, RELAY_PACKET_LIMIT, waitForRelayCapability } = await loadRelayCodec();
    if (packet.byteLength > RELAY_PACKET_LIMIT && this.peerRelayFragments === null) {
      void this.sendHello();
      await waitForRelayCapability(this.relayCapabilityWaiters);
    }
    if (this.destroyed) throw new TransferInterruptedError();
    const frames = this.peerRelayFragments ? relayBinaryFrames(packet) : [packet];
    for (const data of frames) {
      const delay = relayFrameDelay();
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      if (this.destroyed) throw new TransferInterruptedError();
      if (signal?.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
      await this.sendRelay(data, signal);
    }
  }

  private setupSocketListeners() {
    // Register with the shared multi-device router instead of touching the
    // socket directly — one socket, N links, frames dispatched by participant
    // id. A link that does not know its peer yet (the answering side) parks
    // itself as the router's fallback so the FIRST offer finds a handler;
    // acceptSignal binds the id and promotes it to a full registration.
    if (this.peerId) this.router.register(this.peerId, this);
    else this.router.registerFallback(this);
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
    if (this.peerFileOffers === true) {
      // Metadata/consent can lead actual bytes by many queued files. Only
      // active bytes should consume the bounded set of receive sinks.
      this.offeredBinaryTransfers.set(transferId, totalChunks);
      if (this.offeredBinaryTransfers.size > 128) this.offeredBinaryTransfers.delete(this.offeredBinaryTransfers.keys().next().value!);
      if (acceptedFileOffers.has(transferId) && orphanChunks.has(transferId)) this.registerBinaryTransfer(transferId, totalChunks);
      return;
    }
    this.registerBinaryTransfer(transferId, totalChunks);
  }

  private registerBinaryTransfer(transferId: string, totalChunks: number) {
    this.offeredBinaryTransfers.delete(transferId);
    const existing = partialReceives.get(transferId);
    const totalBytes = totalChunks * CHUNK_SIZE;
    // Stream to disk for large files when the browser supports it; small files
    // stay in RAM (faster, no OPFS cleanup needed). This is what lets a phone
    // receive a multi-GB movie: the file never accumulates in memory.
    const useOpfs = totalBytes >= OPFS_THRESHOLD && canStreamToOpfs();
    // An initializing disk writer has no opfs value yet; a quota fallback
    // may stay in RAM. Repeated metadata must preserve either in-flight sink.
    if (!existing || existing.total !== totalChunks) {
      if (existing) void existing.ready.then(() => closeOpfsSink(existing.opfs));
      let resolveReady!: () => void;
      const ready = new Promise<void>(r => { resolveReady = r; });
      const rec: PartialReceive = useOpfs
        ? { chunks: null, opfs: null, ready, received: 0, total: totalChunks, updatedAt: Date.now() }
        : { chunks: new Array(totalChunks), opfs: null, ready, received: 0, total: totalChunks, updatedAt: Date.now() };
      if (useOpfs) {
        // Fire the sink open asynchronously; the first chunk handler awaits
        // `ready` before writing, so nothing is lost to the race.
        openOpfsSink(transferId, totalChunks).then(sink => {
          rec.opfs = sink;
          resolveReady();
        }).catch(() => {
          // OPFS failed (quota?) — fall back to memory.
          rec.opfs = null;
          rec.chunks = new Array(totalChunks);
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
        if (rec.received < rec.total) void rec.ready.then(() => closeOpfsSink(rec.opfs));
        partialReceives.delete(id);
      }
    }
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
                console.error("Failed to decrypt text", e);
                return;
              }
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
                  console.error('Control handler threw', e);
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
                console.error('Message handler threw', e);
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
      // position-based writes land wherever they belong.
      if (transfer.opfs) {
        const opfs = transfer.opfs;
        if (opfs.bitmap[sequence]) return; // duplicate
        opfs.bitmap[sequence] = 1; // reserve BEFORE any await (see memory path)
        try {
          const decrypted = await decryptBinaryChunk(payload, this.cryptoKey);
          await opfs.writable.write({ type: 'write', position: sequence * CHUNK_SIZE, data: decrypted });
          transfer.received++;
          transfer.updatedAt = Date.now();

          if (this.onFileProgress) {
            this.onFileProgress(transferId, transfer.received, transfer.total);
          }
          if (transfer.received % 32 === 0) {
            void this.sendControl({ type: 'ack', transferId, received: firstMissingBitmap(opfs.bitmap) });
          }
          if (transfer.received % 64 === 0) diag('transfer.received', true, `${transfer.received}/${transfer.total}`);

          if (transfer.received === transfer.total) {
            diag('transfer.received_complete', true, transferId.slice(0, 8));
            // close() can fail transiently (quota pressure, a browser-internal
            // flush race). Every byte is already written, so one retry after a
            // beat is cheap and turns most would-be-silent losses into finishes.
            let file = null;
            for (let attempt = 0; attempt < 2 && !file; attempt++) {
              try {
                if (attempt > 0) await new Promise((r) => setTimeout(r, 800));
                if (attempt > 0) {
                  // a failed close() leaves the writable broken; reopen one
                  const fresh = await opfs.handle.createWritable({ keepExistingData: true });
                  await fresh.close();
                } else {
                  await opfs.writable.close();
                }
                file = await opfs.handle.getFile();
              } catch (e) {
                console.error("Failed to finalize OPFS receive", e);
              }
            }
            if (file) {
              // The File is disk-backed, so a multi-GB blob costs no extra RAM
              // on this device. The sweep removes the OPFS backing after a
              // grace period so storage quota isn't eaten by finished transfers.
              rememberCompletedReceive(transferId, transfer.total);
              transfer.updatedAt = Date.now();
              scheduleOpfsSweep(opfs);
              if (this.onFileComplete) this.onFileComplete(transferId, file);
            }
          }
        } catch (e) {
          // Release the reservation: the chunk never landed on disk, so the
          // bit must not claim it did. The sender retransmits whatever the
          // ACK floor has not passed — a transient decrypt/write failure
          // heals instead of permanently stalling the receive.
          opfs.bitmap[sequence] = 0;
          console.error("Failed to decrypt binary chunk", e);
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

          // Confirm progress to the sender every 32 chunks (~2 MB) so a
          // reconnect resumes from where the peer actually has data. The ack
          // is the contiguous prefix (first missing index) — a count can
          // overstate the safe resume position when chunks arrived out of
          // order, leaving a permanent hole.
          if (transfer.received % 32 === 0) {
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
            partialReceives.delete(transferId);
            if (this.onFileComplete) {
              this.onFileComplete(transferId, blob);
            }
          }
        } catch (e) {
          // Release the reservation so a retransmitted chunk can retry.
          transfer.chunks[sequence] = null;
          console.error("Failed to decrypt binary chunk", e);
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
          setCurrentTransport('local');
          if (this.onConnectionTypeChange) this.onConnectionTypeChange('local');
          if (this.onTransportReady) { this.onTransportReady(); this.onTransportReady = null; }
        } else {
          diag('webrtc.link', true, 'non-host candidate');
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
  private static readonly FEATURES = ['resume', 'hash', 'pause', 'control-channel', 'relay-fragments-v1', 'file-ack-v1', 'file-offer-v1'] as const;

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
      const name = deviceNameOverride ?? (typeof window !== 'undefined'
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

  public async send(text: string) {
    const key = await this.waitForCrypto();
    if (!key) return;

    const encrypted = await encryptText(text, key);
    const transferId = crypto.randomUUID();

    const numChunks = Math.ceil(encrypted.length / CHUNK_SIZE);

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
      if (this.dc && this.dc.readyState === 'open') {
        if (this.dc.bufferedAmount > 2 * 1024 * 1024) {
          const drained = await this.waitForBufferLow(1024 * 1024, 8000);
          if (!drained) this.isRelayFallback = true;
        }
        if (this.dc.readyState === 'open') {
          try { this.dc.send(serialized); sentViaDc = true; } catch { /* fall through to relay */ }
        }
      }
      if (!sentViaDc) {
        this.isRelayFallback = true;
        if (this.onConnectionTypeChange) this.onConnectionTypeChange('relay');
        await this.sendRelay(serialized);
      }
    }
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

  /**
   * Stop an in-flight transfer (local loop + peer side). Safe to call from
   * either side: aborts the local send loop, drops a partial receive, and
   * tells the peer via an encrypted control packet.
   */
  public cancelTransfer(transferId: string) {
    this.incomingFileOffers.get(transferId)?.(false);
    this.offeredBinaryTransfers.delete(transferId);
    acceptedFileOffers.delete(transferId);
    this.transferControllers.get(transferId)?.abort();
    clearTransferState(transferId);
    this.incomingTextTransfers.delete(transferId);
    void this.sendControl({ type: 'cancel', transferId });
  }

  /** Send a tiny encrypted control packet (hello/cancel) via channel or relay.
   *  Resolves true once the packet is handed to a transport, false when every
   *  path failed (crypto, channel, relay). Callers stay fire-and-forget —
   *  this never throws — but a failure is no longer invisible: critical
   *  control types log loudly, and a lost ack gets exactly one deferred
   *  retry (acks are idempotent and monotone, the receiver takes the max). */
  private async sendControl(payload: { type: string; [k: string]: unknown }, retried = false): Promise<boolean> {
    const ackKey = payload.type === 'ack' ? `${payload.transferId}:${payload.requestId ?? ''}` : null;
    // An identical ack is already heading out — the intent is satisfied, so
    // this is not a failure even though nothing new touches the wire.
    if (ackKey && this.pendingAcks.has(ackKey)) return true;
    if (ackKey) this.pendingAcks.add(ackKey);
    try {
      const key = await this.waitForCrypto();
      const encrypted = await encryptText(JSON.stringify(payload), key);
      // Preferred path: the dedicated control channel — never queues behind
      // bulk chunks, so a Cancel during a 2 GB send is instant.
      if (this.ccOpen && this.cc && this.cc.readyState === 'open') {
        try { this.cc.send('C' + encrypted); return true; } catch { /* fall through */ }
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
      if (this.dc && this.dc.readyState === 'open') {
        this.dc.send(serialized);
      } else {
        await this.sendRelay(serialized);
      }
      return true;
    } catch (e) {
      // Control traffic is fire-and-forget by design, but fire-and-forget
      // must not mean invisible: a lost ack/cancel/offer-result leaves the
      // peer's transfer state machine waiting on a signal that never comes.
      if (payload.type === 'ack' && !retried && !this.destroyed) {
        setTimeout(() => { if (!this.destroyed) void this.sendControl(payload, true); }, 600);
      }
      if (CRITICAL_CONTROL_TYPES.has(payload.type)) {
        const id = typeof payload.transferId === 'string' ? ` ${payload.transferId.slice(0, 8)}` : '';
        diag('control.send_failed', false, `${payload.type}${id} — ${String((e as Error)?.message ?? e).slice(0, 100)}`);
        console.error(`Failed to send control packet (${payload.type})`, e);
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
   * Encrypted end-to-end like every other packet, over the channel or relay.
   */
  public sendReceipt(messageId: string) {
    void this.sendControl({ type: 'receipt', messageId });
  }

  /**
   * Tell the peer that one of their messages is ON SCREEN on this device
   * (the room is open and the message is rendered). A true read receipt —
   * sent only when the ChatView is actually mounted, never pre-emptively.
   */
  public sendSeen(messageId: string) {
    void this.sendControl({ type: 'seen', messageId });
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
    if (this.peerFileOffers !== true) return;
    this.onFileOfferWait?.(transferId);
    const preview = await filePreview(file);
    if (signal.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
    const accepted = await new Promise<boolean>((resolve, reject) => {
      const finish = (ok: boolean) => { cleanup(); resolve(ok); };
      const onAbort = () => { cleanup(); reject(signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError()); };
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); this.outgoingFileOffers.delete(transferId); };
      const timer = setTimeout(() => finish(false), 120_000);
      this.outgoingFileOffers.set(transferId, finish);
      signal.addEventListener('abort', onAbort, { once: true });
      // A false resolution means the offer never left this device — fail the
      // consent wait fast instead of sitting out the 120s timeout for an
      // answer that cannot come. (sendControl never rejects; the boolean is
      // the honest signal, the catch is just belt-and-braces.)
      void this.sendControl({ type: 'file_offer', transferId, name: file.name, size: file.size, mimeType: file.type, preview })
        .then(ok => { if (!ok) finish(false); })
        .catch(() => finish(false));
    });
    if (!accepted) { this.cancelTransfer(transferId); this.onCancel?.(transferId); throw new TransferCancelledError(); }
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
  public async sendFile(file: File, transferId: string, startIndex = 0, controller = new AbortController()) {
    this.transferControllers.set(transferId, controller);
    const signal = controller.signal;
    const cancellation = () => signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
    try {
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
    await this.requestFileAcceptance(file, transferId, signal);
    const transferIdBytes = uuidToBytes(transferId);
    const prog: SendProgress = sendProgress.get(transferId) ?? { sentUpTo: 0, total: numChunks, acked: 0, updatedAt: Date.now() };
    prog.total = numChunks;
    prog.updatedAt = Date.now();
    sendProgress.set(transferId, prog);
    diag('transfer.start', true, `${file.size}b, chunks=${numChunks}, from ${start}/${numChunks}`);
    beginTransferRecord({ transferId, kind: 'file', direction: 'sent', bytes: file.size });
    // If the channel's flow control wedges (bufferedAmount stuck), fall back
    // to the relay for the rest of this transfer instead of hanging forever.
    let wedged = false;

    // Wait for BOTH budgets: the GLOBAL page-wide fan-out ceiling first, then
    // this link's own per-connection slots. A cancel that lands while queued
    // is caught right after acquisition.
    await globalSendSlots.acquire();
    try { await fileSendSlots.acquire(); } catch (e) { globalSendSlots.release(); throw e; }
    // Local UI: flip the bubble out of 'Waiting…' now that the slot is ours.
    if (this.onLocalQueueStart) this.onLocalQueueStart(transferId);
    // Tell the peer this transfer left the queue and is starting, so their
    // bubble flips from 'Waiting…' to a live percentage at the same moment.
    void this.sendControl({ type: 'queued_start', transferId });
    try {
      if (signal.aborted) throw cancellation();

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
    // Track bandwidth for adaptive pacing: bytes sent per wall-clock second.
    let lastBandwidthCheck = Date.now();
    let bytesSentSinceCheck = 0;

    const readAndEncrypt = async (idx: number): Promise<PipelineEntry | null> => {
      const offset = idx * CHUNK_SIZE;
      if (offset >= file.size) return null;
      const buf = await file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size)).arrayBuffer();
      if (signal.aborted) return null;
      const encrypted = await encryptBinaryChunk(buf, key);
      const packet = new Uint8Array(20 + encrypted.byteLength);
      packet.set(transferIdBytes, 0);
      new DataView(packet.buffer).setUint32(16, idx, true);
      packet.set(new Uint8Array(encrypted), 20);
      return { index: idx, packet };
    };

    // Pre-fill the pipeline
    for (let p = 0; p < pipelineDepth && readIdx < numChunks; p++, readIdx++) {
      inflight.push(readAndEncrypt(readIdx));
    }

      while (sendIdx < numChunks) {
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

        // Fill pipeline slot (refill one less than depth while adapting)
        if (readIdx < numChunks) {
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
          try { this.dc.send(entry.packet.buffer); sentViaDc = true; } catch { /* fall through */ }
        }
        if (!sentViaDc) {
          this.isRelayFallback = true;
          setCurrentTransport('relay');
          if (this.onConnectionTypeChange) this.onConnectionTypeChange('relay');
          if (this.onTransportReady) { this.onTransportReady(); this.onTransportReady = null; }
          await this.sendRelayBinary(entry.packet.buffer as ArrayBuffer, signal);
        }

        sendIdx++;
        prog.sentUpTo = sendIdx;
        prog.updatedAt = Date.now();
        bytesSentSinceCheck += entry.packet.byteLength;
        if (sendIdx % 32 === 0) diag('transfer.sent', true, `${sendIdx}/${numChunks} (chunk=${CHUNK_SIZE}b)`);
        if (this.onFileProgress) {
          this.onFileProgress(transferId, sendIdx, numChunks);
        }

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
      if (await this.supportsFileAcks()) await this.queryFileProgress(transferId, signal, numChunks);
      if (signal.aborted) throw cancellation();
      diag('transfer.complete', true);
      finishTransferRecord(transferId, 'sent', file.size);
      productEvent('product.transfer_completed');
      productEvent('product.activation');
    } finally {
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
    const controller = new AbortController();
    this.transferControllers.set(transferId, controller);
    try {
    await this.send(metadataJson);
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
    await this.sendFile(file, transferId, start, controller);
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
    for (const done of this.relayCapabilityWaiters) done();
    this.destroyed = true;
    this.transferControllers.forEach(c => c.abort(new TransferInterruptedError()));
    this.transferControllers.clear();
    for (const respond of this.incomingFileOffers.values()) respond(false);
    this.offeredBinaryTransfers.clear();
    if (this.retryTimer) clearInterval(this.retryTimer);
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
