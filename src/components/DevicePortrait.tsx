import React, { useEffect, useState } from 'react';
import { resolvePeerDeviceKind, type DeviceKind } from '../lib/deviceProfile';
import { portraitImagePlan, studioFallbackSrc } from '../lib/devicePortraitUrl';
import { cn } from '../lib/utils';

type BrandFamily = 'apple' | 'samsung' | 'pixel' | 'xiaomi' | 'oneplus' | 'nothing' | 'neutral';

function detectBrandFamily(model?: string, name?: string): BrandFamily {
  const s = `${model ?? ''} ${name ?? ''}`;
  if (/\b(iPhone|iPad|MacBook|iMac|Mac\s+Studio|Mac\s+mini|Apple\s?TV|Mac\b)/i.test(s)) return 'apple';
  if (/\b(SM-|Samsung|Galaxy)/i.test(s)) return 'samsung';
  if (/\bPixel\b/i.test(s)) return 'pixel';
  if (/\b(Redmi|Xiaomi|POCO|MiTV|M200|2201|2302|2312|2409)/i.test(s)) return 'xiaomi';
  if (/\b(OnePlus|CPH2|NE22|KB2|LE2)/i.test(s)) return 'oneplus';
  if (/\b(Nothing\s+Phone|A063|A065|A142)\b/i.test(s)) return 'nothing';
  return 'neutral';
}

const BRAND_SCREEN_TINT: Record<BrandFamily, { top: string; bottom: string; accent: string }> = {
  apple: { top: '#2b303a', bottom: '#171a20', accent: '#94a3b8' },
  samsung: { top: '#1e3a6e', bottom: '#0f1c38', accent: '#60a5fa' },
  pixel: { top: '#164e4a', bottom: '#0d2927', accent: '#34d399' },
  xiaomi: { top: '#4a2617', bottom: '#23130d', accent: '#fb923c' },
  oneplus: { top: '#4c1821', bottom: '#220b10', accent: '#f87171' },
  nothing: { top: '#262626', bottom: '#111111', accent: '#e5e5e5' },
  neutral: { top: '#2c2f36', bottom: '#17191e', accent: '#f06413' },
};

/** Studio-crafted vector device portraits for every supported device class
 * (phone, tablet, laptop, desktop, tv, projector). Uses honest hardware cues
 * from the announced kind + model without ever inventing an unverified photo. */
