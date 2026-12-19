/**
 * Pure reliable-text ordering and reaction helpers, extracted from
 * messageEngine.ts under the shrink-only ratchet. Nothing here closes over
 * engine state: the ordering derivation takes the visible messages as a
 * parameter, reaction tallying is a pure delta application, and meta
 * parsing is a pure read.
 */
import type { ChatMessage } from '../../types';

export interface ReliableTextMeta {
  seq: number;
  baseSeq: number;
  from?: string;
}

/** Apply one reaction delta to a message's tally. `mine` is our own state
 *  (toggled locally, never accepted from the wire); `delta` moves the count
 *  of OTHER devices — the two are independent so a room where both sides
 *  tapped the same emoji shows 1 + 1 rather than collapsing into one.
 *  A tally that reaches zero/off is deleted, so the row only exists while
 *  somebody means it. */
export const applyReaction = (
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

export const reliableMetaOf = (parsed: unknown): ReliableTextMeta | null => {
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
export const derivedNextSeqFor = (messages: readonly ChatMessage[], senderId: string): number => {
  const metas = messages.flatMap(message => {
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
