import { Bookmark, Clock3, MonitorSmartphone, Settings } from 'lucide-react';
import { InlineDisclosure } from './InlineDisclosure';
import { ListRow } from './ListRow';
import { useI18n } from '../../lib/i18n';

/** Watermelon's gooey-menu idea: one compact handle opens related tools.
 * Keep the soft capsule, not the reference's debug data, blur or layout tween.
 * Reference: https://registry.watermelon.sh/r/gooey-menu.json */
export function HomeTools({ deviceHint, unread, savedLabel, onDevices, onSaved, onSpaces, onSettings }: {
  deviceHint: string; unread: number; savedLabel: string;
  onDevices: () => void; onSaved: (trigger: HTMLElement) => void;
  onSpaces: (trigger: HTMLElement) => void; onSettings: () => void;
}) {
  const { t } = useI18n();
  const hop = t('hop.title'), space = t('space.entryTitle'), settings = t('settings.title');
  return <nav aria-label={t('home.moreWays')} data-testid="home-tools" className="mt-4 w-full rounded-2xl bg-black/[0.035] px-4 dark:bg-white/[0.045]">
    <InlineDisclosure label={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">{`${hop} · ${t('nav.saved')} · ${space} · ${settings}`}{unread > 0 && <span className="text-[12px] tabular-nums text-ember-ink dark:text-ember" data-testid="home-hop-new">{t('hop.row.new', { count: unread })}</span>}</span>} testId="home-tools-toggle" defaultOpen={unread > 0}>
      <div className="pb-2" data-testid="home-tools-rows">
        <ListRow title={hop} subtitle={deviceHint} leading={<MonitorSmartphone className="h-4 w-4" aria-hidden />}
          onClick={onDevices} testId="home-hop" />
        <ListRow title={savedLabel} leading={<Bookmark className="h-4 w-4" aria-hidden />} onClick={event => onSaved(event.currentTarget)} testId="home-saved" />
        <ListRow title={space} subtitle={t('space.entryHint')} wrapSubtitle
          leading={<Clock3 className="h-4 w-4" aria-hidden />} onClick={event => onSpaces(event.currentTarget)} testId="home-space" />
        <ListRow title={settings} leading={<Settings className="h-4 w-4" aria-hidden />} onClick={onSettings} testId="home-settings" />
      </div>
    </InlineDisclosure>
  </nav>;
}
