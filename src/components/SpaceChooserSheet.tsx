import { useEffect, useState } from 'react';
import { Clock, Link } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { recentSpaces } from '../lib/space/recent';
import { remainingShort } from '../lib/space/time';
import { AlloSymbol } from './AlloSymbol';
import { OverlaySheet } from './OverlaySheet';
import { ListRow } from './ui/ListRow';

/** The chooser and its countdown formatter load only after Space intent. */
export function SpaceChooserSheet({ open, onClose, onChoose, returnFocusTo }: {
  open: boolean;
  onClose(): void;
  onChoose(which: 'create' | 'join'): void;
  returnFocusTo(): HTMLElement | null;
}) {
  const { t, lang } = useI18n();
  const [recent, setRecent] = useState(() => { try { return recentSpaces(); } catch { return []; } });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  // Prune expired rows as their countdowns tick, just as the host did.
  useEffect(() => {
    const alive = recent.filter(r => now < r.expiresAt);
    if (alive.length !== recent.length) setRecent(alive);
  }, [now, recent]);
  return (
    <OverlaySheet open={open} onClose={onClose} label={t('space.entryTitle')} labelledBy="space-sheet-title" maxWidth={420} testId="space-sheet" returnFocusTo={returnFocusTo}>
      <div className="flex flex-col">
        <div className="mb-1 flex items-center justify-between gap-3 pr-9">
          <h2 id="space-sheet-title" className="text-[20px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">{t('space.entryTitle')}</h2>
        </div>
        <ListRow title={t('space.createCta')} subtitle={t('space.entryHint')} leading={<AlloSymbol name="plus" size={16} />} onClick={() => onChoose('create')} testId="space-sheet-create" />
        <ListRow title={t('space.joinTitle')} leading={<Link className="h-4 w-4" strokeWidth={1.6} aria-hidden />} onClick={() => onChoose('join')} testId="space-sheet-join" />
        {recent.map(r => (
          <ListRow
            key={r.spaceId}
            title={r.name}
            subtitle={t('space.closesIn', { time: remainingShort(r.expiresAt - now, lang) })}
            leading={<Clock className="h-4 w-4" strokeWidth={1.6} aria-hidden />}
            onClick={() => { window.location.href = `/space/${r.spaceId}`; }}
          />
        ))}
      </div>
    </OverlaySheet>
  );
}
