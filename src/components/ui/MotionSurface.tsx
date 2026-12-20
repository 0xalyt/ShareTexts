import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { m, useIsPresent, type DOMKeyframesDefinition } from 'motion/react';
import { animateWhenReady, motionFeaturesReadySync } from '../../lib/motionFeatureLoader';
import { useMotionPreference } from '../../lib/useMotionPreference';
import { usePointerMotionIntent } from '../../lib/motionIntent';
import { DUR, EASE } from '../../lib/motion/tokens';

/** Structural motion belongs to the opening action, not a later pointer
 * event. Exiting surfaces may remain visible, but never own input or focus. */
export const MotionSurface = React.forwardRef<HTMLDivElement, React.ComponentProps<typeof m.div>>(
  function MotionSurface({ style, initial, exit, transition, ...props }, ref) {
    const present = useIsPresent();
    const reduced = useMotionPreference();
    const pointerIntent = usePointerMotionIntent();
    const [pointerEntry] = useState(() => pointerIntent);
    // Features not ready at mount means any hidden initial state would be a
    // static prison — the animation that clears it cannot start. Degrade to
    // visible; the entrance animation is a luxury of the warm path.
    const [featuresReadyAtMount] = useState(() => motionFeaturesReadySync());
    const quiet = reduced || !pointerEntry || !pointerIntent;
    // Keyboard actions remain instant. Pointer-opened surfaces retain a
    // short dissolve under reduced motion, never travel or scale.
    const dissolve = reduced && pointerEntry && pointerIntent;
    const reducedInitial = initial && typeof initial === 'object' && !Array.isArray(initial) && 'opacity' in initial
      ? { opacity: initial.opacity } : false;
    const element = useRef<HTMLDivElement>(null);
    const wasQuiet = useRef(quiet);
    useImperativeHandle(ref, () => element.current!, []);
    useEffect(() => {
      const becameQuiet = quiet && !wasQuiet.current;
      wasQuiet.current = quiet;
      // Changing a transition doesn't interrupt an already-running animation
      // whose target is unchanged. Settle that same visual element explicitly.
      if (becameQuiet && present && element.current && props.animate && typeof props.animate === 'object' && !Array.isArray(props.animate) && !('start' in props.animate)) {
        animateWhenReady(element.current, props.animate as DOMKeyframesDefinition, { duration: 0 }).complete();
      }
    }, [quiet, present, props.animate]);
    return (
      <m.div
        {...props}
        ref={element}
        data-motion-entry={pointerEntry ? 'pointer' : 'quiet'}
        initial={!featuresReadyAtMount ? false : dissolve ? reducedInitial : quiet ? false : initial}
        exit={exit === undefined ? undefined : dissolve ? { opacity: 0 } : quiet ? { opacity: 0, transition: { duration: 0 } } : exit}
        transition={dissolve ? { duration: DUR.micro / 1000, ease: EASE.out } : quiet ? { duration: 0 } : transition}
        inert={!present || props.inert}
        style={{ ...style, pointerEvents: present ? style?.pointerEvents : 'none' }}
      />
    );
  },
);
