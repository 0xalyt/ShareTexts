import { useEffect, useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { endpointSelectionSettled, onLocalRoomCreated, takeBootStats } from '../../lib/socket';

// The transport already reads /stats to select its endpoint. Reuse that
// response: this section must add no requests, polling or DO traffic. Keep
// the same promise across StrictMode and responsive layout remounts.
let snapshot: Promise<number | null> | undefined;
function roomCount() {
  return snapshot ??= endpointSelectionSettled().then(() => {
    const count = takeBootStats()?.roomsCreated;
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
  }).catch(() => null);
}

export function LandingActivity() {
  const { t, lang } = useI18n();
  const [baseCount, setBaseCount] = useState<number | null>(null);
  const [localCreated, setLocalCreated] = useState(0);
  useEffect(() => {
    let active = true;
    void roomCount().then(value => { if (active) setBaseCount(value); });
    return () => { active = false; };
  }, []);
  useEffect(() => onLocalRoomCreated(setLocalCreated), []);

  // Owner decision (2026-12-19): the public counter carries a 500 head start
  // — a young product's proof-of-life number. The count still grows exactly
  // with real rooms: every room created anywhere adds one, live.
  if (baseCount === null) return null;
  const count = baseCount + localCreated + 500;
  return (
    <section className="landing-activity" aria-label={t('home.activity.title')} data-testid="landing-activity">
      <p><strong><bdi>{new Intl.NumberFormat(lang).format(count)}</bdi></strong><span>{t('home.roomsMade')}</span></p>
    </section>
  );
}
