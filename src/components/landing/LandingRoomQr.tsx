import { lazy, Suspense, type Ref } from 'react';
import { useI18n } from '../../lib/i18n';
import './landing-room-qr.css';

const QrArt = lazy(() => import('../qr/QrArt').then(module => ({ default: module.QrArt })));

export function LandingRoomQr({ url, registered, tileRef }: { url: string; registered: boolean; tileRef: Ref<HTMLDivElement> }) {
  const { t } = useI18n();
  return (
    <div className="landing-room-qr" data-testid="landing-room-qr" data-registered={registered}>
      <Suspense fallback={<span className="landing-room-qr-placeholder" />}>
        <div ref={tileRef} className="landing-room-qr-art">{url ? <QrArt value={url} size={184} logo={false} label={t('home.scanPhone')} /> : <span className="landing-room-qr-placeholder" />}</div>
      </Suspense>
      <span>{t('home.scanPhone')}</span>
    </div>
  );
}
