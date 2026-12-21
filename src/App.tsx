/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useLayoutEffect, lazy, Suspense } from 'react';
import { useSession } from './lib/SessionContext';
import { RoomWorkspaceProvider, useRoomWorkspace } from './lib/RoomWorkspace';
import { I18nProvider, useI18n } from './lib/i18n';
import { navigateInApp, onInAppLinkClick } from './lib/navigation';
import { updateRoomBadge } from './lib/roomBadge';
// Gravity UI icons aliased onto the names this file already uses.
import { X as X, ArrowLeft, SquareArrowOutUpRight as DoorOpen } from 'lucide-react';
import { ShareTextsLogo } from './components/ShareTextsLogo';
const SceneNotFound = lazy(() => import('./components/art/Scenes').then(m => ({ default: m.SceneNotFound })));
import { PageHeader } from './components/PageHeader';
import { BrandLockup } from './components/BrandLockup';
import { TactileButton } from './components/TactileButton';
import { markAppUsed } from './lib/rating';
import { logError } from './lib/logRedaction';
import { SpeedInsights } from '@vercel/speed-insights/react';
const InstallNudge = lazy(() => import('./components/InstallNudge').then(m => ({ default: m.InstallNudge })));
// iOS share activation can only ever appear after an earned transfer —
// it is lazy so non-iOS devices never download a byte of it, and the first
// paint never pays for it either.
const IosShareActivation = lazy(() => import('./components/IosShareActivation'));
import { Bar, SkeletonGate } from './components/SkeletonScreen';
import { OfflineBanner } from './components/AnnouncementBar';

// SingleScreenApp (the landing IS the app) loads eagerly — one less network
// round-trip before the hero is interactive. Docs/Legal stay lazy: they are
// separate routes, streamed in only when visited.
import { SingleScreenApp } from './views/SingleScreenApp';
const loadDocs = () => import('./views/Docs');
const loadChangelog = () => import('./views/Changelog');
const Docs = lazy(() => loadDocs().then(m => ({ default: m.Docs })));
const About = lazy(() => import('./views/About').then(m => ({ default: m.About })));
const Changelog = lazy(() => loadChangelog().then(m => ({ default: m.Changelog })));
const Legal = lazy(() => import('./views/Legal').then(m => ({ default: m.Legal })));
const SpaceView = lazy(() => import('./views/SpaceView').then(m => ({ default: m.SpaceView })));
const GlobalTransferPill = lazy(() => import('./components/GlobalTransferPill').then(m => ({ default: m.GlobalTransferPill })));

export function prepareReadingRoute(pathname: string) {
  if (pathname === '/docs') return loadDocs();
  if (pathname === '/changelog') return loadChangelog();
}

/**
 * DisconnectToast — the "that's it" moment, demoted from a full screen to a
 * quiet banner. The user is returned to the landing page instantly; this
 * small toast simply tells them WHY, then fades itself out. Auto-dismisses
 * after ~5.5s and can be closed with the ✕. The width is explicit, never
 * shrink-to-fit: an auto-width fixed flex box measured the text column at
 * 71px and the verdict wrapped into a two-word-wide ladder (measured 2026-12-19).
 */
