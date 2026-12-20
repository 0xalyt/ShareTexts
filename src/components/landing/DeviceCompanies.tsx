import { useI18n } from '../../lib/i18n';

const DEVICE_COMPANIES = [
  ['apple.svg', 'Apple'],
  ['samsung.svg', 'Samsung'],
  ['google.svg', 'Google'],
  ['microsoft.svg', 'Microsoft'],
  ['dell.svg', 'Dell'],
  ['hp.svg', 'HP'],
  ['lenovo.svg', 'Lenovo'],
  ['xiaomi.svg', 'Xiaomi'],
  ['asus.svg', 'ASUS'],
] as const;

/** Real device-maker marks in a responsive 3x3 grid (not a marquee). Identifies
 * compatible phones, tablets, and computers — not brand endorsements. */
export function DeviceCompanies() {
  const { t } = useI18n();
  return (
    <section
      className="landing-device-companies w-full"
      aria-labelledby="device-companies-title"
      data-testid="landing-device-companies"
    >
      <div className="landing-device-companies-head">
        <h2 id="device-companies-title" className="st-h2">{t('home.devices.heading')}</h2>
        <p className="landing-device-companies-lead">{t('home.devices.lead')}</p>
      </div>
      <ul className="landing-device-grid" aria-label={t('home.devices.listLabel')}>
        {DEVICE_COMPANIES.map(([file, name]) => (
          <li key={file} className="landing-device-cell">
            <img
              src={`/devices/${file}`}
              width="32"
              height="32"
              loading="lazy"
              decoding="async"
              alt={name}
              className="landing-device-logo"
            />
            <span className="landing-device-name" aria-hidden="true">{name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
