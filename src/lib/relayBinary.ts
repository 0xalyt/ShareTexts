import { TransferCancelledError, TransferInterruptedError } from './transferShared';
const MAGIC = new TextEncoder().encode('STFRAG01');
const HEADER = 36;
const SLICE = 60 * 1024;
const MAX_PACKET = 132 * 1024;
// A batch flushes once its chunks reach 512 KiB, and the chunk that crosses
// that line is included. The encoded batch can therefore exceed the Worker's
// 520 KiB frame (observed: 616110 bytes). Fragment reassembly has to carry
// that whole batch, not just one 132 KiB chunk.
export const MAX_FRAGMENT_PACKET = 512 * 1024 + MAX_PACKET + 4096;
export const RELAY_PACKET_LIMIT = 126 * 1024;
export const FRAGMENT_HEADER_BYTES = HEADER;
const MIN_SLICE = 1024;

// The Worker allows 1200 binary frames per 10s. Legacy Workers need three
// fragments for a 128 KiB encrypted chunk; current ones accept it whole.
// Share a 100-frames/s lane across all links on this page either way —
// otherwise a healthy local relay silently drops chunk 400+.
const RELAY_FRAME_INTERVAL_MS = 10;
// Token-budget lane pacing. The budget refills by WALL CLOCK, never by tick
// count: while tokens last the delay is zero and frames burst inside the
// budget; when it runs out the delay is the refill time of a single token.
// In a foreground tab this is indistinguishable from a fixed 10 ms metronome
// — the same long-run 100 frames/s, the same small catch-up credit. In a
// backgrounded tab Chrome clamps chained timers to one wake per second (or
// worse), and a metronome collapses to one frame per wake. Here the clamped
// wake instead finds a second's worth of accumulated budget and bursts it,
// so the lane keeps its rate no matter how rarely timers fire. The capacity
// stays far inside the Worker's 1200-frames-per-10s window: the most any
// window can ever carry is capacity + rate x window = 130 + 1000 < 1200.
const RELAY_BURST_CAPACITY = 130;
const RELAY_INITIAL_CREDIT = 3;
export function createRelayPacer(intervalMs = RELAY_FRAME_INTERVAL_MS, capacity = RELAY_BURST_CAPACITY): (now?: number) => number {
  const ratePerMs = 1 / intervalMs;
  let tokens = Math.min(RELAY_INITIAL_CREDIT, capacity);
  let refilledAt: number | null = null;
  return (now = performance.now()) => {
    // The refill clock arms on the first call, not at construction: the
    // shared pacer is created at module load, so a construction-time clock
    // would hand the first transfer of a long-lived room a full burst it
    // never paced — and a rewound clock must never erode the budget.
    if (refilledAt === null) refilledAt = now;
    tokens = Math.min(capacity, tokens + Math.max(0, now - refilledAt) * ratePerMs);
    refilledAt = now;
    if (tokens >= 1) {
      tokens -= 1;
      return 0;
    }
    return (1 - tokens) / ratePerMs;
  };
}
const sharedRelayPacer = createRelayPacer();
export function relayFrameDelay(): number {
  return sharedRelayPacer();
}

// A budget wait is a wall-clock deadline, not a timer dependency: it
// resolves when the timer fires OR when any incoming relay traffic arrives,
// whichever is first. The caller re-reads the budget either way, so waking
// early never invents rate — it only stops a clamped timer from idling a
// lane that accumulated budget while the tab slept.
const budgetWaiters = new Set<() => void>();
export function notifyRelayActivity(): void {
  for (const wake of [...budgetWaiters]) wake();
}
export function waitRelayBudget(delayMs: number): Promise<void> {
  if (!(delayMs > 0)) return Promise.resolve();
  return new Promise(resolve => {
    const wake = () => { clearTimeout(timer); budgetWaiters.delete(wake); resolve(); };
    const timer = setTimeout(wake, delayMs);
    budgetWaiters.add(wake);
  });
}

export function waitForRelayCapability(waiters: Set<() => void>): Promise<void> {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); waiters.delete(done); resolve(); };
    const timer = setTimeout(done, 2000);
    waiters.add(done);
  });
}

