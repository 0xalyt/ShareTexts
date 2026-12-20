/**
 * HopSheet — My devices.
 *
 * One surface for the whole of Hop: link two devices (a code on one screen,
 * a camera on the other, four emoji on both), then send to them whenever.
 * What is sent waits in the mailbox until the other device opens ShareTexts.
 *
 * Every state is a complete still picture: the status of an item is a word
 * under it, never a colour or a motion alone.
 */
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { DeskComputer } from '../art/DeskComputer';
import { ArrowLeft, Copy, Download, FileText, Image as ImageIcon, RotateCcw, Undo2 } from 'lucide-react';
import { m } from 'motion/react';
import { AlloSymbol } from '../AlloSymbol';
import { Emoji } from '../Emoji';
import { MessageComposer } from '../MessageComposer';
import { ConfirmSheet } from '../ConfirmSheet';
import { Sheet } from '../ui/Sheet';
import { TactileButton } from '../TactileButton';
import { SystemAlert } from '../SystemAlert';
import { QrArt } from '../qr/QrArt';
import { useI18n } from '../../lib/i18n';
import { fmtTime } from '../../lib/format';
import { cn, formatBytes, sanitizeUrl } from '../../lib/utils';
import { hapticSuccess, hapticTap } from '../../lib/haptics';
import { useMotionPreference } from '../../lib/useMotionPreference';
import { useFocusTrap } from '../../lib/useFocusTrap';
import { ImageViewer } from '../ImageViewer';
import { isPreviewableAudioMime, isPreviewableImageMime, isPreviewableVideoMime } from '../../lib/mediaMeta';
import { DUR, EASE } from '../../lib/motion/tokens';
import './HopSheet.css';
import { HOP_EVENT, parseHopLink, readHopCache, sendHopOverRoom, type HopDevice, type HopLink } from '../../lib/hop/flag';
import { createTrackedObjectUrl, revokeTrackedObjectUrl } from '../../lib/objectUrlBlobs';
import { isInteractiveDragTarget, isInternalDragActive, onDragSessionReset, startFileDragOut, startTextDragOut } from '../../lib/dragOut';
import {
  HOP_MAX_BYTES, HopError, approve, autoCopiedId, autoCopy, beginInvite, clearStoredInvite, fileOf, findJoiner, joinLink, liveStoredInvite, markAllSeen,
  readStoredInvite, readStoredJoining, resumeJoin, retry, sendFile, sendText, setAutoCopy, startHop, subscribe, syncNow, timeline, unlink, withdraw,
  type HopEntry, type HopInvite, type HopJoin, type HopJoiner, type HopProblem,
} from '../../lib/hop/hop';

const QRScanner = lazy(() => import('../QRScanner').then((m) => ({ default: m.QRScanner })));

const HOP_AUTO_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;

