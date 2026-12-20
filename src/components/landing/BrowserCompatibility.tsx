import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useI18n } from '../../lib/i18n';

// Every mark renders in its true official brand colors (no monochrome/gray fill).
// Arc is removed (discontinued); Dia and Orion join the modern browser lineup.
const BROWSERS = [
  ['chrome.svg', 'Chrome'],
  ['safari.svg', 'Safari'],
  ['firefox.svg', 'Firefox'],
  ['edge.svg', 'Edge'],
  ['brave.svg', 'Brave'],
  ['dia.svg', 'Dia'],
  ['zen-browser.svg', 'Zen Browser'],
  ['orion.svg', 'Orion'],
  ['samsung-internet.svg', 'Samsung Internet'],
  ['opera.svg', 'Opera'],
  ['opera-gx.svg', 'Opera GX'],
  ['vivaldi.svg', 'Vivaldi'],
  ['duckduckgo.svg', 'DuckDuckGo'],
  ['librewolf.svg', 'LibreWolf'],
  ['floorp.svg', 'Floorp'],
  ['chromium.svg', 'Chromium'],
  // Tor ships as a PNG: no full-color SVG of the onion mark exists in any
  // license-clean collection. 128px source, 12 KB, crisp at the 104px render.
  ['tor.png', 'Tor Browser'],
] as const;

const DESKTOP_SPEED_PX_PER_MS = 0.048;
const MOBILE_SPEED_PX_PER_MS = 0.038;
const MAX_FLICK_PX_PER_MS = 3.2;

function wrapOffset(value: number, cycle: number): number {
  if (cycle <= 0) return 0;
  return ((value % cycle) + cycle) % cycle;
}

/** Real browser marks in full official colors, not endorsements.
 * Runs infinitely via GPU-composited translate3d, while letting visitors drag,
 * flick, or horizontally scrub with touch, cursor, or trackpad; on release it
 * glides smoothly back into the endless loop from that exact position. */
