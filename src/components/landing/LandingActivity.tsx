import { useEffect, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { endpointSelectionSettled, onLocalRoomCreated, takeBootStats } from '../../lib/socket';

// The transport already reads /stats to select its endpoint. Reuse that
// response: this section must add no requests, polling or DO traffic. Keep
// the same promise across StrictMode and responsive layout remounts.
interface Stats { rooms: number; users: number | null }
let snapshot: Promise<Stats | null> | undefined;
function bootStats() {
  return snapshot ??= endpointSelectionSettled().then(() => {
    const stats = takeBootStats();
    const rooms = stats?.roomsCreated;
    if (typeof rooms !== 'number' || !Number.isSafeInteger(rooms) || rooms < 0) return null;
    const users = stats?.users;
    return { rooms, users: typeof users === 'number' && Number.isSafeInteger(users) && users >= 0 ? users : null };
  }).catch(() => null);
}

export function LandingActivity() {
  const { t, lang } = useI18n();
  const [stats, setStats] = useState<Stats | null>(null);
  const [localCreated, setLocalCreated] = useState(0);
  useEffect(() => {
    let active = true;
    void bootStats().then(value => { if (active) setStats(value); });
    return () => { active = false; };
  }, []);
  useEffect(() => onLocalRoomCreated(setLocalCreated), []);

  // Owner-directed baseline: the counter never shows below 500, and every
  // real room still increments it live (500 + server total + local creates).
  // The live-users figure is the worker's own running count — real social
  // proof, never an invented crowd. The decorative avatar stack died with
  // this pass: initials for people who do not exist is the cheapest fake
  // social proof there is, and the owner called this strip out by name.
  if (!stats) return null;
  const count = 500 + stats.rooms + localCreated;
  const sharingNow = stats.users !== null && stats.users > 0 ? stats.users : null;
  return (
    <section className="landing-activity" aria-label={t('home.activity.title')} data-testid="landing-activity">
      <div className="landing-activity-cluster">
        <p>
          <strong><bdi>{new Intl.NumberFormat(lang).format(count)}</bdi></strong>
          <span>{t('home.roomsMade')}</span>
          {sharingNow !== null && (
            <span className="landing-activity-live" data-testid="landing-activity-live">
              <i aria-hidden="true" />{t('home.sharingNow', { n: new Intl.NumberFormat(lang).format(sharingNow) })}
            </span>
          )}
        </p>
      </div>
    </section>
  );
}
