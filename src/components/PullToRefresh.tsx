import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../lib/i18n';
import { haptic } from '../lib/haptics';

/**
 * PullToRefresh — native-feel pull-to-refresh for message threads.
 *
 *   · PULL      a clean circular progress arc fills 1:1 with the finger.
 *               Below the threshold the list moves literally with the thumb.
 *   · PAST      beyond the threshold the gesture goes rubber (0.5x), so the
 *               threshold cannot be tripped accidentally by a flick.
 *   · TICK      at the threshold the ring closes with one crisp tick and
 *               select haptic: the gesture is armed.
 *   · RELEASE   past the threshold, the arc spins and the list holds while
 *               `onRefresh` runs, then eases back smoothly (with FLIP for
 *               any newly arrived rows).
 *
 * Only arms at scrollTop === 0, only for touch and pen, and attaches passive
 * listeners so the scroller keeps its native physics.
 */

const THRESHOLD = 88;
const PAST_THRESHOLD = 0.5;
const MAX = 176;
const HOLD = 68;
const BOX = 36;
const ARC_R = 11;
const ARC_CIRCUMFERENCE = 2 * Math.PI * ARC_R;
const CALM = 'cubic-bezier(0.22, 1, 0.36, 1)';

type Phase = 'idle' | 'pulling' | 'ready' | 'busy' | 'settling';

export interface PullToRefreshProps {
  /** The scroll container the gesture listens to. */
  scroller: HTMLElement | null;
  /** The work. Resolve when it is done; a rejection reads as “nothing new”. */
  onRefresh: () => void | Promise<unknown>;
  /** Kept for callers that named the gesture; no longer rendered as a label. */
  label?: string;
  className?: string;
}

