import React, { useCallback, useEffect, useRef, useState } from 'react';

/**
 * DraggableImage — a received image you can DRAG OUT of the browser.
 *
 * Uses the DataTransferItem-based native file drag (Chromium + Safari).
 * The drag data store is writable ONLY while the dragstart handler itself
 * runs — anything added after it returns (inside a fetch .then, however
 * fast) silently never reaches the drop target. So the File is prepared
 * the moment the image arrives, before any drag can begin, and dragstart
 * only stashes what is already in hand. Until preparation finishes the
 * drag still carries the name/URL string fallbacks.
 */
export function DraggableImage({
  src,
  name,
  className,
  style,
  onLoad,
  onError,
}: {
  src: string;
  name: string;
  className?: string;
  style?: React.CSSProperties;
  onLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  onError?: () => void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const fileRef = useRef<File | null>(null);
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
    const dt = e.dataTransfer;
    if (!dt) return;
    const ready = fileRef.current;
    if (ready) {
      try {
        dt.items.add(ready);
        // The file sits at position 0 and the string fallbacks ride after
        // it — drop targets that take files take the file, the rest still
        // get something meaningful.
      } catch { /* Firefox: items.add during dragstart throws — falls back to text drag */ }
    }
    dt.setData('text/plain', name);
    dt.setData('text/uri-list', src);
    dt.effectAllowed = 'copy';
    setDragState('dragging');
    e.currentTarget.addEventListener('dragend', () => setDragState('idle'), { once: true });
  }, [src, name]);

  return (
    <img
      ref={imgRef}
      src={src}
      alt={name}
      draggable
      className={className}
      style={style}
      onLoad={onLoad}
      onError={onError}
      onDragStart={onDragStart}
      data-drag-state={dragState}
    />
  );
}
