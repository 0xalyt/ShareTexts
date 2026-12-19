import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useI18n } from '../../lib/i18n';

// Desktop shows a website QR without creating a room or a Worker request.
// Phones load the same shared chunk only when requested.
const BROWSERS = [
  ['chrome', 'Chrome'], ['safari', 'Safari'], ['firefox', 'Firefox'],
  ['edge', 'Edge'], ['brave', 'Brave'], ['samsung-internet', 'Samsung Internet'],
  ['opera', 'Opera'], ['vivaldi', 'Vivaldi'],
] as const;

/** Real browser marks, not endorsements. Repeated sets are visual only;
 * reduced motion keeps one manually scrollable line, never an animated grid. */
export function BrowserCompatibility() {
  const { t } = useI18n();
  const trackId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let inView = true;
    const sync = () => setVisible(inView && !document.hidden);
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    if (observer) observer.observe(element);
    else sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  return (
    <section className="landing-browsers w-full" aria-labelledby="browsers-title">
      <div className="landing-browser-head">
        <h2 id="browsers-title">{t('home.browser.heading')}</h2>
        <button type="button" className="landing-quiet-button landing-marquee-toggle" data-testid="browser-marquee-toggle"
          aria-label={t(paused ? 'action.resume' : 'action.pause')} title={t(paused ? 'action.resume' : 'action.pause')}
          aria-controls={trackId} onClick={() => setPaused(value => !value)}>
          {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        </button>
      </div>
      <div ref={viewport} className="landing-browser-marquee" dir="ltr" data-running={visible && !paused} tabIndex={0}>
        <div id={trackId} className="landing-browser-track">
          {/* Three sets cover the widest lane even at the last loop frame:
              two sets alone leave a gap when one set is narrower than it. */}
          {[0, 1, 2].map(copy => (
            <ul key={copy} className="landing-browser-list" aria-label={copy ? undefined : t('home.browsers')} aria-hidden={copy > 0 || undefined}>
              {BROWSERS.map(([slug, name]) => <li key={slug}>
                <img src={`/browsers/${slug}.svg`} width="104" height="104" loading="lazy" decoding="async" alt={copy ? '' : name} />
              </li>)}
            </ul>
          ))}
        </div>
      </div>
      <p className="landing-browser-note">{t('home.browser.tor')}</p>
          </section>
  );
}
