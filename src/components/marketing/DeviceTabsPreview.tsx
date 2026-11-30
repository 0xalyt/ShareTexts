import { Monitor, Smartphone, Users } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import '../device-tabs.css';

/** A quiet, explicitly illustrative glimpse of the real room navigation. */
export function DeviceTabsPreview() {
  const { t } = useI18n();
  return <div className="device-tabs-preview" data-testid="device-tabs-preview">
    <div className="device-tabs-example" aria-hidden>
      <span><Users size={16} />{t('tabs.all')}</span>
      <span className="device-tabs-example-active"><Smartphone size={16} />{t('tabs.phone')}<i /></span>
      <span><Monitor size={16} />{t('tabs.computer')}</span>
    </div>
    <h3>{t('tabs.previewTitle')}</h3>
    <p>{t('tabs.previewBody')}</p>
  </div>;
}
