import { OverlaySheet } from './OverlaySheet';
import { QuickShareBridgeCard } from './QuickShareBridgeCard';
import { useI18n } from '../lib/i18n';

export function QuickShareSheet({ open, onClose, returnFocusTo }: {
  open: boolean;
  onClose: () => void;
  returnFocusTo: () => HTMLElement | null;
}) {
  const { t } = useI18n();
  return (
    <OverlaySheet open={open} onClose={onClose} label={t('quickshare.title')} labelledBy="quickshare-panel-title" maxWidth={420} testId="quickshare-panel" returnFocusTo={returnFocusTo}>
      <div className="flex flex-col">
        <div className="mb-3 flex items-center justify-between gap-3 pr-9">
          <h2 id="quickshare-panel-title" className="text-[20px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">{t('quickshare.title')}</h2>
        </div>
        <QuickShareBridgeCard />
      </div>
    </OverlaySheet>
  );
}
