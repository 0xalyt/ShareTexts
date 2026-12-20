import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { discardDraftArchives, loadDraft, saveDraft } from './draftStore';
import { composerIntentGeneration } from './composerIntent';
import { restoreDraftFields, protectUnsentDraft } from './roomDraftFields';

type Fields = ReturnType<typeof restoreDraftFields>;
const empty = () => restoreDraftFields(null);

/** Each device has a composer of its own. Flush before switching, cancel a
 * stale restore, and never expose the previous device's draft for one frame. */
export function useRoomDraft(key: string | null) {
  const [state, setState] = useState<{ key: string | null; ready: boolean; fields: Fields }>({ key, ready: false, fields: empty() });
  const latest = useRef(state);
  // Loading or revisiting a draft is not an edit. An idle tab must never
  // rewrite its old snapshot over a newer draft saved by another tab.
  const persistedFields = useRef<Fields | null>(null);
  latest.current = state;
  const persist = useCallback((roomKey: string, fields: Fields) => {
    if (fields === persistedFields.current) return;
    const generation = composerIntentGeneration();
    void saveDraft(roomKey, { ...fields, updatedAt: Date.now() }).then(saved => {
      // A failed/aborted write remains dirty, and an older write cannot
      // acknowledge a newer edit or a different device's restored fields.
      if (saved && latest.current.key === roomKey && latest.current.fields === fields && generation === composerIntentGeneration()) persistedFields.current = fields;
    });
  }, []);
  useLayoutEffect(() => {
    let cancelled = false;
    const generation = composerIntentGeneration();
    setState({ key, ready: false, fields: empty() });
    if (key) void loadDraft(key).then(draft => {
      if (cancelled) return;
      const fields = restoreDraftFields(draft);
      persistedFields.current = fields;
      setState({ key, ready: true, fields });
    });
    return () => {
      cancelled = true;
      const current = latest.current;
      if (key && current.key === key && current.ready) {
        if (generation !== composerIntentGeneration()) discardDraftArchives(current.fields.attachments);
        else persist(key, current.fields);
      }
    };
  }, [key, persist]);
  useEffect(() => {
    if (!key || state.key !== key || !state.ready) return;
    const generation = composerIntentGeneration();
    const timer = setTimeout(() => {
      const current = latest.current;
      if (current.key === key && current.ready && generation === composerIntentGeneration()) persist(key, current.fields);
    }, 250);
    return () => clearTimeout(timer);
  }, [key, state, persist]);
  useEffect(() => {
    if (!key) return;
    const generation = composerIntentGeneration();
    const currentDraft = () => {
      const current = latest.current;
      return current.key === key && current.ready && generation === composerIntentGeneration() ? current.fields : null;
    };
    const flush = () => {
      const draft = currentDraft();
      if (draft) persist(key, draft);
    };
    const beforeLeave = (event: BeforeUnloadEvent) => {
      const draft = currentDraft();
      if (!draft) return;
      flush();
      protectUnsentDraft(event, draft);
    };
    const whenHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('beforeunload', beforeLeave);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', whenHidden);
    return () => {
      window.removeEventListener('beforeunload', beforeLeave);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', whenHidden);
    };
  }, [key, persist]);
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
