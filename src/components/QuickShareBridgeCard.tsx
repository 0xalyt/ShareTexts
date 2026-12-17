import React, { useEffect, useState } from 'react';
import { Check, Download, Loader2, RefreshCw, Smartphone } from 'lucide-react';

import { useI18n } from '../lib/i18n';
import { quickShareBridge } from '../lib/quickShareBridge';
import { useQuickShareBridge } from '../lib/useQuickShareBridge';
import { StandardSwitch } from './StandardSwitch';
import { InlineDisclosure } from './ui/InlineDisclosure';

const HELPER_DOWNLOAD = '/downloads/sharetexts-quickshare-helper.zip';
const DOWNLOAD_STARTED_KEY = 'sharetext.quickshareBridge.downloadStarted.v1';

function readDownloadStarted() {
  try { return window.localStorage.getItem(DOWNLOAD_STARTED_KEY) === '1'; } catch { return false; }
}

function writeDownloadStarted() {
  try { window.localStorage.setItem(DOWNLOAD_STARTED_KEY, '1'); } catch { /* private mode */ }
}

function detectOs(): 'windows' | 'mac' | 'linux' {
  if (typeof navigator === 'undefined') return 'windows';
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = `${uaData?.platform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
  if (/win/i.test(platform)) return 'windows';
  if (/mac/i.test(platform)) return 'mac';
  return 'linux';
}

function isAndroidDevice() {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '');
}

function StepRow({ index, state, label, children }: {
  index: number;
  state: 'done' | 'active' | 'todo';
  label: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5" data-testid={`quickshare-step-${index}`} data-state={state}>
      <span
        aria-hidden
        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${
          state === 'done'
            ? 'bg-green-500 text-white dark:bg-green-600'
            : state === 'active'
              ? 'bg-interaction text-apple-ink dark:text-white'
              : 'border border-black/[0.14] text-apple-ink-muted dark:border-white/20 dark:text-white/50'
        }`}
      >
        {state === 'done' ? <Check className="h-3 w-3" strokeWidth={3} /> : state === 'active'
          ? <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" strokeWidth={2.6} />
          : index}
      </span>
      <div className="min-w-0 flex-1">
        <span className={`block text-[13.5px] leading-snug ${state === 'todo' ? 'text-apple-ink-muted dark:text-white/55' : 'font-medium text-apple-ink dark:text-white'}`}>
          {label}
        </span>
        {children}
      </div>
    </li>
  );
}

/** The native-interop onboarding card. It never pretends the browser owns
 * Quick Share: it explains the local helper once, then turns discovery,
 * visibility and receiving into ordinary ShareTexts controls.
 *
 * The setup is a live checklist, not a form: the browser already polls while
 * the card is open, so the moment the helper starts — or the reader allows
 * the network permission — the card flips to connected by itself. The status
 * line always answers exactly one question: what do I do right now. */
