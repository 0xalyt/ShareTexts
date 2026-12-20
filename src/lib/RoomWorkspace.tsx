import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SessionProvider, useSession } from './SessionContext';
import { createRoomRuntime, RoomRuntimeContext, useRoomRuntime } from './session/RoomRuntime';
import { loadLastStayRoom, loadStoredSession, storedRoomScopes } from './session/persistence';
import { useI18n } from './i18n';
import { shortCodeOf } from './utils';
import type { RoomConnectionState } from './roomConnection';
import { summarizeActiveTransfers, type WorkspaceTransferSummary } from './roomTransferActivity';

const STORAGE_KEY = 'sharetext.workspace.v1';
interface WorkspaceRoom {
  id: string;
  roomId: string | null;
  label: string;
  connectedCount: number;
  connectionState: RoomConnectionState;
  messageCount: number;
  transfer: WorkspaceTransferSummary | null;
  fresh?: boolean;
}
const emptyRoom = (id: string): WorkspaceRoom => ({ id, roomId: null, label: '', connectedCount: 0, connectionState: 'idle', messageCount: 0, transfer: null });

function sameTransfer(a: WorkspaceTransferSummary | null, b: WorkspaceTransferSummary | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.pending === b.pending
    && a.percent === b.percent
    && a.problem === b.problem
    && a.direction === b.direction
    && a.fileName === b.fileName
    && a.count === b.count
    && a.status === b.status;
}

function restoreWorkspace() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const ids: string[] = Array.isArray(saved?.ids) ? [...new Set<string>(saved.ids.filter((id: unknown) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)))] : [];
    for (const scope of storedRoomScopes()) if (!ids.includes(scope)) ids.push(scope);
    // Include pre-workspace credentials when a live-site user first upgrades.
    const roomIdFor = (id: string) => loadStoredSession(id)?.roomId ?? loadLastStayRoom(id)?.roomId;
    if (!ids.length) ids.push('default');
    const rooms = ids.filter(roomIdFor).map(emptyRoom);
    if (!rooms.length) rooms.push(emptyRoom('default'));
    let activeId = rooms.some(room => room.id === saved?.activeId) ? saved.activeId as string : rooms[0].id;
    const code = window.location.pathname.match(/^\/s\/([0-9a-f]{8})$/i)?.[1].toLowerCase();
    if (code) {
      const existing = rooms.find(room => { const roomId = roomIdFor(room.id); return roomId && shortCodeOf(roomId) === code; });
      if (existing) activeId = existing.id;
      else if (rooms.some(room => roomIdFor(room.id))) {
        // A link joins an empty slot; it never evicts an existing live room.
        const room = emptyRoom(crypto.randomUUID());
        rooms.push(room);
        activeId = room.id;
      }
    }
    return { rooms, activeId };
  } catch { /* old or unavailable storage */ }
  return { rooms: [emptyRoom('default')], activeId: 'default' };
}

interface Workspace {
  rooms: WorkspaceRoom[];
  activeId: string;
  creatingId: string | null;
  createError: boolean;
  selectRoom: (id: string) => void;
  createRoom: () => void;
  closeRoom: (id: string) => void;
  report: (id: string, room: Omit<WorkspaceRoom, 'id' | 'fresh'>) => void;
  created: (id: string, failed: boolean) => void;
}
const WorkspaceContext = createContext<Workspace | null>(null);
export function useRoomWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error('Room workspace is missing');
  return workspace;
}

