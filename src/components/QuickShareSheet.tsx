import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { OverlaySheet } from './OverlaySheet';
import { useI18n } from '../lib/i18n';
import { visibleByTestId } from '../lib/visibleByTestId';

const QuickShareBridgeCard = lazy(() => import('./QuickShareBridgeCard').then(m => ({ default: m.QuickShareBridgeCard })));

export function useQuickSharePanel() {
  const [open, setOpen] = useState(false);
  const mounted = useRef(false);
  if (open) mounted.current = true;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const returnFocus = useCallback(() => returnFocusRef.current ?? visibleByTestId('home-quickshare'), []);
  const openPanel = useCallback((trigger: HTMLElement | null) => {
    returnFocusRef.current = trigger;
    setOpen(true);
  }, []);
  return { open, mounted, returnFocus, openPanel, closePanel: useCallback(() => setOpen(false), []) };
}

export function QuickShareSheet({ open, onClose, returnFocusTo }: {
  open: boolean;
  onClose: () => void;
  returnFocusTo: () => HTMLElement | null;
}) {
  const { t } = useI18n();
  return (
    <Suspense fallback={null}>
      <OverlaySheet open={open} onClose={onClose} label={t('quickshare.title')} labelledBy="quickshare-panel-title" maxWidth={420} testId="quickshare-panel" returnFocusTo={returnFocusTo}>
        <div className="flex flex-col">
          <div className="mb-3 flex items-center justify-between gap-3 pr-9">
            <h2 id="quickshare-panel-title" className="text-[20px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">{t('quickshare.title')}</h2>
          </div>
          <QuickShareBridgeCard />
        </div>
      </OverlaySheet>
    </Suspense>
  );
}
