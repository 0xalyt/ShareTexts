import React, { useEffect, useRef, useState } from 'react';
import { MessageSquare, X } from 'lucide-react';
import { AlloSymbol } from './AlloSymbol';
import { useI18n } from '../lib/i18n';
import { useRoomList } from '../lib/useRoomList';
import { cn } from '../lib/utils';
import { roomConnectionDotClass, roomConnectionLabelKey } from '../lib/roomConnection';

/**
 * RoomRail — the master list at the top of the desktop left pane.
 *
 * The room's desktop layout already splits into a left pane (identity + stats
 * + controls) and the thread. What it never had was a way to see the room AS a
 * room, so this sits above the stats: where you are, who is here, and one door
 * back out. It is deliberately not a dashboard — no counts, no previews, no
 * invented history. `useRoomList()` returns the rooms that actually exist; when
 * that is one room, the list has one row rather than padding itself with
 * placeholders.
 */
export function RoomRail({ className = '' }: { className?: string }) {
  const { t } = useI18n();
  const { rooms, hasMultiple, selectRoom, createRoom, closeRoom, creatingId, createError } = useRoomList();
  // The rail is a vertical list, so it gets the same roving-stop contract as
  // the thread and tabs: one room in the tab order, arrows move within it,
  // Enter/Space still activate the focused native button.
  const activeIndex = Math.max(0, rooms.findIndex(room => room.active));
  const [focusIndex, setFocusIndex] = useState(activeIndex);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => { setFocusIndex(activeIndex); }, [activeIndex]);
  useEffect(() => { setFocusIndex(index => Math.min(index, Math.max(0, rooms.length - 1))); }, [rooms.length]);
  const moveFocus = (from: number, key: string) => {
    const last = rooms.length - 1;
    const next = key === 'Home' ? 0
      : key === 'End' ? last
      : key === 'ArrowDown' ? Math.min(last, from + 1)
      : key === 'ArrowUp' ? Math.max(0, from - 1)
      : -1;
    if (next < 0 || next === from) return false;
    setFocusIndex(next);
    buttonRefs.current[next]?.focus({ preventScroll: true });
    return true;
  };

  return (
    <section data-testid="room-rail" className={cn('flex flex-col gap-1.5', className)} aria-label={t('rail.title')}>
      {/* Sentence case, quiet: a tracked-out all-caps label is a designed
          shout, and this row is a caption for a list that already exists. */}
      <p className="px-0.5 st-meta text-apple-ink-muted dark:text-white/65">
        {t('rail.rooms')}
      </p>
      <ul className="flex flex-col gap-1">
        {rooms.map((room, index) => {
          const stateLabel = t(roomConnectionLabelKey[room.connectionState]);
          return (
          <li key={room.id} className="group/railroom relative flex items-center">
            <button
              type="button"
              ref={element => { buttonRefs.current[index] = element; }}
              tabIndex={index === focusIndex ? 0 : -1}
              onFocus={() => setFocusIndex(index)}
              onKeyDown={event => {
                if (moveFocus(index, event.key)) event.preventDefault();
              }}
              onClick={() => selectRoom(room.id)}
              data-testid="rail-room"
              aria-current={room.active ? 'true' : undefined}
              className={cn(
                'flex w-full min-h-11 items-center gap-2.5 rounded-[12px] px-2.5 py-2 text-start',
                room.active ? 'bg-interaction' : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.05] pe-9',
              )}
            >
              {/* A 36 px leading slot, like the device row below it, so both
                  names start at the same x. The glyph stays 16 px; the slot is
                  what lines the column up. */}
              <span className="shrink-0 w-9 h-9 flex items-center justify-center">
                <MessageSquare className="h-4 w-4 text-apple-ink" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium text-apple-ink dark:text-white">
                  {hasMultiple ? room.label || `${t('room.title')} ${index + 1}` : t(room.connectedCount === 0 ? 'room.onlySelf' : room.connectedCount === 1 ? 'room.oneConnected' : 'room.connectedCount', { count: room.connectedCount })}
                </span>
                <span className="block st-meta text-apple-ink-muted dark:text-white/65">{hasMultiple ? `${stateLabel} · ${t('room.connectedCompact', { count: room.connectedCount })}` : stateLabel}</span>
              </span>
              {!room.active && room.transfer && room.transfer.pending > 0 && (
                <span
                  data-testid="rail-room-transfer"
                  className="shrink-0 text-[12px] font-medium tabular-nums text-apple-ink dark:text-white"
                >
                  {room.transfer.percent}%
                </span>
              )}
              {/* Decorative: the state is already visible text in the row, so
                  the dot is aria-hidden — an sr-only copy here made screen
                  readers speak the state twice. */}
              {/* The dot yields to the close cross: both sit at the row's
                  trailing edge, the state already reads in the row text, and
                  two marks touching is worse than either alone. */}
              {(room.active || (room.transfer && room.transfer.pending > 0)) && (
                <span
                  aria-hidden="true"
                  className={cn('h-1.5 w-1.5 shrink-0 rounded-full', roomConnectionDotClass[room.connectionState])}
                  title={stateLabel}
                />
              )}
            </button>
            {/* The cross drops this device out of the room's workspace row —
                the room itself outlives the list exactly like a closed tab
                does. The active room keeps its leaving inside the end-session
                sheet, and a mid-transfer row keeps its cross hidden rather
                than promising a cancel it cannot honour cleanly. */}
            {!room.active && !(room.transfer && room.transfer.pending > 0) && (
              <button
                type="button"
                data-testid="rail-room-close"
                aria-label={t('rail.closeRoom')}
                onClick={() => closeRoom(room.id)}
                className="absolute end-1 flex h-9 w-9 items-center justify-center rounded-[8px] text-apple-ink-muted opacity-65 transition-opacity hover:bg-black/[0.06] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus group-hover/railroom:opacity-100 dark:text-white/70 dark:hover:bg-white/[0.08]"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={createRoom}
        disabled={creatingId !== null}
        data-testid="rail-new-room"
        className="flex min-h-[44px] items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] font-medium text-apple-ink-muted transition-colors hover:bg-black/[0.04] hover:text-apple-ink dark:text-white/60 dark:hover:bg-white/[0.06] dark:hover:text-white"
      >
        <AlloSymbol name="plus" size={14} />
        {t(creatingId ? 'create.creating' : 'rail.newRoom')}
      </button>
      {createError && <p role="alert" className="px-2.5 text-[13px] text-status-danger">{t('rail.newRoomError')}</p>}
    </section>
  );
}
