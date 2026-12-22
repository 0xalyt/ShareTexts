import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, QrCode } from 'lucide-react';
import { AlloSymbol } from '../AlloSymbol';
import { OtpInput } from '../spaceui/OtpInput';
import { QuickShareBridgeCard } from '../QuickShareBridgeCard';
import { InlineDisclosure } from '../ui/InlineDisclosure';
import { haptic } from '../../lib/haptics';
import { useI18n } from '../../lib/i18n';
import { cn } from '../../lib/utils';
import '../send/pairing.css';

/**
 * ReceiveScreen — the join side of the hand-over (§18, P3).
 *
 * Six flat cells on the canvas (no capsule, no card): the code is the whole
 * screen, so the field is the object. The fifth-digit gap marks the 3+3
 * grouping the sender shows, so reading across two devices is a straight
 * comparison.
 *
 * The screen never submits on its own twice: `OtpInput` fires once on the
 * sixth digit and the parent's joining guard owns the rest. A rejected code
 * stays visible and refocuses so a person can compare and correct it.
 */

export type ReceiveError = { text: string; kind: 'code' | 'expired' | 'offline' };

export function ReceiveScreen({
  onComplete,
  isJoining,
  error,
  accepted = false,
  onScan,
}: {
  onComplete: (code: string) => void;
  isJoining: boolean;
  error: ReceiveError | null;
  accepted?: boolean;
  onScan: () => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [editingRetry, setEditingRetry] = useState(false);
  const [pasteError, setPasteError] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // A new rejection retires the "already editing" flag, so the shake and the
  // message fire again for the next attempt.
  useEffect(() => setEditingRetry(false), [error?.kind, error?.text]);

  // Honest escalation during slow joins: a v2 joiner in a memberless room
  // waits for a member to come online and broker the content key — that
  // wait is named at 15s and 40s (copy shared with the connecting panel,
  // exactly true here), never a bare spinner. Any exit the screen already
  // offers stays available the whole time.
  const [joinSlow, setJoinSlow] = useState(0);
  useEffect(() => {
    if (!isJoining) { setJoinSlow(0); return; }
    const t1 = setTimeout(() => setJoinSlow(1), 15_000);
    const t2 = setTimeout(() => setJoinSlow(2), 40_000);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [isJoining]);

  // The MESSAGE lives until the next attempt; only the cell tint retires as
  // soon as the user starts retyping (a red field while typing punishes the retry).
  const failed = Boolean(error && error.kind === 'code');
  const wrong = failed && !editingRetry;
  useEffect(() => {
    if (wrong) haptic('error');
  }, [wrong]);

  /* Keyboard safety (§18): on a phone the visual viewport shrinks when the
     keyboard opens — in portrait AND in landscape, where it leaves almost no
     room. Reserve exactly the overlap, and keep the field in view. */
  const [keyboard, setKeyboard] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const measure = () => {
      const overlap = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboard(overlap > 80 ? overlap : 0);
    };
    measure();
    vv.addEventListener('resize', measure);
    vv.addEventListener('scroll', measure);
    return () => {
      vv.removeEventListener('resize', measure);
      vv.removeEventListener('scroll', measure);
    };
  }, []);

  const handleChange = useCallback(
    (value: string) => {
      setCode(value);
      setPasteError(false);
      if (error) setEditingRetry(true);
    },
    [error],
  );

  const submit = useCallback(() => {
    if (code.length === 6 && !isJoining && !accepted) onComplete(code);
  }, [code, isJoining, accepted, onComplete]);

  const full = code.length === 6;

  /* FOCUS MOVES TO THE INVALID FIELD, not to the message. A rejected or dead
     code is the field's problem, so the caret goes back into the first cell and
     the user can retype without hunting. A transport failure is not the field's
     problem — the code may be perfect — so focus stays on the button that
     retries it and we do not pretend the input is what is broken. */
  const fieldRef = useRef<HTMLDivElement>(null);
  const focusCodeInput = useCallback(() => {
    fieldRef.current?.querySelector<HTMLInputElement>('[data-slot="otp-input-slot"]:not([tabindex="-1"])')?.focus();
  }, []);
  useEffect(() => {
    if (!error || error.kind === 'offline') return;
    fieldRef.current?.querySelector<HTMLInputElement>('[data-slot="otp-input-slot"]')?.focus();
  }, [error]);

  return (
    <div
      ref={rootRef}
      className="st-task w-full max-w-[480px] mx-auto flex flex-col min-h-0 flex-1"
      style={keyboard ? { paddingBottom: keyboard } : undefined}
      data-testid="receive-screen"
    >
      <div className="st-pairing-content min-h-0 flex-1 overflow-y-auto overscroll-contain room-scroll">
        <div className="receive-lead">
          <h1 className="text-[34px] font-medium leading-[1.14] tracking-[-0.02em] text-apple-ink dark:text-white [text-wrap:balance] [@media(max-height:520px)]:text-[22px] [@media(max-height:520px)]:leading-none">
            {t('receive.titleShort')}
          </h1>
          <p className="st-task-intro">
            {t('receive.subtitle')}
          </p>
        </div>

        {/* The cells sit on the canvas by themselves — no card around them. */}
        <div className="receive-cells mt-6 [@media(max-height:520px)]:mt-3" ref={fieldRef} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); submit(); }
        }}>
          {/* A label that is always on screen. Six empty cells say "type" but
              never what to type; the heading above is the screen's name, not
              the field's. */}
          <div className="mb-2 flex items-center justify-between gap-2 [@media(max-height:520px)]:mb-1">
            <label
              id="receive-code-label"
              // A label that cannot be clicked is a lost hit area. Six cells look
              // tappable, the words above them are the biggest thing on the
              // screen, and people reach for the words. htmlFor cannot point at a
              // group of inputs, so the label forwards focus to the group's
              // roving tab stop.
              onClick={focusCodeInput}
              className="block cursor-text text-[13px] font-medium text-apple-ink-muted dark:text-white/70"
            >
              {t('receive.codeLabel')}
            </label>
            {code.length > 0 && !isJoining && !accepted && (
              <button
                type="button"
                onClick={() => {
                  setCode('');
                  setPasteError(false);
                  fieldRef.current?.querySelector<HTMLInputElement>('input[data-slot-index="0"]')?.focus();
                }}
                aria-label={t('attach.remove')}
                data-testid="receive-clear-code"
                className="press -my-2 inline-flex min-h-[44px] min-w-[44px] items-center justify-end gap-1 px-1 text-[12.5px] font-medium text-apple-ink-muted hover:text-apple-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40 rounded-lg dark:text-white/60 dark:hover:text-white"
              >
                <AlloSymbol name="close" size={13} />
              </button>
            )}
          </div>
          {/* The instruction a sighted user gets from the layout, in words for
              a screen reader that lands straight in the first cell. */}
          <span id="receive-code-hint" className="sr-only">{t('receive.hint')}</span>
          <OtpInput
            variant="flat"
            length={6}
            value={code}
            onChange={handleChange}
            onComplete={onComplete}
            disabled={isJoining || accepted}
            autoFocus
            status={accepted ? 'success' : wrong ? 'error' : 'idle'}
            invalid={Boolean(error && error.kind !== 'offline' && !editingRetry)}
            describedBy={error ? 'receive-code-hint receive-code-error' : 'receive-code-hint'}
            aria-labelledby="receive-code-label"
            slotLabel={(index) => t('code.digitOf', { n: index + 1 })}
            // The class is added on each rejection and removed the moment the
            // user starts retyping, so the animation restarts per attempt
            // instead of only ever firing once.
            className={wrong ? 'st-shake' : undefined}
          />

          {/* An error belongs to the field. Reserve its two-line space so
              retrying doesn't move Join; don't add another large gap below. */}
          <div className="min-h-[44px] pt-2" data-testid="receive-error-slot">
            {/* balanced, not pretty: at 390 the message fits two lines and
                `pretty` still left "new one." alone on the second one. */}
            {error && (
              <p
                id="receive-code-error"
                role="alert"
                data-testid="receive-field-error"
                className="flex items-start gap-1.5 text-[13px] font-normal leading-[1.35] text-status-danger-ink dark:text-status-danger-ink-dark [text-wrap:balance]"
              >
                <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>{error.kind === 'code' ? t('receive.wrongCode') : error.text}</span>
              </p>
            )}
          </div>
        </div>

        {/* Screen-reader progress mirrors the cells: the field itself is the sighted progress bar. */}
        <div role="status" className="sr-only">{t('code.digitsOf', { n: code.length })}</div>

        {/* One action, visible from the start, disabled until the code is
            whole — the field's own auto-submit is the fast path, this is the
            explicable one. While joining, the label stays in place. */}
        <div className="receive-actions">
        {full || error?.kind === 'offline' ? <button
          type="button"
          onClick={submit}
          disabled={!full || isJoining || accepted}
          aria-busy={isJoining || undefined}
          className={cn(
            'press inline-flex w-full min-h-[52px] items-center justify-center gap-2 rounded-[16px] text-[16px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40 focus-visible:ring-offset-2 [@media(max-height:520px)]:min-h-[44px]',
            // Disabled is a NEUTRAL fill, not a faded ember: white on 40% orange
            // measured 3.21:1, and a grey button is unmistakably not tappable.
            full && !isJoining
              ? 'bg-ember-ink text-white'
              : 'bg-apple-parchment dark:bg-white/[0.10] text-apple-ink dark:text-white/70',
          )}
          data-testid="receive-join"
        >
          {isJoining && <span aria-hidden className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none" />}
          {isJoining ? t('receive.joining') : error ? t('common.tryAgain') : t('receive.join')}
        </button> : <button
          type="button"
          disabled={isJoining || accepted}
          aria-busy={isJoining || undefined}
          data-testid="receive-paste"
          className="press inline-flex w-full min-h-[52px] items-center justify-center gap-2 rounded-[16px] bg-ember-ink text-white font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40 focus-visible:ring-offset-2 disabled:opacity-50 [@media(max-height:520px)]:min-h-[44px]"
          onClick={async () => {
            try {
              const text = (await navigator.clipboard.readText()).replace(/[\s-]/g, '');
              if (!/^\d{6}$/.test(text)) { setPasteError(true); return; }
              setPasteError(false);
              handleChange(text);
              onComplete(text);
            } catch { setPasteError(true); focusCodeInput(); }
          }}
        >
          {isJoining && <span aria-hidden className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none" />}
          {isJoining ? t('receive.joining') : t('receive.paste')}
        </button>}
        {pasteError && (
          <p role="status" className="mt-2.5 flex items-center gap-1.5 text-[13px] text-apple-ink-muted dark:text-white/70">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{t('receive.pasteHint')}</span>
          </p>
        )}
        {isJoining && joinSlow > 0 && (
          <p role="status" className="mt-3 text-[13px] font-normal text-apple-ink-muted dark:text-white/65 leading-relaxed">
            {joinSlow === 2 ? t('connect.stuckLong') : t('connect.stuck')}
          </p>
        )}
        </div>

        <button
          type="button"
          onClick={onScan}
          disabled={isJoining || accepted}
          className="press mt-3.5 w-full min-h-[48px] flex items-center justify-center gap-2 rounded-full bg-white dark:bg-white/[0.06] border border-apple-divider/60 dark:border-white/10 text-[15px] font-medium text-apple-ink dark:text-white hover:bg-apple-parchment/70 dark:hover:bg-white/[0.10] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40 focus-visible:ring-offset-2 transition-colors disabled:opacity-50"
          data-testid="receive-scan"
        >
          <QrCode className="w-4 h-4 text-apple-ink-muted dark:text-white/70" aria-hidden /> {t('receive.scan')}
        </button>

        {/* The bridge setup is a specialist instrument, not the reason this
            screen exists: the code field is. It arrives collapsed — one quiet
            row that names what it opens — instead of four hundred pixels of
            checklist pushing the Join button off the bottom of the phone.
            Nobody scrolls to receive a text. */}
        <div className="receive-more mt-5 border-t border-apple-divider/70 pt-1 dark:border-white/[0.08]">
          <InlineDisclosure label={t('quickshare.title')} testId="receive-quickshare-disclosure">
            <div className="pt-2">
              <QuickShareBridgeCard headingLevel={2} />
            </div>
          </InlineDisclosure>
        </div>

        {accepted && <p role="status" className="sr-only">{t('code.accepted')}</p>}
      </div>
    </div>
  );
}

export default ReceiveScreen;
