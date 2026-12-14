import type { animate as motionAnimate } from 'motion/react';

type MotionFeatureModule = typeof import('./motionFeatures');

let featureModulePromise: Promise<MotionFeatureModule> | null = null;
let featureModuleReady = false;

function loadMotionFeatureModule(): Promise<MotionFeatureModule> {
  featureModulePromise ??= import('./motionFeatures').then((module) => {
    featureModuleReady = true;
    return module;
  });
  return featureModulePromise;
}

/**
 * Synchronous readiness of the motion feature bundle. Components whose
 * initial state HIDES content (opacity: 0 entrances) must degrade to
 * visible when this is false at mount: a lazy `m` element applies its
 * initial styles statically the moment it renders, but the animation that
 * would clear them cannot run until the feature chunk arrives — on a cold,
 * throttled first visit that gap is seconds of invisible interface. Motion
 * is the enhancement; visibility is the truth.
 */
export function motionFeaturesReadySync(): boolean {
  return featureModuleReady;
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
