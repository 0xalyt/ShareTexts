import React from 'react';
import { AlertCircle } from 'lucide-react';
import { LogoTraceLoader } from '../LogoTraceLoader';

/** Watermelon's feedback-action, driven by the real request rather than
 * the demo's simulated retry timeout. No character-by-character animation.
 * Reference: https://registry.watermelon.sh/r/feedback-action.json */
export function FeedbackAction({ busy, label }: {
  busy: boolean; label: string;
}) {
  return <div className="flex min-h-11 items-center gap-3 rounded-2xl bg-black/[0.04] px-3 py-2 dark:bg-white/[0.06]">
    <span aria-hidden className="shrink-0 text-apple-ink-muted dark:text-white/65">{busy ? <LogoTraceLoader size={18} /> : <AlertCircle className="h-4 w-4" />}</span>
    <span role={busy ? 'status' : 'alert'} className="min-w-0 flex-1 break-words text-[13px] text-apple-ink dark:text-white">{label}</span>
  </div>;
}