export function QuickShareBridgeCard({ headingLevel = 3 }: { headingLevel?: 2 | 3 }) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  const { t } = useI18n();
  const bridge = useQuickShareBridge();
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [visibilityFailed, setVisibilityFailed] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(readDownloadStarted);
  const [now, setNow] = useState(() => Date.now());
  const snapshot = bridge.snapshot;
  const connected = bridge.phase === 'connected' && !!snapshot;
  const onAndroid = isAndroidDevice();

  // While the card is open and unconnected, nudge a background probe gently:
  // the instant the helper starts, the card connects without another click.
  // In the prompt state the bridge refuses background probes on purpose — the
  // interactive click owns the browser prompt — so this costs no sockets.
  useEffect(() => {
    if (connected) return;
    const probe = window.setInterval(() => void quickShareBridge.connect(false), 5000);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { window.clearInterval(probe); window.clearInterval(clock); };
  }, [connected]);

  const connect = () => { void quickShareBridge.connect(true); };
  const changeVisibility = (next: boolean) => {
    if (visibilityBusy) return;
    setVisibilityFailed(false);
    setVisibilityBusy(true);
    void quickShareBridge.setVisible(next)
      .catch(() => setVisibilityFailed(true))
      .finally(() => setVisibilityBusy(false));
  };

  const checking = bridge.phase === 'checking';
  const awaitingPermission = checking && bridge.permission === 'prompt' && bridge.checkingSince !== null && now - bridge.checkingSince > 1200;
  const permissionIdle = bridge.phase === 'permission' && bridge.permission === 'prompt';

  const browserBlocked = !connected && bridge.permission === 'unsupported' && bridge.phase === 'missing';

  let body = t('quickshare.setup.body');
  if (onAndroid) body = t('quickshare.androidNote.body');
  else if (connected) body = snapshot.visible ? t('quickshare.connected.body') : t('quickshare.hidden.body');
  else if (bridge.permission === 'denied') body = t('quickshare.denied.body');
  else if (browserBlocked) body = t('quickshare.unsupported.body');

  // The one-line answer to "what do I do right now".
  let statusLine: string | null = null;
  if (!connected && !onAndroid && bridge.permission !== 'denied' && !browserBlocked) {
    if (awaitingPermission || permissionIdle) statusLine = t('quickshare.status.allowPermission');
    else if (checking) statusLine = downloadStarted ? t('quickshare.status.lookingForHelper') : t('quickshare.status.checkingPermission');
    else if (bridge.phase === 'missing') statusLine = downloadStarted ? t('quickshare.status.openStartFile') : t('quickshare.status.startWithDownload');
    else if (!downloadStarted) statusLine = t('quickshare.status.startWithDownload');
  }

  const downloadDone = downloadStarted || connected;
  const runState: 'done' | 'active' | 'todo' = connected ? 'done' : checking && downloadStarted ? 'active' : downloadDone ? 'active' : 'todo';
  const permissionRelevant = !connected && (bridge.permission === 'prompt' || bridge.permission === 'denied' || awaitingPermission || permissionIdle);
  const allowState: 'done' | 'active' | 'todo' = connected || bridge.permission === 'granted' || bridge.permission === 'unknown' ? 'done' : awaitingPermission || permissionIdle ? 'active' : 'todo';

  return (
    <section
      data-testid="quickshare-card"
      aria-label={t('quickshare.title')}
      className="w-full rounded-[20px] border border-black/[0.08] bg-white/65 p-4 text-left dark:border-white/10 dark:bg-white/[0.035]"
    >
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-interaction text-apple-ink dark:text-white" aria-hidden>
          <Smartphone className="h-4.5 w-4.5" strokeWidth={1.8} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <Heading className="text-[16px] font-medium leading-tight text-apple-ink dark:text-white">{t('quickshare.title')}</Heading>
            {connected && <span className="flex shrink-0 items-center gap-2">
              <span className="whitespace-nowrap text-[12px] font-medium text-apple-ink-muted dark:text-white/60">{t('quickshare.visible')}</span>
              <StandardSwitch
                checked={snapshot.visible}
                disabled={visibilityBusy}
                onChange={changeVisibility}
                ariaLabel={t('quickshare.visible')}
                testId="quickshare-visibility"
              />
            </span>}
          </div>
          <p className="mt-1.5 text-pretty text-[13.5px] leading-relaxed text-apple-ink-muted dark:text-white/65">{body}</p>
          {connected && <p className="mt-1 flex items-center gap-1.5 text-[13px] font-medium text-apple-ink dark:text-white" data-testid="quickshare-visible-name">
            {snapshot.visible && <span className="relative flex h-2 w-2" aria-hidden>
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-500 opacity-60 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-green-500" />
            </span>}
            {snapshot.deviceName}
          </p>}
          {visibilityFailed && <p role="alert" className="mt-2 text-[13px] text-red-600 dark:text-red-300">{t('quickshare.visibilityFailed')}</p>}

          {!connected && !onAndroid && <>
            <ol className="mt-3 flex flex-col gap-2.5">
              <StepRow index={1} state={downloadDone ? 'done' : 'active'} label={t('quickshare.step.download')}>
                {!downloadDone && <a
                  href={HELPER_DOWNLOAD}
                  download
                  data-testid="quickshare-download-helper"
                  onClick={() => {
                    setDownloadStarted(true);
                    writeDownloadStarted();
                    // Fire the first probe with the download click: the browser's
                    // network-permission prompt appears while the reader is busy
                    // extracting the zip, so it is already granted when the helper
                    // starts. One gesture, both halves of the setup in flight.
                    void quickShareBridge.connect(true);
                  }}
                  className="press mt-1.5 inline-flex min-h-11 items-center gap-2 rounded-full bg-apple-ink px-4 text-[13.5px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-night-900"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />{t(`quickshare.downloadFor.${detectOs()}`)}
                </a>}
              </StepRow>
              <StepRow index={2} state={runState} label={t('quickshare.step.run')} />
              {permissionRelevant && <StepRow index={3} state={allowState} label={t('quickshare.step.allow')} />}
            </ol>

            {statusLine && <p
              data-testid="quickshare-status-line"
              role="status"
              className={`mt-3 text-[13px] leading-snug ${awaitingPermission || permissionIdle ? 'font-medium text-apple-ink dark:text-white' : 'text-apple-ink-muted dark:text-white/60'}`}
            >
              {statusLine}
            </p>}

            {bridge.permission !== 'denied' && <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="quickshare-connect"
                disabled={checking}
                onClick={connect}
                className="press inline-flex min-h-11 items-center gap-2 rounded-full bg-apple-parchment px-4 text-[13.5px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-55 dark:bg-white/[0.08] dark:text-white"
              >
                {checking && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden />}
                {bridge.phase === 'missing' ? t('quickshare.retry') : awaitingPermission || permissionIdle ? t('quickshare.permissionAgain') : t('quickshare.connect')}
              </button>
            </div>}
          </>}

          <p className="mt-3 text-[12.5px] leading-relaxed text-apple-ink-muted dark:text-white/55">{t('quickshare.helperPrivacy')}</p>
          <InlineDisclosure
            label={t('quickshare.appleLabel')}
            testId="quickshare-apple-note-toggle"
            className="mt-1 -mx-2"
          >
            <p className="px-2 pb-1 text-[12.5px] leading-relaxed text-apple-ink-muted dark:text-white/55">{t('quickshare.appleNote')}</p>
          </InlineDisclosure>
        </div>
      </div>
    </section>
  );
}
