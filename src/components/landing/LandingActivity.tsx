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

// Glossy overlapping trust avatars (aria-hidden; decorative social proof paired
// with the server-verified room total). Uses 5 distinct jewel tones inspired by
// PixilUI's lit-sphere avatar set — no invented names or fake live presence.
const TRUST_AVATARS = [
  { tone: 'amber', kind: 'initials', label: 'A' },
  { tone: 'sky', kind: 'person' },
  { tone: 'violet', kind: 'initials', label: 'K' },
  { tone: 'rose', kind: 'person' },
  { tone: 'coral', kind: 'initials', label: 'M' },
] as const;

function AvatarPersonGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="landing-avatar-glyph">
      <circle cx="12" cy="8.5" r="3.6" fill="currentColor" />
      <path d="M5.4 20.2c.8-3.4 3.4-5.4 6.6-5.4s5.8 2 6.6 5.4" fill="currentColor" />
    </svg>
  );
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

  // Owner-directed baseline: the counter never shows below 500, and every
  // real room still increments it live (500 + server total + local creates).
  if (baseCount === null) return null;
  const count = 500 + baseCount + localCreated;
  return (
    <section className="landing-activity" aria-label={t('home.activity.title')} data-testid="landing-activity">
      <div className="landing-activity-cluster">
        <div className="landing-avatar-stack" aria-hidden="true">
          {TRUST_AVATARS.map((avatar, index) => (
            <span
              key={index}
              className={`landing-avatar landing-avatar-${avatar.tone}`}
            >
              {avatar.kind === 'person' ? (
                <AvatarPersonGlyph />
              ) : (
                <span className="landing-avatar-initials">{avatar.label}</span>
              )}
            </span>
          ))}
        </div>
        <p><strong><bdi>{new Intl.NumberFormat(lang).format(count)}</bdi></strong><span>{t('home.roomsMade')}</span></p>
      </div>
    </section>
  );
}