function HopMediaPreview({
  entry,
  onSave,
  onReady,
}: {
  entry: HopEntry;
  onSave: (entry: HopEntry) => void;
  onReady?: () => void;
}) {
  const { t } = useI18n();
  const isImage = isPreviewableImageMime(entry.mime);
  const isVideo = isPreviewableVideoMime(entry.mime);
  const isAudio = isPreviewableAudioMime(entry.mime);
  const previewable = Boolean(entry.key) && (isImage || isVideo || isAudio);
  const needsTapToLoad = previewable && (entry.size ?? 0) > HOP_AUTO_PREVIEW_MAX_BYTES;
  const [inView, setInView] = useState(false);
  const [requested, setRequested] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const viewerTrap = useFocusTrap(viewerOpen, () => setViewerOpen(false));

  useEffect(() => {
    if (!previewable || inView) return;
    const node = slotRef.current;
    if (!node || typeof IntersectionObserver !== 'function') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [previewable, inView]);

  const shouldLoad = previewable && inView && (!needsTapToLoad || requested);

  useEffect(() => {
    if (!shouldLoad || !entry.key) return;
    let dead = false;
    let objectUrl: string | null = null;
    void fileOf(entry.key).then((blob) => {
      if (dead || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (!dead) setFailed(true); });
    return () => {
      dead = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [shouldLoad, entry.key]);

  if (!previewable || failed) return null;

  if (!url) {
    return (
      <div ref={slotRef} className={isAudio ? 'mt-2' : 'mb-2'}>
        {needsTapToLoad && !requested && (
          <button
            type="button"
            onClick={() => setRequested(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-black/[0.05] px-3 text-[13px] font-medium text-apple-ink hover:bg-black/[0.09] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.14] transition-colors"
          >
            {t('saved.view')}
          </button>
        )}
      </div>
    );
  }

  if (isImage) {
    return (
      <>
        <button
          type="button"
          onClick={() => setViewerOpen(true)}
          aria-label={t('viewer.open', { name: entry.name || t('hop.composer.attach') })}
          className="mb-2.5 block w-full overflow-hidden rounded-[12px] bg-black/5 dark:bg-white/5 cursor-zoom-in"
        >
          <img
            src={url}
            alt={entry.name || ''}
            draggable={false}
            onLoad={onReady}
            className="w-full h-auto max-h-60 object-contain st-img-edge block"
            onError={() => setFailed(true)}
          />
        </button>
        {viewerOpen && (
          <ImageViewer
            src={url}
            name={entry.name || t('hop.composer.attach')}
            size={entry.size}
            mimeType={entry.mime}
            onDownload={() => onSave(entry)}
            onClose={() => setViewerOpen(false)}
            trapRef={viewerTrap}
          />
        )}
      </>
    );
  }

  if (isVideo) {
    return (
      <div className="mb-2.5 overflow-hidden rounded-[12px] bg-black">
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          className="w-full h-auto max-h-60 object-contain bg-black block"
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  return (
    <div className="mt-2.5">
      <audio
        src={url}
        controls
        preload="metadata"
        className="w-full"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

type View = 'intro' | 'invite' | 'confirm' | 'joining' | 'scan' | 'home';
type DictKey = Parameters<ReturnType<typeof useI18n>['t']>[0];

const PROBLEM_KEY: Record<HopProblem, DictKey> = {
  UNSUPPORTED: 'hop.err.unsupported',
  OFFLINE: 'hop.err.offline',
  UNREACHABLE: 'err.unreachable',
  EXPIRED: 'hop.err.expired',
  USED: 'hop.err.used',
  MISMATCH: 'hop.err.mismatch',
  ALREADY_LINKED: 'hop.err.already',
  FULL: 'hop.err.full',
  TOO_BIG: 'hop.err.tooBig',
  STORAGE: 'hop.err.storage',
  WITHDRAWN: 'hop.err.withdrawn',
  UNKNOWN: 'hop.err.unknown',
};

const STATE_KEY: Record<NonNullable<HopEntry['state']>, DictKey> = {
  queued: 'hop.state.queued',
  sending: 'hop.state.sending',
  sent: 'hop.state.sent',
  delivered: 'hop.state.delivered',
  seen: 'hop.state.delivered',
  failed: 'hop.state.failed',
  paused: 'hop.state.failed',
  expired: 'hop.state.failed',
};

const problemOf = (err: unknown): HopProblem => (err instanceof HopError ? err.problem : 'UNKNOWN');
const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function HopSheet({
  open,
  onClose,
  incomingLink,
  sharedText,
  overRoom,
  onConsumed,
  onBack,
}: {
  open: boolean;
  onClose(): void;
  /** Opened from a live room: make a link and send it across the room itself. */
  overRoom?: boolean;
  /** A `#hop=` link this page was opened with: join straight away. */
  incomingLink?: HopLink | null;
  /** Text handed over by the OS share sheet: waits in the composer. */
  sharedText?: string | null;
  /** Called once the link or shared text has been taken, so it is not replayed. */
  onConsumed?(): void;
  onBack?(): void;
}) {
  const { t, lang } = useI18n();
  const reduced = useMotionPreference();
  const quiet = reduced || document.documentElement.dataset.motionIntent !== 'pointer';
  // First paint already tells the truth when a pairing is in flight: a fresh
  // mount after a reload must not open on "Link your devices" as if nothing
  // ever happened. Unfinished business outranks the finished kind — a wait
  // in flight first, then a live invite, then the devices already linked.
  const [view, setView] = useState<View>(() => {
    if (readStoredJoining()) return 'joining';
    if (readStoredInvite()) return 'invite';
    return readHopCache()?.devices.length ? 'home' : 'intro';
  });
  const [problem, setProblem] = useState<HopProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<HopDevice[]>(() => readHopCache()?.devices ?? []);
  const [invite, setInvite] = useState<HopInvite | null>(() => readStoredInvite());
  const [joiner, setJoiner] = useState<HopJoiner | null>(null);
  const [join, setJoin] = useState<HopJoin | null>(null);
  const [justLinked, setJustLinked] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [entries, setEntries] = useState<HopEntry[]>([]);
  const [hopFileUrls, setHopFileUrls] = useState<Record<string, string>>({});
  const hopFileUrlsRef = useRef<Record<string, string>>({});
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [askAutoCopy, setAskAutoCopy] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const prevViewRef = useRef<View | null>(null);
  const nearBottomRef = useRef(true);
  const dragDepthRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const linkCopyTimerRef = useRef<number | null>(null);
  const joinRef = useRef<HopJoin | null>(null);
  const joinAttempt = useRef(0);
  const activeAt = useRef(Date.now());
  const takenLink = useRef<HopLink | null>(null);
  // Set synchronously when this mount starts (or resumes) a pairing, so the
  // restore effect never races it with a second one.
  const pairingTouched = useRef(false);
  const restored = useRef(false);
  const [sentOverRoom, setSentOverRoom] = useState(false);
  const askedOverRoom = useRef(false);

  const fail = useCallback((err: unknown) => setProblem(problemOf(err)), []);

  /* The landing row and this sheet read the same cache, so they cannot disagree. */
  useEffect(() => {
    const sync = () => setDevices(readHopCache()?.devices ?? []);
    window.addEventListener(HOP_EVENT, sync);
    return () => window.removeEventListener(HOP_EVENT, sync);
  }, []);

  /* ── joining: this device opened or scanned a code ───────────────────── */
  // One wiring for both ways a wait begins: a fresh scan (joinLink) and a
  // remembered one picked back up (resumeJoin). A cancel or a second attempt
  // makes this one stale; its late answer must not move the screen.
  const runJoin = useCallback((machine: Promise<HopJoin>) => {
    const attempt = ++joinAttempt.current;
    const current = () => attempt === joinAttempt.current;
    setProblem(null);
    setJoin(null);
    setView('joining');
    machine
      .then((j) => {
        if (!current()) { j.cancel(); return null; }
        joinRef.current = j;
        // The clock starts when the machine does, not when the sheet mounted:
        // a stale `now` from an earlier render would show more time than the
        // wait really has, and the countdown's whole point is that its
        // numbers are the truth.
        setNow(Date.now());
        setJoin(j);
        return j.done;
      })
      .then((list) => {
        if (!list || !current()) return;
        joinRef.current = null;
        setDevices(list);
        setJustLinked(true);
        hapticSuccess();
        setView('home');
      })
      .catch((err) => {
        if (!current()) return;
        joinRef.current = null;
        fail(err);
        setView(readHopCache()?.devices.length ? 'home' : 'intro');
      });
  }, [fail]);

  const beginJoin = useCallback((link: HopLink) => {
    pairingTouched.current = true;
    runJoin(joinLink(link));
  }, [runJoin]);

  /* Leaving the wait is the joiner's decision to make — once, visibly, in
     the wait itself. Cancelling stops the poll, forgets the remembered wait
     and takes the request back from the mailbox (best-effort: what the
     network never hears, the invite's own sweep answers for). */
  const cancelJoin = useCallback(() => {
    joinAttempt.current += 1;
    joinRef.current?.cancel();
    joinRef.current = null;
    setJoin(null);
    setProblem(null);
    hapticTap();
    setView(readHopCache()?.devices.length ? 'home' : 'intro');
  }, []);

  useEffect(() => {
    // One link, one join: an effect that runs twice must not ask twice.
    if (!open || !incomingLink || takenLink.current === incomingLink) return;
    takenLink.current = incomingLink;
    onConsumed?.();
    beginJoin(incomingLink);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, incomingLink]);

  useEffect(() => {
    if (!open || !sharedText) return;
    setDraft((d) => d || sharedText);
    onConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sharedText]);

  /* Closing the sheet abandons nothing. The mailbox keeps a half-made link
     alive for the rest of the invite's life whether or not anyone watches,
     so resetting here never cancelled anything — it only hid reality, and
     reopened on a sheet that pretended the pairing never began. The wait
     state (and the engine's poll) survives the close; only the nested
     unlink question is folded away, because a half-open confirmation must
     not answer itself later. Escape stays deliberate: the waiting views
     carry their own "Stop waiting". */
  useEffect(() => {
    if (!open) {
      setConfirmUnlink(false);
      dragDepthRef.current = 0;
      setDragging(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) { prevViewRef.current = null; return; }
    if (prevViewRef.current !== null && prevViewRef.current !== view) {
      const raf = window.requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
      prevViewRef.current = view;
      return () => window.cancelAnimationFrame(raf);
    }
    prevViewRef.current = view;
  }, [open, view]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    if (linkCopyTimerRef.current !== null) window.clearTimeout(linkCopyTimerRef.current);
  }, []);

  /* A reloaded page is a fresh mount with amnesia: the link was stripped
     from the address bar on arrival, and the component state died with the
     last page. But the mailbox still holds the pairing, so the wait the
     initial paint already showed is wired back to the engine here — a join
     in flight first, then the live invite, whose circle is checked before
     it is trusted (a circle this device has since left makes debris of it). */
  useEffect(() => {
    if (!open || restored.current) return;
    restored.current = true;
    if (pairingTouched.current) return;
    const joining = readStoredJoining();
    if (joining) {
      pairingTouched.current = true;
      runJoin(resumeJoin(joining));
      return;
    }
    if (!readStoredInvite()) return;
    void liveStoredInvite().then((inv) => {
      if (inv) {
        if (pairingTouched.current) return;
        pairingTouched.current = true;
        setInvite(inv);
        setNow(Date.now());
        setView('invite');
      } else {
        // The first paint trusted the record; the truth says it belongs to a
        // circle this device no longer has. Falling back is the honest fix.
        setInvite(null);
        setView(readHopCache()?.devices.length ? 'home' : 'intro');
      }
    });
  }, [open, runJoin]);

  /* ── inviting: this device shows the code ────────────────────────────── */
  const showCode = useCallback((viaRoom = false, legacy = false) => {
    pairingTouched.current = true;
    setProblem(null);
    setBusy(true);
    setJoiner(null);
    setSentOverRoom(false);
    // A live invite this circle already minted is reused rather than doubled:
    // the mailbox honors every invite for its full life, so a second code
    // would only split the joiners across two waiting rooms.
    void (async () => (!legacy && await liveStoredInvite()) || await beginInvite(legacy))()
      .then((inv) => {
        // The room's channel carries the link when there is one; the code on
        // screen is still there for a device that missed it.
        setSentOverRoom(viaRoom && sendHopOverRoom(inv.link));
        setInvite(inv);
        setNow(Date.now());
        setView('invite');
      })
      .catch(fail)
      .finally(() => setBusy(false));
  }, [fail]);

  useEffect(() => {
    if (!overRoom) { askedOverRoom.current = false; return; }
    // One request, one invite: an effect that runs twice must not make two.
    if (!open || askedOverRoom.current) return;
    askedOverRoom.current = true;
    onConsumed?.();
    showCode(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, overRoom]);

  const expired = invite ? now >= invite.expiresAt : false;
  useEffect(() => {
    if (!open || view !== 'invite' || !invite || expired) return;
    let stopped = false;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const poll = window.setInterval(() => {
      findJoiner(invite)
        .then((found) => {
          if (stopped || !found) return;
          setJoiner(found);
          hapticTap();
          setView('confirm');
        })
        .catch(() => { /* offline for a moment: the next look tries again */ });
    }, 2000);
    return () => { stopped = true; window.clearInterval(tick); window.clearInterval(poll); };
  }, [open, view, invite, expired]);

  /* The joiner's countdown is honest arithmetic on a visible clock: when it
     reaches zero the poll really does stop, so the numbers are the truth. */
  useEffect(() => {
    if (!open || view !== 'joining' || !join) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [open, view, join]);

  const confirmMatch = useCallback(() => {
    if (!invite || !joiner) return;
    setBusy(true);
    approve(invite, joiner)
      .then((list) => {
        clearStoredInvite();
        setDevices(list);
        setJustLinked(true);
        hapticSuccess();
        setInvite(null);
        setJoiner(null);
        setView('home');
      })
      .catch((err) => {
        fail(err);
        // The joiner took the request back: there is nobody left to confirm,
        // so the sheet must not keep asking about the ghost. The invite itself
        // is still live — another device may still scan it — so the answer is
        // the waiting screen with the reason spelled out, not a dead question.
        if (problemOf(err) === 'WITHDRAWN') {
          setJoiner(null);
          setView('invite');
        }
      })
      .finally(() => setBusy(false));
  }, [invite, joiner, fail]);

  const rejectMatch = useCallback(() => {
    clearStoredInvite();
    setInvite(null);
    setJoiner(null);
    setProblem('MISMATCH');
    setView(readHopCache()?.devices.length ? 'home' : 'intro');
  }, []);

  /* "Stop waiting" ends this device's part in the invite. It cannot un-mint
     the code — the mailbox honors it until it runs out — and the copy does
     not pretend otherwise: it says what this device stops doing, nothing
     about the link. */
  const stopInvite = useCallback(() => {
    clearStoredInvite();
    setInvite(null);
    setJoiner(null);
    hapticTap();
    setView(readHopCache()?.devices.length ? 'home' : 'intro');
  }, []);

  /* ── home: the timeline ──────────────────────────────────────────────── */
  const reload = useCallback(() => {
    void timeline().then((list) => {
      setEntries(list);
      if (list.some((e) => e.dir === 'in' && !e.seen)) void markAllSeen();
    });
  }, []);

  const onHome = open && view === 'home';
  useEffect(() => {
    if (!onHome) return;
    startHop();
    reload();
    const off = subscribe(reload);
    void syncNow();
    activeAt.current = Date.now();
    // The mailbox is asked, not pushed to, so the question is how often.
    // Quickly while something is happening, then less and less: a sheet left
    // open on a desk should cost almost nothing.
    let timer = 0;
    const tick = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void syncNow();
      const idle = Date.now() - activeAt.current;
      timer = window.setTimeout(tick, idle < 30_000 ? 2500 : idle < 180_000 ? 10_000 : 60_000);
    };
    timer = window.setTimeout(tick, 2500);
    return () => { off(); window.clearTimeout(timer); };
  }, [onHome, reload]);

  /* Keep the newest item in view without yanking someone reading older items. */
  const lastEntry = entries[entries.length - 1];
  const lastId = lastEntry?.id;
  const lastDir = lastEntry?.dir;
  useEffect(() => {
    if (onHome) nearBottomRef.current = true;
  }, [onHome]);

  useEffect(() => {
    activeAt.current = Date.now();
    const el = listRef.current;
    if (!el) return;
    if (nearBottomRef.current || lastDir === 'out') {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
    }
  }, [lastId, lastDir, onHome]);

  useEffect(() => {
    const el = listRef.current;
    if (onHome && problem && el) el.scrollTop = el.scrollHeight;
  }, [onHome, problem]);

  // A pasted paragraph stays readable; the send and attachment controls stay
  // on the last line rather than moving to the middle of the growing field.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
  }, [draft, onHome]);

  const submit = useCallback(() => {
    const text = draft.trim();
    if (!text) return;
    setProblem(null);
    setJustLinked(false);
    setDraft('');
    hapticTap();
    sendText(text).catch((err) => { setDraft(text); fail(err); });
  }, [draft, fail]);

  const pickFiles = useCallback((files: FileList | null) => {
    setProblem(null);
    for (const file of Array.from(files ?? [])) void sendFile(file).catch(fail);
    if (fileRef.current) fileRef.current.value = '';
  }, [fail]);

  const runItemAction = useCallback(async (id: string, fn: () => Promise<void>) => {
    setBusyIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    try {
      await fn();
    } catch (err) {
      fail(err);
    } finally {
      setBusyIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, [fail]);

  const copy = useCallback(async (entry: HopEntry) => {
    if (!entry.text) return;
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopiedId(entry.id);
      hapticTap();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((id) => (id === entry.id ? null : id));
      }, 2000);
      // The one moment a person has shown they wanted this copied.
      if (entry.dir === 'in' && autoCopy() === 'unasked') setAskAutoCopy(true);
    } catch {
      setProblem('UNKNOWN');
    }
  }, []);

  const registerHopFileUrl = useCallback((entryKey: string, blob: Blob): string => {
    const existing = hopFileUrlsRef.current[entryKey];
    if (existing) return existing;
    const url = createTrackedObjectUrl(blob);
    hopFileUrlsRef.current = { ...hopFileUrlsRef.current, [entryKey]: url };
    setHopFileUrls(hopFileUrlsRef.current);
    return url;
  }, []);

  const clearHopFileUrls = useCallback(() => {
    const current = hopFileUrlsRef.current;
    if (Object.keys(current).length === 0) return;
    for (const url of Object.values(current) as string[]) {
      revokeTrackedObjectUrl(url);
    }
    hopFileUrlsRef.current = {};
    setHopFileUrls({});
  }, []);

  useEffect(() => clearHopFileUrls, [clearHopFileUrls]);

  useEffect(() => {
    if (!open) {
      clearHopFileUrls();
      return;
    }
    const activeKeys = new Set(entries.map((entry) => entry.key).filter(Boolean));
    let changed = false;
    const next: Record<string, string> = {};
    for (const [key, url] of Object.entries(hopFileUrlsRef.current) as [string, string][]) {
      if (activeKeys.has(key)) {
        next[key] = url;
      } else {
        revokeTrackedObjectUrl(url);
        changed = true;
      }
    }
    if (changed) {
      hopFileUrlsRef.current = next;
      setHopFileUrls(next);
    }
  }, [open, entries, clearHopFileUrls]);

  useEffect(() => onDragSessionReset(() => {
    dragDepthRef.current = 0;
    setDragging(false);
  }), []);

  const save = useCallback(async (entry: HopEntry) => {
    if (busyIds.has(entry.id)) return;
    await runItemAction(entry.id, async () => {
      const blob = entry.key ? await fileOf(entry.key) : null;
      if (!blob) { setProblem('UNKNOWN'); return; }
      hapticTap();
      const url = entry.key ? registerHopFileUrl(entry.key, blob) : createTrackedObjectUrl(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (entry.name || 'file').replace(/[\\/:*?"<>|]+/g, '_');
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (!entry.key) window.setTimeout(() => revokeTrackedObjectUrl(url), 30_000);
    });
  }, [busyIds, registerHopFileUrl, runItemAction]);

  const handleRetry = useCallback((id: string) => {
    if (busyIds.has(id)) return;
    setProblem(null);
    hapticTap();
    void runItemAction(id, () => retry(id));
  }, [busyIds, runItemAction]);

  const handleWithdraw = useCallback((id: string) => {
    if (busyIds.has(id)) return;
    setProblem(null);
    hapticTap();
    void runItemAction(id, () => withdraw(id));
  }, [busyIds, runItemAction]);

  const copyLink = useCallback(async () => {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      setLinkCopied(true);
      hapticTap();
      if (linkCopyTimerRef.current !== null) window.clearTimeout(linkCopyTimerRef.current);
      linkCopyTimerRef.current = window.setTimeout(() => {
        linkCopyTimerRef.current = null;
        setLinkCopied(false);
      }, 2000);
    } catch {
      setProblem('UNKNOWN');
    }
  }, [invite]);

  const doUnlink = useCallback(() => {
    // unlink() is built to finish whatever the network does — but if it
    // ever throws, the person still said yes twice: what must never happen
    // is the sheet silently staying exactly where it was.
    void unlink().catch(() => {}).finally(() => {
      clearHopFileUrls();
      setEntries([]);
      setDevices([]);
      setConfirmUnlink(false);
      setView('intro');
    });
  }, [clearHopFileUrls]);

  const alert = problem ? (
    <SystemAlert tone={problem === 'OFFLINE' ? 'warning' : 'danger'} icon={problem === 'OFFLINE' ? 'offline' : 'warning'} className="mt-4" compact>
      <span data-testid="hop-problem">{t(PROBLEM_KEY[problem], { size: formatBytes(HOP_MAX_BYTES, 0) })}</span>
    </SystemAlert>
  ) : null;

  const heading = (text: string) => (
    <div className="flex items-center gap-2">
      {onBack && <button type="button" onClick={onBack} data-testid="picker-back" aria-label={t('sharingPicker.title')} className="-ms-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-apple-ink-muted transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] dark:text-white/65 dark:hover:bg-white/[0.06]"><ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden /></button>}
      <h2 ref={titleRef} id="hop-title" tabIndex={-1} className="hop-heading pr-10 text-[24px] font-medium leading-tight tracking-[-0.025em] text-apple-ink focus:outline-none dark:text-white">{text}</h2>
    </div>
  );
  const body = (text: string) => (
    <p className="hop-body mt-3 text-[15px] leading-relaxed text-apple-ink-muted dark:text-white/60">{text}</p>
  );
  const fourEmoji = (list: string[]) => (
    <div className="hop-emoji my-8 flex items-center justify-center gap-3" data-testid="hop-emoji" role="img" aria-label={list.join(' ')}>
      {list.map((e, i) => (
        <span key={i} style={{ animationDelay: `${i * 40}ms` }} className="flex h-16 w-16 items-center justify-center rounded-[16px] bg-apple-parchment text-[34px] leading-none dark:bg-white/[0.06]"><Emoji char={e} size={40} /></span>
      ))}
    </div>
  );

  const matchCheck = (
    <m.span layoutId="hop-match-check" layout="position" transition={{ duration: quiet ? 0 : DUR.short / 1000, ease: EASE.out }} className="inline-flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden>
      <AlloSymbol name="check" size={18} />
    </m.span>
  );

  return (
    <>
    <Sheet open={open} onClose={onClose} labelledBy="hop-title" maxWidth={480} testId="hop-sheet" scroll="none">
      <div className="hop-surface flex min-h-0 flex-1 flex-col" data-hop-view={view} data-hop-quiet={quiet}>
        {view === 'intro' && (
          <div className="overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6 sm:pb-6" data-sheet-scroll>
            {heading(t('hop.intro.title'))}
            {body(t('hop.intro.body'))}
            <DeskComputer className="hop-desk mx-auto mt-5" onActivate={() => showCode()} label={t('hop.intro.show')} disabled={busy} />
            {alert}
            <div className="mt-5 flex flex-col gap-2">
              <TactileButton variant="primary" size="lg" className="w-full" onClick={() => showCode()} loading={busy} data-testid="hop-show-code">{t('hop.intro.show')}</TactileButton>
              <TactileButton variant="ghost" size="lg" className="w-full" onClick={() => { setProblem(null); setView('scan'); }} data-testid="hop-scan">{t('hop.intro.scan')}</TactileButton>
            </div>
            <details className="hop-privacy mt-6 border-t border-apple-divider/70 pt-2 text-[13px] text-apple-ink-muted dark:border-white/10 dark:text-white/60">
              <summary tabIndex={0} className="flex min-h-11 cursor-pointer items-center justify-between gap-3">{t('nav.privacy')}<AlloSymbol name="plus" size={16} /></summary>
              <p className="pb-2 leading-relaxed">{t('hop.intro.note')}</p>
            </details>
          </div>
        )}

        {view === 'invite' && invite && (
          <div className="overflow-y-auto overscroll-contain px-5 pb-5 text-center sm:px-6 sm:pb-6" data-sheet-scroll>
            <div className="text-start">
              {heading(sentOverRoom ? t('hop.room.sentTitle') : t('hop.invite.title'))}
              {body(sentOverRoom ? t('hop.room.sentBody') : t('hop.invite.body'))}
            </div>
            <div className={cn('mx-auto mt-8 w-fit rounded-[24px] border border-apple-divider/70 bg-white p-4 dark:border-white/10 dark:bg-[#e9e9ec]', expired && 'opacity-30')} data-testid="hop-qr" data-hop-link={invite.link}>
              <QrArt value={invite.link} size={232} label={t('hop.invite.title')} logo={!invite.hybrid} />
            </div>
            <p className="mt-4 text-[14px] font-medium text-apple-ink dark:text-white" role="status">
              {expired ? t('hop.invite.expired') : t('hop.invite.waiting')}
            </p>
            {!expired && (
              <p className="mt-1 text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">{t('hop.invite.left', { time: clock(invite.expiresAt - now) })}</p>
            )}
            {alert}
            <div className="mt-5 flex flex-col gap-3">
              {expired ? (
                <TactileButton variant="primary" size="lg" className="w-full" onClick={() => showCode()} loading={busy}>{t('hop.invite.again')}</TactileButton>
              ) : (
                <>
                  <TactileButton variant="secondary" size="lg" className="w-full" onClick={copyLink} data-testid="hop-copy-link" disabled={busy}>
                    {/* stable-width crossfading swap — same pattern as the send
                        screen's copy-code feedback: both states share one grid
                        cell so the confirmation never moves layout */}
                    <span className="inline-grid items-center justify-items-center">
                      <span aria-hidden={linkCopied || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', linkCopied ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100')}>{t('hop.invite.copy')}</span>
                      <span aria-hidden={!linkCopied || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-2 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', linkCopied ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0')}>{t('action.copied')}</span>
                    </span>
                  </TactileButton>
                  {invite.hybrid && (
                    <TactileButton variant="secondary" size="lg" className="w-full" onClick={() => showCode(sentOverRoom, true)} loading={busy} data-testid="hop-legacy-link">
                      {t('hop.invite.legacy')}
                    </TactileButton>
                  )}
                  {/* Closing the sheet no longer ends the wait — reality does
                      not — so leaving it has to be a choice that is named. */}
                  <TactileButton variant="ghost" size="lg" className="w-full" onClick={stopInvite} data-testid="hop-stop-invite">
                    {t('hop.stopWaiting')}
                  </TactileButton>
                </>
              )}
            </div>
          </div>
        )}

        {view === 'confirm' && joiner && (
          <div className="overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6 sm:pb-6" data-sheet-scroll>
            {heading(t('hop.confirm.title'))}
            {body(t('hop.confirm.body'))}
            {fourEmoji(joiner.emoji)}
            {alert}
            <div className="flex flex-col gap-3">
              <TactileButton variant="primary" size="lg" className="w-full" icon={matchCheck} onClick={confirmMatch} loading={busy} data-testid="hop-match">{t('hop.confirm.yes')}</TactileButton>
              <TactileButton variant="secondary" size="lg" className="w-full" onClick={rejectMatch} disabled={busy} data-testid="hop-no-match">{t('hop.confirm.no')}</TactileButton>
            </div>
          </div>
        )}

        {view === 'joining' && (
          <div className="overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6 sm:pb-6" data-sheet-scroll>
            {heading(join ? t('hop.join.title') : t('hop.join.starting'))}
            {join ? (
              <>
                {body(t('hop.join.body'))}
                {fourEmoji(join.emoji)}
                <p className="text-center text-[14px] font-medium text-apple-ink-muted dark:text-white/60" role="status">{t('hop.invite.waiting')}</p>
                {/* Nobody can see whether the other device is still there —
                    the mailbox offers no such signal — so the wait says how
                    long it lasts instead of implying company it cannot
                    vouch for, and the way out is a button, not a guess. */}
                <p className="mt-1 text-center text-[13px] tabular-nums text-apple-ink-muted dark:text-white/65">
                  {t('hop.join.left', { time: clock(join.deadline - now) })}
                </p>
              </>
            ) : (
              <div className="my-6 flex items-center justify-center gap-3" role="status" aria-busy="true" aria-label={t('hop.join.starting')}>
                {[0, 1, 2, 3].map((i) => <span key={i} className={cn('h-16 w-16 rounded-[16px] bg-apple-parchment dark:bg-white/[0.06]', !quiet && 'animate-pulse')} />)}
              </div>
            )}
            <div className="mt-5 flex flex-col gap-3">
              <TactileButton variant="ghost" size="lg" className="w-full" onClick={cancelJoin} data-testid="hop-cancel-join">
                {t('hop.stopWaiting')}
              </TactileButton>
            </div>
          </div>
        )}

        {view === 'scan' && (
          <div className="overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6 sm:pb-6" data-sheet-scroll>
            {heading(t('hop.scan.title'))}
            {body(t('hop.scan.body'))}
            <div className="mt-5 overflow-hidden rounded-[16px] bg-apple-parchment dark:bg-white/[0.06]">
              <Suspense fallback={<div className="aspect-square w-full" aria-hidden />}>
                <QRScanner
                  unavailableMessage={t('hop.scan.noCamera')}
                  onScan={(text) => {
                    const link = parseHopLink(text);
                    if (link) beginJoin(link);
                    else { setProblem('UNKNOWN'); setView('intro'); }
                  }}
                  onErrorFallback={() => setView('intro')}
                />
              </Suspense>
            </div>
            <TactileButton variant="secondary" size="lg" className="mt-4 w-full" onClick={() => showCode()} loading={busy}>{t('hop.intro.show')}</TactileButton>
            <TactileButton variant="ghost" size="lg" className="mt-2 w-full" onClick={() => setView(devices.length ? 'home' : 'intro')}>{t('action.cancel')}</TactileButton>
          </div>
        )}

        {view === 'home' && (
          <div
            className="flex min-h-0 flex-1 flex-col"
            onDragEnter={(ev) => {
              if (isInternalDragActive() || !ev.dataTransfer?.types?.includes('Files')) return;
              ev.preventDefault();
              dragDepthRef.current += 1;
              setDragging(true);
            }}
            onDragOver={(ev) => {
              if (isInternalDragActive() || !ev.dataTransfer?.types?.includes('Files')) return;
              ev.preventDefault();
              ev.dataTransfer.dropEffect = 'copy';
            }}
            onDragLeave={() => {
              if (dragDepthRef.current === 0) return;
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) setDragging(false);
            }}
            onDrop={(ev) => {
              if (isInternalDragActive() || !ev.dataTransfer?.files?.length) return;
              ev.preventDefault();
              dragDepthRef.current = 0;
              setDragging(false);
              pickFiles(ev.dataTransfer.files);
            }}
          >
            <div className="shrink-0 px-5 sm:px-6">
              {heading(t('hop.title'))}
              <ul className="hop-devices mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[14px] leading-relaxed text-apple-ink-muted dark:text-white/60" data-testid="hop-devices">
                {devices.map((d) => (
                  <li key={d.deviceId} className="min-w-0 break-words [overflow-wrap:anywhere]">
                    {d.label || t('hop.devices.unnamed')}
                  </li>
                ))}
              </ul>
              <div className="-mx-2 mt-1 flex flex-wrap items-center justify-between gap-x-4">
                <button
                  type="button"
                  onClick={() => showCode()}
                  disabled={busy}
                  data-testid="hop-add"
                  className="hop-action inline-flex min-h-[44px] items-center gap-2 rounded-[12px] px-2 text-[13px] font-medium text-ember-ink transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] dark:text-ember dark:hover:bg-white/[0.06]"
                >
                  <AlloSymbol name="plus" size={16} />
                  {t('hop.devices.add')}
                </button>
                <button type="button" onClick={() => setConfirmUnlink(true)} aria-haspopup="dialog" aria-expanded={confirmUnlink} data-testid="hop-unlink" className="hop-action min-h-[44px] rounded-[12px] px-2 text-[13px] text-apple-ink-muted transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] dark:text-white/60 dark:hover:bg-white/[0.06]">
                  {t('hop.unlink')}
                </button>
              </div>
              {justLinked && (
                <p className="mt-2 inline-flex items-center gap-2 text-[14px] text-status-success" role="status" data-testid="hop-linked">{matchCheck}{t('hop.linked')}</p>
              )}
            </div>

            <div
              ref={listRef}
              onScroll={(ev) => {
                const el = ev.currentTarget;
                nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
              className={cn(
                'hop-timeline relative min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-apple-divider/70 px-5 py-6 transition-colors dark:border-white/10 sm:px-6',
                dragging && 'bg-ember/[0.04] ring-2 ring-inset ring-ember/50',
              )}
              data-sheet-scroll
              data-testid="hop-timeline"
              role="region"
              aria-label={t('hop.title')}
            >
              {dragging && (
                <div className="pointer-events-none sticky top-0 z-10 mb-3 flex justify-center">
                  <span className="rounded-full bg-ember px-3 py-1 text-[12px] font-medium text-white shadow-sm">
                    {t('hop.composer.attach')}
                  </span>
                </div>
              )}
              {entries.length === 0 && (
                <div className="flex h-full flex-col items-center justify-center px-2 py-6 text-center">
                  {!justLinked && <p className="text-[15px] font-medium text-apple-ink-muted dark:text-white/65">{t('hop.empty.title')}</p>}
                </div>
              )}
              <ul className={cn('flex flex-col gap-4', entries.length === 0 && 'sr-only')} role="log" aria-live="polite" aria-relevant="additions">
                {entries.map((e) => {
                    const mine = e.dir === 'out';
                    const failed = e.state === 'failed' || e.state === 'paused' || e.state === 'expired';
                    const inFlight = mine && (e.state === 'queued' || e.state === 'sending');
                    const isText = e.text !== undefined;
                    const isPhoto = e.kind === 'photo';
                    const isBusy = busyIds.has(e.id);
                    const safeLink = e.kind === 'link' && typeof e.text === 'string' ? sanitizeUrl(e.text) : null;
                    const fileUrl = !isText && e.key ? hopFileUrls[e.key] : undefined;
                    const canDragFile = !isText && Boolean(fileUrl);
                    const canDrag = isText ? Boolean(e.text) : canDragFile;
                    return (
                      <li key={`${e.dir}:${e.id}`} className={cn('flex flex-col', mine ? 'items-end' : 'items-start')} data-testid={mine ? 'hop-out' : 'hop-in'} data-state={e.state}>
                        <div
                          draggable={canDragFile}
                          onDragStart={(ev) => {
                            if (!canDrag || isInteractiveDragTarget(ev.target)) return;
                            if (isText) {
                              startTextDragOut(ev, { text: e.text || '', url: safeLink });
                            } else if (fileUrl) {
                              startFileDragOut(ev, { url: fileUrl, name: e.name || 'file', mimeType: e.mime });
                            }
                          }}
                          className={cn(
                            'hop-message min-w-0 max-w-[88%] rounded-[16px] px-4 py-3 text-[15px] leading-relaxed text-apple-ink transition-opacity dark:text-white',
                            !isText && fileUrl && 'cursor-grab active:cursor-grabbing',
                            mine ? 'bg-message-sent' : 'border border-apple-divider/70 bg-white dark:border-white/10 dark:bg-white/[0.06]',
                            inFlight && 'opacity-85',
                            failed && 'ring-1 ring-status-danger/35',
                          )}
                        >
                          {isText ? (
                            safeLink
                              ? <a href={safeLink} target="_blank" rel="noopener noreferrer" className="st-verbatim break-all underline decoration-ember/50 underline-offset-2">{e.text}</a>
                              : <p className="st-verbatim whitespace-pre-wrap break-words" dir="auto">{e.text}</p>
                          ) : (
                            <div>
                              {!mine && (isPreviewableImageMime(e.mime) || isPreviewableVideoMime(e.mime)) && (
                                <HopMediaPreview
                                  entry={e}
                                  onSave={(item) => { void save(item); }}
                                  onReady={() => {
                                    const el = listRef.current;
                                    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight;
                                  }}
                                />
                              )}
                              <div className="flex items-center gap-3">
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-black/[0.05] dark:bg-white/10">
                                  {isPhoto ? <ImageIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden /> : <FileText className="h-4 w-4" strokeWidth={1.5} aria-hidden />}
                                </span>
                                <span className="min-w-0">
                                  <span className="block truncate font-medium" dir="auto">{e.name || t('hop.composer.attach')}</span>
                                  <span className="block text-[12px] tabular-nums text-apple-ink-muted dark:text-white/65">{formatBytes(e.size)}</span>
                                </span>
                              </div>
                              {!mine && isPreviewableAudioMime(e.mime) && <HopMediaPreview entry={e} onSave={(item) => { void save(item); }} />}
                            </div>
                          )}
                        </div>
                        <div className={cn('mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] tabular-nums text-apple-ink-muted dark:text-white/65', mine && 'justify-end')}>
                          <span className={cn(failed && 'font-medium text-status-danger')}>
                            {mine
                              ? t(STATE_KEY[e.state ?? 'queued'])
                              : e.id === autoCopiedId() ? t('hop.autocopy.done') : e.from ? t('hop.from', { device: e.from }) : t('hop.devices.unnamed')}
                            {' · '}{fmtTime(lang, e.at)}
                          </span>
                          {!mine && isText && (
                            <button type="button" onClick={() => void copy(e)} data-testid="hop-copy" className="-my-1.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 font-medium text-ember-ink transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] dark:text-ember dark:hover:bg-white/[0.06]">
                              <span className="inline-grid items-center justify-items-center">
                                <span aria-hidden={copiedId === e.id || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-1.5 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', copiedId === e.id ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100')}>
                                  <Copy className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />{t('action.copy')}
                                </span>
                                <span aria-hidden={copiedId !== e.id || undefined} className={cn('col-start-1 row-start-1 flex items-center gap-1.5 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none', copiedId === e.id ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0')}>
                                  <AlloSymbol name="check" size={14} />{t('action.copied')}
                                </span>
                              </span>
                            </button>
                          )}
                          {!mine && !isText && (
                            <button type="button" onClick={() => void save(e)} disabled={isBusy} data-testid="hop-save" className="-my-1.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 font-medium text-ember-ink transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] disabled:opacity-50 dark:text-ember dark:hover:bg-white/[0.06]">
                              <Download className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />{t('action.save')}
                            </button>
                          )}
                          {mine && failed && (
                            <button type="button" onClick={() => handleRetry(e.id)} disabled={isBusy} className="-my-1.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 font-medium text-ember-ink transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] disabled:opacity-50 dark:text-ember dark:hover:bg-white/[0.06]">
                              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />{t('action.retry')}
                            </button>
                          )}
                          {mine && e.state !== 'delivered' && e.state !== 'seen' && (
                            <button type="button" onClick={() => handleWithdraw(e.id)} disabled={isBusy} data-testid="hop-withdraw" className="-my-1.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 font-medium transition-[color,background-color,transform] hover:bg-black/[0.04] active:scale-[0.96] disabled:opacity-50 dark:hover:bg-white/[0.06]">
                              <Undo2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden />{t('hop.withdraw')}
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
              </ul>
              {askAutoCopy && (
                <div className="mt-4 rounded-[16px] bg-apple-parchment p-4 dark:bg-white/[0.06]" data-testid="hop-autocopy-ask">
                  <p className="text-pretty text-[14px] font-medium text-apple-ink dark:text-white">{t('hop.autocopy.ask')}</p>
                  <div className="mt-3 flex gap-2">
                    <TactileButton variant="primary" size="sm" onClick={() => { setAutoCopy(true); setAskAutoCopy(false); }} data-testid="hop-autocopy-yes">{t('hop.autocopy.yes')}</TactileButton>
                    <TactileButton variant="ghost" size="sm" onClick={() => { setAutoCopy(false); setAskAutoCopy(false); }}>{t('hop.autocopy.no')}</TactileButton>
                  </div>
                </div>
              )}
              {alert}
            </div>

            <form
              className="hop-composer flex shrink-0 items-end gap-2 border-t border-apple-divider/70 px-5 pb-4 pt-4 dark:border-white/10 sm:px-6 sm:pb-6"
              onSubmit={(ev) => { ev.preventDefault(); submit(); }}
              data-sheet-no-drag
            >
              <input ref={fileRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(ev) => pickFiles(ev.target.files)} data-testid="hop-file" />
              <button type="button" onClick={() => fileRef.current?.click()} aria-label={t('hop.composer.attach')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-apple-divider/70 bg-white text-apple-ink shadow-sm transition-[color,background-color,transform] hover:bg-apple-parchment active:scale-[0.96] dark:border-white/[0.08] dark:bg-apple-tile-2 dark:text-white dark:hover:bg-apple-tile-3">
                <AlloSymbol name="plus" size={20} />
              </button>
              <div className="relative min-w-0 flex-1 rounded-[24px] st-lens st-lens-quiet focus-within:ring-2 focus-within:ring-focus/25">
                <MessageComposer
                  inputRef={inputRef}
                  input={{
                    value: draft,
                    onChange: (ev) => setDraft(ev.target.value),
                    onPaste: (ev) => {
                      if (ev.clipboardData?.files?.length) {
                        ev.preventDefault();
                        pickFiles(ev.clipboardData.files);
                      }
                    },
                    onKeyDown: (ev) => {
                      if (ev.key === 'Enter' && !ev.shiftKey && !window.matchMedia('(pointer: coarse)').matches && !ev.nativeEvent.isComposing && ev.nativeEvent.keyCode !== 229) { ev.preventDefault(); submit(); }
                    },
                    placeholder: t('hop.composer.placeholder'),
                    'aria-label': t('hop.composer.placeholder'),
                    'data-testid': 'hop-input',
                  }}
                  onSend={submit}
                  sendDisabled={!draft.trim()}
                  sendLabel={t('hop.send')}
                  sendTestId="hop-send"
                />
              </div>
            </form>
          </div>
        )}
      </div>
    </Sheet>
    <ConfirmSheet
      open={open && confirmUnlink}
      title={t('hop.unlink')}
      body={t('hop.unlink.hint')}
      confirmLabel={t('hop.unlink')}
      cancelLabel={t('action.cancel')}
      onConfirm={doUnlink}
      onCancel={() => setConfirmUnlink(false)}
    />
    </>
  );
}

export default HopSheet;
