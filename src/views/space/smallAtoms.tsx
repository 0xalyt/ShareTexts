/** Small atoms of the Temporary Space UI — extracted from SpaceView so the
 *  view file stays under its ratchet ceiling. Self-contained leaf
 *  components: the empty state, the countdown chip, the hold-to-close
 *  button and the byte formatter. */
import { useEffect, useRef, useState } from 'react';
import { XCircle } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { SceneSpace } from '../../components/art/Scenes';
import { closingWhen, remainingShort, urgencyTier } from '../../lib/space/time';
import { isRunningOut } from '../../lib/space/lifetime';

const HOUR = 3_600_000;

export function SpaceEmptyState({ canUploadFiles }: { canUploadFiles: boolean }) {
  const { t } = useI18n();
  return (
    <section className="st-space-empty" data-testid="space-empty" aria-labelledby="space-empty-title">
      <span className="st-space-empty-mark" aria-hidden><SceneSpace size={132} /></span>
      <div className="st-space-empty-copy">
        <h2 id="space-empty-title">{t('space.empty')}</h2>
        <p id="space-empty-hint">{t(canUploadFiles ? 'space.emptyHint' : 'space.emptyTextHint')}</p>
        <p className="st-space-empty-share">{t('space.emptyShareHint', { share: t('action.share') })}</p>
      </div>
    </section>
  );
}

export function Countdown({ expiresAt, now, createdAt }: { expiresAt: number; now: number; createdAt?: number }) {
  const { t, lang } = useI18n();
  const left = expiresAt - now;
  const fraction = Math.max(0, Math.min(1, left / Math.max(1, expiresAt - (createdAt ?? expiresAt - 24 * HOUR))));
  const tier = urgencyTier(left);
  // Honest urgency: real elapsed share of the promised lifetime (or the last
  // hour) — never a decorative alarm while the shelf is barely used.
  const runningOut = isRunningOut(createdAt ?? expiresAt - 24 * 3_600_000, expiresAt, now);
  const color =
    tier === 'imminent' ? 'text-red-600 dark:text-red-400'
    : tier === 'soon' && runningOut ? 'text-amber-600 dark:text-amber-400'
    : 'text-apple-ink-muted dark:text-white/65';
  if (left <= 0) return null;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 text-[13px] font-medium tabular-nums ${color}`}>
      <svg className="w-3.5 h-3.5 shrink-0 -rotate-90" viewBox="0 0 20 20" aria-hidden>
        <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" opacity=".2" />
        <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" pathLength="1" strokeDasharray={`${fraction} 1`} strokeLinecap="round" />
      </svg>
      <span className="truncate">{t('space.closesIn', { time: remainingShort(left, lang) })}</span>
      <span className="hidden shrink-0 whitespace-nowrap sm:inline text-apple-ink-muted dark:text-white/65">· {closingWhen(lang, expiresAt)}</span>
    </span>
  );
}

/** Releasing, leaving, losing focus or scrolling cancels the hold. Assistive
 * activation retains the explicit confirmation path instead of timing a click. */
export function HoldToClose({ onClose, onConfirm }: { onClose(): void; onConfirm(): void }) {
  const { t } = useI18n();
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setHolding(false);
      onClose();
    }, 900);
  };
  useEffect(() => {
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  return (
    <button type="button" data-testid="space-hold-close" data-sheet-no-drag
      className="relative flex min-h-[48px] w-full touch-none select-none items-center justify-center gap-2 overflow-hidden rounded-[12px] bg-status-danger/10 px-4 text-[15px] font-medium text-status-danger"
      onPointerDown={e => { if (e.isPrimary && e.button === 0) start(); }}
      onPointerMove={e => {
        if (!timer.current || !e.isPrimary) return;
        // Touch implicitly captures this pointer: leaving the button does
        // not produce pointerleave, but captured movement keeps its coords.
        const box = e.currentTarget.getBoundingClientRect();
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) cancel();
      }}
      onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel} onBlur={cancel}
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) start(); } else if (e.key === 'Escape') cancel(); }}
      onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); cancel(); } }}
      onClick={e => { if (e.detail === 0) onConfirm(); }}
    >
      <span aria-hidden className="st-space-hold-progress absolute inset-0 origin-left bg-status-danger/15" style={{ transform: `scaleX(${holding ? 1 : 0})`, transition: holding ? 'transform 900ms linear' : 'none' }} />
      <XCircle className="relative h-4 w-4" aria-hidden />
      <span className="relative">{t('space.holdToClose')}</span>
    </button>
  );
}

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
