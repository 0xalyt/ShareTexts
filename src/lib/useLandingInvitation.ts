import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from './SessionContext';
import { makeInvitation } from './invitation';
import { shortCodeOf } from './utils';

const DESKTOP = '(min-width: 1024px) and (pointer: fine)';
type Invitation = ReturnType<typeof makeInvitation>;
type Preview = { invitation: Invitation; registration?: Promise<{ roomId: string; secret: string }>; started: boolean; promoted: boolean };
const freshPreview = (): Preview => ({ invitation: makeInvitation(), started: false, promoted: false });

export function useLandingInvitation(enabled: boolean) {
  const context = useSession();
  const latest = useRef(context);
  latest.current = context;
  const [desktop, setDesktop] = useState(() => matchMedia(DESKTOP).matches);
  const [preview, setPreview] = useState(freshPreview);
  const current = useRef(preview);
  const [element, tileRef] = useState<HTMLDivElement | null>(null);
  const [registered, setRegistered] = useState(false);

  const cancel = useCallback(() => {
    const previous = current.current;
    if (previous.promoted) return;
    if (previous.started && latest.current.isLandingPreview) latest.current.abandonSession();
    const next = freshPreview();
    current.current = next;
    setPreview(next);
    setRegistered(false);
  }, []);

  const register = useCallback((promote: boolean) => {
    const record = current.current;
    if (promote) {
      record.promoted = true;
      latest.current.promoteLandingPreview();
    }
    if (!record.registration) {
      record.started = true;
      record.registration = latest.current.createSession(record.invitation, !promote).then(result => {
        if (current.current === record) setRegistered(true);
        return result;
      }).catch(error => {
        record.registration = undefined;
        throw error;
      });
    }
    return record.registration;
  }, []);

  const send = useCallback(() => {
    if (!desktop || current.current.promoted) return latest.current.createSession();
    return register(true);
  }, [desktop, register]);

  useEffect(() => {
    const media = matchMedia(DESKTOP);
    const update = () => setDesktop(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const handoffActive = context.roomConnection.hasLiveDestination
      || context.roomConnection.state === 'connecting'
      || context.roomConnection.state === 'reconnecting';
    if (!context.isLandingPreview || !handoffActive) return;
    current.current.promoted = true;
    context.promoteLandingPreview();
  }, [context.isLandingPreview, context.roomConnection.hasLiveDestination, context.roomConnection.state, context.promoteLandingPreview]);

  useEffect(() => {
    if (!enabled || !desktop) {
      if (!current.current.promoted && current.current.started) cancel();
      return;
    }
    if (current.current.started && !context.isLandingPreview && !context.session.roomId && !context.session.pendingRoomId) {
      const next = freshPreview();
      current.current = next;
      setPreview(next);
      setRegistered(false);
      return;
    }
    if (!element || (context.session.roomId && !context.isLandingPreview)) return;
    let inView = false;
    let hiddenAt: number | undefined;
    let outsideAt: number | undefined;
    let registerTimer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(registerTimer);
      clearTimeout(leaveTimer);
      hiddenAt = document.visibilityState === 'visible' ? undefined : hiddenAt ?? Date.now();
      outsideAt = inView ? undefined : outsideAt ?? Date.now();
      if (inView && document.visibilityState === 'visible') {
        if (!current.current.started) registerTimer = setTimeout(() => { void register(false).catch(() => {}); }, 1500);
      } else {
        const since = Math.min(hiddenAt ?? Infinity, outsideAt ?? Infinity);
        leaveTimer = setTimeout(cancel, Math.max(0, since + 120_000 - Date.now()));
      }
    };
    const observer = new IntersectionObserver(entries => {
      inView = entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5);
      update();
    }, { threshold: [0, 0.5] });
    observer.observe(element);
    document.addEventListener('visibilitychange', update);
    return () => {
      observer.disconnect();
      clearTimeout(registerTimer);
      clearTimeout(leaveTimer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [enabled, desktop, element, preview, context.session.roomId, context.session.pendingRoomId, context.isLandingPreview, cancel, register]);

  useEffect(() => () => {
    if (current.current.started && !current.current.promoted && latest.current.isLandingPreview) latest.current.abandonSession();
  }, []);

  return {
    desktop, tileRef, registered, send, cancel,
    url: `${window.location.origin}/s/${shortCodeOf(preview.invitation.roomId)}`,
    isPreview: context.isLandingPreview,
  };
}
