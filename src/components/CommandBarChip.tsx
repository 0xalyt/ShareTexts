/**
 * The header's search chip, on its own.
 *
 * It used to live beside the palette in `CommandBar.tsx`, which meant the
 * landing header — visible on every visit — statically imported the entire
 * command palette and its dependencies into the entry chunk. The chip is 6
 * lines; the palette is 6 KB gzip and only exists after a keypress or a click.
 * Splitting them lets the palette load on demand without changing either one.
 */
import { AlloSymbol } from './AlloSymbol';
import { useI18n } from '../lib/i18n';

/** Platform shortcut label — ⌘K on Apple, Ctrl+K everywhere else. */
const shortcutLabel = /Mac|iPhone|iPad|iPod/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '') ? '⌘K' : 'Ctrl+K';

export function CommandBarChip({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  const openLabel = t('command.openAria', { shortcut: shortcutLabel });
  // The chip keeps the header's quiet recipe (same ink, same hover tint as
  // the icon slots) but stretches into a pill: the shortcut it opens is
  // printed on it, because a keyboard feature nobody can discover is a
  // keyboard feature nobody uses. Desktop only — phones have no ⌘K.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={openLabel}
      title={openLabel}
      aria-keyshortcuts="Control+K Meta+K"
      className="press hidden lg:flex items-center gap-2 h-11 pl-3.5 pr-2.5 rounded-full text-apple-ink/70 dark:text-white/70 hover:text-apple-ink dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-[color,background-color] duration-150 ease-out motion-reduce:transition-none"
    >
      <AlloSymbol name="search" size={18} />
      <kbd className="px-1.5 py-0.5 rounded-[8px] border border-black/[0.08] dark:border-white/[0.09] text-[12px] font-medium text-apple-ink-muted dark:text-white/65">
        {shortcutLabel}
      </kbd>
    </button>
  );
}