/** Engines stay mounted; only the active room's view can claim Seen receipts. */
function RoomView({ id, fresh, active, children }: { id: string; fresh?: boolean; active: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const { dispose } = useRoomRuntime();
  const { session, peers, createSession, roomConnection, isLandingPreview } = useSession();
  const { report, created } = useRoomWorkspace();
  const started = useRef(false);
  const [starting, setStarting] = useState(!!fresh);
  const connectedCount = !isLandingPreview && roomConnection.hasLiveDestination ? Math.max(1, roomConnection.liveCount) : 0;
  const label = isLandingPreview ? '' : peers.filter(peer => !peer.isSelf).map(peer => peer.name).join(', ');
  const transfer = useMemo(() => (isLandingPreview ? null : summarizeActiveTransfers(session.messages)), [isLandingPreview, session.messages]);
  useEffect(() => {
    report(id, isLandingPreview
      ? { roomId: null, label: '', connectedCount: 0, connectionState: 'idle', messageCount: 0, transfer: null }
      : { roomId: session.roomId, label, connectedCount, connectionState: roomConnection.state, messageCount: session.messages.length, transfer });
  }, [id, isLandingPreview, session.roomId, session.messages.length, label, connectedCount, roomConnection.state, transfer, report]);
  useEffect(() => {
    if (!fresh || started.current) return;
    started.current = true;
    void createSession().then(() => {
      setStarting(false);
      created(id, false);
    }, () => { dispose(); created(id, true); });
    // Creation is an action, not a changing render callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, id, created]);
  if (!active) return null;
  if (starting && !session.roomId) {
    return <div role="status" className="flex min-h-dvh items-center justify-center text-apple-ink-muted">{t('create.creating')}</div>;
  }
  return <>{children}</>;
}

// Runtimes register by room id so closing a workspace entry can tear its
// socket down from outside the slot — the runtime is built to outlive its
// view, so nothing else ever calls dispose for it.
const runtimeRegistry = new Map<string, ReturnType<typeof createRoomRuntime>>();

const RoomSlot = React.memo(function RoomSlot({ room, active, children }: { room: WorkspaceRoom; active: boolean; children: ReactNode }) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const runtime = useMemo(() => {
    const r = createRoomRuntime(room.id, () => activeRef.current);
    runtimeRegistry.set(room.id, r);
    return r;
  }, [room.id]);
  return <RoomRuntimeContext.Provider value={runtime}>
    <SessionProvider><RoomView id={room.id} fresh={room.fresh} active={active}>{children}</RoomView></SessionProvider>
  </RoomRuntimeContext.Provider>;
});

export function RoomWorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(restoreWorkspace);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const pending = useRef(false);
  const [createError, setCreateError] = useState(false);
  const roomIds = state.rooms.map(room => room.id).join(',');
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ids: roomIds.split(','), activeId: state.activeId })); } catch { /* private mode */ }
  }, [roomIds, state.activeId]);
  const hasActiveTransfer = state.rooms.some(room => (room.transfer?.pending ?? 0) > 0);
  useEffect(() => {
    if (!hasActiveTransfer || typeof window === 'undefined') return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasActiveTransfer]);
  const selectRoom = useCallback((id: string) => {
    if (window.location.pathname.startsWith('/s/')) window.history.replaceState({}, '', '/');
    setState(previous => previous.rooms.some(room => room.id === id) ? { ...previous, activeId: id } : previous);
  }, []);
  const report = useCallback<Workspace['report']>((id, update) => {
    setState(previous => {
      const current = previous.rooms.find(room => room.id === id);
      if (!current || (current.roomId === update.roomId && current.label === update.label && current.connectedCount === update.connectedCount && current.connectionState === update.connectionState && current.messageCount === update.messageCount && sameTransfer(current.transfer, update.transfer))) return previous;
      const rooms = previous.rooms.map(room => room.id === id ? { ...room, ...update } : room);
      // Reports never override a deliberate selection. Ended/pairing views
      // retain the rail, so returning to another room is always available.
      return { ...previous, rooms };
    });
  }, []);
  const createRoom = useCallback(() => {
    if (pending.current) return;
    if (window.location.pathname.startsWith('/s/')) window.history.replaceState({}, '', '/');
    pending.current = true;
    const id = crypto.randomUUID();
    setCreatingId(id);
    setCreateError(false);
    setState(previous => ({ rooms: [...previous.rooms, { ...emptyRoom(id), fresh: true }], activeId: id }));
  }, []);
  // Closing is dropping the workspace entry, never ending the room for the
  // people in it: a stay-connected room outlives the list row, exactly like
  // the browser tab closing does. The active room has no cross — leaving the
  // room you sit in stays behind the end-session sheet and its confirmation.
  const closeRoom = useCallback((id: string) => {
    // The guard runs against live state, not the updater's eventual one: a
    // close that does not remove the row must not tear the engine down.
    if (id === stateRef.current.activeId || stateRef.current.rooms.length <= 1) return;
    if (!stateRef.current.rooms.some(room => room.id === id)) return;
    setState(previous => ({ ...previous, rooms: previous.rooms.filter(room => room.id !== id) }));
    const runtime = runtimeRegistry.get(id);
    runtimeRegistry.delete(id);
    runtime?.dispose();
  }, []);
  const created = useCallback((id: string, failed: boolean) => {
    pending.current = false;
    setCreatingId(null);
    if (!failed) return;
    setCreateError(true);
    setState(previous => {
      const rooms = previous.rooms.filter(room => room.id !== id);
      return { rooms, activeId: previous.activeId === id ? rooms[0].id : previous.activeId };
    });
  }, []);
  const value = useMemo(() => ({ ...state, creatingId, createError, selectRoom, createRoom, closeRoom, report, created }), [state, creatingId, createError, selectRoom, createRoom, closeRoom, report, created]);
  return <WorkspaceContext.Provider value={value}>
    {state.rooms.map(room => <RoomSlot key={room.id} room={room} active={room.id === state.activeId}>{children}</RoomSlot>)}
  </WorkspaceContext.Provider>;
}