function DeviceSilhouette({
  kind,
  model,
  name,
  className = '',
}: {
  kind: DeviceKind;
  model?: string;
  name?: string;
  className?: string;
}) {
  const resolvedKind = resolvePeerDeviceKind(kind, model, name);
  const brand = detectBrandFamily(model, name);
  const palette = BRAND_SCREEN_TINT[brand];
  const uid = `st-dev-${resolvedKind}-${brand}`;

  return (
    <svg
      viewBox="0 0 96 76"
      fill="none"
      aria-hidden="true"
      focusable="false"
      data-device-kind={resolvedKind}
      data-device-brand={brand}
      className={cn('select-none', className)}
    >
      <defs>
        <linearGradient id={`${uid}-screen`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.top} />
          <stop offset="100%" stopColor={palette.bottom} />
        </linearGradient>
        <linearGradient id={`${uid}-chassis`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#d4d7de" />
          <stop offset="100%" stopColor="#8e94a0" />
        </linearGradient>
        <linearGradient id={`${uid}-beam`} x1="0" y1="0.5" x2="1" y2="0.5">
          <stop offset="0%" stopColor={palette.accent} stopOpacity="0.42" />
          <stop offset="100%" stopColor={palette.accent} stopOpacity="0" />
        </linearGradient>
      </defs>

      {resolvedKind === 'phone' && (
        <g>
          {/* Soft ground shadow */}
          <ellipse cx="48" cy="69.5" rx="16" ry="2.5" fill="currentColor" opacity="0.10" />
          {/* Phone chassis */}
          <rect x="33" y="7" width="30" height="59" rx="7.5" fill={`url(#${uid}-chassis)`} />
          <rect x="34.2" y="8.2" width="27.6" height="56.6" rx="6.4" fill="#111318" />
          {/* Screen */}
          <rect x="36" y="10" width="24" height="53" rx="4.8" fill={`url(#${uid}-screen)`} />
          {/* Subtle top specular highlight */}
          <path d="M38 11.5h20" stroke="#ffffff" strokeOpacity="0.16" strokeWidth="1" strokeLinecap="round" />
          {/* Brand-accurate front camera cue */}
          {brand === 'apple' ? (
            <rect x="43.5" y="12.2" width="9" height="2.6" rx="1.3" fill="#090a0d" />
          ) : (
            <circle cx="48" cy="13.2" r="1.35" fill="#090a0d" />
          )}
          {/* Minimal ShareTexts two-tile screen motif */}
          <rect x="43.5" y="29" width="5.2" height="5.2" rx="1.5" stroke={palette.accent} strokeWidth="1.4" opacity="0.9" />
          <rect x="47.3" y="32.8" width="5.2" height="5.2" rx="1.5" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="1.4" />
          {/* Home indicator */}
          <rect x="43.5" y="59.8" width="9" height="1.3" rx="0.65" fill="#ffffff" fillOpacity="0.45" />
          {/* Side hardware keys */}
          <rect x="63" y="22" width="1.1" height="8" rx="0.55" fill="#9ca3af" />
          <rect x="31.9" y="19" width="1.1" height="6" rx="0.55" fill="#9ca3af" />
        </g>
      )}

      {resolvedKind === 'tablet' && (
        <g>
          <ellipse cx="48" cy="68.5" rx="26" ry="2.6" fill="currentColor" opacity="0.10" />
          <rect x="19" y="11" width="58" height="54" rx="7" fill={`url(#${uid}-chassis)`} />
          <rect x="20.4" y="12.4" width="55.2" height="51.2" rx="5.8" fill="#111318" />
          <rect x="23" y="15" width="50" height="46" rx="3.8" fill={`url(#${uid}-screen)`} />
          <circle cx="48" cy="13.7" r="1" fill="#4b5563" />
          <rect x="42" y="31.5" width="7" height="7" rx="1.8" stroke={palette.accent} strokeWidth="1.5" opacity="0.9" />
          <rect x="47" y="36.5" width="7" height="7" rx="1.8" stroke="#ffffff" strokeOpacity="0.7" strokeWidth="1.5" />
          <rect x="41" y="58.2" width="14" height="1.3" rx="0.65" fill="#ffffff" fillOpacity="0.4" />
        </g>
      )}

      {resolvedKind === 'laptop' && (
        <g>
          <ellipse cx="48" cy="64.5" rx="36" ry="2.8" fill="currentColor" opacity="0.12" />
          {/* Lid */}
          <rect x="18" y="13" width="60" height="41" rx="4.5" fill={`url(#${uid}-chassis)`} />
          <rect x="19.3" y="14.3" width="57.4" height="38.4" rx="3.4" fill="#111318" />
          {/* Screen */}
          <rect x="21.5" y="16.5" width="53" height="34" rx="2" fill={`url(#${uid}-screen)`} />
          {/* Notch on MacBook or webcam dot on Windows/Chromebook */}
          {brand === 'apple' ? (
            <path d="M43 16.5h10v2.1a1.4 1.4 0 0 1-1.4 1.4h-7.2a1.4 1.4 0 0 1-1.4-1.4v-2.1Z" fill="#111318" />
          ) : (
            <circle cx="48" cy="15.4" r="0.9" fill="#525866" />
          )}
          <rect x="42.5" y="28.5" width="6.5" height="6.5" rx="1.7" stroke={palette.accent} strokeWidth="1.5" opacity="0.9" />
          <rect x="47" y="33" width="6.5" height="6.5" rx="1.7" stroke="#ffffff" strokeOpacity="0.72" strokeWidth="1.5" />
          {/* Aluminum base deck + thumb indent */}
          <path d="M11 54.5h74l-2.4 5.2a3.2 3.2 0 0 1-2.9 1.8H16.3a3.2 3.2 0 0 1-2.9-1.8L11 54.5Z" fill={`url(#${uid}-chassis)`} />
          <rect x="41" y="54.5" width="14" height="1.8" rx="0.9" fill="#6b7280" fillOpacity="0.55" />
          <line x1="12" y1="54.5" x2="84" y2="54.5" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="0.9" />
        </g>
      )}

      {resolvedKind === 'desktop' && (
        <g>
          <ellipse cx="48" cy="67.5" rx="22" ry="2.4" fill="currentColor" opacity="0.12" />
          {/* Monitor bezel */}
          <rect x="14" y="10" width="68" height="44" rx="5" fill={`url(#${uid}-chassis)`} />
          <rect x="15.4" y="11.4" width="65.2" height="41.2" rx="3.8" fill="#111318" />
          {/* Display */}
          <rect x="18" y="14" width="60" height="35" rx="2" fill={`url(#${uid}-screen)`} />
          <circle cx="48" cy="12.7" r="0.9" fill="#4b5563" />
          <rect x="42" y="26.5" width="6.8" height="6.8" rx="1.8" stroke={palette.accent} strokeWidth="1.5" opacity="0.9" />
          <rect x="47" y="31.5" width="6.8" height="6.8" rx="1.8" stroke="#ffffff" strokeOpacity="0.72" strokeWidth="1.5" />
          {/* Chin / stand */}
          <path d="M43 54h10l1.8 10.5H41.2L43 54Z" fill={`url(#${uid}-chassis)`} />
          <rect x="33" y="64" width="30" height="2.6" rx="1.3" fill="#9ca3af" />
        </g>
      )}

      {resolvedKind === 'tv' && (
        <g>
          <ellipse cx="48" cy="65.5" rx="34" ry="2.5" fill="currentColor" opacity="0.11" />
          {/* Ultra-thin cinema TV frame */}
          <rect x="8" y="12" width="80" height="45" rx="3.5" fill="#1b1e24" stroke="#6b7280" strokeOpacity="0.35" strokeWidth="1.1" />
          <rect x="10.5" y="14.5" width="75" height="40" rx="1.8" fill={`url(#${uid}-screen)`} />
          {/* Subtle ambient glow stripe */}
          <rect x="18" y="48.5" width="60" height="1.5" rx="0.75" fill={palette.accent} fillOpacity="0.45" />
          <rect x="41.5" y="28" width="7.2" height="7.2" rx="1.9" stroke={palette.accent} strokeWidth="1.6" opacity="0.92" />
          <rect x="47" y="33.5" width="7.2" height="7.2" rx="1.9" stroke="#ffffff" strokeOpacity="0.75" strokeWidth="1.6" />
          {/* Sleek dual TV feet */}
          <path d="M23 57l-4.5 7.2M73 57l4.5 7.2" stroke="#6b7280" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="48" cy="55.8" r="0.9" fill={palette.accent} />
        </g>
      )}

      {resolvedKind === 'projector' && (
        <g>
          <ellipse cx="42" cy="62.5" rx="28" ry="2.8" fill="currentColor" opacity="0.12" />
          {/* Soft light cone projecting to the right */}
          <path d="M62 34L91 18v34L62 44V34Z" fill={`url(#${uid}-beam)`} />
          {/* Compact studio projector body */}
          <rect x="14" y="24" width="52" height="29" rx="7" fill={`url(#${uid}-chassis)`} />
          <rect x="15.5" y="25.5" width="49" height="26" rx="5.8" fill="#1e222a" />
          {/* Top accent & cooling vents */}
          <path d="M22 33h11M22 37.5h11M22 42h11" stroke="#9ca3af" strokeOpacity="0.45" strokeWidth="1.6" strokeLinecap="round" />
          {/* Precision optical lens assembly */}
          <circle cx="51" cy="38.5" r="9.5" fill="#111318" stroke="#9ca3af" strokeOpacity="0.6" strokeWidth="1.4" />
          <circle cx="51" cy="38.5" r="6.2" fill={`url(#${uid}-screen)`} stroke={palette.accent} strokeOpacity="0.7" strokeWidth="1.2" />
          <circle cx="49" cy="36.5" r="1.8" fill="#ffffff" fillOpacity="0.55" />
          {/* Rubber feet */}
          <rect x="21" y="53" width="6" height="2.6" rx="1.3" fill="#6b7280" />
          <rect x="52" y="53" width="6" height="2.6" rx="1.3" fill="#6b7280" />
        </g>
      )}
    </svg>
  );
}

/** Session memory of successful photo loads so re-rendered cards skip the flash. */
const photoState = new Map<string, 'ok' | 'missing'>();

function rememberPhoto(src: string, state: 'ok' | 'missing'): void {
  if (state === 'missing' && src.startsWith('/devices/')) return;
  photoState.set(src, state);
}

/**
 * Real device photo when the model is known and an accurate photo exists;
 * curated studio stills when the model is privacy-capped; vector silhouette
 * only while loading or when every image source fails.
 */
export function DevicePortrait({
  kind,
  model,
  name,
  className = '',
}: {
  kind: DeviceKind;
  model?: string;
  name?: string;
  className?: string;
}) {
  const plan = portraitImagePlan(kind, model, name);
  const studioSrc = studioFallbackSrc(kind, model, name);
  const apiSrc = plan.source === 'api' ? plan.src : null;
  const [apiState, setApiState] = useState<'idle' | 'loading' | 'ok' | 'missing'>(() =>
    !apiSrc ? 'idle' : (photoState.get(apiSrc) ?? 'loading'),
  );
  const [studioState, setStudioState] = useState<'ok' | 'missing' | 'loading'>(() =>
    photoState.get(studioSrc) ?? 'loading',
  );

  useEffect(() => {
    setApiState(!apiSrc ? 'idle' : (photoState.get(apiSrc) ?? 'loading'));
    setStudioState(photoState.get(studioSrc) ?? 'loading');
  }, [apiSrc, studioSrc]);

  const photoReady = apiState === 'ok' || studioState === 'ok';
  const photoLoading = apiState === 'loading' || studioState === 'loading';
  const dataPhoto: 'real' | 'studio' | 'silhouette' = apiState === 'ok'
    ? 'real'
    : studioState === 'ok'
      ? 'studio'
      : 'silhouette';
  const showPhotos = Boolean(apiSrc) || Boolean(studioSrc);
  const showSilhouette = !photoReady && !photoLoading;

  return (
    <span
      className={cn('relative inline-flex items-center justify-center', className)}
      data-device-photo={dataPhoto}
      data-device-photo-plan={plan.source}
    >
      {/* Studio stage behind a real product photo. Kept light in both themes so
          white-background studio shots read as one clean product tile. */}
      {showPhotos && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[14px] bg-[radial-gradient(circle_at_50%_32%,#ffffff_0%,#f7f7f8_62%,#eef0f3_100%)] dark:bg-[radial-gradient(circle_at_50%_32%,#ffffff_0%,#f4f5f7_70%,#eceef1_100%)]"
        />
      )}
      <DeviceSilhouette
        kind={kind}
        model={model}
        name={name}
        className={cn(
          'relative h-full w-full transition-opacity duration-200 motion-reduce:transition-none',
          showSilhouette ? 'opacity-100' : 'opacity-0',
        )}
      />
      <img
        src={studioSrc}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="async"
        loading="eager"
        onLoad={() => {
          rememberPhoto(studioSrc, 'ok');
          setStudioState('ok');
        }}
        onError={() => {
          rememberPhoto(studioSrc, 'missing');
          setStudioState('missing');
        }}
        className={cn(
            'absolute inset-0 h-full w-full object-contain p-[2px] transition-opacity duration-200 motion-reduce:transition-none',
          studioState === 'ok' ? (apiState === 'ok' ? 'opacity-0' : 'opacity-100') : 'opacity-0',
        )}
      />
      {apiSrc && (
        <img
          src={apiSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          decoding="async"
          loading="eager"
          onLoad={() => {
            rememberPhoto(apiSrc, 'ok');
            setApiState('ok');
          }}
          onError={() => {
            rememberPhoto(apiSrc, 'missing');
            setApiState('missing');
          }}
          className={cn(
            'absolute inset-0 h-full w-full object-contain p-[2px] transition-opacity duration-200 motion-reduce:transition-none',
            apiState === 'ok' ? 'opacity-100' : 'opacity-0',
          )}
        />
      )}
    </span>
  );
}
