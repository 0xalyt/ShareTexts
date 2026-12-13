import React, { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

/** Watermelon's inline-disclosure-menu pattern, adapted to a disclosure
 * instead of a floating menu. Native buttons keep touch and keyboard equal.
 * Reference: https://registry.watermelon.sh/r/inline-disclosure-menu.json */
export function InlineDisclosure({ label, children, className, testId, defaultOpen = false }: {
  label: React.ReactNode; children: React.ReactNode; className?: string;
  testId?: string; defaultOpen?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  return <div className={className}>
    <button type="button" aria-expanded={open} aria-controls={id}
      data-testid={testId} onClick={() => setOpen(value => !value)}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl py-2 text-left text-sm font-medium text-apple-ink hover:bg-black/[0.05] focus-visible:outline-2 focus-visible:outline-offset-4 dark:text-white dark:hover:bg-white/[0.08]">
      {label}
      <ChevronDown aria-hidden className={cn('h-4 w-4 shrink-0 transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-180')} />
    </button>
    <div id={id} className={cn(!open && 'hidden')} aria-hidden={!open}>{children}</div>
  </div>;
}
