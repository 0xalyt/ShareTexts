import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SessionProvider, useSession } from './SessionContext';
import { createRoomRuntime, RoomRuntimeContext, useRoomRuntime } from './session/RoomRuntime';
import { loadLastStayRoom, loadStoredSession } from './session/persistence';
import { useI18n } from './i18n';

const STORAGE_KEY = 'sharetext.workspace.v1';
interface WorkspaceRoom {
  id: string;
  roomId: string | null;
  label: string;
  connectedCount: number;
  messageCount: number;
  fresh?: boolean;
}
const emptyRoom = (id: string): WorkspaceRoom => ({ id, roomId: null, label: '', connectedCount: 0, messageCount: 0 });

function restoreWorkspace() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const ids: string[] = Array.isArray(saved?.ids) ? [...new Set<string>(saved.ids.filter((id: unknown) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)))] : [];
    const rooms = ids.filter(id => loadStoredSession(id) || loadLastStayRoom(id)).map(emptyRoom);
    if (rooms.length) return { rooms, activeId: rooms.some(room => room.id === saved.activeId) ? saved.activeId as string : rooms[0].id };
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
  const { session, peers, createSession } = useSession();
  const { report, created } = useRoomWorkspace();
  const started = useRef(false);
  const [starting, setStarting] = useState(!!fresh);
  const connectedCount = peers.filter(peer => !peer.isSelf && peer.link === 'connected').length;
  const label = peers.filter(peer => !peer.isSelf).map(peer => peer.name).join(', ');
  useEffect(() => {
    report(id, { roomId: session.roomId, label, connectedCount, messageCount: session.messages.length });
  }, [id, session.roomId, session.messages.length, label, connectedCount, report]);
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

const RoomSlot = React.memo(function RoomSlot({ room, active, children }: { room: WorkspaceRoom; active: boolean; children: ReactNode }) {
  const runtime = useMemo(() => createRoomRuntime(room.id), [room.id]);
  return <RoomRuntimeContext.Provider value={runtime}>
    <SessionProvider><RoomView id={room.id} fresh={room.fresh} active={active}>{children}</RoomView></SessionProvider>
  </RoomRuntimeContext.Provider>;
});

export function RoomWorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(restoreWorkspace);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const pending = useRef(false);
  const [createError, setCreateError] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ids: state.rooms.map(room => room.id), activeId: state.activeId })); } catch { /* private mode */ }
  }, [state]);
  const selectRoom = useCallback((id: string) => {
    setState(previous => previous.rooms.some(room => room.id === id) ? { ...previous, activeId: id } : previous);
  }, []);
  const report = useCallback<Workspace['report']>((id, update) => {
    setState(previous => {
      const current = previous.rooms.find(room => room.id === id);
      if (!current || (current.roomId === update.roomId && current.label === update.label && current.connectedCount === update.connectedCount && current.messageCount === update.messageCount)) return previous;
      const rooms = previous.rooms.map(room => room.id === id ? { ...room, ...update } : room);
      // Leaving one room doesn't strand the user on Home while another is live.
      const next = current.roomId && !update.roomId && previous.activeId === id ? rooms.find(room => room.id !== id && room.roomId) : null;
      return { rooms, activeId: next?.id ?? previous.activeId };
    });
  }, []);
  const createRoom = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    const id = crypto.randomUUID();
    setCreatingId(id);
    setCreateError(false);
    setState(previous => ({ rooms: [...previous.rooms, { ...emptyRoom(id), fresh: true }], activeId: id }));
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
  const value = useMemo(() => ({ ...state, creatingId, createError, selectRoom, createRoom, report, created }), [state, creatingId, createError, selectRoom, createRoom, report, created]);
  return <WorkspaceContext.Provider value={value}>
    {state.rooms.map(room => <RoomSlot key={room.id} room={room} active={room.id === state.activeId}>{children}</RoomSlot>)}
  </WorkspaceContext.Provider>;
}
