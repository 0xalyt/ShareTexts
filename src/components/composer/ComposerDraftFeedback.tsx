/**
 * ComposerDraftFeedback — everything the composer tells you about the SIZE of
 * what you're typing, in one place:
 *
 *  - the oversize rescue: the moment the draft crosses the message budget, the
 *    rule is stated once and the way out is one tap — the text becomes the
 *    .txt file the user obviously meant to send, named from its own first
 *    line. Proactive on every viewport, not after a failed send attempt.
 *  - the payload readout (desktop): once the draft holds ≥1 KB the honest
 *    byte count shows; ≥50 KB is marked as a large payload that travels in
 *    parts.
 */
import React from 'react';
import { useI18n } from '../../lib/i18n';
import { MAX_TEXT_BYTES } from '../../lib/transferShared';
import { cn, formatBytes } from '../../lib/utils';

export function ComposerDraftFeedback({
  inputText,
  inputBytes,
  onConvertToFile,
}: {
  inputText: string;
  inputBytes: number;
  /** Receives the .txt File built from the draft; the parent stages it as an
   *  attachment and clears the composer. */
  onConvertToFile: (file: File) => void;
}) {
  const { t } = useI18n();
  const inputOverTextBudget = inputBytes > MAX_TEXT_BYTES;
  const isLargeInput = inputBytes > 50000;

  const convert = () => {
    if (!inputText) return;
    const firstLine = inputText.split('\n', 1)[0].trim();
    const slug = firstLine.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    onConvertToFile(new File([inputText], `${slug || 'message'}.txt`, { type: 'text/plain' }));
  };

  return (
    <>
      {inputOverTextBudget && (
        <div data-testid="composer-oversize-offer" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 rounded-xl bg-status-warning/10 dark:bg-status-warning/15" role="status">
          <span className="flex-1 min-w-[10rem] text-[13px] font-medium leading-snug text-status-danger-ink dark:text-status-danger-ink-dark">
            {t('composer.tooLong', { max: formatBytes(MAX_TEXT_BYTES) })}
          </span>
          <button
            type="button"
            data-testid="composer-send-as-file"
            onClick={convert}
            className="shrink-0 min-h-[36px] px-3 rounded-full bg-apple-ink text-white text-[13px] font-semibold transition-transform duration-150 active:scale-[0.97] dark:bg-white dark:text-night-900"
          >
            {t('composer.sendAsFile')}
          </button>
        </div>
      )}
      {inputText.length >= 1024 && (
        <div className="hidden sm:flex items-center justify-end gap-1.5 text-[12px] font-medium text-apple-ink-muted dark:text-white/65 px-1" aria-live="polite">
          {isLargeInput && (
            <span className="text-apple-ink dark:text-white font-medium">{t('composer.largePayload')}</span>
          )}
          <span className={cn('tnum', isLargeInput && 'font-medium', inputOverTextBudget && 'text-status-danger-ink dark:text-status-danger-ink-dark')}>{formatBytes(inputBytes)}</span>
        </div>
      )}
    </>
  );
}
