import React, { useMemo, useRef } from 'react';
import { ArrowUp } from 'lucide-react';
import { detectCode, tokenizeCode } from '../lib/codeDetect';

type MessageComposerProps = {
  inputRef: React.Ref<HTMLTextAreaElement>;
  input: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { 'data-testid'?: string };
  onSend: React.MouseEventHandler<HTMLButtonElement>;
  sendDisabled: boolean;
  sendLabel: string;
  sendTestId: string;
};

/** VS Code Dark+ token colors — the same palette the bubbles render. */
const TOKEN_COLORS: Record<string, string> = {
  plain: '#d4d4d4',
  keyword: '#569cd6',
  string: '#ce9178',
  comment: '#6a9955',
  number: '#b5cea8',
  type: '#4ec9b0',
  func: '#dcdcaa',
};

// Detection in the composer is a per-keystroke cost, so it carries an honest
// bound: past this size the composer stays plain while the sent bubble still
// renders fully colored. 40K chars of code in one message is already a file's
// job in spirit.
const COMPOSER_CODE_DETECT_MAX = 40_000;

/** Shared editing row. Each transport owns its draft, files and send rules.
 *
 *  When the draft is recognizably code, the row itself becomes the dark
 *  surface: a highlighted mirror sits under the transparent textarea — same
 *  font metrics, same padding, scroll positions synced — so the letters
 *  colorize while the textarea keeps everything native: undo, autocorrect,
 *  selection, dictation, paste. Prose never triggers any of it. */
export function MessageComposer({ inputRef, input, onSend, sendDisabled, sendLabel, sendTestId }: MessageComposerProps) {
  const value = typeof input.value === 'string' ? input.value : '';
  const detection = useMemo(
    () => (value.length >= 8 && value.length <= COMPOSER_CODE_DETECT_MAX ? detectCode(value) : { lang: null, isCode: false }),
    [value],
  );
  const codeMode = detection.isCode;
  const tokens = useMemo(
    () => (codeMode ? tokenizeCode(value, detection.lang) : null),
    [codeMode, value, detection.lang],
  );
  const mirrorRef = useRef<HTMLDivElement>(null);

  // One font+leading for both layers — any drift here would misalign the
  // mirror, so the values live in exactly one template string.
  const codeType = 'font-mono text-[13px] leading-[22px]';

  return (
    <div className={`relative flex items-end gap-1.5 pl-2.5 pr-[5px] transition-colors rounded-[14px] ${codeMode ? 'bg-[#1e1e1e] mx-1 mb-1' : ''}`}>
      <div className="relative flex-1 min-w-0">
        {codeMode && tokens && (
          <div
            ref={mirrorRef}
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 overflow-hidden py-[9px] pl-2 pr-0.5 ${codeType} whitespace-pre-wrap [overflow-wrap:anywhere]`}
          >
            {tokens.map((tok, i) => (
              <span key={i} style={{ color: TOKEN_COLORS[tok.type] }}>{tok.text}</span>
            ))}
            {/* Trailing newline hack: the textarea counts a final newline's
                line in its height, a pre does not — one zero-width occupant. */}
            {'\u200b'}
          </div>
        )}
        <textarea
          ref={inputRef}
          rows={1}
          {...input}
          onScroll={(e) => {
            const mirror = mirrorRef.current;
            if (mirror) {
              mirror.scrollTop = (e.target as HTMLTextAreaElement).scrollTop;
              mirror.scrollLeft = (e.target as HTMLTextAreaElement).scrollLeft;
            }
            input.onScroll?.(e);
          }}
          className={
            codeMode
              ? `relative flex-1 min-w-0 min-h-[44px] max-h-[30vh] w-full resize-none bg-transparent py-[9px] pl-2 pr-0.5 text-transparent caret-[#d4d4d4] placeholder:text-white/30 focus:outline-none ${codeType} whitespace-pre-wrap [overflow-wrap:anywhere] selection:bg-white/20`
              // w-full is load-bearing, not cosmetic: without it the textarea
              // keeps its intrinsic cols width while the flex parent (min-w-0)
              // shrinks past it on a narrow phone — the field then overflows
              // the row and paints over the send button, swallowing its clicks.
              : "w-full flex-1 min-w-0 min-h-[44px] max-h-[30vh] resize-none bg-transparent py-[9px] pl-2 pr-0.5 text-apple-ink dark:text-white placeholder:text-apple-ink-muted/70 dark:placeholder:text-white/35 focus:outline-none text-[16px] leading-[26px] st-verbatim placeholder-shown:whitespace-nowrap placeholder-shown:text-ellipsis placeholder-shown:overflow-hidden"
          }
        />
      </div>
      <button
        type="button"
        data-testid={sendTestId}
        onClick={onSend}
        disabled={sendDisabled}
        aria-label={sendLabel}
        aria-keyshortcuts="Enter"
        className="st-send-button w-[44px] h-[44px] rounded-full flex items-center justify-center shrink-0 text-white bg-ember hover:bg-brand-strong disabled:bg-apple-hairline dark:disabled:bg-white/15 disabled:shadow-none disabled:text-apple-ink-muted/60 dark:disabled:text-white/30 shadow-[0_1px_3px_rgba(240,100,19,0.35)]"
      >
        <ArrowUp className="w-5 h-5" strokeWidth={2.4} aria-hidden />
      </button>
    </div>
  );
}
