/** Dev/test hook surface, extracted from SessionContext.tsx under the
 *  shrink-only ratchet. Reach the live PeerManager and room internals
 *  without exposing the secret. DEV-only by call site. */
import { deriveRoomConnection, countQueuedOutgoing } from '../roomConnection';

export function installSharetextDebug(refs: {
  peerManagerRef: { current: unknown };
  requestReconnectRef: { current: () => Promise<void> };
  messagesRef: { current: unknown[] };
  getPartialInfo: unknown;
  pcmRef: { current: { linked(): string[]; get(pid: string): unknown } | null };
  recipientsRef: { current: unknown };
  peersRef: { current: unknown };
  sessionRef: { current: Record<string, unknown> & { messages: never[] } };
  roomConnectionRef: { current: unknown };
  connectionSignalsRef: { current: Record<string, unknown> };
  roomConnectionStatesRef: { current: unknown[] };
}): void {
  (window as unknown as { __sharetextDebug: unknown }).__sharetextDebug = {
    peerManager: () => refs.peerManagerRef.current,
    requestReconnect: () => refs.requestReconnectRef.current(),
    getMessages: () => refs.messagesRef.current,
    getPartialInfo: refs.getPartialInfo,
    pcmLinks: () => refs.pcmRef.current?.linked() ?? [],
    pcmLink: (pid: string) => {
      const pm = refs.pcmRef.current?.get(pid) as { boundId: string | null; getDataChannel(): { readyState: string } | null } | null;
      return pm ? { bound: pm.boundId, dc: pm.getDataChannel()?.readyState ?? null } : null;
    },
    // The live mesh link itself, for tests that must observe or adjust what
    // summaries cannot carry (capability negotiation, wire state).
    pcmPeer: (pid: string) => refs.pcmRef.current?.get(pid) ?? null,
    recipients: () => refs.recipientsRef.current,
    peers: () => refs.peersRef.current,
    session: () => refs.sessionRef.current,
    roomConnection: () => refs.roomConnectionRef.current,
    roomConnectionFor: (targetIds?: readonly string[]) => deriveRoomConnection({
      ...(refs.connectionSignalsRef.current as unknown as Parameters<typeof deriveRoomConnection>[0]),
      targetIds,
      queueDepth: countQueuedOutgoing(refs.sessionRef.current.messages, targetIds),
    }),
    connectionSignals: () => refs.connectionSignalsRef.current,
    roomConnectionStates: () => [...refs.roomConnectionStatesRef.current],
  };
}
