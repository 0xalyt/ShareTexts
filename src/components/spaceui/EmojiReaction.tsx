"use client";

// ---------------------------------------------------------------------------
// EmojiReaction — Rare UI's emojireaction, wired to the room's semantics.
// ---------------------------------------------------------------------------
// Port of rareui.com/components/emojireaction (the real `EmojiReaction`
// source, MIT + Commons Clause with attribution — credited in README).
// The placement engine, press-and-drag selection, hold-to-repeat and
// keyboard navigation come from the source. The palette moves as one
// surface; frequent reactions do not launch decorative particles.
//
// Adaptations for this app: emoji render through the shared <Emoji>
// component (src/components/Emoji.tsx), which uses native Unicode glyphs
// without distributing third-party artwork. The closed trigger uses an inline monoline
// glyph, picking ticks the app's haptic engine, and the surface tints follow
// the app's dark palette tokens.
// ---------------------------------------------------------------------------

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../lib/i18n';
import type { ComponentProps, KeyboardEvent } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { AnimatePresence, m } from 'motion/react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { hapticTick } from '../../lib/haptics';
import { REACTIONS } from '../../lib/emoji';
import { Emoji } from '../Emoji';
import { MotionSurface } from '../ui/MotionSurface';
import { useMotionPreference } from '../../lib/useMotionPreference';
import { DUR, SPRING } from '../../lib/motion/tokens';

// Only the room's palette — six reactions, names hyphenated as on Emojipedia.
// The list and stable native characters live in src/lib/emoji.ts; the
// picker just names the ids.
const REACTION_NAMES: string[] = REACTIONS.map((r) => r.id);

const SURFACE = 'bg-apple-parchment dark:bg-apple-tile-2';

const HOLD_INTERVAL = 550;
const GAP = 16;
const EDGE = 16;

const SIZES = {
  sm: {
    trigger: 'size-11',
    icon: 'size-4',
    emoji: 26,
    pill: 'gap-0.5 p-1',
  },
  md: {
    trigger: 'size-11',
    icon: 'size-[18px]',
    emoji: 30,
    pill: 'gap-0.5 p-1.5',
  },
  lg: {
    trigger: 'size-12',
    icon: 'size-6',
    emoji: 42,
    pill: 'gap-1.5 p-2',
  },
} as const;

type Align = 'left' | 'center' | 'right';

type Placement = { side: 'top' | 'bottom'; left: number; top: number; tailX: number };

const label = (name: string) => name.replaceAll('-', ' ');

function getPlacement(
  trigger: DOMRect,
  width: number,
  height: number,
  align: Align,
  message: DOMRect = trigger,
): Placement {
  const anchored =
    align === 'left'
      ? message.left
      : align === 'right'
        ? message.right - width
        : message.left + message.width / 2 - width / 2;

  const overhangLeft = EDGE - anchored;
  const overhangRight = anchored + width - (window.innerWidth - EDGE);
  const shift =
    overhangLeft > 0 ? overhangLeft : overhangRight > 0 ? -overhangRight : 0;

  const above = message.top - height - GAP;
  const below = message.bottom + GAP;
  const fitsAbove = above >= EDGE;
  const fitsBelow = below + height <= window.innerHeight - EDGE;
  const side = fitsAbove ? 'top' : fitsBelow ? 'bottom' : trigger.top - height - GAP >= EDGE ? 'top' : 'bottom';
  // A long message may fill the viewport. In that case keep every choice
  // reachable beside the trigger instead of clearing an off-screen edge.
  const preferredTop = side === 'top'
    ? (fitsAbove ? message.top : trigger.top) - height - GAP
    : (fitsBelow ? message.bottom : trigger.bottom) + GAP;
  const tailTarget = align === 'right' ? message.right - EDGE
    : align === 'left' ? message.left + EDGE
      : message.left + message.width / 2;
  return {
    side,
    left: anchored + shift,
    top: Math.max(EDGE, Math.min(window.innerHeight - height - EDGE, preferredTop)),
    // Point into the message, not at a footer control that moves after a reaction.
    tailX: Math.max(EDGE, Math.min(width - EDGE, tailTarget - (anchored + shift))),
  };
}

