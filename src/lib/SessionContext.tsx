import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { SessionState, ChatMessage, ConnectionType, PeerDevice } from '../types';
import { makeInvitation, waitForInvitation } from './invitation';
import { devLog, noteRoomCreated, resolveShortCode, refreshCode as refreshCodeRPC, rotateLink as rotateLinkRPC } from './socket';
import { emitRoomConnected, resetRoomsBumpLatch } from './useLiveStats';
import type { PeerManager } from './webrtc';
import { clearTransferState, getPartialInfo } from './transferShared';
import { setDeviceNameOverride } from './deviceNameOverride';
import { humanizeError, ConnectError, describeConnectFailure, roomJoinFailureCode } from './errors';
import { diag, roomCreateDiagStart, roomCreateDiagEnd } from './diag';
import { logError } from './logRedaction';
import { mapToConnState } from './connectionState';
import { startNetStats, stopNetStats } from './netStats';
import { isNearbyPresenceActive } from './nearbyActivity';
import { productEvent } from './telemetry';
import { sanitizeDeviceName } from './utils';
import { recordConnection, recordPartnerSeen } from './pairing';
// Round 03 decomposition: focused session modules (behavior moved verbatim).
import { sanitizeStoredMessages, storedRoomIsStale, storedRoomWasLinked, type StoredSession } from './session/persistence';
import { useRoomRuntime } from './session/RoomRuntime';
// Multi-device room: roster mirror (membership vs. per-device links) and the
// per-peer connection manager. A participant's link state never mutates
// another participant's row; the roster store is the single source of truth.
import { participantIdFor, saveParticipantId } from './roomRoster';
import { PeerConnectionManager } from './peerConnections';
import { DEVICE_NAME_KEY, platformDefaultName, guessDeviceName, ensureDeviceNameSeeded, isAutoManagedDeviceName, markDeviceNameAuto, clearDeviceNameAuto } from './session/deviceIdentity';
import { ensureSocketConnected as waitForSocket, humanJoinError, friendlyJoinCopy } from './session/socketReady';
import { useCryptoKeyCache } from './session/cryptoCache';
import { useSeenReceipts } from './session/seenReceipts';
import { useMessageEngine } from './session/messageEngine';
import { useTransferWakeLock } from './session/wakeLock';
import { discardComposerIntent, stageComposerIntent } from './composerIntent';
import { messageInDeviceTab, mergeDeviceTabPeers } from './roomTabs';
import { advanceTransferActivity, isActiveTransfer } from './roomTransferActivity';
import { revokeTrackedObjectUrl } from './objectUrlBlobs';
import { countQueuedOutgoing, deriveRoomConnection, type RoomConnectionModel, type RoomConnectionSignals, type RoomConnectionState } from './roomConnection';
import type { SessionContextValue } from './session/contextValue';
import { prepareV2Create, prepareV2Join, routeCreateAck, routeJoinAck, settleEnrolmentAck, buildResumePayload, mintV2Proof, hasV2Credentials, dropV2Enrolment, loadRoomCredentialsV2, type V2CreatePreparation, executeLinkRotation } from './session/roomEnrolmentV2Lazy';
import { fragmentLinkSecret } from './session/urlFragment';
import { signalingTransportMode } from './socket';


const SessionContext = createContext<SessionContextValue | null>(null);

