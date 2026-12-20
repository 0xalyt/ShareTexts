import { useEffect, useRef, useState } from 'react';
import { isInternalDragActive, onDragSessionReset } from './dragOut';

interface WindowDropPayload {
  files: File[];
  text: string;
}

interface UseWindowDropOptions {
  enabled: boolean;
  acceptFiles?: boolean;
  acceptText?: boolean;
  onDrop: (payload: WindowDropPayload) => void;
}

/**
 * Window-level drag-and-drop hook so the entire viewport is one responsive drop
 * target across Home, Rooms, and Spaces. Ignores same-window drags (drag-out)
 * and resets cleanly on dragleave(null), blur, Escape, or drop.
 */
export function useWindowDrop({
  enabled,
  acceptFiles = true,
  acceptText = true,
  onDrop,
}: UseWindowDropOptions): { active: boolean; itemCount: number } {
  const [state, setState] = useState({ active: false, itemCount: 0 });
  const depthRef = useRef(0);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    const reset = () => {
      depthRef.current = 0;
      setState(prev => (prev.active ? { active: false, itemCount: 0 } : prev));
    };
    if (!enabled) {
      reset();
      return;
    }

    const accepts = (dt: DataTransfer | null | undefined) => {
      const types = dt?.types;
      if (!types?.length) return false;
      return (acceptFiles && types.includes('Files'))
        || (acceptText && (types.includes('text/plain') || types.includes('text/uri-list')));
    };

    const unsubInternal = onDragSessionReset(reset);

    const onEnter = (e: DragEvent) => {
      if (isInternalDragActive() || !accepts(e.dataTransfer)) return;
      e.preventDefault();
      depthRef.current += 1;
      setState({ active: true, itemCount: e.dataTransfer?.items?.length || 0 });
    };

    const onOver = (e: DragEvent) => {
      if (isInternalDragActive() || !accepts(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      const itemCount = e.dataTransfer?.items?.length || 0;
      setState(p => (p.active && p.itemCount === itemCount ? p : { active: true, itemCount }));
    };

    const onLeave = (e: DragEvent) => {
      if (isInternalDragActive()) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0 || e.relatedTarget === null) reset();
    };

    const onWindowDrop = (e: DragEvent) => {
      if (isInternalDragActive()) return;
      const dt = e.dataTransfer;
      if (!accepts(dt)) { reset(); return; }
      e.preventDefault();
      reset();
      const files = acceptFiles && dt?.files ? Array.from(dt.files) : [];
      const uri = acceptText && dt
        ? (dt.getData('text/uri-list').split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#')) || '')
        : '';
      const rawPlain = acceptText && dt ? dt.getData('text/plain') : '';
      const text = acceptText && dt ? (uri || (rawPlain.trim() ? rawPlain : '')) : '';
      if (files.length || text) onDropRef.current({ files, text });
    };

    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') reset(); };

    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onWindowDrop);
    window.addEventListener('blur', reset);
    window.addEventListener('keydown', onKey);
    return () => {
      unsubInternal();
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onWindowDrop);
      window.removeEventListener('blur', reset);
      window.removeEventListener('keydown', onKey);
      reset();
    };
  }, [enabled, acceptFiles, acceptText]);

  return state;
}
