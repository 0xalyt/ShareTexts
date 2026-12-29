import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { m, AnimatePresence } from 'motion/react';
import { MotionSurface } from './ui/MotionSurface';
import { useMotionPreference } from '../lib/useMotionPreference';
import { DUR, SPRING } from '../lib/motion/tokens';
// Gravity UI icons aliased onto the names this file already uses (the
// slashed wifi glyph is the one Gravity has no equivalent for).
import { Smartphone, Zap, Eye, EyeOff, Search, X, QrCode, Link as Link2 } from 'lucide-react';
import { Wifi } from 'lucide-react';
import { LogoTraceLoader } from './LogoTraceLoader';
import { useRoomRuntime } from '../lib/session/RoomRuntime';
import { nearbyPresence, type NearbyDevice, type IncomingInvitation } from '../lib/nearby';
import { ensureAutomaticVisibility, isPresenceHidden, isPresenceOptedOut, isPresenceVisible, setPresenceHidden, startVisibleFor } from '../lib/nearbyVisibility';
import { getRecentDevices, recordRecentDevice, forgetRecentDevice, lastSeenParts } from '../lib/pairing';
import { copyRoomDrafts, dropRoomDraftRecords } from '../lib/draftStore';
import { useI18n } from '../lib/i18n';
import { useSession } from '../lib/SessionContext';
import { NearbyDetectOverlay } from './NearbyDetectOverlay';
import { DevicePortrait } from './DevicePortrait';
import { nearbyDeviceTitle } from '../lib/nearbyDeviceDisplay';
import { prefetchPortraitImage } from '../lib/devicePortraitUrl';
import { NearbyDeviceCard } from './NearbyDeviceCard';
import { DeviceModelSelector } from './DeviceModelSelector';
import { resolvePeerDeviceKind, type DeviceKind } from '../lib/deviceProfile';
import { InlineDisclosure } from './ui/InlineDisclosure';
import { hapticTick } from '../lib/haptics';
import { StandardSwitch } from './StandardSwitch';
import { productEvent } from '../lib/telemetry';
import { cn } from '../lib/utils';

/* ONE ghost-pill recipe (usability audit #2): Code / QR / Link fallbacks
   share this exact style — hover, active,
   focus ring included — so secondary actions read as one family. */
const pillGhost = cn(
  'flex items-center gap-1.5 px-3.5 py-2 rounded-full',
  'bg-white dark:bg-white/[0.06] border border-apple-divider/60 dark:border-white/10',
  'hover:bg-apple-parchment dark:hover:bg-white/[0.08] text-apple-ink dark:text-white',
  'text-[13px] font-medium active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity]',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus'
);
/**
 * NearbyDevices — the landing-page discovery section.
 *
 * The section EXPLAINS ITSELF instead of leaving people wondering why a
 * device is missing (local-network discovery is genuinely unreliable —
 * guest networks, AP isolation, VPNs — so the honest states are):
 *
 *   SEARCHING  "Looking for nearby devices…" + the one fix that matters:
 *              "both devices have ShareTexts open".
 *   FOUND      tappable rows for live devices; trusted ones show ✓ and a
 *              one-tap Send button (auto-accept is pairwise on both sides).
 *   FALLBACK   after the search grace, "Can't see your device?" + the
 *              "Use another way" group — code, QR, and link, the methods
 *              that never depend on the local network.
 *
 * A "Recent devices" memory lists everyone this device has paired with;
 * connecting again re-invites them when they're nearby, and marks the
 * row "last seen" honestly when they're not.
 *
 * Hierarchy: Nearby is the PRIMARY path; code/QR/link live in one quiet
 * secondary group — a new user never has to weigh four equal mechanisms.
 *
 * Device names render as React text nodes only — never dangerouslySetInnerHTML.
 */

/**
 * Auto-connect — ON by default (owner decision 2026-12-19) and remembered per
 * device. New devices still ask for a human decision, always. Devices whose
 * public keys were paired before can reconnect with zero taps, but only after
 * fresh cryptographic proofs in both directions and only when the receiving
 * device also has Auto Connect ON. Rotating presence tokens, names and
 * recognition tags are never permission by themselves — so the default costs
 * no security: it only saves trusted devices the tap they already earned.
 */
const AUTO_KEY = 'sharetext.autoConnect.v1';
// A reload is a new visit: the leave stamp only silences zero-tap on this document.
let nearbyDocumentStarted = false;
export function isAutoConnectEnabled(): boolean {
  // Owner directive: auto-connect is ON unless the user explicitly switched it
  // off. Pairing still requires fresh cryptographic proofs in both directions,
  // and only devices whose keys were paired before can reconnect zero-tap —
  // the default changes the tap count, never the trust boundary.
  try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; }
}
export function setAutoConnectEnabled(v: boolean) {
  try { localStorage.setItem(AUTO_KEY, v ? '1' : '0'); } catch { /* private mode */ }
  window.dispatchEvent(new Event('sharetext:nearby-preferences'));
}

/** How long "Looking for nearby devices…" runs before the fallback shows.
 *  Short enough to never feel dead, long enough that a normal LAN answers. */
const SEARCH_GRACE_MS = 12_000;

type Phase =
  | { kind: 'idle' }                                     // nothing in flight
  | { kind: 'inviting'; device: NearbyDevice }           // invite sent, awaiting answer
  | { kind: 'connecting'; device: NearbyDevice }         // accepted — existing flow running
  | { kind: 'error'; text: string };

/** Local overlay target: the NearbyDevice plus the truth it announced. */
type OverlayTarget = NearbyDevice & { expiresAt?: number };

/** Remembered devices store a name, not a kind — the same honest heuristic
 *  the old glyph used picks phone vs desktop for the recents art. */
function kindFromName(name: string): DeviceKind {
  return resolvePeerDeviceKind('desktop', undefined, name);
}

/** A settings row with a switch — the compact shape the visibility and
 *  auto-connect controls share inside the helper panel. */
function ToggleRow({ icon, active, title, hint, onClick, ariaLabel, testId, rowTestId }: {
  icon: React.ReactNode; active: boolean; title: string; hint: string;
  onClick: () => void; ariaLabel: string; testId: string; rowTestId: string;
}) {
  return (
    <div
      data-testid={rowTestId}
      className="flex items-center gap-2.5 py-2 min-h-[44px]"
    >
      <span
        className={cn(
          'shrink-0 w-7 h-7 rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/35 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:ring-offset-surface-dark',
          active
            ? 'bg-interaction text-apple-ink dark:text-white'
            : 'bg-apple-divider/40 dark:bg-white/[0.06] text-apple-ink-muted dark:text-white/65'
        )}
        aria-hidden
      >
        {icon}
      </span>
      <span className="flex-1 flex flex-col min-w-0 leading-tight">
        <span className="text-[13px] font-medium text-apple-ink dark:text-white">{title}</span>
        <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65">{hint}</span>
      </span>
      {/* THE standard switch of this app — ThemeToggle's exact geometry
          (56×26 track, 34×22 thumb), one silhouette everywhere. */}
      <StandardSwitch
        checked={active}
        onChange={onClick}
        ariaLabel={ariaLabel}
        testId={testId}
      />
    </div>
  );
}

