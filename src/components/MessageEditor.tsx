/**
 * MessageEditor — the in-place editing surface inside a bubble.
 *
 * Editing never moves the text back to the room's composer: the bubble IS
 * the editor. Same contract as the composer's formatting — a plain textarea
 * (undo, autocorrect, dictation and paste all keep working natively), and
 * the same four buttons insert the same tiny marker subset through the same
 * applyFormat helper, so what you format here renders exactly the way a
 * freshly-sent message renders.
 *
 * Keys: Escape cancels without a trace; Ctrl/Cmd+Enter saves (Enter itself
 * is a newline — these bubbles are multi-line). Save with no change is a
 * cancel, so the wire never carries a no-op edit.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { applyFormat, type FormatKind } from '../lib/richText';
import { cn } from '../lib/utils';

export function MessageEditor({
  initialText,
  onSave,
  onCancel,
}: {
  initialText: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(initialText);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Caret lands at the end of the existing text — the natural place to
  // continue a thought — and the textarea sizes to its content once.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* detached */ }
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = Math.min(el.scrollHeight, 320) + 'px';
  }, [value]);

  const apply = (kind: FormatKind) => {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    const next = applyFormat(value, start, end, kind);
    setValue(next.value);
    requestAnimationFrame(() => {
      const ta = ref.current;
      if (!ta) return;
      ta.focus();
      try { ta.setSelectionRange(next.selStart, next.selEnd); } catch { /* detached */ }
    });
  };

  const save = () => {
    const trimmed = value;
    if (!trimmed || trimmed === initialText) { onCancel(); return; }
    onSave(trimmed);
  };

  const btn = 'w-9 h-9 rounded-[10px] flex items-center justify-center text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.97] transition-[color,background-color,transform]';

  return (
    <div data-testid="message-editor-surface" className="min-w-[200px]">
      <div className="flex items-center gap-0.5 pb-1">
        {([
          ['bold', t('edit.bold'), <span key="b" className="text-[15px] font-bold leading-none">B</span>],
          ['italic', t('edit.italic'), <span key="i" className="text-[15px] font-medium italic leading-none">I</span>],
          ['code', t('edit.code'), <span key="c" className="font-sans text-[11px] leading-none">{'</>'}</span>],
          ['list', t('edit.list'), <span key="l" className="text-[15px] leading-none">≡</span>],
        ] as const).map(([kind, label, glyph]) => (
          <button
            key={kind}
            type="button"
            aria-label={label}
            title={label}
            data-testid={`edit-format-${kind}`}
            onClick={() => apply(kind)}
            className={btn}
          >
            {glyph}
          </button>
        ))}
        <span className="flex-1" />
        <button
          type="button"
          aria-label={t('action.cancel')}
          title={t('action.cancel')}
          data-testid="message-edit-cancel"
          onClick={onCancel}
          className={btn}
        >
          <X className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label={t('action.save')}
          title={t('action.save')}
          data-testid="message-edit-save"
          onClick={save}
          className={cn(btn, 'text-apple-blue hover:text-apple-blue')}
        >
          <Check className="w-4 h-4" />
        </button>
      </div>
      <textarea
        ref={ref}
        data-testid="message-editor"
        value={value}
        rows={1}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.stopPropagation(); onCancel(); return; }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); return; }
          e.stopPropagation();
        }}
        className="w-full resize-none bg-transparent text-[16px] leading-relaxed st-verbatim focus:outline-none placeholder:text-apple-ink-muted/60 dark:placeholder:text-white/35"
        aria-label={t('msg.edit')}
      />
    </div>
  );
}
