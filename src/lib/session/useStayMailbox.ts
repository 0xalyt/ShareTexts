/**
 * Stay Connected mailbox-lane lifecycle, extracted from SessionContext.tsx
 * under the shrink-only ratchet — and lazy-loaded under the bundle budget:
 * the sweep only matters once a stay-connected room exists, so none of this
 * may cost first-load bytes. Two parts, one concern:
 *
 * 1. The sweep — the moment the roster knows a member nobody can reach, the
 *    lane to them must already exist. Inbound: the worker flushes what was
 *    sent while we were away the instant our socket resumes, long before any
 *    offer could arrive; only a registered lane catches those frames
 *    (otherwise they park in the early-relay buffer forever). Outbound: the
 *    outbox flush writes into the same lane. No offer cycle ever starts —
 *    there is nobody awake to answer it — and the lane upgrades in place
 *    when the member returns.
 *
 * 2. The keep — stay-connected rooms exempt never-opened lanes from the idle
 *    reaper, because the lane IS the mailbox while the promise holds.
 */
import type { RoomRoster } from '../roomRoster';
import type { PeerConnectionManager } from '../peerConnections';

export function startMailboxSweep(params: {
  roomRoster: RoomRoster;
  sessionRef: { current: { stayConnected?: boolean; roomId: string | null } };
  ensureLane: (participantId: string) => Promise<boolean>;
}): () => void {
  const { roomRoster, sessionRef, ensureLane } = params;
  const sweep = () => {
    const s = sessionRef.current;
    if (!s.stayConnected || !s.roomId) return;
    for (const e of roomRoster.otherEntries()) {
      if (e.link === 'connected' || e.link === 'connecting' || e.link === 'reconnecting') continue;
      if (!roomRoster.canConnect(e.id)) continue;
      void ensureLane(e.id);
    }
  };
  const unsub = roomRoster.subscribe(sweep);
  sweep();
  return unsub;
}

export function applyStayLaneKeep(pcmRef: { current: PeerConnectionManager | null }, stayConnected: boolean): void {
  if (pcmRef.current) pcmRef.current.keepOfflineLanes = stayConnected === true;
}
