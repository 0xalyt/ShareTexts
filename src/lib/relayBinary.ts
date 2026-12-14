const MAGIC = new TextEncoder().encode('STFRAG01');
const HEADER = 36;
const SLICE = 60 * 1024;
const MAX_PACKET = 132 * 1024;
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
  if (packet.byteLength > MAX_PACKET) throw new RangeError('Relay packet too large');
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
    if (total <= 20 || total > MAX_PACKET || length <= 0 || length > SLICE ||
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