export function relayBinaryFrames(packet: ArrayBuffer, maxFrameBytes = RELAY_PACKET_LIMIT): ArrayBuffer[] {
  if (packet.byteLength <= maxFrameBytes) return [packet];
  if (packet.byteLength > MAX_FRAGMENT_PACKET) throw new RangeError('Relay packet too large');
  const slice = maxFrameBytes >= RELAY_PACKET_LIMIT
    ? SLICE
    : Math.min(SLICE, Math.floor((maxFrameBytes - HEADER) / MIN_SLICE) * MIN_SLICE);
  if (slice < MIN_SLICE) throw new RangeError('Frame limit too small');
  const bytes = new Uint8Array(packet);
  const frames: ArrayBuffer[] = [];
  for (let offset = 20; offset < bytes.length; offset += slice) {
    const payload = bytes.subarray(offset, offset + slice);
    const frame = new Uint8Array(HEADER + payload.length);
    frame.set(MAGIC);
    frame.set(bytes.subarray(0, 20), 8);
    const view = new DataView(frame.buffer);
    view.setUint32(28, bytes.length, true);
    view.setUint32(32, offset - 20, true);
    frame.set(payload, HEADER);
    frames.push(frame.buffer);
  }
  return frames;
}

export class RelayBinaryAssembler {
  private pending = new Map<string, {
    packet: Uint8Array;
    offsets: Set<number>;
    received: number;
    sliceSize: number | null;
    finalSlice: { offset: number; length: number } | null;
    updatedAt: number;
  }>();

  clear(): void { this.pending.clear(); }

  push(frame: ArrayBuffer): ArrayBuffer | null {
    const bytes = new Uint8Array(frame);
    if (bytes.length < MAGIC.length || !MAGIC.every((value, index) => bytes[index] === value)) return frame;
    if (bytes.length < HEADER) return null;
    const view = new DataView(frame);
    const total = view.getUint32(28, true);
    const offset = view.getUint32(32, true);
    const length = bytes.length - HEADER;
    if (total <= 20 || total > MAX_FRAGMENT_PACKET || length <= 0 || length > SLICE ||
        offset >= total - 20 || offset + length > total - 20) return null;
    const isFinal = offset + length === total - 20;
    if (isFinal && offset === 0) return null;
    if (!isFinal && (length % MIN_SLICE !== 0 || offset % length !== 0)) return null;
    if (isFinal && offset % MIN_SLICE !== 0) return null;
    const now = Date.now();
    for (const [id, entry] of this.pending) if (now - entry.updatedAt > 30000) this.pending.delete(id);
    const id = Array.from(bytes.subarray(8, 28)).join(',');
    let entry = this.pending.get(id);
    if (entry) {
      if (entry.packet.length !== total) return null;
      if (!isFinal) {
        if (entry.sliceSize !== null && entry.sliceSize !== length) return null;
        if (entry.finalSlice && (entry.finalSlice.offset % length !== 0 || entry.finalSlice.length > length)) return null;
      } else {
        if (entry.finalSlice) return null;
        if (entry.sliceSize !== null && (offset % entry.sliceSize !== 0 || length > entry.sliceSize)) return null;
      }
    }
    if (!entry) {
      if (this.pending.size >= 64) this.pending.delete(this.pending.keys().next().value!);
      const packet = new Uint8Array(total);
      packet.set(bytes.subarray(8, 28));
      entry = { packet, offsets: new Set(), received: 0, sliceSize: null, finalSlice: null, updatedAt: now };
      this.pending.set(id, entry);
    }
    if (entry.offsets.has(offset)) return null;
    if (!isFinal) entry.sliceSize = length;
    else entry.finalSlice = { offset, length };
    entry.packet.set(bytes.subarray(HEADER), 20 + offset);
    entry.offsets.add(offset);
    entry.received += length;
    entry.updatedAt = now;
    if (entry.received !== total - 20) return null;
    this.pending.delete(id);
    return entry.packet.buffer as ArrayBuffer;
  }
}

// ---------------------------------------------------------------------------
// Batch frames — several complete chunk packets in one logical relay packet.
// The Worker's abuse budget counts FRAMES, not bytes: one batched frame at the
// same 100-frames/s lane rate carries multiples of the throughput a lone chunk
// packet does. The batch is itself just a packet to the fragment layer —
// fragmentation/reassembly is byte-agnostic — so the only new logic is here.
const BATCH_MAGIC = new TextEncoder().encode('STBATC01');
const BATCH_HEADER = 12;               // magic(8) + count u32(4)
const BATCH_ENTRY_HEADER = 4;          // length u32 per entry
// Batches are sized against the Worker's accepted frame ceiling after
// fragmentation, not the 32 MiB transport maximum: bigger atomic units cost
// the same lane tokens but amplify loss-coupled retransmission on relay paths
// that are themselves the fallback of a failed direct connection.
export const RELAY_BATCH_TARGET_BYTES = 512 * 1024;

