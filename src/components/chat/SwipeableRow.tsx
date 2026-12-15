/**
 * SwipeableRow — the swipe-actions primitive for transfer/message rows.
 *
 * Contract (docs/redesign/motion-policy.md + the owner's wave-1 brief):
 * - Touch only. A mouse already has the hover overflow button and native
 *   drag-out; horizontal swipe is a coarse-pointer gesture. Activation is
 *   decided per-pointer (`pointerType === 'touch'`), not per-device.
 * - Horizontal intent must be proven before anything moves: the first
 *   movement decides. Mostly-vertical movement is a scroll — the gesture
 *   never engages and the scroller keeps the touch. Mostly-horizontal
 *   movement past the slop captures the gesture.
 * - The row tracks the finger 1:1 while dragging (direct DOM transform, no
 *   re-render per move). Release below threshold springs back to rest;
 *   above threshold snaps open to the bounded reveal.
 * - Actions are REVEALED BUTTONS, never release-triggers: nothing destructive
 *   or otherwise can fire from the gesture itself. The user taps the revealed
 *   button — that tap is the confirmation.
 * - Gesture state (where the finger is) is not business state (saved/deleted).
 *   The buttons dispatch the exact same handlers as the overflow menu.
 * - Reduced motion: no spring, snaps are instant. The actions themselves
 *   are never hidden.
 * - Tapping anywhere outside an open row closes it.
 *
 * State machine:
 *   rest → dragging → revealed | closing → rest
 * A boolean can't express this: 'dragging' owns the transform, 'revealed'
 * owns the snap position, 'closing' exists so outside-tap doesn't fight a
 * simultaneously starting drag.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

export interface SwipeAction {
  /** Rendered inside the revealed button — the icon. */
  icon: React.ReactNode;
  /** Visible + accessible label (already-localized string). */
  label: string;
  /** The exact handler the overflow menu dispatches for this action. */
  onAction: () => void;
  /** Button tone — destructive (delete) or ordinary. */
  tone?: 'default' | 'destructive';
  testId?: string;
}

export interface SwipeableRowProps {
  /** Revealed when the row is dragged RIGHT (start side). Omit = no start action. */
  start?: SwipeAction;
  /** Revealed when the row is dragged LEFT (end side). Omit = no end action. */
  end?: SwipeAction;
  /** Set false for rows whose actions don't apply yet (in-flight transfers). */
  enabled?: boolean;
  children: React.ReactNode;
}

type SwipeState =
  | { type: 'rest' }
  | { type: 'dragging' }
  | { type: 'revealed'; side: 'start' | 'end' }
  | { type: 'closing' };

const SLOP_PX = 10;
const INTENT_RATIO = 1.5;
const SWIPE_REVEAL_THRESHOLD_PX = 80;
const SWIPE_PANEL_WIDTH_PX = 96;

