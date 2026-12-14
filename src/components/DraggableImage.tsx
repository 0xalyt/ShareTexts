import React, { useCallback, useState } from 'react';
import { startFileDragOut } from '../lib/dragOut';

/**
 * DraggableImage — a shared image you can drag out of the browser.
 *
 * Populates DataTransfer synchronously inside `dragstart` (a real File via
 * `dataTransfer.items.add` from the tracked Blob, plus Chromium `DownloadURL`
 * for OS file managers and desktop apps) and marks the drag as internal so
 * ShareTexts' own drop zones do not hijack it.
 */
export function DraggableImage({
  src,
  name,
  mimeType,
  blob,
  className,
  style,
  onLoad,
  onError,
  onDragStart: onDragStartProp,
  onDragEnd: onDragEndProp,
}: {
  src: string;
  name: string;
  mimeType?: string;
  blob?: Blob | null;
  className?: string;
  style?: React.CSSProperties;
  onLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  onError?: () => void;
  onDragStart?: (e: React.DragEvent<HTMLImageElement>) => void;
  onDragEnd?: (e: React.DragEvent<HTMLImageElement>) => void;
}) {
  const [dragState, setDragState] = useState<'idle' | 'dragging'>('idle');

  // Prepare the draggable File as soon as the bytes exist — before any
  // drag can start. The drag store's read/write window is the dragstart
  // dispatch alone, so this fetch can never live inside the handler.
  useEffect(() => {
    let dead = false;
    fileRef.current = null;
    fetch(src)
      .then((res) => res.blob())
      .then((blob) => {
        if (dead) return;
        const file = blob.type ? blob : new Blob([blob], { type: 'application/octet-stream' });
        const ext = (blob.type.split('/')[1] || 'bin').split('+')[0];
        const fileName = /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${ext}`;
        fileRef.current = 'name' in file ? (file as File) : new File([file], fileName, { type: file.type || 'application/octet-stream' });
      })
      .catch(() => { /* offline/dead blob — the string fallbacks still drag */ });
    return () => { dead = true; };
  }, [src, name]);

  const onDragStart = useCallback((e: React.DragEvent<HTMLImageElement>) => {
    startFileDragOut(e, { url: src, name, mimeType, blob });
    setDragState('dragging');
    onDragStartProp?.(e);
  }, [src, name, mimeType, blob, onDragStartProp]);

  const onDragEnd = useCallback((e: React.DragEvent<HTMLImageElement>) => {
    setDragState('idle');
    onDragEndProp?.(e);
  }, [onDragEndProp]);

  return (
    <img
      src={src}
      alt={name}
      draggable
      className={className}
      style={style}
      onLoad={onLoad}
      onError={onError}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      data-drag-state={dragState}
    />
  );
}
