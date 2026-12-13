import type { ChatMessage } from '../types';

// 'restoring' is a byteless placeholder at rest — nothing is in flight.
// 'requesting' is real activity: a person asked for the bytes and the
// network answer (or its bounded timeout) is outstanding.
const active = new Set(['waiting', 'preparing', 'sending', 'receiving', 'interrupted', 'resuming', 'paused', 'requesting']);
export const isActiveTransfer = (message: ChatMessage) => !!message.attachment?.status && active.has(message.attachment.status);

/** Keep one activity group through completion, without replaying restored history.
 * New work replaces a finished receipt; overlapping files finish as one group. */
export function advanceTransferActivity(previous: ChatMessage[], messages: ChatMessage[], known: ReadonlySet<string>): ChatMessage[] {
  const tracked = new Set(previous.map(message => message.id));
  const additions = messages.filter(message => message.attachment && !tracked.has(message.id) && (
    isActiveTransfer(message) || (!known.has(message.id) && ['complete', 'failed', 'cancelled'].includes(message.attachment.status ?? ''))
  ));
  if (additions.length && !previous.some(isActiveTransfer)) return additions;
  const ids = new Set([...tracked, ...additions.map(message => message.id)]);
  return messages.filter(message => ids.has(message.id));
}

/** Byte-weighted progress includes completed siblings, so finishing a small file
 * doesn't reset the group. Engine status, never 100% bytes, owns completion. */
export function transferActivitySummary(messages: ChatMessage[]) {
  const pending = messages.filter(isActiveTransfer);
  const problem = messages.find(message => ['failed', 'cancelled', 'interrupted', 'paused'].includes(message.attachment?.status ?? '')
    || message.attachment?.recipients?.some(recipient => ['failed', 'cancelled', 'paused'].includes(recipient.state)));
  const lead = problem ?? pending.find(message => ['sending', 'receiving', 'resuming'].includes(message.attachment?.status ?? '')) ?? pending[0] ?? messages.at(-1);
  let total = 0;
  let moved = 0;
  for (const message of messages) {
    const a = message.attachment!;
    const size = Number.isFinite(a.size) && a.size > 0 ? a.size : 1;
    const copies = Math.max(1, a.recipients?.length ?? 1);
    const progress = a.status === 'complete' ? 1 : Number.isFinite(a.progress) ? Math.max(0, Math.min(1, a.progress!)) : 0;
    total += size * copies;
    moved += size * copies * progress;
  }
  const complete = messages.length > 0 && messages.every(message => message.attachment?.status === 'complete');
  return { lead, pending: pending.length, problem: !!problem, complete, percent: complete ? 100 : Math.min(99, Math.floor(total ? moved / total * 100 : 0)) };
}

export interface WorkspaceTransferSummary {
  pending: number;
  percent: number;
  problem: boolean;
  direction: 'up' | 'down' | 'both';
  fileName: string;
  count: number;
  status: string | undefined;
}

/** Compact live transfer projection for workspace-level surfaces (tab title,
 *  RoomRail, and the off-room floating pill). Returns null when idle. */
export function summarizeActiveTransfers(messages: ChatMessage[]): WorkspaceTransferSummary | null {
  const activeMessages = messages.filter(isActiveTransfer);
  if (activeMessages.length === 0) return null;
  const summary = transferActivitySummary(activeMessages);
  const hasUp = activeMessages.some(message => message.sender === 'me');
  const hasDown = activeMessages.some(message => message.sender !== 'me');
  const direction: WorkspaceTransferSummary['direction'] = hasUp && hasDown ? 'both' : hasUp ? 'up' : 'down';
  return {
    pending: summary.pending,
    percent: summary.percent,
    problem: summary.problem,
    direction,
    fileName: summary.lead?.attachment?.name ?? '',
    count: activeMessages.length,
    status: summary.lead?.attachment?.status,
  };
}