export function SwipeableRow({ start, end, enabled = true, children }: SwipeableRowProps) {
  const [machine, setMachine] = useState<SwipeState>({ type: 'rest' });
  const machineRef = useRef(machine);
  machineRef.current = machine;
  const fgRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    decided: 'horizontal' | 'vertical' | null;
    baseOffset: number;
  } | null>(null);
  const [reducedMotion] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false);

  const offsetFor = (side: 'start' | 'end'): number =>
    side === 'start' ? SWIPE_PANEL_WIDTH_PX : -SWIPE_PANEL_WIDTH_PX;

  const setOffset = (px: number) => {
    if (fgRef.current) fgRef.current.style.transform = px === 0 ? '' : `translateX(${px}px)`;
  };

  const close = useCallback(() => {
    if (machineRef.current.type !== 'revealed') return;
    setMachine({ type: 'closing' });
    setOffset(0);
    // 'closing' exists for one frame batch: the state is observable to tests
    // and keeps outside-tap from re-entering drag logic mid-transition.
    requestAnimationFrame(() => {
      if (machineRef.current.type === 'closing') setMachine({ type: 'rest' });
    });
  }, []);

  // Tapping outside an open row closes it.
  useEffect(() => {
    if (machine.type !== 'revealed') return;
    const onDocPointerDown = (e: PointerEvent) => {
      if (!fgRef.current?.closest('[data-swipeable-root]')?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    return () => document.removeEventListener('pointerdown', onDocPointerDown, true);
  }, [machine.type, close]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!enabled || e.pointerType !== 'touch') return;
    if (!start && !end) return;
    // A second finger never joins a gesture in progress.
    if (gesture.current) return;
    gesture.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      decided: null,
      baseOffset: machineRef.current.type === 'revealed' ? offsetFor(machineRef.current.side) : 0,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.decided) {
      if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return;
      if (Math.abs(dy) > Math.abs(dx) * INTENT_RATIO) {
        // A scroll, not a swipe — the gesture dies and never engages.
        gesture.current = null;
        return;
      }
      if (Math.abs(dx) < Math.abs(dy) && Math.abs(dx) < SLOP_PX * INTENT_RATIO) return;
      g.decided = 'horizontal';
      try { fgRef.current?.setPointerCapture(e.pointerId); } catch { /* older engines */ }
      setMachine({ type: 'dragging' });
    }
    if (g.decided !== 'horizontal') return;
    const raw = g.baseOffset + dx;
    // Cap the drag: past the panel width the row resists (a bounded edge,
    // never flying off-screen) — quarter-strength rubber past the cap.
    const cap = SWIPE_PANEL_WIDTH_PX;
    const clamped = raw > cap ? cap + (raw - cap) / 4 : raw < -cap ? -cap + (raw + cap) / 4 : raw;
    // Never drag toward a side that has no action.
    const bounded = (!start && clamped > 0) || (!end && clamped < 0) ? 0 : clamped;
    setOffset(bounded);
    (fgRef.current as HTMLDivElement & { __swipeOffset?: number }).__swipeOffset = bounded;
  };

  const finishGesture = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gesture.current = null;
    if (g.decided !== 'horizontal') return;
    const el = fgRef.current as (HTMLDivElement & { __swipeOffset?: number }) | null;
    const offset = el?.__swipeOffset ?? 0;
    if (offset >= SWIPE_REVEAL_THRESHOLD_PX && start) {
      setMachine({ type: 'revealed', side: 'start' });
      setOffset(offsetFor('start'));
    } else if (offset <= -SWIPE_REVEAL_THRESHOLD_PX && end) {
      setMachine({ type: 'revealed', side: 'end' });
      setOffset(offsetFor('end'));
    } else {
      setMachine({ type: 'closing' });
      setOffset(0);
      requestAnimationFrame(() => {
        if (machineRef.current.type === 'closing') setMachine({ type: 'rest' });
      });
    }
    if (el) el.__swipeOffset = 0;
  };

  const cancelGesture = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gesture.current = null;
    if (g.decided === 'horizontal') {
      setMachine({ type: 'closing' });
      setOffset(0);
      requestAnimationFrame(() => {
        if (machineRef.current.type === 'closing') setMachine({ type: 'rest' });
      });
    }
  };

  const fireAction = (action: SwipeAction) => {
    close();
    action.onAction();
  };

  const revealed = machine.type === 'revealed' ? machine.side : null;
  const dragging = machine.type === 'dragging';

  const panel = (action: SwipeAction | undefined, side: 'start' | 'end') => {
    if (!action) return null;
    const open = revealed === side;
    return (
      <div
        data-swipe-panel={side}
        aria-hidden={!open}
        className={cn(
          // Same corner radius as the foreground, clipped: without it the
          // foreground's rounded corners expose pink slivers of the square
          // panel behind at the row's edges even at rest.
          'absolute inset-y-0 flex items-stretch rounded-[10px] overflow-hidden',
          side === 'start' ? 'left-0' : 'right-0',
          !open && 'pointer-events-none',
        )}
        style={{ width: SWIPE_PANEL_WIDTH_PX }}
      >
        <button
          type="button"
          data-testid={action.testId ?? `swipe-${side}-action`}
          tabIndex={open ? 0 : -1}
          onClick={() => fireAction(action)}
          className={cn(
            'flex w-full items-center justify-center gap-1.5 text-[13px] font-medium',
            'focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2',
            action.tone === 'destructive'
              ? 'bg-status-danger/12 text-status-danger'
              : 'bg-apple-accent/10 text-apple-accent',
          )}
        >
          {action.icon}
          <span>{action.label}</span>
        </button>
      </div>
    );
  };

  return (
    <div data-swipeable-root className="relative" data-swipe-state={machine.type}>
      {panel(start, 'start')}
      {panel(end, 'end')}
      <div
        ref={fgRef}
        data-swipe-foreground
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishGesture}
        onPointerCancel={cancelGesture}
        onClickCapture={(e) => {
          // A tap on an open row closes the reveal — it must not fall through
          // to whatever the content's tap would have done (viewer, link, …).
          if (machineRef.current.type === 'revealed') {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
        className={cn(
          // Opaque with the room canvas: the row above is transparent because
          // the canvas shows through it — the same color here keeps the swap
          // invisible while covering the reveal panels at rest. flow-root:
          // without a formatting context the message row's vertical margins
          // collapse through this box, leaving strips of root height the
          // panels showed through — pink bars hugging every bubble at rest.
          'relative flow-root bg-apple-canvas dark:bg-night-950 rounded-[10px]',
          // pan-y: vertical scrolling stays native; horizontal moves arrive
          // as pointer events for the intent test.
          '[touch-action:pan-y]',
          !dragging && !reducedMotion && 'transition-transform duration-200 ease-out',
        )}
      >
        {children}
      </div>
    </div>
  );
}
