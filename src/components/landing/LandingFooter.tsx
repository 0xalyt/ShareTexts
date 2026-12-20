import { BrandLockup } from '../BrandLockup';
import { InstallLink } from '../InstallLink';
import { LanguageMenu } from '../LanguageMenu';
import { XProfileLink } from '../XProfileLink';
import { useI18n } from '../../lib/i18n';
import type { MsgKey } from '../../lib/messages/types';

const GROUPS: Array<{
  headingKey: MsgKey;
  links: Array<{ labelKey: MsgKey; href: string; external?: boolean }>;
}> = [
  {
    headingKey: 'footer.useIt',
    links: [
      { labelKey: 'footer.open', href: '/' },
      { labelKey: 'footer.browserSharing', href: '/browser-sharing' },
      { labelKey: 'footer.supportedDevices', href: '/guides/supported-devices.html' },
    ],
  },
  {
    headingKey: 'nav.guides',
    links: [
      { labelKey: 'footer.iphoneWindows', href: '/iphone-to-windows' },
      { labelKey: 'footer.androidIphone', href: '/android-to-iphone' },
      { labelKey: 'footer.allGuides', href: '/guides' },
    ],
  },
  {
    headingKey: 'footer.read',
    links: [
      { labelKey: 'nav.docs', href: '/docs' },
      { labelKey: 'nav.about', href: '/about' },
      { labelKey: 'nav.changelog', href: '/changelog' },
    ],
  },
  {
    headingKey: 'footer.legal',
    links: [
      { labelKey: 'nav.privacy', href: '/privacy' },
      { labelKey: 'nav.terms', href: '/terms' },
      { labelKey: 'footer.report', href: 'https://x.com/0xalyt', external: true },
    ],
  },
];

/**
 * The landing footer is the front door's map: real routes only, quiet columns,
 * and a large monochrome wordmark. App surfaces keep the compact footer in
 * SingleScreenApp; this grouped footer never appears inside a task surface.
 */
export function LandingFooter() {
  const { t } = useI18n();
  return (
    <footer data-testid="landing-footer" className="shrink-0 mt-4 overflow-hidden border-t border-black/[0.06] px-6 pt-16 pb-[max(env(safe-area-inset-bottom),24px)] dark:border-white/[0.08] sm:pb-8 lg:px-8 2xl:px-12">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col">
        <div className="grid gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.6fr)] lg:gap-16">
          <div className="flex min-w-0 flex-col gap-3.5">
            <BrandLockup className="self-start" />
            <p className="max-w-[34ch] text-sm font-normal leading-relaxed text-apple-ink-muted dark:text-white/65">
              {t('footer.trust')}
            </p>
            <p className="flex items-center gap-2 text-xs font-medium text-apple-ink-muted dark:text-white/60">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-success" aria-hidden="true" />
              <span>{t('footer.monthly')}</span>
            </p>
          </div>
          <nav aria-label={t('footer.navigation')} className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-4">
            {GROUPS.map(group => (
              <div key={group.headingKey} className="min-w-0">
                <h3 className="text-sm font-medium text-apple-ink dark:text-white/80">{t(group.headingKey)}</h3>
                <ul className="mt-3 space-y-1">
                  {group.links.map(item => (
                    <li key={item.href + item.labelKey}>
                      <a
                        href={item.href}
                        target={item.external ? '_blank' : undefined}
                        rel={item.external ? 'noopener noreferrer' : undefined}
                        className="inline-flex min-h-[44px] min-w-[44px] items-center text-sm font-medium text-apple-ink-muted decoration-[1px] underline-offset-[5px] hover:text-apple-ink hover:underline dark:text-white/60 dark:hover:text-white"
                      >
                        <span className="min-w-0 break-words [hyphens:auto]">{t(item.labelKey)}</span>
                        {item.external && <span className="sr-only">{' '}{t('footer.externalHint')}</span>}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div aria-hidden="true" className="mt-16 select-none whitespace-nowrap text-center text-5xl font-semibold leading-none tracking-tight text-black/[0.05] dark:text-white/[0.06] sm:text-7xl lg:text-8xl">
          ShareTexts
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-black/[0.05] pt-4 dark:border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-x-5">
            <span className="inline-flex min-h-[44px] items-center">
              <LanguageMenu inline />
            </span>
            <XProfileLink />
            <InstallLink />
          </div>
          <span className="flex shrink-0 items-center gap-3">
            <span className="text-xs font-medium leading-none text-apple-ink-muted dark:text-white/70">
              © {new Date().getFullYear()} ShareTexts
            </span>
          </span>
        </div>
      </div>
    </footer>
  );
}
