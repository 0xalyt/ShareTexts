import { useI18n } from '../../lib/i18n';

// Desktop shows a website QR without creating a room or a Worker request.
// Phones load the same shared chunk only when requested.
const BROWSERS = [
  ['chrome.svg', 'Chrome'], ['safari.svg', 'Safari'], ['firefox.svg', 'Firefox'],
  ['edge.svg', 'Edge'], ['brave.svg', 'Brave'], ['arc.svg', 'Arc'],
  ['zen-browser.svg', 'Zen Browser'], ['samsung-internet.svg', 'Samsung Internet'],
  ['opera.svg', 'Opera'], ['opera-gx.svg', 'Opera GX'], ['vivaldi.svg', 'Vivaldi'],
  ['duckduckgo.svg', 'DuckDuckGo'], ['librewolf.svg', 'LibreWolf'],
  ['floorp.svg', 'Floorp'], ['chromium.svg', 'Chromium'],
  // Tor ships as a PNG: no full-color SVG of the onion mark exists in any
  // license-clean collection. 128px source, 12 KB, crisp at the 104px render.
  ['tor.png', 'Tor Browser'],
] as const;

/** Real browser marks, not endorsements. Repeated sets are visual only;
 * reduced motion keeps one manually scrollable line, never an animated grid. */
export function BrowserCompatibility() {
  const { t } = useI18n();
  return (
    <section className="landing-browsers w-full" aria-labelledby="browsers-title">
      <div className="landing-browser-head">
        <h2 id="browsers-title">{t('home.browser.heading')}</h2>
      </div>
      {/* Owner decision (2026-12-19): the marquee never stops and never pauses —
          no toggle, no hover freeze, no visibility pause, no reduced-motion
          static mode. The scroll IS the content here: a slow constant drift
          carries no vestibular risk, and a row of browser marks nobody watches
          move reads as a dead wall of icons. */}
      <div className="landing-browser-marquee" dir="ltr">
        <div className="landing-browser-track">
          {/* Three sets cover the widest lane even at the last loop frame:
              two sets alone leave a gap when one set is narrower than it. */}
          {[0, 1, 2].map(copy => (
            <ul key={copy} className="landing-browser-list" aria-label={copy ? undefined : t('home.browsers')} aria-hidden={copy > 0 || undefined}>
              {BROWSERS.map(([file, name]) => <li key={file}>
                <img src={`/browsers/${file}`} width="104" height="104" decoding="async" alt={copy ? '' : name} />
                {/* No loading="lazy" here on purpose: the track never stops
                    moving, and Chrome's lazy-load intersection does not
                    re-evaluate on transform-only animation — the tail logos
                    would stay unloaded forever. The whole set is ~21 KB of
                    SVG, fetched once and shared by all three copies. */}
              </li>)}
            </ul>
          ))}
        </div>
      </div>
          </section>
  );
}