function DisconnectToast({ reason, onDone }: { reason: string, onDone: () => void }) {
  const { t } = useI18n();
  // Set when the dead room's unsent draft was handed to the next room's
  // composer — the verdict then carries that truth too.
  const [draftKept, setDraftKept] = useState(false);
  useEffect(() => {
    const onKept = () => setDraftKept(true);
    window.addEventListener('sharetexts:draft-preserved', onKept);
    return () => window.removeEventListener('sharetexts:draft-preserved', onKept);
  }, []);
  const heading = reason === 'expired'
    ? t('app.ended.heading.expired')
    : reason === 'manual_close'
      ? t('app.ended.heading.manual')
      : reason === 'stay_leave'
        ? t('app.ended.heading.stayLeave')
        : t('app.ended.heading.closed');
  const copy = reason === 'expired'
    ? t('app.ended.body.expired')
    : reason === 'manual_close'
      ? t('app.ended.body.manual')
      : reason === 'stay_leave'
        ? t('app.ended.body.stayLeave')
        : t('app.ended.body.closed');
  // Auto-fade: the message is auxiliary, it must never trap attention.
  useEffect(() => {
    const timer = setTimeout(onDone, 5500);
    return () => clearTimeout(timer);
  }, [onDone]);

  return (
    <div
      role="status"
      data-testid="disconnect-toast"
      className="fixed top-4 left-1/2 -translate-x-1/2 z-[90] overflow-hidden w-[calc(100vw-32px)] max-w-[460px] flex items-start gap-3 pl-3.5 pr-2 py-3 rounded-[16px] bg-white dark:bg-apple-tile-2 border border-black/[0.08] dark:border-white/[0.1] shadow-[0_12px_40px_-12px_rgba(0,0,0,0.25)] motion-safe:animate-[toast-in_0.28s_cubic-bezier(0.22,1,0.36,1)]"
    >
      <span className="shrink-0 w-8 h-8 rounded-full bg-apple-parchment dark:bg-white/[0.07] flex items-center justify-center">
        <DoorOpen className="w-4 h-4 text-apple-ink-muted dark:text-white/60" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-apple-ink dark:text-white leading-snug">{heading}</span>
        <span className="block text-[12px] text-apple-ink-muted dark:text-white/65 leading-snug mt-0.5">{copy}</span>
        {draftKept && <span className="block text-[12px] text-apple-ink-muted dark:text-white/65 leading-snug mt-0.5">{t('app.ended.draftKept')}</span>}
      </span>
      <button
        onClick={onDone}
        aria-label={t('details.close')}
        className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center text-apple-ink-muted hover:text-apple-ink dark:text-white/65 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
      >
        <X className="w-3.5 h-3.5" />
      </button>
      {/* Lifetime bar — the toast tells you how long it plans to stay. */}
      <span aria-hidden className="st-toast-timer absolute bottom-0 left-0 h-[2px] w-full bg-ember/70" />
    </div>
  );
}

function LoadingShellRemoval() {
  useLayoutEffect(() => {
    const shell = document.getElementById('loading-shell');
    if (!shell) return undefined;
    shell.classList.add('fade-out');
    const timer = setTimeout(() => shell.remove(), 160);
    return () => clearTimeout(timer);
  }, []);
  return null;
}

/**
 * Boot skeleton for lazy ROUTES (Docs/Legal). Mirrors each page's real
 * geometry — a header bar and a centered reading column — so the swap
 * from skeleton to content moves nothing. (The main app itself loads
 * eagerly and never shows this.)
 */
