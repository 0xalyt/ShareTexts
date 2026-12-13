import { useRoomWorkspace } from './RoomWorkspace';

/** The rail selects views, never replaces a live room's engine. */
export function useRoomList() {
  const workspace = useRoomWorkspace();
  return {
    ...workspace,
    rooms: workspace.rooms.map(room => ({ ...room, active: room.id === workspace.activeId })),
    hasMultiple: workspace.rooms.length > 1,
  };
}
