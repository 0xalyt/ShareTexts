import type { ComposerDraft } from './draftStore';

type Fields = Pick<ComposerDraft, 'text' | 'attachments'> & { pendingShares: NonNullable<ComposerDraft['pendingShares']> };

export function restoreDraftFields(draft: ComposerDraft | null): Fields {
  return draft ? {
    text: draft.text,
    attachments: draft.attachments.filter(a => a.file && a.file.size >= 0),
    pendingShares: draft.pendingShares ?? [],
  } : { text: '', attachments: [], pendingShares: [] };
}

/** Use the browser's own confirmation; never claim an async draft write is durable. */
export function protectUnsentDraft(event: BeforeUnloadEvent, draft: Fields) {
  if (!draft.text.trim() && !draft.attachments.length && !draft.pendingShares.some(share => share.text.trim() || share.files.length)) return;
  event.preventDefault();
  event.returnValue = '';
}
