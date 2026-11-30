import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { motion, useMotionValue, useSpring } from 'motion/react';
import { SPRING } from '../../lib/motion/tokens';
import { useMotionPreference } from '../../lib/useMotionPreference';
import './interactive-art.css';

/** Keep the hit target still while the drawing follows the person. Motion
 * values update without React renders, and springs retarget on interruption. */
export function ArtInteraction({ size, className = '', label, onActivate, selected, disabled, children }: {
  size: number;
  className?: string;
  label?: string;
  onActivate?: () => void;
  selected?: boolean;
  disabled?: boolean;
  children: (state: { engaged: boolean; down: boolean; reduce: boolean }) => ReactNode;
}) {
  const reduce = useMotionPreference();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [down, setDown] = useState(false);
  const bounds = useRef<DOMRect | null>(null);
  const tiltX = useMotionValue(0);
  const tiltY = useMotionValue(0);
  const rotateX = useSpring(tiltX, SPRING.snap);
  const rotateY = useSpring(tiltY, SPRING.snap);
  const resetTilt = () => { tiltX.set(0); tiltY.set(0); };

  useEffect(() => {
    // Changing the system preference also stops a spring already in flight.
    if (reduce) { rotateX.jump(0); rotateY.jump(0); tiltX.set(0); tiltY.set(0); }
  }, [reduce, rotateX, rotateY, tiltX, tiltY]);

  const pointerEnter = (event: PointerEvent<HTMLElement>) => {
    // Trust the actual source: a tablet with a trackpad may still advertise
    // touch as its primary pointer. Touch itself must never latch a preview.
    if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
    bounds.current = event.currentTarget.getBoundingClientRect();
    setHovered(true);
  };
  const pointerMove = (event: PointerEvent<HTMLElement>) => {
    if (reduce || event.pointerType === 'touch' || !bounds.current) return;
    const rect = bounds.current;
    const x = Math.max(-0.5, Math.min(0.5, (event.clientX - rect.left) / rect.width - 0.5));
    const y = Math.max(-0.5, Math.min(0.5, (event.clientY - rect.top) / rect.height - 0.5));
    tiltX.set(-y * 6);
    tiltY.set(x * 6);
  };
  const pointerLeave = () => {
    bounds.current = null;
    setHovered(false);
    setDown(false);
    resetTilt();
  };
  const events = {
    onPointerEnter: pointerEnter,
    onPointerMove: pointerMove,
    onPointerLeave: pointerLeave,
    onPointerCancel: pointerLeave,
    onPointerDown: () => setDown(true),
    onPointerUp: () => setDown(false),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => { if (event.key === ' ' || event.key === 'Enter') setDown(true); },
    onKeyUp: () => setDown(false),
    onFocus: (event: FocusEvent<HTMLElement>) => setFocused(event.currentTarget.matches(':focus-visible')),
    onBlur: () => { setFocused(false); setDown(false); resetTilt(); },
  };
  const drawing = (
    <motion.span className="st-art-drawing" style={{ rotateX, rotateY, transformPerspective: 650 }}
      animate={{ scale: reduce ? 1 : down ? 0.98 : 1 }} transition={SPRING.snap}>
      {children({ engaged: hovered || focused || !!selected, down, reduce })}
    </motion.span>
  );
  const props = { ...events, className: `st-interactive-art ${className}`, style: { width: size, maxWidth: '100%' } };
  return onActivate ? (
    <button {...props} type="button" data-no-press aria-label={label} aria-pressed={selected} disabled={disabled}
      aria-busy={disabled || undefined} onClick={onActivate}>
      {drawing}
    </button>
  ) : <div {...props}>{drawing}</div>;
}
