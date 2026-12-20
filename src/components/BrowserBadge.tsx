import React from 'react';
import { cn } from '../lib/utils';

const BROWSER_ASSET_MAP: Record<string, { file: string; label: string }> = {
  chrome: { file: 'chrome.svg', label: 'Chrome' },
  chromium: { file: 'chrome.svg', label: 'Chrome' },
  safari: { file: 'safari.svg', label: 'Safari' },
  firefox: { file: 'firefox.svg', label: 'Firefox' },
  edge: { file: 'edge.svg', label: 'Edge' },
  brave: { file: 'brave.svg', label: 'Brave' },
  'samsung internet': { file: 'samsung-internet.svg', label: 'Samsung Internet' },
  opera: { file: 'opera.svg', label: 'Opera' },
  'opera gx': { file: 'opera-gx.svg', label: 'Opera GX' },
  vivaldi: { file: 'vivaldi.svg', label: 'Vivaldi' },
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

/** Crisp small official browser logo — replaces plain browser text ("Brave", "Chrome") on device cards. */
export function BrowserBadge({
  browser,
  size = 15,
  className,
}: {
  browser?: string;
  size?: number;
  className?: string;
}) {
  if (!browser?.trim()) return null;
  const asset = resolveBrowserAsset(browser);
  if (!asset) {
    return (
      <span className={cn('text-[11px] font-medium text-apple-ink-muted dark:text-white/60', className)}>
        {browser}
      </span>
    );
  }
  return (
    <span
      title={asset.label}
      data-testid="nearby-browser-logo"
      data-browser={asset.label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <img
        src={asset.src}
        alt={asset.label}
        width={size}
        height={size}
        draggable={false}
        decoding="async"
        className="h-full w-full object-contain"
      />
    </span>
  );
}
