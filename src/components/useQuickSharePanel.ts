import { useCallback, useRef, useState } from 'react';
import { visibleByTestId } from '../lib/visibleByTestId';

export function useQuickSharePanel() {
  const [open, setOpen] = useState(false);
  const mounted = useRef(false);
  if (open) mounted.current = true;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const returnFocus = useCallback(() => returnFocusRef.current ?? visibleByTestId('home-nearby-quickshare'), []);
  const openPanel = useCallback((trigger: HTMLElement | null) => {
    returnFocusRef.current = trigger;
    setOpen(true);
  }, []);
  return { open, mounted, returnFocus, openPanel, closePanel: useCallback(() => setOpen(false), []) };
}
