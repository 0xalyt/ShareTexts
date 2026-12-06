import { BrandLockup } from '../BrandLockup';
import { LanguageMenu } from '../LanguageMenu';
import { XProfileLink } from '../XProfileLink';
import { InstallLink } from '../InstallLink';
import { useI18n } from '../../lib/i18n';
import type { MsgKey } from '../../lib/messages/types';

const GROUPS: { title: MsgKey; links: [MsgKey, string][] }[] = [
  { title: 'footer.useIt', links: [['footer.open', '#main-content'], ['footer.withCode', '#main-content']] },
  { title: 'footer.read', links: [['nav.docs', '/docs'], ['nav.guides', '/guides'], ['nav.about', '/about'], ['nav.changelog', '/changelog']] },
  { title: 'footer.legal', links: [['nav.privacy', '/privacy'], ['nav.terms', '/terms'], ['footer.devs', '/llms.txt']] },
];

export function LandingFooter({ onJoin }: { onJoin: () => void }) {
  const { t } = useI18n();
  return <footer className="landing-grid-footer" data-testid="landing-footer">
    <div className="landing-footer-inner">
      <div className="landing-footer-top">
        <div className="landing-footer-brand"><BrandLockup /><p>{t('home.subtitle')}</p></div>
        {GROUPS.map(group => <nav key={group.title} aria-label={t(group.title)}>
          <h3>{t(group.title)}</h3><ul>{group.links.map(([key, href]) => <li key={key}>{key === 'footer.withCode' ? <button type="button" onClick={onJoin}>{t(key)}</button> : <a href={href}>{t(key)}</a>}</li>)}</ul>
        </nav>)}
      </div>
      <div className="landing-footer-wordmark" aria-hidden="true">ShareTexts</div>
      <div className="landing-footer-bottom">
        <p>© {new Date().getFullYear()} ShareTexts</p>
        <p>{t('footer.noApp')} · {t('footer.noAccount')} · {t('footer.devices')}</p>
        <a className="landing-footer-credit" href="https://unavatar.io" target="_blank" rel="noopener noreferrer">{t('footer.photos')}</a>
        <div><LanguageMenu inline /><XProfileLink /><InstallLink /></div>
      </div>
    </div>
  </footer>;
}
