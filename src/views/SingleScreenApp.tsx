/**
 * SingleScreenApp — the app is one continuous screen: pair, then transfer.
 *
 * Desktop (≥1024px): two-pane composition. Balanced 50/50 at 1024–1279 px,
 * asymmetric ≈44/56 at ≥1280 px so the active room gets the wider half.
 *   Left  = brand · action · context · footer (content centered per block)
 *   Right = the transfer room (flex-1, fills the other half)
 *
 * Mobile (<1024px): a single column with ONE section at a time.
 *   Idle / pairing → header · hero (Send / Receive / code entry) · footer
 *   Connected      → the transfer room TAKES OVER the whole screen (full-bleed
 *                    ChatView with its own slim device bar). No stacked
 *                    summary above the chat — the chat IS the screen.
 *
 * The experience: DEVICE → CONNECT → TRANSFER → RECEIVED
 */
import React, { useState, useEffect, useLayoutEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { pairingSeedFor } from '../types';
import { shareLinkUrl, qrLinkUrl } from '../lib/session/urlFragment';
import { useSession } from '../lib/SessionContext';
import { copyText } from '../lib/clipboard';
import { useLandingInvitation } from '../lib/useLandingInvitation';
import { expectsPresenceVisibleOnLanding } from '../lib/nearbyVisibility';
import { LandingRoomQr } from '../components/landing/LandingRoomQr';
import { hasOpenLayer } from '../lib/layers';
import { diag } from '../lib/diag';
import { hapticSuccess } from '../lib/haptics';
import { updateRoomBadge, setRoomBadgeActive } from '../lib/roomBadge';
import { isInternalDragActive, onDragSessionReset } from '../lib/dragOut';
import { m, AnimatePresence, useReducedMotion } from 'motion/react';
import { MotionSurface } from '../components/ui/MotionSurface';
import { DUR, SPRING } from '../lib/motion/tokens';
import { ShareTextsLogo } from '../components/ShareTextsLogo';
import { NumberTicker } from '../components/NumberTicker';
// Lazy: the QR art carries qrcode-generator (~11 KB gzip) and only one
// segment of one screen ever draws a code. Static import put it in the entry
// chunk, where every visitor paid for it before seeing anything.
const QrArt = lazy(() => import('../components/qr/QrArt').then(m => ({ default: m.QrArt })));
import { BrandLockup } from '../components/BrandLockup';
import { IconButton3D } from '../components/IconButton3D';
import { ThemeToggle } from '../components/ThemeToggle';
// Pairing screens are post-intent surfaces. Keep their OTP/Quick Share/copy
// machinery out of the anonymous landing entry, then warm the chunks after
// first paint so a tap still feels immediate.
const loadSendScreen = () => import('../components/send/SendScreen');
const loadReceiveScreen = () => import('../components/receive/ReceiveScreen');
const SendScreen = lazy(() => loadSendScreen().then(m => ({ default: m.SendScreen })));
const ReceiveScreen = lazy(() => loadReceiveScreen().then(m => ({ default: m.ReceiveScreen })));
// Intent prefetch: hovering or focusing Send/Receive warms the screen chunk
// before the click lands. The 700ms post-paint warm covers most visits, but a
// decisive first click on a cold cache used to blank the viewport for the
// whole chunk fetch — intent signals buy the fetch its head start. The loader
// functions memoize at module level, so repeat warm calls cost nothing.
const warmSendScreen = () => { void loadSendScreen(); };
const warmReceiveScreen = () => { void loadReceiveScreen(); };
import type { ReceiveError } from '../components/receive/ReceiveScreen';
import { AnimatedIcon } from '../components/AnimatedIcon';
import { DisconnectGlyph } from '../components/TransferIcons';
import { UploadFolder } from '../components/ui/Detent';
import { ShuffleHeading } from '../components/ShuffleHeading';
import { GlassCapsule } from '../components/ui/GlassCapsule';
import { GlassCircleButton } from '../components/ui/GlassCircleButton';
import { ListRow } from '../components/ui/ListRow';
import { HomeTools } from '../components/ui/HomeTools';
import { ScreenStack } from '../components/ui/ScreenStack';
import { OverlaySheet } from '../components/OverlaySheet';
import { TactileButton } from '../components/TactileButton';
import { GlossyButton } from '../components/GlossyButton';
import { SlideToConfirm } from '../components/SlideToConfirm';
// Only the opened QR overlay needs the share destinations, not first paint.
const ShareMenu = lazy(() => import('../components/ShareMenu').then(m => ({ default: m.ShareMenu })));
const SystemAlert = lazy(() => import('../components/SystemAlert').then(m => ({ default: m.SystemAlert })));
/* type-only: the component itself is lazy above */
type PresenceEntry = PresenceEntryType;
import { InlineConfirm } from '../components/InlineConfirm';
/* These two paint in the FIRST FRAME of a room at ≥1024 px — the master pane's
   room list and the presence dock are the first things the desktop layout
   renders — so they are static imports. They were split out in 0ebc470 to buy
   1.3 KB of entry, and that cost the desktop room its rail: the chunk arrived a
   frame or two after the layout, under a `Suspense fallback={null}`, and a
   ~500 ms measure saw a 1024 px line with no rail, no rooms and no way out.
   A first-paint surface is not lazy-loadable, whatever it saves. */
import { RoomRail } from '../components/RoomRail';
import { useRoomList } from '../lib/useRoomList';
import { PresenceDock } from '../components/PresenceDock';
import { deriveDeviceConnection, roomConnectionDotClass, roomConnectionLabelKey, roomConnectionTextClass } from '../lib/roomConnection';
import { isActiveTransfer } from '../lib/roomTransferActivity';
import type { PresenceEntry as PresenceEntryType } from '../components/PresenceDock';
import { BookOpen } from 'lucide-react';
/* The handshake drawing and the room's empty-state scene are decoration in
   transit: heavy, and only ever needed after a tap. Split out of the entry. */
const ConnectHandshake = lazy(() => import('../components/ConnectHandshake').then(m => ({ default: m.ConnectHandshake })));
const QuickShareBridgeCard = lazy(() => import('../components/QuickShareBridgeCard').then(m => ({ default: m.QuickShareBridgeCard })));
const HeroTransferScene = lazy(() => import('../components/HeroTransferScene').then(m => ({ default: m.HeroTransferScene })));
import { CommandBarChip } from '../components/CommandBarChip';
// The palette is 6 KB gzip that exists only after a keystroke or a click.
const CommandBar = lazy(() => import('../components/CommandBar').then(m => ({ default: m.CommandBar })));
import { signalingConfigIssue, prewarmSignaling } from '../lib/socket';
import { storedRoomWasLinked, storedRoomIsStale, wasRoomCelebrated, markRoomCelebrated } from '../lib/session/persistence';
import { useRoomRuntime } from '../lib/session/RoomRuntime';
import { ConnectError, describeConnectFailure, errCodeToKey } from '../lib/errors';
import { HeroLaunchFilm, type HeroFilmPlayback } from '../components/HeroLaunchFilm';
const TransportStrip = lazy(() => import('../components/TransportStrip').then(m => ({ default: m.TransportStrip })));
// Reassurance copy, shortcuts and the grouped footer are below the first
// screen; they load one frame after the usable hero instead of sharing its
// critical parse/evaluation budget.
const loadLandingBelowFold = () => import('../components/landing/LandingBelowFold');
const LandingBelowFold = lazy(() => loadLandingBelowFold().then(m => ({ default: m.LandingBelowFold })));
const LandingBelowFoldFooter = lazy(() => loadLandingBelowFold().then(m => ({ default: m.LandingBelowFoldFooter })));
import '../components/landing/landing-page.css';
import { XProfileLink } from '../components/XProfileLink';
import { useSavedCount } from '../lib/savedItems';
import { useOverscroll } from '../lib/useOverscroll';
import { ConfirmSheet } from '../components/ConfirmSheet';
const SettingsOverlay = lazy(() => import('../components/SettingsOverlay').then(m => ({ default: m.SettingsOverlay })));
const SavedItemsOverlay = lazy(() => import('../components/SavedItemsOverlay').then(m => ({ default: m.SavedItemsOverlay })));
import { StayConnectedToggle, StayBadge } from '../components/StayConnectedToggle';
const NearbyDevices = lazy(() => import('../components/NearbyDevices').then(m => ({ default: m.NearbyDevices })));
const LinkedDevicesPickerSection = lazy(() => import('../components/LinkedDevicesPickerSection').then(m => ({ default: m.LinkedDevicesPickerSection })));
const QuickShareIncoming = lazy(() => import('../components/QuickShareIncoming').then(m => ({ default: m.QuickShareIncoming })));
import { SkeletonScreen, SkeletonGate } from '../components/SkeletonScreen';
import { productEvent } from '../lib/telemetry';
import { useI18n } from '../lib/i18n';
import { rememberSendSegment } from '../lib/sendPreference';
import { detectInApp } from '../lib/inAppBrowser';
import { fmtNumber, fmtShortDate, localeOf } from '../lib/format';
import { LanguageMenu } from '../components/LanguageMenu';
import { InstallLink } from '../components/InstallLink';
import { cn, shortCodeOf, sanitizeDeviceName, formatBytes } from '../lib/utils';
import { AlloSymbol } from '../components/AlloSymbol';
import { deviceIconFor } from '../components/deviceIcons';
import { currentDeviceKind } from '../lib/deviceKind';
// Allo supplies interface marks; Lucide supplies detailed pictograms.
import {
  LogOut, QrCode, Link as Link2, Copy,
  ArrowLeftRight as ArrowRightLeft,
  Info, Pencil,
  RefreshCw as RotateCcw, Settings as SettingsIcon, Clock as Clock3,
  ChevronRight, File as FileIcon, Bookmark,
  Compass, ShieldCheck, FileText,
} from 'lucide-react';
import { Wifi, WifiOff, ServerOff, Infinity as InfinityIcon, Image as ImageIcon, Languages } from 'lucide-react';
import { HOP_EVENT, HOP_OPEN_EVENT, parseHopLink, readHopCache, readSharedText, type HopLink, type HopOpenDetail } from '../lib/hop/flag';
// Hop (linked devices) carries WebCrypto and IndexedDB code: it loads when a
// person opens it or already has linked devices, never for a first visit.
const HopSheet = lazy(() => import('../components/hop/HopSheet').then(m => ({ default: m.HopSheet })));
// The Space sheets live in SpaceView, which is already a lazy route. Importing
// the sheets statically dragged the WHOLE view (10.7 KB gzip) into the entry.
const SpaceCreateSheet = lazy(() => import('./SpaceView').then(m => ({ default: m.SpaceCreateSheet })));
const SpaceJoinSheet = lazy(() => import('./SpaceView').then(m => ({ default: m.SpaceJoinSheet })));
import { recentSpaces } from '../lib/space/recent';
import { Bar } from '../components/SkeletonScreen';
import { remainingShort as remainingShortOf } from '../lib/space/time';
import { generateTOTP } from '../lib/totp';
import { useFocusTrap } from '../lib/useFocusTrap';
const QRScanner = lazy(() => import('../components/QRScanner').then(m => ({ default: m.QRScanner })));
const ChatView = lazy(() => import('./ChatView').then(m => ({ default: m.ChatView })));

import { discardComposerIntent } from '../lib/composerIntent';
type PanelMode = 'idle' | 'sending' | 'receiving' | 'connecting' | 'connected';
const EASE = [0.22, 1, 0.36, 1] as const;

function focusMainContent(event: React.MouseEvent<HTMLAnchorElement>) {
  const target = document.getElementById('main-content');
  if (!target) return;
  event.preventDefault();
  target.focus();
}

type TaskOpener = {
  element: HTMLElement | null;
  testId: string | null;
  fallbackTestId: 'home-send' | 'home-receive';
};

function captureTaskOpener(fallbackTestId: TaskOpener['fallbackTestId']): TaskOpener {
  const active = visibleActiveElement();
  const labelled = active?.closest('[data-testid]') as HTMLElement | null;
  return { element: active, testId: labelled?.dataset.testid ?? null, fallbackTestId };
}

function visibleByTestId(testId: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  return el?.isConnected && el.getClientRects().length > 0 ? el : null;
}

function visibleActiveElement(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body && active.isConnected && active.getClientRects().length > 0
    ? active
    : null;
}

/* ------------------------------------------------------------------ */
/*  Tiny hooks                                                        */
/* ------------------------------------------------------------------ */
function useMountedAfterFirstOpen(open: boolean) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  return mounted;
}

function useMountedAfterDelay(ms: number) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setMounted(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return mounted;
}

/**
 * True when the two-pane desktop layout is active. Desktop and mobile layout
 * branches both reference the same leftPanel/roomPanel elements; only mounting
 * the branch that matches the current viewport keeps a SINGLE copy of every
 * component in the DOM (one ChatView, one composer, one pairing input)
 * instead of two — one visible and one hidden.
 */
function useIsDesktopLayout() {
  const [desktop, setDesktop] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth >= 1024;
  });
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return desktop;
}

