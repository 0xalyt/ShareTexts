/** Long-press detector shared by the row render paths: 500ms hold (touch or
 *  mouse) fires onLongPress once; any move >8px cancels (a scroll, not a
 *  hold). The click right after a long-press is swallowed so it can't
 *  trigger whatever the tap would have (viewer open, etc.). Extracted from
 *  MessageCard so the gesture gates can exercise the exact production hook. */
import { useRef } from 'react';
import type * as React from 'react';

export function useLongPress(onLongPress?: (id: string) => void, id?: string) {
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const clear = () => {
    if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; }
    startRef.current = null;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (!onLongPress || id === undefined) return;
    firedRef.current = false;
    startRef.current = { x: e.clientX, y: e.clientY };
    timerRef.current = window.setTimeout(() => {
      firedRef.current = true;
      onLongPress(id);
    }, 500);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (timerRef.current === null || !startRef.current) return;
    if (Math.hypot(e.clientX - startRef.current.x, e.clientY - startRef.current.y) > 8) clear();
  };
  const onPointerUp = () => clear();
  const onClickCapture = (e: React.MouseEvent) => {
    if (firedRef.current) { e.preventDefault(); e.stopPropagation(); firedRef.current = false; }
  };
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: clear, onDragStart: clear, onClickCapture };
}
