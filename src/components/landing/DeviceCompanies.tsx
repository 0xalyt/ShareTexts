import { AlloSymbol } from '../AlloSymbol';
import { useI18n } from '../../lib/i18n';

const DEVICE_COMPANIES: ReadonlyArray<readonly [file: string, name: string, wide?: boolean]> = [
  // Row 1 — core ecosystems & operating systems
  ['apple.svg', 'Apple'],
  ['android.svg', 'Android'],
  ['samsung.svg', 'Samsung', true],
  ['google.svg', 'Google'],
  ['microsoft.svg', 'Microsoft'],
  ['linux.svg', 'Linux'],
  // Row 2 — global phone & consumer hardware makers
  ['xiaomi.svg', 'Xiaomi'],
  ['oneplus.svg', 'OnePlus'],
  ['motorola.svg', 'Motorola'],
  ['huawei.svg', 'Huawei'],
  ['lg.svg', 'LG', true],
  ['sony.svg', 'Sony', true],
  // Row 3 — laptop & PC makers
  ['dell.svg', 'Dell'],
  ['hp.svg', 'HP'],
  ['lenovo.svg', 'Lenovo', true],
  ['asus.svg', 'ASUS', true],
  ['acer.svg', 'Acer', true],
  ['msi.svg', 'MSI'],
];

/** Editorial two-column device-company showcase: bold headline + CTA on the left,
 * borderless open-air 3×6 floating logo matrix on the right. Identifies
 * compatible phones, tablets, and computers — not brand endorsements. */
export function DeviceCompanies() {
  const { t } = useI18n();
  return (
    <section
      className="landing-device-companies w-full"
      aria-labelledby="device-companies-title"
      data-testid="landing-device-companies"
    >
      <div className="landing-device-companies-inner">
        <div className="landing-device-companies-head">
          <h2 id="device-companies-title" className="st-h2">{t('home.devices.heading')}</h2>
          <a href="/guides/supported-devices.html" className="landing-device-cta">
            <span>{t('footer.supportedDevices')}</span>
            <AlloSymbol name="right" size={14} />
          </a>
        </div>
        <ul className="landing-device-grid" aria-label={t('home.devices.listLabel')}>
          {DEVICE_COMPANIES.map(([file, name, wide]) => (
            <li key={file} className="landing-device-cell">
              <img
                src={`/devices/${file}`}
                width={wide ? 64 : 34}
                height={wide ? 24 : 34}
                loading="lazy"
                decoding="async"
                alt={name}
                title={name}
                className={wide ? 'landing-device-logo landing-device-logo-wide' : 'landing-device-logo'}
              />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