export function NearbyDevices({ homeHost, suggestHost, sendHost, receiving = false, expanded = true, onOpen, onStatus, onPairingStart, onUseCode, onRecovery, onOpenQuickShare, pickerHeader }: {
  homeHost?: HTMLElement | null;
  suggestHost?: HTMLElement | null;
  sendHost?: HTMLElement | null;
  receiving?: boolean;
  expanded?: boolean;
  onOpen?: () => void;
  onStatus?: (s: string | null) => void;
  onPairingStart?: () => void;
  onUseCode: () => void;
  onRecovery: () => void;
  onOpenQuickShare?: () => void;
  pickerHeader?: React.ReactNode;
}) {
  const { getSocket } = useRoomRuntime();
  const { t } = useI18n();
  const reduced = useMotionPreference();
  const quiet = reduced || (typeof document !== 'undefined' && document.documentElement.dataset.motionIntent !== 'pointer');
  const { session, roomConnection, isLandingPreview, createSession, joinWithLink, abandonSession } = useSession();
  const inRoom = !!session.roomId && !isLandingPreview;
  const idle = !inRoom;
  if (!nearbyDocumentStarted) {
    nearbyDocumentStarted = true;
    try { localStorage.removeItem('sharetext.lastDeliberateLeave'); } catch { /* private mode */ }
  }

  const [devices, setDevices] = useState<NearbyDevice[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [autoOn, setAutoOn] = useState<boolean>(() => isAutoConnectEnabled());
  /* --- the mutual-confirm detection overlay -------------------------------
     target: the device BOTH overlays are about (detected mode on the leader
     side, incoming mode on the receiving side). busy: the handshake is in
     flight — the overlay shows a spinner and swallows double taps. */
  const [overlayTarget, setOverlayTarget] = useState<OverlayTarget | null>(null);
  const overlayTargetRef = useRef(overlayTarget);
  overlayTargetRef.current = overlayTarget;
  const autoOnRef = useRef(autoOn);
  autoOnRef.current = autoOn;
  const inRoomRef = useRef(inRoom);
  inRoomRef.current = inRoom;
  const sessionRoomRef = useRef(session.roomId);
  sessionRoomRef.current = session.roomId;
  // Rendezvous stays open until a partner actually arrives: the waiting room
  // the send screen creates is still looking for its peer, so presence must
  // not withdraw when the room is created — only when the peer does. The
  // canonical room-connection projection owns this truth: 'idle' is roomless,
  // 'waiting-first-join' is exactly a room still looking for its first peer —
  // everything else means the rendezvous already happened (or ended).
  const rendezvousOpen = roomConnection.state === 'idle' || roomConnection.state === 'waiting-first-join';
  const rendezvousOpenRef = useRef(rendezvousOpen);
  rendezvousOpenRef.current = rendezvousOpen;
  const [overlayMode, setOverlayMode] = useState<'detected' | 'incoming'>('detected');
  const [overlayBusy, setOverlayBusy] = useState(false);
  /* A device that is simply VISIBLE, shown as a line in the page rather than
     a popup. Passive discovery must not take the screen: nothing has actually
     been asked of this person yet, they did not arrive here to decide anything
     about this device, and a modal on BOTH devices at the same instant (which
     is what the detected overlay did) interrupts two people at once for
     something either of them can ignore. A live request from the other side
     — an invitation — still gets the overlay, because that IS a decision. */
  const [suggest, setSuggest] = useState<NearbyDevice | null>(null);
  /* Where the strip is allowed to appear. The engine lives inside a
     keep-mounted sheet, so its own DOM position is off-screen when that sheet
     is shut — which is almost always. The landing page passes a live slot in
     the hero; the strip portals there instead of becoming a popup. A ref-owned
     slot (rather than a one-time id lookup) keeps working after the hero is
     unmounted by a room and then restored. */
  // Visibility stays on until the person turns Nearby off. That Off choice
  // is remembered and keeps this device hidden.
  const [presenceHidden, setPresenceHiddenState] = useState<boolean>(() => isPresenceHidden());
  const changeVisibility = useCallback(() => {
    const hidden = !isPresenceHidden();
    setPresenceHidden(hidden);
    setPresenceHiddenState(hidden);
  }, []);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const syncVisibility = () => { setPresenceHiddenState(isPresenceHidden()); };
    const syncPreferences = () => setAutoOn(isAutoConnectEnabled());
    const syncStorage = () => { syncPreferences(); syncVisibility(); };
    const syncOnline = () => setOnline(navigator.onLine);
    window.addEventListener('sharetext:nearby-visibility', syncVisibility);
    window.addEventListener('sharetext:nearby-preferences', syncPreferences);
    window.addEventListener('storage', syncStorage);
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    return () => {
      window.removeEventListener('sharetext:nearby-visibility', syncVisibility);
      window.removeEventListener('sharetext:nearby-preferences', syncPreferences);
      window.removeEventListener('storage', syncStorage);
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
    };
  }, []);

  /* Nearby stays on until the person turns it off. Opening ShareTexts is
     itself the discovery gesture unless this browser opted out. This must be
     a layout effect: the passive presence effect below attaches immediately
     afterwards, so the first attach already matches the switch. */
  const wasInRoomRef = useRef(inRoom);
  const wasReceivingRef = useRef(receiving);
  useLayoutEffect(() => {
    const returnedFromRoom = wasInRoomRef.current && idle;
    const leftReceiving = wasReceivingRef.current && !receiving;
    wasInRoomRef.current = inRoom;
    wasReceivingRef.current = receiving;
    if (leftReceiving && idle && phaseRef.current.kind === 'inviting') {
      nearbyPresence.cancelInvite(phaseRef.current.device.id);
    }
    // Returning from a room is how a rejected Nearby acceptance lands back
    // on the landing page. Clearing the error here hid Retry from the invitee.
    if (leftReceiving && idle && phaseRef.current.kind === 'error') {
      phaseRef.current = { kind: 'idle' };
      setPhase(phaseRef.current);
      setFailedDevice(null);
    }
    if (!rendezvousOpen) return;
    if (idle && !receiving && !returnedFromRoom) {
      if (ensureAutomaticVisibility()) {
        setPresenceHiddenState(false);
      }
      return;
    }
    // Entering Send, entering Receive, or returning from a room to Home are
    // explicit rendezvous moments — open visibility automatically unless the
    // person explicitly opted out. An already-open window is left untouched.
    if (!isPresenceOptedOut() && !isPresenceVisible()) {
      startVisibleFor();
      setPresenceHiddenState(false);
      window.dispatchEvent(new Event('sharetext:nearby-visibility'));
    }
  }, [idle, inRoom, receiving, rendezvousOpen]);
  // Recents memory: re-read whenever a pairing lands or another tab changes it.
  const [recents, setRecents] = useState(() => getRecentDevices());
  // The fallback ("Can't see your device?") appears only after the search
  // grace — presence answers within a couple of seconds on a normal LAN.
  const [searchExpired, setSearchExpired] = useState(false);
  // Which device a failed invite refers to — the failure card is about a
  // NAME ("Couldn't connect to iPhone"), never a bare "failed".
  const [failedDevice, setFailedDevice] = useState<NearbyDevice | null>(null);

  /* --- recents subscription -------------------------------------------- */
  useEffect(() => {
    const refresh = () => setRecents(getRecentDevices());
    window.addEventListener('sharetext:recents', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('sharetext:recents', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  /* --- presence lifecycle --------------------------------------------- */
  // Attach while rendezvous is open — roomless, OR waiting in a room that
  // has no partner yet. The send screen creates its room up front and then
  // waits; withdrawing presence at creation made that screen invisible to
  // nearby devices at the exact moment discovery matters most. Withdrawal
  // happens when the peer arrives, because then rendezvous is over.
  useEffect(() => {
    // Both transports speak presence now — the socket.io server has the
    // in-process pool and the Cloudflare worker has the Lobby DO.
    const socket = getSocket();
    if (rendezvousOpen) {
      nearbyPresence.attach(socket, session.deviceName);
    } else {
      nearbyPresence.stop(socket);
    }
    return () => nearbyPresence.stop(socket);
  }, [rendezvousOpen, session.deviceName, presenceHidden]);

  // Subscribe once; presence updates arrive over the existing socket.
  useEffect(() => nearbyPresence.subscribe((list, selfToken) => {
    setDevices(list.filter(d => d.id !== selfToken));
  }), []);

  useEffect(() => {
    for (const device of devices) {
      prefetchPortraitImage(device.kind, device.model, device.name);
    }
  }, [devices]);

  // The search grace belongs to an actual search. Time spent hidden or
  // offline must not consume it: when visibility starts, the person gets a
  // quiet grace first and the network fallback only after we genuinely wait.
  // The detection overlay pauses the grace so "Can't see your device?"
  // never fights it.
  useLayoutEffect(() => {
    if (presenceHidden || !online) setSearchExpired(false);
  }, [presenceHidden, online]);
  useEffect(() => {
    if (overlayTarget || presenceHidden || !online) return;
    const timer = setTimeout(() => setSearchExpired(true), SEARCH_GRACE_MS);
    return () => clearTimeout(timer);
  }, [overlayTarget, presenceHidden, online]);
  useEffect(() => {
    if (devices.length > 0) setSearchExpired(true);
  }, [devices.length]);

  /* --- tracker lift-up -------------------------------------------------- */
  // The engine stays mounted, but its discovery sheet must release the room
  // when acceptance hides this content — including a still-pending link join.
  useEffect(() => {
    // Inviting already owns the handshake. Leaving the landing QR preview
    // alive until "connecting" lets that preview create/close a second room
    // and drop the Nearby join — the trusted zero-tap reconnect died here.
    if (!idle || phase.kind === 'inviting' || phase.kind === 'connecting') onPairingStart?.();
  }, [idle, phase.kind, onPairingStart]);

  // Only TRANSIENT connection states claim the activity line — the discovery
  // result itself is communicated by the device rows, and the hero's lifetime
  // counter must keep its place.
  useEffect(() => {
    if (!onStatus) return;
    if (phase.kind === 'inviting' || phase.kind === 'connecting') {
      onStatus(t('nearby.connectingTo', { name: phase.device.name }));
    } else {
      onStatus(null); // errors render inline below; not tracker noise
    }
  }, [phase, onStatus, t]);

  /** Start one machine-initiated trusted recovery attempt. The phase is set
   *  synchronously so an invitation arriving in the same tick can resolve the
   *  crossing instead of starting a second independent invitation. */
  const startAutomaticInvite = useCallback((trustedTarget: NearbyDevice): boolean => {
    if (phaseRef.current.kind === 'inviting') return phaseRef.current.device.id === trustedTarget.id;
    if (!['idle', 'error'].includes(phaseRef.current.kind)) return false;
    phaseRef.current = { kind: 'inviting', device: trustedTarget };
    setPhase(phaseRef.current);
    setFailedDevice(null);
    productEvent('product.method_nearby');
    void nearbyPresence.invite(trustedTarget.id, undefined, { automatic: true }).then(delivered => {
      if (delivered) return true; // receiver auto-accepts; the invite result finishes the join
      phaseRef.current = { kind: 'error', text: t('nearby.failTitle', { name: trustedTarget.name }) };
      setPhase(phaseRef.current);
      setFailedDevice(trustedTarget);
      return false;
    });
    return true;
  }, [t]);
  const startAutomaticInviteRef = useRef(startAutomaticInvite);
  startAutomaticInviteRef.current = startAutomaticInvite;

  /* --- automatic pairing ---------------------------------------------------
     New or unproven devices never connect silently: they surface as an inline
     suggestion and require a human decision. A previously paired device may
     reconnect with zero taps only when both sides allow Auto Connect and the
     invitation/answer carry fresh proofs for the remembered public keys. If
     both sides act at once, the smaller presence token leads whenever it can
     prove back; otherwise the valid incoming invitation yields exactly one
     room. */
  // Per-device cooldown so a cancelled/failed target isn't instantly
  // re-popped (45s — long enough to breathe, short enough to retry).
  const autoCooldownRef = useRef<Map<string, number>>(new Map());
  const AUTO_COOLDOWN_MS = 45_000;
  useEffect(() => {
    // Discovery itself never depends on Auto Connect: that switch governs
    // zero-tap trusted reconnection only. A visible device still gets the
    // passive one-tap suggestion even when zero-tap recovery is off.
    if (!['idle', 'error'].includes(phase.kind) || overlayTarget || devices.length === 0) return;
    // An unresolved decline belongs to that device, not to all discovery.
    // Other devices can still be offered; only explicit Retry may re-invite
    // this target, even after its normal auto-connect cooldown has elapsed.
    const candidates = devices.filter(d => phase.kind !== 'error' || d.id !== failedDevice?.id);
    // Paired devices may reconnect with zero taps when Auto Connect is ON:
    // the receiver auto-accepts only a freshly proven paired key (see the
    // onInvitation trust ladder). New or unproven devices still need a human
    // decision, and manual recovery is the rekey path after browser-data loss.
    // Zero-tap stays silent right after the person deliberately left a room:
    // otherwise closing a room with a trusted device instantly re-pairs it —
    // the zombie room the owner reported. Five minutes is long enough for the
    // leave to mean something, short enough that a genuinely-wanted device is
    // not punished. Manual invites and the suggestion strip are unaffected.
    let deliberateLeaveRecently = false;
    try {
      const stamp = Number(localStorage.getItem('sharetext.lastDeliberateLeave') ?? '0');
      deliberateLeaveRecently = stamp > 0 && Date.now() - stamp < 5 * 60_000;
    } catch { /* private mode */ }
    if (autoOn && !deliberateLeaveRecently) {
      const now = Date.now();
      const trustedTarget = candidates.find(d => d.trusted && (autoCooldownRef.current.get(d.id) ?? 0) < now);
      // Every side that recognizes a trusted peer may try. When both do,
      // token ordering in onInvitation keeps exactly one invitation even if
      // one side's invite arrives before the other side has started its own.
      if (trustedTarget && startAutomaticInvite(trustedTarget)) return;
    }
    const now = Date.now();
    const target = candidates.find(d => (autoCooldownRef.current.get(d.id) ?? 0) < now);
    if (!target) return;
    // Inline, not modal. The row it points at is right there; the strip only
    // saves the person from having to work out which row to press.
    setSuggest((prev) => (prev?.id === target.id ? prev : target));
    productEvent('product.method_nearby');
  }, [autoOn, phase.kind, overlayTarget, devices, failedDevice, startAutomaticInvite]);

  // The device the overlay is about went away (tab closed, withdrew): the
  // overlay follows reality instead of pointing at a ghost.
  useEffect(() => {
    if (!overlayTarget) return;
    if (devices.some(d => d.id === overlayTarget.id)) return;
    setOverlayTarget(null);
    setOverlayBusy(false);
  }, [devices, overlayTarget]);

  // The suggestion strip follows reality too: a device that withdrew leaves no
  // strip behind pointing at nothing.
  useEffect(() => {
    if (!suggest) return;
    if (devices.some(d => d.id === suggest.id)) return;
    setSuggest(null);
  }, [devices, suggest]);

  // And it lives only while the page is idle — the moment we are in a room, or
  // a request is on the table, the strip is about nothing.
  useEffect(() => {
    if (!suggest) return;
    if (['idle', 'error'].includes(phase.kind) && !overlayTarget) return;
    setSuggest(null);
  }, [phase.kind, overlayTarget, suggest]);

  // The invitation currently on the table (if any) — the overlay's Yes
  // accepts it instead of sending a crossing invite of our own.
  const pendingInviteRef = useRef<IncomingInvitation | null>(null);

  // A request is a server-owned, time-bound object. The overlay must die with
  // it: otherwise a frozen or ignored request can be accepted after the sender
  // has already recovered, creating a room nobody joins. Answer just before
  // the deadline so the inviter receives a definite decline instead of a
  // timeout whenever this client is still alive.
  useEffect(() => {
    const pending = pendingInviteRef.current;
    if (!pending || overlayMode !== 'incoming' || overlayTarget?.id !== pending.from) return;
    const expire = () => {
      if (pendingInviteRef.current?.nonce !== pending.nonce) return; // an accept click already owns the answer
      pendingInviteRef.current = null;
      void nearbyPresence.answerInvite(pending.from, false, undefined, pending.nonce);
      setOverlayTarget(current => current?.id === pending.from ? null : current);
      setOverlayBusy(false);
    };
    const timer = setTimeout(expire, Math.max(0, pending.expiresAt - Date.now() - 250));
    return () => clearTimeout(timer);
  }, [overlayMode, overlayTarget]);

  /* --- incoming invitation ------------------------------------------------ */
  // Empty dependencies are deliberate: unsubscribing during a phase render
  // can lose the one frame that resolves a crossing automatic invite. Latest
  // state arrives through refs; the presence subscription itself stays put.
  useEffect(() => nearbyPresence.onInvitation((inv: IncomingInvitation) => {
    // A live session outranks everything: an invite that arrives after this
    // device already connected (the race when BOTH sides tap Yes at once, or
    // a redelivered invite from a churned socket) must NOT pop an overlay on
    // top of an active room — and must not be accepted.
    if (inRoomRef.current && !rendezvousOpenRef.current) {
      nearbyPresence.answerInvite(inv.from, false, undefined, inv.nonce);
      return;
    }
    // Any auto-accept below decides the pairing — an overlay about THIS
    // device is now stale either way, so it never outlives the decision.
    const clearOverlayFor = () => {
      if (overlayTargetRef.current?.id !== inv.from) return;
      if (pendingInviteRef.current?.from === inv.from) pendingInviteRef.current = null;
      setOverlayTarget(null);
      setOverlayBusy(false);
    };
    // Mutual confirm: OUR invite to this same device is in flight — both
    // sides said "Yes" within the crossing window. That IS mutual consent:
    // accepting creates the room here and seats the inviter via the result.
    // BUT both sides can accept-and-invite simultaneously (both taps land in
    // the same second), and then each joins the OTHER's room — two rooms,
    // each with one lonely device. The tiebreak: the SMALLER presence token
    // is the designated inviter and declines the crossed invite; the larger
    // token yields and accepts. Exactly one room results, deterministically.
    if (phaseRef.current.kind === 'inviting' && phaseRef.current.device.id === inv.from) {
      const self = nearbyPresence.getSelfToken();
      if (self && self < inv.from) {
        nearbyPresence.answerInvite(inv.from, false, undefined, inv.nonce); // my invite wins; its result completes the join
        return () => {};
      }
      clearOverlayFor();
      const timer = setTimeout(() => { void answerInviteRef.current(true, inv); }, 0);
      return () => clearTimeout(timer);
    }
    // Pairing is one decision at a time. A trusted proof can skip consent,
    // not state arbitration: while another device is being invited/connected,
    // this request must decline rather than create a second room.
    if (!['idle', 'error'].includes(phaseRef.current.kind) || (overlayTargetRef.current && overlayTargetRef.current.id !== inv.from)) {
      nearbyPresence.answerInvite(inv.from, false, undefined, inv.nonce);
      return;
    }
    // Trust ladder: only a fresh proof from a remembered key may skip the
    // popup, and only while this device's Auto Connect switch is ON. A
    // rotating token or recognizable name is never authorization. Manual
    // confirmation remains the path whenever proof, memory or consent is absent.
    // Crossing invitations are resolved FIRST: without that tiebreak two
    // trusted automatic devices could accept each other into two lonely rooms.
    // The deliberate-leave window applies on this side of the handshake too:
    // after the person closes a room on purpose, a zero-tap re-acceptance
    // would recreate exactly what they just ended. The invitation still
    // surfaces as a manual popup — the human can always say yes themselves.
    let deliberateLeaveRecently = false;
    try {
      const stamp = Number(localStorage.getItem('sharetext.lastDeliberateLeave') ?? '0');
      deliberateLeaveRecently = stamp > 0 && Date.now() - stamp < 5 * 60_000;
    } catch { /* private mode */ }
    if (!deliberateLeaveRecently && autoOnRef.current && inv.trust?.trusted) {
      // The smaller token leads whenever it can make the reciprocal proof.
      // Without this rule a fast invitation can be auto-accepted before the
      // smaller side has even started its own automatic invite; both sides
      // then accept each other into two lonely rooms. If the smaller side
      // cannot prove back (asymmetric key recovery), yielding is correct.
      const self = nearbyPresence.getSelfToken();
      if (self && self < inv.from && nearbyPresence.hasTrustedMatch(inv.from)) {
        const device = { id: inv.from, name: inv.name, kind: inv.kind, browser: inv.browser, model: inv.model };
        if (startAutomaticInviteRef.current(device)) {
          nearbyPresence.answerInvite(inv.from, false, undefined, inv.nonce);
          clearOverlayFor();
          return;
        }
      }
      clearOverlayFor();
      const timer = setTimeout(() => { void answerInviteRef.current(true, inv); }, 0);
      return () => clearTimeout(timer);
    }
    pendingInviteRef.current = inv;
    if (overlayTargetRef.current && overlayTargetRef.current.id === inv.from) {
      setOverlayMode('incoming'); // same device — flip the popup in place
      setOverlayTarget(current => current?.id === inv.from ? { ...current, expiresAt: inv.expiresAt } : current);
      return;
    }
    setOverlayMode('incoming');
    setOverlayTarget({ id: inv.from, name: inv.name, kind: inv.kind, browser: inv.browser, model: inv.model, expiresAt: inv.expiresAt });
    productEvent('product.method_nearby');
  }), []);

  /* Cancellation is server-owned too: the request closes only when the
     cancellation echo wins the race. If acceptance already consumed the
     offer, the normal acceptance result is still allowed to connect instead
     of abandoning the invitee in a room. */
  useEffect(() => nearbyPresence.onInvitationCancel((cancel) => {
    const pending = pendingInviteRef.current;
    if (!pending || pending.from !== cancel.from || pending.nonce !== cancel.nonce) return;
    pendingInviteRef.current = null;
    setOverlayTarget(current => current?.id === cancel.from ? null : current);
    setOverlayBusy(false);
  }), []);

  /* --- overlay actions ----------------------------------------------------- */
  /** "Yes" — the commit step. With a real invitation pending (the other
   *  side confirmed first) it accepts and creates the room; otherwise it
   *  sends OUR invite, and the other side's popup flips to incoming. */
  const handleOverlayConnect = useCallback(async (device: NearbyDevice) => {
    if (!['idle', 'error'].includes(phaseRef.current.kind)) return;
    hapticTick();
    setOverlayBusy(true);
    const pending = pendingInviteRef.current;
    if (pending && pending.from === device.id) {
      pendingInviteRef.current = null;
      setFailedDevice(null);
      await answerInviteRef.current(true, pending);
      setOverlayBusy(false);
      setOverlayTarget(null);
      return;
    }
    phaseRef.current = { kind: 'inviting', device };
    setPhase(phaseRef.current);
    setFailedDevice(null);
    const delivered = await nearbyPresence.invite(device.id);
    if (!delivered) {
      setOverlayBusy(false);
      setOverlayTarget(null);
      setFailedDevice(device);
      setPhase({ kind: 'error', text: t('nearby.failTitle', { name: device.name }) });
      return;
    }
    // The receiver's acceptance completes pairing. Keep the action busy
    // until acceptance, rejection or timeout resolves it.
  }, [t]);

  /** Cancel / ✕ / backdrop: close without deciding. A cooldown keeps the
   *  dismissed target from instantly re-popping the popup. */
  const cancelOutgoingInvite = useCallback((device: NearbyDevice) => {
    if (phaseRef.current.kind !== 'inviting' || phaseRef.current.device.id !== device.id) return;
    nearbyPresence.cancelInvite(device.id);
  }, []);

  /** The strip's primary action — the same invite the overlay would have
   *  sent, one tap, without the popup in the way. */
  const connectSuggestion = useCallback(() => {
    const target = suggest;
    if (!target) return;
    setSuggest(null);
    void handleOverlayConnect(target);
  }, [suggest, handleOverlayConnect]);

  /** Dismissing the strip is a real answer, so it buys the same cooldown the
   *  dismissed overlay did: that device does not ask again for 45s. */
  const dismissSuggestion = useCallback(() => {
    if (suggest) autoCooldownRef.current.set(suggest.id, Date.now() + AUTO_COOLDOWN_MS);
    setSuggest(null);
  }, [suggest]);

  const closeOverlay = useCallback(() => {
    if (overlayTarget) {
      if (phaseRef.current.kind === 'inviting' && phaseRef.current.device.id === overlayTarget.id) {
        cancelOutgoingInvite(overlayTarget);
        return;
      }
      if (pendingInviteRef.current?.from === overlayTarget.id) pendingInviteRef.current = null;
      autoCooldownRef.current.set(overlayTarget.id, Date.now() + AUTO_COOLDOWN_MS);
    }
    setOverlayTarget(null);
    setOverlayBusy(false);
  }, [overlayTarget, cancelOutgoingInvite]);

  /** Incoming Decline — REFERENCE EVIDENCE (LocalSend's sender sees "The
   *  recipient has rejected the request." immediately; PairDrop's request
   *  dialog treats decline as a first-class action): declining must reach
   *  the other device NOW, not leave it waiting out a timeout. Answering
   *  the pending invitation flips the inviter's existing declined path
   *  (presence_invite_result → "The other device declined or is
   *  unavailable" failure card). No pending invite → plain close. */
  const declineOverlay = useCallback(() => {
    const pending = pendingInviteRef.current;
    if (pending && overlayTarget && pending.from === overlayTarget.id) {
      pendingInviteRef.current = null;
      nearbyPresence.answerInvite(pending.from, false, undefined, pending.nonce);
    }
    closeOverlay();
  }, [overlayTarget, closeOverlay]);

  /* --- outgoing invite (rows / recents) ----------------------------------- */
  const handleInvite = useCallback(async (device: NearbyDevice): Promise<boolean> => {
    if (phaseRef.current.kind !== 'idle' && phaseRef.current.kind !== 'error') return false;
    hapticTick();
    productEvent('product.method_nearby');
    // A direct card tap supersedes whatever the popup was showing.
    setOverlayTarget(null);
    setOverlayBusy(false);
    phaseRef.current = { kind: 'inviting', device };
    setPhase(phaseRef.current);
    setFailedDevice(null);
    const delivered = await nearbyPresence.invite(device.id);
    if (!delivered) {
      // Keep this named object open; recovery belongs at the action, not
      // below visibility settings or in a disappearing toast.
      setFailedDevice(device);
      setPhase({ kind: 'error', text: t('nearby.failTitle', { name: device.name }) });
      return false;
    }
    // Delivery ≠ acceptance. If the other device declines/expires, the
    // presence_invite_result listener below resolves the phase to an error.
    return true;
  }, [t]);

  /* --- the invitee side: accept creates the room ------------------------- */
  const answerInvite = useCallback(async (
    accepted: boolean,
    override?: IncomingInvitation,
  ) => {
    const inv = override;
    if (!inv) return;
    if (!accepted) {
      nearbyPresence.answerInvite(inv.from, false, undefined, inv.nonce);
      return;
    }
    const waitingRoom = inRoom && rendezvousOpen;
    if ((inRoom && !waitingRoom) || phaseRef.current.kind === 'connecting') return;
    const device = { id: inv.from, name: inv.name, kind: inv.kind, browser: inv.browser, model: inv.model };
    phaseRef.current = { kind: 'connecting', device };
    setPhase(phaseRef.current);
    try {
      // The invitee holds the room and hands the inviter the credentials
      // through the server relay; the inviter runs the ordinary
      // join_with_link — the standard, already-secure path. When a waiting
      // room already exists — the send screen creates one up front and waits
      // in it — the invite CONVERGES into that room instead of creating a
      // second one: nearby discovery becomes a zero-code way into the very
      // room the code would have opened, and anything already prepared there
      // survives untouched. Otherwise the invitee creates a fresh room.
      const converged = !!(waitingRoom && session.roomId && session.secret);
      let creds: { roomId: string; secret: string; linkSecret?: string };
      if (converged) {
        creds = { roomId: session.roomId!, secret: session.secret!, linkSecret: session.linkSecret };
      } else {
        if (isLandingPreview) abandonSession();
        creds = await createSession();
      }
      const { roomId, secret, linkSecret } = creds;
      // v2 rooms: the wire field carries the enrolment ticket, never the
      // content secret — the joiner's ack delivers contentSecret over the
      // authenticated channel instead (docs/paul-room-v2.md:49).
      const answered = await nearbyPresence.answerInvite(inv.from, true, { roomId, secret: linkSecret ?? secret }, inv.nonce);
      if (answered === false) {
        // A definite refusal means the server consumed/expired the pairing
        // offer BEFORE relaying these credentials. Leaving a FRESH room open
        // would strand the invitee in a room nobody can join — but a converged
        // waiting room predates the invite and still has its code/QR/link
        // paths open, so it must survive with its prepared content intact.
        // Ambiguity (undefined) is different: the answer may have landed, so
        // the room stays alive either way and connection state tells the truth.
        if (!converged) abandonSession();
        setOverlayTarget(null);
        setOverlayBusy(false);
        setFailedDevice(device);
        setPhase({ kind: 'error', text: t('nearby.failTitle', { name: inv.name }) });
        return;
      }
      // Memory is earned by a pairing attempt the server accepted, never by
      // a rejected offer. Ambiguity still counts: the credentials may have
      // reached the inviter and the room stays open for that truth.
      recordRecentDevice(
        inv.from,
        inv.name,
        inv.trust && (inv.trust.rememberKey || inv.trust.trusted) ? inv.trust.key : undefined,
        { kind: inv.kind, model: inv.model },
      );
      setPhase({ kind: 'connecting', device });
    } catch {
      void nearbyPresence.answerInvite(inv.from, false, undefined, inv.nonce);
      setFailedDevice({ id: inv.from, name: inv.name, kind: inv.kind, browser: inv.browser, model: inv.model });
      setPhase({ kind: 'error', text: t('err.connectFailed') });
    }
  }, [abandonSession, createSession, inRoom, isLandingPreview, rendezvousOpen, session, t]);
  const answerInviteRef = useRef(answerInvite);
  answerInviteRef.current = answerInvite;

  /* --- the inviter side: accept carries fresh room credentials ------------ */
  useEffect(() => nearbyPresence.onInviteResult(result => {
    const prev = phaseRef.current;
    // The nonce already proves this answer came back for an invitation we
    // sent; the token check pins it to the invitation the UI is still waiting
    // on, so a late answer from an earlier target can never steer this flow.
    if (prev.kind !== 'inviting' || prev.device.id !== result.deviceToken) return;
    if (result.reason === 'cancelled') {
      autoCooldownRef.current.set(result.deviceToken, Date.now() + AUTO_COOLDOWN_MS);
      phaseRef.current = { kind: 'idle' };
      setPhase(phaseRef.current);
      setOverlayBusy(false);
      setOverlayTarget(null);
      return;
    }
    const next: Phase = result.accepted && result.roomId && result.secret
      ? { kind: 'connecting', device: prev.device }
      : { kind: 'error', text: result.reason === 'untrusted' ? t('nearby.trustUnavailable') : t('nearby.declined') };
    phaseRef.current = next;
    setPhase(next);
    setOverlayBusy(false);
    setOverlayTarget(null);
    if (next.kind === 'error') setFailedDevice(prev.device);
    if (next.kind === 'connecting' && result.roomId && result.secret) {
      recordRecentDevice(prev.device.id, prev.device.name, result.trustKey, {
        kind: prev.device.kind,
        model: prev.device.model,
      });
      nearbyPresence.stop(getSocket());
      // The opaque invitation secret is transport-compatible either way
      // (docs/paul-room-v2.md:49): v1 inviters put the room secret in it,
      // v2 inviters the linkSecret. Passing it as both lets the worker
      // validate whichever generation the room actually is.
      // A nearby accept hands this device a DIFFERENT room than the waiting
      // one the composer was staged in: the inviter (receiver-side accept)
      // creates fresh, so the join switches rooms. The prepared text and
      // files are keyed to the old room — they must follow the user into the
      // room they actually land in. Copy first so neither a failed join nor a
      // slow transaction can leave the draft invisible in both rooms; the
      // losing side's records are dropped once the join resolves, WITHOUT
      // discarding archives (the surviving copy owns them now).
      const fromRoom = sessionRoomRef.current;
      const switching = !!fromRoom && fromRoom !== result.roomId;
      void (async () => {
        if (switching) await copyRoomDrafts(fromRoom!, result.roomId!);
        const joinResult = await joinWithLink(result.roomId!, result.secret!, result.secret!);
        if (!switching) return;
        if (joinResult?.success) void dropRoomDraftRecords(fromRoom!);
        else void dropRoomDraftRecords(result.roomId!);
      })();
    }
  }), [joinWithLink, t]);

  // The existing flow takes over once the canonical room projection proves
  // pairing work (or a live link); any error from joinWithLink leaves the
  // banner to the standard handlers.
  useEffect(() => {
    const handoffActive = roomConnection.hasLiveDestination || roomConnection.state === 'connecting' || roomConnection.state === 'reconnecting';
    if (phase.kind === 'connecting' && handoffActive) {
      setPhase({ kind: 'idle' });
    }
  }, [phase.kind, roomConnection.hasLiveDestination, roomConnection.state]);

  // Clear any pre-room Nearby invite/error once a live room takes over so a
  // late-failing invite can never re-open the discovery sheet over the room.
  // A room that is merely being created or torn down is not that takeover:
  // wiping recovery there hid the rejected-acceptance card.
  useEffect(() => {
    if (inRoom && roomConnection.hasLiveDestination && phase.kind !== 'idle') {
      phaseRef.current = { kind: 'idle' };
      setPhase(phaseRef.current);
      setFailedDevice(null);
    }
  }, [inRoom, roomConnection.hasLiveDestination, phase.kind]);

  // Recovery stays until the person acts. A timer must not take Retry away
  // from someone reading the explanation or using a keyboard.
  // A landing-strip invitation has the sheet closed; bring its recovery
  // into view too, rather than stranding the sender in an invisible error.
  useEffect(() => {
    if (phase.kind === 'error' && idle && !receiving) onRecovery();
  }, [phase.kind, idle, receiving, onRecovery]);

  /* --- derived ------------------------------------------------------------ */
  // Live recents already have a Nearby row. A matching display name is not
  // proof of identity after a presence token changes; only the exact current
  // token or a cryptographically remembered key may coalesce the rows.
  const recentRows = useMemo(() => recents
    .filter(r => !devices.some(d => d.id === r.token || (!!r.trustKey && d.trustKey === r.trustKey)))
    .slice(0, 4), [recents, devices]);
  const busyId = phase.kind === 'inviting' ? phase.device.id : null;
  // A withdrawn device still needs a recovery surface. Retain its last
  // portrait, but offer code rather than retrying a stale presence token.
  const shownDevices = phase.kind === 'error' && failedDevice && !devices.some(d => d.id === failedDevice.id)
    ? [failedDevice, ...devices] : devices;
  const waiting = devices.length === 0;
  // The Stay Connected promise rides with the device: when this device still
  // holds a stay room, the detection overlay says so with the ∞ badge.
  const stayBadgeForOverlay = !!session.lastStayRoom;

  /* The consent overlay is NOT section content: it is the answer surface for
     incoming invitations, and it portals to document.body — independent of
     where this component sits. It must escape the in-room null-return below,
     because the waiting send screen is exactly where a nearby invite deserves
     an answer now: discovery no longer withdraws while the room waits for its
     peer, so the invite that arrives there must be able to ask its question. */
  const overlayNode = (
    <NearbyDetectOverlay
      mode={overlayMode}
      device={overlayTarget}
      expiresAt={overlayTarget?.expiresAt}
      busy={overlayBusy || phase.kind === 'inviting'}
      stayBadge={stayBadgeForOverlay}
      onConnect={() => { if (overlayTarget) void handleOverlayConnect(overlayTarget); }}
      onCancel={closeOverlay}
      onDecline={declineOverlay}
      onFindMore={closeOverlay}
    />
  );

  const lastSeenLabel = (ts: number) => {
    const { unit, n } = lastSeenParts(ts);
    if (unit === 'now') return t('nearby.seenNow');
    if (unit === 'min') return t('nearby.seen', { n });
    if (unit === 'hour') return t('nearby.seenHour', { n });
    return t('nearby.seenDay', { n });
  };

  /* The suggestion strip: one device, one line, two answers. It only appears
     where the device rows are NOT already visible — a strip pointing at a row
     that is right there below it is the same surface twice. */
  const suggestStrip = (
      <AnimatePresence initial={false}>
        {suggest && !expanded && (
          <MotionSurface
            key={suggest.id}
            data-testid="nearby-suggest"
            /* Announced, because it is the only part of discovery that arrives
               without the person asking: a silent row appearing above the
               headline is invisible to anyone not looking there. It says its
               whole line at once and stops — it is not a live feed. */
            role="status"
            aria-live="polite"
            aria-atomic="true"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.short / 1000 } }}
            className="mb-2 flex w-full items-center gap-3 rounded-[16px] bg-interaction px-3 py-2.5 text-left"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-full bg-white p-0.5 text-apple-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-white/[0.10] dark:text-white">
              <DevicePortrait kind={suggest.kind} model={suggest.model} name={suggest.name} className="h-full w-full" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="truncate text-[13px] font-medium text-apple-ink dark:text-white">{nearbyDeviceTitle(suggest).title}</span>
              <span className="truncate text-[11.5px] font-medium text-apple-ink-muted dark:text-white/65">{t('nearby.found')}</span>
            </span>
            <button
              type="button"
              onClick={connectSuggestion}
              data-testid="nearby-suggest-connect"
              /* 44px tall, not the pill's visual 28: this is the one control in
                 the strip that commits something, so it has to meet the repo's
                 tap-target floor rather than inherit the label's line height. */
              className="press inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center rounded-full bg-ember-ink px-3.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(240,100,19,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/35 focus-visible:ring-offset-2 dark:bg-azure-400 dark:text-night-900"
            >
              {t('nearby.connect')}
            </button>
            <button
              type="button"
              onClick={dismissSuggestion}
              aria-label={t('common.close')}
              data-testid="nearby-suggest-dismiss"
              className="press grid h-11 w-11 shrink-0 place-items-center rounded-full text-apple-ink-muted hover:bg-black/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/35 dark:text-white/65 dark:hover:bg-white/[0.08]"
            >
              <X className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden />
            </button>
          </MotionSurface>
        )}
      </AnimatePresence>
  );

  const deviceGrid = shownDevices.length > 0 && (
    <section data-testid="nearby-devices" aria-label={t('nearby.sectionTitle')} className="w-full">
      <div className="flex flex-col gap-2 pb-2">
        {shownDevices.map(device => <NearbyDeviceCard key={device.id} device={device}
          trusted={device.trusted === true} busy={busyId === device.id}
          disabled={phase.kind !== 'idle' && phase.kind !== 'error'}
          error={phase.kind === 'error' && failedDevice?.id === device.id ? phase.text : undefined}
          available={devices.some(d => d.id === device.id)}
          onConnect={() => { void handleInvite(device); }}
          onCancel={() => cancelOutgoingInvite(device)}
          onUseCode={() => {
            phaseRef.current = { kind: 'idle' }; setPhase(phaseRef.current); setFailedDevice(null); onUseCode();
          }} />)}
      </div>
    </section>
  );

  /* The send-screen rows: the OUTGOING half of the unified rendezvous. While
     the waiting send room is still looking for its peer, the devices already
     discovered on this network are the zero-effort first option ON the send
     screen itself — one tap invites them, and the acceptance joins whatever
     room the answer carries (drafts follow — see the invite-result handler).
     They portal into the send surface from THIS engine instance: a second
     NearbyDevices would double the network presence. They render only when
     devices actually exist — never an empty noise section — and only while
     the rendezvous is still open: once the peer arrives, the room is the
     whole story and the rows would be a lie about needing another. */
  const pairingNearbyBlock = shownDevices.length > 0 && (
    <div className="rounded-2xl border border-black/[0.07] bg-white/70 px-3.5 pt-3 pb-1.5 dark:border-white/[0.09] dark:bg-white/[0.03]">
      <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
        <span className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.04em] text-apple-ink-muted dark:text-white/65">
          <Wifi className="h-3.5 w-3.5 text-ember" aria-hidden />
          {t('nearby.sectionTitle')}
        </span>
        <span className="text-[12px] font-medium tabular-nums text-apple-ink-muted dark:text-white/60">
          {shownDevices.length === 1 ? t('nearby.countOne') : t('nearby.countMany', { n: shownDevices.length })}
        </span>
      </div>
      {deviceGrid}
    </div>
  );

  const sendRowsNode = sendHost && (inRoom || receiving) && rendezvousOpen && pairingNearbyBlock
    ? createPortal(pairingNearbyBlock, sendHost)
    : null;

  // The section hides while seated in a room; the connecting phase keeps it
  // mounted so the status line stays honest until the room takes over. The
  // send-screen rows escape with the overlay: they are exactly what the
  // waiting send screen exists for.
  // Only unmount the landing panel once this device is actually seated in a
  // room. Hiding it during "connecting" collapsed the home Nearby card and
  // made the layout jump while the handshake was still on the landing page.
  if (!idle) return <>{overlayNode}{sendRowsNode}</>;

  const homePanel = <div role="region" className={cn('w-full rounded-2xl border border-black/[0.08] bg-white/60 px-4 py-3 text-left dark:border-white/10 dark:bg-white/[0.025]', presenceHidden ? 'min-h-32' : 'min-h-[179px]')} aria-label={t('nearby.sectionTitle')} data-testid="home-discovery">
    <div className="flex items-center justify-between gap-3">
      <button type="button" data-testid="home-nearby" onClick={onOpen}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left text-[16px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-white">
        <Wifi className="h-4 w-4 shrink-0" aria-hidden />{t('nearby.title')}
        <span aria-hidden className="text-apple-ink-muted dark:text-white/60">↗</span>
      </button>
      <StandardSwitch checked={!presenceHidden} ariaLabel={t('nearby.visibleTitle')} testId="home-nearby-visibility"
        onChange={changeVisibility} />
    </div>
    {!expanded && online && waiting && !presenceHidden && <p className="text-[13px] font-medium text-apple-ink dark:text-white/85">{searchExpired ? t('nearby.searchingHint') : t('nearby.hint')}</p>}
    {!expanded && online && waiting && !presenceHidden && onOpenQuickShare && (
      <button type="button" onClick={onOpenQuickShare} data-testid="home-nearby-quickshare"
        className="press mt-1 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-[5px] text-left transition-colors hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 dark:hover:bg-white/[0.06]">
        <Smartphone className="h-4 w-4 shrink-0 text-apple-ink-muted dark:text-white/70" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium text-apple-ink dark:text-white">{t('quickshare.title')}</span>
          <span className="block truncate text-[12.5px] text-apple-ink-muted dark:text-white/60">{t('quickshare.rowHint')}</span>
        </span>
        <span aria-hidden className="text-apple-ink-muted dark:text-white/50">›</span>
      </button>
    )}
    <p className="text-[13px] leading-snug tabular-nums text-apple-ink-muted dark:text-white/65" data-testid="home-nearby-status">
      {presenceHidden ? `${t('nearby.hiddenTitle')} · ${t('nearby.visibleWhileOpen')}` : devices.length > 0 ? t('nearby.visibleFor') : `${t('nearby.visibleFor')} · ${t('nearby.searching')}`}
    </p>
    {!online && <p role="status" className="text-[13px] text-apple-ink-muted dark:text-white/65">{t('net.offline')}</p>}
    {!expanded && online && deviceGrid}
    {!expanded && waiting && !presenceHidden && searchExpired && <button type="button" onClick={onOpen} className="mt-1 min-h-11 text-[13px] font-medium text-apple-ink underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-white">{t('nearby.nothingFound')}</button>}
  </div>;

  return (
    <div className="w-full">
      {homeHost && createPortal(homePanel, homeHost)}
      {suggestHost ? createPortal(suggestStrip, suggestHost) : suggestStrip}
      {sendRowsNode}

      {pickerHeader}
      <div className="mb-4 pr-9">
        {pickerHeader
          ? <h3 className="text-[15px] font-medium text-apple-ink dark:text-white">{t('picker.nearby')}</h3>
          : <h2 className="text-[20px] font-medium leading-tight tracking-[-0.02em] text-apple-ink dark:text-white">{t('nearby.sectionTitle')}</h2>}
        {devices.length > 0 && <p className="mt-1 text-[13px] text-apple-ink-muted dark:text-white/65">
          {devices.length === 1 ? t('nearby.countOne') : t('nearby.countMany', { n: devices.length })}
        </p>}
      </div>

      {(expanded || !homeHost) && deviceGrid}

      {/* Recent devices — the memory. Live ones already sit in the Nearby
          rows; this lists the ones NOT present right now, with an honest
          "last seen" instead of pretending they're around. */}
      <AnimatePresence>
        {recentRows.length > 0 && (
          <MotionSurface
            key="recent-devices"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.short / 1000 } }}
            className="mt-4 w-full"
          >
            <p className="st-eyebrow mb-2.5">
              {t('nearby.recentTitle')}
            </p>
            <div className="flex flex-col gap-2">
              {recentRows.map((r) => (
                /* UNAVAILABLE = sunk: the same block, dropped INTO the
                   page. Tone alone says “not here right now”. */
                <div
                  key={r.token}
                  className="group flex items-center gap-3 px-3.5 py-3 min-h-[52px] rounded-[16px] text-left st-tile opacity-90 transition-[color,background-color,border-color,box-shadow,transform,opacity]"
                >
                  <span className="relative shrink-0 h-9 w-9 overflow-hidden rounded-full bg-gradient-to-b from-[#f7f7f8] to-[#eceef1] p-0.5 ring-1 ring-inset ring-black/[0.05] dark:from-[#2c2e33] dark:to-[#24262a] dark:ring-white/[0.07]">
                    <DevicePortrait
                      kind={r.kind ?? kindFromName(r.name)}
                      model={r.model}
                      name={r.name}
                      className="h-full w-full"
                    />
                  </span>
                  <span className="flex-1 flex flex-col min-w-0 leading-tight">
                    <span className="text-[13px] font-medium text-apple-ink dark:text-white truncate">{nearbyDeviceTitle({ name: r.name, model: r.model }).title}</span>
                    <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65">
                      {t('nearby.offline', { when: lastSeenLabel(r.lastConnectedAt) })}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => { forgetRecentDevice(r.token); setRecents(getRecentDevices()); }}
                    aria-label={t('nearby.forget')}
                    className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center text-apple-ink-muted dark:text-white/65 hover:text-status-danger hover:bg-status-danger/10 active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity] opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </MotionSurface>
        )}
      </AnimatePresence>

      {/* Visibility is explained once, beside its switch below. Only show
          search progress while this device is actually discoverable. */}
      <AnimatePresence>
        {waiting && !presenceHidden && (
          <MotionSurface
            key="nearby-searching"
            data-testid="nearby-searching"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="mt-2.5 flex items-center gap-2.5 px-1 py-1"
          >
            <span className="relative shrink-0 w-8 h-8 flex items-center justify-center" aria-hidden>
              <span className="absolute inset-0 rounded-full border border-ember/15 dark:border-azure-400/15" />
              {!searchExpired && <>
                <span className="absolute inset-0 rounded-full border border-ember/35 dark:border-azure-400/35 st-radar-ping" />
                <span className="absolute inset-0 rounded-full border border-ember/35 dark:border-azure-400/35 st-radar-ping [animation-delay:1.5s]" />
              </>}
              <Search className="relative w-3.5 h-3.5 text-apple-ink dark:text-white" strokeWidth={2.4} />
            </span>
            <span className="flex-1 flex flex-col min-w-0 leading-tight">
              <span className="text-[13px] font-medium text-apple-ink dark:text-white">{t('nearby.hint')}</span>
              <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65 flex items-center gap-1">
                {searchExpired
                  ? <><Wifi className="w-3 h-3 shrink-0" aria-hidden /> {t('nearby.searchingHint')}</>
                  : t('nearby.waitingOther')}
              </span>
            </span>
          </MotionSurface>
        )}
      </AnimatePresence>

      {/* CONTROLS — visibility and auto-connect live here, always findable
          while nothing is connected yet: the two switches that shape
          discovery sit exactly where a user wondering "why can't I see my
          device" will look. Rows, not cards — settings, not actions. */}
      <AnimatePresence>
        {idle && (
          <MotionSurface
            key="nearby-controls"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: quiet ? 0 : DUR.micro / 1000 }}
            className="mt-2 w-full px-1"
          >
            <ToggleRow
              testId="nearby-visibility-toggle"
              rowTestId="nearby-visibility-row"
              icon={presenceHidden
                ? <EyeOff className="w-3.5 h-3.5" strokeWidth={2.2} />
                : <Eye className="w-3.5 h-3.5" strokeWidth={2.2} />}
              active={!presenceHidden}
              title={presenceHidden ? t('nearby.hiddenTitle') : t('nearby.visibleFor')}
              hint={presenceHidden ? t('nearby.hiddenHint') : t('nearby.visibleForHint')}
              ariaLabel={t('nearby.visibleTitle')}
              onClick={changeVisibility}
            />
            <ToggleRow
              testId="auto-connect-toggle"
              rowTestId="auto-connect-row"
              icon={<Zap className="w-3.5 h-3.5" strokeWidth={2.2} />}
              active={autoOn}
              title={t('nearby.autoTitle')}
              hint={t('nearby.autoHint')}
              ariaLabel={t('nearby.autoTitle')}
              onClick={() => { setAutoOn(v => { setAutoConnectEnabled(!v); return !v; }); }}
            />
            <DeviceModelSelector />
          </MotionSurface>
        )}
      </AnimatePresence>

      {/* WHY ISN'T MY DEVICE SHOWING? — the expandable truth about local
          networks. Collapsed it costs one line; expanded it answers the
          question support tickets are made of. */}
      {waiting && (
        <InlineDisclosure className="mt-2" testId="nearby-why-toggle" label={t('nearby.whyTitle')}>
                <ol className="mt-1.5 px-3.5 py-3 rounded-[12px] bg-apple-parchment/60 dark:bg-white/[0.03] border border-apple-divider/40 dark:border-white/[0.06]">
                  {(['why1', 'why2', 'why3', 'why4', 'why5'] as const).map((k, i) => (
                    <li key={k} className="flex items-start gap-2.5 py-1 text-[13px] font-medium text-apple-ink-muted dark:text-white/65 leading-snug">
                      <span className="shrink-0 w-4 h-4 mt-px rounded-full bg-apple-divider/50 dark:bg-white/[0.08] flex items-center justify-center text-[12px] font-medium text-apple-ink-muted dark:text-white/65 tnum" aria-hidden>{i + 1}</span>
                      {t(`nearby.${k}`)}
                    </li>
                  ))}
                  {/* The two controls that shape discovery live exactly where
                      someone debugging "why can't we see each other" will
                      look for them — inside the helper, not floating above
                      it as permanent clutter. */}
                  {/* Controls live in the main section now (see nearby-controls);
                      the helper stays pure help. */}
                </ol>
        </InlineDisclosure>
      )}

      {/* Incoming requests use the same image-led card as discovery. */}
      {overlayNode}
    </div>
  );
}
