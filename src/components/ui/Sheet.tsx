import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m, type AnimationOptions } from 'motion/react';
import { animateWhenReady, motionFeaturesReadySync } from '../../lib/motionFeatureLoader';
import { useMotionPreference } from '../../lib/useMotionPreference';
import { AlloSymbol } from '../AlloSymbol';
import { useI18n } from '../../lib/i18n';
import { useFocusTrap } from '../../lib/useFocusTrap';
import { hapticTick } from '../../lib/haptics';
import { DUR, SPRING } from '../../lib/motion/tokens';
import { MotionSurface } from './MotionSurface';
import { cn } from '../../lib/utils';

/**
 * Sheet — the app's ONE overlay surface, and the only place that knows how a
 * sheet physically behaves.
 *
 * It is a real bottom sheet, not a card that happens to sit at the bottom:
 *
 *   · GRAB IT. Drag the handle (or the body of a sheet that has nothing to
 *     scroll) and it tracks your finger 1:1. Pull UP and it grows to show
 *     more — the bottom edge stays planted, so the top edge rises like a
 *     native sheet instead of the whole panel floating away.
 *   · LET IT GO. Release with speed and it leaves; release slowly past a
 *     third of its height and it leaves; release before either and it
 *     springs home from where it is.
 *   · ONE TICK. A single short haptic fires as the drag crosses the point of
 *     no return, and only once per gesture — feedback at the moment the
 *     decision flips, not a buzz per pixel.
 *   · THE ROOM DIMS WITH YOU. Backdrop opacity follows the drag, so the page
 *     behind tells you how close you are to dismissing.
 *   · SCROLLING WINS. If the content can scroll and is not at the top, a
 *     drag belongs to the content. The sheet only takes over at the top,
 *     which is what stops "I tried to scroll up and it closed".
 *
 * Around that it owns the boring, easy-to-get-wrong parts every overlay needs
 * and that used to be copy-pasted into four of them: portal to <body> (so a
 * room's stacking context can never trap it), body scroll lock with
 * scrollbar-gutter compensation, Escape, backdrop click, focus trap and
 * focus return, `role="dialog"` + `aria-modal`, safe-area padding, and the
 * centered-dialog presentation on ≥sm.
 *
 * Two layers on purpose: the outer motion element owns enter/exit (a
 * percentage spring), the inner element owns the finger (pixel transform,
 * written imperatively). Mixing both into one element is how sheets end up
 * fighting their own animation.
 */
export type SheetProps = {
  open: boolean;
  onClose(): void;
  /** Escape may go back a column; a swipe or scrim always dismisses. */
  onEscape?: () => void;
  /** Persistent opener when this sheet replaces the menu that raised it. */
  returnFocusTo?: () => HTMLElement | null;
  /** Accessible name, or use `labelledBy` to point at a visible heading. */
  label?: string;
  labelledBy?: string;
  /** Desktop max width in px (mobile is always full-bleed). */
  maxWidth?: number;
  /** Stacking order. Confirmations sit above the sheet that raised them. */
  z?: number;
  testId?: string;
  closeButton?: boolean;
  /** `panel` scrolls the whole panel (short content); `none` = flex column. */
  scroll?: 'panel' | 'none';
  /** Keep children mounted while closed (live engines that must not restart). */
  keepMounted?: boolean;
  /** Disable the drag gesture (e.g. a sheet that is itself a keyboard form). */
  draggable?: boolean;
  /** Disable Escape and scrim dismissal when an explicit decision is required. */
  dismissable?: boolean;
  panelClassName?: string;
  children: React.ReactNode;
};

/* ── body scroll lock ──────────────────────────────────────────────────────
 * Reference counted: Saved can open ConfirmSheet on top of itself, and the
 * inner sheet closing must not unlock the page under the outer one. */
let lockCount = 0;
let savedOverflow = '';
let savedPadding = '';

