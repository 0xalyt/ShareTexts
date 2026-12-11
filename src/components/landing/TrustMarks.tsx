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

function OpenPadlockEmblem() {
  return (
    <TrustEmblem>
      <path d="M11 14v-3.4a5 5 0 0 1 9.9-1.1" />
      <rect x="8" y="14" width="16" height="12" rx="3" />
      <path d="M16 18.2v3" />
    </TrustEmblem>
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

/* Architecture facts, not certification bodies: the wording is fixed English
 * because these are technical names, while every explanatory string is copy. */
const MARKS = [
  { wordmark: 'No account', captionKey: 'home.trust.noAccount.caption', Emblem: OpenPadlockEmblem },
  { wordmark: 'AES-256-GCM', captionKey: 'home.trust.aes.caption', Emblem: ShieldCheckEmblem },
  { wordmark: 'ML-KEM-768 hybrid', captionKey: 'home.trust.pq.caption', Emblem: LayeredDiamondsEmblem },
  { wordmark: 'Zero-knowledge Circles', captionKey: 'home.trust.zk.caption', Emblem: BlindEyeEmblem },
] as const;

const PILLS: Array<{ key: MsgKey; Icon: LucideIcon }> = [
  { key: 'home.trust.pill.noAccount', Icon: UserRoundX },
  { key: 'home.trust.pill.noInstall', Icon: Globe },
  { key: 'home.trust.pill.nearbyOptIn', Icon: Radar },
  { key: 'home.trust.pill.spaceExpiry', Icon: Timer },
];

export function TrustMarks() {
  const { t } = useI18n();
  return (
    <section className="landing-trust" aria-label={t('home.trust.aria')} data-testid="trust-marks">
      <div className="landing-trust-content">
        <ul className="landing-trust-list">
          {MARKS.map(({ wordmark, captionKey, Emblem }) => (
            <li className="landing-trust-mark" key={wordmark}>
              <Emblem />
              <span className="landing-trust-copy">
                <span className="landing-trust-wordmark" lang="en" dir="ltr">{wordmark}</span>
                <span className="landing-trust-caption">{t(captionKey)}</span>
              </span>
            </li>
          ))}
        </ul>
        <ul className="landing-trust-pills">
          {PILLS.map(({ key, Icon }) => (
            <li key={key}>
              <Icon aria-hidden="true" />
              <span>{t(key)}</span>
            </li>
          ))}
        </ul>
      </div>
      <a className="landing-trust-verify" href="/docs#privacy">{t('home.trust.verify')}</a>
    </section>
  );
}
