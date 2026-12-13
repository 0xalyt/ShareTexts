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
