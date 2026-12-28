import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from './SessionContext';
import { makeInvitation } from './invitation';
import { shareLinkUrl } from './session/urlFragment';
import { prepareV2Create, type V2CreatePreparation } from './session/roomEnrolmentV2Lazy';
import { signalingTransportMode } from './socket';

const DESKTOP = '(min-width: 1024px) and (pointer: fine)';
type Invitation = ReturnType<typeof makeInvitation>;
type Preview = { invitation: Invitation; registration?: Promise<{ roomId: string; secret: string }>; started: boolean; promoted: boolean; v2prep?: Promise<V2CreatePreparation | undefined> };
const freshPreview = (): Preview => ({
  invitation: makeInvitation(),
  started: false,
  promoted: false,
  // Minted eagerly, client-side, before any network I/O — the QR's
  // enrolment fragment depends only on this device, never on the server,
  // so there is no reason it cannot exist before the room is registered.
  v2prep: signalingTransportMode() === 'cloudflare' ? prepareV2Create().catch(() => undefined) : undefined,
});

export function useLandingInvitation(enabled: boolean) {
  const context = useSession();
  const latest = useRef(context);
  latest.current = context;
  const [desktop, setDesktop] = useState(() => matchMedia(DESKTOP).matches);
  const [preview, setPreview] = useState(freshPreview);
  const current = useRef(preview);
  const [element, tileRef] = useState<HTMLDivElement | null>(null);
  const [registered, setRegistered] = useState(false);
  const [linkSecret, setLinkSecret] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void current.current.v2prep?.then(prep => {
      if (live && prep) setLinkSecret(prep.linkSecret);
    });
    return () => { live = false; };
  }, [preview]);


  const cancel = useCallback(() => {
    const previous = current.current;
    if (previous.promoted) return;
    const session = latest.current.session;
    const previewId = previous.invitation.roomId;
    const stillPreview = latest.current.isLandingPreview && (session.roomId === previewId || session.pendingRoomId === previewId);
    if (previous.started && stillPreview) latest.current.abandonSession(previewId);
    const next = freshPreview();
    current.current = next;
    setPreview(next);
    setRegistered(false);
    setLinkSecret(undefined);
  }, []);

  const register = useCallback((promote: boolean) => {
    const record = current.current;
    if (!promote && latest.current.session.roomId && !latest.current.isLandingPreview) {
      return Promise.reject(new Error('room already seated'));
    }
    if (promote) {
      record.promoted = true;
      latest.current.promoteLandingPreview();
    }
    if (!record.registration) {
      record.started = true;
      record.registration = Promise.resolve(record.v2prep).then(prep => latest.current.createSession(record.invitation, !promote, prep).then(result => {
        if (current.current === record) {
          // The enrolment fragment lives in prep, not in the create result —
          // setting from result alone wiped the eager mint with undefined
          // whenever registration completed after it (always, off localhost).
          const minted = prep?.linkSecret ?? result.linkSecret;
          if (minted) setLinkSecret(minted);
          setRegistered(true);
        }
        return result;
      })).catch(error => {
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
      setLinkSecret(undefined);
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
    const previous = current.current;
    const session = latest.current.session;
    const stillPreview = latest.current.isLandingPreview && (session.roomId === previous.invitation.roomId || session.pendingRoomId === previous.invitation.roomId);
    if (previous.started && !previous.promoted && stillPreview) latest.current.abandonSession(previous.invitation.roomId);
  }, []);

  return {
    desktop, tileRef, registered, send, cancel,
    // v2 links without their fragment enrol nobody — the QR stays
    // unpainted (empty url) until the eager mint resolves, never scannable-dead.
    url: signalingTransportMode() === 'cloudflare' && !linkSecret ? '' : shareLinkUrl(window.location.origin, preview.invitation.roomId, linkSecret),
    isPreview: context.isLandingPreview,
  };
}
