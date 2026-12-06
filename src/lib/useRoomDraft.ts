import { useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { discardDraftArchives, loadDraft, saveDraft, type ComposerDraft } from './draftStore';
import { composerIntentGeneration } from './composerIntent';

type Fields = Pick<ComposerDraft, 'text' | 'attachments'> & { pendingShares: NonNullable<ComposerDraft['pendingShares']> };
const empty = (): Fields => ({ text: '', attachments: [], pendingShares: [] });

/** Each device has a composer of its own. Flush before switching, cancel a
 * stale restore, and never expose the previous device's draft for one frame. */
export function useRoomDraft(key: string | null) {
  const [state, setState] = useState<{ key: string | null; ready: boolean; fields: Fields }>({ key, ready: false, fields: empty() });
  const latest = useRef(state);
  latest.current = state;
  useLayoutEffect(() => {
    let cancelled = false;
    const generation = composerIntentGeneration();
    setState({ key, ready: false, fields: empty() });
    if (key) void loadDraft(key).then(draft => {
      if (cancelled) return;
      setState({ key, ready: true, fields: draft ? {
        text: draft.text,
        attachments: draft.attachments.filter(a => a.file && a.file.size > 0),
        pendingShares: draft.pendingShares ?? [],
      } : empty() });
    });
    return () => {
      cancelled = true;
      const current = latest.current;
      if (key && current.key === key && current.ready) {
        if (generation === composerIntentGeneration()) void saveDraft(key, { ...current.fields, updatedAt: Date.now() });
        else discardDraftArchives(current.fields.attachments);
      }
    };
  }, [key]);
  useEffect(() => {
    if (!key || state.key !== key || !state.ready) return;
    const generation = composerIntentGeneration();
    const timer = setTimeout(() => {
      if (generation === composerIntentGeneration()) void saveDraft(key, { ...state.fields, updatedAt: Date.now() });
    }, 250);
    return () => clearTimeout(timer);
  }, [key, state]);
  const setters = useMemo(() => {
  function setter<K extends keyof Fields>(field: K) {
    return (value: SetStateAction<Fields[K]>) => setState(previous => {
      if (!previous.ready) return previous;
      const next = typeof value === 'function' ? (value as (v: Fields[K]) => Fields[K])(previous.fields[field]) : value;
      return { ...previous, fields: { ...previous.fields, [field]: next } };
    });
  }
  return { setInputText: setter('text'), setAttachments: setter('attachments'), setPendingShares: setter('pendingShares') };
  }, []);
  const ready = state.key === key && state.ready;
  const fields = ready ? state.fields : empty();
  return { inputText: fields.text, attachments: fields.attachments, pendingShares: fields.pendingShares, ...setters, draftReady: ready };
}