export function PullToRefresh({ scroller, onRefresh, className }: PullToRefreshProps) {
  const { t } = useI18n();
  const [pull, setPull] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');

  const pullRef = useRef(0);
  const phaseRef = useRef<Phase>('idle');
  const raf = useRef(0);
  const reduce = useRef(false);
  const ticked = useRef(false);
  const gesture = useRef({ active: false, id: -1, startY: 0 });
  const shifted = useRef(new Map<HTMLElement, string>());

  /** rAF-throttled pull: a finger can fire 120 moves a second, React should not. */
  const queue = useCallback((value: number) => {
    pullRef.current = value;
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      setPull(pullRef.current);
    });
  }, []);

  /**
   * Move the list under the indicator. Only the scroller's children are
   * touched (the indicator marks itself `data-ptr`), and every original inline
   * transform is put back, so nothing the host set is lost.
   */
  const shift = useCallback((px: number, animate = false) => {
    const el = scroller;
    if (!el) return;
    for (const kid of Array.from(el.children) as HTMLElement[]) {
      if (kid.dataset.ptr !== undefined) continue;
      if (!shifted.current.has(kid)) shifted.current.set(kid, kid.style.transform);
      kid.style.transition = animate ? `transform 360ms ${CALM}` : 'none';
      kid.style.transform = px ? `translate3d(0, ${px}px, 0)` : (shifted.current.get(kid) ?? '');
    }
    if (!px && animate) {
      window.setTimeout(() => {
        for (const kid of Array.from(el.children) as HTMLElement[]) {
          if (kid.dataset.ptr !== undefined) continue;
          if ((shifted.current.get(kid) ?? '') === '') kid.style.transform = '';
          kid.style.transition = '';
        }
        shifted.current.clear();
      }, 400);
    }
  }, [scroller]);

  const settleBack = useCallback(() => {
    if (phaseRef.current === 'idle') return;
    phaseRef.current = 'settling';
    setPhase('settling');
    shift(0, true);
    queue(0);
    window.setTimeout(() => {
      phaseRef.current = 'idle';
      setPhase('idle');
      ticked.current = false;
    }, reduce.current ? 0 : 340);
  }, [queue, shift]);

  const twoFrames = () => new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'undefined') return resolve();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

  const items = (): HTMLElement[] =>
    Array.from(scroller?.querySelectorAll<HTMLElement>('[data-pull-item]') ?? []);

  const buildIn = useCallback((fresh: HTMLElement[]) => {
    fresh.forEach((el, i) => {
      el.animate(
        [
          { opacity: 0, transform: 'translateY(8px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 360, easing: CALM, delay: i * 35, fill: 'backwards' },
      );
    });
  }, []);

  const runRefresh = useCallback(async () => {
    if (phaseRef.current === 'busy') return;
    phaseRef.current = 'busy';
    setPhase('busy');
    shift(HOLD, true);
    queue(HOLD);

    const before = new Map<string, number>();
    for (const el of items()) {
      const id = el.getAttribute('data-pull-item');
      if (id) before.set(id, el.getBoundingClientRect().top);
    }

    try {
      await onRefresh();
    } catch {
      /* treat rejection as nothing new */
    }

    await twoFrames();

    const fresh: HTMLElement[] = [];
    const glide: Array<{ el: HTMLElement; dy: number }> = [];
    for (const el of items()) {
      const id = el.getAttribute('data-pull-item');
      if (!id) continue;
      if (!before.has(id)) {
        fresh.push(el);
        continue;
      }
      const dy = el.getBoundingClientRect().top - (before.get(id) ?? 0);
      if (Math.abs(dy) > 1) glide.push({ el, dy });
    }

    if (!reduce.current) {
      if (fresh.length > 0) buildIn(fresh);
      for (const { el, dy } of glide) {
        el.animate(
          [{ transform: `translateY(${-dy}px)` }, { transform: 'translateY(0)' }],
          { duration: 360, easing: CALM, fill: 'backwards' },
        );
      }
    }

    phaseRef.current = 'settling';
    setPhase('settling');
    shift(0, true);
    queue(0);
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, reduce.current ? 0 : 380);
    });
    phaseRef.current = 'idle';
    setPhase('idle');
    ticked.current = false;
  }, [buildIn, onRefresh, queue, shift]);

  useEffect(() => {
    if (!scroller) return undefined;
    reduce.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return;
      if (phaseRef.current === 'busy' || phaseRef.current === 'settling') return;
      if (scroller.scrollTop > 0) return;
      gesture.current = { active: true, id: e.pointerId, startY: e.clientY };
    };

    const move = (e: PointerEvent) => {
      const g = gesture.current;
      if (!g.active || e.pointerId !== g.id) return;

      if (scroller.scrollTop > 0 || e.clientY - g.startY <= 0) {
        if (e.clientY - g.startY <= 0 && scroller.scrollTop <= 0) {
          if (pullRef.current !== 0) {
            queue(0);
            shift(0);
          }
          if (phaseRef.current === 'pulling' || phaseRef.current === 'ready') {
            phaseRef.current = 'idle';
            setPhase('idle');
            ticked.current = false;
          }
          return;
        }
        g.active = false;
        if (pullRef.current !== 0) settleBack();
        return;
      }

      const raw = Math.min(MAX, e.clientY - g.startY);
      const value = raw <= THRESHOLD ? raw : THRESHOLD + (raw - THRESHOLD) * PAST_THRESHOLD;
      queue(value);
      shift(value);

      const next: Phase = value >= THRESHOLD ? 'ready' : 'pulling';
      if (next !== phaseRef.current) {
        if (phaseRef.current === 'busy' || phaseRef.current === 'settling') return;
        phaseRef.current = next;
        setPhase(next);
        if (next === 'ready' && !ticked.current) {
          ticked.current = true;
          haptic('select');
        }
        if (next === 'pulling') ticked.current = false;
      }
    };

    const up = () => {
      const g = gesture.current;
      if (!g.active) return;
      g.active = false;
      if (phaseRef.current === 'ready') void runRefresh();
      else if (phaseRef.current === 'pulling') settleBack();
    };

    const cancel = () => {
      const g = gesture.current;
      if (!g.active) return;
      g.active = false;
      if (phaseRef.current === 'pulling' || phaseRef.current === 'ready') settleBack();
    };

    scroller.addEventListener('pointerdown', down, { passive: true });
    scroller.addEventListener('pointermove', move, { passive: true });
    scroller.addEventListener('pointerup', up, { passive: true });
    scroller.addEventListener('pointercancel', cancel, { passive: true });
    return () => {
      scroller.removeEventListener('pointerdown', down);
      scroller.removeEventListener('pointermove', move);
      scroller.removeEventListener('pointerup', up);
      scroller.removeEventListener('pointercancel', cancel);
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [queue, runRefresh, scroller, settleBack, shift]);

  useEffect(() => () => {
    const map = shifted.current;
    for (const [el, original] of map) {
      el.style.transform = original;
      el.style.transition = '';
    }
    map.clear();
  }, []);

  const progress = Math.max(0, Math.min(1, pull / THRESHOLD));
  const busy = phase === 'busy';
  const held = busy || phase === 'settling';
  const visible = pull > 2 || held;
  const arcFill = held ? 0.78 : progress * 0.92;
  const dashOffset = ARC_CIRCUMFERENCE * (1 - arcFill);

  return (
    <div
      data-ptr=""
      aria-hidden={!busy}
      className={`ptr${className ? ` ${className}` : ''}`}
      style={{
        opacity: visible ? Math.min(1, held ? 1 : progress * 1.35) : 0,
        transform: `translate3d(0, ${Math.max(0, pull / 2 - BOX / 2)}px, 0)`,
        transition: held ? `transform 360ms ${CALM}, opacity 200ms linear` : undefined,
      }}
    >
      <div
        className={`ptr__ring${phase === 'ready' ? ' ptr__ring--armed' : ''}`}
        style={{ width: BOX, height: BOX }}
      >
        <svg
          width={BOX}
          height={BOX}
          viewBox={`0 0 ${BOX} ${BOX}`}
          className={busy ? 'ptr__arc--spin' : undefined}
          style={{ transform: busy ? undefined : `rotate(${-90 + progress * 180}deg)` }}
          aria-hidden
        >
          <circle
            cx={BOX / 2}
            cy={BOX / 2}
            r={ARC_R}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.18}
            strokeWidth={2}
          />
          <circle
            cx={BOX / 2}
            cy={BOX / 2}
            r={ARC_R}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray={ARC_CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
          />
        </svg>
      </div>
      {busy && <span className="sr-only" role="status">{t('code.refresh')}</span>}
    </div>
  );
}

export default PullToRefresh;
