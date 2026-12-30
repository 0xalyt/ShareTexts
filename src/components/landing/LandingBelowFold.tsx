import { IntentField } from '../IntentField';
import { RecentDevicesRow } from '../RecentDevicesRow';
import { BrowserCompatibility, LandingFaq, ThreeThings } from '../marketing/LandingSections';
import { DeviceCompanies } from './DeviceCompanies';
import { LandingActivity } from './LandingActivity';
import { LandingFooter } from './LandingFooter';
import { useI18n } from '../../lib/i18n';

/**
 * Everything below the landing's first screen. Kept in one lazy chunk so the
 * first interaction never waits for reassurance copy, browser tables, or the
 * grouped footer.
 */
export function LandingBelowFold({
  onCreate,
  onJoin,
  busy,
  onOpenNearby,
}: {
  onCreate: (text: string) => void;
  onJoin: (code: string) => void;
  busy: boolean;
  onOpenNearby: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {/* The scroll order follows the questions a first visit actually asks:
          what can I do here (the ways to share, right after the proof) →
          how does it work (three steps, one glance) → does it run here
          (browsers) → the remaining doubts (FAQ). The architecture stack and
          the platform lists moved to the docs, where the people who look
          for them look. */}
      <LandingActivity />
      <section className="landing-more w-full" aria-labelledby="more-ways-title">
        <h2 id="more-ways-title" className="st-h2">{t('home.moreWays')}</h2>
        <div>
          <div className="landing-shortcut w-full">
            <IntentField onCreate={onCreate} onJoin={onJoin} busy={busy} />
          </div>
          <div className="landing-utilities flex w-full flex-col" data-testid="home-rows">
            <RecentDevicesRow onOpen={onOpenNearby} />
          </div>
        </div>
      </section>
      {/* These sections keep their real height from the first layout. A
          content-visibility placeholder made the FAQ grow when the footer
          scrolled into view, which moved the language button out from under
          the click. Locale copy also changes each section's height, so one
          reserved size cannot stay honest. */}
      <ThreeThings />
      <DeviceCompanies />
      <BrowserCompatibility />
      <LandingFaq />
    </>
  );
}

export function LandingBelowFoldFooter() {
  return <LandingFooter />;
}
