import React from 'react';
import { cn } from '../lib/utils';
import { roomConnectionDotClass, type RoomConnectionState } from '../lib/roomConnection';

// ---------------------------------------------------------------------------
// PresenceDock — who is in this room, at a glance.
// ---------------------------------------------------------------------------
// Adapted from OpenSourceUI's presence-dock: the participants of a shared
// surface as a short row of overlapping device tiles, each carrying its own
// link state. The point is that "who else is here" stops being a sentence you
// have to read and becomes a shape you recognize — and when a third device
// joins a room, the dock simply grows a tile instead of the copy having to
// change.
//
// States are shown, never announced: live is green, active repair is a calm
// focus color, temporary absence stays muted, and only terminal offline earns
// warning color. No spinners in a dock — a dock that animates is a dock you
// can't stop looking at.
// ---------------------------------------------------------------------------

export interface PresenceEntry {
  id: string;
  /** Device name, already localized by the caller. */
  label: string;
  /** Device glyph (monitor / phone / …). */
  icon: React.ReactNode;
  /** Canonical per-device projection — a dock must never collapse temporary
   *  away, active repair and terminal offline into one ambiguous state. */
  state: RoomConnectionState;
  /** Marks this device — tiles get a distinguishing ring. */
  isSelf?: boolean;
}

export interface PresenceDockProps {
  entries: PresenceEntry[];
  /** Bold line, e.g. "2 devices". */
  title: string;
  /** Quiet supporting line, e.g. "1 ready". */
  subtitle?: string;
  className?: string;
}

export function PresenceDock({ entries, title, subtitle, className }: PresenceDockProps) {
  if (entries.length === 0) return null;
  return (
    <div data-testid="presence-dock" className={cn('flex items-center gap-3', className)}>
      <div className="flex items-center shrink-0" aria-hidden>
        {entries.map((entry, i) => (
          <span
            key={entry.id}
            title={entry.label}
            className={cn(
              'relative flex items-center justify-center w-11 h-11 rounded-[12px] border',
              'bg-white dark:bg-apple-tile-2 border-apple-divider dark:border-white/10',
              'text-apple-ink-muted dark:text-white/70',
              entry.isSelf && 'text-apple-ink border-apple-ink-muted/40 dark:border-white/40',
              i > 0 && '-ml-2.5'
            )}
            style={{ zIndex: entries.length - i }}
          >
            {entry.icon}
            <span
              className={cn(
                'absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-apple-canvas dark:border-night-900',
                roomConnectionDotClass[entry.state]
              )}
            />
          </span>
        ))}
      </div>
      <div className="min-w-0">
        <p className="text-[13px] font-normal text-apple-ink dark:text-white truncate">{title}</p>
        {subtitle && <p className="text-[12px] font-normal text-apple-ink-muted dark:text-white/65 truncate">{subtitle}</p>}
      </div>
    </div>
  );
}
