/**
 * Small transfer-runtime surface shared by the session layer and the lazily
 * loaded wire protocol. Keeping these primitives here lets a first visitor
 * read the landing without parsing WebRTC, OPFS, encryption and resume code.
 */

/** Fixed byte grid for every binary transfer. Offsets are invariant for the
 *  life of a transfer; pacing adapts pipeline depth, never this grid. */
export const CHUNK_SIZE = 128 * 1024;

export function chunkCountForSize(size: number): number {
  return Math.ceil(size / CHUNK_SIZE);
}

export type TransferCancelReason = 'declined' | 'expired' | 'cancelled';

/** Thrown by a send loop that was cancelled (distinct from a network failure). */
export class TransferCancelledError extends Error {
  constructor(public readonly reason?: TransferCancelReason) {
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

export interface SendProgress {
  sentUpTo: number;
  total: number;
  acked: number;
  updatedAt: number;
}

export const sendProgress = new Map<string, SendProgress>();
export const ackWaiters = new Map<string, (received: number, requestId?: string, complete?: boolean) => void>();

/** Whether a binary transfer is mid-flight on the sending side. */
export function hasSendProgress(transferId: string): boolean {
  const p = sendProgress.get(transferId);
  return !!p && p.sentUpTo > 0;
}

/** The last position the peer confirmed, for retry/resume decisions. */
export function getAckedPosition(transferId: string): number {
  return sendProgress.get(transferId)?.acked ?? 0;
}

/** Bounded concurrency for file sends on one PeerManager. */
class TransferSlots {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  depth(): number { return this.queue.length; }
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
    if (next) next();
    else this.active--;
  }
}

/** Page-wide send pipelines. Multi-device fan-out must not open one deep
 *  encryption pipeline per recipient at the same instant. */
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

export const fileSendSlots = new TransferSlots(3);
export const globalSendSlots = new GlobalSendSlots(3);

/** Synchronous queue-full probe for sendMessage. */
export function sendQueueDepth(): number {
  return fileSendSlots.activeCount();
}

interface TransferStateHooks {
  clearTransferState(transferId: string): void;
  clearAllTransferState(): void;
  getPartialInfo(transferId: string): { received: number; total: number; missing: number[] } | null;
}

let transferStateHooks: TransferStateHooks | null = null;

/** The wire protocol registers its storage-backed implementation when it is
 *  loaded. Before that point there is no transfer state to clear, so these
 *  calls are deliberately harmless. */
export function registerTransferStateHooks(hooks: TransferStateHooks): void {
  transferStateHooks = hooks;
}

export function clearTransferState(transferId: string): void {
  transferStateHooks?.clearTransferState(transferId);
}

export function clearAllTransferState(): void {
  transferStateHooks?.clearAllTransferState();
}

export function getPartialInfo(transferId: string): { received: number; total: number; missing: number[] } | null {
  return transferStateHooks?.getPartialInfo(transferId) ?? null;
}
