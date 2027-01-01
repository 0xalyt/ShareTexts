/**
 * Small transfer-runtime surface shared by the session layer and the lazily
 * loaded wire protocol. Keeping these primitives here lets a first visitor
 * read the landing without parsing WebRTC, OPFS, encryption and resume code.
 */

/** Fixed byte grid for every binary transfer. Offsets are invariant for the
 *  life of a transfer; pacing adapts pipeline depth, never this grid. */
export const CHUNK_SIZE = 128 * 1024;

/** One text message, one budget, everywhere. The composer measures input
 *  against this, the live lane and history sync validate against exactly the
 *  same number — a text that is sendable is receivable is syncable, so no
 *  message can ever vanish because it traveled a different path. 3 MiB of
 *  UTF-8 is several novels in one bubble and still clears the outbox payload
 *  cap with its envelope; anything larger is honestly a file's job. */
export const MAX_TEXT_BYTES = 3 * 1024 * 1024;

/** Exact UTF-8 byte length. The encoder is native and fast even for
 *  multi-megabyte text; correctness beats cleverness at validation time. */


export function chunkCountForSize(size: number): number {
  return Math.ceil(size / CHUNK_SIZE);
}

export type TransferCancelReason = 'declined' | 'expired' | 'cancelled' | 'no-space';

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

/** Sender-side progress chunks for UI: local dispatch starts motion immediately,
 *  peer acks cap completion, and a dead receiver never reaches the full grid. */
export function senderProgressChunks(prog: SendProgress, peerAcks: boolean): number {
  const { sentUpTo, total, acked } = prog;
  if (total <= 0) return 0;
  if (!peerAcks) return Math.min(sentUpTo, total);
  if (acked >= total) return total;
  const local = Math.min(sentUpTo, total);
  const reconciled = Math.max(acked, local);
  if (reconciled >= total) return Math.max(acked, total - 1);
  return reconciled;
}

// The send-side concurrency lanes live in `transferSlots.ts`: only the lazy
// wire protocol and session engine use them, and keeping them here would pull
// the classes into first-load JavaScript through the entry's use of this file.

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