/* ------------------------------------------------------------------ */
/*  Main component                                                    */
/* ------------------------------------------------------------------ */
export function SingleScreenApp({ initialSpaceSheet, initialSpaceCode }: { initialSpaceSheet?: 'create' | 'join'; initialSpaceCode?: string } = {}) {
  const { loadStoredSession } = useRoomRuntime();
  const { rooms: workspaceRooms, hasMultiple } = useRoomList();
  const { t, lang } = useI18n();
  const { session, roomConnection, isRestoringSession, staleRoom, resumeStaleRoom, discardStaleRoom, abandonSession, joinWithCode, joinWithShortCode, setDeviceName, rejoinStayRoom, requestReconnect, refreshCode, rotateLink } = useSession();
  const isDesktopLayout = useIsDesktopLayout();
  const filmPlayback = useRef<HeroFilmPlayback>({ phase: 0, choice: 'auto', loaded: false });
  const [showLandingBelowFold, setShowLandingBelowFold] = useState(false);
  useEffect(() => {
    setShowLandingBelowFold(true);
    const warmPairing = window.setTimeout(() => {
      void loadSendScreen();
      void loadReceiveScreen();
    }, 700);
    return () => window.clearTimeout(warmPairing);
  }, []);
  // Canonical room truth. `partnerLinkHealthy` is only a readability alias
  // for the few pairing effects below; it is never a second derivation.
  const partnerLinkHealthy = roomConnection.state === 'live';
  const [panelMode, setPanelMode] = useState<PanelMode>(() => {
    // In-app SPA return: if this room's SessionProvider is already live
    // (because RoomWorkspaceProvider stayed mounted across /docs, /about,
    // /space, etc.), paint the room on frame 1 with zero landing flash.
    if (partnerLinkHealthy || (session.roomId && session.messages.length > 0)) return 'connected';
    // REFRESH HONESTY: the stored session is the truth about where this
    // device was. Deriving the first panel from it (instead of always
    // starting on 'idle' and letting the sync effect cascade
    // idle → sending/connecting → connected a beat later) removes the
    // multi-screen flash a refresh used to paint. The creator resumes
    // onto their pairing screen (code intact from storage); the joiner
    // resumes onto the connecting screen, which the sync effect holds
    // until the channel reopens — no state argues with the initial one.
    const stored = loadStoredSession();
    if (!stored?.roomId || storedRoomIsStale(stored)) return 'idle';
    // A room that already had its other device resumes AS the room: its
    // messages are in storage and the reconnect banner tells the rest. The
    // pairing screen here was a lie for a beat — a code nobody needs.
    if (storedRoomWasLinked(stored)) return 'connected';
    return stored.isCreator ? 'sending' : 'connecting';
  });
  const [isCreating, setIsCreating] = useState(false);
  useEffect(() => {
    if (panelMode === 'sending' && session.secret) productEvent('product.code_shown');
    void import('../lib/insights').then(m => m.noteInsightStage(panelMode)).catch(() => {});
  }, [panelMode, session.secret]);
  const [sharedArrival] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return { id: q.get('share_id'), error: q.has('share_error') };
  });
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  // Settings — one overlay for theme / language / stay connected / reconnect.
  const [showSettings, setShowSettings] = useState(false);
  const [settingsEditName, setSettingsEditName] = useState(false);
  // Saved Items — ONE library overlay mounted at the root; the landing
  // header button and the room settings row open this same view (spec:
  // one collection, never two).
  const [showSaved, setShowSaved] = useState(false);
  // Phone header's overflow sheet (§18: three controls, the rest behind More).
  const [showMore, setShowMore] = useState(false);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const savedReturnFocusRef = useRef<HTMLElement | null>(null);
  const openSaved = useCallback((returnFocusTo: HTMLElement | null = null) => {
    // More unmounts during this handoff, so its Saved row cannot receive
    // focus on return. Direct openers keep the sheet's normal focus capture.
    savedReturnFocusRef.current = returnFocusTo;
    setShowSaved(true);
  }, []);
  // /space/create and /space/join land here with the right sheet already
  // open — the code entry point IS the app, not a dead end.
  const [spaceSheet, setSpaceSheet] = useState<null | 'create' | 'join' | 'choose'>(initialSpaceSheet ?? null);
  const [quickShareOpen, setQuickShareOpen] = useState(false);
  const quickShareMounted = useRef(false);
  if (quickShareOpen) quickShareMounted.current = true;
  const quickShareReturnFocusRef = useRef<HTMLElement | null>(null);
  const quickShareReturnFocus = useCallback(() => quickShareReturnFocusRef.current ?? visibleByTestId('home-quickshare'), []);
  const spaceReturnFocusRef = useRef<HTMLElement | null>(null);
  const spaceReturnFocus = useCallback(() => {
    const remembered = spaceReturnFocusRef.current;
    if (remembered?.isConnected && remembered.getClientRects().length > 0) return remembered;
    return visibleByTestId('home-space');
  }, []);
  // Nearby moved into a sheet (§18): discovery keeps running underneath, the
  // list is the same component, and Home stays two rows instead of a panel.
  const [nearbySheet, setNearbySheet] = useState(false);
  const [nearbyHomeHost, setNearbyHomeHost] = useState<HTMLDivElement | null>(null);
  const [nearbySuggestHost, setNearbySuggestHost] = useState<HTMLDivElement | null>(null);
  // The portal host is empty for its first commit. Reserve the height the
  // automatic/hidden Nearby card will occupy so the hero does not move when
  // the portal arrives; once populated, the card itself owns the height.
  const nearbyHomeInitiallyVisible = React.useMemo(() => expectsPresenceVisibleOnLanding(), []);
  const openNearbySheet = useCallback(() => setNearbySheet(true), []);
  const closeNearbySheet = useCallback(() => setNearbySheet(false), []);
  // Hop: a `#hop=` link (a scanned code) or text from the OS share sheet
  // opens My devices on arrival. Both are read once and then removed from
  // the address bar, so a reload or a shared screenshot cannot replay them.
  const [hopArrival] = useState<{ link: HopLink | null; shared: string | null }>(() => {
    if (typeof window === 'undefined') return { link: null, shared: null };
    const link = parseHopLink(window.location.hash);
    const shared = readSharedText(window.location.search);
    if (link || shared) window.history.replaceState(null, '', window.location.pathname);
    return { link, shared };
  });
  const [hopLink, setHopLink] = useState(hopArrival.link);
  const [hopShared, setHopShared] = useState(hopArrival.shared);
  const [hopSheet, setHopSheet] = useState(() => Boolean(hopArrival.link || hopArrival.shared));
  const [hopMounted, setHopMounted] = useState(hopSheet);
  const [hopFromPicker, setHopFromPicker] = useState(false);
  const [hop, setHop] = useState(readHopCache);
  useEffect(() => {
    const arrive = () => {
      const link = parseHopLink(window.location.hash);
      if (!link) return;
      // A same-tab invite changes only the fragment, so the initial state
      // reader does not run again. Consume the secret before opening it.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      setHopShared(null);
      setHopLink(link);
      setHopFromPicker(false);
      setHopMounted(true);
      setHopSheet(true);
    };
    arrive();
    window.addEventListener('hashchange', arrive);
    return () => window.removeEventListener('hashchange', arrive);
  }, []);
  useEffect(() => {
    const sync = () => setHop(readHopCache());
    window.addEventListener(HOP_EVENT, sync);
    if (readHopCache()) void import('../lib/hop/hop').then(m => m.startHop());
    return () => window.removeEventListener(HOP_EVENT, sync);
  }, []);
  const openHop = useCallback((fromPicker = false) => { setHopFromPicker(fromPicker); setHopMounted(true); setHopSheet(true); }, []);
  // A live room can ask for My devices: to accept a link the paired device
  // offered, or to offer one across the room's own channel.
  const [hopOverRoom, setHopOverRoom] = useState(false);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<HopOpenDetail>).detail ?? {};
      const link = detail.link ? parseHopLink(detail.link) : null;
      if (link) setHopLink(link);
      else if (detail.overRoom) setHopOverRoom(true);
      openHop();
    };
    window.addEventListener(HOP_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(HOP_OPEN_EVENT, onOpen);
  }, [openHop]);
  // One device on a phone (§18): the two-device scene needs ~520px to read;
  // below 640 it only ever clipped the laptop, so the phone stands alone.
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const on = () => setIsNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [recent, setRecent] = useState(() => { try { return recentSpaces(); } catch { return []; } });
  // Rows tick with a shared clock so the countdowns stay truthful while the
  // landing stays open, and a row whose space has expired prunes itself (§9-B):
  // recentSpaces() only prunes at mount, so without this a stale row offers
  // "Open" on a space the server has already closed.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 15_000); // ms resolution not needed at row level
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const alive = recent.filter(r => nowTick < r.expiresAt);
    if (alive.length !== recent.length) setRecent(alive);
  }, [nowTick, recent]);
  const [createError, setCreateError] = useState<{ text: string; icon: 'offline' | 'server' | 'time' | 'info' } | null>(null);
  const [showQROverlay, setShowQROverlay] = useState(false);
  const reduceMotion = useReducedMotion();
  const [showQRScan, setShowQRScan] = useState(false);
  const returnToCodeRef = useRef(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  useEffect(() => {
    if (joinError) void import('../lib/insights').then(m => m.noteInsightAction('code_error')).catch(() => {});
  }, [joinError]);
  useEffect(() => {
    if (nearbySheet) void import('../lib/insights').then(m => m.noteInsightAction('nearby')).catch(() => {});
  }, [nearbySheet]);
  useEffect(() => {
    if (spaceSheet) void import('../lib/insights').then(m => m.noteInsightAction('space')).catch(() => {});
  }, [spaceSheet]);
  useEffect(() => {
    if (hopSheet) void import('../lib/insights').then(m => m.noteInsightAction('hop')).catch(() => {});
  }, [hopSheet]);
  const [isJoining, setIsJoining] = useState(false);
  // ACCEPTED BEAT: the server said yes — hold the code capsule green for a
  // moment before the connecting panel takes over. The delay is the
  // Metalforge reference's payoff ("a right one turns green"); under
  // reduced motion the flip is instant. The capsule stays DISABLED through
  // the beat (isJoining stays true), so no second join can start in it.
  const [codeAccepted, setCodeAccepted] = useState(false);
  const acceptBeatRef = useRef<number | null>(null);
  const clearAcceptBeat = useCallback(() => {
    if (acceptBeatRef.current !== null) {
      window.clearTimeout(acceptBeatRef.current);
      acceptBeatRef.current = null;
    }
    setCodeAccepted(false);
  }, []);
  useEffect(() => clearAcceptBeat, [clearAcceptBeat]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  // Stay Connected re-entry: remembers failure so the button can honestly
  // say the room is gone (after a close or expiry) instead of blinking.
  // stayUnreachable is the softer failure: the network or service kept us
  // from even asking, so the offer stays and the card explains the retry.
  const [stayGone, setStayGone] = useState(false);
  const [stayUnreachable, setStayUnreachable] = useState(false);
  const [isRejoining, setIsRejoining] = useState(false);
  // Desktop drop-to-send: files released anywhere over the idle home screen
  // stage instantly and create the room in one motion — the fastest path
  // from "I have this file" to "it's moving". No state? No dialog first.
  const [homeDrop, setHomeDrop] = useState(false);
  const homeDropDepth = useRef(0);
  // Device-name editing in the connected pair visual (tap your name to
  // rename — the other device sees the change immediately).
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [dismissedNameNotice, setDismissedNameNotice] = useState(false);
  // ⌘K command bar — shared open state between the global hotkey (inside
  // CommandBar) and the header chip (here). Every entry point uses the same
  // layer replacement: the palette never becomes a second dialog stacked over
  // the sheet the user was already inside.
  const [cmdOpen, setCmdOpen] = useState(false);
  const commandBarMounted = useMountedAfterFirstOpen(cmdOpen);
  const settingsMounted = useMountedAfterFirstOpen(showSettings);
  const savedMounted = useMountedAfterFirstOpen(showSaved);
  const spaceFlowMounted = useMountedAfterFirstOpen(spaceSheet !== null);
  const quickShareIncomingMounted = useMountedAfterDelay(1200);
  const openCommandBar = useCallback(() => {
    setSpaceSheet(null);
    setNearbySheet(false);
    setShowQRScan(false);
    setShowQROverlay(false);
    setHopSheet(false);
    setShowSaved(false);
    setShowSettings(false);
    setSettingsEditName(false);
    setShowMore(false);
    setConfirmDisconnect(false);
    setCmdOpen(true);
  }, []);
  // The ⌘K/Ctrl+K listener must live HERE, not inside the palette: the
  // palette mounts lazily on first open, so a hotkey listener inside it can
  // never fire the first time — the shortcut was dead until someone opened
  // the palette with the mouse, which is exactly backwards. Palettes capture
  // the chord even while typing (GitHub/Slack grammar); it never conflicts
  // with text entry.
  useEffect(() => {
    const onHotkey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (cmdOpen) setCmdOpen(false);
        else openCommandBar();
      }
    };
    window.addEventListener('keydown', onHotkey);
    return () => window.removeEventListener('keydown', onHotkey);
  }, [cmdOpen, openCommandBar]);
  const landingInvitation = useLandingInvitation(panelMode === 'idle' && !isRestoringSession && !hopSheet && !spaceSheet && !nearbySheet && !/^\/s\//.test(window.location.pathname));
  // The QR overlay closes itself once this room links — one dismissal per
  // room id, so a transient reconnect blip never re-opens it.
  const qrDismissedForRoomRef = useRef<string | null>(null);
  // The completed-handshake beat: when the channel first opens for the
  // CREATOR, the finished two-device scene (searching → connecting →
  // linked) holds for a moment BEFORE the room takes over — the payoff of
  // the pairing story is actually seen, not swapped away mid-breath. The
  // joiner already watched the handshake complete on their connecting
  // screen, so only the creator gets the beat.
  const [celebrateConnected, setCelebrateConnected] = useState(false);
  const celebratedRoomRef = useRef<string | null>(null);
  // Perceived speed: prewarm the lazily-loaded surfaces while the landing
  // page is idle, so tapping Receive (scanner), Show QR (renderer), or
  // completing a pairing (room) never waits on a network round-trip for
  // the chunk. Fire once, after first paint, completely off the hot path.
  useEffect(() => {
    // Prewarming costs bandwidth, and bandwidth is exactly what the first
    // paint is waiting for. These two chunks are ~145 KB compressed and a
    // large share of landing visitors never enter a room at all, so the
    // warm-up now waits for INTENT on every connection, not just slow ones:
    // a press, a focused field, or a key. The tap that needs the chunk always
    // starts with one of those, and the browser starts the fetch on the way
    // up rather than after the click returns.
    //
    // It used to fire on idle ~1.2s after load on any decent connection —
    // measured on the landing at 390px, that was 144 KB gzipped requested by
    // visitors who read the headline and left.
    let cancelled = false;
    const warmRoom = () => void import('./ChatView');   // 31 KB gz
    const warm = () => {
      if (cancelled) return;
      cleanup();
      warmRoom();
    };
    const onIntent = () => warm();
    const cleanup = () => {
      window.removeEventListener('pointerdown', onIntent);
      window.removeEventListener('keydown', onIntent);
      window.removeEventListener('focusin', onIntent);
    };
    window.addEventListener('pointerdown', onIntent, { passive: true });
    window.addEventListener('keydown', onIntent, { passive: true });
    window.addEventListener('focusin', onIntent);

    // The SCANNER (98 KB gzip) and the ROOM (31 KB gzip) are both fetched on
    // intent only. A timer-based warm was tried here and measured: warming
    // the room chunk on an idle callback made the room's Send-to-first-message
    // INP WORSE (204 ms → 346 ms in scripts/verify-quality.mjs), because the
    // warm's fetch and the tap's own import compete for the same connection
    // and the tap is the thing the user is waiting on. The tap IS the intent;
    // the fetch starts on pointerdown, a frame before click.
    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);
  // /s/<code> share links: opening one should JOIN the room, not show the
  // landing page. The old multi-screen app handled this in JoinSession; the
  // single-screen consolidation dropped it. Restored: on mount, a /s/<code>
  // path auto-joins once the signaling socket is up. One attempt per code —
  // the effect re-runs only when the path changes, and a failed join shows
  // the normal idle screen where the user can enter a code manually.
  const joinedShortCodeRef = useRef<{ code: string; method: 'link' | 'qr' } | null>(null);
  /** One attempt at the /s/<code> join. Shared by the mount effect and the
   *  notice's single action, so a retry is the same code path as the first
   *  try rather than a second, subtly different one. */
  const attemptLinkJoin = useCallback(
    (code: string, method: 'link' | 'qr') => {
      setPanelMode('connecting');
      return joinWithShortCode(code, method)
        .then((res) => {
          if (window.location.pathname === `/s/${code}`) window.history.replaceState({}, '', '/');
          if (res.success) {
            diag('link.joined', true);
            setDeadLink(null);
          } else {
            diag('link.failed', false, res.reason ?? 'unknown');
            if (session.roomId === null) {
              setPanelMode('idle');
              // The distinction the copy depends on: a room that is gone needs
              // a new code, a room we could not reach needs one more try.
              setDeadLink(res.reason === 'not_found' ? 'dead' : 'unreachable');
            }
          }
          return res;
        })
        .catch(() => {
          if (window.location.pathname === `/s/${code}`) window.history.replaceState({}, '', '/');
          diag('link.failed', false, 'exception');
          if (session.roomId === null) { setPanelMode('idle'); setDeadLink('unreachable'); }
          return { success: false as const, reason: 'unreachable' as const };
        });
    },
    [joinWithShortCode, session.roomId],
  );
  // Prewarm the signaling socket the moment the landing mounts: by the time
  // a user taps Send, the WebSocket is already open — the code appears
  // instantly instead of waiting for a handshake.
  // A fresh Stay Connected promise (or a new credential) clears the
  // "room gone" state so the landing button comes back.
  useEffect(() => { if (session.lastStayRoom) { setStayGone(false); setStayUnreachable(false); } }, [session.lastStayRoom]);
  useEffect(() => { prewarmSignaling(); }, []);
  useEffect(() => {
    const m = window.location.pathname.match(/^\/s\/([0-9a-f]{8})$/i);
    if (!m) return;
    const code = m[1].toLowerCase();
    if (joinedShortCodeRef.current?.code === code) return;
    const method = new URLSearchParams(window.location.search).has('c') ? 'qr' : 'link';
    joinedShortCodeRef.current = { code, method };
    const currentRoom = session.roomId ?? loadStoredSession()?.roomId;
    if (currentRoom && shortCodeOf(currentRoom) === code) {
      window.history.replaceState({}, '', '/');
      return; // The room engine restores it; do not join it twice or lose history.
    }
    // Link vs QR, never the code itself: the diagnostics ring is copyable and
    // must stay identifier-free.
    diag('link.opened', true, method);
    diag('link.parsed', true);
    void attemptLinkJoin(code, method);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [window.location.pathname]);
  // Set when the creator deliberately backs out of the connecting screen.
  // While set (until the link opens or the room changes) the auto-sync must
  // not bounce them straight back to 'connecting' — that would make the
  // escape hatch a lie. The sending panel still shows the live handshake in
  // place of the code, so nothing is hidden; it just stops taking over.
  const creatorLeftConnectingRef = useRef(false);

  /* --- device name editing --- */
  const startEditName = () => {
    setDraftName(session.deviceName);
    setEditingName(true);
  };
  const saveName = () => {
    const clean = sanitizeDeviceName(draftName);
    if (clean) setDeviceName(clean);
    setEditingName(false);
  };

  // "The channel has opened for this room." Once true, a later
  // partnerConnecting (peer_recovered after a drop) is a RECONNECT, not a
  // first connect: the room stays up — ChatView's reconnect banner is the
  // right surface — instead of bouncing back to the connecting screen.
  const resumedLinked = useRef<{ roomId: string | null; linked: boolean } | null>(null);
  if (resumedLinked.current === null) {
    const stored = loadStoredSession();
    const stale = storedRoomIsStale(stored);
    resumedLinked.current = { roomId: stale ? null : stored?.roomId ?? null, linked: !stale && storedRoomWasLinked(stored) };
  }
  const everConnectedRoomRef = useRef<string | null>(resumedLinked.current.linked ? resumedLinked.current.roomId : null);
  const everConnectedRef = useRef(resumedLinked.current.linked);
  /* --- stuck-handshake honesty ------------------------------------------- */
  // A connecting screen that spins forever teaches users the app is broken.
  // Two thresholds, one message each: 15s "still trying, hang on" (with a
  // creator-side retry), 40s "the other device may have left" (the truth).
  const [stuckConnecting, setStuckConnecting] = useState(false);
  const [longStuckConnecting, setLongStuckConnecting] = useState(false);
  // Creator-side retry: re-seat the session and re-offer. The joiner side has
  // no such button — its only honest exit is cancel + fresh code, because
  // the joiner cannot re-offer (only the initiator can).
  const handleStuckRetry = useCallback(() => { void requestReconnect(); }, [requestReconnect]);
  useEffect(() => {
    if (panelMode !== 'connecting') {
      setStuckConnecting(false);
      setLongStuckConnecting(false);
      return;
    }
    const t1 = setTimeout(() => setStuckConnecting(true), 15_000);
    const t2 = setTimeout(() => setLongStuckConnecting(true), 40_000);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [panelMode, session.roomId, session.partnerConnecting]);
  /* --- panel mode sync --- */
  useEffect(() => {
    if (session.roomId !== everConnectedRoomRef.current) {
      everConnectedRoomRef.current = session.roomId;
      everConnectedRef.current = false;
      creatorLeftConnectingRef.current = false;
    }
    if (partnerLinkHealthy) {
      everConnectedRef.current = true;
      creatorLeftConnectingRef.current = false;
    }
    // A SETTLED room is never re-derived away while its seat exists. Drops,
    // stalls, reseats, grace windows and renegotiation are recoverable states
    // the room itself narrates (canonical header state, banner, composer
    // queue hint) — bouncing the panel unmounts the composer mid-keystroke,
    // and the durable outbox exists precisely so writing continues through
    // recovery. Every intentional exit (Disconnect, room closed, leaveView)
    // clears the seat first, so this pin never fights the user.
    if (session.roomId && panelMode === 'connected') return;
    if (landingInvitation.isPreview && !partnerLinkHealthy && !session.partnerConnecting) {
      setPanelMode('idle');
      return;
    }
    if (partnerLinkHealthy) setPanelMode('connected');
    // Multi-device room (3+ members): this device is SEATED — the room is
    // real even before a personal WebRTC link opens (link-on-demand means a
    // member may hold NO link). Hiding behind "connecting" would strand
    // senders on a handshake screen inside their own room.
    else if ((session.peers?.length ?? 0) > 2 && session.roomId) setPanelMode('connected');
    // Once the channel has opened for this room, a later partnerConnecting is
    // a reconnect (handled above), never a first connect.
    else if (session.roomId && everConnectedRef.current) setPanelMode('connected');
    // A peer joined (either side) and the channel isn't open yet — the
    // connecting screen takes over until it is. The creator can opt out of
    // this takeover by backing out (creatorLeftConnectingRef); the handshake
    // still renders inline on their pairing screen.
    else if (session.partnerConnecting && session.roomId && !creatorLeftConnectingRef.current) setPanelMode('connecting');
    // Transient drop (peer lost the link, tab reloaded, network blip): stay
    // in the room so the reconnect banner + retry live where the transfer
    // was, instead of bouncing the creator back to the pairing screen and
    // hiding the in-flight messages.
    else if (session.roomId && roomConnection.state === 'offline-terminal') setPanelMode('connected');
    else if (session.roomId && session.isCreator) setPanelMode('sending');
    else if (session.roomId && !session.isCreator) setPanelMode(p => (p === 'connecting' ? 'connecting' : 'receiving'));
    else if (session.pendingRoomId) setPanelMode('sending');
    else if (!session.roomId) setPanelMode(p => p === 'receiving' ? p : 'idle');
  }, [session.roomId, session.pendingRoomId, session.isCreator, session.partnerConnecting, panelMode, partnerLinkHealthy, roomConnection.state, landingInvitation.isPreview]);

  /* --- tab status light (pill favicon + live title, room UI + active transfers) ---
     `connected` panel = the room UI is on screen. Landing, pairing and
     connecting screens keep the pristine tab identity unless a workspace
     transfer is actively running. */
  const roomViewMounted = panelMode === 'connected';
  const activeWorkspaceTransfer = workspaceRooms.find(r => r.active && r.transfer)?.transfer
    ?? workspaceRooms.find(r => (r.transfer?.pending ?? 0) > 0)?.transfer
    ?? null;
  const activeTransferRef = useRef(activeWorkspaceTransfer);
  activeTransferRef.current = activeWorkspaceTransfer;
  useEffect(() => {
    setRoomBadgeActive(roomViewMounted);
    return () => {
      setRoomBadgeActive(false);
      updateRoomBadge({
        inRoomView: false,
        connected: false,
        connecting: false,
        partnerName: null,
        unread: 0,
        transfer: activeTransferRef.current,
      });
    };
  }, [roomViewMounted]);
  useEffect(() => {
    updateRoomBadge({
      inRoomView: roomViewMounted,
      connected: partnerLinkHealthy,
      // Amber covers both first handshake and stall/recovery — neither is
      // the user's fault, and neither is a red "problem".
      connecting: session.roomId !== null && roomConnection.state !== 'live' && roomConnection.state !== 'offline-terminal' && roomConnection.state !== 'idle',
      partnerName: session.partnerName,
      unread: 0, // future: unread count when the tab is hidden
      transfer: activeWorkspaceTransfer,
    });
  }, [roomViewMounted, partnerLinkHealthy, roomConnection.state, session.partnerName, session.roomId, activeWorkspaceTransfer]);

  // The QR overlay is a pairing tool — the moment the partner is actually
  // connected it has done its job. Close it automatically so the user never
  // has to dismiss it themselves while the room is already taking over.
  useEffect(() => {
    if (partnerLinkHealthy && !qrDismissedForRoomRef.current) {
      qrDismissedForRoomRef.current = session.roomId;
      setShowQROverlay(false);
    }
  }, [partnerLinkHealthy, session.roomId]);
  // One celebration per room PER BROWSER, at the true channel-open moment.
  // The page-lifetime ref alone replayed the beat on every reload; the
  // durable record (localStorage) is what makes restore silent. Reconnects
  // and drops never replay it — the room's own banner owns those stories.
  useEffect(() => {
    if (!partnerLinkHealthy || !session.roomId) return;
    if (celebratedRoomRef.current === session.roomId) return;
    celebratedRoomRef.current = session.roomId;
    if (wasRoomCelebrated(session.roomId)) return;
    // Mark before playing: the moment is at-most-once, so even an
    // interrupted beat never earns a replay.
    markRoomCelebrated(session.roomId);
    // A room that was already linked when this page loaded had its
    // first-pairing moment in an earlier visit (or in a build that
    // pre-dates the record) — restoring it is not a first pairing.
    if (resumedLinked.current?.linked && resumedLinked.current.roomId === session.roomId) return;
    // The same one-off connection moment belongs to both devices.
    // Reduced motion keeps the announcement and skips the waiting scene.
    hapticSuccess();
    setCelebrateConnected(!reduceMotion);
    const timer = setTimeout(() => setCelebrateConnected(false), reduceMotion ? 0 : devBeat || 600);
    return () => { clearTimeout(timer); setCelebrateConnected(false); };
  }, [partnerLinkHealthy, session.roomId, reduceMotion]);

  // Keep panelMode honest when session flags move without a panel action:
  //  · creator: peer starts joining → handshake replaces the code screen
  //  · creator: peer gave up before the link opened → back to the code screen
  //  · joiner:  code accepted / link re-establishing (incl. post-refresh
  //             restore) → handshake until the channel actually opens
  // A settled 'connected' panel is never bounced by this effect — transient
  // drops keep the room visible with its reconnect banner.
  useEffect(() => {
    if (!session.roomId) return;
    if (session.isCreator) {
      if (session.partnerConnecting && !creatorLeftConnectingRef.current) setPanelMode(p => (p === 'connected' ? p : 'connecting'));
      else if (!partnerLinkHealthy) setPanelMode(p => (p === 'connecting' ? 'sending' : p));
    } else {
      const linking = session.partnerConnecting || roomConnection.state === 'connecting';
      if (linking) setPanelMode(p => (p === 'connected' ? p : 'connecting'));
    }
  }, [session.roomId, session.isCreator, partnerLinkHealthy, session.partnerConnecting, roomConnection.state]);

  // Focus traps for QR overlays
  const qrScanTrapRef = useFocusTrap(showQRScan, () => setShowQRScan(false), () => {
    if (!returnToCodeRef.current) return null;
    returnToCodeRef.current = false;
    return document.querySelector<HTMLInputElement>('[data-testid="receive-screen"] input');
  });
  const qrDisplayTrapRef = useFocusTrap(showQROverlay, () => setShowQROverlay(false));
  const returnToCode = () => {
    returnToCodeRef.current = true;
    setShowQRScan(false);
  };

  /* --- handlers --- */
  const [retryCount, setRetryCount] = useState(0);
  const MAX_RETRIES = 2;
  const createAbortRef = useRef(0);

  /**
   * Map a thrown connect failure to { translated copy, icon key }.
   * Replaces the old substring matching on raw English strings, which never
   * matched the actual copy and surfaced untranslated errors. Each branch
   * names the real cause: the device's network, our service, or timing.
   */
  const friendlyConnectError = useCallback((e: unknown): { text: string; icon: 'offline' | 'server' | 'time' | 'info' } => {
    const code = describeConnectFailure(e);
    if (code === 'OFFLINE') return { text: t('err.offline'), icon: 'offline' };
    if (code === 'UNREACHABLE') return { text: t('err.unreachable'), icon: 'server' };
    if (code === 'CONFIG') return { text: (e instanceof Error && e.message) || t('err.config'), icon: 'server' };
    if (code === 'RATE_LIMITED') return { text: t('err.ratelimited'), icon: 'time' };
    if (code === 'TIMEOUT') return { text: t('err.timeout2'), icon: 'time' };
    // REJECTED: the server named the real cause — translate it here by code
    // so every locale gets native copy (never raw English from the backend).
    if (e instanceof ConnectError && e.code === 'REJECTED') {
      const msgKey = errCodeToKey(e.serverCode);
      if (msgKey) return { text: t(msgKey), icon: 'info' };
    }
    if (e instanceof Error && e.message && !/^CONNECT|^[A-Z_]+$/.test(e.message) && signalingConfigIssue()) {
      return { text: e.message, icon: 'info' };
    }
    return { text: t('err.generic'), icon: 'info' };
  }, [t]);

  // Synchronous re-entry guard: isCreating is state and only lands a render
  // later, so two taps in the same tick (double-click Send, or hero +
  // fallback chip) could start TWO room creations. The loser still resolves
  // server-side and resurrects a phantom pairing screen over whichever panel
  // the user chose next — the F25 cancel→receive→join probe showed it eat a
  // valid join outright. A ref closes the same-tick window.
  const creatingRef = useRef(false);
  const taskOpenerRef = useRef<TaskOpener | null>(null);
  const restoreTaskOpenerRef = useRef<TaskOpener | null>(null);

  // Pairing and connecting screens replace the landing control that opened
  // them, so the focus trap pattern cannot discover that control on Cancel.
  // Capture it on entry and restore it after the landing screen remounts.
  useEffect(() => {
    if (panelMode !== 'idle' || !restoreTaskOpenerRef.current) return;
    const opener = restoreTaskOpenerRef.current;
    restoreTaskOpenerRef.current = null;
    const raf = requestAnimationFrame(() => {
      const remembered = opener.element;
      const target = (remembered?.isConnected && remembered.getClientRects().length > 0 ? remembered : null) ||
        (opener.testId && visibleByTestId(opener.testId)) ||
        visibleByTestId(opener.fallbackTestId);
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [panelMode]);

  const handleSend = useCallback(async () => {
    if (creatingRef.current || isCreating) return;
    taskOpenerRef.current = captureTaskOpener('home-send');
    creatingRef.current = true;
    productEvent('product.first_interaction');
    productEvent('product.method_code'); // Send = create room → the code/QR/link path
    setPanelMode('sending');
    setIsCreating(true);
    setCreateError(null);
    // Latch for the fallback chips' short poll ("open the QR once the room
    // exists"): false while attempting, true only on success.
    (window as Window & { __stRoomReady?: boolean }).__stRoomReady = false;
    const thisAttempt = ++createAbortRef.current;
    try {
      await landingInvitation.send();
      if (thisAttempt === createAbortRef.current) {
        setRetryCount(0);
        (window as Window & { __stRoomReady?: boolean }).__stRoomReady = true;
        // The tracker no longer bumps at room creation — it counts real
        // two-device connections (the data channel opening), matching the
        // honest server-side increment.
      } else {
        // Cancelled/superseded while this room was still being created: the
        // server now has a room nobody wants. Close it instead of letting the
        // resurrected creator session stomp the panel the user chose (the
        // phantom "Code active" screen that swallowed the next join).
        abandonSession();
      }
    } catch (e: unknown) {
      if (thisAttempt !== createAbortRef.current) return;
      // A failed connection is retryable; only Cancel/Disconnect discards
      // the phone share or home drop waiting for the composer.
      setCreateError(friendlyConnectError(e));
      setPanelMode('idle');
    } finally {
      creatingRef.current = false;
      if (thisAttempt === createAbortRef.current) setIsCreating(false);
    }
  }, [isCreating, landingInvitation.send, t, friendlyConnectError, abandonSession]);

  // Fresh attempt hygiene: tapping Receive always lands on an UNLOCKED,
  // empty capsule — a previous attempt's in-flight or accepted state must
  // never carry over into the new one.
  const handleReceive = useCallback(() => {
    taskOpenerRef.current = captureTaskOpener('home-receive');
    landingInvitation.cancel();
    productEvent('product.first_interaction');
    clearAcceptBeat();
    setIsJoining(false);
    setPanelMode('receiving');
    setCreateError(null);
    setJoinError(null);
  }, [clearAcceptBeat, landingInvitation.cancel]);

  // Fallback-chip actions: "Show QR" / "Share link" create the room first
  // (if none exists), then surface the exact QR/link modal the normal send
  // flow uses. Reuses handleSend's error handling verbatim — one honest
  // failure path, not two.
  const waitForRoom = (onReady: () => void) => {
    const started = Date.now();
    const iv = setInterval(() => {
      if ((window as Window & { __stRoomReady?: boolean }).__stRoomReady) {
        clearInterval(iv);
        onReady();
      } else if (Date.now() - started > 8000) clearInterval(iv);
    }, 120);
  };
  const handleSendThenQr = useCallback(async () => {
    if (session.roomId && !landingInvitation.isPreview) { setShowQROverlay(true); return; }
    await handleSend();
    // createSession may still be in flight; open the overlay once the room
    // exists. Short poll instead of wiring a new state channel.
    waitForRoom(() => setShowQROverlay(true));
  }, [session.roomId, landingInvitation.isPreview, handleSend]);
  const handleSendThenLink = useCallback(async () => {
    if (session.roomId && !landingInvitation.isPreview) { void copyLink(); return; }
    await handleSend();
    waitForRoom(() => { void copyLink(); });
    // copyLink/shareUrl are declared later in the component — routing the
    // call through a ref keeps this callback dependency-clean.
  }, [session.roomId, landingInvitation.isPreview, handleSend]);

  // Drop-to-send handlers live after handleSend so the dep array can reference
  // it. The drop parks the FileList on window, then creates the room; the
  // parked bytes are picked up on mount by ChatView (see __stHomeDropFiles).
  useEffect(() => onDragSessionReset(() => {
    homeDropDepth.current = 0;
    setHomeDrop(false);
  }), []);
  const homeDropTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onHomeDragEnter = useCallback((e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (!e.dataTransfer?.types.some(type => ['Files', 'text/plain', 'text/uri-list'].includes(type))) return;
    e.preventDefault();
    homeDropDepth.current += 1;
    setHomeDrop(true);
  }, []);
  const onHomeDragOver = useCallback((e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (!e.dataTransfer?.types.some(type => ['Files', 'text/plain', 'text/uri-list'].includes(type))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);
  const onHomeDragLeave = useCallback((e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    homeDropDepth.current = 0;
    setHomeDrop(false);
  }, []);
  const onHomeDrop = useCallback((e: React.DragEvent) => {
    if (isInternalDragActive()) return;
    if (!e.dataTransfer?.types.some(type => ['Files', 'text/plain', 'text/uri-list'].includes(type))) return;
    e.preventDefault();
    homeDropDepth.current = 0;
    setHomeDrop(false);
    const files = e.dataTransfer?.files;
    const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#')) || '';
    if ((!files || files.length === 0) && !text.trim()) return;
    // Park the FileList: createSession() must finish before ChatView mounts,
    // and a synthetic event's FileList dies with it.
    const parked: File[] = Array.from(files);
    if (homeDropTimer.current) clearTimeout(homeDropTimer.current);
    homeDropTimer.current = setTimeout(() => {
      (window as Window & { __stHomeDropFiles?: File[] }).__stHomeDropFiles = parked;
      (window as Window & { __stPendingIntentText?: string }).__stPendingIntentText = parked.length ? undefined : text;
      void handleSend();
    }, 0);
  }, [handleSend]);
  // The nearby section's fallback ("Can't see your device? → Use another
  // way") reaches straight into the hero's Receive flow — one window-level
  // hook, set here where the state lives, so the discovery area never needs
  // its own copy of the pairing UI.
  useEffect(() => {
    (window as Window & { __stOpenReceive?: () => void }).__stOpenReceive = handleReceive;
    return () => { delete (window as Window & { __stOpenReceive?: () => void }).__stOpenReceive; };
  }, [handleReceive]);
  // Fallback chips: "Show QR" / "Share link" — create the room when none is
  // live, then surface the QR overlay / copy the link. Idle-only by design:
  // once connected, the chat header and details sheet carry these actions.
  useEffect(() => {
    if (panelMode !== 'idle') return;
    const w = window as Window & { __stOpenSendQr?: () => void; __stOpenSendLink?: () => void };
    w.__stOpenSendQr = () => { productEvent('product.qr_opened'); void handleSendThenQr(); };
    w.__stOpenSendLink = () => { void handleSendThenLink(); };
    return () => { delete w.__stOpenSendQr; delete w.__stOpenSendLink; };
  }, [panelMode, handleSendThenQr, handleSendThenLink]);

  // Command bar wiring — REAL callbacks, not DOM scraping: the palette's
  // Send/Receive entries invoke the same handlers as the hero buttons, on
  // the same panel-mode state machine.
  useEffect(() => {
    const w = window as Window & { __stCommandSend?: () => void; __stCommandReceive?: () => void };
    w.__stCommandSend = () => { void handleSend(); };
    w.__stCommandReceive = () => handleReceive();
    return () => { delete w.__stCommandSend; delete w.__stCommandReceive; };
  }, [handleSend, handleReceive]);

  // One-tap re-entry into the last Stay Connected room. The verdict is
  // three-way: 'gone' means the server definitively rejected the room, so
  // the card mutates into the honest answer in place (never a silent
  // vanish); 'unreachable' means nobody could even ask — the room may well
  // still be alive, so the card keeps its offer and says why this try
  // failed, leaving the retry in the user's hands.
  const handleStayRejoin = useCallback(async () => {
    if (isRejoining) return;
    // A rejoined room is a room that already existed, not a new joiner
    // waiting on the first handshake. Prime the same “linked before” memory
    // the stale-resume path primes, or the panel ladder strands the restored
    // room on a connecting screen whenever the other device is still away.
    const stay = session.lastStayRoom;
    if (stay?.roomId && (stay.partnerName || (stay.messageCount ?? 0) > 0)) {
      everConnectedRoomRef.current = stay.roomId;
      everConnectedRef.current = true;
    }
    setIsRejoining(true);
    setStayUnreachable(false);
    const verdict = await rejoinStayRoom();
    setIsRejoining(false);
    if (verdict === 'gone') setStayGone(true);
    else if (verdict === 'unreachable') setStayUnreachable(true);
  }, [isRejoining, rejoinStayRoom, session.lastStayRoom]);

  // Stale re-entry choice: resuming must feel exactly like the reload the
  // room never got — the panel refs are primed BEFORE hydration so the sync
  // effect reads the room as "already connected once" and lands on the chat,
  // not the pairing ladder. Starting new simply lets the old credential die;
  // the landing underneath is already the new-handoff surface.
  const handleStaleResume = useCallback(() => {
    const stored = loadStoredSession();
    if (stored?.roomId && storedRoomWasLinked(stored)) {
      everConnectedRoomRef.current = stored.roomId;
      everConnectedRef.current = true;
    }
    resumeStaleRoom();
  }, [loadStoredSession, resumeStaleRoom]);
  const handleStaleStartNew = useCallback(() => {
    discardStaleRoom();
  }, [discardStaleRoom]);

  /* --- Esc on desktop opens the disconnect confirmation -------------------
     Only when a room is live and nothing else is open — otherwise Esc
     does its own job (closing menus, sheets, the image viewer). Mobile
     back is handled in ChatView (history guard) — this is the desktop half. */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const w = window as Window & { __stImageViewerOpen?: boolean };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (panelMode !== 'connected') return; // rooms only
      if (w.__stImageViewerOpen) return;     // photo owns this Escape
      // Menus/sheets/overlays close themselves first (their own handlers);
      // the guard only ADDS the disconnect confirmation when nothing else
      // is open — any dialog mounting its own Esc handling must win.
      if (confirmDisconnect || showSettings) return;
      // The room feed owns Escape while it is on screen. Both this view and
      // ChatView used to answer the same keypress, and because React state
      // had not committed yet, each opened its OWN disconnect sheet: two
      // aria-modal dialogs at identical coordinates (docs/redesign/bugs.md B2,
      // logged as an owner-visible bug since S2). One owner, one sheet.
      if (document.querySelector('[data-testid="composer"]')) return;
      // Any open layer owns this Escape — including non-dialog popovers
      // (role=menu/listbox). Missing them here opened the destructive
      // disconnect sheet while a user was merely dismissing a menu.
      if (hasOpenLayer()) return;
      setConfirmDisconnect(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelMode, confirmDisconnect, showSettings]);

  // Synchronous double-submit guard: the 6th-digit auto-submit and a user
  // pressing Enter can both fire before the isJoining state re-render lands.
  // Two joins = the server sees a churn of leave/join events (the "connection
  // flickers" real-world symptom), so the ref closes that same-tick window.
  const joiningRef = useRef(false);
  // Same resurrection guard for joins: a code accepted server-side AFTER the
  // user backed out must not re-assert the room over the landing.
  const joinAbortRef = useRef(0);
  const handleCodeComplete = useCallback(async (code: string, method: 'code' | 'qr' = 'code') => {
    if (joiningRef.current) return;
    if (isJoining) return;
    joiningRef.current = true;
    const thisJoin = ++joinAbortRef.current;
    setIsJoining(true);
    setJoinError(null);
    try {
      const res = await joinWithCode(code, method);
      if (thisJoin !== joinAbortRef.current) return; // user backed out mid-join; the newer flow owns the UI
      if (!res.success) {
        // REJECTED: the capsule takes over the telling — OtpInput shakes,
        // wipes every digit and refocuses slot 0; these words say why.
        setIsJoining(false);
        setJoinError(res.error || t('err.codeInactive'));
      } else {
        // ACCEPTED: green beat, then the existing success transition — the
        // connecting panel with the handshake — takes over. isJoining stays
        // true through the beat so the capsule cannot fire a second join.
        setCodeAccepted(true);
        const beat = reduceMotion ? 0 : devBeat || 220;
        acceptBeatRef.current = window.setTimeout(() => {
          acceptBeatRef.current = null;
          setCodeAccepted(false);
          // The beat is over: unlock the entry UI. The receiving panel is
          // unmounting for the connecting panel, but if that transition is
          // ever interrupted (Esc, route change) the capsule must not be
          // left permanently disabled.
          setIsJoining(false);
          // The channel can open FASTER than the beat (same-machine links
          // do). The panel-sync effect has already moved us to 'connected'
          // by then, and stomping it back to 'connecting' would strand the
          // joiner on the handshake screen forever — so only take over if
          // the room hasn't already arrived.
          setPanelMode(p => (p === 'connected' ? p : 'connecting'));
        }, beat);
      }
    } catch (e: unknown) {
      if (thisJoin !== joinAbortRef.current) return;
      setIsJoining(false);
      // Same honest classification as the Send path: no more generic
      // "check your internet" for what might be a dead service.
      setJoinError(friendlyConnectError(e).text);
    } finally {
      joiningRef.current = false;
    }
  }, [isJoining, joinWithCode, t, friendlyConnectError, reduceMotion, clearAcceptBeat]);

  // Intent-first entry: one field stands in front of Send/Receive. Typing
  // something opens the room with that text already staged in the composer
  // (ChatView consumes the parked string on mount), and pasting a room code
  // walks straight into the join that the Receive panel would have run —
  // same handler, same errors, same beat. Nobody is asked "Send or Receive?"
  // before they have said what they are moving.
  const handleIntentCreate = useCallback((text: string) => {
    if (text) (window as Window & { __stPendingIntentText?: string }).__stPendingIntentText = text;
    void handleSend();
  }, [handleSend]);
  const handleIntentJoin = useCallback((code: string) => {
    handleReceive();
    void handleCodeComplete(code);
  }, [handleReceive, handleCodeComplete]);

  const sharedArrivalStarted = useRef(false);
  useEffect(() => {
    // Resolve the saved room before consuming the cache. Otherwise an
    // expired pairing can strand the share (or consume it into a dead draft).
    if (isRestoringSession || sharedArrivalStarted.current || (!sharedArrival.id && !sharedArrival.error)) return;
    sharedArrivalStarted.current = true;
    const intakeAttempt = createAbortRef.current;
    window.history.replaceState(null, '', window.location.pathname);
    if (sharedArrival.error) { setCreateError({ text: t('shareTarget.failed'), icon: 'info' }); return; }
    void import('../lib/shareTarget').then(m => m.stageSharedItems(
      sharedArrival.id!, () => intakeAttempt === createAbortRef.current,
    )).then(staged => {
      // Staging, never auto-sending: the user still chooses the recipient
      // and presses Send, exactly as with a file dropped on the landing.
      // A restored room owns its history and received files. Reuse it rather
      // than silently replacing it just because the phone opened a share.
      if (staged && !session.roomId && !loadStoredSession()?.roomId) void handleSend();
    }).catch(() => setCreateError({ text: t('shareTarget.failed'), icon: 'info' }));
  }, [sharedArrival, handleSend, session.roomId, isRestoringSession, t]);

  // Body-level paste is a shortcut, never a clipboard read on page load.
  // Editors and open sheets keep their normal paste behavior.
  useEffect(() => {
    if (panelMode !== 'idle' || showSaved || showSettings || showMore || cmdOpen ||
        hopSheet || nearbySheet || spaceSheet || showQROverlay || showQRScan) return;
    const paste = (event: ClipboardEvent) => {
      // Nested controls (for example the footer language sheet) own their
      // open state, so also check the active modal boundary at event time.
      if (event.defaultPrevented || creatingRef.current || document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [aria-haspopup="listbox"][aria-expanded="true"]') ||
          (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable], [role="textbox"]'))) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (!files.length && !text.trim()) return;
      event.preventDefault();
      const pending = window as Window & { __stHomeDropFiles?: File[]; __stPendingIntentText?: string };
      // A clipboard image can also carry its filename as text: queue the
      // image once, not an unwanted filename message beside it.
      if (files.length) { pending.__stHomeDropFiles = files; delete pending.__stPendingIntentText; }
      else { pending.__stPendingIntentText = text; delete pending.__stHomeDropFiles; }
      void handleSend();
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [panelMode, showSaved, showSettings, showMore, cmdOpen, hopSheet, nearbySheet, spaceSheet, showQROverlay, showQRScan, handleSend]);

  const handleDisconnect = useCallback(() => { createAbortRef.current++; joinAbortRef.current++; discardComposerIntent(); if (homeDropTimer.current) clearTimeout(homeDropTimer.current); setPanelMode('idle'); abandonSession(); setCreateError(null); setIsCreating(false); setJoinError(null); clearAcceptBeat(); setIsJoining(false); }, [abandonSession, clearAcceptBeat]);
  const handleCancel = useCallback(() => {
    createAbortRef.current++;
    joinAbortRef.current++;
    discardComposerIntent();
    if (homeDropTimer.current) clearTimeout(homeDropTimer.current);
    // Release the creation latch with the attempt. createSession() can still
    // be in flight when the user cancels; the attempt's own `finally` only
    // runs when that promise settles, so until then the NEXT Send was
    // swallowed by the `creatingRef` guard — tap Send after Back and nothing
    // happened (caught by verify-nav: Send → Back → Send). The abandoned
    // attempt still closes its own room when it resolves (thisAttempt check).
    creatingRef.current = false;
    const pending = window as Window & { __stHomeDropFiles?: File[]; __stPendingIntentText?: string };
    delete pending.__stHomeDropFiles;
    delete pending.__stPendingIntentText;
    clearAcceptBeat();
    if (panelMode === 'sending' || panelMode === 'receiving' || panelMode === 'connecting') {
      restoreTaskOpenerRef.current = taskOpenerRef.current;
    }
    setPanelMode('idle'); abandonSession(); setCreateError(null); setIsCreating(false); setJoinError(null); setIsJoining(false);
  }, [panelMode, abandonSession, clearAcceptBeat]);
  // Dismiss the connecting overlay. The creator goes back to their pairing
  // screen (the room stays open — the peer can still connect); the joiner
  // abandons and can enter a fresh code.
  /* ─ Task screens (§18): no header bar. A floating glass Back circle sits
     inside the pane with a 12px canvas fade under it, so scrolling content
     never collides with the control. */
  /* Development-only: stretch the connect hold so the motion harness can
     photograph a 600 ms draw that a localhost pair finishes in 200 ms. */
  const devBeat = import.meta.env.DEV
    ? Number(new URLSearchParams(window.location.search).get('beat') || 0) || 0
    : 0;

  const isTaskScreen = panelMode === 'sending' || panelMode === 'receiving' || panelMode === 'connecting';
  /* The frame owns the height and the screen owns the scroll, so a mode
     change has to hand the NEXT screen its own scroll origin. Without this
     a screen entered from halfway down the landing kept the landing's
     offset and opened mid-content. */
  const shellScrollRef = useRef<HTMLDivElement | null>(null);
  // The landing's own scroll surface gets the same rubber band as the room,
  // so a pull at the top or bottom never dead-ends (lib/useOverscroll).
  useOverscroll(shellScrollRef);
  useLayoutEffect(() => {
    const el = shellScrollRef.current;
    if (el) el.scrollTop = 0;
  }, [panelMode]);
  /* The entry this screen pushed (see the history block below). */
  const taskHistoryRef = useRef(false);
  /* Cancel from the Back circle: leave the screen now, then CONSUME the entry
     it pushed. Without the pop, the next browser/Android Back lands on a
     phantom level of a screen that is already gone and appears to do nothing. */
  const cancelTask = useCallback(() => {
    const owned = taskHistoryRef.current;
    handleCancel();
    if (!owned) return;
    taskHistoryRef.current = false;
    try { history.back(); } catch { /* private mode */ }
  }, [handleCancel]);
  const taskChrome = isTaskScreen ? (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-20">
      <div aria-hidden className="h-[52px] w-full bg-gradient-to-b from-apple-canvas via-apple-canvas/80 to-transparent dark:from-night-950 dark:via-night-950/80" />
      <div className="absolute start-4 top-2 pointer-events-auto sm:start-6 lg:start-8">
        <GlassCircleButton label={t('cancel')} onClick={cancelTask} testId="task-back">
          <AlloSymbol name="left" size={20} className="rtl:-scale-x-100" />
        </GlassCircleButton>
      </div>
    </div>
  ) : null;
  /* ─ History (§18): each task level owns one history entry, so browser and
     Android Back do exactly what the in-app Back circle does. The Room keeps
     its own entry (ChatView pushes and unwinds it with a generation tag), so
     this only manages the levels it creates — it never pops someone else's. */
  useEffect(() => {
    if (isTaskScreen && !taskHistoryRef.current) {
      taskHistoryRef.current = true;
      try { history.pushState({ stTask: Date.now() }, ''); } catch { /* private mode */ }
    } else if (!isTaskScreen) {
      taskHistoryRef.current = false;
    }
  }, [isTaskScreen]);
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const st = (e.state ?? null) as { stTask?: number; stRoom?: number } | null;
      if (st && (st.stTask || st.stRoom)) return; // our own entry, still current
      if (taskHistoryRef.current) {
        taskHistoryRef.current = false;
        handleCancel();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [handleCancel]);

  const dismissConnecting = useCallback(() => {
    if (session.isCreator) { creatorLeftConnectingRef.current = true; setPanelMode('sending'); return; }
    createAbortRef.current++;
    joinAbortRef.current++;
    clearAcceptBeat();
    setIsJoining(false);
    restoreTaskOpenerRef.current = taskOpenerRef.current;
    setPanelMode('idle'); abandonSession(); setJoinError(null);
  }, [session.isCreator, abandonSession, clearAcceptBeat]);

  /* --- derived --- */
  const invitationRoomId = session.roomId || session.pendingRoomId;
  const shareUrl = invitationRoomId ? shareLinkUrl(window.location.origin, invitationRoomId, session.linkSecret) : '';
  const qrCode = pairingSeedFor(session) ? generateTOTP(pairingSeedFor(session)!, session.createdAt) : '';
  const qrValue = qrCode && invitationRoomId ? qrLinkUrl(window.location.origin, invitationRoomId, qrCode, session.linkSecret) : '';
  // shareUrl changes when the room is created; copyLink may be invoked from
  // a callback that captured an earlier render (fallback chip after
  // createSession). The ref keeps every caller honest.
  const shareUrlRef = useRef('');
  shareUrlRef.current = shareUrl;
  const copyLink = async () => { if (!await copyText(shareUrlRef.current)) return; setCopiedLink(true); setTimeout(() => setCopiedLink(false), 2000); };
  // "Share link" fallback chip: reuse the live room if one exists, otherwise
  // create it, then copy — the link chip must never silently do nothing.

  const copyCode = async () => { const seed = pairingSeedFor(session); const c = seed ? generateTOTP(seed, session.createdAt) : ''; if (!c || !await copyText(c)) return; setCopiedCode(true); setTimeout(() => setCopiedCode(false), 2000); };
  const handleQRScan = useCallback((text: string) => {
    try {
      const url = new URL(text);
      const code = url.searchParams.get('c');
      if (code) { setShowQRScan(false); handleCodeComplete(code, 'qr'); }
      else if (/^\d{6}$/.test(text.trim())) { setShowQRScan(false); handleCodeComplete(text.trim(), 'qr'); }
    } catch {
      if (/^\d{6}$/.test(text.trim())) { setShowQRScan(false); handleCodeComplete(text.trim(), 'qr'); }
    }
  }, [handleCodeComplete]);
  const shareLink = async () => { if (navigator.share) { try { await navigator.share({ title: 'ShareTexts', url: shareUrl }); return; } catch {} } await copyLink(); };

  /* ---------------------------------------------------------------- */
  /*  LEFT / TOP PANEL                                                */
  /* ---------------------------------------------------------------- */
  // Which device am I? The connected state shows two physical devices, so the
  // "this device" tile must match reality — a phone on phones, a screen on
  // desktops — instead of always drawing a phone.
  const localPlatform = currentDeviceKind();
  const isMobileDevice = localPlatform === 'phone';
  const ThisDeviceIcon = deviceIconFor(localPlatform);
  const peerRows = (session.peers ?? []).filter(p => !p.isSelf);
  const hasRoster = (session.peers?.length ?? 0) > 0;
  const showRoomCount = hasRoster && peerRows.length !== 1;
  // The desktop room header and presence dock consume the same canonical
  // projection as the standalone room. Device tiles additionally keep their
  // own per-device projection; one offline row never rewrites the whole room.
  const roomHeaderState = roomConnection.state;
  const roomHeaderLabel = t(roomConnectionLabelKey[roomHeaderState]);
  const PartnerDeviceIcon = deviceIconFor(showRoomCount ? 'group' : peerRows[0]?.platform);
  const otherTiles: PresenceEntry[] = peerRows.length > 0
    ? peerRows.map(p => {
      const Icon = deviceIconFor(p.platform);
      return ({
        id: p.id,
        label: p.name,
        icon: <Icon className="w-4 h-4" />,
        state: deriveDeviceConnection(p),
      }); })
    : !hasRoster && (session.partnerName || roomConnection.hasDestination)
      ? [{
          id: 'partner',
          label: session.partnerName ?? t('connect.otherDevice'),
          icon: <PartnerDeviceIcon className="w-4 h-4" />,
          state: roomHeaderState,
        }]
      : [];
  const connected = roomConnection.liveCount || (roomConnection.hasLiveDestination ? 1 : 0);
  const connectedLabel = t(connected === 1 ? 'room.oneConnected' : 'room.connectedCount', { count: connected });
  // No ambient blobs: colored blur washes were template decor. The paper
  // canvas and the tile composition carry the screen now — quiet is the
  // luxury.
  const ambientGlow = null;
  // Saved — a quiet header entry in the same 40px control rhythm as its
  // neighbors: bookmark glyph, optional count numeral, aria-label carrying
  // both. Send/Receive stay the primary landing story.
  const savedCount = useSavedCount();
  const savedNavLabel = savedCount === 0
    ? t('nav.saved')
    : `${t('nav.saved')} · ${savedCount === 1 ? t('saved.countOne') : t('saved.countMany', { n: savedCount })}`;
  const headerNode = (
    /* No bottom border and no hairline glow. The header used to draw a
       1px rule plus the ember "spotlight" bar along its bottom edge, and
       against the paper canvas that edge read as a bright seam cutting the
       page in two — the first thing the eye landed on. The sticky bar is
       translucent + blurred now, so the canvas runs straight through it and
       the seam is gone; content scrolling underneath is what separates them.

       px-5 on phones (not px-6): rem padding doubles at 200% text and the
       controls are fixed 44px circles, so rem padding pushed the cluster past
       the right edge. Measured with scripts/probe-p8-over-run.mjs at 390px. */
    <>
      {/* First stop on Tab, invisible until used. The header is a wall of
          controls; without this a keyboard user traverses all of them to
          reach the page every single time. */}
      <a
        href="#main-content"
        onClick={focusMainContent}
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:inline-flex focus:min-h-[44px] focus:items-center focus:rounded-full focus:bg-apple-ink focus:px-4 focus:text-[13px] focus:font-medium focus:text-white focus:outline-none dark:focus:bg-white dark:focus:text-apple-ink"
      >
        {t('app.skip')}
      </a>
    <header className={cn('shrink-0 sticky top-0 z-30 bg-apple-canvas/85 dark:bg-night-900/85 backdrop-blur-xl backdrop-saturate-150 border-b border-black/[0.055] dark:border-white/[0.07]', panelMode === 'idle' && 'landing-header')}>
      {/* One max-width, shared with the hero, the scroll tail and the footer:
          the wordmark, the headline and the section rules all start on the
          same left edge at every width (they used to start 80px apart). */}
      <div className="mx-auto flex h-14 w-full max-w-[1200px] items-center justify-between gap-3 px-5 sm:h-16 sm:px-6 lg:px-8 2xl:px-12">
        {/* Brand lockup — the shared BrandLockup: mark + wordmark as ONE
            equal-height object, display-face wordmark, minimal gap. */}
        <BrandLockup className={panelMode === 'idle' ? 'landing-brand' : undefined} />
        {/* ONE capsule holds every header control: search, language, saved,
            docs, then a hairline and the theme glyph. Grouped, they read as
            a single instrument cluster instead of five loose marks drifting
            toward the edge — and the theme control, though it changes the
            room rather than a setting, belongs to that same cluster on a
            page where everything else already does. Every slot keeps the
            40px contract; the capsule only adds 1px of breathing room. */}
        {/* Two compositions, one grammar (§18).
            ≥768px: a single glass capsule of instruments (search, language,
            saved, docs) with the theme glyph as its own circle beside it.
            Phones: language + More in one capsule, theme circle beside —
            three controls on the narrowest screen, which is the Hick limit.
            Everything else the capsule used to carry moves into More. */}
        <div className="flex items-center gap-2">
          {panelMode === 'idle' ? (
            <nav className="landing-nav hidden items-center sm:flex" aria-label={t('nav.more')}>
              <a href="/docs" className="landing-nav-link">{t('nav.docs')}</a>
              <button type="button" className="landing-nav-link" aria-label={savedNavLabel} onClick={() => openSaved()} data-testid="open-saved">
                {t('nav.saved')}{savedCount > 0 && <bdi className="tnum">{fmtNumber(lang, savedCount)}</bdi>}
              </button>
              <LanguageMenu />
              <ThemeToggle />
            </nav>
          ) : (
          <div className="hidden items-center gap-2.5 sm:flex">
            {/* Docs leaves the glyph capsule and becomes the one NAMED thing
                in the header. Four unlabeled icons in a row is a guessing
                game — search, language, saved, docs all read as "some
                button" — and the destination people actually look for is the
                docs. A 13px word is unmistakable and costs no extra tap. */}
            <a
              href="/docs"
              className="inline-flex min-h-[44px] items-center rounded-full px-2 text-[13px] font-medium text-apple-ink-muted transition-colors hover:text-apple-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-apple-ink/25 dark:text-white/60 dark:hover:text-white dark:focus-visible:ring-white/40"
            >
              {t('nav.docs')}
            </a>
            <GlassCapsule label={t('nav.more')}>
              <CommandBarChip onClick={() => { productEvent('product.diagnostics_opened'); openCommandBar(); }} />
              <LanguageMenu />
              {panelMode !== 'connected' && (
                <IconButton3D
                  label={savedNavLabel}
                  onClick={() => openSaved()}
                  testId="open-saved"
                  className="relative"
                >
                  <Bookmark className="w-[18px] h-[18px]" strokeWidth={1.5} aria-hidden />
                  {savedCount > 0 && (
                    /* A 9px numeral tucked into the corner was unreadable at
                       arm's length. The count is a real badge now: a small
                       ember pill on the rim of the control. */
                    <span
                      aria-hidden
                      className="absolute -top-1 -right-1 inline-flex min-w-[16px] h-[16px] items-center justify-center rounded-full bg-ember-ink px-1 text-[10px] font-medium leading-none text-white tnum ring-2 ring-apple-canvas dark:ring-night-900"
                    >
                      {savedCount > 99 ? '99+' : savedCount}
                    </span>
                  )}
                </IconButton3D>
              )}
            </GlassCapsule>
            {panelMode !== 'connected' && <ThemeToggle />}
          </div>
          )}
          <div className="flex items-center gap-2 sm:hidden">
            {/* ONE instrument cluster on a phone: More and the theme control
                share a capsule, split by a hairline. Two separate objects
                (a white pill beside a bare glyph) made the theme toggle look
                like an afterthought floating at the edge of the bar. */}
            <GlassCapsule label={t('nav.more')}>
              <IconButton3D label={t('nav.more')} onClick={(event) => { moreTriggerRef.current = event.currentTarget; setShowMore(true); }} testId="header-more" ariaExpanded={showMore} ariaHaspopup="dialog">
                {/* 16px, not 18: three dots are already optically wide, so at
                    the same nominal size they read heavier than a round glyph
                    beside them and made the capsule look full. The tap target
                    stays 44px — only the drawing shrank. */}
                <AlloSymbol name="more" size={18} />
              </IconButton3D>
              {panelMode !== 'connected' && (
                <>
                  <span aria-hidden className="h-[18px] w-px shrink-0 bg-black/[0.09] dark:bg-white/[0.14]" />
                  <ThemeToggle />
                </>
              )}
            </GlassCapsule>
          </div>
        </div>
      </div>
    </header>
    </>
  );

  // In-app browsers (WhatsApp, Instagram, LinkedIn…): one quiet line with a
  // way out, shown only when the host's browser would actually get in the way.
  // Everything that works stays quiet — this is a door, not a warning.
  const [inAppDismissed, setInAppDismissed] = useState(false);
  /** A /s/<code> link that resolved to nothing. Its own state, because the
   *  alternative — silently landing on the marketing page — leaves the person
   *  who tapped a dead link with no idea what happened. */
  const [deadLink, setDeadLink] = useState<null | 'dead' | 'unreachable'>(null);
  /** Current path, for the menu's aria-current marker. Client-rendered, so
   *  window exists by the time a sheet can open. */
  const here = typeof window !== 'undefined' ? window.location.pathname : '';
  const inApp = React.useMemo(() => detectInApp(), []);
  const showInAppNotice = inApp.inApp && !inAppDismissed && (inApp.limited || inApp.ios || inApp.android);

  const idleHeroNode = (
            // Deterministic first paint: the hero renders visible immediately;
            // only the swap-out fades. Never gate first paint on animation.
            <m.div key="idle" exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="landing-intro w-full max-w-[470px] lg:max-w-none mx-auto flex flex-col">
              {deadLink && (
                <div
                  data-testid="dead-link"
                  data-kind={deadLink}
                  role="status"
                  className="order-0 mb-4 flex items-start gap-3 rounded-[12px] bg-apple-parchment dark:bg-white/[0.06] px-3.5 py-3"
                >
                  <span className="text-[13px] font-medium leading-snug text-apple-ink-muted dark:text-white/70">
                    {deadLink === 'dead' ? t('link.dead') : t('link.unreachable')}
                  </span>
                  {/* One action, and it is a way forward rather than "dismiss":
                      the old Close left the person exactly where they started. */}
                  <button
                    type="button"
                    data-testid="dead-link-action"
                    onClick={() => {
                      const invitation = joinedShortCodeRef.current;
                      setDeadLink(null);
                      if (deadLink === 'unreachable' && invitation) void attemptLinkJoin(invitation.code, invitation.method);
                      else handleReceive();
                    }}
                    className="press ms-auto shrink-0 min-h-[44px] min-w-[44px] text-[13px] font-medium text-ember-ink dark:text-azure-400 underline decoration-ember-ink/30 dark:decoration-azure-400/30 underline-offset-2 motion-reduce:transition-none"
                  >
                    {deadLink === 'unreachable' ? t('common.tryAgain') : t('link.tryCode')}
                  </button>
                </div>
              )}
              {showInAppNotice && (
                <div
                  data-testid="inapp-notice"
                  className="order-0 mb-4 flex items-center gap-3 rounded-[12px] bg-apple-parchment dark:bg-white/[0.06] px-3.5 py-2.5"
                >
                  <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/70">
                    {inApp.ios ? t('inapp.ios') : t('inapp.line')}
                  </span>
                  {inApp.ios ? null : (
                    <a
                      href={inApp.intentUrl ?? '#'}
                      className="ms-auto shrink-0 text-[13px] font-medium text-[#f06413] underline decoration-[#f06413]/30 underline-offset-2"
                      data-testid="inapp-open"
                    >
                      {t('inapp.cta')}
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setInAppDismissed(true)}
                    aria-label={t('pair.dismiss')}
                    className="ms-auto shrink-0 text-[13px] font-medium text-apple-ink-muted dark:text-white/65"
                  >
                    ×
                  </button>
                </div>
              )}
              {/* Nearby is present on home, not hidden behind a menu. The
                  same engine also supplies the expanded help/recents sheet. */}
              <ShuffleHeading className="order-1 w-full justify-self-center" />
              <p className="landing-lede order-2">
                {t('home.subtitle')}
              </p>
              <div ref={setNearbySuggestHost} className="order-3 mt-4 w-full max-w-[480px] self-center empty:hidden" data-testid="nearby-suggest-slot" />
              <div ref={setNearbyHomeHost} className={cn('order-3 mt-6 w-full max-w-[480px] self-center', nearbyHomeInitiallyVisible ? 'empty:min-h-[179px]' : 'empty:min-h-32')} data-testid="home-nearby-host" />
              <div className="landing-actions order-4 grid w-full grid-cols-2 gap-3">
                {/* One tactile family, with Send as the filled primary and
                    Receive as its quieter surface companion. Both retain
                    immediate press feedback and the same target geometry. */}
                <GlossyButton onClick={handleSend} onPointerEnter={warmSendScreen} onFocus={warmSendScreen} onPointerDown={warmSendScreen} data-testid="home-send" className="w-full" icon={<AlloSymbol name="right" size={20} style={{ transform: 'rotate(-45deg)' }} />} disabled={isCreating}>{t('home.send')}</GlossyButton>
                <GlossyButton
                  onClick={handleReceive}
                  onPointerEnter={warmReceiveScreen}
                  onFocus={warmReceiveScreen}
                  onPointerDown={warmReceiveScreen}
                  data-testid="home-receive"
                  className="w-full"
                  icon={<AlloSymbol name="left" size={20} style={{ transform: 'rotate(-45deg)' }} />}
                >
                  {t('home.receive')}
                </GlossyButton>
                {landingInvitation.desktop && <LandingRoomQr url={landingInvitation.url} registered={landingInvitation.registered} tileRef={landingInvitation.tileRef} />}
              </div>
              <div className="order-4 w-full max-w-[480px] self-center">
                <HomeTools
                  deviceHint={hop?.devices.length ? hop.devices.map(d => d.label || t('hop.devices.unnamed')).join(', ') : t('hop.row.hint')}
                  unread={hop?.unread ?? 0} savedLabel={savedNavLabel}
                  onDevices={() => { setCmdOpen(false); setSpaceSheet(null); setNearbySheet(false); openHop(); }}
                  onSaved={trigger => openSaved(trigger)}
                  onSpaces={(trigger) => { spaceReturnFocusRef.current = trigger; setCmdOpen(false); setNearbySheet(false); setSpaceSheet('choose'); }}
                  onQuickShare={(trigger) => { quickShareReturnFocusRef.current = trigger; setCmdOpen(false); setNearbySheet(false); setSpaceSheet(null); setQuickShareOpen(true); }}
                  onSettings={() => setShowSettings(true)}
                />
              </div>
              {/* Reading order follows the task: devices, alternate pairing,
                  then personal tools. Resume offers come next — ahead of the
                  marketing film — because the returning user's unfinished
                  business outranks a product demo, and on a phone the film
                  is exactly what pushed "pick up where you left off" past
                  the bottom edge of the first viewport. */}
              <div className="landing-hero-film st-hide-landscape order-7 w-full">
                <HeroLaunchFilm playback={filmPlayback} />
              </div>
              {/* Credibility in the wordmark manner: the real transport
                  stack as quiet marks, after the film, never competing with
                  the actions. It links to the docs where every mark is
                  spelled out with its RFC. */}
              <Suspense fallback={<div className="st-hide-landscape order-8 min-h-[44px] w-full max-w-[480px] self-center" aria-hidden />}>
                <TransportStrip className="st-hide-landscape order-8 w-full max-w-[480px] self-center" />
              </Suspense>
              {/* Stale re-entry: a disconnected room from hours ago is NOT
                  this visit's room — the user chooses. "Resume handoff"
                  re-enters with its history; "Start new" is right beside it,
                  equally available, and lets the old credential go. */}
              <AnimatePresence>
                {(() => {
                  if (!staleRoom) return null;
                  // Same honest facts the stay card shows: who, how much
                  // history, when — nothing fabricated.
                  const facts: string[] = [];
                  if (staleRoom.linked) {
                    if (staleRoom.partnerName) facts.push(staleRoom.partnerName);
                    if (staleRoom.messageCount > 0) {
                      facts.push(t('stay.rejoinMsgs', { n: fmtNumber(lang, staleRoom.messageCount) }));
                    }
                    if (typeof staleRoom.lastActiveAt === 'number') {
                      const d = new Date(staleRoom.lastActiveAt);
                      const today = new Date();
                      const isToday = d.toDateString() === today.toDateString();
                      const isYesterday = new Date(today.getTime() - 86_400_000).toDateString() === d.toDateString();
                      facts.push(isToday ? t('time.today')
                        : isYesterday ? t('time.yesterday')
                        : fmtShortDate(lang, d));
                    }
                  }
                  return (
                    <m.div
                      key="stale-room-offer"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={{ type: 'spring', bounce: 0, duration: 0.32 }}
                      className="order-5 mt-5 w-full"
                    >
                      <div
                        data-testid="stale-room-offer"
                        className="w-full rounded-[16px] st-card px-3.5 py-3"
                      >
                        <div className="flex items-center gap-3.5">
                          <span className="shrink-0 w-9 h-9 rounded-full bg-interaction flex items-center justify-center text-apple-ink dark:text-white" aria-hidden>
                            <Clock3 className="w-4 h-4" strokeWidth={2} />
                          </span>
                          <span className="flex-1 flex flex-col min-w-0 gap-0.5 leading-tight">
                            <span className="text-[13px] font-medium text-apple-ink dark:text-white">
                              {t('stale.title')}
                            </span>
                            {facts.length > 0 ? (
                              <span className="flex items-center gap-1.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 min-w-0">
                                {facts.map((f, i) => (
                                  <span key={i} className="flex items-center gap-1.5 min-w-0">
                                    {i > 0 && <span className="opacity-50" aria-hidden>·</span>}
                                    <span className="truncate">{f}</span>
                                  </span>
                                ))}
                              </span>
                            ) : (
                              <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65 truncate">
                                {t('stale.unlinked')}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="mt-2.5 flex items-center gap-2">
                          <TactileButton
                            variant="primary"
                            size="md"
                            data-testid="stale-resume"
                            onClick={handleStaleResume}
                          >
                            {t('stale.resume')}
                          </TactileButton>
                          <TactileButton
                            variant="ghost"
                            size="md"
                            data-testid="stale-start-new"
                            onClick={handleStaleStartNew}
                          >
                            {t('stale.startNew')}
                          </TactileButton>
                        </div>
                      </div>
                    </m.div>
                  );
                })()}
              </AnimatePresence>
              {/* Stay Connected re-entry: the room this device promised to
                  keep alive is one tap away — history included. Only shown
                  when idle AND not currently seated elsewhere. */}
              <AnimatePresence>
                {(() => {
                  const stay = session.lastStayRoom;
                  // The rejoin came back with the server's definitive NO:
                  // the room is gone and the credential is already destroyed.
                  // The card does not vanish — it becomes the answer, in the
                  // exact spot the user just tapped, with the one way forward
                  // (a fresh room) beside a quiet dismissal.
                  if (stayGone) {
                    return (
                      <m.div
                        key="stay-gone"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 4 }}
                        transition={{ type: 'spring', bounce: 0, duration: 0.32 }}
                        className="order-6 mt-5 w-full"
                      >
                        <div
                          data-testid="stay-gone"
                          role="status"
                          className="w-full rounded-[16px] st-card px-3.5 py-3"
                        >
                          <div className="flex items-center gap-3.5">
                            <span className="shrink-0 w-9 h-9 rounded-full bg-interaction flex items-center justify-center text-apple-ink dark:text-white" aria-hidden>
                              <LogOut className="w-4 h-4" strokeWidth={2} />
                            </span>
                            <span className="flex-1 flex flex-col min-w-0 gap-0.5 leading-tight">
                              <span className="text-[13px] font-medium text-apple-ink dark:text-white">
                                {t('stay.goneTitle')}
                              </span>
                              <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65">
                                {t('stay.goneBody')}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setStayGone(false)}
                              aria-label={t('pair.dismiss')}
                              data-testid="stay-gone-dismiss"
                              className="shrink-0 w-11 h-11 -mr-1.5 rounded-full flex items-center justify-center text-apple-ink-muted hover:text-apple-ink dark:text-white/65 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                            >
                              <AlloSymbol name="close" size={16} />
                            </button>
                          </div>
                          <div className="mt-2.5 flex items-center gap-2">
                            <TactileButton
                              variant="primary"
                              size="md"
                              data-testid="stay-gone-new"
                              onClick={() => { setStayGone(false); void handleSend(); }}
                            >
                              {t('stay.goneAction')}
                            </TactileButton>
                          </div>
                        </div>
                      </m.div>
                    );
                  }
                  if (!stay) return null;
                  // The stale-room offer above already presents THIS room as a
                  // choice — two cards for one room would argue with each other.
                  if (staleRoom && stay.roomId === staleRoom.roomId) return null;
                  // The card earns trust by showing real, local facts: who
                  // this room was with, how much history it holds, and when
                  // it was last used. Nothing here is fabricated.
                  const facts: string[] = [];
                  if (stay.partnerName) facts.push(stay.partnerName);
                  if (typeof stay.messageCount === 'number' && stay.messageCount > 0) {
                    facts.push(t('stay.rejoinMsgs', { n: fmtNumber(lang, stay.messageCount) }));
                  }
                  if (typeof stay.lastActiveAt === 'number') {
                    const d = new Date(stay.lastActiveAt);
                    const today = new Date();
                    const isToday = d.toDateString() === today.toDateString();
                    const isYesterday = new Date(today.getTime() - 86_400_000).toDateString() === d.toDateString();
                    facts.push(isToday ? t('time.today')
                      : isYesterday ? t('time.yesterday')
                      : fmtShortDate(lang, d));
                  }
                  return (
                    <m.div
                      key="stay-rejoin"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 4 }}
                      transition={{ type: 'spring', bounce: 0, duration: 0.32 }}
                      className="order-6 mt-5 w-full"
                    >
                      <button
                        type="button"
                        data-testid="stay-rejoin"
                        onClick={handleStayRejoin}
                        disabled={isRejoining}
                        className="group w-full flex items-center gap-3.5 pl-3.5 pr-3 py-3 rounded-[16px] st-card hover:border-apple-ink-muted/45 active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity] duration-200 text-left disabled:opacity-60"
                      >
                        <span className="relative shrink-0 w-9 h-9 rounded-full bg-interaction flex items-center justify-center text-apple-ink dark:text-white" aria-hidden>
                          {/* No live pulse here: this card is a local recovery
                              offer, and only the server can prove the room is
                              still available. The tap itself performs that check. */}
                          <InfinityIcon className="relative w-4 h-4" strokeWidth={2} />
                        </span>
                        <span className="flex-1 flex flex-col min-w-0 gap-0.5 leading-tight">
                          <span className="text-[13px] font-medium text-apple-ink dark:text-white">
                            {isRejoining ? t('stay.rejoining') : t('stay.rejoinTitle')}
                          </span>
                          {stayUnreachable ? (
                            /* The ask never reached the server, so the room may
                               still be alive — the offer stays, and this line is
                               why the last tap did nothing. Tapping again retries. */
                            <span data-testid="stay-rejoin-error" role="status" className="text-[13px] font-medium text-status-danger truncate">
                              {t('stay.unreachable')}
                            </span>
                          ) : facts.length > 0 ? (
                            <span className="flex items-center gap-1.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 min-w-0">
                              {facts.map((f, i) => (
                                <span key={i} className="flex items-center gap-1.5 min-w-0">
                                  {i > 0 && <span className="opacity-50" aria-hidden>·</span>}
                                  <span className="truncate">{f}</span>
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65 truncate">
                              {t('stay.rejoinHint')}
                            </span>
                          )}
                        </span>
                        {/* The whole card is already the target, so the
                            trailing glyph is an ARROW, not a second circle.
                            Two circles in one row (ember glyph left, grey
                            button right) made the card read as a pair of
                            buttons rather than one thing you tap. */}
                        <ArrowRightLeft className="shrink-0 w-4 h-4 text-apple-ink-muted dark:text-white/65 group-hover:text-ember dark:group-hover:text-azure-400 transition-colors duration-200" aria-hidden />
                      </button>
                    </m.div>
                  );
                })()}
              </AnimatePresence>
              {/* The rating moved OFF the landing (slop inventory #12):
                  feedback now lives in Settings, reachable but never
                  mid-marketing-page. */}
              {createError && (
                <SystemAlert
                  className="mt-4"
                  tone="danger"
                  icon={createError.icon}
                  action={{ label: t('home.retry'), onClick: handleSend, testId: 'create-retry' }}
                >
                  {createError.text}
                </SystemAlert>
              )}
            </m.div>
  );

  /* The connect moment's success word says HOW the devices reached each
     other — "Same network" when the link is direct/local, "Through
     ShareTexts" when it had to be relayed. Undefined while unknown. */
  const connectRoute: 'local' | 'direct' | 'relay' | undefined =
    session.connectionType === 'relay'
      ? 'relay'
      : session.connectionType === 'direct' || session.connectionType === 'local'
        ? 'direct'
        : undefined;

  const receiveError: ReceiveError | null = joinError
    ? {
        text: joinError,
        kind: /has expired|code expired|no longer valid|no longer active|too old/i.test(joinError)
          ? 'expired'
          : /reach|connection|internet|network|offline|timed out/i.test(joinError)
            ? 'offline'
            : 'code',
      }
    : null;

  const heroContent = (
    /* .st-swap stacks every panel in ONE grid cell: the outgoing and the
       incoming screen occupy the same rectangle for the length of the
       crossfade instead of both sitting in normal flow (which used to make
       the screen double in height for 120 ms and then snap back). */
    <div className="st-swap">
    <AnimatePresence mode="sync" initial={false}>
          {/* ── IDLE ──────────────────────────────────────────────── */}
          {panelMode === 'idle' && idleHeroNode}

          {/* ── SENDING: the code hand-over (§18, P3) ─────────────── */}
          {panelMode === 'sending' && (
            <Suspense key="sending" fallback={<SkeletonGate min="320px"><SkeletonScreen variant="pairing" /></SkeletonGate>}>
            <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="w-full">
                <SendScreen
                  secret={pairingSeedFor(session) ?? ''}
                  createdAt={session.createdAt}
                  isCreating={isCreating}
                  error={createError}
                  partnerConnecting={session.partnerConnecting}
                  onRefreshCode={refreshCode}
                  onRetry={handleSend}
                  onNewCode={handleSend}
                  onCopyCode={copyCode}
                  shareUrl={shareUrl}
                  onShareLink={shareLink}
                  onRotateLink={session.isCreator && session.credentialVersion === 2 ? rotateLink : undefined}
                />
            </m.div>
            </Suspense>
          )}

          {/* ── RECEIVING: flat code entry (§18, P3) ─────────────── */}
          {panelMode === 'receiving' && (
            <Suspense key="receiving" fallback={<SkeletonGate min="320px"><SkeletonScreen variant="pairing" /></SkeletonGate>}>
            <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="w-full">
                <ReceiveScreen
                  onComplete={handleCodeComplete}
                  isJoining={isJoining}
                  error={receiveError}
                  accepted={codeAccepted}
                  onScan={() => { setCmdOpen(false); setShowQRScan(true); }}
                />
            </m.div>
            </Suspense>
          )}

          {/* ── CONNECTING: code accepted, channel opening ────────── */}
          {panelMode === 'connecting' && (
            <m.div key="connecting" data-testid="connecting-panel" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="max-w-md mx-auto text-center">
              <div className="flex flex-col items-center py-6">
                {/* The handshake IS the connecting screen — and the first
                    beat of it is watched here on the joiner side, including
                    the moment the tiles settle into the room's own pair
                    visual (same tiles, same gap, same story). */}
                <ConnectHandshake route={connectRoute}
                  phase={partnerLinkHealthy ? 'connected' : 'connecting'}
                  localIcon={isMobileDevice ? 'phone' : 'monitor'}
                  partnerName={session.partnerName}
                />
                {/* Honest escalation, never an infinite spinner: at 15s the
                    link is slow (say so + offer retry); at 40s the other
                    device most likely left (say THAT, and hand back cleanly).
                    Psychology: uncertainty is the pain — naming the likely
                    cause with an action beats a spinner that outlives hope. */}
                {stuckConnecting ? (
                  <div className="mt-5 flex flex-col items-center gap-3">
                    <p className="text-[13px] font-normal text-apple-ink-muted dark:text-white/65 max-w-[280px] leading-relaxed">
                      {longStuckConnecting ? t('connect.stuckLong') : t('connect.stuck')}
                    </p>
                    {!longStuckConnecting && session.isCreator && (
                      <button
                        onClick={handleStuckRetry}
                        className="flex min-h-[44px] min-w-[44px] items-center gap-1.5 px-4 py-2 bg-white dark:bg-white/[0.06] border border-apple-divider/60 dark:border-white/10 rounded-full text-[13px] font-medium text-apple-ink dark:text-white active:scale-[0.97] transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> {t('common.tryAgain')}
                      </button>
                    )}
                  </div>
                ) : null}
                {/* Escape hatch: the creator returns to their pairing screen
                    (the room stays open); the joiner abandons and can enter a
                    fresh code. Never a trap. */}
                <button onClick={dismissConnecting} className="mt-6 flex items-center gap-1 text-[13px] font-medium text-status-danger hover:bg-status-danger/10 px-3 py-2 min-h-[44px] min-w-[44px] rounded-full active:scale-[0.97] transition-colors">
                  <AlloSymbol name="close" size={14} /> {t('cancel')}
                </button>
              </div>
            </m.div>
          )}

          {/* ── CONNECTED: device pair + ready to transfer ───────── */}
          {panelMode === 'connected' && !celebrateConnected && (
            <m.div key="connected" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease: EASE }} className="max-w-md 2xl:max-w-lg mx-auto w-full">
              {/* Desktop connected rail — decluttered. The room header already
                  carries identity (this ⇄ partner + live status) and the room
                  itself is the product; this rail keeps only what the header
                  can't say: your device's NAME (editable), the live session
                  stats, and the room controls. Everything else — the big tile
                  trio, the "ready to transfer" pitch, the lifetime strip, the
                  status pill — repeated the header or the stats card and
                  competed for attention. One column, one voice, room to
                  breathe. */}
              {/* The room list heads the rail: this is the master pane, and
                  the first thing it says is where you are. */}
              {/* Your device: name row (tap to rename) — the only identity
                  element here; the pair visual lives in the room header. */}
              {/* px-2.5 matches RoomRail's rows: the room name above and this
                  device name below are the same kind of row, and without the
                  shared inset their labels sat 10 px apart — two names on one
                  axis read as a mistake long before anyone can say why. */}
              <div className="flex items-center gap-2.5 px-2.5 mb-5">
                <span className="flex items-center justify-center w-9 h-9 rounded-[12px] bg-interaction border border-apple-divider shrink-0" aria-hidden>
                  <ThisDeviceIcon className="w-4.5 h-4.5 text-apple-ink dark:text-white" />
                </span>
                {editingName ? (
                  <input
                    autoFocus
                    value={draftName}
                    onChange={e => setDraftName(e.target.value)}
                    onBlur={saveName}
                    onKeyDown={e => {
                      if (e.key === 'Enter') saveName();
                      else if (e.key === 'Escape') { setDraftName(session.deviceName); setEditingName(false); }
                    }}
                    aria-label={t('pair.renameField')}
                    maxLength={32}
                    className="min-w-0 flex-1 min-h-[44px] text-[16px] font-medium text-apple-ink dark:text-white bg-transparent border-b border-focus/50 outline-none px-0.5 py-1"
                  />
                ) : (
                  <button
                    onClick={startEditName}
                    title={t('pair.renameTitle')}
                    aria-label={t('pair.renameAria', { name: session.deviceName })}
                    className="group min-w-0 flex-1 min-h-[44px] flex items-center gap-1.5 text-left text-[16px] font-medium text-apple-ink dark:text-white hover:text-apple-ink dark:hover:text-white transition-colors"
                  >
                    <span className="truncate">{session.deviceName}</span>
                    <Pencil className="w-3 h-3 shrink-0 text-apple-ink-muted dark:text-white/65 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                  </button>
                )}
              </div>

              {/* One-time notice when the auto-disambiguation renamed us. */}
                {session.autoAdjustedName && !dismissedNameNotice && (
                  <div role="status" className="st-band w-full sm:max-w-[340px] flex items-start gap-2 text-[12px] leading-snug">
                    <Info className="w-3.5 h-3.5 text-apple-ink dark:text-white shrink-0 mt-px" />
                    <span className="flex-1">
                      {(() => { const parts = t('pair.autoRename', { name: '\u0000' }).split('\u0000'); return (<>{parts[0]}<span className="font-medium text-apple-ink dark:text-white">{session.autoAdjustedName}</span>{parts[1]}</>); })()}
                    </span>
                    <button onClick={() => setDismissedNameNotice(true)} aria-label={t('pair.dismiss')} className="shrink-0 min-w-[44px] min-h-[44px] -m-[12px] flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors">
                      <AlloSymbol name="close" size={12} />
                    </button>
                  </div>
                )}

              {/* Who is here — the rail answers "who else is in this room"
                  before it offers any action: tiles for each seated device,
                  each with its own link state. */}
              <PresenceDock
                className="mb-4 px-1"
                title={otherTiles.map(peer => peer.label).join(' · ')}
                subtitle={roomHeaderLabel}
                entries={otherTiles}
              />

              {/* Room controls — one grouped card, the rail's only action
                  surface. Stay Connected and Copy join link are equal-weight
                  room settings; Disconnect is the single destructive action,
                  separated at the bottom so it can't be tapped by accident.
                  The connection-type pill died in this pass: the room header
                  already shows live link state, and the rail doesn't need a
                  second voice saying it. */}
              <div className="st-card overflow-hidden">
                <StayConnectedToggle compact className="rounded-none" />
                <div className="h-px bg-apple-divider/50 dark:bg-white/[0.07]" aria-hidden />
                {/* Same row template as the Stay Connected setting above it:
                    px-1, a 36 px leading slot, gap-3. The link glyph moved
                    from the far right into that slot — it was the only row in
                    the card whose label started 36 px left of its neighbour's,
                    and a settings card is a column or it is noise. */}
                <button
                  type="button"
                  onClick={copyLink}
                  className="w-full flex items-center gap-3 px-1 py-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors text-left"
                >
                  <span className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center bg-black/[0.055] text-apple-ink-muted dark:bg-white/[0.07] dark:text-white/65">
                    <Link2 className="w-4 h-4" />
                  </span>
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="text-[13px] font-semibold text-apple-ink dark:text-white">{copiedLink ? t('conn.inviteCopied') : t('conn.invite')}</span>
                  </span>
                </button>
                <div className="h-px bg-apple-divider/50 dark:bg-white/[0.07]" aria-hidden />
                {/* The trust sentence, in plain language, where the desktop
                    room can actually read it: the embedded room has no
                    details sheet, so the rail carries the same words the
                    sheet carries on mobile. Same row template as the actions
                    above, but quiet — information, not a control. */}
                <div className="w-full flex items-center gap-3 px-1 py-3" data-testid="rail-trust-note">
                  <span className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center bg-black/[0.055] text-apple-ink-muted dark:bg-white/[0.07] dark:text-white/65">
                    <ShieldCheck className="w-4 h-4" aria-hidden />
                  </span>
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65 leading-snug">{t('details.encryptedNote')}</span>
                  </span>
                </div>
              </div>
              {/* A quiet action; the confirmation sheet protects the room. */}
              <button type="button" onClick={() => setConfirmDisconnect(true)} data-testid="end-session" className="press mt-3 min-h-11 px-3 text-[13px] text-apple-ink-muted hover:text-status-danger dark:text-white/60">{t('common.disconnect')}</button>
            </m.div>
          )}
          {/* ── CONNECTED: the payoff beat — the handshake the user just
              watched completes, visibly, before the room takes over. Same
              scene, same tiles: the relationship finishes, THEN the
              workspace arrives. Reduced-motion users skip the wait (the
              beat is a reveal, not information). */}
          {panelMode === 'connected' && celebrateConnected && (
            <m.div
              key="connected-celebrate"
              data-testid="connected-celebration"
              initial={{ opacity: 1 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="max-w-md mx-auto text-center"
            >
              <div className="flex flex-col items-center py-6">
                <ConnectHandshake route={connectRoute}
                  phase="connected"
                  localIcon={isMobileDevice ? 'phone' : 'monitor'}
                  partnerName={session.partnerName}
                />
              </div>
            </m.div>
          )}
    </AnimatePresence>
    </div>
  );

  /* The compact footer for APP surfaces (desktop room left panel, pairing,
      mobile single-screen): one quiet line — brand · links · X. The grouped
      landing footer would eat a third of the room rail and read as marketing
      inside a tool; app surfaces keep the one-band footer. */
  const compactFooterNode = (
    <footer className="shrink-0 border-t border-apple-divider/60 px-5 pt-3 pb-[max(env(safe-area-inset-bottom),16px)] dark:border-white/[0.06] sm:px-6 sm:pb-3 lg:px-8">
      {/* Two tidy rows on a phone (brand + X, then the links) instead of one
          row that wrapped mid-list and left the X stranded on its own line.
          From sm up it collapses back to the single quiet band. */}
      <div className="mx-auto flex w-full max-w-[1200px] items-center justify-between gap-x-5 gap-y-0.5 flex-wrap">
        <BrandLockup compact className="select-none order-1" />
        <XProfileLink testId="footer-x-app" className="order-2 sm:order-3" />
        <nav className="order-3 sm:order-2 w-full sm:w-auto sm:ml-auto flex items-center justify-between sm:justify-start gap-4 sm:gap-7 pt-0.5 text-[13px] font-medium text-apple-ink-muted dark:text-white/65">
          <a href="/docs" className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] hover:text-apple-ink dark:hover:text-white transition-colors">{t('nav.docs')}</a>
          <a href="/about" className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] hover:text-apple-ink dark:hover:text-white transition-colors">{t('nav.about')}</a>
          <a href="/privacy" className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] hover:text-apple-ink dark:hover:text-white transition-colors">{t('nav.privacy')}</a>
          <a href="/terms" className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] hover:text-apple-ink dark:hover:text-white transition-colors">{t('nav.terms')}</a>
          <a href="/guides" className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] hover:text-apple-ink dark:hover:text-white transition-colors">{t('nav.guides')}</a>
        </nav>
      </div>
    </footer>
  );

  /* Drop-to-send veil — shared by the two-pane left pane and the single-
      screen landing; the pane answers the drag immediately, so the user
      knows releasing HERE is the action. pointer-events-none keeps
      dragleave/drop flowing to the surface beneath. */
  const homeDropVeil = (
    <AnimatePresence>
      {homeDrop && panelMode === 'idle' && (
        <m.div
          key="home-drop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          aria-hidden
          className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none bg-apple-canvas/95 dark:bg-night-900/95"
        >
          <div className="flex flex-col items-center gap-3 px-10 py-8 rounded-[24px] border-2 border-dashed border-ember/50 dark:border-azure-400/50">
            <p className="text-[17px] font-normal text-apple-ink dark:text-white">{t('drop.send')}</p>
          </div>
        </m.div>
      )}
    </AnimatePresence>
  );

  const leftPanel = (
    <div
      // Drop-to-send lives on the whole idle home pane: release anywhere.
      onDragEnter={panelMode === 'idle' ? onHomeDragEnter : undefined}
      onDragOver={panelMode === 'idle' ? onHomeDragOver : undefined}
      onDragLeave={panelMode === 'idle' ? onHomeDragLeave : undefined}
      onDrop={panelMode === 'idle' ? onHomeDrop : undefined}
      className="relative isolate flex flex-col h-full overflow-hidden bg-apple-canvas dark:bg-night-900"
    >
      {ambientGlow}
      {/* Soft top ambience — a wide, low-alpha ember/violet breath that keeps
          the canvas from reading as flat, in both themes. Decorative. */}
      {/* Drop-to-send veil — the pane answers the drag immediately, so the
          user knows releasing HERE is the action. pointer-events-none keeps
          dragleave/drop flowing to the pane beneath. */}
      {homeDropVeil}
      {!isTaskScreen && headerNode}
      {taskChrome}
      {/* Hero area — the H1 lives INSIDE the hero column (restored): one
          source of truth for the headline on desktop and mobile, sitting in
          the same max-w-md column as the subtitle and actions. */}
      <div
        id="main-content"
        tabIndex={-1}
        className={`flex-1 flex flex-col px-6 lg:px-8 pb-6 min-h-0 overflow-y-auto overscroll-contain room-scroll focus:outline-none ${isTaskScreen ? 'pt-[58px]' : 'pt-5 sm:pt-7 lg:pt-10'}`}
      >
        {/* Room tools align with the thread instead of floating mid-pane. */}
        {(session.roomId || hasMultiple) && <RoomRail className="mx-auto mb-5 w-full max-w-md 2xl:max-w-lg" />}
        <div className={panelMode === 'connected' ? "w-full" : isTaskScreen ? "w-full flex-1 flex flex-col min-h-0" : "w-full"}>
          {/* Hierarchy pushes (§18): Send/Receive slide in over Home; the
              room entry crossfades because it is a mode, not a level. */}
          <ScreenStack screen={panelMode} mode={panelMode === 'connected' ? 'mode' : 'push'}>
            {heroContent}
          </ScreenStack>
        </div>
      </div>
      {panelMode === 'idle' && compactFooterNode}
    </div>
  );

  /* ---------------------------------------------------------------- */
  /*  RIGHT PANEL — the room (desktop only; mobile mounts ChatView)    */
  /* ---------------------------------------------------------------- */
  const roomPanel = (
    <div
      className="relative flex flex-col h-full min-h-0 overflow-hidden bg-apple-canvas dark:bg-night-950"
      data-testid="room-panel"
    >
      {/* Room header — the pair IS the identity, so the header leads with
          the two real devices (this ⇄ partner + live-status dot) instead of
          a generic wordmark, and the brand stays present at the right
          weight. Disconnect gets a calm two-press confirm, never a modal. */}
      <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-3 border-b border-black/[0.06] dark:border-white/[0.08] bg-apple-canvas dark:bg-night-950 z-10">
        <div className="flex items-center gap-2.5 min-w-0">
          {panelMode === 'connected' ? (
            <>
              <span className="flex items-center justify-center w-7 h-7 rounded-[8px] bg-interaction border border-apple-divider text-apple-ink shrink-0" aria-hidden>
                <ThisDeviceIcon className="w-4 h-4" />
              </span>
              <span className="text-[13px] font-medium text-apple-ink dark:text-white truncate max-w-[110px]">{session.deviceName}</span>
              <ArrowRightLeft className="w-3.5 h-3.5 shrink-0 text-apple-ink-muted dark:text-white/65" />
              <span className={cn(
                "relative flex items-center justify-center w-7 h-7 rounded-[8px] shrink-0 transition-colors",
                roomHeaderState === 'offline-terminal'
                  ? "bg-status-warning/10 border border-status-warning/25 text-status-warning"
                  : roomHeaderState === 'live'
                    ? "bg-status-success/10 border border-status-success/20 text-status-success"
                    : "bg-black/[0.05] dark:bg-white/[0.06] border border-apple-divider/40 dark:border-white/[0.08] text-apple-ink-muted dark:text-white/65"
              )}>
                {(roomHeaderState === 'connecting' || roomHeaderState === 'reconnecting') && <span aria-hidden className="absolute inset-0 rounded-[8px] bg-focus/15 st-halo-ring" />}
                {roomHeaderState === 'live' && <span aria-hidden className="absolute inset-0 rounded-[8px] bg-status-success/20 st-halo-ring" />}
                <PartnerDeviceIcon className="relative w-4 h-4" />
              </span>
              <span className="hidden md:flex flex-col leading-tight min-w-0">
                {/* Room-aware header (F13): a 3+ device room leads with the
                    device COUNT — never "Connected to Windows PC" for a whole
                    room. The two-device room keeps the partner's name. */}
                <span data-testid={showRoomCount ? 'room-device-count' : undefined} className="text-[12px] font-medium text-apple-ink dark:text-white truncate max-w-[200px]">
                  {showRoomCount
                    ? connectedLabel
                    : (peerRows[0]?.name || session.partnerName || t('chat.pairedDevice'))}
                </span>
                <span key="conn-word" title={roomHeaderLabel} className={cn("inline-block w-[14ch] truncate text-[12px] font-medium", roomConnectionTextClass[roomHeaderState])}>
                  {roomHeaderLabel}
                </span>
              </span>
              <span className="md:hidden w-1.5 h-1.5 rounded-full shrink-0 ml-0.5" aria-hidden>
                <span className={cn("block w-1.5 h-1.5 rounded-full", roomConnectionDotClass[roomHeaderState])} />
              </span>
              <StayBadge />
            </>
          ) : (
            <>
              <ShareTextsLogo size={16} />
              {/* Label follows the pane's actual job: the three-step guide
                  while idle, "Room" once a session exists (pairing, connect,
                  live). One header, no mixed messages. */}
              <span className="text-[13px] font-medium text-apple-ink dark:text-white">{panelMode === 'idle' ? t('room.idleTitle') : t('room.title')}</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* Leave control only exists when there is a session to leave —
              a permanently-disabled hang-up on the idle pane is noise. */}
          {panelMode === 'connected' && (
            <>
              {/* Settings — same overlay as the mobile room header. The brand
                  glyph that used to sit here repeated the left header's
                  lockup one pane over; the disconnect that sat next to it
                  ALSO existed in the left rail. One screen, one authoritative
                  place for each: brand lives left, disconnect lives in the
                  rail's grouped card (with its confirm), settings here. */}
              <button
                type="button"
                data-testid="open-settings"
                onClick={() => setShowSettings(true)}
                aria-label={t('settings.title')}
                title={t('settings.title')}
                className="flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity] duration-150 active:scale-[0.97] text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
              >
                <SettingsIcon className="w-[18px] h-[18px]" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Room content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {panelMode === 'connected' && !celebrateConnected ? (
          <Suspense fallback={<SkeletonScreen variant="room" />}>
            {/* Definite-height flex wrapper: keeps ChatView's h-full resolved on
                the desktop two-pane layout (Suspense itself is not a flex item). */}
            <div className="flex-1 min-h-0 flex flex-col">
              <MotionSurface
                key="room-connected"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.micro / 1000 } }}
                className="h-full flex flex-col min-h-0"
              >
                <ChatView panelMode="embedded" intakeError={createError?.text} />
              </MotionSurface>
            </div>
          </Suspense>
        ) : (
          <AnimatePresence mode="wait">
            <m.div
              key={panelMode}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: EASE }}
              className="h-full flex flex-col items-center justify-center text-center px-8 flex-1"
            >
              {/* Connecting shows the same handshake scene as the left half —
                  one story on both panes. */}
              {panelMode === 'connecting' ? (
                <div className="mb-4">
                  <ConnectHandshake route={connectRoute} phase="connecting" localIcon={isMobileDevice ? 'phone' : 'monitor'} />
                </div>
              ) : panelMode === 'idle' ? (
                /* Desktop idle: the three steps AND the product scene form
                   ONE centered group — center the combined block, never the
                   steps alone, so nothing ever clips at the fold. On short
                   viewports the scene steps aside and the steps keep center. */
                <div className="w-full max-w-[640px] mx-auto flex flex-col items-center justify-center gap-7 py-6">
                  {/* The three steps — numbered, quiet. Left-aligned text so
                      the rows read like a list, not a poem. */}
                  <div className="w-full max-w-[420px] space-y-3.5">
                    {[t('room.step.1'), t('room.step.2'), t('room.step.3')].map((step, i) => (
                      <div key={i} className="flex items-center gap-3">
                        <span className="shrink-0 w-7 h-7 rounded-full bg-interaction text-apple-ink dark:text-white text-[13px] font-medium flex items-center justify-center">{i + 1}</span>
                        <span className="text-[16px] font-medium text-apple-ink/80 dark:text-white/65 leading-snug">{step}</span>
                      </div>
                    ))}
                  </div>
                  {/* The product itself, beneath the steps in the same
                      centered group. Hidden on short viewports so the group
                      never overflows. */}
                  <div className="w-full max-w-[520px] hidden [@media(min-height:700px)]:block">
                    <HeroTransferScene />
                  </div>
                </div>
              ) : (
                /* sending / receiving: the DESIGNED waiting state. Not a bare
                   sentence floating in a void — the same handshake scene the
                   connect moment uses (one visual story), a truthful status
                   line, and a preview of what lands here the moment the peer
                   arrives (anticipate the next need; empty states carry an
                   action, never dead space). */
                <div className="w-full max-w-[420px] flex flex-col items-center">
                  {/* The pair glyphs live on the SENDING side's pairing panel
                      (code + instructions) — repeating the same illustration
                      here, 600px away, padded the pane and diluted both. The
                      joiner has no pairing panel, so THEIR waiting state keeps
                      the searching handshake. One illustration per state,
                      never two. */}
                  {panelMode === 'receiving' && (
                    <div className="mb-5">
                      <ConnectHandshake route={connectRoute}
                        phase="searching"
                        localIcon={isMobileDevice ? 'phone' : 'monitor'}
                        quiet
                      />
                    </div>
                  )}
                  <p className="text-[16px] font-normal text-apple-ink dark:text-white mb-1.5">
                    {panelMode === 'sending' && (isCreating && !session.secret ? t('create.creating') : t('room.created'))}
                    {panelMode === 'receiving' && t('room.waiting')}
                  </p>
                  <p className="text-[13px] text-apple-ink-muted dark:text-white/65 max-w-[300px] leading-relaxed mb-7">
                    {panelMode === 'sending' && (isCreating && !session.secret ? t('room.setup') : t('room.sendHint'))}
                    {panelMode === 'receiving' && t('room.receiveHint')}
                  </p>
                  {/* The three steps, spelled out while the other device
                      is still being found — the guidance a first-timer needs
                      is exactly the thing the waiting screen has time to
                      say. Numbered, quiet, one line each. */}
                  <ol className="w-full max-w-[340px] mb-6 flex flex-col gap-3 text-left">
                    {[t('room.step.1'), t('room.step.2'), t('room.step.3')].map((step, i) => (
                      <li key={i} className="flex items-start gap-3">
                        <span className="shrink-0 w-6 h-6 rounded-full bg-interaction text-apple-ink dark:text-white text-[12px] font-medium flex items-center justify-center mt-px">{i + 1}</span>
                        <span className="text-[13px] font-medium text-apple-ink/80 dark:text-white/70 leading-snug">{step}</span>
                      </li>
                    ))}
                  </ol>
                  {/* The waiting stage. The old version was a DASHED box
                      full of grey bars — a wireframe left in the product,
                      floating in an empty pane. This is a real surface of
                      the app's own grammar: a recessed shelf that names the
                      three things that land here, and says what this pane is
                      for. */}
                  <div className="st-tile w-full p-4 sm:p-5">
                    <span className="st-eyebrow">{t('room.previewTitle')}</span>
                    <div className="mt-3.5 grid grid-cols-3 gap-2.5" aria-hidden>
                      <span className="st-glyph st-glyph-ember aspect-[4/3] flex-col gap-1.5">
                        <ImageIcon className="w-4.5 h-4.5" />
                        <span className="text-[12px] font-medium leading-none">{t('attach.photos')}</span>
                      </span>
                      <span className="st-glyph aspect-[4/3] flex-col gap-1.5">
                        <FileIcon className="w-4.5 h-4.5" />
                        <span className="text-[12px] font-medium leading-none">{t('attach.files')}</span>
                      </span>
                      <span className="st-glyph aspect-[4/3] flex-col gap-1.5">
                        <Link2 className="w-4.5 h-4.5" />
                        <span className="text-[12px] font-medium leading-none">{t('composer.teach.paste')}</span>
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </m.div>
          </AnimatePresence>
        )}
      </div>
    </div>
  );

  /* ---------------------------------------------------------------- */
  /*  LANDING — ONE screen (desktop idle only): words left, product right.
      The old split-pane landing (brand half + how-it-works half) read as
      two app screens side by side; a landing is one object — header, hero
      row, footer — that happens to be interactive. */
  /* ---------------------------------------------------------------- */
  const landingNode = (
    <div
      onDragEnter={onHomeDragEnter}
      onDragOver={onHomeDragOver}
      onDragLeave={onHomeDragLeave}
      onDrop={onHomeDrop}
      className="relative isolate flex flex-col min-h-full bg-apple-canvas dark:bg-night-900 st-landing"
    >
      {/* No page wash and no dot field. Both were decoration behind a product
          that already has a film; the paper canvas is the background. */}
      {homeDropVeil}
      {headerNode}
      <main
        id="main-content"
        tabIndex={-1}
        className="relative z-10 flex flex-col"
      >
        {hasMultiple && <RoomRail className="mx-auto w-full max-w-md px-6 py-4" />}
        {/* min-h-full (not h-full): the hero fills the first screen and the
            footer lives at the END of this scroll — below the fold, revealed
            by scrolling, never pinned over the hero (design owner: the footer
            must not be always visible). shrink-0 is LOAD-BEARING: without it
            this container flex-shrinks toward min-h-full when the hero copy
            is taller than the viewport, and the squeezed hero rows overflow
            ONTO the footer band — the footer then intercepts their clicks
            (caught by verify-autoconnect-trusted at 1100×800). */}
        <div className="mx-auto flex min-h-[100dvh] w-full max-w-[1200px] shrink-0 flex-col px-6 lg:px-8 2xl:px-12">
          <div className="landing-hero-grid">
            {/* The heading, actions and full-width film share one column.
                Keep the same source order as the phone, not a CSS reorder. */}
            <div className="w-full min-w-0">{idleHeroNode}</div>
          </div>
          {showLandingBelowFold && (
            <Suspense fallback={null}>
              <LandingBelowFold
                onCreate={handleIntentCreate}
                onJoin={handleIntentJoin}
                busy={isCreating || isJoining}
                onOpenNearby={() => { setCmdOpen(false); setSpaceSheet(null); setNearbySheet(true); }}
              />
            </Suspense>
          )}
          {/* No repeat CTA down here. The hero already owns Send / Receive,
              and a second pair at the foot of the page made the same two
              decisions twice — the thing people kept asking was which one
              was "the" button. */}
        </div>
        {showLandingBelowFold && (
          <Suspense fallback={null}>
            <LandingBelowFoldFooter />
          </Suspense>
        )}
      </main>
    </div>
  );

  /* ---------------------------------------------------------------- */
  /*  RENDER                                                          */
  /* ---------------------------------------------------------------- */
  return (
    <div
      data-install-idle={panelMode === 'idle' && !homeDrop ? 'true' : 'false'}
      className={cn(
        'bg-apple-canvas dark:bg-night-900',
        // ONE frame for every mode. The shell is always exactly the viewport
        // and the screen inside it owns the scroll. It used to be a document
        // on the landing and a fixed app shell everywhere else, so the first
        // Send collapsed the page from ~4200px to the viewport in a single
        // frame — the window scrolled, every block re-measured, and the new
        // screen "tried to fit" the space the old one left behind. Keeping
        // the frame constant means a screen change never reflows the page.
        'h-dvh lg:h-dvh overflow-hidden',
      )}
    >
      {/* ONE layer at a time. Every sheet in this view used to own its own
          boolean, so the command palette could open on top of the Nearby
          sheet (two live dialogs, two Escape handlers, an ambiguous tab
          order). Opening any of them now closes the others. */}
      {commandBarMounted && (
      <Suspense fallback={null}>
        <CommandBar
          open={cmdOpen}
          onOpenChange={(open) => {
            if (open) openCommandBar();
            else setCmdOpen(false);
          }}
          onSpace={(which) => { spaceReturnFocusRef.current = visibleActiveElement() ?? visibleByTestId('home-space'); setCmdOpen(false); setNearbySheet(false); setSpaceSheet(which); }}
          onEditDeviceName={() => { setCmdOpen(false); setSettingsEditName(true); setShowSettings(true); }}
          onSaved={() => { setCmdOpen(false); setSpaceSheet(null); setNearbySheet(false); setHopSheet(false); openSaved(); }}
          onDevices={() => { setCmdOpen(false); setSpaceSheet(null); setNearbySheet(false); openHop(); }}
          onNearby={() => { setCmdOpen(false); setSpaceSheet(null); setHopSheet(false); setNearbySheet(true); }}
          composerAvailable={panelMode === 'connected' && !celebrateConnected}
        />
      </Suspense>
      )}
      {/* Only the ACTIVE layout is mounted — the other branch stays unmounted
          so components (ChatView, composer, pairing input) exist exactly once
          in the DOM instead of twice with one hidden copy. */}
      {isDesktopLayout ? (
        panelMode === 'idle' ? (
          /* Idle: ONE landing screen (see landingNode), scrolling inside the
             shell instead of scrolling the window. */
          /* scrollbar-gutter:stable — the landing gets taller as the demo's
             story plays out, and the moment it crossed the fold the scrollbar
             appeared and narrowed the content by 15px: every device frame
             (aspect-ratio boxes) resized and the whole hero jumped. The
             gutter is reserved from the first frame instead. */
          <div ref={shellScrollRef} className="h-full overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            {landingNode}
          </div>
        ) : (
          /* Active: two panes. Balanced 50/50 at 1024–1279; from 1280 the
              room gets the wider share (≈44/56) so the active pane never feels
              like an afterthought next to an airy brand half. */
          /* Task screens (§18): ONE centred column of 480px. The room panel
             belongs to the room; an empty half beside a code is exactly the
             duplicate layout P3 removed. */
          isTaskScreen ? (
            <div className="h-full overflow-y-auto overscroll-contain room-scroll">{leftPanel}</div>
          ) : (
            <div className="flex h-full">
              <div className="w-1/2 xl:w-[44%] h-full overflow-y-auto border-r border-black/[0.06] dark:border-white/[0.06]">{leftPanel}</div>
              <div className="flex-1 h-full min-w-0">{roomPanel}</div>
            </div>
          )
        )
      ) : (
        /* Mobile: exactly ONE section on screen at a time.
            · Idle / pairing: header + hero (centered) + footer.
            · Connected: the transfer room takes over the entire screen — a
              full-bleed ChatView with its own device bar and composer. No
              stacked summary card above the chat, no second scroll surface. */
        panelMode === 'connected' && celebrateConnected ? (
          <div data-testid="connected-moment" role="status" className="flex h-full items-center justify-center px-6">
            <ConnectHandshake phase="connected" localIcon={isMobileDevice ? 'phone' : 'monitor'} partnerName={session.partnerName} />
          </div>
        ) : panelMode === 'connected' ? (
          <Suspense fallback={<SkeletonScreen variant="room" />}>
            <MotionSurface
              key="room-fullscreen"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.micro / 1000 } }}
              className="h-full"
            >
              <ChatView panelMode="standalone" intakeError={createError?.text} />
            </MotionSurface>
          </Suspense>
        ) : (
          <div ref={shellScrollRef} className="h-full overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="flex flex-col min-h-full">
              <div className="relative isolate flex flex-1 flex-col bg-apple-canvas dark:bg-night-900 st-landing">
                {ambientGlow}
                {!isTaskScreen && headerNode}
                {taskChrome}
                {/* TOP-ANCHORED like the desktop pane: justify-center with
                    overflowing content pushes the heading into dead space
                    above (and clips it) — start-anchoring keeps the title
                    right under the header on every phone height. */}
                <div
                  id="main-content"
                  tabIndex={-1}
                  className={`flex-1 flex flex-col justify-start px-5 sm:px-6 pb-8 min-h-0 ${isTaskScreen ? 'pt-[58px]' : 'pt-5 sm:pt-8'}`}
                >
                  {hasMultiple && <RoomRail className="mb-5" />}
                  <ScreenStack screen={panelMode} mode={panelMode === 'connected' ? 'mode' : 'push'}>
                    {heroContent}
                  </ScreenStack>
                  {panelMode === 'idle' && (
                    <div className="w-full">
                      {showLandingBelowFold && (
                        <Suspense fallback={null}>
                          <LandingBelowFold
                            onCreate={handleIntentCreate}
                            onJoin={handleIntentJoin}
                            busy={isCreating || isJoining}
                            onOpenNearby={() => { setCmdOpen(false); setSpaceSheet(null); setNearbySheet(true); }}
                          />
                        </Suspense>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {panelMode === 'idle' && showLandingBelowFold && (
                <Suspense fallback={null}>
                  <LandingBelowFoldFooter />
                </Suspense>
              )}
            </div>
          </div>
        )
      )}
      {/* QR scan overlay (for receiving) */}
      <AnimatePresence>
        {showQRScan && (
          <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[60] bg-black/50 dark:bg-black/70 flex items-center justify-center p-4" onClick={() => setShowQRScan(false)}>
            <m.div ref={qrScanTrapRef} initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: 'spring', bounce: 0, duration: 0.35 }} onClick={e => e.stopPropagation()} className="w-full max-w-[360px] bg-white dark:bg-surface-dark rounded-[24px] p-6 shadow-2xl relative" role="dialog" aria-modal="true" aria-label={t('receive.scan')}>
              <button onClick={() => setShowQRScan(false)} className="absolute top-3 right-3 min-w-[44px] min-h-[44px] rounded-full bg-apple-parchment dark:bg-white/5 flex items-center justify-center text-apple-ink-muted hover:text-apple-ink dark:hover:text-white transition-colors z-10" aria-label={t('common.close')}><AlloSymbol name="close" size={16} /></button>
              <kbd aria-hidden="true" className="hidden sm:inline absolute top-5 right-16 px-1.5 py-0.5 rounded-[8px] border border-apple-divider dark:border-white/10 bg-white/60 dark:bg-white/5 text-[12px] font-medium text-apple-ink-muted dark:text-white/65">Esc</kbd>
              <h3 className="text-[16px] font-medium text-apple-ink dark:text-white mb-2">{t('qr.scan.title')}</h3>
              <p className="text-[13px] text-apple-ink-muted dark:text-white/65 mb-4">{t('qr.scan.body')}</p>
              {/* Skeleton, not a text spinner: the lazy camera chunk loads in
                  under a circle-slash frame on warm caches, but on cold ones
                  the shell holds the scanner's exact place — same height, same
                  radius, one quiet shimmer — instead of a sentence where the
                  viewfinder is about to appear. */}
              <Suspense
                fallback={
                  <div className="w-full h-[280px] rounded-[16px] bg-apple-parchment dark:bg-white/5 overflow-hidden relative" aria-hidden>
                    <Bar className="absolute inset-0 rounded-none bg-apple-ink/[0.05] dark:bg-white/[0.05]" />
                  </div>
                }
              >
                <QRScanner onScan={handleQRScan} onErrorFallback={returnToCode} />
              </Suspense>
              {/* A real recovery action, with the same touch target as Scan. */}
              <button
                onClick={returnToCode}
                className="mt-4 min-h-[44px] px-3 rounded-full text-[13px] font-medium text-apple-ink dark:text-white bg-black/[0.045] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] transition-colors"
              >
                {t('qr.scan.typeCode')}
              </button>
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
      {/* QR display overlay (for sending) */}
      <AnimatePresence>
        {showQROverlay && session.roomId && (
          <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[60] bg-black/50 dark:bg-black/70 flex items-center justify-center p-6" onClick={() => setShowQROverlay(false)}>
            <m.div ref={qrDisplayTrapRef} initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: 'spring', bounce: 0, duration: 0.35 }} onClick={e => e.stopPropagation()} className="w-full max-w-[340px] bg-apple-canvas dark:bg-surface-dark rounded-[24px] p-6 pt-14 shadow-2xl text-center relative border border-apple-divider/50 dark:border-white/[0.08]" role="dialog" aria-modal="true" aria-label={t('qr.display.title')}>
              {/* pt-14 reserves the top strip for the absolutely-positioned
                  close/Esc controls — instruction text can never run under
                  them again. */}
              <button onClick={() => setShowQROverlay(false)} className="absolute top-3 right-3 min-w-[44px] min-h-[44px] rounded-full bg-apple-parchment dark:bg-white/5 flex items-center justify-center text-apple-ink-muted hover:text-apple-ink dark:hover:text-white transition-colors" aria-label={t('common.close')}><AlloSymbol name="close" size={16} /></button>
              <kbd aria-hidden="true" className="hidden sm:inline absolute top-5 right-16 px-1.5 py-0.5 rounded-[8px] border border-apple-divider dark:border-white/10 bg-white/60 dark:bg-white/5 text-[12px] font-medium text-apple-ink-muted dark:text-white/65">Esc</kbd>
              <p className="text-[16px] font-normal text-apple-ink dark:text-white mb-2">{t('qr.display.title')}</p>
              <p className="text-[13px] text-apple-ink-muted dark:text-white/60 mb-4 leading-relaxed">
                {(() => { const parts = t('qr.display.body', { receive: '\u0000' }).split('\u0000'); return (<>{parts[0]}<strong className="text-apple-ink dark:text-white">{t('qr.display.receive')}</strong>{parts[1]}</>); })()}
              </p>
              <div className="w-fit mx-auto mb-5 rounded-[24px] relative shadow-[0_22px_46px_-26px_rgba(11,11,12,0.6)] ring-1 ring-black/[0.06] dark:ring-white/10">
                <QROverlayInner value={qrValue} label={t('qr.art.label')} />
              </div>
              {/* Copy + Share, side by side: the two things anyone actually
                  does with a displayed code. Copy is deliberately the quiet
                  one (it stays on this device); Share is the branded one
                  because it leaves. Close keeps the low-emphasis slot below,
                  so the row never becomes a three-way decision. */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => { void copyLink(); }}
                  data-testid="qr-copy"
                  className="flex-1 flex items-center justify-center gap-2 h-11 rounded-full bg-apple-parchment dark:bg-white/[0.07] text-[13px] font-medium text-apple-ink dark:text-white transition-colors active:scale-[0.97]"
                >
                  {copiedLink ? <AlloSymbol name="check" size={16} className="text-status-success" /> : <Copy className="w-4 h-4 text-apple-ink-muted dark:text-white/60" />}
                  {copiedLink ? t('action.copied') : t('action.copy')}
                </button>
                <Suspense fallback={<div className="flex-1 h-11" aria-hidden />}><ShareMenu
                  className="flex-1"
                  url={shareUrlRef.current}
                  code={qrCode || null}
                  variant="pill"
                  pillTone="brand"
                  triggerLabel={t('action.share')}
                  testId="qr-share"
                /></Suspense>
              </div>
              <button onClick={() => setShowQROverlay(false)} className="w-full mt-2 py-2.5 min-h-[44px] rounded-full text-[13px] font-medium text-apple-ink-muted dark:text-white/65 hover:text-apple-ink dark:hover:text-white transition-colors">{t('qr.close')}</button>
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
      {/* Settings — theme, language, saved items, stay connected, reconnection. */}
      {quickShareIncomingMounted && <Suspense fallback={null}><QuickShareIncoming /></Suspense>}
      {settingsMounted && (
      <Suspense fallback={null}>
      <SettingsOverlay
        open={showSettings}
        editDeviceName={settingsEditName}
        onClose={() => { setShowSettings(false); setSettingsEditName(false); }}
        onOpenSaved={() => { setSettingsEditName(false); openSaved(); }}
      />
      </Suspense>
      )}
      {hopMounted && (
        <Suspense fallback={null}>
          <HopSheet
            open={hopSheet}
            onClose={() => setHopSheet(false)}
            onBack={hopFromPicker ? () => { setHopSheet(false); setNearbySheet(true); } : undefined}
            incomingLink={hopLink}
            sharedText={hopShared}
            overRoom={hopOverRoom}
            onConsumed={() => { setHopLink(null); setHopShared(null); setHopOverRoom(false); }}
          />
        </Suspense>
      )}
      {/* The ONE Saved Items library — landing header and settings both open it. */}
      {savedMounted && (
      <Suspense fallback={null}>
        <SavedItemsOverlay open={showSaved} onClose={() => setShowSaved(false)} returnFocusTo={() => savedReturnFocusRef.current} />
      </Suspense>
      )}
      {/* More — the phone header's overflow (§18). A sheet on phones, and the
          same rows on a desktop popover-sized sheet; every destination the
          capsule can't hold without becoming a toolbar. */}
      <OverlaySheet open={showMore} onClose={() => setShowMore(false)} label={t('nav.more')} labelledBy="more-title" maxWidth={400} testId="more-sheet">
        {/* The sheet's close button floats at the top-right, over whatever the
            first row puts there. A top inset on a phone gives it its own band
            (desktop centres the dialog, where the button sits outside the list). */}
        <div className="flex flex-col sm:pt-0">
          {/* A named sheet, not an anonymous list. It used to start straight
              into rows under the floating ✕ (which is why an 8px top inset
              was added), so the sheet never said what it was. */}
          <div className="mb-1 flex items-center justify-between gap-3 pr-9">
            <h2 id="more-title" className="text-[20px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">{t('nav.more')}</h2>
          </div>
          {/* Mine → learn → legal, split by quiet hairlines instead of one
              undifferentiated stack of eight. The split needs no words, so
              it survives every one of the nine locales unchanged. */}
          <ListRow title={t('nav.saved')} leading={<Bookmark className="h-4 w-4" strokeWidth={1.6} aria-hidden />} onClick={() => { setShowMore(false); openSaved(moreTriggerRef.current); }} testId="more-saved" />
          <ListRow title={t('nav.search')} leading={<AlloSymbol name="search" size={16} />} onClick={openCommandBar} testId="more-search" />
          {/* aria-current marks where you already are, so the menu answers
              "which page is this?" without a visual badge. */}
          <ListRow title={t('nav.docs')} href="/docs" current={here === '/docs'} leading={<BookOpen className="h-4 w-4" strokeWidth={1.6} aria-hidden />} />
          <ListRow title={t('nav.guides')} href="/guides" current={here === '/guides'} leading={<Compass className="h-4 w-4" strokeWidth={1.6} aria-hidden />} />
          <ListRow title={t('nav.about')} href="/about" current={here === '/about'} leading={<Info className="h-4 w-4" strokeWidth={1.6} aria-hidden />} />
          <div aria-hidden className="my-1.5 h-px bg-apple-divider/70 dark:bg-white/[0.08]" />
          <ListRow title={t('nav.privacy')} href="/privacy" current={here === '/privacy'} leading={<ShieldCheck className="h-4 w-4" strokeWidth={1.6} aria-hidden />} />
          <ListRow title={t('nav.terms')} href="/terms" current={here === '/terms'} leading={<FileText className="h-4 w-4" strokeWidth={1.6} aria-hidden />} />
          {/* Language lives here on a phone (§18 header budget): the row keeps
              the same 52px rhythm as its neighbours and the menu opens into
              the sheet. Every row carries ONE leading glyph and one trailing
              affordance — this row used to show a leading icon AND the
              menu's own globe, so it read as a different kind of row. */}
          <div className="flex min-h-[52px] items-center gap-3 border-b border-apple-divider/70 px-1 py-1 dark:border-white/[0.08]" data-testid="more-language">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center text-apple-ink-muted dark:text-white/65">
              <Languages className="h-4 w-4" strokeWidth={1.6} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 text-[16px] font-medium text-apple-ink dark:text-white">{t('settings.language')}</span>
            <LanguageMenu align="right" inline />
          </div>
        </div>
      </OverlaySheet>
      {/* Nearby — keepMounted, because NearbyDevices IS the discovery engine:
          unmounting it when the list closes would stop presence, auto-connect
          and the AirDrop-style detect popup (which portals out on its own and
          keeps working while the sheet is shut). Closed = hidden, not gone. */}
      <OverlaySheet open={nearbySheet} onClose={closeNearbySheet} label={t('sharingPicker.title')} labelledBy="picker-title" maxWidth={660} testId="nearby-sheet" keepMounted>
        <Suspense fallback={null}>
          <NearbyDevices homeHost={nearbyHomeHost} suggestHost={nearbySuggestHost} expanded={nearbySheet} onOpen={openNearbySheet} onPairingStart={closeNearbySheet} onRecovery={openNearbySheet} onUseCode={() => { closeNearbySheet(); rememberSendSegment('code'); void handleSend(); }} onOpenQuickShare={() => { quickShareReturnFocusRef.current = visibleByTestId('home-nearby-quickshare'); setQuickShareOpen(true); }} pickerHeader={<>
            <h2 id="picker-title" className="mb-6 pr-9 text-[24px] font-medium leading-tight tracking-[-0.025em] text-apple-ink dark:text-white">{t('sharingPicker.title')}</h2>
            <LinkedDevicesPickerSection cache={hop} onOpen={() => { setNearbySheet(false); openHop(true); }} />
          </>} />
        </Suspense>
      </OverlaySheet>
      {/* Temporary Space chooser — the two verbs and the recents that used to
          live in the hero, one level down. */}
      <OverlaySheet open={spaceSheet === 'choose'} onClose={() => setSpaceSheet(null)} label={t('space.entryTitle')} labelledBy="space-sheet-title" maxWidth={420} testId="space-sheet" returnFocusTo={spaceReturnFocus}>
        <div className="flex flex-col">
          {/* Every sheet says what it is. This one used to start straight into
              two rows under a floating ✕, which read as a stray popover. */}
          <div className="mb-1 flex items-center justify-between gap-3 pr-9">
            <h2 id="space-sheet-title" className="text-[20px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">{t('space.entryTitle')}</h2>
          </div>
          <ListRow title={t('space.createCta')} subtitle={t('space.entryHint')} leading={<AlloSymbol name="plus" size={16} />} onClick={() => setSpaceSheet('create')} testId="space-sheet-create" />
          <ListRow title={t('space.joinTitle')} leading={<Link2 className="h-4 w-4" strokeWidth={1.6} aria-hidden />} onClick={() => setSpaceSheet('join')} testId="space-sheet-join" />
          {recent.map(r => (
            <ListRow
              key={r.spaceId}
              title={r.name}
              subtitle={t('space.closesIn', { time: remainingShortOf(r.expiresAt - nowTick, lang) })}
              leading={<Clock3 className="h-4 w-4" strokeWidth={1.6} aria-hidden />}
              onClick={() => { window.location.href = `/space/${r.spaceId}`; }}
            />
          ))}
        </div>
      </OverlaySheet>
      {quickShareMounted.current && (
      <Suspense fallback={null}>
        <OverlaySheet open={quickShareOpen} onClose={() => setQuickShareOpen(false)} label={t('quickshare.title')} labelledBy="quickshare-panel-title" maxWidth={420} testId="quickshare-panel" returnFocusTo={quickShareReturnFocus}>
          <div className="flex flex-col">
            <div className="mb-3 flex items-center justify-between gap-3 pr-9">
              <h2 id="quickshare-panel-title" className="text-[20px] font-medium tracking-[-0.01em] text-apple-ink dark:text-white">{t('quickshare.title')}</h2>
            </div>
            <QuickShareBridgeCard />
          </div>
        </OverlaySheet>
      </Suspense>
      )}
      {spaceFlowMounted && (
      <Suspense fallback={null}>
        <SpaceCreateSheet open={spaceSheet === 'create'} onClose={() => setSpaceSheet(null)} returnFocusTo={spaceReturnFocus} />
        <SpaceJoinSheet open={spaceSheet === 'join'} onClose={() => setSpaceSheet(null)} initialCode={initialSpaceCode} returnFocusTo={spaceReturnFocus} />
      </Suspense>
      )}
      {/* Apple-style bottom-sheet confirmation before really ending the session. */}
      <ConfirmSheet
        open={confirmDisconnect}
        title={t('common.disconnect')}
        body={session.messages.some(isActiveTransfer) ? t('end.activeBody') : t('end.body')}
        confirmLabel={t('common.disconnect')}
        cancelLabel={t('cancel')}
        onConfirm={() => { setConfirmDisconnect(false); handleDisconnect(); }}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Sub-components                                                    */
/* ------------------------------------------------------------------ */
function QROverlayInner({ value, label }: { value: string; label: string }) {
  return (
    <Suspense fallback={<div className="w-[236px] h-[236px]" aria-hidden />}>
      <QrArt value={value} size={236} label={label} />
    </Suspense>
  );
}