export function encodeRelayBatch(packets: ArrayBuffer[]): ArrayBuffer {
  let total = BATCH_HEADER;
  for (const packet of packets) total += BATCH_ENTRY_HEADER + packet.byteLength;
  const out = new Uint8Array(total);
  out.set(BATCH_MAGIC);
  new DataView(out.buffer).setUint32(8, packets.length, true);
  let offset = BATCH_HEADER;
  for (const packet of packets) {
    new DataView(out.buffer).setUint32(offset, packet.byteLength, true);
    out.set(new Uint8Array(packet), offset + BATCH_ENTRY_HEADER);
    offset += BATCH_ENTRY_HEADER + packet.byteLength;
  }
  return out.buffer;
}

/** Split a reassembled batch packet into its chunk packets. Non-batch input
 *  is returned as-is (single-element array) so callers can treat the lane
 *  uniformly. Strict validation: a malformed batch yields just the empty
 *  array — never partial parses, never throws into the receiver path. */
export function unpackRelayBatch(packet: ArrayBuffer): ArrayBuffer[] {
  const bytes = new Uint8Array(packet);
  if (bytes.length < BATCH_HEADER || !BATCH_MAGIC.every((value, index) => bytes[index] === value)) return [packet];
  const view = new DataView(packet);
  const count = view.getUint32(8, true);
  if (count < 1 || count > 512) return [];
  const parts: ArrayBuffer[] = [];
  let offset = BATCH_HEADER;
  for (let index = 0; index < count; index++) {
    if (offset + BATCH_ENTRY_HEADER > bytes.length) return [];
    const length = view.getUint32(offset, true);
    if (length < 20 || length > MAX_PACKET || offset + BATCH_ENTRY_HEADER + length > bytes.length) return [];
    parts.push(bytes.slice(offset + BATCH_ENTRY_HEADER, offset + BATCH_ENTRY_HEADER + length).buffer as ArrayBuffer);
    offset += BATCH_ENTRY_HEADER + length;
  }
  if (offset !== bytes.length) return [];
  return parts;
}

/**
 * The batching lane. Chunks arrive one per push() exactly as before; the lane
 * accumulates them until the batch target or the flush deadline, then hands
 * ONE logical packet to the underlying sender. Backpressure is honest: each
 * push's promise resolves only when the batch carrying it has been sent, so
 * the file loop's pacing still reaches the reader. flush() is also called
 * externally when a transfer completes — the tail of a file must never wait
 * for a batch that will never fill.
 */
export interface RelayBatchLane {
  push(packet: ArrayBuffer, signal: AbortSignal | undefined): Promise<void>;
  flush(): void;
  cancel(error: Error): void;
}

export function createRelayBatchLane(send: (packet: ArrayBuffer, signal?: AbortSignal) => Promise<void>, targetBytes = RELAY_BATCH_TARGET_BYTES, flushMs = 60): RelayBatchLane {
  let entries: { packet: ArrayBuffer; signal: AbortSignal | undefined; resolve: () => void; reject: (error: unknown) => void }[] = [];
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let tail: Promise<void> = Promise.resolve();
  const flush = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (entries.length === 0) return;
    const batch = entries;
    entries = [];
    bytes = 0;
    // A single chunk is sent as itself — the batch wrapper is pure overhead
    // for the degenerate case (small files, transfer tails).
    const packet = batch.length === 1 ? batch[0].packet : encodeRelayBatch(batch.map((entry) => entry.packet));
    // The batch goes out without any single entry's abort signal: entries can
    // belong to different transfers, and one cancellation must not fail the
    // healthy chunks sharing the frame. A cancelled entry's bytes riding along
    // are inert — the receiver discards them and the sender's own loop stops
    // pushing at its next iteration. The committed batch is at most one frame
    // of overshoot, which is exactly what per-chunk cancellation already cost.
    tail = tail.then(() => send(packet)).then(
      () => { for (const entry of batch) entry.resolve(); },
      (error) => { for (const entry of batch) entry.reject(error); },
    );
    // A failed batch must not poison later lanes — the file loop hears the
    // rejection through its own push promise.
    tail = tail.catch(() => {});
  };
  return {
    push(packet, signal) {
      return new Promise<void>((resolve, reject) => {
        entries.push({ packet, signal, resolve, reject });
        bytes += packet.byteLength;
        if (bytes >= targetBytes) { flush(); return; }
        if (timer === null) timer = setTimeout(flush, flushMs);
      });
    },
    flush,
    cancel(error) {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      const pending = entries;
      entries = [];
      bytes = 0;
      for (const entry of pending) entry.reject(error);
    },
  };
}

