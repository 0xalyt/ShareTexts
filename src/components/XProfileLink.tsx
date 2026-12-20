import { cn } from '../lib/utils';
import { hapticTap } from '../lib/haptics';

/**
 * XProfileLink — clean neutral-gray X mark linking to @0xalyt.
 * Keeps a 44x44px touch target, subtle hover surface, focus ring, and haptic
 * press feedback across the landing, app, and long-form footers.
 */
export function XGlyph({ className, size }: { className?: string; size?: number }) {
  return (
    <svg
      className={cn('shrink-0', className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      focusable="false"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function XProfileLink({
  className,
  testId = 'footer-x',
  size = 16,
}: {
  className?: string;
  testId?: string;
  size?: number;
}) {
  const label = 'ShareTexts on X — @0xalyt (opens in a new tab)';

  return (
    <a
      href="https://x.com/0xalyt"
      target="_blank"
      rel="me noopener noreferrer"
      aria-label={label}
      title="@0xalyt on X"
      data-testid={testId}
      onPointerDown={() => hapticTap()}
      className={cn(
        'inline-flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full',
        'text-apple-ink-muted dark:text-white/55',
        'transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]',
        '[@media(hover:hover)]:hover:bg-black/[0.04] [@media(hover:hover)]:hover:text-apple-ink',
        'dark:[@media(hover:hover)]:hover:bg-white/[0.06] dark:[@media(hover:hover)]:hover:text-white',
        'active:scale-[0.95] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/60 focus-visible:ring-offset-2 focus-visible:ring-offset-apple-parchment dark:focus-visible:ring-offset-night-900',
        className,
      )}
    >
      <XGlyph className="block" size={size} />
    </a>
  );
}

export default XProfileLink;
