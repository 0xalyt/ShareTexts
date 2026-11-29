import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const snapshot = () => typeof document !== 'undefined' && document.documentElement.dataset.motionIntent === 'pointer';
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

/** Live modality lets an in-flight surface settle on the first keypress,
 * rather than waiting for an unrelated component render. */
export const usePointerMotionIntent = () => useSyncExternalStore(subscribe, snapshot, () => false);

/** Keyboard paths are immediate. Pointer paths may spend a short motion
 * budget explaining the handoff. Page-lived, two passive event listeners;
 * only subscribed surfaces render when modality changes; no per-frame work. */
export function initMotionIntent() {
  const root = document.documentElement;
  const set = (value: 'keyboard' | 'pointer') => {
    if (root.dataset.motionIntent === value) return;
    root.dataset.motionIntent = value;
    listeners.forEach(notify => notify());
  };
  const pointer = () => set('pointer');
  const keyboard = () => set('keyboard');
  set('keyboard');
  window.addEventListener('pointerdown', pointer, { capture: true, passive: true });
  window.addEventListener('keydown', keyboard, { capture: true, passive: true });
  return () => {
    window.removeEventListener('pointerdown', pointer, true);
    window.removeEventListener('keydown', keyboard, true);
  };
}