const subscribeDeviceOnline = (notify: () => void) => {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
};

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const { getSocket, isActive, roster: roomRoster, connection: connMachine, loadStoredSession, saveStoredSession, loadLastStayRoom, saveLastStayRoom, saveLastStayCredentials, touchStoredSessionActivity } = useRoomRuntime();
  const ensureSocketConnected = (timeout?: number) => waitForSocket(timeout, getSocket());
  const [isLandingPreview, setIsLandingPreview] = useState(false);
  const landingPreviewRef = useRef(false);
  const promoteLandingPreview = () => {
    landingPreviewRef.current = false;
    setIsLandingPreview(false);
    setStaleRoom(null); // a real handoff is starting — the offer is answered
  };
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const activeDeviceRef = useRef<string | null>(null);
  // The restore decision is made ONCE per page load: a stored room whose
  // heartbeat is minutes fresh is a reload of a live session and restores
  // seamlessly; a room disconnected for longer than any real reload takes is
  // a STALE re-entry — yesterday's messages must not swallow today's visit,
  // so the room waits behind the resume affordance instead. Reloads of the
  // stale OFFER itself recompute the same verdict (the credential still has
  // the old stamp), so the offer survives until the user chooses.
  const restorePlanRef = useRef<{ stored: StoredSession | null; stale: boolean } | null>(null);
  if (!restorePlanRef.current) {
    const stored = loadStoredSession();
    restorePlanRef.current = { stored, stale: storedRoomIsStale(stored) };
  }
  const restorePlan = restorePlanRef.current;
  const [isRestoringSession, setIsRestoringSession] = useState(() => Boolean(restorePlan.stored?.roomId) && !restorePlan.stale);
  const [session, setSession] = useState<SessionState>(() => {
    const stored = restorePlan.stale ? null : restorePlan.stored;
    return {
      roomId: stored?.roomId ?? null,
      secret: stored?.secret ?? null,
      contentKeyPending: Boolean(stored?.roomId && !stored.secret),
      createdAt: stored?.createdAt,
      isCreator: stored?.isCreator ?? false,
      partnerConnected: false,
      partnerConnecting: false,
      peerEverJoined: storedRoomWasLinked(stored),
      linkEverConnected: storedRoomWasLinked(stored),
      connectionType: stored?.roomId ? 'waiting' : 'disconnected',
      messages: sanitizeStoredMessages(stored?.messages),
      deviceName: stored?.deviceName || guessDeviceName(),
      partnerName: stored?.partnerName ?? null,
      stayConnected: stored?.stayConnected ?? false,
      lastStayRoom: loadLastStayRoom(),
      peers: [],
      recipients: []
    };
  });
  const [staleRoom, setStaleRoom] = useState<{
    roomId: string;
    partnerName: string | null;
    messageCount: number;
    lastActiveAt?: number;
    linked: boolean;
  } | null>(() => {
    if (!restorePlan.stale || !restorePlan.stored?.roomId) return null;
    return {
      roomId: restorePlan.stored.roomId,
      partnerName: restorePlan.stored.partnerName ?? null,
      messageCount: restorePlan.stored.messages?.length ?? 0,
      lastActiveAt: restorePlan.stored.lastActiveAt,
      linked: storedRoomWasLinked(restorePlan.stored),
    };
  });
  // Session-owned: the room viewer remounts when desktop/mobile layout changes.
  const activityRoom = useRef(session.roomId);
  const knownTransferMessages = useRef(new Set(session.messages.map(message => message.id)));
  const [transferActivity, setTransferActivity] = useState(() => session.messages.filter(isActiveTransfer));
  const transferActivityRef = useRef(transferActivity);
  transferActivityRef.current = transferActivity;
  const completionBeatRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const changedRoom = activityRoom.current !== session.roomId;
    const known = changedRoom ? new Set(session.messages.map(message => message.id)) : knownTransferMessages.current;
    activityRoom.current = session.roomId;
    knownTransferMessages.current = new Set(session.messages.map(message => message.id));
    const current = changedRoom ? [] : transferActivityRef.current;
    const next = advanceTransferActivity(current, session.messages, known);
    if (next !== transferActivityRef.current) {
      transferActivityRef.current = next;
      setTransferActivity(next);
    }
    // Completion is a beat, not a permanent state: when the activity group
    // reaches all-complete, the pill announces it, holds four seconds, then
    // yields — the cards already carry the durable truth. Living in the state
    // machine (not the pill component) makes the beat immune to render churn
    // and remounts; an interruption genuinely un-completes the group, so the
    // beat correctly restarts only if completion is reached again.
    const allComplete = next.length > 0 && next.every(message => message.attachment?.status === 'complete');
    if (allComplete && !completionBeatRef.current) {
      completionBeatRef.current = setTimeout(() => {
        completionBeatRef.current = null;
        const group = transferActivityRef.current;
        if (group.length > 0 && group.every(message => message.attachment?.status === 'complete')) {
          transferActivityRef.current = [];
          setTransferActivity([]);
        }
      }, 4000);
    } else if (!allComplete && completionBeatRef.current) {
      clearTimeout(completionBeatRef.current);
      completionBeatRef.current = null;
    }
  }, [session.roomId, session.messages]);
  const dismissTransferActivity = useCallback(() => {
    transferActivityRef.current = [];
    setTransferActivity([]);
  }, []);

  // Room-owned, so switching desktop/mobile layout cannot erase unread tabs.
  const [readMessageIds, setReadMessageIds] = useState(() => new Set(session.messages.map(message => message.id)));
  const readMessageIdsRef = useRef(readMessageIds);
  readMessageIdsRef.current = readMessageIds;
  const markDeviceMessagesRead = useCallback((messageIds: string[]) => {
    if (!messageIds.some(id => !readMessageIdsRef.current.has(id))) return;
    setReadMessageIds(previous => {
      if (!messageIds.some(id => !previous.has(id))) return previous;
      const next = new Set([...previous, ...messageIds]);
      readMessageIdsRef.current = next;
      return next;
    });
  }, []);

  // One-time identity bootstrap (in session/deviceIdentity.ts).
  useEffect(() => {
    const migrated = ensureDeviceNameSeeded();
    if (migrated) setSession(s => ({ ...s, deviceName: migrated }));
  }, []);

  const peerManagerRef = useRef<PeerManager | null>(null);
  /** Multi-device room manager: participantId → PeerManager. The classic
   *  single-peer flow mirrors its one link into peerManagerRef so every
   *  existing consumer (message engine, seen receipts, diagnostics) keeps
   *  working unchanged. */
  const pcmRef = useRef<PeerConnectionManager | null>(null);
  /** This device's stable participant id in the CURRENT room (null when not
   *  seated). Room-scoped: a refresh reclaims the same roster seat. */
  const selfPidRef = useRef<string | null>(null);
  /** Generation token for PeerManager creation. `peer_joined` can fire twice
   *  (churn / duplicate delivery); both firings start an async
   *  createPeerManager, and destroying "the current" PM before the first
   *  promise resolves leaves that first PM's socket listeners permanently
   *  attached (duplicate handlers → duplicate transfers). Only the newest
   *  generation may install itself. */
  const pmGenerationRef = useRef(0);
  /** Why the last connection dropped (error taxonomy, src/lib/errors.ts).
   *  Read by diagnostics; cleared when a channel opens again. */
  const lastFailureCodeRef = useRef<string | null>(null);
  /** Most recent NEW room member (multi-device): the initiator defers its
   *  WebRTC offer until a real send needs the link — no full mesh. */
  const lastJoinedPeerRef = useRef<string | null>(null);
  /** Capability negotiation result from the peer's hello (protocol version
   *  + shared feature mask). Transfer code consults it to degrade cleanly. */
  const peerCapsRef = useRef<{ name: string; protocolVersion: number; features: string[]; featureMask: string[] } | null>(null);
  /** Client-side disconnect grace timer — keeps the UI calm for the same 60s
   *  the server holds the peer's seat. Cleared by recovery or a confirmed leave. */
  const disconnectCalmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { getCryptoKey, createPeerManager } = useCryptoKeyCache(getSocket);
  // True while the user deliberately leaves the pairing screen: the room
  // close we emit comes back as room_closed, which must NOT show the
  // "Session ended" screen — it was an intentional exit to the landing page.
  const abandonedRef = useRef(false);
  // Live mirror of session.messages so socket callbacks (registered once per
  // room) dedupe against the CURRENT list, not the one from the first render.
  const messagesRef = useRef(session.messages);
  messagesRef.current = session.messages;
  // Live mirror of sessionRef (below) so the engine's UI actions read the
  // CURRENT render's messages exactly as the original closures did.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  // Rooms the server has definitively pronounced dead during this page's
  // life. The verdict outranks every queued write: a debounced persist
  // scheduled while the room still looked seated must never resurrect the
  // credential after the failure branch has buried it — and the commit that
  // would cancel that write can trail the burial by whole frames on a busy
  // machine, which is exactly when the corpse used to come back.
  const deadRoomsRef = useRef(new Set<string>());
  const roomConnectionRef = useRef<RoomConnectionModel | null>(null);
  // Every render overwrites this mirror before anything can read it (the
  // readers are dev/test hooks); the empty seat-less shape is only the type
  // honest initial value, never a real room's picture.
  const connectionSignalsRef = useRef<RoomConnectionSignals>({
    roomSeated: false,
    peers: [],
    legacyConnected: false,
    legacyConnecting: false,
    legacyType: 'waiting',
    peerEverJoined: false,
    linkEverConnected: false,
    signalingConnected: false,
    deviceOnline: true,
  });
  const roomConnectionStatesRef = useRef<RoomConnectionState[]>([]);
  const { chatMountedRef, registerRoomViewer, claimSeen, catchUpSeenOnOpen, sendSeenWhenVisible } =
    useSeenReceipts(
      useCallback(() => messagesRef.current.filter(message => messageInDeviceTab(message, activeDeviceRef.current)), []),
      useCallback((participantId?: string) => participantId
        ? pcmRef.current?.get(participantId) ?? (peerManagerRef.current?.boundId === participantId ? peerManagerRef.current : null)
        : peerManagerRef.current, []),
    );
  // Message/transfer engine (session/messageEngine.ts): ingestion, dedupe,
  // progress/completion, checksums, push reassembly, send/retry/cancel.
  // Deps are fresh closures per render — the same closure semantics the
  // original render-scoped functions had.
  const messageEngine = useMessageEngine({
    roster: roomRoster,
    getRoomId: () => sessionRef.current.roomId,
    setSession,
    getMessages: () => messagesRef.current,
    getRenderMessages: () => sessionRef.current.messages,
    getPeer: () => peerManagerRef.current,
    sendSeenWhenVisible,
    getRecipients: () => activeDeviceRef.current ? [activeDeviceRef.current] : recipientsRef.current,
    // Routed through a ref: ensureLink is defined below (it closes over the
    // room manager refs), and useMessageEngine must not capture a TDZ binding.
    ensureLink: (pid: string) => ensureLinkRef.current(pid),
    getStayConnected: () => sessionRef.current.stayConnected === true,
    ensureLane: (pid: string) => ensureLaneRef.current(pid),
  });
  const { updateMessageAttachment, sendMessage, retryText, retryTransfer, cancelTransfer, pauseTransfer, resumeTransferById, transferSpeedFor, wirePeerHandlers, handleChannelOpen, handlePushMessage, clearRuntimeState, flushPendingOutbox, setPcm, retryRecipient, cancelRecipient, reactToMessage, editMessage, deleteLocalMessage, sendTyping, onTyping } = messageEngine;

  // ---- Multi-device roster mirror -------------------------------------------
  // The authoritative roster lives in the framework-free RoomRoster store;
  // this subscription mirrors it into React state (peers[]) for the device
  // picker, room header and composer summary. One subscription per provider
  // — components never poll.
  const [peers, setPeers] = useState<PeerDevice[]>([]);
  const peersRef = useRef<PeerDevice[]>([]);
  peersRef.current = peers;
  const deviceOnline = useSyncExternalStore(subscribeDeviceOnline, () => navigator.onLine, () => true);
  // `socket.connected` is command readiness on the Cloudflare transport, not
  // proof that the room socket exists. The canonical model consumes the
  // narrower roomTransportReady signal whenever a transport exposes it.
  const [roomSignalingReady, setRoomSignalingReady] = useState(false);
  /** Explicit repair evidence for the canonical model. Transport flags alone
   *  cannot tell a calm peer-away grace window from a user/system-triggered
   *  re-establishment attempt during its first signaling round-trips. */
  const [repairActive, setRepairActive] = useState(false);
  useEffect(() => {
    const socket = getSocket();
    const update = () => setRoomSignalingReady(socket.roomTransportReady?.() ?? socket.connected);
    const onConnect = () => {
      update();
      if (sessionRef.current.roomId && (socket.roomTransportReady?.() ?? socket.connected)) {
        flushPendingOutbox();
      }
    };
    update();
    socket.on('connect', onConnect);
    socket.on('disconnect', update);
    socket.on('reconnecting', update);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', update);
      socket.off('reconnecting', update);
    };
    // The runtime owns one socket for the room lifetime; room changes remake
    // the relevant transport state and the immediate `update()` re-reads it.
  }, [getSocket, session.roomId]);
  const peerRoomRef = useRef<string | null>(null);
  useEffect(() => {
    const mirror = () => {
      const entries = roomRoster.entries();
      // A presence snapshot can prune a device without erasing its tab/name.
      // The stable self participant id scopes this UI history to one room.
      const sameRoom = peerRoomRef.current === roomRoster.selfParticipantId;
      peerRoomRef.current = roomRoster.selfParticipantId;
      setPeers(previous => mergeDeviceTabPeers(sameRoom ? previous : [], entries));
      if (entries.length > 2) {
        const connected = entries.some(entry => !entry.isSelf && entry.link === 'connected');
        const connecting = !connected && entries.some(entry => !entry.isSelf && ['connecting', 'reconnecting'].includes(entry.link));
        setSession(s => s.partnerConnected === connected && s.partnerConnecting === connecting ? s : { ...s, partnerConnected: connected, partnerConnecting: connecting });
      }
    };
    mirror();
    return roomRoster.subscribe(mirror);
  }, []);
  // Per-link truth → partnerConnected: any OPEN link means "someone can hear
  // me". Multi-device rooms have no single partner, so the honest aggregate
  // (≥1 connected link among LIVE participants) is what the composer, header
  // and state machine should believe. Keeps the classic 1-to-1 flow
  // byte-identical (no pcm → no pcm callback → no behavior change).
  useEffect(() => {
    const pcm = pcmRef.current;
    if (!pcm) return;
    pcm.onAnyLinkChange = () => {
      const anyOpen = roomRoster.otherEntries().some(entry => entry.link === 'connected');
      setSession(s => (s.partnerConnected === anyOpen ? s : { ...s, partnerConnected: anyOpen }));
    };
    return () => { if (pcmRef.current) pcmRef.current.onAnyLinkChange = null; };
  }, [session.roomId]);
  /** Recipients for the NEXT send (participant ids). Kept OUTSIDE React
   *  state? No — inside session state (below) so the composer renders it
   *  and the persistence effect can ignore it (ephemeral by design). */
  const [recipients, setRecipients] = useState<string[]>([]);
  const recipientsRef = useRef<string[]>([]);
  recipientsRef.current = recipients;

  /** Resolve a live link for a participant through the room manager,
   *  creating the PeerManager (and its hooks) on first need. */
  const ensureLinkFor = useCallback((participantId: string): Promise<PeerManager | null> => {
    const s = sessionRef.current;
    if (!s.roomId || !s.secret || !pcmRef.current) return Promise.resolve(null);
    const pcm = pcmRef.current;
    return pcm.ensure(
      participantId,
      {
        onOpen: () => {
          roomRoster.setLink(participantId, 'connected');
          setRepairActive(false);
          setSession(s => ({ ...s, partnerConnected: true, partnerConnecting: false, peerEverJoined: true, linkEverConnected: true }));
          lastFailureCodeRef.current = null;
          // Recovery inside the grace window — cancel the calm timer.
          if (disconnectCalmTimerRef.current) { clearTimeout(disconnectCalmTimerRef.current); disconnectCalmTimerRef.current = null; }
          // Same channel-open consequences every link gets: late DELIVERED
          // receipts, resend requests, interrupted-transfer resume.
          const pm = pcmRef.current?.get(participantId);
          if (pm) handleChannelOpen(pm);
          emitRoomConnected();
          recordConnection();
          connMachine.to('CONNECTED');
        },
        onDisconnect: () => {
          roomRoster.setLink(participantId, 'reconnecting');
        },
        onDisconnectImmediate: () => {
          roomRoster.setLink(participantId, 'offline');
        },
        onNegotiating: () => {
          roomRoster.setLink(participantId, 'connecting');
        },
      },
      async () => {
        // A classic pair may grow into a room. Adopt its existing link;
        // creating another would replace the router for the same device.
        const classic = peerManagerRef.current;
        if (classic?.boundId === participantId && !classic.isDestroyed()) return classic;
        const pm = await createPeerManager(s.roomId!, s.secret!, true);
        pm.attach(participantId);
        pm.onConnectionTypeChange = type => setSession(current => current.roomId === s.roomId ? { ...current, connectionType: type } : current);
        wirePeerHandlers(pm);
        return pm;
      },
    ).catch(() => null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dev/test hook: reach the live PeerManager without exposing the secret.
  // requestReconnect is re-created each render (it closes over `session`), so
  // route it through a ref to avoid a stale mount-time closure.
  const requestReconnectRef = useRef<() => Promise<void>>(() => Promise.resolve());
  useEffect(() => {
    if (import.meta.env.DEV) void import('./session/installDebug').then(m => m.installSharetextDebug({ peerManagerRef, requestReconnectRef, messagesRef, getPartialInfo, pcmRef, recipientsRef, peersRef, sessionRef, roomConnectionRef, connectionSignalsRef, roomConnectionStatesRef }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the room (credentials + recent messages) so it survives refreshes
  // and closed tabs, making the room feel genuinely persistent.
  useEffect(() => {
    if (!session.roomId || !session.secret) return;
    let pending = true;
    const persist = () => {
      if (!pending) return;
      pending = false;
      const session = sessionRef.current;
      if (!session.roomId || !session.secret || landingPreviewRef.current) return;
      // A room the server has already pronounced dead this page-life owns
      // nothing in storage — this write may have been scheduled while the
      // room still looked seated, and landing now would unbury the corpse.
      if (deadRoomsRef.current.has(session.roomId)) return;
      const payload: StoredSession = {
        roomId: session.roomId,
        secret: session.secret,
        isCreator: session.isCreator,
        createdAt: session.createdAt,
        deviceName: session.deviceName,
        partnerName: session.partnerName,
        peerLabels: roomRoster.otherEntries().map(({ id, name, platform }) => ({ id, name, platform })),
        stayConnected: session.stayConnected,
        messages: sanitizeStoredMessages(session.messages.slice(-100)),
        lastActiveAt: Date.now()
      };
      // The last-room credential is remembered for EVERY seated room, not
      // only Stay Connected ones — the landing page's rejoin card must be
      // there for any session that ended without an explicit close (refresh,
      // tab close, crash), or mobile users never see it. Rooms closed with
      // the button or ended via room_closed drop the record instead.
      {
        saveLastStayCredentials(session.roomId, session.secret);
        const stay = loadLastStayRoom();
        if (stay) saveLastStayRoom({
          ...stay,
          messages: payload.messages,
          partnerName: session.partnerName,
          messageCount: session.messages.length,
          lastActiveAt: Date.now(),
        });
      }
      try {
        const serialized = JSON.stringify(payload);
        // Guard against overflowing localStorage with huge messages.
        if (serialized.length > 3_500_000) {
          payload.messages = [];
        }
        saveStoredSession(payload);
      } catch { /* ignore */ }
    };
    const timer = setTimeout(persist, 300);
    const flush = () => {
      clearTimeout(timer);
      persist();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session.roomId, session.secret, session.isCreator, session.deviceName, session.partnerName, session.messages, session.stayConnected, peers, isLandingPreview]);

  // Aliveness heartbeat: while this device sits in a room the stored record
  // keeps a fresh stamp, so the stale-visit gate can tell "a reload seconds
  // later" (restore seamlessly) apart from "a visit hours later" (offer the
  // choice). The persist effect above only fires on state changes — an idle
  // open room would otherwise look abandoned after ten quiet minutes.
  useEffect(() => {
    // The landing's QR preview holds a room too, but it is never persisted —
    // stamping the store for it would erase the staleness of the REAL stored
    // room the moment the landing appeared, and the offer would never show.
    if (!session.roomId || isLandingPreview) return;
    touchStoredSessionActivity();
    const t = setInterval(() => touchStoredSessionActivity(), 30_000);
    return () => clearInterval(t);
  }, [session.roomId, isLandingPreview, touchStoredSessionActivity]);

  // ---- Connection state machine mirror: feed the coarse lifecycle truth
  // from the fine-grained session state at every render. Explicit hops
  // (PAIRING on create/join, SIGNALING on peer_joined, CONNECTED on channel
  // open, RECONNECTING on drop) happen at their event sites; this effect
  // covers the remaining derivations (DISCOVERING ↔ IDLE, TRANSFERRING
  // while any attachment is in flight) so the machine is always truthful.
  useEffect(() => {
    const transferActive = session.messages.some(m => {
      const st = m.attachment?.status;
      return st === 'sending' || st === 'receiving' || st === 'resuming' || st === 'waiting';
    });
    const next = mapToConnState({
      hasRoom: !!session.roomId,
      partnerConnecting: session.partnerConnecting,
      partnerConnected: session.partnerConnected,
      connectionType: session.connectionType,
      presenceActive: isNearbyPresenceActive(),
      transferActive,
    });
    connMachine.to(next);
  }, [session.roomId, session.partnerConnecting, session.partnerConnected, session.connectionType, session.messages]);

  useEffect(() => {
    const socket = getSocket();

    socket.on('key_wrap', (payload: { wrap?: { roomId?: string } }) => {
      // No session-state gate: the wrap often races the enrolment ack and
      // wins — routing keys on the wrap's own roomId.
      if (!payload?.wrap?.roomId) return;
      void import('./session/contentKeyBrokerage').then(m => m.onKeyWrapEvent((payload.wrap as { roomId: string }).roomId, payload.wrap as never)).catch(() => {});
    });
    socket.on('peer_joined', (payload: { peerId?: string; participant?: { id: string; name: string; platform: string; joinedAt: number }; roster?: { participants?: never[]; seq?: number }; initiatorId?: string | null }) => {
      const peerId = payload?.peerId || '';
      // A peer is now in the room. In a MULTI-device room this is a roster
      // DELTA — the new member is added to the picker, but WebRTC connects
      // ONLY when a data relationship is needed (never a full mesh).
      diag('peer.peer_joined', true, peerId.slice(0, 8));
      const multi = roomRoster.size > 0;
      if (payload.roster && Array.isArray(payload.roster.participants)) {
        roomRoster.applySnapshot(payload.roster as never);
      } else if (payload.participant) {
        roomRoster.upsert(payload.participant, { link: 'none' });
      }
      // Phase B: every member holding the contentSecret owes the joiner its wrap.
      if (sessionRef.current.roomId && sessionRef.current.credentialVersion === 2) {
        const roomId = sessionRef.current.roomId;
        void import('./session/contentKeyBrokerage').then(m => m.onPeerJoinedBrokerage(roomId, payload, selfPidRef.current, (ev, pl) => socket.emit(ev, pl))).catch(() => {});
      }
      // Only descend the pairing ladder when below it — the seat keepalive reseat
      // re-announces the join to an ALREADY-CONNECTED room, and CONNECTED → SIGNALING
      // backwards is illegal.
      const cm = connMachine.current();
      if (cm === 'PAIRING' || cm === 'DISCOVERING' || cm === 'IDLE') connMachine.to('SIGNALING');
      setSession(s => ({
        ...s,
        peerEverJoined: true,
        partnerConnecting: true,
        connectionType: s.connectionType === 'disconnected' || s.connectionType === 'waiting' ? 'connecting' : s.connectionType
      }));
      // Link discipline (NO full mesh): two-device rooms connect immediately
      // (the common case must not regress). From the THIRD member on, only the
      // deterministic initiator may open a link, deferred until a real send needs it.
      const s = sessionRef.current;
      const roomSize = roomRoster.size;
      const amInitiator = roomSize <= 2
        ? true // classic pair: either side may offer (refresh coverage)
        : !!payload.initiatorId && payload.initiatorId === selfPidRef.current;
      if (s.roomId && s.secret && peerId) {
        startSeatKeepalive();
        if (roomSize > 2) {
          // Multi-device: EVERYONE pre-warms an ANSWERING link to the new member
          // (bound, registered — NO offer: links open on demand, never a mesh);
          // a junior can offer to the senior any time — the parked link answers.
          // Membership stays `none` until real negotiation begins (honest mirroring).
          void ensureLinkFor(peerId).then(pm => {
            if (!pm) roomRoster.setLink(peerId, 'none'); // honest per-link failure
          }).catch(() => {
            roomRoster.setLink(peerId, 'none');
          });
          if (amInitiator) {
            lastJoinedPeerRef.current = peerId;
            diag('peer.joined_no_mesh', true, `roster=${roomSize} initiator=${amInitiator}`);
          }
        } else {
          if (peerId) roomRoster.setLink(peerId, 'connecting');
          if (peerManagerRef.current) peerManagerRef.current.destroy();
          // The fresh classic link takes over routing — retire any mailbox lane.
          if (peerId) pcmRef.current?.destroyLink(peerId);
          const gen = ++pmGenerationRef.current;
          void createPeerManager(s.roomId, s.secret, true).then(pm => {
            if (gen !== pmGenerationRef.current) { pm.destroy(); return; } // superseded
            peerManagerRef.current = pm;
            setupPeerManager(pm);
            pm.initiateConnection(peerId);
          });
        }
      }
    });

    socket.on('room_resumed', (p: { roomId?: string; roster?: { participants?: unknown[] } }) => {
      if (p?.roomId && p.roster && Array.isArray(p.roster.participants)) {
        roomRoster.applySnapshot(p.roster as never);
        void import('./session/contentKeyBrokerage').then(m => m.onPeerJoinedBrokerage(p.roomId!, { roster: p.roster }, selfPidRef.current, (ev, pl) => getSocket()?.emit(ev, pl))).catch(() => {});
      }
    });
    socket.on('peer_recovered', (payload: { peerId?: string; roster?: { participants?: never[]; seq?: number } }) => {
      const peerId = payload?.peerId || '';
      diag('peer.peer_recovered', true, peerId.slice(0, 8));
      if (payload.roster && Array.isArray(payload.roster.participants)) {
        roomRoster.applySnapshot(payload.roster as never);
      }
      setSession(s => ({
        ...s,
        peerEverJoined: true,
        partnerConnecting: true,
        connectionType: s.connectionType === 'disconnected' || s.connectionType === 'waiting' ? 'connecting' : s.connectionType
      }));
      // The peer's transport came back — same logical participant (stable
      // id). Every survivor re-offers WebRTC to it: 1-to-1 rebuilds the
      // single link; multi-device re-links only the pairs that had one (the
      // sender keeps its lane; unrelated members do nothing).
      const s = sessionRef.current;
      if (s.roomId && s.secret && peerId) {
        startSeatKeepalive();
        const multi = roomRoster.size > 2;
        if (multi) {
          // ALWAYS re-establish this pair's link — even when this side holds
          // no live link yet (the no-op that stranded a refreshed device with
          // zero links and a forever-disabled Send). A bounded retry loop
          // rides out the recovered peer's page hydration: the first offer
          // can legitimately land before its answering link is registered.
          roomRoster.setLink(peerId, 'connecting');
          void (async () => {
            for (let attempt = 0; attempt < 5; attempt++) {
              if (sessionRef.current.roomId !== s.roomId) return; // room changed
              if (roomRoster.entries().some(e => e.id === peerId && e.link === 'offline')) return; // confirmed gone
              const pm = await ensureLinkFor(peerId).catch(() => null);
              if (pm && await pm.ensureOpen(8000).catch(() => false)) {
                roomRoster.setLink(peerId, 'connected');
                void pm.sendHello();
                return;
              }
              await new Promise(r => setTimeout(r, 2500));
            }
            roomRoster.setLink(peerId, 'none');
          })();
        } else {
          if (peerId) roomRoster.setLink(peerId, 'connecting');
          if (peerManagerRef.current) peerManagerRef.current.destroy();
          // The fresh classic link takes over routing — retire any mailbox lane.
          if (peerId) pcmRef.current?.destroyLink(peerId);
          const gen = ++pmGenerationRef.current;
          void createPeerManager(s.roomId, s.secret, true).then(pm => {
            if (gen !== pmGenerationRef.current) { pm.destroy(); return; } // superseded
            peerManagerRef.current = pm;
            setupPeerManager(pm);
            pm.initiateConnection(peerId);
          });
        }
      }
    });

    socket.on('peer_disconnected', (payload: { peerId?: string } | undefined) => {
      const goneId = payload?.peerId || '';
      // The server CONFIRMED a device really left (its 60s seat grace
      // elapsed or it left cleanly). In a multi-device room this isolates
      // to THAT participant's row — the rest of the room is untouched. In
      // the classic 1-to-1 room the single link dies, as before.
      diag('peer.confirmed_gone', true, goneId.slice(0, 8));
      const multi = roomRoster.size > 0;
      if (multi) {
        if (goneId) roomRoster.markOffline(goneId);
        if (goneId) pcmRef.current?.destroyLink(goneId);
        // The classic 1-to-1 link may BE the departed participant's channel
        // (pre-room-growth link) — retire it too, or the composer would
        // believe a dead channel is still listening.
        if (goneId && peerManagerRef.current?.boundId === goneId) {
          try { peerManagerRef.current.onDisconnect = null; peerManagerRef.current.onDisconnectImmediate = null; peerManagerRef.current.destroy(); } catch { /* idempotent */ }
          peerManagerRef.current = null;
        }
        // partnerConnected tracks the CLASSIC link only in 1-to-1 rooms; in
        // a seated multi-device room other live links must keep it true (the
        // pcm onAnyLinkChange mirror below owns the truth).
        if (roomRoster.size <= 2) {
          setRepairActive(false);
          setSession(s => ({ ...s, partnerConnected: false, connectionType: 'disconnected' }));
        }
      } else {
        peerManagerRef.current?.onDisconnectImmediate?.();
      }
    });

    socket.on('room_closed', ({ reason, roomId }: { reason?: string; roomId?: string }) => {
      const closedRoomId = roomId || sessionRef.current.roomId;
      if (!closedRoomId || closedRoomId !== sessionRef.current.roomId) return;
      // The server CONFIRMED this room is destroyed. A stored re-entry
      // credential for it is now dead weight — the landing card would offer
      // a rejoin that can only fail. Keep the record ONLY for Stay Connected
      // rooms, whose rooms survive empty by design (the promise).
      if (!sessionRef.current.stayConnected && loadLastStayRoom()?.roomId === closedRoomId) saveLastStayRoom(null);
      if (abandonedRef.current) {
        abandonedRef.current = false;
        resetSession();
      } else {
        // 'manual_close' is the CLOSER's verdict, and its own echo never
      // reaches here — every device this handler fires for is one the room
      // ended ON, not one that ended it. Show them the truth.
      resetSession(!reason || reason === 'manual_close' ? 'closed' : reason, { involuntary: true });
      }
    });

    // Stay Connected: the server echoes the room-wide state so both badges
    // always agree, no matter which device flipped the switch.
    socket.on('stay_connected_state', ({ enabled }: { enabled?: boolean }) => {
      diag('stay.state', !!enabled);
      setSession(s => {
        if (enabled && s.roomId && s.secret) {
          // Remember the room the moment Stay Connected is on, so the
          // landing page can offer re-entry even after a later disconnect.
          saveLastStayCredentials(s.roomId, s.secret);
        }
        return { ...s, stayConnected: !!enabled };
      });
    });

    // Agent push API ingestion (text + chunked file reassembly) now lives in
    // the message engine (session/messageEngine.ts).
    socket.on('push_message', handlePushMessage);

    socket.on('connect_error', () => {
      // Surface nothing here; individual actions report their own errors.
    });

    return () => {
      socket.off('peer_joined');
      socket.off('room_resumed');
      socket.off('peer_recovered');
      socket.off('peer_disconnected');
      socket.off('room_closed');
      socket.off('push_message');
      socket.off('connect_error');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.isCreator, session.roomId]);

  // Wake lock while a transfer is in flight (session/wakeLock.ts).
  useTransferWakeLock(session.messages);

  const setupPeerManager = (pm: PeerManager) => {
    pm.resolveRelayPeer = () => {
      const others = roomRoster.otherEntries().filter(e => e.link !== 'offline');
      return roomRoster.size === 2 && others.length === 1 ? others[0].id : null;
    };
    pm.onConnectionTypeChange = (type) => {
      setSession(s => ({ ...s, connectionType: type }));
    };
    // Live WebRTC statistics feed (route/RTT/bytes) — lazy, ~1 Hz.
    pm.onTransportReady = () => { startNetStats(pm.getPeerConnection()); };

    // Negotiation really started (offer sent/received — ICE is running), so
    // the UI can truthfully move from "Connecting…" to "Establishing secure
    // connection…". Never downgrades an established type (direct/relay).
    pm.onNegotiating = () => {
      if (pm.boundId && roomRoster.linkState(pm.boundId) !== 'connected') roomRoster.setLink(pm.boundId, 'connecting');
      setSession(s => ({
        ...s,
        connectionType: s.connectionType === 'waiting' || s.connectionType === 'connecting' || s.connectionType === 'establishing' ? 'establishing' : s.connectionType,
      }));
    };

    pm.onOpen = () => {
      // The data channel opened — treat that as the peer being present,
      // including after a rejoin/recovery when no explicit event arrives.
      lastFailureCodeRef.current = null; // healthy again — clear the taxonomy code
      // Peer recovered inside the disconnect-grace window — cancel the calm
      // timer so it can never fire a false "disconnected" after recovery.
      if (disconnectCalmTimerRef.current) { clearTimeout(disconnectCalmTimerRef.current); disconnectCalmTimerRef.current = null; }
      // Mirror a rostered classic link into the picker's per-device truth —
      // a link that predates the room's growth to 3+ is otherwise shown as
      // 'none' forever even while it carries live traffic.
      if (pm.boundId) roomRoster.setLink(pm.boundId, 'connected');
      setRepairActive(false);
      setSession(s => ({ ...s, partnerConnected: true, partnerConnecting: false, peerEverJoined: true, linkEverConnected: true }));
      // The one true "two devices connected" moment — the tracker listens
      // here so it counts real connections, not room creations.
      emitRoomConnected();
      // This device's own lifetime stats: one entry per real channel open.
      // The partner's name isn't known yet — the hello handshake lands a
      // beat later and feeds recordPartnerSeen.
      recordConnection();
      connMachine.to('CONNECTED');
      handleChannelOpen(pm);
      // Catch-up SEEN for messages from a previous visit that are already
      // scrolled up in an OPEN, VISIBLE room: the reader has had them on
      // screen — they were here before this session began. Unseen messages
      // that arrive LIVE are confirmed by the viewer effect instead.
      catchUpSeenOnOpen(pm.sendSeen.bind(pm));
    };

    pm.onHello = (name) => {
      setSession(s => ({ ...s, partnerName: name || null }));
      // The real display name just landed — this is when the distinct-
      // partner count can honestly grow.
      recordPartnerSeen(name || null);
      // Same-platform default collision: two unrenamed devices on the same
      // platform are indistinguishable ("Windows PC" on both sides). Exactly
      // ONE side may auto-disambiguate, and which side must be deterministic
      // across rejoins — the creator flag alone cannot decide it, because a
      // resumed room can leave BOTH sides looking like joiners. The roster's
      // seats are the tiebreak: the later seat (joinedAt, then participant id)
      // steps aside while the senior seat keeps the clean name. Both ends
      // compute the same answer from the same server-ordered roster, so the
      // outcome survives rejoins and refreshes. Only auto-managed names are
      // touched — a deliberate rename is always respected, and a name this
      // product itself numbered stays adjustable so collisions converge even
      // after simultaneous renames. Legacy servers carry no roster: fresh
      // pairs only, exactly one creator — the creator anchors as before.
      if (!name) return;
      const mine = (typeof localStorage !== 'undefined' && localStorage.getItem(DEVICE_NAME_KEY)) || session.deviceName;
      if (mine !== name || !isAutoManagedDeviceName(mine)) return;
      const myId = selfPidRef.current;
      const peerId = pm.boundId;
      const mySeat = myId ? roomRoster.get(myId) : null;
      const peerSeat = peerId ? roomRoster.get(peerId) : null;
      let iRename: boolean;
      if (mySeat && peerSeat) {
        const order = (mySeat.joinedAt - peerSeat.joinedAt) || (myId! < peerId! ? -1 : myId! > peerId! ? 1 : 0);
        iRename = order > 0;
      } else {
        iRename = !session.isCreator;
      }
      if (!iRename) return;
      // Lowest free variant of the platform default, so a third same-platform
      // device becomes "… 3" rather than colliding with the taken "… 2" —
      // and a numbered name can collapse back down once the collision is gone.
      const base = platformDefaultName();
      const taken = new Set<string>();
      for (const entry of roomRoster.entries()) if (!entry.isSelf) taken.add(entry.name);
      taken.add(name);
      let suggested: string | null = null;
      for (let n = 1; n <= 99; n++) {
        const candidate = n === 1 ? base : `${base} ${n}`;
        if (candidate !== mine && !taken.has(candidate)) { suggested = candidate; break; }
      }
      if (!suggested) return;
      diag('name.auto_disambiguate', true, `${mine} → ${suggested}`);
      setDeviceName(suggested); // clears the auto marker inside — re-mark below
      markDeviceNameAuto();
      setSession(s => ({ ...s, nameAutoAdjusted: true, autoAdjustedName: suggested }));
    };

    // Capability negotiation (protocol v2 hello): store the intersection of
    // our features and the peer's. A legacy peer reports v1/[] — every
    // optional feature simply degrades to the legacy path. Kept in a ref so
    // transfer code can consult it without re-rendering the whole tree.
    pm.onPeerCapabilities = (info) => {
      peerCapsRef.current = info;
      diag('peer.capabilities', true, `v${info.protocolVersion} shared=[${info.featureMask.join(',')}]`);
      if (info.protocolVersion > 2) {
        // Peer is NEWER than us — it decides compatibility, but surface it.
        diag('peer.version_newer', true, `peer v${info.protocolVersion} > ours v2`);
      }
    };

    // Message/transfer callbacks (ingestion, progress, completion,
// checksums, queue flips) — owned by session/messageEngine.ts.
    wirePeerHandlers(pm);

    // Client-side disconnect grace — MUST match the server's 60s hold. When
    // the peer's tab closes, its DTLS association dies instantly and the data
    // channel closes here, but the server is still holding the peer's seat:
    // a refresh or a network blip brings it back within the window. Showing
    // "disconnected" the instant the channel closes turns a refresh into a
    // scare. Mark the link 'reconnecting' (calm, no banner) and only flip to
    // the real 'disconnected' state if the server confirms the leave
    // (peer_disconnected) or the grace elapses without recovery.
    const DISCONNECT_CALM_MS = 60_000;
    pm.onDisconnect = () => {
      // Membership and transport are separate facts: the roster row keeps
      // the device, but its link immediately leaves the healthy evidence set.
      if (pm.boundId) roomRoster.setLink(pm.boundId, 'reconnecting');
      if (roomRoster.size > 2 && pm.boundId) {
        return; // one device must not interrupt the room's other transfers
      }
      // Relay-transport drops ARE the connection — no WebRTC channel to
      // lose, so treat them as immediately disconnected.
      if (sessionRef.current.connectionType === 'relay') {
        pm.onDisconnectImmediate?.();
        return;
      }
      connMachine.to('RECONNECTING');
      stopNetStats();
      // Error taxonomy: record WHY the link dropped so the UI (⌘K panel,
      // reconnect banner) can say what actually happened instead of a
      // generic "disconnected". Cleared on the next successful open.
      lastFailureCodeRef.current = pm.lastFailureCode;
      setSession(s => ({
        ...s,
        connectionType: 'connecting',
        messages: s.messages.map(m => {
          const st = m.attachment?.status;
          if (m.attachment && (st === 'sending' || st === 'receiving')) {
            // Mid-flight transfer: keep it 'sending'/'receiving' during the
            // calm window — interrupted is reserved for a CONFIRMED leave,
            // and resuming from the acked prefix is always safe anyway.
            return m;
          }
          return m;
        })
      }));
      if (disconnectCalmTimerRef.current) clearTimeout(disconnectCalmTimerRef.current);
      disconnectCalmTimerRef.current = setTimeout(() => {
        // The peer never came back within the grace window — now it's real.
        diag('peer.grace_expired', true);
        setRepairActive(false);
        if (pm.boundId) roomRoster.setLink(pm.boundId, 'offline');
        setSession(s => ({
          ...s,
          connectionType: 'disconnected',
          // The peer is really gone: clear the pairing flag so ChatView's
          // offline banner + state mirror tell the truth. Without this the
          // mirror kept reporting CONNECTED for a dead room.
          partnerConnected: false,
          messages: s.messages.map(m => {
            const st = m.attachment?.status;
            if (m.attachment && (st === 'sending' || st === 'receiving')) {
              diag('transfer.interrupted', true, m.attachment.name);
              return { ...m, attachment: { ...m.attachment, status: 'interrupted' } };
            }
            return m;
          })
        }));
      }, DISCONNECT_CALM_MS);
    };

    // The server CONFIRMED the other device really left (grace elapsed or a
    // clean leave) — skip the calm window and show the true state now.
    pm.onDisconnectImmediate = () => {
      if (roomRoster.size > 2 && pm.boundId) {
        roomRoster.setLink(pm.boundId, 'offline');
        return;
      }
      if (disconnectCalmTimerRef.current) { clearTimeout(disconnectCalmTimerRef.current); disconnectCalmTimerRef.current = null; }
      connMachine.to('RECONNECTING');
      stopNetStats();
      lastFailureCodeRef.current = pm.lastFailureCode;
      setSession(s => ({
        ...s,
        connectionType: 'disconnected',
        // Server-confirmed leave: same honesty as the grace-expiry path —
        // the offline banner and empty state must be reachable.
        partnerConnected: false,
        messages: s.messages.map(m => {
          const st = m.attachment?.status;
          if (m.attachment && (st === 'sending' || st === 'receiving')) {
            diag('transfer.interrupted', true, m.attachment.name);
            return { ...m, attachment: { ...m.attachment, status: 'interrupted' } };
          }
          return m;
        })
      }));
    };
  };

  // Resume a stored room against the server: the refresh-restore path below
  // AND the stale-offer "Resume handoff" action share this one body, so both
  // tell the server the same truth. Assigned per render (never a stale
  // closure); a generation token replaces the old cancelled flag — a newer
  // resume or the unmount cleanup invalidates every older in-flight one.
  const resumeGenRef = useRef(0);
  const runStoredResumeRef = useRef<(stored: StoredSession) => void>(() => {});
  runStoredResumeRef.current = (stored: StoredSession) => {
    const token = ++resumeGenRef.current;
    const cancelled = () => token !== resumeGenRef.current;
    const socket = getSocket();
    let resumeAttempts = 0;
    const tryResume = async (attempt = 0): Promise<void> => {
      try {
        await ensureSocketConnected();
      } catch {
        // The socket didn't come up (offline, dead network). That is NOT a
        // verdict on the room — wiping the stored session here destroyed a
        // perfectly good room just because the user refreshed on a train.
        // Keep the credential and retry with backoff; only a REAL server
        // rejection (expired, full) below clears it.
        if (cancelled()) return;
        resumeAttempts++;
        if (resumeAttempts <= 3) {
          diag('room.resume_wait', true, `socket down, retry ${resumeAttempts}/3`);
          setTimeout(() => { if (!cancelled()) void tryResume(0); }, 4000 * resumeAttempts);
        } else {
          // Still nothing after 4s+8s+12s: go idle but KEEP the stored
          // session — the next reload (or the visibility re-seat) tries
          // again, and the room may still be alive on the server.
          diag('room.resume_offline', true, 'giving up for now, credential kept');
          setSession(s => ({ ...s, roomId: null, secret: null, isCreator: false }));
          setIsRestoringSession(false);
        }
        return;
      }
      if (cancelled()) return;
      const res = await new Promise<{ success: boolean; error?: string; createdAt?: number; myParticipantId?: string; roster?: { participants?: unknown[]; seq?: number } }>((resolve) => {
        void buildResumePayload(stored.roomId, stored.secret, participantIdFor(stored.roomId)).then(payload => socket.emit('resume_room', payload, resolve));
      });
      if (cancelled()) return;
      diag('room.resume', !!res.success, res.success ? 'ok' : (res.error || 'unknown'));
      if (res.success) {
        // Back in the room, but the WebRTC channel is new — the app shows
        // "Connecting…" until it opens, instead of a premature green badge.
        selfPidRef.current = res.myParticipantId || participantIdFor(stored.roomId);
        setRecipients([]); // resume re-reads the roster — the selection starts clean
        roomRoster.reset(selfPidRef.current);
        if (res.roster && Array.isArray(res.roster.participants)) {
          roomRoster.applySnapshot(res.roster as never);
          // Phase B: keyless joiners may have been waiting since BEFORE this
          // device resumed — peer_joined only covers later arrivals. Scanning
          // the initial roster is what keys a joiner sitting in a memberless
          // room when the creator comes back. brokerWrap no-ops for v1.
          void import('./session/contentKeyBrokerage').then(m => m.onPeerJoinedBrokerage(stored.roomId, { roster: res.roster }, selfPidRef.current, (ev, pl) => getSocket()?.emit(ev, pl))).catch(() => {});
        }
        if (Array.isArray(stored.peerLabels)) for (const label of stored.peerLabels) {
          if (label && typeof label.id === 'string' && typeof label.name === 'string') {
            roomRoster.setDisplayName(label.id, sanitizeDeviceName(label.name), typeof label.platform === 'string' ? label.platform : undefined);
          }
        }
        pcmRef.current?.destroy();
        if (!stored.secret) {
          const cAt = typeof res.createdAt === 'number' ? res.createdAt : stored.createdAt;
          const stay = !!(res as { stayConnected?: boolean }).stayConnected;
          setSession(s => ({ ...s, roomId: stored.roomId, secret: '', contentKeyPending: true, createdAt: cAt, isCreator: false, partnerConnected: false, partnerConnecting: false, connectionType: 'waiting', stayConnected: stay }));
          setIsRestoringSession(false); startSeatKeepalive();
          if (peerManagerRef.current) peerManagerRef.current.destroy();
          void import('./session/contentKeyBrokerage').then(m => { const unsub = m.onContentKeyReady(stored.roomId, realSecret => { unsub(); activatePendingKey(stored.roomId, realSecret, cAt, stay); }); }).catch(() => {});
          return;
        }
        pcmRef.current = new PeerConnectionManager(stored.roomId, stored.secret, id => roomRoster.canConnect(id));
        setPcm(pcmRef.current); // fan-out legs route through per-recipient links
        setSession(s => ({ ...s, roomId: stored.roomId, secret: stored.secret, createdAt: typeof res.createdAt === 'number' ? res.createdAt : stored.createdAt, isCreator: stored.isCreator, partnerConnected: false, partnerConnecting: false, connectionType: 'connecting', stayConnected: !!(res as { stayConnected?: boolean }).stayConnected }));
        setIsRestoringSession(false);
        startSeatKeepalive();
        if (peerManagerRef.current) peerManagerRef.current.destroy();
        const liveOthers = roomRoster.otherEntries().filter(e => e.link !== 'offline');
        if (liveOthers.length > 1) {
          // Multi-device resume: NO classic peer — pre-warm ANSWERING links so
          // survivors' re-offers find a registered handler. sessionRef first.
          sessionRef.current = { ...sessionRef.current, roomId: stored.roomId, secret: stored.secret };
          const gen = ++pmGenerationRef.current;
          void (async () => {
            for (const entry of liveOthers) {
              if (gen !== pmGenerationRef.current) return; // superseded
              roomRoster.setLink(entry.id, 'connecting');
              const pm = await ensureLinkFor(entry.id).catch(() => null);
              if (!pm) roomRoster.setLink(entry.id, 'none');
            }
          })();
        } else {
          const gen = ++pmGenerationRef.current;
          void createPeerManager(stored.roomId, stored.secret, false).then(pm => {
            if (gen !== pmGenerationRef.current) { pm.destroy(); return; } // superseded
            peerManagerRef.current = pm;
            setupPeerManager(pm);
            // The resume ack carries the roster — mirror the partner's link
            // state so the device picker starts honest.
            for (const entry of roomRoster.otherEntries()) {
              roomRoster.setLink(entry.id, entry.link === 'offline' ? 'offline' : 'none');
            }
          });
        }
      } else if (res.error?.includes('two devices') && attempt < 3) {
        // The previous socket may not have been cleaned up yet; retry shortly.
        setTimeout(() => { if (!cancelled()) void tryResume(attempt + 1); }, 1500);
      } else {
        // Room is gone or we lost the credential — start clean. The Stay
        // Connected re-entry record for THIS room dies with it: the server
        // just gave a definitive verdict, so re-offering the same room on
        // the landing would invite the user to retry a corpse. (A transient
        // socket failure never reaches this branch — see the retry above.)
        // The verdict is marked FIRST: it outranks the debounced persist
        // that the seating already scheduled, whose write would otherwise
        // unbury both records in the frames before this teardown commits.
        deadRoomsRef.current.add(stored.roomId);
        saveStoredSession(null);
        if (loadLastStayRoom()?.roomId === stored.roomId) saveLastStayRoom(null);
        void dropV2Enrolment(stored.roomId);
        setSession(s => ({ ...s, roomId: null, secret: null, isCreator: false, closedReason: 'expired', lastStayRoom: loadLastStayRoom() }));
        setIsRestoringSession(false);
      }
    };
    // Start the resume immediately — tryResume is fully async (awaiting the
    // socket and the resume ack), so nothing here blocks first paint; the
    // shell renders this tick regardless.
    // (Multi-device: tryResume above carries the stored room's participant
    // id so the server reclaims the SAME roster seat — never a duplicate.)
    void tryResume();
  };

  // Restore an in-progress session after a refresh. Requires the secret, so
  // only a device that already held the room can resume it. A STALE room
  // (disconnected longer than any real reload) is deliberately NOT resumed
  // here: it waits behind the landing's resume affordance, because dropping
  // a new visit straight into yesterday's chat is the bug this gate exists
  // for. The cleanup invalidates the generation so React StrictMode's
  // double-mount doesn't leave a zombie PeerManager.
  useEffect(() => {
    const stored = restorePlanRef.current?.stored;
    if (!stored || restorePlanRef.current?.stale) return;
    const t = setTimeout(() => runStoredResumeRef.current(stored), 0);
    return () => { clearTimeout(t); resumeGenRef.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The stale offer's "Resume handoff": hydrate the room exactly as a reload
  // would have (history, names, Stay badge) and reseat it on the server.
  // isRestoringSession keeps the room UI calm while the answer is pending —
  // the same protection the reload path gets.
  const resumeStaleRoom = useCallback(() => {
    const stored = loadStoredSession();
    setStaleRoom(null);
    if (!stored?.roomId) return;
    // The desktop landing's QR preview is an unstarted room sitting in the
    // same state this hydration is about to overwrite. It must stop being
    // "the preview" first — otherwise the panel sync keeps reading the visit
    // as idle landing forever, and the resumed room never comes forward.
    // (The orphaned empty preview expires server-side, exactly as it does
    // when a landing tab simply closes.)
    landingPreviewRef.current = false;
    setIsLandingPreview(false);
    setIsRestoringSession(true);
    setSession(s => ({
      ...s,
      roomId: stored.roomId,
      secret: stored.secret,
      createdAt: stored.createdAt,
      isCreator: stored.isCreator,
      partnerConnected: false,
      partnerConnecting: false,
      connectionType: 'connecting',
      messages: sanitizeStoredMessages(stored.messages),
      partnerName: stored.partnerName ?? null,
      stayConnected: stored.stayConnected ?? false,
    }));
    runStoredResumeRef.current(stored);
  }, [loadStoredSession]);

  // The stale offer's "Start new": the old credential dies so neither a
  // reload nor the stay-rejoin card can resurrect a room the user let go.
  const discardStaleRoom = useCallback(() => {
    const roomId = loadStoredSession()?.roomId;
    setStaleRoom(null);
    saveStoredSession(null);
    if (roomId && loadLastStayRoom()?.roomId === roomId) saveLastStayRoom(null);
    if (roomId) void dropV2Enrolment(roomId);
  }, [loadStoredSession, saveStoredSession, loadLastStayRoom, saveLastStayRoom]);

  /**
   * One create_room round-trip with a bounded ack window.
   *
   * The socket.io path previously had NO ack timeout: when the connection
   * dropped between "connected" and the emit, the callback never fired and
   * the Send button hung on "Creating room…" forever. Every transport now
   * resolves within ACK_TIMEOUT, and a transient-looking failure (timeout,
   * unreachable) is retried ONCE silently before surfacing — flaky networks
   * usually connect on the second attempt and the user never sees an error.
   */
  const creationGeneration = useRef(0);
  const createRoomOnce = (attempt: number, invitation: ReturnType<typeof makeInvitation>, generation: number, v2prep?: V2CreatePreparation): Promise<{ roomId: string; secret: string; linkSecret?: string }> => {
    const ACK_TIMEOUT = 9000;
    return new Promise<{ roomId: string; secret: string; linkSecret?: string }>((resolve, reject) => {
      const socket = getSocket();
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        diag('room.create_ack_timeout', true, `attempt ${attempt}`);
        // A dropped connection may recover on its own — force the transport
        // to restart now instead of waiting for its backoff.
        try { (socket as any).connect?.(); } catch { /* best effort */ }
        reject(new ConnectError('TIMEOUT'));
      }, ACK_TIMEOUT);

      // A random pre-pid works for create: the room-scoped stable id is
      // minted AFTER the server assigns the roomId (server echoes it in
      // myParticipantId, we persist it below).
      try {
        socket.emit('create_room', v2prep ? { ...invitation, ...v2prep.payload } : invitation, (res: { success: boolean; roomId?: string; secret?: string; credentialVersion?: number; contentSecret?: string; pairingSecret?: string; createdAt?: number; error?: string; code?: string; myParticipantId?: string; roster?: { participants?: unknown[]; seq?: number } }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (generation !== creationGeneration.current) { reject(new ConnectError('UNKNOWN')); return; }
          diag('room.create', !!res.success, res.success ? res.roomId : (res.error || 'unknown'));
          if (res.success && res.roomId && (res.secret || res.credentialVersion === 2)) {
            void (async () => {
            const fin = await routeCreateAck(res.roomId!, res, v2prep);
            if (!fin) { reject(new ConnectError('REJECTED', 'Malformed room credentials.', 'INVALID_MESSAGE')); return; }
            const aesSecret = fin.aesSecret;
            noteRoomCreated();
            // Persist THIS device's participant id for the new room so a
            // refresh reclaims the same roster seat.
            selfPidRef.current = res.myParticipantId || participantIdFor(res.roomId);
            saveParticipantId(res.roomId, selfPidRef.current);
            roomRoster.reset(selfPidRef.current);
            if (res.roster && Array.isArray(res.roster.participants)) {
              roomRoster.applySnapshot(res.roster as never);
            }
            pcmRef.current?.destroy();
            pcmRef.current = new PeerConnectionManager(res.roomId, aesSecret, id => roomRoster.canConnect(id));
            setPcm(pcmRef.current); // fan-out legs route through per-recipient links
            setRecipients([]); // a new room starts unaddressed — never carry a stale selection
            if (!landingPreviewRef.current) {
              saveStoredSession({ roomId: res.roomId, secret: aesSecret, isCreator: true, createdAt: res.createdAt });
              setStaleRoom(null); // the user chose a new handoff — the offer is answered
            }
            connMachine.to('PAIRING');
            setSession({
              roomId: res.roomId,
              secret: aesSecret,
              pairingSeed: fin.pairingSeed,
              credentialVersion: fin.credentialVersion,
              linkSecret: fin.linkSecret,
              createdAt: res.createdAt,
              isCreator: true,
              partnerConnected: false,
              partnerConnecting: false,
              connectionType: 'waiting',
              messages: [],
              closedReason: null,
              deviceName: session.deviceName,
              partnerName: null,
              stayConnected: false,
              lastStayRoom: session.lastStayRoom
            });
            resolve({ roomId: res.roomId, secret: aesSecret, linkSecret: fin.linkSecret });
            })().catch((e) => reject(new ConnectError('UNKNOWN', String(e))));
          } else {
            const code = res.code || res.error || '';
            roomCreateDiagEnd(createDiagRequestRef.current, 'failure', 'ROOM_CREATE_REJECTED', code);
            if (res.code === 'UNREACHABLE') reject(new ConnectError('UNREACHABLE', res.error));
            else if (/too many attempts|rate/i.test(code)) reject(new ConnectError('RATE_LIMITED'));
            else reject(new ConnectError('REJECTED', humanizeError(res.code, res.error || "Couldn't start a session."), res.code));
          }
        });
      } catch (e) {
        settled = true;
        clearTimeout(timer);
        reject(new ConnectError('UNKNOWN', String(e)));
      }
    });
  };

  // RequestId for the diag timeline, set by createSession before attempts.
  const createDiagRequestRef = { current: '' } as { current: string };

  const createSession = async (invitation = makeInvitation(), preview = false, preparedV2?: V2CreatePreparation): Promise<{ roomId: string; secret: string; linkSecret?: string }> => {
    abandonedRef.current = false;
    landingPreviewRef.current = preview;
    setIsLandingPreview(preview);
    const generation = ++creationGeneration.current;
    // Publish only the invitation, not membership. Effects must not resume a
    // room that hasn't been registered yet. Older servers may replace it.
    setSession(s => ({ ...s, pendingRoomId: invitation.roomId, secret: invitation.secret, createdAt: invitation.createdAt, isCreator: true }));
    const requestId = crypto.randomUUID();
    createDiagRequestRef.current = requestId;
    devLog('Create Session clicked — connecting to socket…');
    roomCreateDiagStart(requestId, 'socket');
    try {
      await ensureSocketConnected();
    } catch (e) {
      roomCreateDiagEnd(requestId, 'failure', 'CLIENT_INIT_FAILURE', String(e));
      if (generation === creationGeneration.current) setSession(s => ({ ...s, pendingRoomId: undefined, secret: null, createdAt: undefined, pairingSeed: undefined, credentialVersion: undefined, linkSecret: undefined }));
      throw e;
    }
    devLog('Socket connected — sending create request');

    // v2 enrolment on the Cloudflare transport only (docs/paul-room-v2.md:119).
    // Prepared ONCE before the retry loop: retries replay the identical payload.
    const v2prep = signalingTransportMode() === 'cloudflare' ? (preparedV2 ?? await prepareV2Create().catch(() => undefined)) : undefined;
    if (v2prep) setSession(s => ({ ...s, pairingSeed: v2prep.pairingSecret, credentialVersion: 2 }));

    const MAX_ATTEMPTS = 2;
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        if (generation !== creationGeneration.current) throw new ConnectError('UNKNOWN');
        const created = await createRoomOnce(attempt, invitation, generation, v2prep);
        roomCreateDiagEnd(requestId, 'success');
        devLog('Room created — navigating');
        return created;
      } catch (e) {
        lastError = e;
        if (generation !== creationGeneration.current) throw e;
        const code = describeConnectFailure(e);
        // One silent retry for transient shapes (timeout / unreachable).
        // Deterministic rejections (room rejected, rate limit, config) fail
        // immediately — retrying them just burns the user's time.
        const transient = code === 'TIMEOUT' || code === 'UNREACHABLE' || code === 'UNKNOWN';
        if (!transient || attempt === MAX_ATTEMPTS) break;
        diag('room.create_retry', true, `attempt ${attempt + 1} after ${code}`);
        try { await ensureSocketConnected(4000); } catch { break; }
      }
    }
    roomCreateDiagEnd(requestId, 'failure', 'CLIENT_INIT_FAILURE', String(lastError));
    if (generation === creationGeneration.current) setSession(s => ({ ...s, pendingRoomId: undefined, secret: null, createdAt: undefined, pairingSeed: undefined, credentialVersion: undefined, linkSecret: undefined }));
    throw lastError instanceof Error ? lastError : new ConnectError('UNKNOWN');
  };
  const joinWithCode = async (code: string, method: 'code' | 'qr' = 'code') => {
    if (landingPreviewRef.current) abandonSession();
    const generation = creationGeneration.current;
    productEvent('product.first_interaction');
    productEvent(method === 'qr' ? 'product.method_qr' : 'product.method_code');
    const requestId = crypto.randomUUID();
    roomCreateDiagStart(requestId, 'join');
    const pid = crypto.randomUUID();
    await ensureSocketConnected();
    // v2 enrolment identity: generated once per join flow so retries keep the same device keypair.
    const joinV2Prep = signalingTransportMode() === 'cloudflare' ? await prepareV2Join().catch(() => undefined) : undefined;
    const joinOnce = async (): Promise<{ success: boolean; error?: string; code?: string }> => {
    await ensureSocketConnected();
    return new Promise<{ success: boolean; error?: string; code?: string }>((resolve) => {
      let settled = false;
      const timeout = setTimeout(() => {
        settled = true;
        roomCreateDiagEnd(requestId, 'failure', 'SIGNALING_TIMEOUT', 'join timed out');
        try { (getSocket() as any).connect?.(); } catch { /* best effort */ }
        resolve({ success: false, error: "Couldn't reach ShareTexts.", code: 'TIMEOUT' });
      }, signalingTransportMode() === 'cloudflare' ? 140_000 : 12000); // discovery lifetime + the bounded room handshake
      getSocket().emit('join_with_code', { code, pid, ...(joinV2Prep?.payloadFields ?? {}) }, (res: { success: boolean; roomId?: string; secret?: string; credentialVersion?: number; contentSecret?: string; createdAt?: number; error?: string; code?: string; myParticipantId?: string; roster?: { participants?: unknown[]; seq?: number }; stayConnected?: boolean }) => {
        if (settled) return; settled = true;
        clearTimeout(timeout);
        if (generation !== creationGeneration.current) return resolve({ success: false });
        diag('room.join', !!res.success, res.success ? 'ok' : (res.code || res.error || 'unknown'));
        if (res.success) {
          void settleEnrolmentAck(res.roomId!, res, routeJoinAck(res.roomId!, res, joinV2Prep),
            fin => { roomCreateDiagEnd(requestId, 'success'); setupJoiner(res.roomId!, fin.aesSecret, res.createdAt, res.myParticipantId, res.roster as never, !!res.stayConnected, { pairingSeed: fin.pairingSeed, credentialVersion: fin.credentialVersion, linkSecret: fin.linkSecret, contentKeyPending: fin.contentKeyPending }); },
            "Couldn't reach ShareTexts. Check your internet and try again.",
          ).then(r => resolve({ ...res, ...r }));
          return;
        }
        roomCreateDiagEnd(requestId, 'failure', 'ROOM_CREATE_REJECTED', res.code);
        resolve({ ...res, code: roomJoinFailureCode(res.code, res.error), error: humanJoinError(res.code, humanizeError(res.code, res.error || "Couldn't reach ShareTexts. Check your internet and try again.")) });
      });
    });
  };
  // One silent retry when the failure looks like a transport problem.
  const MAX_JOIN_ATTEMPTS = 2;
  let lastJoin: { success: boolean; error?: string; code?: string } = { success: false };
  for (let attempt = 1; attempt <= MAX_JOIN_ATTEMPTS; attempt++) {
    try {
      // Retry registration once; repeated mistyped lookups only delay correction.
      lastJoin = await waitForInvitation(joinOnce, result => generation === creationGeneration.current && result.code === 'INVITATION_PENDING', 2);
    } catch (e) {
      const reason = describeConnectFailure(e);
      if ((reason === 'TIMEOUT' || reason === 'UNREACHABLE' || reason === 'UNKNOWN') && attempt < MAX_JOIN_ATTEMPTS) {
        diag('room.join_retry', true, `attempt ${attempt + 1} after ${reason}`);
        try { await ensureSocketConnected(6000); continue; } catch { lastJoin = { success: false, error: friendlyJoinCopy(e), code: reason }; break; }
      }
      lastJoin = { success: false, error: friendlyJoinCopy(e), code: reason };
      break;
    }
    if (lastJoin.success || !/Couldn't reach ShareTexts/.test(lastJoin.error || '')) break;
    if (attempt < MAX_JOIN_ATTEMPTS) {
      diag('room.join_retry', true, `attempt ${attempt + 1} after emit timeout`);
      try { await ensureSocketConnected(6000); } catch { break; }
    }
  }
  return lastJoin.code === 'INVITATION_PENDING' ? { ...lastJoin, code: 'INVALID_CODE' } : lastJoin;
};

  const joinResolvedRoom = async (roomId: string, secret: string | undefined, linkSecret?: string) => {
    if (landingPreviewRef.current) abandonSession();
    const generation = creationGeneration.current;
    productEvent('product.first_interaction');
    const linkV2Prep = signalingTransportMode() === 'cloudflare' ? await prepareV2Join().catch(() => undefined) : undefined;
    const linkPayload = { roomId, ...(secret ? { secret } : {}), ...(linkSecret ? { linkSecret } : {}), ...(linkV2Prep?.payloadFields ?? {}), pid: participantIdFor(roomId) };
    const linkOnce = () => new Promise<{ success: boolean; error?: string }>((resolve) => {
      let settled = false;
      const timeout = setTimeout(() => {
        settled = true;
        try { (getSocket() as any).connect?.(); } catch { /* best effort */ }
        resolve({ success: false, error: "Couldn't reach ShareTexts." });
      }, 12000);
      getSocket().emit('join_with_link', linkPayload, (res: { success: boolean; roomId?: string; secret?: string; credentialVersion?: number; contentSecret?: string; createdAt?: number; error?: string; code?: string; myParticipantId?: string; roster?: { participants?: unknown[]; seq?: number }; stayConnected?: boolean }) => {
        if (settled) return; settled = true;
        clearTimeout(timeout);
        if (generation !== creationGeneration.current) return resolve({ success: false });
        diag('room.join_link', !!res.success, res.success ? 'ok' : (res.code || res.error || 'unknown'));
        if (res.success) {
          void settleEnrolmentAck(res.roomId!, res, routeJoinAck(res.roomId!, res, linkV2Prep, linkSecret),
            fin => setupJoiner(res.roomId!, fin.aesSecret, res.createdAt, res.myParticipantId, res.roster as never, !!res.stayConnected, { pairingSeed: fin.pairingSeed, credentialVersion: fin.credentialVersion, linkSecret: fin.linkSecret, contentKeyPending: fin.contentKeyPending }),
            "Couldn't reach ShareTexts. Check your internet and try again.",
          ).then(r => resolve({ ...res, ...r }));
          return;
        }
        resolve({ ...res, error: humanJoinError(res.code, humanizeError(res.code, res.error || "Couldn't reach ShareTexts. Check your internet and try again.")) });
      });
    });
    // One silent retry for transport-shaped failures, same as code joins:
    // an /s/ link tap should never die to one slow handshake.
    let res = await linkOnce();
    if (!res.success && /Couldn't reach ShareTexts/.test(res.error || '')) {
      diag('room.join_link_retry', true, 'retrying after emit timeout');
      try { await ensureSocketConnected(6000); res = await linkOnce(); } catch { /* keep first result */ }
    }
    return res;
  };

  const joinWithLink = (roomId: string, secret: string | undefined, linkSecret?: string) => {
    productEvent('product.method_link');
    return joinResolvedRoom(roomId, secret, linkSecret);
  };

  /**
   * Join via a stable /s/<code> share link. The code is resolved to a roomId
   * on the active transport, then the normal link-join path seats this device
   * and tells the other peer to connect — same flow as any other join.
   */
  const joinWithShortCode = async (code: string, method: 'link' | 'qr' = 'link') => {
    if (landingPreviewRef.current) abandonSession();
    const generation = creationGeneration.current;
    productEvent(method === 'qr' ? 'product.method_qr' : 'product.method_link');
    await ensureSocketConnected();
    diag('link.join_sent', true);
    let res = await waitForInvitation(() => resolveShortCode(code, getSocket), result => generation === creationGeneration.current && 'reason' in result && result.reason === 'not_found');
    if (generation !== creationGeneration.current) return { success: false };
    // A phone that just woke up has no route yet. One retry turns "we could not
    // ask" into a room, instead of telling the person their link is dead when
    // it is fine — the sentence a slow mobile connection used to produce.
    if ('reason' in res && res.reason !== 'not_found' && res.reason !== 'config') {
      await new Promise((r) => setTimeout(r, 1200));
      diag('link.retry', true, res.reason);
      res = await resolveShortCode(code, getSocket);
    }
    if ('reason' in res) {
      diag('link.failed', false, res.reason);
      return {
        success: false,
        reason: res.reason,
        error:
          res.reason === 'not_found'
            ? "This link isn't active anymore. Ask for a fresh code."
            : "Couldn't reach the room.",
      };
    }
    if (generation !== creationGeneration.current) return { success: false };
    diag('link.resolved', true);
    // v2: the ticket travels in the URL fragment only (paul-room-v2.md:41).
    // No fragment = incomplete link; never ask the server for the secret.
    let linkSecret: string | undefined;
    if (!res.secret) {
      linkSecret = fragmentLinkSecret();
      if (!linkSecret) {
        diag('link.failed', false, 'v2_missing_fragment');
        return { success: false, reason: 'not_found' as const, error: "This link is incomplete. Ask for the full link again — the part after # is missing." };
      }
    }
    const joined = await joinResolvedRoom(res.roomId, res.secret, linkSecret);
    diag('link.joined', !!joined.success, joined.success ? 'ok' : 'refused');
    return joined.success ? joined : { ...joined, reason: 'not_found' as const };
  };

  const activatePendingKey = (rid: string, realSecret: string, cAt: number | undefined, stay: boolean) => {
    if (sessionRef.current.roomId !== rid) return;
    pcmRef.current?.destroy();
    pcmRef.current = new PeerConnectionManager(rid, realSecret, id => roomRoster.canConnect(id));
    setPcm(pcmRef.current);
    saveStoredSession({ roomId: rid, secret: realSecret, isCreator: false, createdAt: cAt, stayConnected: stay, messages: sessionRef.current.messages });
    sessionRef.current = { ...sessionRef.current, roomId: rid, secret: realSecret, contentKeyPending: false };
    setSession(s => s.roomId === rid ? { ...s, secret: realSecret, contentKeyPending: false } : s);
    if (peerManagerRef.current) peerManagerRef.current.destroy();
    const live = roomRoster.otherEntries().filter(e => e.link !== 'offline');
    if (live.length > 1) { void (async () => { for (const e of live) { roomRoster.setLink(e.id, 'connecting'); const pm = await ensureLinkFor(e.id).catch(() => null); if (!pm) roomRoster.setLink(e.id, 'none'); } })(); }
    else { const gen = ++pmGenerationRef.current; const peerId = live[0]?.id; void createPeerManager(rid, realSecret, !!peerId).then(pm => { if (gen !== pmGenerationRef.current) { pm.destroy(); return; } peerManagerRef.current = pm; setupPeerManager(pm); if (peerId) pm.initiateConnection(peerId); }); }
  };

  const setupJoiner = (roomId: string, secret: string, createdAt?: number, myPid?: string, roster?: { participants?: unknown[]; seq?: number } | null, joinStayConnected = false, credRoute?: { pairingSeed: string | null; credentialVersion: 1 | 2; linkSecret?: string; contentKeyPending?: boolean }) => {
    abandonedRef.current = false;
    // Rejoining the SAME room (device dropped, re-entered the code): keep
    // this device's own history. Stored messages are reloaded below, and
    // partner files we no longer hold are re-requested on channel open.
    const isRejoin = session.roomId === roomId && session.messages.length > 0;
    const keptMessages = isRejoin ? session.messages : [];
    // Stable participant id: prefer the server's echo (authoritative), fall
    // back to the locally minted room-scoped id. Either way a refresh will
    // reclaim the SAME roster seat.
    selfPidRef.current = myPid || participantIdFor(roomId);
    saveParticipantId(roomId, selfPidRef.current);
    setRecipients([]); // a fresh seat starts unaddressed
    roomRoster.reset(selfPidRef.current);
    if (roster && Array.isArray(roster.participants)) {
      roomRoster.applySnapshot(roster as never);
      // Phase B: a keyed member re-entering through the join path owes the
      // already-present joiners their wraps — the scan no-ops for keyless
      // devices and v1 rooms, so it is unconditional.
      void import('./session/contentKeyBrokerage').then(m => m.onPeerJoinedBrokerage(roomId, { roster }, selfPidRef.current, (ev, pl) => getSocket()?.emit(ev, pl))).catch(() => {});
    }
    pcmRef.current?.destroy();
    setStaleRoom(null); // joining something new answers the offer
    connMachine.to('PAIRING');
    if (credRoute?.contentKeyPending && !secret) {
      saveStoredSession({ roomId, secret: '', isCreator: false, createdAt, stayConnected: joinStayConnected, messages: keptMessages });
      setSession({ roomId, secret: '', pairingSeed: null, credentialVersion: 2, contentKeyPending: true, linkSecret: credRoute.linkSecret, createdAt, isCreator: false, partnerConnected: false, partnerConnecting: false, connectionType: 'waiting', messages: keptMessages, closedReason: null, deviceName: session.deviceName, partnerName: null, stayConnected: joinStayConnected, lastStayRoom: session.lastStayRoom });
      startSeatKeepalive();
      if (peerManagerRef.current) peerManagerRef.current.destroy();
      void import('./session/contentKeyBrokerage').then(m => { const unsub = m.onContentKeyReady(roomId, realSecret => { unsub(); activatePendingKey(roomId, realSecret, createdAt, joinStayConnected); }); }).catch(() => {});
      return;
    }
    pcmRef.current = new PeerConnectionManager(roomId, secret, id => roomRoster.canConnect(id));
    setPcm(pcmRef.current); // fan-out legs route through per-recipient links
    saveStoredSession({ roomId, secret, isCreator: false, createdAt, stayConnected: joinStayConnected, messages: keptMessages.length ? keptMessages : sanitizeStoredMessages(loadStoredSession()?.messages) });
    setSession({ roomId, secret, pairingSeed: credRoute ? credRoute.pairingSeed : secret, credentialVersion: credRoute ? credRoute.credentialVersion : 1, contentKeyPending: false, linkSecret: credRoute?.linkSecret, createdAt, isCreator: false, partnerConnected: false, partnerConnecting: false, connectionType: 'waiting', messages: keptMessages, closedReason: null, deviceName: session.deviceName, partnerName: null, stayConnected: joinStayConnected, lastStayRoom: session.lastStayRoom });
    startSeatKeepalive();
    if (peerManagerRef.current) peerManagerRef.current.destroy();
    const liveOthers = roomRoster.otherEntries().filter(e => e.link !== 'offline');
    if (liveOthers.length > 1) {
      // Multi-device join: pre-warm an ANSWERING link to every live member —
      // no classic peer (it would squat the router's unbound slot). sessionRef
      // is refreshed FIRST: ensureLinkFor reads it and React has not re-rendered.
      sessionRef.current = { ...sessionRef.current, roomId, secret };
      void (async () => {
        for (const entry of liveOthers) {
          roomRoster.setLink(entry.id, 'connecting');
          const pm = await ensureLinkFor(entry.id).catch(() => null);
          if (!pm) roomRoster.setLink(entry.id, 'none');
        }
      })();
    } else {
      const gen = ++pmGenerationRef.current;
      void createPeerManager(roomId, secret, false).then(pm => {
        if (gen !== pmGenerationRef.current) { pm.destroy(); return; } // superseded
        peerManagerRef.current = pm;
        setupPeerManager(pm);
      });
    }
  };

  // Link rotation (slice 6): executeLinkRotation owns the ceremony; this gates and mirrors.
  const rotateLink = async (): Promise<{ success: boolean; error?: string }> => {
    const roomId = session.roomId;
    if (!roomId || !session.isCreator || session.credentialVersion !== 2) return { success: false, error: 'unavailable' };
    const res = await executeLinkRotation(roomId, payload => rotateLinkRPC(roomId, payload, getSocket)).catch(() => null);
    if (!res?.success) return { success: false, error: 'refused' };
    setSession(s => (s.roomId === roomId ? { ...s, linkSecret: res.linkSecret } : s));
    return { success: true };
  };

  const setDeviceName = (name: string) => {
    // Write-then-read: sendHello re-reads localStorage at send time, so the
    // stored value is the single source of truth for what the peer sees.
    // Verify the write actually landed — a swallowed failure used to mean
    // this device displayed the new name while announcing the stale one.
    let persisted = false;
    try {
      localStorage.setItem(DEVICE_NAME_KEY, name);
      persisted = localStorage.getItem(DEVICE_NAME_KEY) === name;
    } catch { /* storage unavailable — the in-memory override below keeps hellos consistent */ }
    if (!persisted) {
      diag('name.persist_failed', false, 'device name write did not stick');
      logError('Could not persist the device name — it will not survive a refresh');
    }
    // When storage is unwritable the override keeps the announced name
    // identical to what this device's UI shows; when it is writable the
    // override stays clear and storage remains the one source.
    setDeviceNameOverride(persisted ? null : name);
    // Every rename passes through here, so this is the one place a name
    // becomes DELIBERATE: the auto-disambiguation witness is dropped, and
    // the collision handler will never adjust this name again. The auto
    // path itself re-marks immediately after calling us.
    clearDeviceNameAuto();
    setSession(s => ({ ...s, deviceName: name }));
    // Re-announce the new name so the peer's label ("who am I talking to")
    // updates live. sendHello reads localStorage, so the rename lands in the
    // same packet. Best-effort: if we're disconnected the relay drops it and
    // the next connect announces anyway.
    const links = new Set([peerManagerRef.current, ...(pcmRef.current?.linked().map(id => pcmRef.current?.get(id)) ?? [])]);
    for (const peer of links) void peer?.sendHello().catch(() => { /* best-effort */ });
  };

  // Ask the server to put us back in the room and make the other peer
  // re-offer a fresh WebRTC connection. Keeps messages and room state.
  const requestReconnect = async () => {
    const { roomId, secret } = session;
    if (!roomId || !secret) return;
    try {
      await ensureSocketConnected();
    } catch {
      // The reconnect never even started: without the signaling socket no
      // offer can be exchanged and no relay frame can move. Returning
      // silently read as a dead button — surface the failure through the
      // SAME states the confirmed-failure paths below use: per-link
      // 'failed' rows in a multi-device room, the disconnected banner in
      // the classic one. The banner flip is gated on the channel actually
      // being broken: a pull-to-refresh over a healthy link is a no-op,
      // not an outage, and must not cry wolf.
      diag('room.reconnect_failed', false, 'signaling socket unreachable');
      setRepairActive(false);
      const failedSelected = activeDeviceRef.current;
      if (failedSelected || roomRoster.size > 2) {
        const failedTargets = failedSelected ? [failedSelected] : roomRoster.otherEntries().filter(peer => peer.link !== 'connected').map(peer => peer.id);
        for (const id of failedTargets) {
          // A link already open lost nothing — the socket failure strands
          // only the ones still waiting for a (re)connect.
          if (roomRoster.linkState(id) !== 'connected') roomRoster.setLink(id, 'failed');
        }
      } else if (!classicChannelHealthy()) {
        setSession(s => ({ ...s, connectionType: 'disconnected', partnerConnected: false }));
      }
      return;
    }
    setRepairActive(true);
    const selected = activeDeviceRef.current;
    if (selected || roomRoster.size > 2) {
      await new Promise<void>((resolve) => {
        void buildResumePayload(roomId, secret, participantIdFor(roomId), { reconnect: true }).then(payload => getSocket().emit('resume_room', payload, () => resolve()));
      });
      const targets = selected ? [selected] : roomRoster.otherEntries().filter(peer => peer.link !== 'connected').map(peer => peer.id);
      await Promise.all(targets.map(async id => {
        try {
          await ensureLinkFor(id);
          const pm = pcmRef.current?.retryLink(id);
          roomRoster.setLink(id, pm?.isReady() ? 'connected' : 'connecting');
        } catch { roomRoster.setLink(id, 'failed'); }
      }));
      return;
    }
    if (peerManagerRef.current) peerManagerRef.current.destroy();
    const gen = ++pmGenerationRef.current;
    const pm = await createPeerManager(roomId, secret, false);
    if (gen !== pmGenerationRef.current) { pm.destroy(); return; }
    peerManagerRef.current = pm;
    setupPeerManager(pm);
    setSession(s => ({ ...s, connectionType: 'connecting' }));
    await new Promise<void>((resolve) => {
      void buildResumePayload(roomId, secret, participantIdFor(roomId), { reconnect: true }).then(payload => getSocket().emit('resume_room', payload, () => resolve()));
    });
  };
  requestReconnectRef.current = requestReconnect;

  // ---- Seat keepalive -------------------------------------------------------
  // "Persistent while the tab is open" needs an active heartbeat, not hope.
  // Browsers silently suspend background tabs: timers clamp past a minute,
  // socket.io's ping timeout (65s of silence) can quietly reap the seat, and
  // the WebRTC channel dies with the DTLS association — all while the tab
  // still LOOKS open to the user. On return, nothing re-seats until the user
  // acts. This is the root cause of "sometimes it just stops working".
  //
  // Two mechanisms, both cheap and idempotent:
  //   · a 90s visible-only cadence that quietly re- seats via resume_room
  //     (the server no-ops when we still hold the seat, so the cost when
  //     everything is healthy is one tiny ack), and
  //   · a visibility guard that runs the same re-seat the instant the tab
  //     becomes visible again — rebuilding the peer ONLY when the WebRTC
  //     channel is actually dead, so a healthy room is never churned.
  const SEAT_KEEPALIVE_MS = 90_000;
  const seatKeepaliveRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopSeatKeepalive = useCallback(() => {
    if (seatKeepaliveRef.current) { clearInterval(seatKeepaliveRef.current); seatKeepaliveRef.current = null; }
  }, []);
  /** Multi-device links recover per recipient on demand, not via a classic link. */
  const classicChannelHealthy = (): boolean => {
    if (roomRoster.size !== 2) return true;
    const pc = peerManagerRef.current?.getPeerConnection?.() ?? null;
    if (!pc) return peerManagerRef.current != null && sessionRef.current.connectionType === 'relay';
    const st = (pc as RTCPeerConnection).connectionState;
    return st === 'connected' || st === 'connecting';
  };
  const reseatQuietly = useCallback(async (why: string): Promise<void> => {
    const s = sessionRef.current;
    if (!s.roomId || !s.secret) return;
    try {
      await ensureSocketConnected(8000);
    } catch { return; }
    const hasLivePeer = roomRoster.otherEntries().some(e => e.link !== 'offline');
    if (!classicChannelHealthy() && (why === 'online' || sessionRef.current.connectionType !== 'disconnected' || hasLivePeer)) {
      await requestReconnectRef.current();
      return;
    }
    const res = await new Promise<{ success: boolean; error?: string; roster?: { participants?: unknown[] } }>((resolve) => {
      const sock = getSocket();
      const timer = setTimeout(() => resolve({ success: false, error: 'timeout' }), 10_000);
      void buildResumePayload(s.roomId, s.secret, participantIdFor(s.roomId)).then(payload => sock.emit('resume_room', payload, (r: { success: boolean; error?: string; roster?: { participants?: unknown[] } }) => { clearTimeout(timer); resolve(r); }));
    });
    if (!res.success) return;
    if (res.roster && Array.isArray(res.roster.participants)) {
      void import('./session/contentKeyBrokerage').then(m => m.onPeerJoinedBrokerage(s.roomId!, { roster: res.roster }, selfPidRef.current, (ev, pl) => getSocket()?.emit(ev, pl))).catch(() => {});
    }
    diag('seat.reseat', true, why);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // v2 enrolment facts survive reload in the credential vault, not session
  // state — this effect restores them once so reseated rooms tell the truth.
  // The transport-level socket reconnect path re-seats confirmed rooms by
  // replaying the room secret — impossible for v2 rooms, whose proofs are
  // single-use. This hook lets the transport ask the enrolment layer for a
  // fresh proof payload instead. v1 rooms answer null: their lastSecret
  // path already works and must not be disturbed.
  useEffect(() => {
    const sock = getSocket() as unknown as { resumePayloadProvider?: ((roomId: string) => Promise<Record<string, unknown> | null>) | null };
    sock.resumePayloadProvider = async (roomId) => {
      if (!(await hasV2Credentials(roomId).catch(() => false))) return null;
      return buildResumePayload(roomId, null, participantIdFor(roomId), { reconnect: true }).catch(() => null);
    };
    return () => { if (sock.resumePayloadProvider) sock.resumePayloadProvider = null; };
  }, []);

  const enrolmentHydratedRef = useRef<string | null>(null);
  useEffect(() => {
    const roomId = session.roomId;
    if (!roomId || session.credentialVersion !== undefined || enrolmentHydratedRef.current === roomId) return;
    enrolmentHydratedRef.current = roomId;
    void loadRoomCredentialsV2(roomId).then(creds => {
      if (!creds || creds.credentialVersion !== 2) return;
      setSession(s => s.roomId === roomId ? { ...s, credentialVersion: 2, pairingSeed: creds.pairingSecret ?? null, linkSecret: creds.linkSecret } : s);
    });
  }, [session.roomId, session.credentialVersion]);

  const startSeatKeepalive = useCallback(() => {
    stopSeatKeepalive();
    seatKeepaliveRef.current = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void reseatQuietly('keepalive');
    }, SEAT_KEEPALIVE_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Re-seat on tab return — the complement of the cadence (covers the
  // suspend-kill that happens BETWEEN beats).
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      if (!sessionRef.current.roomId) return;
      void reseatQuietly('visibility');
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Recover immediately when the device regains connectivity or switches routes.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      if (!sessionRef.current.roomId) return;
      void reseatQuietly('online');
      flushPendingOutbox();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushPendingOutbox]);
  // Goodbye on real departure: pagehide fires for tab closes AND navigations
  // (unlike beforeunload) and does not block teardown. Backgrounding a tab is
  // NOT a goodbye — visibilitychange handles recovery for that case above.
  useEffect(() => {
    const onLeave = () => { peerManagerRef.current?.notifyLeaving(); };
    window.addEventListener('pagehide', onLeave);
    return () => window.removeEventListener('pagehide', onLeave);
  }, []);
  useEffect(() => stopSeatKeepalive, [stopSeatKeepalive]);

  /**
   * Re-anchor the pairing-code window to now, so the countdown restarts at
   * 40s with a freshly-made code. Only meaningful for the creator on the
   * connect screen; the previous code stays valid for one more window, so a
   * joiner mid-typing still connects. Failures are silent (best-effort).
   */
  const refreshCode = async () => {
    const { roomId, secret } = session;
    if (!roomId || !secret) return;
    try {
      await ensureSocketConnected(8000);
    } catch {
      return;
    }
    // v2 rooms: refresh is a membership act — the worker requires the
    // creator's signed proof, never a secret (worker/room.ts:1465). No
    // keypair → no proof → the refresh honestly no-ops.
    const v2proof = await mintV2Proof(roomId, 'refresh_code').catch(() => null);
    const res = await refreshCodeRPC(roomId, secret, getSocket, v2proof ? { ...v2proof, roomId } : undefined);
    diag('room.code_refresh', !!res.success, res.success ? 'ok' : 'no-op');
    if (res.success && typeof res.createdAt === 'number') {
      setSession(s => ({ ...s, createdAt: res.createdAt }));
    }
  };

  // One leave-vs-close decision for EVERY exit path: leaving never destroys
  // a Stay Connected room — the credential stays, the rejoin card waits on
  // the landing. Ending for everyone: stay off first, then leave.
  const emitRoomExit = (roomId: string) => {
    if (sessionRef.current.stayConnected) getSocket().emit('leave_room', { roomId });
    else getSocket().emit('close_room', { roomId });
  };

  const closeSession = () => {
    // Say goodbye over the still-open channel: the peer sees the truth now,
    // not a 60s "maybe they're back" window.
    peerManagerRef.current?.notifyLeaving();
    if (session.roomId) emitRoomExit(session.roomId);
    // A deliberate leave must not become a zero-tap zombie re-pair: the
    // auto-connect lane reads this stamp and stays silent for a few minutes.
    try { localStorage.setItem('sharetext.lastDeliberateLeave', String(Date.now())); } catch { /* private mode */ }
    resetSession(sessionRef.current.stayConnected ? 'stay_leave' : 'manual_close');
  };

  const leaveView = () => {
    resetSession();
  };

  /** Leave the pairing screen for the landing page: close the room server-
   *  side (no stranded joiner) and drop the local session silently. */
  const abandonSession = () => {
    // Set abandoned BEFORE close_room: the server echoes room_closed back
    // to this socket; suppress it so the user lands on the landing page.
    abandonedRef.current = true;
    resetRoomsBumpLatch(); // a fresh pairing may count again on this page
    const roomId = sessionRef.current.roomId || sessionRef.current.pendingRoomId;
    // A waiting room still closes (a stranded joiner must not wait forever);
    // a Stay Connected room only ever gets a leave, via the same primitive.
    if (roomId) emitRoomExit(roomId);
    resetSession();
  };

  const resetSession = (reason?: string, opts?: { involuntary?: boolean }) => {
    getSocket().cancelPendingJoin?.();
    landingPreviewRef.current = false;
    setIsLandingPreview(false);
    creationGeneration.current++;
    // Room-owned waiting shares must not survive Disconnect/room closure —
    // with one exception. A deliberate exit wipes everything (the privacy
    // promise). A room that dies UNDERNEATH the user — expired, evicted,
    // hung up by the other device — is not the user choosing to lose what
    // they typed: the dead room's draft is handed to the next room's
    // composer through the same intent machinery the share-target uses, so
    // "the room ended" never means "your message is gone".
    const involuntaryDeath = opts?.involuntary === true;
    const deadRoomId = sessionRef.current.roomId;
    // v2 credential lifetime is tied to the stay record exactly: a Stay
    // Connected room keeps its enrolment so re-entry can prove membership;
    // every other teardown drops the vault entry with the room — same death
    // semantics as the v1 stored secret, same privacy promise.
    if (deadRoomId && loadLastStayRoom()?.roomId !== deadRoomId) void dropV2Enrolment(deadRoomId);
    if (involuntaryDeath && deadRoomId) {
      void import('./draftStore').then(({ loadDraft, clearRoomDrafts }) =>
        loadDraft(deadRoomId).then(draft => {
          const files = (draft?.attachments ?? []).map(a => a.file).filter((f): f is File => !!f);
          const text = draft?.text ?? '';
          if (text || files.length) {
            stageComposerIntent({ text, files });
            window.dispatchEvent(new CustomEvent('sharetexts:draft-preserved'));
            // A fast user may already sit in the next room — its composer
            // listens for exactly this intake signal.
            window.dispatchEvent(new CustomEvent('sharetext:composer-intent'));
          }
        }).finally(() => clearRoomDrafts(deadRoomId).catch(() => {}))
      ).catch(() => {});
      // The generation handoff below would invalidate the staging that just
      // started — skip the foreground wipe for the involuntary path only.
      discardComposerIntent(null, false);
    } else {
      discardComposerIntent(sessionRef.current.roomId, isActive());
    }
    // 1. Mark abandoned (must happen before room_closed echo can fire)
    if (reason) abandonedRef.current = false;
    resetRoomsBumpLatch(); // room gone — a new pairing may bump again
    // 2. Destroy WebRTC connection. The lifecycle callbacks are detached
    // BEFORE destroy(): closing the channel/PC fires the manager's own
    // disconnect path, which would otherwise run the fresh session's
    // machine back into RECONNECTING on a room that no longer exists
    // (observed as an IDLE → RECONNECTING rejection in the diag log).
    if (peerManagerRef.current) {
      try {
        peerManagerRef.current.onDisconnect = null;
        peerManagerRef.current.onDisconnectImmediate = null;
        peerManagerRef.current.destroy();
      } catch { /* noop — idempotent */ }
      peerManagerRef.current = null;
    }
    // 3. Clear in-flight state (owned by the message engine)
    pcmRef.current?.destroy();
    pcmRef.current = null;
    setPcm(null);
    roomRoster.reset(null);
    selfPidRef.current = null;
    clearRuntimeState();
    // 4. Clear transfer state and revoke object URLs
    for (const message of messagesRef.current) {
      if (!message.attachment) continue;
      clearTransferState(message.attachment.id);
      for (const transferId of Object.values(message.attachment.transferIds ?? {})) {
        if (typeof transferId === 'string') clearTransferState(transferId);
      }
    }
    for (const m of messagesRef.current) {
      if (m.attachment?.url) {
        try { revokeTrackedObjectUrl(m.attachment.url); } catch { /* noop */ }
      }
    }
    // 5. Clear localStorage FIRST — this prevents auto-resume on next load.
    // lastStayRoom is deliberately KEPT: a Stay Connected promise outlives a
    // casual disconnect so the landing page can offer re-entry. It is only
    // cleared by closeSession (explicit close) or the re-entry itself.
    saveStoredSession(null);
    stopSeatKeepalive();
    setRecipients([]); // session over — the recipient selection is ephemeral
    // A pending disconnect-calm timer is part of the DEAD session: if it
    // fired after the reset it would flip the fresh session's state (the
    // IDLE → RECONNECTING rejection in the logs). Cancel it here where
    // every teardown path converges.
    if (disconnectCalmTimerRef.current) { clearTimeout(disconnectCalmTimerRef.current); disconnectCalmTimerRef.current = null; }
    setRepairActive(false);
    // 6. Clear the URL bar (remove /s/<code> or ?join= params)
    try {
      if (isActive() && window.location.pathname !== '/' && window.location.pathname !== '/docs') {
        window.history.replaceState({}, document.title, '/');
      }
    } catch { /* noop */ }
    // 7. Update React state — landing renders immediately. Re-read the
    // last-stay credential from localStorage: the persist effect wrote it
    // WHILE seated, but React state only learns at page mount — keeping the
    // stale value here hid the rejoin card until a reload ("rejoin works
    // sometimes").
    setSession(s => ({
      roomId: null,
      secret: null,
      createdAt: undefined,
      isCreator: false,
      partnerConnected: false,
      partnerConnecting: false,
      connectionType: 'disconnected',
      messages: [],
      closedReason: reason,
      deviceName: s.deviceName,
      partnerName: null,
      stayConnected: false,
      lastStayRoom: loadLastStayRoom()
    }));
    // The session lifecycle is over — the machine starts clean too. Without
    // this, a room that ended while RECONNECTING (peer gone → room closed)
    // left the machine wedged there: every later derivation to IDLE or
    // DISCOVERING was rejected as illegal, and the diagnostics panel kept
    // reporting a reconnect that could never happen.
    connMachine.reset();
  };

  /**
   * Re-enter the last Stay Connected room from the landing page button.
   * Resumes with the stored secret (server validates), keeps this device's
   * local history, and re-establishes WebRTC exactly like requestReconnect.
   */
  const rejoinStayRoom = async (): Promise<'ok' | 'gone' | 'unreachable'> => {
    if (landingPreviewRef.current) abandonSession();
    const stay = session.lastStayRoom || loadLastStayRoom();
    if (!stay) return 'gone';
    try {
      await ensureSocketConnected();
    } catch {
      return 'unreachable';
    }
    const res = await new Promise<{ success: boolean; error?: string; createdAt?: number; stayConnected?: boolean; roster?: { participants?: unknown[] } }>((resolve) => {
      const socket = getSocket();
      const timer = setTimeout(() => resolve({ success: false, error: 'timeout' }), 12000);
      void buildResumePayload(stay.roomId, stay.secret, participantIdFor(stay.roomId)).then(payload => socket.emit('resume_room', payload, (r: { success: boolean; error?: string; createdAt?: number; stayConnected?: boolean; roster?: { participants?: unknown[] } }) => {
        clearTimeout(timer);
        resolve(r);
      }));
    });
    diag('stay.rejoin', !!res.success, res.success ? 'ok' : (res.error || 'fail'));
    if (!res.success) {
      // Only a definitive "room gone / bad secret" clears the re-entry card;
      // a timeout or unreachable network is transient — the card must survive
      // so the user can retry from a better connection.
      if (/not.?found|expired|invalid|denied|secret|gone|closed/i.test(res.error || '')) {
        deadRoomsRef.current.add(stay.roomId);
        saveLastStayRoom(null);
        setSession(s => ({ ...s, lastStayRoom: null }));
        return 'gone';
      }
      return 'unreachable';
    }
    // History snapshot: the last-stay record keeps its own sanitized copy of
    // the room's messages (mirrored live by the persist effect), because the
    // main stored session was cleared when the device disconnected.
    const history = sanitizeStoredMessages(loadLastStayRoom()?.messages || []);
    const stayConnected = !!res.stayConnected;
    saveStoredSession({
      roomId: stay.roomId,
      secret: stay.secret,
      isCreator: false,
      createdAt: res.createdAt,
      stayConnected,
      partnerName: stay.partnerName ?? null,
      messages: history
    });
    setStaleRoom(null); // the stay rejoin IS the answer
    if (peerManagerRef.current) peerManagerRef.current.destroy();
    if (res.roster?.participants) void import('./session/contentKeyBrokerage').then(m => m.onPeerJoinedBrokerage(stay.roomId, { roster: res.roster }, participantIdFor(stay.roomId), (ev, pl) => getSocket()?.emit(ev, pl))).catch(() => {});
    startSeatKeepalive();
    const gen = ++pmGenerationRef.current;
    void createPeerManager(stay.roomId, stay.secret, false).then(pm => {
      if (gen !== pmGenerationRef.current) { pm.destroy(); return; } // superseded
      peerManagerRef.current = pm;
      setupPeerManager(pm);
    });
    setSession(s => ({
      ...s,
      roomId: stay.roomId,
      secret: stay.secret,
      createdAt: res.createdAt,
      partnerConnected: false,
      partnerConnecting: false,
      partnerName: stay.partnerName ?? null,
      connectionType: 'connecting',
      closedReason: null,
      messages: history,
      stayConnected
    }));
    return 'ok';
  };

  /** Toggle the room-wide Stay Connected promise. There is deliberately no
   *  optimistic local truth here: the switch changes only after the server
   *  acknowledges (or echoes) the new state, so closing the tab in the same
   *  instant cannot persist a promise the service never accepted. */
  const stayRequestGenRef = useRef(0);
  const setStayConnected = async (enabled: boolean): Promise<boolean> => {
    const roomId = sessionRef.current.roomId;
    if (!roomId) return false;
    const request = ++stayRequestGenRef.current;
    const res = await new Promise<{ success?: boolean; enabled?: boolean; error?: string }>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const finish = (value: { success?: boolean; enabled?: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      timer = setTimeout(() => finish({ success: false, error: 'timeout' }), 6000);
      try {
        getSocket().emit(enabled ? 'stay_connected_enable' : 'stay_connected_disable', { roomId }, finish);
      } catch {
        finish({ success: false, error: 'emit failed' });
      }
    });
    // A newer flip or a room teardown owns the control now. The server echo
    // still carries the real state; this stale acknowledgement must not paint
    // over it.
    if (request !== stayRequestGenRef.current || sessionRef.current.roomId !== roomId) return false;
    diag('stay.toggle', !!res.success, res.success ? (enabled ? 'enabled' : 'disabled') : (res.error || 'rejected'));
    if (!res.success) return false;
    const confirmed = typeof res.enabled === 'boolean' ? res.enabled : enabled;
    setSession(s => s.roomId === roomId ? { ...s, stayConnected: confirmed } : s);
    return true;
  };

  // ---- Multi-recipient selection + send ------------------------------------
  const toggleRecipient = useCallback((participantId: string) => {
    if (!participantId || participantId === selfPidRef.current) return;
    setRecipients(prev => prev.includes(participantId)
      ? prev.filter(id => id !== participantId)
      : [...prev, participantId]);
    // Selecting a device is intent to talk to it — warm the link (bounded,
    // no mesh: one link per selection, only for chosen devices).
    void ensureLinkFor(participantId).catch(() => { /* picker shows the honest link state */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectAllRecipients = useCallback(() => {
    const all = roomRoster.otherEntries().filter(e => e.link !== 'offline').map(e => e.id);
    setRecipients(all);
    for (const id of all) {
      void ensureLinkFor(id).catch(() => { /* per-link failure stays per-link */ });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearRecipients = useCallback(() => setRecipients([]), []);

  const selectDeviceTab = (participantId: string | null) => {
    messageEngine.sendTyping('stop');
    activeDeviceRef.current = participantId;
    setActiveDeviceId(participantId);
    const next = participantId ? [participantId] : [];
    recipientsRef.current = next;
    setRecipients(next);
    if (participantId) void ensureLinkFor(participantId);
  };
  useEffect(() => {
    activeDeviceRef.current = null;
    setActiveDeviceId(null);
    setReadMessageIds(new Set(sessionRef.current.messages.map(message => message.id)));
    recipientsRef.current = [];
    setRecipients([]);
  }, [session.roomId]);

  const ensureLinkRef = useRef<(participantId: string) => Promise<boolean>>(async () => false);
  const ensureLaneRef = useRef<(participantId: string) => Promise<boolean>>(async () => false);
  const ensureLink = useCallback((participantId: string): Promise<boolean> => {
    return ensureLinkFor(participantId).then(pm => {
      if (!pm) return false;
      return pm.ensureOpen().catch(() => false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  ensureLinkRef.current = ensureLink;
  // The mailbox lane: the same per-recipient link minus the offer cycle.
  ensureLaneRef.current = (participantId: string) => ensureLinkFor(participantId).then(pm => !!pm);

  // Stay Connected mailbox lanes — lazy: they must not cost first-load bytes.
  const ensureLaneStable = useCallback((pid: string) => ensureLaneRef.current(pid), []);
  useEffect(() => {
    if (session.stayConnected !== true) return;
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void import('./session/useStayMailbox').then(m => {
      if (cancelled) return;
      dispose = m.startMailboxSweep({ roomRoster, sessionRef, ensureLane: ensureLaneStable });
      m.applyStayLaneKeep(pcmRef, true);
    });
    return () => { cancelled = true; dispose?.(); if (pcmRef.current) pcmRef.current.keepOfflineLanes = false; };
  }, [session.stayConnected, session.roomId, roomRoster, ensureLaneStable, pcmRef]);

  // Mirror roster + recipients into the session snapshot the UI reads.
  useEffect(() => {
    setSession(s => ({ ...s, peers, recipients }));
  }, [peers, recipients]);

  // ONE canonical projection for room chrome. The inputs remain heterogeneous
  // because the facts are heterogeneous (membership ≠ socket ≠ data channel ≠
  // durable outbox), but no component is allowed to re-interpret them locally.
  const connectionSignals = useMemo(() => ({
    roomSeated: Boolean(session.roomId && session.secret),
    peers,
    legacyConnected: session.partnerConnected,
    legacyConnecting: session.partnerConnecting,
    legacyType: session.connectionType,
    peerEverJoined: session.peerEverJoined === true,
    linkEverConnected: session.linkEverConnected === true || peers.some(peer => !peer.isSelf && peer.everConnected),
    signalingConnected: roomSignalingReady,
    deviceOnline,
    repairActive,
    queueDepth: countQueuedOutgoing(session.messages),
  }), [session.roomId, session.secret, session.partnerConnected, session.partnerConnecting, session.connectionType, session.peerEverJoined, session.linkEverConnected, session.messages, peers, roomSignalingReady, deviceOnline, repairActive]);
  connectionSignalsRef.current = connectionSignals;
  const roomConnection = useMemo(() => deriveRoomConnection(connectionSignals), [connectionSignals]);
  roomConnectionRef.current = roomConnection;
  useEffect(() => {
    const states = roomConnectionStatesRef.current;
    if (states[states.length - 1] === roomConnection.state) return;
    states.push(roomConnection.state);
    if (states.length > 40) states.splice(0, states.length - 40);
  }, [roomConnection.state]);
  const connectionForTargets = useCallback((targetIds?: readonly string[]) => deriveRoomConnection({
    ...connectionSignals,
    targetIds,
    queueDepth: countQueuedOutgoing(sessionRef.current.messages, targetIds),
  }), [connectionSignals]);

  return (
    <SessionContext.Provider value={{ session: { ...session, peers, recipients }, roomConnection, connectionForTargets, transferActivity: activityRoom.current === session.roomId ? transferActivity : [], dismissTransferActivity, isRestoringSession, staleRoom, resumeStaleRoom, discardStaleRoom, createSession, isLandingPreview, promoteLandingPreview, joinWithCode, joinWithLink, joinWithShortCode, sendMessage, updateMessageAttachment, retryTransfer, retryText, cancelTransfer, pauseTransfer, resumeTransferById, setDeviceName, transferSpeedFor, requestReconnect, flushPendingOutbox, refreshCode, rotateLink, closeSession, leaveView, abandonSession, setStayConnected, registerRoomViewer, claimSeen, rejoinStayRoom, peers, selfParticipantId: selfPidRef.current, recipients, activeDeviceId, readMessageIds, markDeviceMessagesRead, selectDeviceTab, toggleRecipient, selectAllRecipients, clearRecipients, ensureLink, retryRecipient, cancelRecipient, reactToMessage, editMessage, deleteLocalMessage, sendTyping, onTyping }}>
      {children}
    </SessionContext.Provider>
  );
}