function RouteSkeleton({ wide }: { wide?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="min-h-dvh bg-apple-canvas dark:bg-night-900 font-sans">
      <div className="max-w-6xl mx-auto px-6 h-14 flex items-center gap-2" aria-hidden>
        <Bar className="h-6 w-6 !rounded-[8px]" />
        <Bar className="h-3.5 w-24" />
      </div>
      <div
        role="status"
        aria-live="polite"
        aria-label={t('common.loading')}
        className={cnRoute(wide)}
      >
        <Bar className="h-8 w-[55%]" />
        <Bar className="mt-4 h-3 w-[35%]" />
        <div className="mt-9 space-y-3">
          {[92, 100, 96, 88, 100, 74].map((w, i) => (
            <Bar key={i} className="h-3" style={{ width: `${w}%` }} />
          ))}
        </div>
        <div className="mt-8 space-y-3">
          {[100, 94, 82].map((w, i) => (
            <Bar key={i} className="h-3" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}
function cnRoute(wide?: boolean) {
  return wide
    ? 'max-w-6xl mx-auto px-6 py-10 flex gap-8'
    : 'max-w-2xl mx-auto px-6 py-10 sm:py-14';
}

/**
 * CapabilityGate — an honest screen for browsers that cannot run ShareTexts.
 * The app's core is RTCPeerConnection; without it (Tor Safest, hard-blocked
 * WebRTC, ancient engines) nothing can work, and a dead UI that looks alive
 * is worse than a clear explanation. Everything short of this degrades
 * gracefully — this gate only fires when transfer is truly impossible.
 */
function CapabilityGate({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [ok] = useState(() => {
    try {
      if (['/docs', '/about', '/privacy', '/terms', '/changelog'].includes(window.location.pathname)) return true;
      const RTC = (window as unknown as { RTCPeerConnection?: unknown; webkitRTCPeerConnection?: unknown }).RTCPeerConnection
        ?? (window as unknown as { webkitRTCPeerConnection?: unknown }).webkitRTCPeerConnection;
      if (typeof RTC === 'undefined') return false;
      // Feature-detect the language surface the bundle assumes. IE11 and
      // other pre-ES2015 engines never reach a working app anyway.
      if (typeof window.Promise === 'undefined' || typeof window.Map === 'undefined' || typeof window.Symbol === 'undefined') return false;
      return true;
    } catch { return false; }
  });
  if (ok) return <>{children}</>;
  return (
    <div className="min-h-dvh flex flex-col items-center justify-center text-center px-6 bg-apple-canvas dark:bg-night-900">
      <ShareTextsLogo size={44} mono />
      <h1 className="st-h3 mt-5 text-apple-ink dark:text-white max-w-[420px]">{t('compat.title')}</h1>
      <p className="mt-3 text-[16px] text-apple-ink-muted dark:text-white/65 leading-relaxed max-w-[440px]">{t('compat.body')}</p>
    </div>
  );
}

function ErrorFallback({ onReset }: { onReset: () => void }) {
  // Rendered by the class boundary, which sits above the providers — static
  // English is intentional (recovery copy must never depend on a broken tree).
  // Design: calm recovery — the brand lockup, one honest headline, one
  // explanation, one primary path forward and two quiet alternatives.
  return (
    <div className="min-h-dvh flex flex-col bg-apple-canvas dark:bg-night-900">
      {/* Static English, same header geometry as the rest of the product.
          The theme switch is deliberately absent: the error can fire before
          the providers mount, and a control that cannot work is worse than
          no control. */}
      <header className="shrink-0 bg-apple-canvas dark:bg-night-900 border-b border-apple-divider dark:border-white/[0.06]">
        <div className="max-w-6xl mx-auto px-6 h-14 flex items-center">
          <div className="flex items-center gap-2 shrink-0">
            <a
              href="/"
              className="flex items-center justify-center min-w-[44px] min-h-[44px] -ml-2 rounded-full text-apple-ink-muted dark:text-white/60 hover:text-apple-ink dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
              aria-label="ShareTexts, back to home"
            >
              <ArrowLeft className="w-4 h-4" />
            </a>
            <BrandLockup compact />
          </div>
          <div className="flex items-center gap-4 sm:gap-5 ml-auto">
            <a href="/docs" className="text-[13px] font-medium text-apple-ink-muted dark:text-white/60 hover:text-apple-ink dark:hover:text-white transition-colors">Docs</a>
            <a href="/about" className="text-[13px] font-medium text-apple-ink-muted dark:text-white/60 hover:text-apple-ink dark:hover:text-white transition-colors">About</a>
          </div>
        </div>
      </header>
      <main className="flex-1 flex flex-col items-center justify-center px-6 text-center">
        {/* The state is the icon: the mark mid-"connecting" inside a calm
            tile — a system that hiccuped, not a product that broke. */}
        <div className="w-[76px] h-[76px] rounded-[24px] bg-white dark:bg-surface-dark border border-apple-divider/70 dark:border-white/[0.08] shadow-[0_12px_40px_-12px_rgba(0,0,0,0.18)] flex items-center justify-center mb-7">
          <ShareTextsLogo size={36} motion="connecting" className="opacity-90" />
        </div>
        {/* Offline honesty: the most common crash on a phone is a lazy chunk
            failing to load because the connection dropped — and for that
            case "the error is on our side" is a lie. When the browser says
            there is no network, say what actually happened. Static English
            either way: this screen must never depend on a broken tree. */}
        <h2 className="st-display text-[34px] text-apple-ink dark:text-white mb-2.5">
          {typeof navigator !== 'undefined' && !navigator.onLine ? 'You\u2019re offline' : 'Something went wrong'}
        </h2>
        <p className="text-[16px] text-apple-ink-muted dark:text-white/60 max-w-sm mb-8 leading-relaxed">
          {typeof navigator !== 'undefined' && !navigator.onLine
            ? 'The connection dropped while loading. Your data is safe — reconnect and try again.'
            : 'ShareTexts couldn\'t load properly. Your data is safe — nothing was lost.'}
        </p>
        <TactileButton onClick={onReset} variant="primary" size="lg">Return to ShareTexts</TactileButton>
        <div className="mt-5 flex items-center gap-5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65">
          <a href="/" className="hover:text-apple-ink dark:hover:text-white transition-colors">Go home</a>
          <span aria-hidden className="w-1 h-1 rounded-full bg-apple-divider" />
          <a href="/about" className="hover:text-apple-ink dark:hover:text-white transition-colors">About</a>
          <span aria-hidden className="w-1 h-1 rounded-full bg-apple-divider" />
          <a href="/docs" className="hover:text-apple-ink dark:hover:text-white transition-colors">Open docs</a>
        </div>
      </main>
      <footer className="shrink-0 pb-6 text-center text-[12px] font-medium text-apple-ink-muted dark:text-white/65">
        {typeof navigator !== 'undefined' && !navigator.onLine
          ? 'A retry once you are back online clears this.'
          : 'If this keeps happening, the error is on our side — it usually clears with a retry.'}
      </footer>
    </div>
  );
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ErrorBoundary = class extends (React.Component as any) {
  state = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  // Log every caught crash: a silent boundary turns "something broke" into an
  // undiscoverable bug (the UI offers no clue what failed).
  componentDidCatch(error: Error, info: unknown) {
    logError('[ShareTexts] render crash:', error, info);
  }
  render() {
    if (this.state.error) {
      return <ErrorFallback onReset={() => { try { localStorage.removeItem('sharetext.session.v1'); } catch {} window.location.href = '/'; }} />;
    }
    return (this.props as any).children;
  }
};

function AppContent() {
  const { t } = useI18n();
  const { session, leaveView } = useSession();
  const { rooms, activeId, selectRoom } = useRoomWorkspace();
  // The routes below read window.location at render time, so the router only
  // knows the world changed when SOMETHING re-renders it. Two signals mean
  // "the URL moved": the browser's own back/forward (popstate — previously a
  // dead key in this app: the bar changed, nothing answered) and the app's
  // own in-place handoffs ('st:navigate' — used by space sheets and same-origin
  // in-app links so RoomWorkspaceProvider stays mounted and live transfers
  // keep running while the user moves around the app).
  const [, setNavTick] = useState(0);
  useEffect(() => {
    const rerender = () => setNavTick(tick => tick + 1);
    window.addEventListener('popstate', rerender);
    window.addEventListener('st:navigate', rerender);
    document.addEventListener('click', onInAppLinkClick);
    return () => {
      window.removeEventListener('popstate', rerender);
      window.removeEventListener('st:navigate', rerender);
      document.removeEventListener('click', onInAppLinkClick);
    };
  }, []);

  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const isRoomRoute = pathname === '/' || pathname.startsWith('/s/') || /^\/space\/(create|join)\/?$/i.test(pathname);
  // WorkspaceRoom carries no `active` property: activeness is the activeId
  // comparison. (A `.active` lookup here once read `undefined` on every room,
  // so the on-screen room fed the off-screen pill and two pills truthfully
  // reported the same transfer at once.)
  const activeRoom = rooms.find(room => room.id === activeId);
  const transferRoom = (activeRoom?.transfer ? activeRoom : null) ?? rooms.find(room => (room.transfer?.pending ?? 0) > 0) ?? null;
  const offRoomTransferRoom = isRoomRoute
    ? rooms.find(room => room.id !== activeId && (room.transfer?.pending ?? 0) > 0) ?? null
    : transferRoom;

  // Keep the browser tab title/favicon reflecting an active transfer even
  // while SingleScreenApp is unmounted on /docs, /about, /space, etc.
  useEffect(() => {
    if (isRoomRoute) return;
    updateRoomBadge({
      inRoomView: false,
      connected: transferRoom ? transferRoom.connectionState === 'live' : false,
      connecting: transferRoom ? transferRoom.connectionState !== 'live' && transferRoom.connectionState !== 'offline-terminal' && transferRoom.connectionState !== 'idle' : false,
      partnerName: null,
      unread: 0,
      transfer: transferRoom?.transfer ?? null,
    });
  }, [isRoomRoute, pathname, transferRoom]);

  const floatingTransferPill = offRoomTransferRoom?.transfer ? (
    <Suspense fallback={null}>
      <GlobalTransferPill
        transfer={offRoomTransferRoom.transfer}
        roomLabel={offRoomTransferRoom.label || t('room.title')}
        onReturn={() => {
          selectRoom(offRoomTransferRoom.id);
          if (!isRoomRoute || pathname !== '/') navigateInApp('/');
        }}
      />
    </Suspense>
  ) : null;
  // When a room ends (closed, expired, or the peer hung up), the user goes
  // STRAIGHT back to the landing page — no "session ended" screen. The
  // reason surfaces as a small toast instead. Captured in state first: the
  // reset below clears closedReason before the render that shows the toast.
  const [disconnectToast, setDisconnectToast] = useState<string | null>(null);
  useEffect(() => {
    if (session.closedReason) {
      setDisconnectToast(session.closedReason);
      // A room that ran and ended is the app being used, which is the only
      // honest moment to offer a rating. Recorded here (not in the rating
      // card) so the offer follows the usage, never the other way round.
      markAppUsed();
      leaveView();
    }
  }, [session.closedReason, leaveView]);

  let content: React.ReactNode;
  if (typeof window !== 'undefined' && pathname === '/docs') {
    content = <Suspense fallback={<SkeletonGate min="100dvh" delay={300}><RouteSkeleton wide /></SkeletonGate>}><Docs /></Suspense>;
  } else if (typeof window !== 'undefined' && /^\/space\/(create|join)\/?$/i.test(pathname)) {
    // Temporary Space entry points (F21): the code IS the invitation, so
    // /space/create and /space/join must land somewhere real — the app with
    // the matching sheet open (join pre-filled from ?code=, as QR scans are).
    const sm = pathname.match(/^\/space\/(create|join)\/?$/i)!;
    const kind = sm[1].toLowerCase() as 'create' | 'join';
    const code = new URLSearchParams(window.location.search).get('code') || undefined;
    content = <SingleScreenApp initialSpaceSheet={kind} initialSpaceCode={code} />;
  } else if (typeof window !== 'undefined' && /^\/space\/([0-9a-f-]{36})$/i.test(pathname)) {
    // Temporary Space (F14): /space/<uuid>#k=<token> — the access token rides
    // in the URL FRAGMENT so it never reaches server logs or Referer headers.
    const m = pathname.match(/^\/space\/([0-9a-f-]{36})$/i)!;
    const frag = window.location.hash.replace(/^#/, '');
    const km = frag.match(/^k=([A-Za-z0-9_-]+)$/);
    content = (
      <Suspense fallback={<SkeletonGate min="100dvh" delay={300}><RouteSkeleton /></SkeletonGate>}>
        <SpaceView spaceId={m[1].toLowerCase()} token={km ? km[1] : ''} />
      </Suspense>
    );
  } else if (typeof window !== 'undefined' && pathname === '/privacy') {
    content = <Suspense fallback={<SkeletonGate min="100dvh" delay={300}><RouteSkeleton /></SkeletonGate>}><Legal page="privacy" /></Suspense>;
  } else if (typeof window !== 'undefined' && pathname === '/terms') {
    content = <Suspense fallback={<SkeletonGate min="100dvh" delay={300}><RouteSkeleton /></SkeletonGate>}><Legal page="terms" /></Suspense>;
  } else if (typeof window !== 'undefined' && pathname === '/about') {
    content = <Suspense fallback={<SkeletonGate min="100dvh" delay={300}><RouteSkeleton /></SkeletonGate>}><About /></Suspense>;
  } else if (typeof window !== 'undefined' && pathname === '/changelog') {
    content = <Suspense fallback={<SkeletonGate min="100dvh" delay={300}><RouteSkeleton /></SkeletonGate>}><Changelog /></Suspense>;
  } else if (typeof window !== 'undefined' && pathname !== '/' && !pathname.startsWith('/s/')) {
    // The 404 is a DESIGNED screen, not a dead end: brand, honest state,
    // and both ways forward (home primary, docs secondary).
    content = (
      <div className="min-h-dvh flex flex-col bg-apple-canvas dark:bg-night-900">
        {/* The same header the rest of the non-room screens use, so a dead
            link still feels like the product. */}
        <PageHeader
          links={[
            { href: '/docs', label: t('nav.docs') },
            { href: '/about', label: t('nav.about') },
          ]}
        />
        <main className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          {/* Beacon, not a tile: §20c gives every dead end one drawing, and the
              number in the heading already says 404 — a second badge would be
              the same fact twice. */}
          <Suspense fallback={<div className="mb-7 h-[140px] w-[140px]" aria-hidden />}>
            <SceneNotFound size={140} className="mb-7 text-apple-ink dark:text-white" />
          </Suspense>
          {/* h1, not h2: this is the page's only heading, and a document that
              starts at h2 has no accessible title for a screen reader's
              heading list. Size is unchanged — the tag is the semantics. */}
          <h1 className="st-display text-[34px] text-apple-ink dark:text-white mb-2.5">{t('app.404.title')}</h1>
          <p className="text-[16px] text-apple-ink-muted dark:text-white/60 max-w-sm mb-8 leading-relaxed">{t('app.404.body')}</p>
          <div className="flex items-center gap-3 flex-wrap justify-center">
            <TactileButton onClick={() => navigateInApp('/')} variant="primary" size="lg">{t('app.404.cta')}</TactileButton>
            <TactileButton href="/docs" variant="secondary" size="lg">{t('nav.docs')}</TactileButton>
          </div>
        </main>
        <footer className="shrink-0 pb-6 text-center text-[12px] font-medium text-apple-ink-muted dark:text-white/65">
          sharetexts.online
        </footer>
      </div>
    );
  } else {
    content = (
      <>
        <SingleScreenApp />
        <Suspense fallback={null}>
          <InstallNudge />
          <IosShareActivation />
        </Suspense>
        {disconnectToast && <DisconnectToast reason={disconnectToast} onDone={() => setDisconnectToast(null)} />}
      </>
    );
  }

  return (
    <>
      {content}
      {floatingTransferPill}
    </>
  );
}

export default function App() {
  return (
    <CapabilityGate>
      <ErrorBoundary>
        <I18nProvider>
          <RoomWorkspaceProvider>
            <LoadingShellRemoval />
            <OfflineBanner />
            <AppContent />
            <SpeedInsights />
          </RoomWorkspaceProvider>
        </I18nProvider>
      </ErrorBoundary>
    </CapabilityGate>
  );
}
