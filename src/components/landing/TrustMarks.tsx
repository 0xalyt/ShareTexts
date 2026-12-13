import type { ReactNode } from 'react';
import { Globe, Radar, Timer, UserRoundX, type LucideIcon } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import type { MsgKey } from '../../lib/messages/types';

function TrustEmblem({ children }: { children: ReactNode }) {
  return (
    <svg
      className="landing-trust-emblem"
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

function ShieldCheckEmblem() {
  return (
    <TrustEmblem>
      <path d="M16 4.5 25 7.8v6.4c0 5.8-3.6 10.1-9 12.8-5.4-2.7-9-7-9-12.8V7.8l9-3.3Z" />
      <path d="m12 15.7 2.8 2.8 5.4-5.8" />
    </TrustEmblem>
  );
}

function LayeredDiamondsEmblem() {
  return (
    <TrustEmblem>
      <path d="M16 4.5 27.5 16 16 27.5 4.5 16Z" />
      <path d="M16 9.2 22.8 16 16 22.8 9.2 16Z" />
      <path d="M16 13.2 18.8 16 16 18.8 13.2 16Z" />
    </TrustEmblem>
  );
}

function BlindEyeEmblem() {
  return (
    <TrustEmblem>
      <path d="M4.5 16c3.2-4.8 6.9-7.2 11.5-7.2s8.3 2.4 11.5 7.2c-3.2 4.8-6.9 7.2-11.5 7.2S7.7 20.8 4.5 16Z" />
      <circle cx="16" cy="16" r="3" />
      <path d="M7.5 24.5 24.5 7.5" />
    </TrustEmblem>
  );
}

/* Technical names stay fixed because they identify algorithms or named system
 * capabilities. The explanatory copy around them is localized. */
const PROOFS = [
  { wordmark: 'AES-256-GCM', captionKey: 'home.trust.aes.caption', Emblem: ShieldCheckEmblem },
  { wordmark: 'ML-KEM-768 hybrid', captionKey: 'home.trust.pq.caption', Emblem: LayeredDiamondsEmblem },
  { wordmark: 'Zero-knowledge Circles', captionKey: 'home.trust.zk.caption', Emblem: BlindEyeEmblem },
] as const;

const LAYERS: Array<{ number: number; nameKey: MsgKey; jobKey: MsgKey }> = [
  { number: 6, nameKey: 'home.trust.layer.experience.name', jobKey: 'home.trust.layer.experience.job' },
  { number: 5, nameKey: 'home.trust.layer.transfer.name', jobKey: 'home.trust.layer.transfer.job' },
  { number: 4, nameKey: 'home.trust.layer.security.name', jobKey: 'home.trust.layer.security.job' },
  { number: 3, nameKey: 'home.trust.layer.session.name', jobKey: 'home.trust.layer.session.job' },
  { number: 2, nameKey: 'home.trust.layer.transport.name', jobKey: 'home.trust.layer.transport.job' },
  { number: 1, nameKey: 'home.trust.layer.discovery.name', jobKey: 'home.trust.layer.discovery.job' },
];

const FACTS: Array<{ key: MsgKey; Icon: LucideIcon }> = [
  { key: 'home.trust.pill.noAccount', Icon: UserRoundX },
  { key: 'home.trust.pill.noInstall', Icon: Globe },
  { key: 'home.trust.pill.nearbyOptIn', Icon: Radar },
  { key: 'home.trust.pill.spaceExpiry', Icon: Timer },
];

/* One scan line per retention/trust model. The algorithm names above prove
 * how the system is built; these rows answer the user's actual question:
 * where does my content go, and how long does it stay there? */
const MODES: Array<{ nameKey: MsgKey; bodyKey: MsgKey }> = [
  { nameKey: 'home.trust.mode.live.name', bodyKey: 'home.trust.mode.live.body' },
  { nameKey: 'home.trust.mode.space.name', bodyKey: 'home.trust.mode.space.body' },
  { nameKey: 'home.trust.mode.hop.name', bodyKey: 'home.trust.mode.hop.body' },
  { nameKey: 'home.trust.mode.saved.name', bodyKey: 'home.trust.mode.saved.body' },
];

export function TrustMarks() {
  const { t } = useI18n();
  return (
    <section className="landing-trust" aria-labelledby="landing-trust-heading" data-testid="trust-marks">
      <div className="landing-trust-head">
        <div className="landing-trust-heading-copy">
          <h2 id="landing-trust-heading">{t('home.trust.heading')}</h2>
        </div>
        <a className="landing-trust-verify" href="/privacy">{t('home.trust.verify')}</a>
      </div>
      <ol className="landing-trust-stack" role="list" reversed>
        {LAYERS.map(({ number, nameKey, jobKey }) => {
          const security = number === 4;
          return (
            <li className={security ? 'landing-trust-layer landing-trust-layer-security' : 'landing-trust-layer'} key={number} value={number}>
              <div className="landing-trust-layer-key">
                <span className="landing-trust-layer-number">{number}</span>
                <span className="landing-trust-layer-name">{t(nameKey)}</span>
              </div>
              <div className="landing-trust-layer-detail">
                <p className="landing-trust-layer-job">
                  {number === 2 ? <><span className="landing-network-wordmark" lang="en" dir="ltr">TCP/IP</span>{' '}</> : null}
                  {t(jobKey)}
                </p>
              </div>
              {security ? (
                <ul className="landing-trust-proofs" role="list">
                  {PROOFS.map(({ wordmark, captionKey, Emblem }) => (
                    <li key={wordmark}>
                      <Emblem />
                      <span className="landing-trust-proof-copy">
                        <span className="landing-trust-wordmark" lang="en" dir="ltr">{wordmark}</span>
                        <span className="landing-trust-caption">{t(captionKey)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ol>
      <p className="landing-trust-internet">{t('home.trust.internet')}</p>
      <div className="landing-trust-modes" aria-labelledby="landing-trust-modes-heading">
        <h3 id="landing-trust-modes-heading">{t('home.trust.modes.heading')}</h3>
        <ul role="list">
          {MODES.map(({ nameKey, bodyKey }) => (
            <li key={nameKey}>
              <strong>{t(nameKey)}</strong>
              <span>{t(bodyKey)}</span>
            </li>
          ))}
        </ul>
      </div>
      <ul className="landing-trust-facts" role="list">
        {FACTS.map(({ key, Icon }) => (
          <li key={key}>
            <Icon aria-hidden="true" />
            <span>{t(key)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
