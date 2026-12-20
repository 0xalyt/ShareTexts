import { lazy, Suspense, useState } from 'react';
import { AlloSymbol } from '../AlloSymbol';
import { useI18n } from '../../lib/i18n';
import { FaqSection, type QA } from './FaqSection';
import type { FeatureDemoKind } from '../landing/FeatureLoopDemo';
export { BrowserCompatibility } from '../landing/BrowserCompatibility';

// Decorative below-fold micro-demos must not weigh down the first-use entry.
const FeatureLoopDemo = lazy(() => import('../landing/FeatureLoopDemo').then(module => ({ default: module.FeatureLoopDemo })));

/* ---------------------------------------------------------------------------
 * LandingSections — the scroll tail of the front door.
 *
 * Hero → four looping feature micro-demos with deep docs links → device
 * companies grid → browser marquee → FAQ → footer.
 * Every claim stays backed by PROTOCOL.md and docs/redesign/claims.md.
 * ------------------------------------------------------------------------- */

function SectionHead({ heading, id }: { heading: string; id?: string }) {
  return (
    <div className="landing-section-head mb-8 max-w-[560px]">
      <h2 id={id} className="st-h2 text-apple-ink dark:text-white">
        {heading}
      </h2>
    </div>
  );
}

/* ── How it works — looping visual micro-demos + deep docs links ─────────── */

const FEATURES: ReadonlyArray<{
  key: FeatureDemoKind;
  titleKey: 'home.how.room.title' | 'home.how.nearby.title' | 'home.how.spaces.title' | 'home.how.hop.title';
  bodyKey: 'home.how.room.body' | 'home.how.nearby.body' | 'home.how.spaces.body' | 'home.how.hop.body';
  docsHref: string;
}> = [
  { key: 'room', titleKey: 'home.how.room.title', bodyKey: 'home.how.room.body', docsHref: '/docs#transfer' },
  { key: 'nearby', titleKey: 'home.how.nearby.title', bodyKey: 'home.how.nearby.body', docsHref: '/docs#nearby' },
  { key: 'spaces', titleKey: 'home.how.spaces.title', bodyKey: 'home.how.spaces.body', docsHref: '/docs#spaces' },
  { key: 'hop', titleKey: 'home.how.hop.title', bodyKey: 'home.how.hop.body', docsHref: '/docs#hop' },
];

export function ThreeThings() {
  const { t } = useI18n();
  const [paused, setPaused] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  return (
    <section aria-labelledby="how-title" className="landing-story w-full py-16">
      <div className="landing-section-head-row">
        <SectionHead id="how-title" heading={t('home.how.eyebrow')} />
        <button
          type="button"
          className="landing-demo-toggle"
          onClick={() => setPaused(prev => !prev)}
        >
          {paused ? t('demo.handoff.play') : t('demo.handoff.pause')}
        </button>
      </div>
      <ol className="landing-proof" aria-label={t('home.how.eyebrow')} data-paused={paused ? 'true' : 'false'}>
        {FEATURES.map(({ key, titleKey, bodyKey, docsHref }) => (
          <li key={key} data-testid={`landing-proof-${key}`} className="landing-feature-card">
            <Suspense fallback={<div className="how-demo-stage" aria-hidden="true"><svg className="how-demo-svg" viewBox="0 0 360 220" aria-hidden="true" focusable="false" /></div>}>
              <FeatureLoopDemo feature={key} />
            </Suspense>
            <div className="landing-feature-copy">
              <h3>{t(titleKey)}</h3>
              <p>{t(bodyKey)}</p>
              <a href={docsHref} className="landing-feature-link">
                <span>{t('home.how.readDocs')}</span>
                <AlloSymbol name="right" />
              </a>
            </div>
          </li>
        ))}
      </ol>
      <p className="landing-privacy-line">{t('home.privacyLine')} <a href="/privacy">{t('nav.privacy')}</a></p>
    </section>
  );
}

/* ── FAQ — the seven questions that actually block a first transfer ────────
 *
 * The list is ordered the way a first-time visitor asks, not the way the
 * docs are organised: what is this → how do I use it → what does it cost →
 * will it work on MY device → where can I do this → is it safe → what can I
 * send. Everything that only matters once someone is already in a room (code
 * lifetime, relay internals, Temporary Spaces) lives in the docs, one click
 * away, instead of competing here.
 * ------------------------------------------------------------------------- */

export function LandingFaq() {
  const { t } = useI18n();
  // Include storage before the first transfer, not only in the docs.
  const items: QA[] = [
    { q: t('home.faq.q7'), a: t('home.faq.a7') },
    { q: t('home.faq.q2'), a: t('home.faq.a2') },
    { q: t('home.faq.q8'), a: t('home.faq.a8') },
    { q: t('home.faq.q3'), a: t('home.faq.a3') },
    { q: t('home.faq.q4'), a: t('home.faq.a4') },
    { q: t('home.faq.q6'), a: t('home.faq.a6') },
  ];
  return (
    <section aria-labelledby="faq-title" className="landing-faq w-full py-16">
      <h2 id="faq-title" className="st-h2">{t('home.faq.heading')}</h2>
      <div>
        <FaqSection items={items} hideLabel defaultOpen={0} className="landing-faq-list" />
        <a href="/docs" className="landing-text-action">
          {t('home.faq.more')}<AlloSymbol name="right" />
        </a>
      </div>
    </section>
  );
}
