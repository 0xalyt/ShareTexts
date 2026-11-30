import { FileText, Image, Link, Music2, File, Check, Laptop, Smartphone, ArrowUpRight } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { DeviceTabsPreview } from '../marketing/DeviceTabsPreview';

/** Original illustrations, not live transfers or interactive controls. The
 * folder and device fragments explain the product without another demo loop. */
export function LandingFeatures() {
  const { t } = useI18n();
  return <section className="landing-features" aria-labelledby="features-title">
    <h2 id="features-title" className="st-h2">{t('home.features.title')}</h2>
    <div className="landing-feature-grid">
      <article>
        <div className="landing-feature-art landing-files-art" aria-hidden="true">
          <div className="landing-file-fan">{[Image, Music2, FileText].map((Icon, i) => <span key={i}><Icon strokeWidth={1.5} /></span>)}</div>
          <div className="landing-folder"><File size={28} strokeWidth={1.5} /><Check size={20} /></div>
        </div>
        <h3>{t('home.features.files.title')}</h3><p>{t('home.features.files.body')}</p>
      </article>
      <article>
        <div className="landing-feature-art landing-notes-art" aria-hidden="true">
          <div className="landing-note"><FileText size={24} strokeWidth={1.5} /><i /><i /><i /></div>
          <div className="landing-link"><Link size={20} /><span>sharetexts.online</span><ArrowUpRight size={16} /></div>
        </div>
        <h3>{t('home.features.text.title')}</h3><p>{t('home.features.text.body')}</p>
      </article>
      <article>
        <div className="landing-feature-art landing-devices-art" aria-hidden="true">
          <Laptop size={112} strokeWidth={1} /><span><Check size={20} /></span><Smartphone size={64} strokeWidth={1.5} />
        </div>
        <h3>{t('home.features.devices.title')}</h3><p>{t('home.features.devices.body')}</p>
      </article>
    </div>
    <DeviceTabsPreview />
  </section>;
}
