import type { animate as motionAnimate } from 'motion/react';

type MotionFeatureModule = typeof import('./motionFeatures');

let featureModulePromise: Promise<MotionFeatureModule> | null = null;

function loadMotionFeatureModule(): Promise<MotionFeatureModule> {
  featureModulePromise ??= import('./motionFeatures');
  return featureModulePromise;
}

export function loadMotionFeatures(): Promise<MotionFeatureModule['default']> {
  return loadMotionFeatureModule().then((module) => module.default);
}

export interface DeferredAnimationControls {
  stop(): void;
  complete(): void;
}

/**
 * imperative animate(), without putting the hybrid animation engine in the
 * first-load graph. The returned controls are intentionally small: current
 * call sites only need to stop or immediately settle an animation. If the
 * feature chunk is already warm (the normal case after LazyMotion has run),
 * creation is effectively immediate; if it is not, cancellation still has the
 * same semantics because a stopped animation is never started.
 */
export function animateWhenReady(...args: Parameters<typeof motionAnimate>): DeferredAnimationControls {
  let controls: DeferredAnimationControls | null = null;
  let stopped = false;
  let completeOnStart = false;
  void loadMotionFeatureModule().then(({ animate }) => {
    if (stopped) return;
    controls = animate(...args);
    if (completeOnStart) controls.complete();
  }).catch(() => {
    // A missing motion chunk must not break the underlying control. Chunk
    // recovery owns the reload path; the interface simply settles without motion.
  });
  return {
    stop() {
      stopped = true;
      controls?.stop();
    },
    complete() {
      completeOnStart = true;
      controls?.complete();
    },
  };
}