export function BrowserCompatibility() {
  const { t } = useI18n();
  const marqueeRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const firstListRef = useRef<HTMLUListElement>(null);

  const offsetRef = useRef(0);
  const cycleRef = useRef(0);
  const velocityRef = useRef(DESKTOP_SPEED_PX_PER_MS);
  const reducedMotionRef = useRef(false);
  const draggingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const lastXRef = useRef(0);
  const lastMoveTimeRef = useRef(0);

  useEffect(() => {
    const marquee = marqueeRef.current;
    const track = trackRef.current;
    const firstList = firstListRef.current;
    if (!marquee || !track || !firstList) return;

    const motionQuery = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    reducedMotionRef.current = Boolean(motionQuery?.matches);

    const getBaseSpeed = () => (
      reducedMotionRef.current
        ? 0
        : (window.innerWidth < 640 ? MOBILE_SPEED_PX_PER_MS : DESKTOP_SPEED_PX_PER_MS)
    );

    const measureCycle = () => {
      const width = firstList.getBoundingClientRect().width;
      if (width > 0) {
        cycleRef.current = width;
        offsetRef.current = wrapOffset(offsetRef.current, width);
        track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
      }
    };

    measureCycle();
    velocityRef.current = getBaseSpeed();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureCycle) : null;
    ro?.observe(firstList);

    // Non-passive wheel listener so horizontal trackpad swipes & Shift+wheel
    // scrub the marquee cleanly without hijacking vertical page scroll.
    const onWheel = (event: WheelEvent) => {
      const horizontalDelta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
        ? event.deltaX
        : (event.shiftKey && event.deltaY !== 0 ? event.deltaY : 0);
      if (!horizontalDelta) return;
      event.preventDefault();
      const cycle = cycleRef.current || firstList.getBoundingClientRect().width;
      if (cycle <= 0) return;
      cycleRef.current = cycle;
      offsetRef.current = wrapOffset(offsetRef.current + horizontalDelta, cycle);
      velocityRef.current = reducedMotionRef.current
        ? 0
        : Math.max(-MAX_FLICK_PX_PER_MS, Math.min(MAX_FLICK_PX_PER_MS, horizontalDelta / 22));
      track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
    };
    marquee.addEventListener('wheel', onWheel, { passive: false });

    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      if (reducedMotionRef.current) {
        rafId = 0;
        velocityRef.current = 0;
        return;
      }
      const dt = Math.min(now - lastTime, 64);
      lastTime = now;

      if (!draggingRef.current) {
        const cycle = cycleRef.current || firstList.getBoundingClientRect().width;
        if (cycle > 0) {
          cycleRef.current = cycle;
          const base = getBaseSpeed();
          const blend = 1 - Math.exp(-dt * 0.0042);
          velocityRef.current += (base - velocityRef.current) * blend;
          offsetRef.current = wrapOffset(offsetRef.current + velocityRef.current * dt, cycle);
          track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (reducedMotionRef.current || rafId) return;
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const onMotionChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
      if (event.matches) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        velocityRef.current = 0;
      } else {
        velocityRef.current = getBaseSpeed();
        startLoop();
      }
    };
    motionQuery?.addEventListener('change', onMotionChange);

    startLoop();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      motionQuery?.removeEventListener('change', onMotionChange);
      marquee.removeEventListener('wheel', onWheel);
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const marquee = marqueeRef.current;
    if (!marquee) return;
    draggingRef.current = true;
    activePointerIdRef.current = event.pointerId;
    lastXRef.current = event.clientX;
    lastMoveTimeRef.current = performance.now();
    velocityRef.current = 0;
    marquee.dataset.dragging = 'true';
    try {
      marquee.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic pointer events without an active pointerId.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || activePointerIdRef.current !== event.pointerId) return;
    const track = trackRef.current;
    const firstList = firstListRef.current;
    if (!track || !firstList) return;

    const now = performance.now();
    const dx = event.clientX - lastXRef.current;
    const dt = Math.max(now - lastMoveTimeRef.current, 1);
    lastXRef.current = event.clientX;
    lastMoveTimeRef.current = now;

    const cycle = cycleRef.current || firstList.getBoundingClientRect().width;
    if (cycle <= 0) return;
    cycleRef.current = cycle;

    offsetRef.current = wrapOffset(offsetRef.current - dx, cycle);
    if (reducedMotionRef.current) {
      velocityRef.current = 0;
    } else {
      const instantVelocity = Math.max(-MAX_FLICK_PX_PER_MS, Math.min(MAX_FLICK_PX_PER_MS, -dx / dt));
      velocityRef.current = velocityRef.current * 0.45 + instantVelocity * 0.55;
    }
    track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || activePointerIdRef.current !== event.pointerId) return;
    draggingRef.current = false;
    activePointerIdRef.current = null;
    const marquee = marqueeRef.current;
    if (marquee) {
      delete marquee.dataset.dragging;
      try {
        if (marquee.hasPointerCapture(event.pointerId)) {
          marquee.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if capture was already released.
      }
    }
    if (reducedMotionRef.current) {
      velocityRef.current = 0;
      return;
    }
    // If pointer was held still before releasing, resume gentle loop speed right away.
    if (performance.now() - lastMoveTimeRef.current > 80) {
      velocityRef.current = window.innerWidth < 640 ? MOBILE_SPEED_PX_PER_MS : DESKTOP_SPEED_PX_PER_MS;
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const track = trackRef.current;
    const firstList = firstListRef.current;
    if (!track || !firstList) return;
    let delta = 0;
    if (event.key === 'ArrowRight') delta = 176;
    else if (event.key === 'ArrowLeft') delta = -176;
    else if (event.key === 'Home') delta = -offsetRef.current;
    else return;

    event.preventDefault();
    const cycle = cycleRef.current || firstList.getBoundingClientRect().width;
    if (cycle <= 0) return;
    cycleRef.current = cycle;
    offsetRef.current = event.key === 'Home' ? 0 : wrapOffset(offsetRef.current + delta, cycle);
    velocityRef.current = reducedMotionRef.current
      ? 0
      : (window.innerWidth < 640 ? MOBILE_SPEED_PX_PER_MS : DESKTOP_SPEED_PX_PER_MS);
    track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
  };

  return (
    <section className="landing-browsers w-full" aria-labelledby="browsers-title">
      <div className="landing-browser-head">
        <h2 id="browsers-title">{t('home.browser.heading')}</h2>
      </div>
      {/* Always-looping AND interactive: drag/flick with mouse or touch, or
          scrub horizontally with a trackpad or arrow keys; releasing glides back
          into the endless loop from the exact release point with zero jump back. */}
      <div
        ref={marqueeRef}
        className="landing-browser-marquee"
        dir="ltr"
        role="region"
        aria-label={t('home.browsers')}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div ref={trackRef} className="landing-browser-track">
          {/* Three sets cover the widest lane even at the last loop frame:
              two sets alone leave a gap when one set is narrower than it. */}
          {[0, 1, 2].map(copy => (
            <ul
              key={copy}
              ref={copy === 0 ? firstListRef : undefined}
              className="landing-browser-list"
              aria-label={copy ? undefined : t('home.browsers')}
              aria-hidden={copy > 0 || undefined}
            >
              {BROWSERS.map(([file, name]) => (
                <li key={file}>
                  <img
                    src={`/browsers/${file}`}
                    width="104"
                    height="104"
                    decoding="async"
                    draggable={false}
                    alt={copy ? '' : name}
                  />
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </section>
  );
}
