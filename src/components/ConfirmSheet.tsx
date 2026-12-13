import React, { useRef, useEffect } from 'react';
import { useIsPresent } from 'motion/react';
import { Sheet } from './ui/Sheet';

/**
 * The two action buttons, as a CHILD of the sheet's AnimatePresence so
 * `useIsPresent` reports the sheet's presence.
 *
 * While the sheet slides out it is still mounted — and still clickable — for
 * the whole spring. Without this guard a second tap in that window fires
 * onConfirm again, which on a destructive sheet means "Disconnect" or
 * "Clear all" runs twice. `isPresent` flips false the instant exit begins,
 * so we drop the handlers then; the buttons also stop responding to hover,
 * which reads correctly as "this is already happening".
 */
function ConfirmActions({
  confirmLabel,
  cancelLabel,
  destructive,
  confirmRef,
  cancelRef,
  onConfirm,
  onCancel,
}: {
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
  confirmRef: React.RefObject<HTMLButtonElement | null>;
  cancelRef: React.RefObject<HTMLButtonElement | null>;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const isPresent = useIsPresent();
  const gate = (fn: () => void) => () => {
    if (isPresent) fn();
  };
  return (
    <div className="px-4 pb-3 pt-2 flex flex-col-reverse sm:flex-col gap-2">
      <button
        ref={cancelRef}
        type="button"
        data-autofocus={destructive || undefined}
        onClick={gate(onCancel)}
        className="w-full min-h-[46px] rounded-[12px] bg-black/[0.045] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.11] text-[15px] font-medium text-apple-ink dark:text-white transition-colors active:scale-[0.97] disabled:opacity-60"
        disabled={!isPresent}
      >
        {cancelLabel}
      </button>
      <button
        ref={confirmRef}
        type="button"
        data-autofocus={destructive ? undefined : true}
        onClick={gate(onConfirm)}
        disabled={!isPresent}
        className={
          destructive
            ? 'w-full min-h-[46px] rounded-[12px] bg-status-danger hover:bg-status-danger-strong text-[16px] font-medium text-white transition-colors active:scale-[0.97] disabled:opacity-60'
            : 'w-full min-h-[46px] rounded-[12px] bg-ember-ink hover:bg-ember-ink-hover text-[15px] font-medium text-white transition-colors active:scale-[0.97] disabled:opacity-60'
        }
      >
        {confirmLabel}
      </button>
    </div>
  );
}

/**
 * ConfirmSheet — one decision, in the app's sheet grammar.
 *
 * Slides up from the bottom edge on mobile (thumb-reach, iOS action-sheet
 * grammar, and now pull-down-or-throw to cancel); on ≥sm screens it becomes
 * a centered compact dialog, which is the desktop-appropriate form of the
 * same decision. Backdrop click, Escape, dragging it away or Cancel all
 * dismiss; the destructive action confirms. Focus is trapped while open and
 * restored on close. Where focus lands depends on what confirming means:
 * a destructive sheet opens with focus on CANCEL — a reflexive Enter the
 * moment the sheet appears must never execute "Disconnect" or "Clear all"
 * (macOS destructive-alert grammar: the safe action is the default). A
 * non-destructive sheet still arms its confirm action.
 */
export function ConfirmSheet({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  destructive = true,
  returnFocusTo,
}: {
  open: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  destructive?: boolean;
  returnFocusTo?: () => HTMLElement | null;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Initial focus: Cancel for a destructive sheet (a reflexive Enter must
  // never fire the destructive action), the armed action otherwise. Escape
  // is owned by the sheet container.
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      (destructive ? cancelRef : confirmRef).current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, destructive]);

  return (
    <Sheet
      open={open}
      onClose={onCancel}
      returnFocusTo={returnFocusTo}
      label={title}
      maxWidth={380}
      z={100}
      closeButton={false}
      scroll="none"
      testId="confirm-sheet"
    >
      <div className="px-6 pt-2 sm:pt-5 pb-1 text-center">
        <h3 className="text-[17px] font-medium text-apple-ink dark:text-white tracking-[-0.01em]">{title}</h3>
        {body && (
          <p className="mt-1.5 text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">{body}</p>
        )}
      </div>
      <ConfirmActions
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        destructive={destructive}
        confirmRef={confirmRef}
        cancelRef={cancelRef}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </Sheet>
  );
}
