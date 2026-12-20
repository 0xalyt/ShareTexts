import { createContext, useContext } from 'react';
import { createSignalingSocket, getSocket, type SignalingSocket } from '../socket';
import { ConnectionMachine, connMachine } from '../connectionState';
import { RoomRoster, roomRoster } from '../roomRoster';
import * as persistence from './persistence';

/** Mutable room services must outlive its view, but never belong to another room. */
export function createRoomRuntime(id: string, isActive = () => true) {
  let socket: SignalingSocket | undefined;
  return {
    id,
    isActive,
    getSocket: id === 'default' ? getSocket : () => socket ??= createSignalingSocket(),
    roster: id === 'default' ? roomRoster : new RoomRoster(),
    connection: id === 'default' ? connMachine : new ConnectionMachine(),
    dispose: () => {
      if (socket?.dispose) socket.dispose();
      else socket?.disconnect?.();
      socket = undefined;
    },
    loadStoredSession: () => persistence.loadStoredSession(id),
    saveStoredSession: (session: persistence.StoredSession | null) => persistence.saveStoredSession(session, id),
    loadLastStayRoom: () => persistence.loadLastStayRoom(id),
    saveLastStayRoom: (room: persistence.LastStayRoom | null) => persistence.saveLastStayRoom(room, id),
    saveLastStayCredentials: (roomId: string, secret: string) => persistence.saveLastStayCredentials(roomId, secret, id),
    flushLastStaySnapshot: (input: Parameters<typeof persistence.flushLastStaySnapshot>[0]) => persistence.flushLastStaySnapshot(input, id),
    touchStoredSessionActivity: () => persistence.touchStoredSessionActivity(id),
  };
}

const defaultRuntime = createRoomRuntime('default');
export const RoomRuntimeContext = createContext(defaultRuntime);
export const useRoomRuntime = () => useContext(RoomRuntimeContext);
