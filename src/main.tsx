import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import { LazyMotion, MotionConfig } from 'motion/react';
import { injectSpeedInsights } from '@vercel/speed-insights';
import App, { prepareReadingRoute } from './App.tsx';
import { loadMotionFeatures } from './lib/motionFeatureLoader';
import { installDiagGlobal, diag } from './lib/diag';
import { prewarmSignaling, signalingHttpBaseForTelemetry } from './lib/socket';
import { productEvent } from './lib/telemetry';
import { initInstallCapture } from './lib/pwaInstall';
import { applyGlassPreference, applyPlatformType } from './lib/device';
import { initMotionIntent } from './lib/motionIntent';
import { bootLocale, ensureLocale } from './lib/i18n';
import './index.css';
import './styles/apple-dna.css';

// Product telemetry: one anonymous page_view per load (see lib/telemetry.ts
// for the privacy contract — event names only, no payloads, whitelist both ends).
(window as unknown as { __stSignalingHttpBase?: () => string | null }).__stSignalingHttpBase = signalingHttpBaseForTelemetry;
productEvent('product.page_view');
// Load the privacy-safe insights collector off the critical first-paint path.
void import('./lib/insights').then(m => m.initInsights()).catch(() => {});
// Initialize Vercel Speed Insights for performance monitoring
injectSpeedInsights();

// Lifecycle diagnostics for the signaling/transfer journey — read them via
// window.__sharetextDiag.snapshot() when a connect or transfer fails.
installDiagGlobal();

// The glass material has a floor: a low-memory or low-core phone (or the
// user's own switch) gets solid fills instead of a backdrop blur, before the
// first paint so nothing flashes from glass to solid.
applyGlassPreference();
// SF first on Apple, Inter everywhere else (§2e) — decided before first paint.
applyPlatformType();
initMotionIntent();

// ── Stale-chunk recovery (B31) ────────────────────────────────────────────
// Every deploy replaces the hashed chunks. A tab that was opened before the
// deploy still holds the old HTML, so its first lazy import (Scan QR, the
// Room, Settings) asks for a file the server no longer has and the dynamic
// import rejects — the screen dies with a console error and no way back.
// One reload fixes it, because the reload fetches the new HTML and its asset
// map. The sessionStorage stamp keeps a genuinely broken build from looping:
// at most one automatic reload per 10 s.
const CHUNK_RELOAD_KEY = 'sharetext.chunkReloadAt';
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Unable to preload|Failed to fetch/i;

function reloadForFreshChunks(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (Number.isFinite(last) && Date.now() - last < 10_000) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Private mode or storage disabled: reload anyway. The worst case is a
    // loop only if the new build is broken too, which a person can see.
  }
  window.location.reload();
  return true;
}

