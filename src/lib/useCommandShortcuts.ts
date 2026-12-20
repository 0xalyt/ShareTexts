import { useEffect } from 'react';
import { hasOpenLayer } from './layers';

type CommandShortcuts = {
  cmdOpen: boolean;
  showSettings: boolean;
  openCommandBar(): void;
  setCmdOpen(open: boolean): void;
  openSettings(): void;
};

/** Always mounted by the host; the lazy palette cannot own its first opener. */
export function useCommandShortcuts({ cmdOpen, showSettings, openCommandBar, setCmdOpen, openSettings }: CommandShortcuts) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        // Settings may be replaced; other modal flows retain their keyboard.
        if (!cmdOpen && hasOpenLayer() && !showSettings) return;
        e.preventDefault();
        if (cmdOpen) setCmdOpen(false);
        else openCommandBar();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === ',' && !hasOpenLayer()) {
        e.preventDefault();
        openSettings();
      } else if (e.key === '?' && !e.ctrlKey && !e.metaKey && !cmdOpen && !hasOpenLayer()) {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
        e.preventDefault();
        openCommandBar();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cmdOpen, showSettings, openCommandBar, setCmdOpen, openSettings]);
}