export type EmojiReactionSize = keyof typeof SIZES;

export interface EmojiReactionProps extends Omit<ComponentProps<'div'>, 'onReact'> {
  emojis?: string[];
  onReact?: (name: string) => void;
  size?: EmojiReactionSize;
  align?: Align;
  asChild?: boolean;
  /** Accessibility label for the closed trigger. */
  triggerLabel?: string;
  /** Accessibility label for each palette option (defaults to the emoji
   *  name, spaced). Callers pass a localized "React with …" sentence. */
  optionLabel?: (name: string) => string;
  /** tabIndex for the trigger button — message rows pass −1 while their row
   *  is not the thread's active tab stop (roving tabindex). */
  triggerTabIndex?: number;
}

export function EmojiReaction({
  emojis = REACTION_NAMES,
  onReact,
  size = 'md',
  align = 'center',
  asChild = false,
  className,
  children,
  triggerLabel,
  optionLabel,
  triggerTabIndex,
  ...props
}: EmojiReactionProps) {
  const { t } = useI18n();
  const s = SIZES[size];
  const reduced = useMotionPreference();

  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({
    side: 'top',
    left: 0,
    top: 0,
    tailX: 0,
  });
  const [activeIndex, setActiveIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  /** timestamp of the pointerdown that opened the palette — the outside-close
   *  handler ignores that exact event (see onPointerDown below). */
  const openEventTs = useRef<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const hold = useRef<number | null>(null);
  const justOpened = useRef(false);

  // stable, an inline callback detaches every commit and is null when placeBar runs
  const setTriggerRef = useCallback((node: HTMLElement | null) => {
    triggerRef.current = node;
  }, []);

  const stopHold = useCallback(() => {
    if (hold.current === null) return;
    window.clearInterval(hold.current);
    hold.current = null;
  }, []);

  // Closing also releases hold-to-repeat immediately, before the visual exit.
  const close = useCallback(() => {
    stopHold();
    setOpen(false);
  }, [stopHold]);

  // a ref callback, not an effect, so measuring cannot cascade an extra render pass
  const placeBar = useCallback(
    (node: HTMLDivElement | null) => {
      barRef.current = node;
      const trigger = triggerRef.current;
      if (!node || !trigger) return;
      setPlacement(
        getPlacement(
          trigger.getBoundingClientRect(),
          node.offsetWidth,
          node.offsetHeight,
          align,
          rootRef.current?.closest('[data-reaction-anchor]')?.getBoundingClientRect(),
        ),
      );
    },
    [align],
  );

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: globalThis.PointerEvent) => {
      // The event that OPENED the palette can reach this listener: React
      // flushes the effect synchronously for discrete events, so the
      // document listener registers before that same pointerdown finishes
      // bubbling. Its target is detached by the re-render (smile → X swap),
      // so a naive contains() check closes the palette the instant it
      // opens. Ignore the opening event by timestamp; also ignore any event
      // whose target got detached mid-dispatch.
      if (openEventTs.current !== null && event.timeStamp === openEventTs.current) return;
      if (!(event.target as Node | null)?.isConnected) return;
      if (!rootRef.current?.contains(event.target as Node) &&
          !barRef.current?.parentElement?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
      triggerRef.current?.focus();
    };
    const reposition = () => placeBar(barRef.current);
    // Chips and decoded media can resize the message while the portaled
    // palette stays open. Keep it attached to that same message.
    const anchor = rootRef.current?.closest('[data-reaction-anchor]');
    const observer = new ResizeObserver(reposition);
    if (anchor) observer.observe(anchor);
    // The menu itself can also resize after mount — emoji glyphs settle at
    // their final metrics a beat after first paint, and placement computed
    // from the provisional height would leave the bar overlapping its own
    // message. Re-measure on the bar's own resize, not just the anchor's.
    if (barRef.current) observer.observe(barRef.current);

    // ResizeObserver alone misses the shift that matters most: a font or a
    // chip settling ABOVE the message translates it without resizing it —
    // the observer never fires and the palette keeps the stale coordinates
    // (the CI flake geometry: menu bottom 742 vs message top 708, a pure
    // translation). Fonts report their own readiness; everything else gets
    // a short rAF settle watch that re-measures while layout is moving and
    // stops once the anchor holds still.
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => requestAnimationFrame(reposition)).catch(() => {});
    }
    let settleFrames = 90;
    let lastAnchorTop = Number.NaN;
    const settle = () => {
      if (!open || settleFrames-- <= 0) return;
      const rect = anchor?.getBoundingClientRect();
      if (rect && rect.top !== lastAnchorTop) {
        lastAnchorTop = rect.top;
        reposition();
      }
      requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', reposition);
    // A portaled menu must not outlive its message's place in the feed.
    window.addEventListener('scroll', close, { capture: true, passive: true });
    return () => {
      settleFrames = 0;
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', reposition);
      observer.disconnect();
      window.removeEventListener('scroll', close, true);
      openEventTs.current = null;
    };
  }, [open, close, placeBar]);

  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  const react = useCallback(
    (name: string) => {
      hapticTick();
      onReact?.(name);
    },
    [onReact],
  );

  const startHold = useCallback(
    (name: string) => {
      react(name);
      stopHold();
      hold.current = window.setInterval(() => react(name), HOLD_INTERVAL);
    },
    [react, stopHold],
  );

  useEffect(() => stopHold, [stopHold]);

  // press the trigger and drag along the bar, releasing over an emoji picks it
  // (the up handler below completes the gesture)
  const onTriggerPointerDown = useCallback((event: React.PointerEvent) => {
    if (open) return;
    // The menu takes focus in the opening render. Native pointerdown focus
    // would otherwise run afterwards and steal it back (or drop it on body).
    event.preventDefault();
    openEventTs.current = event.timeStamp;
    setOpen(true);
    justOpened.current = true;

    const up = (event: globalThis.PointerEvent) => {
      document.removeEventListener('pointerup', up);

      const target = document.elementFromPoint(
        event.clientX,
        event.clientY,
      ) as HTMLElement | null;

      const picked = target?.closest<HTMLElement>('[data-emoji]');
      if (picked?.dataset.emoji) {
        react(picked.dataset.emoji);
      }

      // releasing off the trigger fires no click, so nothing else would clear the guard
      if (!triggerRef.current?.contains(target)) justOpened.current = false;
    };

    document.addEventListener('pointerup', up);
  }, [open, react]);

  const onMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Tab') {
        // Continue native tab order from the trigger, not the body portal.
        close();
        triggerRef.current?.focus();
        return;
      }
      const count = emojis.length;
      let next = activeIndex;

      if (event.key === 'ArrowRight') next = (activeIndex + 1) % count;
      else if (event.key === 'ArrowLeft')
        next = (activeIndex - 1 + count) % count;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = count - 1;
      else return;

      event.preventDefault();
      setActiveIndex(next);
      itemRefs.current[next]?.focus();
    },
    [activeIndex, emojis.length, close],
  );

  const Trigger = asChild ? Slot : 'button';

  const top = placement.side === 'top';

  return (
      <div
        ref={rootRef}
        data-slot="emoji-reaction"
        className={cn('relative flex w-fit items-center', className)}
        {...props}
      >
        {typeof document !== 'undefined' && createPortal(<AnimatePresence initial={false}>
          {open && (
            <MotionSurface
              data-reaction-palette
              className="fixed z-30"
              initial={{
                opacity: 0,
                y: top ? 6 : -6,
                scale: 0.98,
              }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: top ? 4 : -4, scale: 0.98 }}
              transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.micro / 1000 } }}
              style={{ originY: top ? 1 : 0, left: placement.left, top: placement.top }}
            >
              <div
                ref={placeBar}
                role="menu"
                aria-label={t('msg.pickReaction')}
                aria-orientation="horizontal"
                onKeyDown={onMenuKeyDown}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) close();
                }}
                className={cn(
                  'relative flex items-center rounded-full shadow-[0_10px_30px_-12px_rgba(0,0,0,0.35)]',
                  SURFACE,
                  s.pill,
                )}
              >
                {emojis.map((name, i) => (
                  <m.button
                    key={`${name}-${i}`}
                    ref={(node) => {
                      itemRefs.current[i] = node;
                    }}
                    type="button"
                    role="menuitem"
                    tabIndex={i === activeIndex ? 0 : -1}
                    data-emoji={name}
                    data-testid={`reaction-emoji-${name}`}
                    aria-label={optionLabel ? optionLabel(name) : label(name)}
                    onFocus={() => setActiveIndex(i)}
                    // Motion's whileTap dispatches a pointerdown with no
                    // pointerType for Enter. The native click below owns
                    // keyboard/AT activation; handling both toggles it off.
                    onPointerDown={(event) => event.pointerType &&
                      startHold(name)
                    }
                    onPointerUp={stopHold}
                    onPointerLeave={stopHold}
                    onPointerCancel={stopHold}
                    // detail is 0 only for keyboard, pointer already fired above
                    onClick={(event) =>
                      event.detail === 0 &&
                      react(name)
                    }
                    className="relative z-10 min-h-11 min-w-11 rounded-full p-1 outline-none focus-visible:ring-2 focus-visible:ring-ember/60"
                    transition={{ type: 'spring', ...SPRING.snap }}
                    whileHover={reduced ? undefined : { scale: 1.08 }}
                    whileTap={reduced ? undefined : { scale: 0.97 }}
                  >
                    <Emoji id={name} size={s.emoji} className="max-w-none" />
                  </m.button>
                ))}
              </div>

              <span
                className={cn(
                  'absolute size-3 -translate-x-1/2 rounded-full',
                  SURFACE,
                  top ? '-bottom-1' : '-top-1',
                )}
                style={{ left: placement.tailX }}
              />
              <span
                className={cn(
                  'absolute size-1.5 -translate-x-1/2 rounded-full',
                  SURFACE,
                  top ? '-bottom-4' : '-top-4',
                )}
                style={{ left: placement.tailX + 6 }}
              />
            </MotionSurface>
          )}
        </AnimatePresence>, document.body)}

        <Trigger
          ref={setTriggerRef}
          type={asChild ? undefined : 'button'}
          tabIndex={triggerTabIndex}
          aria-haspopup="true"
          aria-expanded={open}
          aria-label={
            triggerLabel
              ? triggerLabel
              : open
                ? t('msg.closeReactions')
                : t('msg.addReaction')
          }
          data-testid="add-reaction"
          onPointerDown={onTriggerPointerDown}
          onClick={(event) => {
            // Only suppress the trailing pointer click. Pointer capture or a
            // moving palette can omit it; that must not swallow a later key.
            const openedByPointer = justOpened.current;
            justOpened.current = false;
            if (event.detail > 0 && openedByPointer) return;
            if (open) close();
            else setOpen(true);
          }}
          className={
            asChild
              ? undefined
              : cn(
                  'relative z-10 grid place-items-center rounded-full text-apple-ink-muted transition-colors hover:text-apple-ink dark:text-white/65 dark:hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/60',
                  SURFACE,
                  s.trigger,
                )
          }
        >
          {asChild ? (
            children
          ) : open ? (
            <X className={s.icon} strokeWidth={2} aria-hidden />
          ) : (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden
              className={s.icon}
            >
              <path
                d="M21 12a9 9 0 1 1-9-9"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
              <circle cx="8.9" cy="10" r="1.35" fill="currentColor" />
              <circle cx="15.1" cy="10" r="1.35" fill="currentColor" />
              <path
                d="M8 13.9a4.7 4.7 0 0 0 8 0"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
              <path
                d="M19 2.5v5M21.5 5h-5"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </svg>
          )}
        </Trigger>
      </div>
  );
}

export default EmojiReaction;
