import { Globe, Radar, Timer, UserRoundX, type LucideIcon } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import type { MsgKey } from '../../lib/messages/types';

const FACTS: Array<{ key: MsgKey; Icon: LucideIcon }> = [
  { key: 'home.trust.pill.noAccount', Icon: UserRoundX },
  { key: 'home.trust.pill.noInstall', Icon: Globe },
  { key: 'home.trust.pill.nearbyOptIn', Icon: Radar },
  { key: 'home.trust.pill.spaceExpiry', Icon: Timer },
];

/* The quick-scan facts live on their own now: the architecture stack moved to
 * the docs where the curious actually look, but these four answers (account?
 * install? nearby? expiry?) are what a first-time visitor scans for. */
export function TrustPills() {
  const { t } = useI18n();
  return (
    <ul className="landing-trust-facts" role="list">
      {FACTS.map(({ key, Icon }) => (
        <li key={key}>
          <Icon aria-hidden="true" />
          <span>{t(key)}</span>
        </li>
      ))}
    </ul>
  );
}