function lockBodyScroll() {
  if (typeof document === 'undefined') return;
  lockCount += 1;
  if (lockCount > 1) return;
  const root = document.documentElement;
  savedOverflow = root.style.overflow;
  savedPadding = root.style.paddingRight;
  const bar = window.innerWidth - root.clientWidth;
  root.style.overflow = 'hidden';
  // Compensate for the vanished scrollbar so the page behind does not shift
  // sideways when a sheet opens — a 15px jump on every open is the classic
  // tell that a modal was bolted on.
  if (bar > 0) root.style.paddingRight = `${bar}px`;
}

function unlockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (lockCount === 0) return;
  lockCount -= 1;
  if (lockCount > 0) return;
  const root = document.documentElement;
  root.style.overflow = savedOverflow;
  root.style.paddingRight = savedPadding;
}

function unlockBodyScrollSafely() {
  unlockBodyScroll();
  if (lockCount === 0) clearLockStyles();
}

/**
 * Belt and braces for the one bug nobody forgives: a page that will not scroll
 * after a sheet closed. If the component is torn down while open (an error
 * boundary, a route swap during the exit animation), the effect cleanup still
 * runs — but a stray count can survive a hot reload, so the unlock clears the
 * inline values when they are empty rather than leaving `overflow: ''` behind
 * as an owned property.
 */
function clearLockStyles() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root.style.overflow) root.style.removeProperty('overflow');
  if (!root.style.paddingRight) root.style.removeProperty('padding-right');
}

const vh = () => (typeof window === 'undefined' ? 800 : window.innerHeight);

// iOS rubber band: distance past the limit compresses asymptotically — the
// harder you pull, the less each extra pixel moves. c=0.55 is the classic
// UIScrollView constant; dim normalises by viewport so small screens feel
// the same resistance as large ones.
const rubberBand = (over: number, dim: number) => Math.round((0.55 * over * dim) / (dim + 0.55 * over));

/**
 * Where the sheet's top edge starts, and how tall it may become.
 *
 * 86/94 rather than half/full: these sheets hold a menu or a list, and the
 * old rest height cut the last row mid-word on a normal phone — a clipped
 * row reads as a rendering bug, not as "scroll for more". Content shorter
 * than the ceiling is unaffected, so a three-row sheet still hugs its
 * content; only tall content uses the extra room.
 */
const restMax = () => Math.round(vh() * 0.86);
const fullMax = () => Math.round(vh() * 0.94);