// ---------------------------------------------------------------------------
// The relay send lane — invocation ordering, frame pacing, fragmentation, and
// batching behind one small interface. Extracted from the WebRTC link class:
// the lane is transport logic, not link business logic.
export interface RelaySendLaneDeps {
  /** Put one frame on the wire (the socket lane). */
  sendFrame(data: ArrayBuffer, signal?: AbortSignal): Promise<void>;
  /** The Worker's advertised binary frame ceiling, when known. */
  frameLimit(): Promise<number | undefined>;
  /** Peer fragmentation support — null while the hello is still in flight. */
  peerSupportsFragments(): boolean | null;
  /** Peer batch support — batches are sent only when exactly true. */
  peerSupportsBatch(): boolean | null;
  /** Ask the peer to re-announce capabilities (the hello dance). */
  requestCapabilityProbe(): void;
  /** Wakers the capability wait arms on. */
  capabilityWaiters: Set<() => void>;
  isDestroyed(): boolean;
}

export class RelaySendLane {
  private tail: Promise<unknown> = Promise.resolve();
  private batchLane: RelayBatchLane | null = null;

  constructor(private deps: RelaySendLaneDeps) {}

  cancelPending(error: Error): void {
    this.batchLane?.cancel(error);
  }

  send(packet: ArrayBuffer, signal?: AbortSignal): Promise<void> {
    if (this.deps.peerSupportsBatch() === true) {
      this.batchLane ??= createRelayBatchLane((batch, sig) => this.sendPacket(batch, sig));
      return this.batchLane.push(packet, signal);
    }
    return this.sendPacket(packet, signal);
  }

  private sendPacket(packet: ArrayBuffer, signal?: AbortSignal): Promise<void> {
    const deps = this.deps;
    let resolveDone!: () => void;
    let rejectDone!: (error: unknown) => void;
    const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    const invoked = this.tail.then(async () => {
      try {
        const advertisedFrameLimit = await deps.frameLimit();
        const frameLimit = typeof advertisedFrameLimit === 'number' && advertisedFrameLimit > 0
          ? advertisedFrameLimit
          : RELAY_PACKET_LIMIT;
        const exceedsWorkerFrame = packet.byteLength > frameLimit;
        if (exceedsWorkerFrame && packet.byteLength > RELAY_PACKET_LIMIT && deps.peerSupportsFragments() === null) {
          deps.requestCapabilityProbe();
          await waitForRelayCapability(deps.capabilityWaiters);
        }
        if (deps.isDestroyed()) throw new TransferInterruptedError();
        const frames = exceedsWorkerFrame && deps.peerSupportsFragments() ? relayBinaryFrames(packet) : [packet];
        const sends: Promise<void>[] = [];
        for (const data of frames) {
          // Every frame that enters the lane must consume exactly one token.
          // A deficit sleep only waits for a refill — it does not pay — so
          // re-check after waking: concurrent senders that wake together
          // cannot double-spend the same token, and the shared-lane budget
          // stays exact under any number of concurrent recipients.
          let delay = relayFrameDelay();
          while (delay > 0) {
            if (deps.isDestroyed()) throw new TransferInterruptedError();
            if (signal?.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
            await waitRelayBudget(delay);
            delay = relayFrameDelay();
          }
          if (deps.isDestroyed()) throw new TransferInterruptedError();
          if (signal?.aborted) throw signal.reason instanceof TransferInterruptedError ? signal.reason : new TransferCancelledError();
          sends.push(deps.sendFrame(data, signal));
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
    this.tail = invoked.catch(() => {});
    return done;
  }
}
