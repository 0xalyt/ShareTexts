import React, { useState } from 'react';
import { Download, RefreshCw, Smartphone } from 'lucide-react';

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

/** The native-interop onboarding card. It never pretends the browser owns
 * Quick Share: it explains the local helper once, then turns discovery,
 * visibility and receiving into ordinary ShareTexts controls. */
export function QuickShareBridgeCard({ headingLevel = 3 }: { headingLevel?: 2 | 3 }) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  const { t } = useI18n();
  const bridge = useQuickShareBridge();
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [visibilityFailed, setVisibilityFailed] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(readDownloadStarted);
  const snapshot = bridge.snapshot;
  const connected = bridge.phase === 'connected' && !!snapshot;

  const connect = () => { void quickShareBridge.connect(true); };
  const changeVisibility = (next: boolean) => {
    if (visibilityBusy) return;
    setVisibilityFailed(false);
    setVisibilityBusy(true);
    void quickShareBridge.setVisible(next)
      .catch(() => setVisibilityFailed(true))
      .finally(() => setVisibilityBusy(false));
  };

  let body = t('quickshare.setup.body');
  if (bridge.permission === 'unsupported') body = t('quickshare.unsupported.body');
  else if (bridge.permission === 'denied') body = t('quickshare.denied.body');
  else if (bridge.phase === 'permission') body = t('quickshare.permission.body');
  else if (bridge.phase === 'checking') body = t('quickshare.checking');
  else if (connected) body = snapshot.visible ? t('quickshare.connected.body') : t('quickshare.hidden.body');
  else if (bridge.phase === 'missing') body = t('quickshare.missing.body');
  else if (downloadStarted) body = t('quickshare.downloaded.body');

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
          {connected && <p className="mt-1 text-[13px] font-medium text-apple-ink dark:text-white" data-testid="quickshare-visible-name">{snapshot.deviceName}</p>}
          {visibilityFailed && <p role="alert" className="mt-2 text-[13px] text-red-600 dark:text-red-300">{t('quickshare.visibilityFailed')}</p>}

          {!connected && bridge.permission !== 'unsupported' && <div className="mt-3 flex flex-wrap items-center gap-2">
            <a
              href={HELPER_DOWNLOAD}
              download
              data-testid="quickshare-download-helper"
              onClick={() => { setDownloadStarted(true); writeDownloadStarted(); }}
              className="press inline-flex min-h-11 items-center gap-2 rounded-full bg-apple-ink px-4 text-[13.5px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white dark:text-night-900"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />{t('quickshare.downloadHelper')}
            </a>
            <button
              type="button"
              data-testid="quickshare-connect"
              disabled={bridge.phase === 'checking'}
              onClick={connect}
              className="press inline-flex min-h-11 items-center gap-2 rounded-full bg-apple-parchment px-4 text-[13.5px] font-medium text-apple-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-55 dark:bg-white/[0.08] dark:text-white"
            >
              {bridge.phase === 'checking' && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden />}
              {bridge.phase === 'missing' ? t('quickshare.retry') : t('quickshare.connect')}
            </button>
          </div>}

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