export function Sheet({
  open,
  onClose,
  onEscape,
  returnFocusTo,
  label,
  labelledBy,
  maxWidth = 440,
  z = 80,
  testId,
  closeButton = true,
  scroll = 'panel',
  keepMounted = false,
  draggable = true,
  dismissable = true,
  panelClassName,
  children,
}: SheetProps) {
  const { t } = useI18n();
  const reduced = useMotionPreference();
  const quiet = reduced || (typeof document !== 'undefined' && document.documentElement.dataset.motionIntent !== 'pointer');
  const heldReady = motionFeaturesReadySync();
  // Override only this transition's mount-time OS snapshot. `quiet` tracks
  // the live OS/Settings preference; children keep their normal context.
  const heldTransition: AnimationOptions = quiet
    ? { reduceMotion: false, duration: 0 }
    : { reduceMotion: false, type: 'spring', ...SPRING.sheet, opacity: { duration: DUR.state / 1000 } };
  const trapRef = useFocusTrap(open, dismissable ? onEscape ?? onClose : undefined, returnFocusTo);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const settling = useRef<{ stop(): void } | null>(null);
  useEffect(() => () => settling.current?.stop(), [open]);

  /* Where the dialog grows from: the control that had focus before it opened,
     so the panel appears to come out of what you pressed. Centre is only the
     fallback for a sheet with no source (deep link, error, first paint). */
  const triggerRef = useRef<HTMLElement | null>(null);
  const [origin, setOrigin] = useState<string | undefined>(undefined);
  /** >=sm: a centred dialog may scale; below it the panel slides from the bottom edge. */
  const [desktop, setDesktop] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 640px)');
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // While closed, remember the last focused control: that is the trigger.
  // Safari leaves focus on <body> after a click, and then the origin simply
  // stays undefined, which means centre.
  useEffect(() => {
    if (open || typeof document === 'undefined') return;
    const remember = () => {
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body) triggerRef.current = active;
    };
    document.addEventListener('focusin', remember);
    return () => document.removeEventListener('focusin', remember);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const panelEl = panelRef.current;
    const trigger = triggerRef.current ?? (document.activeElement as HTMLElement | null);
    if (!panelEl || !trigger || trigger === document.body) { setOrigin(undefined); return; }
    const t = trigger.getBoundingClientRect();
    // offsetTop/Left ignore the transform motion writes, so the origin is
    // measured against where the panel settles, not where it flies in from.
    const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, 0), max));
    setOrigin(`${clamp(t.left + t.width / 2 - panelEl.offsetLeft, panelEl.offsetWidth)}px ${clamp(t.top + t.height / 2 - panelEl.offsetTop, panelEl.offsetHeight)}px`);
  }, [open]);
  /** Heights in px, mirrored into inline styles. Kept in a ref because they
   *  change per frame and must never trigger a React render. */
  const physics = useRef({ y: 0, max: restMax() });

  // The trap's ref object is what callers expect; keep it pointing at the
  // panel we actually render.
  const setPanel = useCallback(
    (node: HTMLDivElement | null) => {
      panelRef.current = node;
      (trapRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
    },
    [trapRef],
  );

  const paint = useCallback((nextY: number, nextMax: number) => {
    physics.current.y = nextY;
    physics.current.max = nextMax;
    const el = panelRef.current;
    if (!el) return;
    el.style.transform = nextY === 0 ? '' : `translate3d(0, ${nextY}px, 0)`;
    el.style.maxHeight = `${Math.round(nextMax)}px`;
  }, []);

  // Fresh sheet on every open: home position, resting height. Layout effect
  // so the resting cap is already painted on the first frame — a sheet that
  // paints full height and then shrinks is a visible flinch.
  useLayoutEffect(() => {
    if (!open) return;
    physics.current = { y: 0, max: restMax() };
    const el = panelRef.current;
    if (el) {
      settling.current?.stop();
      el.style.transform = '';
      el.style.maxHeight = `${physics.current.max}px`;
    }
    const bd = backdropRef.current;
    if (bd) bd.style.opacity = '';
  }, [open]);

  // Fixed sheets have no expanded drag state to preserve after a resize.
  useEffect(() => {
    if (!open || draggable) return;
    const resize = () => paint(0, restMax());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [open, draggable, paint]);

  useEffect(() => {
    if (!open) return;
    lockBodyScroll();
    return unlockBodyScrollSafely;
  }, [open]);

  /* ── drag ─────────────────────────────────────────────────────────────── */
  const gesture = useRef<{
    id: number;
    startY: number;
    startX: number;
    startT: number;
    startMax: number;
    /** Distance already travelled when the finger landed. Non-zero only when
     *  the sheet was caught mid-return, and the reason catching it does not
     *  jump: the drag continues from where the panel actually is on screen. */
    base: number;
    fromHandle: boolean;
    decided: boolean;
    ticked: boolean;
    /** The last ~120ms of finger positions. Release speed has to be read from
     *  HERE, not from the whole gesture: dividing the full travel by the full
     *  duration meant a quick drag that then rested under the thumb for half a
     *  second still released as a fling, and the sheet closed itself while the
     *  person was still deciding. */
    samples: { t: number; y: number }[];
  } | null>(null);

  useEffect(() => {
    if (!reduced) return;
    settling.current?.stop();
    settling.current = null;
    if (panelRef.current && !gesture.current) {
      panelRef.current.style.transform = '';
      physics.current.y = 0;
    }
  }, [reduced]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Reduced motion removes the release animation, not direct manipulation.
    if (!open || !draggable || gesture.current) return;
    // Mouse drags are text selection on desktop; the dialog dismisses with
    // the ✕, Escape or the backdrop instead.
    if (e.button !== 0) return;
    const panel = e.currentTarget;
    const target = e.target as HTMLElement;
    // The grab strip is the handle plus the band above the first row. A
    // 24px pill is a fine drawing and a terrible target: on a phone the
    // thumb lands a few pixels off it and the sheet feels stuck. Everything
    // in the top 56px that is not a control belongs to the gesture.
    const topZone = e.clientY - panel.getBoundingClientRect().top <= 44;
    const fromHandle = !!target.closest('[data-sheet-handle]') || topZone;
    // A control is a control even when it sits in the grab strip. The close
    // button lives in the top-right corner, which is inside the handle zone;
    // checking controls only OUTSIDE the strip meant a few pixels of finger
    // travel on the ✕ started dragging the whole sheet instead of dismissing
    // it — the sheet moved and the button never fired.
    if (
      target.closest('button, a, input, textarea, select, label, [role="switch"], [role="button"], [contenteditable="true"], [data-sheet-no-drag]')
    ) {
      return;
    }
    // A mouse drag across the sheet body is text selection, and stealing it
    // would break copying — but the handle exists only to be grabbed, so it
    // drags with a mouse too. Refusing every pointer that is not a finger is
    // why the drawers felt undraggable to anyone on a laptop.
    if (e.pointerType === 'mouse' && !fromHandle) return;
    const scroller = (panel.querySelector('[data-sheet-scroll]') as HTMLElement | null) ?? panel;
    const scrollable = scroller.scrollHeight > scroller.clientHeight + 2;
    // A body drag belongs to the content whenever the content can move.
    if (!fromHandle && scrollable && scroller.scrollTop > 0) return;

    /* Catch it mid-flight. A sheet that is springing home is a moving object,
       so the press has to freeze it where it is and adopt that offset as the
       new origin — otherwise the panel snaps to its resting place under the
       finger and the whole gesture restarts from zero. `pause` first (so the
       frame we read is the frame that is painted), then cancel so our own
       transform takes over; `m42` is the translateY framer wrote. */
    let base = 0;
    const el = panelRef.current;
    if (el) {
      // Stop both our release spring and any native transform animation before
      // reading the painted position. Neither may fight the held pointer.
      settling.current?.stop();
      settling.current = null;
      const moving = el.getAnimations();
      for (const a of moving) a.pause();
      // Read BEFORE cancelling the CSS transition, otherwise its painted
      // position is lost and a caught sheet jumps to the old destination.
      const painted = getComputedStyle(el);
      const t = painted.transform;
      base = t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0;
      const max = parseFloat(painted.maxHeight);
      for (const a of moving) a.cancel();
      el.style.transition = 'none';
      if (Number.isFinite(max)) physics.current.max = max;
      paint(base, physics.current.max);
    }

    gesture.current = {
      id: e.pointerId,
      startY: e.clientY,
      startX: e.clientX,
      startT: performance.now(),
      startMax: physics.current.max,
      base,
      fromHandle,
      decided: false,
      ticked: false,
      samples: [{ t: performance.now(), y: e.clientY }],
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    const raw = e.clientY - g.startY;
    // What the panel should be showing, including anything it had already
    // travelled when the finger arrived. Never above rest: there is no
    // content hiding above the sheet's home position.
    const dy = Math.max(0, g.base + raw);
    const dx = e.clientX - g.startX;

    // Keep the trailing window fed even before the gesture is decided: the
    // speed at the moment of release starts accruing from the first pixel.
    const now = performance.now();
    g.samples.push({ t: now, y: e.clientY });
    while (g.samples.length > 2 && now - g.samples[0].t > 140) g.samples.shift();

    if (!g.decided) {
      // Intent is decided on the SIGNED travel, not on `dy`: dy is clamped at
      // zero (a sheet can never sit above its home), so an upward pull read as
      // "no movement" and the gesture never started — which is why pulling a
      // sheet UP to see more never worked, even though the code below has a
      // whole branch for it.
      if (Math.abs(raw) < 7 && Math.abs(dx) < 7) return;
      // Horizontal intent (a swipe, a selection) is not a sheet drag. Neither
      // is pulling up from a body that has content above it to scroll.
      if (Math.abs(dx) > Math.abs(raw)) { gesture.current = null; return; }
      if (raw < 0 && !g.fromHandle) { gesture.current = null; return; }
      g.decided = true;
      const el = panelRef.current;
      if (el) {
        el.style.willChange = 'transform, max-height';
        // The browser's own pan has been cancelled, so nothing scrolls under
        // the finger for the rest of the gesture. Set here rather than on
        // pointerdown: doing it up front would swallow the taps and the
        // scrolls of anyone who never meant to drag.
        el.style.touchAction = 'none';
      }
      // Text selection during a drag is why a sheet can feel like a web page
      // in the middle of a gesture; the drag owns the pointer until release.
      if (el) el.style.userSelect = 'none';
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* unsupported */ }
    }

    if (raw < 0) {
      // Pull up: the top edge rises until the ceiling, then resists, so the
      // gesture never dead-ends hard against a limit. The resistance is extra
      // HEIGHT, never a negative translate: lifting the whole panel tore the
      // bottom edge off the screen bottom (the owner's "bottom lifts up and
      // content cuts" bug) — a sheet's bottom edge stays planted, always.
      const limit = fullMax();
      const want = g.startMax - raw;
      const el = panelRef.current;
      if (want <= limit) {
        if (el) el.style.minHeight = '';
        paint(0, want);
      } else {
        // The rubber is the sheet STRETCHING, not floating: pin its height to
        // the rubbered ceiling so the resistance is visible even when the
        // content is shorter than the panel — the empty band reads as elastic
        // material, exactly what a native sheet does past its last detent.
        const stretched = limit + rubberBand(want - limit, vh());
        if (el) el.style.minHeight = `${Math.round(stretched)}px`;
        paint(0, stretched);
      }
      return;
    }

    paint(dy, physics.current.max);
    const el = panelRef.current;
    const height = el?.offsetHeight || restMax();
    const dist = Math.min(160, Math.max(76, height * 0.3));
    const progress = Math.min(1, dy / dist);
    const bd = backdropRef.current;
    // The room dims as the sheet leaves, but it never goes fully transparent:
    // the page behind is still a page, and a backdrop that vanishes makes the
    // drag look like a bug in the scrim rather than a dismissal in progress.
    if (bd) bd.style.opacity = String(Math.max(0.16, 1 - progress * 0.84));
    // The pill stretches with the pull — the smallest possible confirmation
    // that the sheet is in the hand and the gesture is being read.
    const pill = el?.querySelector('[data-sheet-pill]') as HTMLElement | null;
    if (pill) {
      pill.style.transform = `scaleX(${1 + Math.min(0.55, progress * 0.55)})`;
      pill.style.opacity = String(0.45 + Math.min(0.35, progress * 0.35));
    }
    if (!g.ticked && progress >= 1) {
      g.ticked = true;
      hapticTick();
    } else if (g.ticked && progress < 0.9) {
      // Dragged back above the line: re-arm, so the tick always marks the
      // crossing rather than the first moment we happened to see it.
      g.ticked = false;
    }
  };

  const endGesture = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    gesture.current = null;
    const el = panelRef.current;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* fine */ }
    if (el) {
      el.style.willChange = '';
      el.style.touchAction = '';
      el.style.userSelect = '';
      const pill = el.querySelector('[data-sheet-pill]') as HTMLElement | null;
      if (pill) {
        pill.style.transform = '';
        pill.style.opacity = '';
      }
    }
    if (el) el.style.minHeight = '';
    if (!g.decided) return;

    const raw = e.clientY - g.startY;
    /* Release speed from the trailing window (≈90ms), so a deliberate drag
       that stops before letting go is not mistaken for a flick. */
    const now = performance.now();
    const from = g.samples.find((s) => now - s.t <= 100) ?? g.samples[0];
    const dt = Math.max(1, now - from.t);
    const velocity = (e.clientY - from.y) / dt; // px/ms, positive = downward
    /* Where a flick would coast to, not where the finger happened to stop.
       Without this a short, fast downward flick that released just above the
       threshold felt dead, and a nudge upward could never reach the ceiling.
       160ms of coast is the projection at ~0.998 deceleration over the
       distances a sheet actually travels. */
    const landed = Math.max(0, g.base + raw + velocity * 160);
    const bd = backdropRef.current;

    /* Release keeps the sampled speed. A new grab stops this same spring at
       its painted position; it never restarts an easing from the origin. */
    const settle = (node: HTMLElement | null, toY: number) => {
      if (!node) return;
      const painted = getComputedStyle(node).transform;
      const fromY = painted && painted !== 'none' ? new DOMMatrixReadOnly(painted).m42 : 0;
      // Start from where the finger left it, with no transition in the way.
      node.style.transition = 'none';
      node.style.transform = `translate3d(0, ${Math.round(fromY)}px, 0)`;
      if (reduced) {
        // No fling, no travel: land instantly. The close itself is an opacity
        // fade in the exit transition, so nothing is lost.
        node.style.transition = '';
        node.style.transform = toY === 0 ? '' : `translate3d(0, ${Math.round(toY)}px, 0)`;
        return;
      }
      settling.current?.stop();
      settling.current = animateWhenReady(fromY, toY, {
        type: 'spring', ...SPRING.sheet, velocity: velocity * 1000,
        onUpdate: value => { node.style.transform = `translate3d(0, ${value}px, 0)`; },
        onComplete: () => { settling.current = null; },
      });
    };

    const home = () => {
      if (!el) return;
      settle(el, 0);
      if (bd) {
        if (reduced) bd.style.opacity = '1';
        else animateWhenReady(bd, { opacity: 1 }, { duration: DUR.short / 1000 });
      }
      physics.current.y = 0;
    };

    if (cancelled) {
      home();
      if (el) el.style.maxHeight = `${g.startMax}px`;
      physics.current.max = g.startMax;
      return;
    }

    if (raw > 0 || g.base > 0) {
      const height = el?.offsetHeight || restMax();
      const threshold = Math.min(160, Math.max(76, height * 0.3));
      const fling = velocity > 0.5 && raw > 40;
      if (landed > threshold || fling) {
        onClose();
        return;
      }
      home();
      return;
    }

    // Pull-up release: past a third of the available growth it stays open
    // wider; a short nudge just springs back.
    const grew = physics.current.max - g.startMax;
    const room = fullMax() - g.startMax;
    const projected = grew + Math.abs(velocity) * 160;
    const next = (grew > Math.max(24, room * 0.35) || projected > room * 0.5) ? fullMax() : g.startMax;
    if (el) el.style.maxHeight = `${next}px`;
    physics.current.max = next;
    home();
  };

  const backdrop = (
    <m.div
      ref={backdropRef}
      className="absolute inset-0 bg-black/36"
      initial={{ opacity: 0 }}
      // A held sheet is mounted forever, so this must follow `open` —
      // otherwise the dim wash stays painted over the app while the sheet is
      // shut.
      animate={{ opacity: open ? 1 : 0 }}
      exit={{ opacity: 0 }}
      style={{ pointerEvents: open ? undefined : 'none' }}
      transition={{ duration: quiet ? 0 : DUR.short / 1000 }}
      onClick={open && dismissable ? onClose : undefined}
    />
  );

  const panelClass = [
    'relative w-full bg-apple-canvas dark:bg-surface-dark border border-apple-divider/60 dark:border-white/[0.08] shadow-sheet sm:shadow-2xl',
    'rounded-t-[24px] sm:rounded-[24px]',
    // touch-pan-y + overscroll-contain on BOTH presentations: without them a
    // downward pull from the top of the sheet turns into the browser's own
    // rubber-band / pull-to-refresh, the pointer stream is cancelled, and the
    // drag dies halfway. The sheet owns its vertical gesture.
    scroll === 'panel'
      ? 'p-5 sm:p-6 pb-[max(env(safe-area-inset-bottom),20px)] sm:pb-6 overflow-y-auto overscroll-contain touch-pan-y'
      : 'flex flex-col overflow-hidden overscroll-contain touch-pan-y pb-[max(env(safe-area-inset-bottom),14px)] sm:pb-0',
    panelClassName ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const inner = (
    <>
      {/* Drag handle. Its hit area is the full width of the sheet and taller
          than the pill (data-sheet-handle), so "grab the sheet" works even
          when the thumb lands beside the line — and it is the one region
          where a drag can never be mistaken for a scroll. */}
      <div
        data-sheet-handle
        aria-hidden
        className="shrink-0 flex justify-center items-end pt-4 pb-3 cursor-grab select-none active:cursor-grabbing touch-none sm:pt-3 sm:pb-2"
      >
        <span
          data-sheet-pill
          className="w-9 h-1 rounded-full bg-black/20 dark:bg-white/25"
        />
      </div>
      {closeButton && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          data-sheet-no-drag
          className="absolute top-3 right-3 z-10 w-11 h-11 rounded-full flex items-center justify-center text-apple-ink-muted hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity]"
        >
          <AlloSymbol name="close" size={16} />
        </button>
      )}
      {children}
    </>
  );

  // The panel is a plain element: the outer motion node owns enter/exit and
  // this one owns the finger. Keeping them separate is what lets a drag start
  // mid-animation without the two writing to the same transform.
  const panel = (held: boolean) => (
    <div
      ref={setPanel}
      role="dialog"
      // Only a dialog that is actually open is modal; a held (closed) sheet must
      // not announce itself as one.
      aria-modal={open || undefined}
      aria-label={label}
      aria-labelledby={labelledBy}
      // The dialog itself is where focus starts: a screen reader announces
      // "dialog, Settings" straight away and nothing inside gets a ring of
      // focus the user never asked for. Tab moves into the content.
      data-autofocus
      tabIndex={-1}
      style={{ maxHeight: physics.current.max, maxWidth }}
      className={cn(panelClass, 'outline-none')}
      data-testid={testId}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endGesture(e, false)}
      onPointerCancel={(e) => endGesture(e, true)}
    >
      {inner}
    </div>
  );

  if (keepMounted) {
    return createPortal(
      <div
        className="fixed inset-0 flex items-end justify-center sm:items-center sm:p-6"
        // Quiet dismissal hides at the React commit, not Motion's next frame.
        style={{ zIndex: z, pointerEvents: open ? undefined : 'none', display: !open && quiet ? 'none' : undefined }}
        aria-hidden={open ? undefined : true}
        inert={!open ? true : undefined}
        data-held={open ? undefined : 'closed'}
      >
        {backdrop}
        <m.div
          className="w-full flex justify-center sm:block"
          initial={heldReady ? { y: '100%', opacity: 0, visibility: 'hidden' } : false}
          animate={heldReady ? {
            y: open ? 0 : '100%', opacity: open ? 1 : 0, scale: 1,
            visibility: 'visible',
            transitionEnd: { visibility: open ? 'visible' : 'hidden' },
          } : undefined}
          transition={heldTransition}
          // A cold held surface must not wait invisibly for its animator.
          style={heldReady ? { maxWidth } : { maxWidth, transform: open ? 'none' : 'translateY(100%)', opacity: open ? 1 : 0, visibility: open ? 'visible' : 'hidden' }}
        >
          {panel(true)}
        </m.div>
      </div>,
      typeof document !== 'undefined' ? document.body : null,
    );
  }

  return createPortal(
    <AnimatePresence>
      {open && (
        <MotionSurface className="fixed inset-0 flex items-end justify-center sm:items-center sm:p-6" style={{ zIndex: z }} initial={false}>
          {backdrop}
          <MotionSurface
            className="w-full flex justify-center sm:block"
            initial={reduced
              ? { opacity: 0 }
              : { y: desktop ? 10 : '100%', opacity: 0, scale: desktop ? 0.98 : 1 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={reduced
              ? { opacity: 0 }
              : { y: desktop ? 8 : '100%', opacity: 0, scale: desktop ? 0.98 : 1 }}
            transition={{ type: 'spring', ...SPRING.sheet, opacity: { duration: DUR.state / 1000 } }}
            style={{ maxWidth, transformOrigin: desktop ? origin : 'bottom center' }}
          >
            {panel(false)}
          </MotionSurface>
        </MotionSurface>
      )}
    </AnimatePresence>,
    typeof document !== 'undefined' ? document.body : null,
  );
}