// A network drop is not a stale deploy. The reload cure is correct only when
// the server genuinely answers with a NEW asset map — but a dropped connection
// produces the exact same import rejection, and reloading then navigates into
// the browser's offline error page, taking the open room and every in-flight
// transfer with it (the reliability probe's chrome-error crash). Confirm the
// shell is reachable before treating a chunk failure as staleness; when the
// network is the problem, the import rejection falls to each feature's own
// fallback path (integrity re-hashes on another path, screens show their
// retry state) and the room survives.
async function confirmStaleBuild(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    // The cache-busting query defeats the service worker's cache fallback:
    // network-first revalidation of the plain shell URL could answer from
    // cache while the network is down and disguise a drop as staleness. An
    // unseen URL has no cache entry, so the probe tells the truth.
    const probe = await fetch(`/index.html?chunkprobe=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
    return probe.ok;
  } catch {
    return false;
  }
}

function recoverFromChunkFailure(message: string): void {
  void confirmStaleBuild().then((stale) => {
    if (!stale) {
      diag('ui.chunk_network_drop', false, message.slice(0, 200));
      return;
    }
    diag('ui.stale_chunk', false, 'reloading for a fresh asset map');
    reloadForFreshChunks();
  });
}

// Vite's own event: fires exactly when a preloaded/imported chunk 404s.
window.addEventListener('vite:preloadError', (e) => {
  (e as Event & { preventDefault(): void }).preventDefault();
  recoverFromChunkFailure('vite preload error');
});

// Toughness net: unhandled promise rejections and window errors are logged
// into the same diag ring the diagnostics panel reads. The app keeps working
// (React boundaries cover render crashes); this makes the failure visible
// and debuggable instead of silently swallowed — zero-error means SEEING
// every error, not pretending none happen.
// A rejected dynamic import that Vite did not wrap (some browsers, some
// import shapes) takes the same recovery path as vite:preloadError.
window.addEventListener('unhandledrejection', (e) => {
  const reason = e.reason as { message?: string } | string | undefined;
  const message = typeof reason === 'string' ? reason : reason?.message ?? '';
  if (CHUNK_ERROR.test(message)) {
    e.preventDefault();
    recoverFromChunkFailure(message);
    return;
  }
  diag('ui.unhandled_rejection', false, String(e.reason).slice(0, 300));
});
window.addEventListener('error', (e) => {
  diag('ui.window_error', false, `${e.message?.slice(0, 200) ?? 'error'} @ ${e.filename?.split('/').pop() ?? '?'}:${e.lineno ?? '?'}`);
});

// Prewarm the signaling transport in the background so creating a room (or
// joining with a code) skips the cold TLS/upgrade handshake when the user
// finally commits. The connection is reused as-is by both flows.
prewarmSignaling();
void import('./lib/deviceProfile').then(m => m.detectLocalDeviceProfileAsync()).catch(() => {});

// The room wire protocol stays out of the first-paint preload path, but it
// should still be ready before intent. Warm it after the document has loaded
// and the browser has had a quiet beat; Save-Data users pay only on demand.
if (import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    window.setTimeout(() => {
      const warm = () => { void import('./lib/webrtc').catch(() => {}); };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (ric) ric(warm, { timeout: 1500 });
      else warm();
    }, 1200);
  }, { once: true });
}

// Listen for the browser's install offer from the very first tick: Chromium
// can fire beforeinstallprompt well before React mounts the nudge, and an
// offer that arrives unattended is an offer we can never show again.
initInstallCapture();

// ── First paint waits for the words ──────────────────────────────────────
// English is in the entry chunk; the other ten dictionaries are chunks of
// their own (P7 STEP 1b). Mounting before the right one lands would paint the
// whole screen in English and then swap it — the flash this load exists to
// prevent. The fetch starts here, at module evaluation, so it overlaps every
// other boot task rather than following them.
const bootDict = ensureLocale(bootLocale());

function mount() {
  // Dev-only primitive gallery (DESIGN.md §18, step 2g): /__kit renders every
  // control in light and dark so a change can be looked at in one place. The
  // import is inside `import.meta.env.DEV`, so a production build contains no
  // branch and no chunk for it.
  const kitRoot = document.getElementById('root')!;
  const kitPath = import.meta.env.DEV && window.location.pathname.startsWith('/__kit');
  if (!kitPath) {
    // React owns #root and clears everything inside it. The shell is document
    // chrome, not React content: move it out first so it can crossfade away
    // after React commits instead of vanishing with the root container.
    const shell = document.getElementById('loading-shell');
    if (shell?.parentElement === kitRoot) document.body.insertBefore(shell, kitRoot);
  }
  if (import.meta.env.DEV && window.location.pathname === '/__kit/art') {
    void import('./dev/ArtPage').then(({ ArtPage }) => {
      createRoot(kitRoot).render(<StrictMode><ArtPage /></StrictMode>);
    });
  } else if (import.meta.env.DEV && window.location.pathname === '/__kit/form') {
    void import('./dev/FormStatesPage').then(({ FormStatesPage }) => {
      createRoot(kitRoot).render(<StrictMode><FormStatesPage /></StrictMode>);
    });
  } else if (import.meta.env.DEV && window.location.pathname === '/__kit/states') {
    void import('./dev/StatesPage').then(({ StatesPage }) => {
      createRoot(kitRoot).render(<StrictMode><StatesPage /></StrictMode>);
    });
  } else if (import.meta.env.DEV && window.location.pathname === '/__kit') {
    void import('./dev/KitPage').then(({ KitPage }) => {
      createRoot(kitRoot).render(<StrictMode><KitPage /></StrictMode>);
    });
  } else
  createRoot(kitRoot).render(
    <StrictMode>
      {/* Respect prefers-reduced-motion: JS-driven animations (hero demo,
          message cards, code digits) are disabled when the user asks for it. */}
      <LazyMotion features={loadMotionFeatures} strict>
        <MotionConfig reducedMotion="user">
          <App />
        </MotionConfig>
      </LazyMotion>
    </StrictMode>,
  );

}

const readingRoute = document.documentElement.classList.contains('reading-type')
  ? prepareReadingRoute(location.pathname)
  : undefined;
void Promise.all([bootDict, readingRoute?.catch(() => {})]).then(mount);

// PWA: register the service worker in production builds only. Skipped in dev
// so HMR and the local signaling server are never cached away.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* offline shell is progressive enhancement — ignore failures */
    });
  });
}
