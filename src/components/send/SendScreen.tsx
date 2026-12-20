import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Link2, Paperclip, Share2, WifiOff } from 'lucide-react';
import { AlloSymbol } from '../AlloSymbol';
import { Segmented } from '../ui/Segmented';
import { generateTOTP, getTOTPRemainingSeconds } from '../../lib/totp';
import { useI18n } from '../../lib/i18n';
import { cn, formatBytes } from '../../lib/utils';
import { hapticTick } from '../../lib/haptics';
import { LogoTraceLoader } from '../LogoTraceLoader';
import { MorphButton } from '../MorphButton';
import { ShowQr } from '../ui/ShowQr';
import { readSendSegment, rememberSendSegment, type SendSegment } from '../../lib/sendPreference';
import { stageComposerIntent } from '../../lib/composerIntent';
import './pairing.css';

/**
 * SendScreen — the code hand-over (§18, P3).
 *
 * One screen, one next step: the room code, one instruction, and a single
 * status line that tells the truth about the other device. The three ways to
 * hand the code over (Code / QR / Link) are a MODE switch, not three screens:
 * the thumb slides 240 ms and the body crossfades 190 ms, and the choice is
 * remembered for the session so a Back-and-forth does not reset it.
 *
 * The caption under the digits is the real remaining time of the code window
 * (m:ss, from `totp.ts`): the window is anchored to the room's creation and
 * runs 90 s, and the parent re-anchors it when it empties — which is why the
 * digits can swap in place under the reader instead of asking for a new code.
 *
 * `?sendState=expired|offline` (development only) pins the two rare states so
 * the screenshot harness can photograph them; it is inert in a production
 * build.
 */

export type SendError = { text: string; icon: 'offline' | 'server' | 'time' | 'info' };

type Segment = SendSegment;

/** One deliberate press, then the answer in place — rotation is rare and
 *  irreversible for the old link, so the control is quiet text, not a
 *  second primary action. */
function RotateLinkButton({ onRotateLink }: { onRotateLink: () => Promise<{ success: boolean }> }) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const press = async () => {
    if (state === 'busy') return;
    setState('busy');
    const res = await onRotateLink().catch(() => ({ success: false }));
    setState(res.success ? 'done' : 'failed');
    if (res.success) setTimeout(() => setState('idle'), 4000);
  };
  return (
    <button
      type="button"
      data-testid="rotate-link"
      disabled={state === 'busy'}
      onClick={press}
      className="min-h-[44px] px-3 text-[13px] text-apple-ink-muted dark:text-white/60 underline decoration-apple-divider dark:decoration-white/25 underline-offset-4 hover:text-apple-ink dark:hover:text-white disabled:opacity-50"
    >
      {state === 'done' ? t('send.linkReset') : state === 'busy' ? t('send.resetLink') + '…' : t('send.resetLink')}
    </button>
  );
}

