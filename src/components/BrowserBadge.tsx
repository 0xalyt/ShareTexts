import React from 'react';
import { cn } from '../lib/utils';

const BROWSER_ASSET_MAP: Record<string, { file: string; label: string }> = {
  chrome: { file: 'chrome.svg', label: 'Chrome' },
  chromium: { file: 'chromium.svg', label: 'Chromium' },
  safari: { file: 'safari.svg', label: 'Safari' },
  firefox: { file: 'firefox.svg', label: 'Firefox' },
  edge: { file: 'edge.svg', label: 'Edge' },
  brave: { file: 'brave.svg', label: 'Brave' },
  'samsung internet': { file: 'samsung-internet.svg', label: 'Samsung Internet' },
  opera: { file: 'opera.svg', label: 'Opera' },
  'opera gx': { file: 'opera-gx.svg', label: 'Opera GX' },
  vivaldi: { file: 'vivaldi.svg', label: 'Vivaldi' },
  dia: { file: 'dia.svg', label: 'Dia' },
  duckduckgo: { file: 'duckduckgo.svg', label: 'DuckDuckGo' },
  floorp: { file: 'floorp.svg', label: 'Floorp' },
  librewolf: { file: 'librewolf.svg', label: 'LibreWolf' },
  orion: { file: 'orion.svg', label: 'Orion' },
  zen: { file: 'zen-browser.svg', label: 'Zen Browser' },
  'zen browser': { file: 'zen-browser.svg', label: 'Zen Browser' },
  tor: { file: 'tor.png', label: 'Tor Browser' },
  'tor browser': { file: 'tor.png', label: 'Tor Browser' },
};

function resolveBrowserAsset(browser?: string): { src: string; label: string } | null {
  if (!browser) return null;
  const key = browser.trim().toLowerCase();
  const match = BROWSER_ASSET_MAP[key];
  if (!match) return null;
  return { src: `/browsers/${match.file}`, label: match.label };
}

export function hasBrowserLogo(browser?: string): boolean {
  return resolveBrowserAsset(browser) !== null;
}

/** Crisp small official colored browser SVG logo — never renders plain browser text names. */
export function BrowserBadge({
  browser,
  size = 16,
  className,
}: {
  browser?: string;
  size?: number;
  className?: string;
}) {
  const asset = resolveBrowserAsset(browser);
  if (!asset) return null;

  return (
    <span
      title={asset.label}
      data-testid="nearby-browser-logo"
      data-browser={asset.label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <img
        src={asset.src}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        draggable={false}
        decoding="async"
        className="h-full w-full object-contain"
      />
    </span>
  );
}
