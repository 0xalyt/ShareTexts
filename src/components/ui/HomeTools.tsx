import { Bookmark, Clock3, MonitorSmartphone, Settings, Share2, Users } from 'lucide-react';
import { InlineDisclosure } from './InlineDisclosure';
import { ListRow } from './ListRow';
import { useI18n } from '../../lib/i18n';

/** Watermelon's gooey-menu idea: one compact handle opens related tools.
 * Keep the soft capsule, not the reference's debug data, blur or layout tween.
 * Reference: https://registry.watermelon.sh/r/gooey-menu.json */
export function HomeTools({ deviceHint, unread, savedLabel, onDevices, onCircles, onSaved, onSpaces, onShareTarget, onSettings }: {
  deviceHint: string; unread: number; savedLabel: string;
  onDevices: () => void; onCircles: () => void; onSaved: (trigger: HTMLElement) => void;
  onSpaces: (trigger: HTMLElement) => void; onShareTarget: () => void; onSettings: () => void;
}) {
  const { t } = useI18n();
  const hop = t('hop.title'), circles = t('circles.title'), space = t('space.entryTitle'), shareSheet = t('shareTarget.navLabel'), settings = t('settings.title');
  return <nav aria-label={t('home.moreWays')} data-testid="home-tools" className="mt-4 w-full rounded-2xl bg-black/[0.035] px-4 dark:bg-white/[0.045]">
    <InlineDisclosure label={<span className="min-w-0 truncate">{`${hop} · ${circles} · ${t('nav.saved')} · ${space} · ${shareSheet} · ${settings}`}{unread > 0 && <span className="ml-2 text-[12px] tabular-nums text-ember-ink dark:text-ember" data-testid="home-hop-new">{t('hop.row.new', { count: unread })}</span>}</span>} testId="home-tools-toggle" defaultOpen={unread > 0}>
      <div className="pb-2" data-testid="home-tools-rows">
        <ListRow title={hop} subtitle={deviceHint} leading={<MonitorSmartphone className="h-4 w-4" aria-hidden />}
          onClick={onDevices} testId="home-hop" />
        <ListRow title={circles} subtitle={t('circles.rowHint')} leading={<Users className="h-4 w-4" aria-hidden />}
          onClick={onCircles} testId="home-circles" />
        <ListRow title={savedLabel} leading={<Bookmark className="h-4 w-4" aria-hidden />} onClick={event => onSaved(event.currentTarget)} testId="home-saved" />
        <ListRow title={space} subtitle={t('space.entryHint')} wrapSubtitle
          leading={<Clock3 className="h-4 w-4" aria-hidden />} onClick={event => onSpaces(event.currentTarget)} testId="home-space" />
        <ListRow title={shareSheet} subtitle={t('shareTarget.rowHint')} leading={<Share2 className="h-4 w-4" aria-hidden />}
          onClick={onShareTarget} testId="home-share-target" />
        <ListRow title={settings} leading={<Settings className="h-4 w-4" aria-hidden />} onClick={onSettings} testId="home-settings" />
      </div>
    </InlineDisclosure>
  </nav>;
}