export function SendScreen({
  secret,
  createdAt,
  isCreating,
  error,
  partnerConnecting,
  onRefreshCode,
  onRetry,
  onNewCode,
  onCopyCode,
  shareUrl,
  onShareLink,
  onRotateLink,
  canShareLink,
  copiedLink,
}: {
  secret?: string;
  createdAt?: number;
  isCreating: boolean;
  error: SendError | null;
  partnerConnecting: boolean;
  onRefreshCode?: () => void;
  onRetry?: () => void;
  onNewCode?: () => void;
  onCopyCode: () => void;
  shareUrl: string;
  onShareLink: () => void | Promise<void>;
  /** v2 creators only: replace the enrolment ticket — old links die at once. */
  onRotateLink?: () => Promise<{ success: boolean }>;
  canShareLink: boolean;
  copiedLink: boolean;
}) {
  const { t } = useI18n();

  // Development-only state pin (see the header comment).
  const pinned = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('sendState') : null;
  const shownError: SendError | null =
    pinned === 'offline' ? { text: t('send.offline'), icon: 'offline' } : error;

  const [justCopied, setJustCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const handleCopy = useCallback(() => {
    onCopyCode();
    hapticTick();
    setJustCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setJustCopied(false), 1500);
  }, [onCopyCode]);
  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const [segment, setSegment] = useState<Segment>(() => {
    const saved = readSendSegment();
    if (saved) return saved;
    return window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 'qr' : 'code';
  });

  /* Content can be prepared while the other device is still joining. The
     pairing screen is not a dead wait: text/files park in the same handoff
     the landing field and system share target use, then the room composer
     picks them up as a draft (never auto-sent). */
  const parked = () => {
    const w = window as Window & { __stHomeDropFiles?: File[]; __stPendingIntentText?: string };
    return { text: w.__stPendingIntentText ?? '', files: w.__stHomeDropFiles ?? [] };
  };
  const [draftText, setDraftText] = useState(() => parked().text);
  const [draftFiles, setDraftFiles] = useState<File[]>(() => parked().files);
  const [draftDragging, setDraftDragging] = useState(false);
  const draftFileInput = useRef<HTMLInputElement>(null);
  const draftTextAreaRef = useRef<HTMLTextAreaElement>(null);
  /* The composer grows with the message instead of hiding it: a one-line
     field truncates anything past the edge, and the sender cannot review
     what the other device is about to receive. It caps at five lines —
     beyond that the field scrolls inside itself rather than pushing the
     code off the screen. Height is reset before measuring so shrinking
     text shrinks the field too. */
  useEffect(() => {
    const el = draftTextAreaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [draftText]);
  const syncDraft = useCallback((text: string, files: File[]) => {
    stageComposerIntent({ text, files });
  }, []);
  const changeDraftText = useCallback((text: string) => {
    setDraftText(text);
    syncDraft(text, draftFiles);
  }, [draftFiles, syncDraft]);
  const addDraftFiles = useCallback((list: FileList | File[]) => {
    const incoming = Array.from(list);
    if (!incoming.length) return;
    const next = [...draftFiles, ...incoming];
    setDraftFiles(next);
    syncDraft(draftText, next);
  }, [draftFiles, draftText, syncDraft]);
  const removeDraftFile = useCallback((index: number) => {
    const next = draftFiles.filter((_, i) => i !== index);
    setDraftFiles(next);
    syncDraft(draftText, next);
  }, [draftFiles, draftText, syncDraft]);
  const choose = useCallback((next: Segment) => {
    setSegment(next);
    rememberSendSegment(next);
  }, []);

  /* ── The code, and the truth about its window ─────────────────────────── */
  const [code, setCode] = useState(() => (secret ? generateTOTP(secret, createdAt) : ''));
  const [remaining, setRemaining] = useState(() => getTOTPRemainingSeconds(createdAt));

  useEffect(() => {
    if (!secret) {
      setCode('');
      return;
    }
    setCode(generateTOTP(secret, createdAt));
    const id = setInterval(() => {
      setCode((prev) => {
        const next = generateTOTP(secret, createdAt);
        return prev === next ? prev : next;
      });
      setRemaining(getTOTPRemainingSeconds(createdAt));
    }, 250);
    return () => clearInterval(id);
  }, [secret, createdAt]);

  // Re-anchor the window when it empties, so the digits never sit on an
  // expired code while this screen is open.
  const firedRef = useRef(false);
  useEffect(() => {
    if (!onRefreshCode) return;
    if (remaining > 0.25) {
      firedRef.current = false;
      return;
    }
    if (firedRef.current) return;
    firedRef.current = true;
    onRefreshCode();
  }, [remaining, onRefreshCode]);

  const expired =
    pinned === 'expired' ||
    shownError?.icon === 'time' ||
    (remaining <= 0.05 && !onRefreshCode);
  const urgent = remaining <= 15;
  const mmss = useMemo(() => {
    const total = Math.max(0, Math.ceil(remaining));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }, [remaining]);

  /* Screen readers hear the digits separately, in two groups of three. */
  // Receive lands the keyboard user on digit 1; Send used to strand them on
  // <body> — the first Tab restarted at the top of the document, outside the
  // screen they just opened. Once the code exists (the button undoes its own
  // disabled state), move focus to the copy action — unless the user already
  // took focus somewhere themselves.
  useEffect(() => {
    if (!code || expired) return;
    if (document.activeElement !== document.body) return;
    // Wide layouts lead with the QR and never mount the copy card — focus the
    // first real control the painted layout offers instead of dropping to
    // <body> (the audit's K1 gap at ≥1024px).
    // The QR panel itself carries no buttons — the Code/QR/Link tabs and the
    // QR actions live outside the tabpanel. Scope to the whole Send screen,
    // not the panel (the audit's K1-wide gap: focus still hit <body>).
    const target = copyButtonRef.current
      ?? document.querySelector<HTMLElement>('[data-testid="send-screen"] button:not([disabled])');
    target?.focus({ preventScroll: true });
  }, [code, expired]);

  const spokenCode = code ? `${code.slice(0, 3).split('').join(' ')}, ${code.slice(3).split('').join(' ')}` : '';

  const body = (
    <div
      key={segment}
      ref={panelRef}
      role="tabpanel"
      id={`send-panel-${segment}`}
      aria-labelledby={`send-segments-tab-${segment}`}
      tabIndex={0}
      className="animate-[st-fade-in_180ms_var(--st-ease-move)_both] rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--st-ink)]/25"
    >
      {/* ── Code ─────────────────────────────────────────────────────── */}
      {segment === 'code' && (
        <div>
          <button
            ref={copyButtonRef}
            type="button"
            onClick={handleCopy}
            disabled={!code || expired}
            className={cn(
              'press group w-full rounded-[20px] px-4 py-5 [@media(max-height:520px)]:py-2',
              'ring-1 ring-inset ring-black/[0.06] dark:ring-white/[0.08]',
              'bg-white/60 dark:bg-white/[0.03] hover:bg-white/90 dark:hover:bg-white/[0.055]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40',
              'transition-[background-color,box-shadow,opacity,transform] duration-200',
              expired && 'opacity-50',
            )}
            data-testid="send-code-card"
          >
            <div
              className="mt-2 flex items-center justify-center gap-x-4 select-all [@media(max-height:520px)]:mt-1"
              role="group"
              aria-label={spokenCode ? `${t('code.pairingAria')}: ${spokenCode}` : t('code.pairingAria')}
              data-testid="pairing-code"
            >
              {[0, 3].map((start, halfIndex) => (
                <React.Fragment key={start}>
                  {halfIndex === 1 && (
                    <span
                      aria-hidden
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-apple-ink/20 dark:bg-white/25"
                    />
                  )}
                  <span className="flex items-baseline gap-x-1">
                    {code
                      .slice(start, start + 3)
                      .split('')
                      .map((d, i) => (
                        <span
                          key={`${start}-${i}-${d}`}
                          aria-hidden
                          className="font-medium st-code tabular-nums leading-none text-[52px] sm:text-[64px] tracking-[-0.035em] text-apple-ink dark:text-white [@media(max-height:520px)]:text-[36px]"
                        >
                          {d}
                        </span>
                      ))}
                  </span>
                </React.Fragment>
              ))}
            </div>
            <p
              className={cn(
                'mt-3 text-center text-[13px] font-medium tabular-nums [@media(max-height:520px)]:mt-1 [@media(max-height:520px)]:text-[12px]',
                expired || urgent ? 'text-status-warning-ink dark:text-status-warning-ink-dark' : 'text-apple-ink-muted dark:text-white/70',
              )}
              data-testid="code-validity"
            >
              {expired ? t('send.expired') : t('send.validFor', { t: mmss })}
            </p>
            {/* Lifecycle indicator: the same information the caption gives in
                words, as a bar you can read without parsing "1:24". It drains
                in real time against the code's actual 90 s window, so it can
                never promise more life than the code has. The brand bar
                scales without relaying out the code; only the caption warns
                when time is short. */}
            <div
              className="mx-auto mt-2 h-[3px] w-[132px] overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.10] [@media(max-height:520px)]:mt-1"
              role="presentation"
              aria-hidden
              data-testid="code-lifecycle"
            >
              <div
                className={cn(
                  'h-full rounded-full origin-left motion-reduce:transition-none transition-[transform,background-color] duration-[250ms] ease-linear',
                  expired || urgent ? 'bg-status-warning-ink dark:bg-status-warning-ink-dark' : 'bg-ember',
                )}
                style={{ transform: `scaleX(${Math.max(0, Math.min(1, remaining / 90))})` }}
              />
            </div>
            {/* Both labels share one grid cell, so the control is exactly as
                wide as the wider of the two and the swap never moves layout.
                The outgoing label sinks 4px while it fades; reduced motion
                keeps the crossfade and drops the slide. */}
            <span
              data-testid="copy-code"
              className={cn(
                'mt-3 inline-grid min-h-11 items-center justify-items-center rounded-full px-3.5 text-[13px] font-medium transition-colors duration-200',
                justCopied
                  ? 'bg-status-success/12 text-status-success-ink dark:text-status-success-ink-dark'
                  : 'text-apple-ink-muted group-hover:text-apple-ink dark:text-white/70 dark:group-hover:text-white',
              )}
            >
              <span aria-hidden={justCopied || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', justCopied ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100')}>
                <Copy className="h-4 w-4" aria-hidden />
                {t('create.copyCode')}
              </span>
              <span aria-hidden={!justCopied || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', justCopied ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0')}>
                <AlloSymbol name="check" size={16} />
                {t('create.copied')}
              </span>
            </span>
          </button>

          {expired ? (
            <button
              type="button"
              onClick={onNewCode}
              className="press mt-3 inline-flex w-full min-h-[44px] items-center justify-center gap-2 rounded-[12px] bg-ember-ink text-white text-[15px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40 focus-visible:ring-offset-2 [@media(max-height:520px)]:mt-1.5 [@media(max-height:520px)]:text-[13px]"
              data-testid="new-code"
            >
              {t('send.newCode')}
            </button>
          ) : null}
        </div>
      )}

      {/* ── QR ───────────────────────────────────────────────────────── */}
      {segment === 'qr' && (
        <ShowQr value={shareUrl} label={t('qr.art.label')} caption={t('send.qrCaption')} />
      )}

      {/* ── Link ─────────────────────────────────────────────────────── */}
      {segment === 'link' && (
        <div>
          <button
            type="button"
            disabled={!shareUrl}
            onClick={onShareLink}
            className="press flex w-full items-center gap-3 rounded-2xl bg-apple-parchment/90 dark:bg-apple-tile-1 px-4 py-3.5 min-h-[52px] text-left ring-1 ring-inset ring-black/[0.06] dark:ring-white/[0.09] hover:bg-apple-parchment dark:hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/40 transition-colors"
            title={shareUrl}
          >
            <Link2 className="w-4 h-4 shrink-0 text-apple-ink-muted dark:text-white/70" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-apple-ink dark:text-white">
              {shareUrl}
            </span>
          </button>
          <MorphButton
            label={t(canShareLink ? 'action.systemShare' : 'space.copyLink')}
            doneLabel={t('create.copied')}
            state={copiedLink ? 'done' : 'idle'}
            icon={canShareLink ? <Share2 className="w-4 h-4" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />}
            disabled={!shareUrl}
            onPress={onShareLink}
            radius={12}
            className="mt-3 w-full min-h-[44px] text-[16px] [@media(max-height:520px)]:mt-2 [@media(max-height:520px)]:text-[13px]"
            data-testid="share-link"
          />
          {onRotateLink && (
            <div className="mt-2 text-center">
              <RotateLinkButton onRotateLink={onRotateLink} />
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="st-task send-shell w-full max-w-[480px] mx-auto flex flex-col min-h-0 flex-1" data-testid="send-screen" aria-busy={isCreating}>
      <div className="st-pairing-content st-send-content min-h-0 flex-1 overflow-y-auto overscroll-contain room-scroll">
      <div className="send-lead">
      <h1 className="shrink-0 text-[34px] font-medium leading-[1.14] tracking-[-0.02em] text-apple-ink dark:text-white [text-wrap:balance] [@media(max-height:520px)]:text-[22px] [@media(max-height:520px)]:leading-none">
        {t('send.title')}
      </h1>
      {/* The instruction follows the hand-over mode: typing the code is the
          only path that needs the Receive screen — a scan or a shared link
          opens the room by itself, and saying "tap Receive" there sends the
          other person down a path they never needed. */}
      <p className="st-task-intro">{t(segment === 'qr' ? 'send.subtitleQr' : segment === 'link' ? 'send.subtitleLink' : 'send.subtitle')}</p>
      </div>
      <div className="st-send-methods">

      {isCreating && !secret ? (
        <div className="flex flex-col items-center py-12" aria-live="polite">
          <LogoTraceLoader size={56} strokeWidth={4.5} className="text-ember" aria-hidden />
          <p className="mt-3 text-[16px] font-normal text-apple-ink-muted dark:text-white/70">{t('create.creating')}</p>
        </div>
      ) : (
        <>
          <Segmented<Segment>
            className="mt-6 [@media(max-height:520px)]:mt-2.5"
            label={t('send.tabsLabel')}
            value={segment}
            onChange={choose}
            testId="send-segments"
            id="send-segments"
            panelId={(v) => `send-panel-${v}`}
            options={[
              { value: 'code', label: t('send.tab.code') },
              { value: 'qr', label: t('send.tab.qr'), ariaLabel: t('send.tab.qr') },
              { value: 'link', label: t('send.tab.link') },
            ]}
          />
          <div className="mt-5 [@media(max-height:520px)]:mt-2">
            {body}
          </div>

          {/* Unreachable server: the code stays visible (a joiner may still be
              typing it) and the alert offers one way forward. */}
          {shownError && (
            <div
              role="status"
              className="mt-4 flex items-start gap-3 rounded-2xl bg-status-danger-soft px-4 py-3.5"
              data-testid="send-offline"
            >
              <WifiOff className="mt-0.5 w-4 h-4 shrink-0 text-status-danger-ink dark:text-status-danger-ink-dark" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-snug text-apple-ink dark:text-white/85">{shownError.text}</p>
                {onRetry && <button
                  onClick={onRetry}
                  className="press mt-2 min-h-[44px] min-w-[44px] text-[13px] font-medium text-[#c2410c] dark:text-[#ffb340] underline underline-offset-2"
                  data-testid="send-retry"
                >
                  {t('common.tryAgain')}
                </button>}
              </div>
            </div>
          )}
        </>
      )}
      </div>

      {/* Prepare the payload during the wait. It is quiet while empty, and
          the hint appears only once there is something to explain. */}
      <section
        className="send-draft shrink-0"
        data-testid="send-draft"
        aria-labelledby="send-draft-label"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDraftDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDraftDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDraftDragging(false);
          if (e.dataTransfer.files?.length) addDraftFiles(e.dataTransfer.files);
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <label id="send-draft-label" htmlFor="send-draft-input" className="send-draft-label">
            {t('intent.label')}
          </label>
          {draftFiles.length > 0 && (
            <span className="mb-1.5 rounded-full bg-apple-parchment px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-apple-ink-muted dark:bg-white/[0.08] dark:text-white/70">
              {draftFiles.length}
            </span>
          )}
        </div>
        <div className="send-draft-row" data-dragging={draftDragging || undefined}>
          <textarea
            id="send-draft-input"
            ref={draftTextAreaRef}
            rows={1}
            value={draftText}
            onChange={event => changeDraftText(event.target.value)}
            onPaste={event => {
              const files = event.clipboardData?.files;
              if (files && files.length > 0) {
                event.preventDefault();
                addDraftFiles(files);
              }
            }}
            placeholder={t('composer.placeholderShort')}
            autoComplete="off"
            data-testid="send-draft-input"
            className="send-draft-input"
          />
          <button
            type="button"
            onClick={() => draftFileInput.current?.click()}
            aria-label={t('attach.add')}
            data-testid="send-draft-attach-button"
            className="send-draft-attach"
          >
            <Paperclip className="h-4 w-4" aria-hidden />
          </button>
          <input
            ref={draftFileInput}
            type="file"
            multiple
            hidden
            data-testid="send-draft-attach"
            onChange={event => {
              if (event.target.files) addDraftFiles(event.target.files);
              event.target.value = '';
            }}
          />
        </div>
        {(draftText || draftFiles.length > 0) && (
          <p className="send-draft-hint" data-testid="send-draft-hint">{t('send.draftHint')}</p>
        )}
        {draftFiles.length > 0 && (
          <ul className="send-draft-files" data-testid="send-draft-files">
            {draftFiles.map((file, index) => (
              <li key={`${file.name}-${file.size}-${file.lastModified}-${index}`}>
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                <span className="shrink-0 tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(file.size)}</span>
                <button
                  type="button"
                  aria-label={`${t('attach.remove')}: ${file.name}`}
                  onClick={() => removeDraftFile(index)}
                  className="send-draft-remove"
                >
                  <AlloSymbol name="close" size={11} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Keep the waiting state beside the invitation it describes. */}
      <div
        className="shrink-0 mt-4 [@media(max-height:520px)]:mt-2"
        aria-live="polite"
        data-testid="send-status"
      >
        <div className="flex items-center justify-center gap-2.5 rounded-full bg-white/72 dark:bg-white/[0.08] border border-black/[0.06] dark:border-white/12 px-4 min-h-[44px]">
          <span
            aria-hidden
            className="st-task-status-dot"
            data-state={shownError ? 'offline' : partnerConnecting ? 'connecting' : 'waiting'}
          />
          <span className="text-[13px] font-medium text-apple-ink dark:text-white/85">
            {shownError ? shownError.text : isCreating ? t('send.registering') : partnerConnecting ? t('send.connecting') : t('send.waiting')}
          </span>
        </div>
      </div>
      </div>
    </div>
  );
}

export default SendScreen;
