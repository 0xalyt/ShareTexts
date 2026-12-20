import React, { useId } from 'react';
import { resolvePeerDeviceKind, type DeviceKind } from '../lib/deviceProfile';
import { cn } from '../lib/utils';

type HardwareStyle =
  | 'iphone'
  | 'samsung-ultra'
  | 'samsung'
  | 'redmi-dewdrop'
  | 'xiaomi'
  | 'pixel'
  | 'oneplus'
  | 'nothing'
  | 'macbook'
  | 'thinkpad'
  | 'windows-laptop'
  | 'imac'
  | 'ipad'
  | 'galaxy-tab'
  | 'neutral';

function detectHardwareStyle(kind: DeviceKind, model?: string, name?: string): HardwareStyle {
  const s = `${model ?? ''} ${name ?? ''}`.trim();

  if (kind === 'phone') {
    if (/\biPhone\b/i.test(s)) return 'iphone';
    if (/\b(Galaxy\s+S\d+\s+Ultra|SM-S9\d8[A-Z0-9]*|S2[2-5]\s+Ultra|Note\s*20\s+Ultra)\b/i.test(s)) return 'samsung-ultra';
    if (/\b(SM-[A-Z0-9]+|Samsung|Galaxy)\b/i.test(s)) return 'samsung';
    if (/\b(Redmi\s+(9\s*Activ|9C|9A|9\b|10C|A1|A2|A3)|M2006C3[A-Z0-9]*|220333QAG|220733SL)\b/i.test(s)) return 'redmi-dewdrop';
    if (/\b(Redmi|Xiaomi|POCO|(?:M200|M210|2201|2211|2302|2304|2305|2311|2312|2409)[A-Z0-9]*)\b/i.test(s)) return 'xiaomi';
    if (/\bPixel\b/i.test(s)) return 'pixel';
    if (/\b(OnePlus|CPH2449|CPH2487|CPH2581|CPH2653|(?:NE22|KB2|LE2)[A-Z0-9]*)\b/i.test(s)) return 'oneplus';
    if (/\b(Nothing\s+Phone|A063|A065|A142)\b/i.test(s)) return 'nothing';
    return 'neutral';
  }

  if (kind === 'laptop') {
    if (/\b(MacBook|Mac\b)/i.test(s)) return 'macbook';
    if (/\bThinkPad\b/i.test(s)) return 'thinkpad';
    if (/\b(XPS|Surface|ZenBook|Spectre|IdeaPad|VivoBook|Legion|Zephyrus|OMEN|Pavilion|Envy|Latitude|Inspiron|Gram|Chromebook|Windows)\b/i.test(s)) {
      return 'windows-laptop';
    }
    return 'windows-laptop';
  }

  if (kind === 'desktop') {
    if (/\biMac\b/i.test(s)) return 'imac';
    return 'neutral';
  }

  if (kind === 'tablet') {
    if (/\biPad\b/i.test(s)) return 'ipad';
    if (/\b(Galaxy\s+Tab|SM-[XT][A-Z0-9]*|Samsung)\b/i.test(s)) return 'galaxy-tab';
    return 'ipad';
  }

  return 'neutral';
}

interface ScreenPalette {
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  glowA: string;
  glowB: string;
  frameTop: string;
  frameMid: string;
  frameBottom: string;
  rim: string;
}

const PALETTES: Record<HardwareStyle, ScreenPalette> = {
  iphone: {
    bgTop: '#162038',
    bgMid: '#243456',
    bgBottom: '#0d1322',
    glowA: '#60a5fa',
    glowB: '#f59e0b',
    frameTop: '#dfdcd5',
    frameMid: '#b5b0a6',
    frameBottom: '#827e76',
    rim: '#f6f4ef',
  },
  'samsung-ultra': {
    bgTop: '#151936',
    bgMid: '#2b2458',
    bgBottom: '#0c0e1d',
    glowA: '#818cf8',
    glowB: '#fbbf24',
    frameTop: '#c4c7ce',
    frameMid: '#8a909b',
    frameBottom: '#5a5f69',
    rim: '#e4e7ee',
  },
  samsung: {
    bgTop: '#0f254a',
    bgMid: '#1d4c8a',
    bgBottom: '#0b162d',
    glowA: '#38bdf8',
    glowB: '#818cf8',
    frameTop: '#d7dbe3',
    frameMid: '#a5adba',
    frameBottom: '#78808e',
    rim: '#eff2f7',
  },
  'redmi-dewdrop': {
    bgTop: '#241a38',
    bgMid: '#5c2b3a',
    bgBottom: '#161124',
    glowA: '#fb7185',
    glowB: '#fb923c',
    frameTop: '#4c5260',
    frameMid: '#313641',
    frameBottom: '#1f232b',
    rim: '#7b8394',
  },
  xiaomi: {
    bgTop: '#2b1918',
    bgMid: '#68301e',
    bgBottom: '#171014',
    glowA: '#fb923c',
    glowB: '#f472b6',
    frameTop: '#cfd4dc',
    frameMid: '#969da9',
    frameBottom: '#656c78',
    rim: '#eef0f4',
  },
  pixel: {
    bgTop: '#112a27',
    bgMid: '#1d4c45',
    bgBottom: '#0b1a18',
    glowA: '#34d399',
    glowB: '#fde047',
    frameTop: '#d8ded9',
    frameMid: '#a5b0a8',
    frameBottom: '#758078',
    rim: '#eff4f0',
  },
  oneplus: {
    bgTop: '#2a1219',
    bgMid: '#5b1a2a',
    bgBottom: '#120a0e',
    glowA: '#f43f5e',
    glowB: '#fb923c',
    frameTop: '#3e424a',
    frameMid: '#23262c',
    frameBottom: '#15171b',
    rim: '#6b7280',
  },
  nothing: {
    bgTop: '#1a1b1e',
    bgMid: '#26282e',
    bgBottom: '#0d0e11',
    glowA: '#e5e7eb',
    glowB: '#9ca3af',
    frameTop: '#e3e5e8',
    frameMid: '#b6bac2',
    frameBottom: '#848a94',
    rim: '#ffffff',
  },
  macbook: {
    bgTop: '#16213e',
    bgMid: '#2a3763',
    bgBottom: '#101526',
    glowA: '#fb923c',
    glowB: '#60a5fa',
    frameTop: '#dfe3ea',
    frameMid: '#b6bcc8',
    frameBottom: '#868d9b',
    rim: '#f5f7fa',
  },
  thinkpad: {
    bgTop: '#131b2b',
    bgMid: '#1e2f4d',
    bgBottom: '#0c111c',
    glowA: '#38bdf8',
    glowB: '#ef4444',
    frameTop: '#3a3d45',
    frameMid: '#24262c',
    frameBottom: '#16181c',
    rim: '#595e6a',
  },
  'windows-laptop': {
    bgTop: '#122446',
    bgMid: '#1f4987',
    bgBottom: '#0c1730',
    glowA: '#38bdf8',
    glowB: '#6366f1',
    frameTop: '#e1e5ec',
    frameMid: '#b8bfcb',
    frameBottom: '#8992a1',
    rim: '#f7f9fc',
  },
  imac: {
    bgTop: '#182b47',
    bgMid: '#285282',
    bgBottom: '#0f1c31',
    glowA: '#60a5fa',
    glowB: '#fb923c',
    frameTop: '#e4e8ef',
    frameMid: '#c4cbd6',
    frameBottom: '#9aa2b0',
    rim: '#ffffff',
  },
  ipad: {
    bgTop: '#1b1d3b',
    bgMid: '#372e6e',
    bgBottom: '#101226',
    glowA: '#a78bfa',
    glowB: '#38bdf8',
    frameTop: '#dde1e8',
    frameMid: '#aeb5c2',
    frameBottom: '#808896',
    rim: '#f5f7fa',
  },
  'galaxy-tab': {
    bgTop: '#10223d',
    bgMid: '#1c4673',
    bgBottom: '#0a1426',
    glowA: '#38bdf8',
    glowB: '#34d399',
    frameTop: '#525763',
    frameMid: '#343842',
    frameBottom: '#21242b',
    rim: '#7d8596',
  },
  neutral: {
    bgTop: '#1a2030',
    bgMid: '#2b3347',
    bgBottom: '#10131c',
    glowA: '#f06413',
    glowB: '#60a5fa',
    frameTop: '#dce0e7',
    frameMid: '#adb4c0',
    frameBottom: '#7e8694',
    rim: '#f4f6f9',
  },
};

/**
 * Studio-lit hardware portraits for Nearby device cards and overlays.
 * Distinguishes real brands, models, and form factors (iPhone, Galaxy Ultra/S,
 * Redmi/Xiaomi, Pixel, OnePlus, Nothing, MacBook, ThinkPad, Windows ultrabook,
 * iMac, Studio Display, iPad, Galaxy Tab, OLED TV, studio projector) using
 * multi-stop metallic chassis, laminated glass reflections, and unique SVG IDs.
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
  const resolvedKind = resolvePeerDeviceKind(kind, model, name);
  const style = detectHardwareStyle(resolvedKind, model, name);
  const p = PALETTES[style];
  const rawId = useId();
  const uid = `st-hw-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const isPhone = resolvedKind === 'phone';
  const isTablet = resolvedKind === 'tablet';
  const isLaptop = resolvedKind === 'laptop';
  const isDesktop = resolvedKind === 'desktop';
  const isTv = resolvedKind === 'tv';
  const isProjector = resolvedKind === 'projector';

  return (
    <svg
      viewBox="0 0 180 120"
      fill="none"
      aria-hidden="true"
      focusable="false"
      data-device-kind={resolvedKind}
      data-device-style={style}
      className={cn('select-none overflow-visible', className)}
    >
      <defs>
        {/* Soft studio contact + ambient shadow */}
        <radialGradient id={`${uid}-shadow`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#000000" stopOpacity="0.34" />
          <stop offset="55%" stopColor="#000000" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>

        {/* Brushed metallic chassis */}
        <linearGradient id={`${uid}-frame`} x1="0.12" y1="0" x2="0.88" y2="1">
          <stop offset="0%" stopColor={p.frameTop} />
          <stop offset="48%" stopColor={p.frameMid} />
          <stop offset="100%" stopColor={p.frameBottom} />
        </linearGradient>

        {/* Studio rim specular highlight */}
        <linearGradient id={`${uid}-rim`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={p.rim} stopOpacity="0.85" />
          <stop offset="45%" stopColor={p.rim} stopOpacity="0.18" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0.22" />
        </linearGradient>

        {/* Base screen atmospheric backdrop */}
        <linearGradient id={`${uid}-screen`} x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0%" stopColor={p.bgTop} />
          <stop offset="52%" stopColor={p.bgMid} />
          <stop offset="100%" stopColor={p.bgBottom} />
        </linearGradient>

        {/* Primary aurora bloom */}
        <radialGradient id={`${uid}-glowA`} cx="28%" cy="30%" r="68%">
          <stop offset="0%" stopColor={p.glowA} stopOpacity="0.68" />
          <stop offset="52%" stopColor={p.glowA} stopOpacity="0.18" />
          <stop offset="100%" stopColor={p.glowA} stopOpacity="0" />
        </radialGradient>

        {/* Secondary warm/cool counter-bloom */}
        <radialGradient id={`${uid}-glowB`} cx="78%" cy="74%" r="64%">
          <stop offset="0%" stopColor={p.glowB} stopOpacity="0.56" />
          <stop offset="55%" stopColor={p.glowB} stopOpacity="0.12" />
          <stop offset="100%" stopColor={p.glowB} stopOpacity="0" />
        </radialGradient>

        {/* Laminated glass specular reflection */}
        <linearGradient id={`${uid}-glass`} x1="0" y1="0" x2="0.82" y2="0.92">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.22" />
          <stop offset="32%" stopColor="#ffffff" stopOpacity="0.06" />
          <stop offset="52%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.04" />
        </linearGradient>

        {/* Laptop / monitor aluminum deck gradient */}
        <linearGradient id={`${uid}-deck`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={p.frameBottom} />
          <stop offset="14%" stopColor={p.frameTop} />
          <stop offset="50%" stopColor={p.rim} />
          <stop offset="86%" stopColor={p.frameTop} />
          <stop offset="100%" stopColor={p.frameBottom} />
        </linearGradient>

        {/* Projector volumetric light beam */}
        <linearGradient id={`${uid}-beam`} x1="0" y1="0.5" x2="1" y2="0.5">
          <stop offset="0%" stopColor="#fef3c7" stopOpacity="0.58" />
          <stop offset="38%" stopColor="#fb923c" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#60a5fa" stopOpacity="0" />
        </linearGradient>

        {/* Optical lens multi-coating */}
        <radialGradient id={`${uid}-lens`} cx="36%" cy="32%" r="65%">
          <stop offset="0%" stopColor="#93c5fd" stopOpacity="0.9" />
          <stop offset="38%" stopColor="#312e81" stopOpacity="0.95" />
          <stop offset="78%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#020617" />
        </radialGradient>

        {/* Clip paths for crisp glass screens */}
        {isPhone && (
          <clipPath id={`${uid}-clip`}>
            <rect
              x="67.5"
              y="13.5"
              width="45"
              height={style === 'redmi-dewdrop' ? 88.5 : 91}
              rx={style === 'samsung-ultra' ? 2.4 : 6.6}
            />
          </clipPath>
        )}
        {isTablet && (
          <clipPath id={`${uid}-clip`}>
            <rect
              x={style === 'galaxy-tab' ? 28 : 33}
              y={style === 'galaxy-tab' ? 21 : 17}
              width={style === 'galaxy-tab' ? 124 : 114}
              height={style === 'galaxy-tab' ? 76 : 84}
              rx="4.2"
            />
          </clipPath>
        )}
        {isLaptop && (
          <clipPath id={`${uid}-clip`}>
            <rect x="34" y="16" width="112" height="71" rx="2.4" />
          </clipPath>
        )}
        {isDesktop && (
          <clipPath id={`${uid}-clip`}>
            <rect
              x="27.5"
              y="14.5"
              width="125"
              height={style === 'imac' ? 67 : 72}
              rx="2.2"
            />
          </clipPath>
        )}
        {isTv && (
          <clipPath id={`${uid}-clip`}>
            <rect x="17.5" y="17.5" width="145" height="79" rx="1.8" />
          </clipPath>
        )}
      </defs>

      {/* ==================== PHONE ==================== */}
      {isPhone && (() => {
        const isUltra = style === 'samsung-ultra';
        const isDewdrop = style === 'redmi-dewdrop';
        const outerRx = isUltra ? 4.2 : 10.5;
        const bezelRx = isUltra ? 3.2 : 8.6;
        const screenRx = isUltra ? 2.4 : 6.6;
        const screenH = isDewdrop ? 88.5 : 91;

        return (
          <g>
            {/* Feathered ground contact shadow */}
            <ellipse cx="90" cy="111.5" rx="31" ry="4.5" fill={`url(#${uid}-shadow)`} />

            {/* Side hardware buttons — authentic per brand */}
            {style === 'pixel' ? (
              <>
                <rect x="116.5" y="33" width="1.8" height="8" rx="0.9" fill={p.frameMid} />
                <rect x="116.5" y="45" width="1.8" height="14" rx="0.9" fill={p.frameBottom} />
              </>
            ) : style === 'oneplus' ? (
              <>
                {/* Iconic OnePlus Alert Slider on left */}
                <rect x="61.6" y="29" width="2" height="6.5" rx="0.9" fill="#9ca3af" />
                <rect x="61.8" y="40" width="1.6" height="13" rx="0.8" fill={p.frameMid} />
                <rect x="116.5" y="37" width="1.7" height="11" rx="0.85" fill={p.frameMid} />
              </>
            ) : (
              <>
                <rect x="61.8" y="27" width="1.5" height="5" rx="0.75" fill={p.frameMid} />
                <rect x="61.8" y="35" width="1.5" height="9" rx="0.75" fill={p.frameMid} />
                <rect x="61.8" y="46.5" width="1.5" height="9" rx="0.75" fill={p.frameBottom} />
                <rect x="116.6" y="36" width="1.6" height="13" rx="0.8" fill={p.frameMid} />
              </>
            )}

            {/* Outer metallic frame */}
            <rect
              x="63.5"
              y="9.5"
              width="53"
              height="99"
              rx={outerRx}
              fill={`url(#${uid}-frame)`}
              stroke={`url(#${uid}-rim)`}
              strokeWidth="0.9"
            />

            {/* Subtle iPhone antenna breaks on frame */}
            {style === 'iphone' && (
              <g stroke="#6b675f" strokeOpacity="0.45" strokeWidth="1.2">
                <line x1="63.5" y1="21" x2="65.6" y2="21" />
                <line x1="114.4" y1="21" x2="116.5" y2="21" />
                <line x1="63.5" y1="96" x2="65.6" y2="96" />
                <line x1="114.4" y1="96" x2="116.5" y2="96" />
              </g>
            )}

            {/* Inner dark glass bezel */}
            <rect x="65.6" y="11.6" width="48.8" height="94.8" rx={bezelRx} fill="#0c0d11" />

            {/* OLED Display */}
            <g clipPath={`url(#${uid}-clip)`}>
              <rect x="67.5" y="13.5" width="45" height={screenH} rx={screenRx} fill={`url(#${uid}-screen)`} />
              <ellipse cx="79" cy="40" rx="28" ry="34" fill={`url(#${uid}-glowA)`} />
              <ellipse cx="104" cy="82" rx="26" ry="30" fill={`url(#${uid}-glowB)`} />

              {/* Signature subtle wallpaper curve per brand */}
              {style === 'nothing' ? (
                <g opacity="0.55">
                  <circle cx="90" cy="56" r="14" stroke="#ffffff" strokeOpacity="0.32" strokeWidth="1.4" strokeDasharray="2 3" />
                  <circle cx="90" cy="56" r="7.5" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="1.2" strokeDasharray="1.5 2.5" />
                  <circle cx="90" cy="56" r="2.2" fill="#ef4444" />
                </g>
              ) : (
                <path
                  d="M65 68 C78 52, 98 66, 115 44 L115 106 L65 106 Z"
                  fill={p.glowA}
                  fillOpacity="0.14"
                />
              )}

              {/* Subtle status bar & lock-screen time pill */}
              <rect x="81.5" y="29" width="17" height="3.2" rx="1.6" fill="#ffffff" fillOpacity="0.72" />
              <rect x="85" y="34.5" width="10" height="1.6" rx="0.8" fill="#ffffff" fillOpacity="0.35" />

              {/* Laminated glass diagonal reflection */}
              <path d="M67.5 13.5 L108 13.5 L78 104.5 L67.5 104.5 Z" fill={`url(#${uid}-glass)`} />
            </g>

            {/* Front camera / notch / Dynamic Island */}
            {style === 'iphone' && (
              <g>
                <rect x="82.5" y="16.2" width="15" height="4.2" rx="2.1" fill="#060709" />
                <circle cx="94.2" cy="18.3" r="1.05" fill="#1e293b" />
                <circle cx="93.9" cy="18" r="0.35" fill="#60a5fa" fillOpacity="0.8" />
              </g>
            )}
            {isDewdrop && (
              <g>
                {/* Authentic Redmi 9 Activ / 9C waterdrop notch */}
                <path
                  d="M84.8 13.5 C86.4 13.5, 86.9 17.6, 90 17.6 C93.1 17.6, 93.6 13.5, 95.2 13.5 Z"
                  fill="#0c0d11"
                />
                <circle cx="90" cy="15.4" r="1.05" fill="#1e293b" />
                <circle cx="89.7" cy="15.1" r="0.35" fill="#93c5fd" fillOpacity="0.75" />
              </g>
            )}
            {!isDewdrop && style !== 'iphone' && (
              <g>
                <circle cx="90" cy="17.2" r="1.65" fill="#07080b" />
                <circle cx="89.6" cy="16.8" r="0.45" fill="#60a5fa" fillOpacity="0.65" />
              </g>
            )}

            {/* Home gesture indicator */}
            <rect
              x="82.5"
              y={isDewdrop ? 99 : 101}
              width="15"
              height="1.6"
              rx="0.8"
              fill="#ffffff"
              fillOpacity="0.52"
            />

            {/* Subtle S-Pen bottom edge cue on Galaxy Ultra */}
            {isUltra && (
              <rect x="69" y="108" width="4.5" height="1.2" rx="0.6" fill="#6b7280" />
            )}
          </g>
        );
      })()}

      {/* ==================== TABLET ==================== */}
      {isTablet && (() => {
        const isGalaxyTab = style === 'galaxy-tab';
        const fx = isGalaxyTab ? 22 : 27;
        const fy = isGalaxyTab ? 15 : 11;
        const fw = isGalaxyTab ? 136 : 126;
        const fh = isGalaxyTab ? 88 : 96;
        const sx = isGalaxyTab ? 28 : 33;
        const sy = isGalaxyTab ? 21 : 17;
        const sw = isGalaxyTab ? 124 : 114;
        const sh = isGalaxyTab ? 76 : 84;

        return (
          <g>
            <ellipse cx="90" cy="111.5" rx="56" ry="4.5" fill={`url(#${uid}-shadow)`} />
            {/* Top hardware buttons */}
            <rect x={fx + 14} y={fy - 1.5} width="8" height="1.5" rx="0.75" fill={p.frameMid} />
            <rect x={fx + 25} y={fy - 1.5} width="8" height="1.5" rx="0.75" fill={p.frameMid} />

            {/* Flat-edge machined aluminum chassis */}
            <rect
              x={fx}
              y={fy}
              width={fw}
              height={fh}
              rx="9"
              fill={`url(#${uid}-frame)`}
              stroke={`url(#${uid}-rim)`}
              strokeWidth="0.9"
            />
            {/* Black glass bezel */}
            <rect x={fx + 2.5} y={fy + 2.5} width={fw - 5} height={fh - 5} rx="7" fill="#0c0d11" />

            {/* Liquid Retina / AMOLED display */}
            <g clipPath={`url(#${uid}-clip)`}>
              <rect x={sx} y={sy} width={sw} height={sh} rx="4.2" fill={`url(#${uid}-screen)`} />
              <ellipse cx="64" cy="44" rx="46" ry="38" fill={`url(#${uid}-glowA)`} />
              <ellipse cx="122" cy="78" rx="44" ry="36" fill={`url(#${uid}-glowB)`} />
              <path
                d={`M${sx} ${sy + sh * 0.65} C70 ${sy + 26}, 110 ${sy + 52}, ${sx + sw} ${sy + 20} L${sx + sw} ${sy + sh} L${sx} ${sy + sh} Z`}
                fill={p.glowA}
                fillOpacity="0.13"
              />
              <path d={`M${sx} ${sy} L${sx + 68} ${sy} L${sx + 28} ${sy + sh} L${sx} ${sy + sh} Z`} fill={`url(#${uid}-glass)`} />
            </g>

            {/* Landscape centered camera */}
            <circle cx="90" cy={fy + 4.3} r="1.2" fill="#1e293b" />
            <circle cx="89.7" cy={fy + 4} r="0.35" fill="#60a5fa" fillOpacity="0.7" />
            {/* Home bar */}
            <rect x="76" y={sy + sh - 4.2} width="28" height="1.6" rx="0.8" fill="#ffffff" fillOpacity="0.5" />
          </g>
        );
      })()}

      {/* ==================== LAPTOP ==================== */}
      {isLaptop && (() => {
        const isMac = style === 'macbook';
        const isThinkPad = style === 'thinkpad';
        const lidRx = isThinkPad ? 3 : 6;

        return (
          <g>
            {/* Feathered desk shadow */}
            <ellipse cx="90" cy="105.5" rx="76" ry="5.5" fill={`url(#${uid}-shadow)`} />

            {/* Display lid */}
            <rect
              x="29"
              y="11"
              width="122"
              height="81"
              rx={lidRx}
              fill={`url(#${uid}-frame)`}
              stroke={`url(#${uid}-rim)`}
              strokeWidth="0.9"
            />
            {/* Black glass bezel */}
            <rect x="31.2" y="13.2" width="117.6" height="76.6" rx={lidRx - 1.5} fill="#0c0d11" />

            {/* Screen */}
            <g clipPath={`url(#${uid}-clip)`}>
              <rect x="34" y="16" width="112" height="71" rx="2.4" fill={`url(#${uid}-screen)`} />
              <ellipse cx="64" cy="40" rx="52" ry="38" fill={`url(#${uid}-glowA)`} />
              <ellipse cx="122" cy="70" rx="48" ry="34" fill={`url(#${uid}-glowB)`} />
              {/* Horizon abstract wave */}
              <path
                d="M34 62 C64 42, 102 68, 146 40 L146 87 L34 87 Z"
                fill={p.glowA}
                fillOpacity="0.14"
              />
              {/* Subtle glass sheen */}
              <path d="M34 16 L98 16 L58 87 L34 87 Z" fill={`url(#${uid}-glass)`} />
              {/* Minimal floating dock cue on MacBook / taskbar cue on Windows */}
              {isMac ? (
                <rect x="68" y="81.8" width="44" height="3.2" rx="1.6" fill="#ffffff" fillOpacity="0.22" />
              ) : (
                <rect x="74" y="82.6" width="32" height="2.4" rx="1.2" fill="#ffffff" fillOpacity="0.22" />
              )}
            </g>

            {/* MacBook Notch vs Webcam Dot */}
            {isMac ? (
              <g>
                <path
                  d="M82.5 16 H97.5 V18.6 A1.8 1.8 0 0 1 95.7 20.4 H84.3 A1.8 1.8 0 0 1 82.5 18.6 Z"
                  fill="#0c0d11"
                />
                <circle cx="90" cy="18" r="0.9" fill="#1e293b" />
                <circle cx="89.7" cy="17.7" r="0.3" fill="#60a5fa" fillOpacity="0.7" />
              </g>
            ) : (
              <g>
                <circle cx="90" cy="14.6" r="1" fill="#374151" />
                {isThinkPad && <circle cx="90" cy="14.6" r="0.45" fill="#ef4444" fillOpacity="0.8" />}
              </g>
            )}

            {/* Hinge recess */}
            <rect x="40" y="90.2" width="100" height="2.4" rx="1.2" fill="#111318" />

            {/* Unibody aluminum / carbon base deck */}
            <path
              d="M11 92.2 H169 L166.5 98.2 A4.5 4.5 0 0 1 162.3 101 H17.7 A4.5 4.5 0 0 1 13.5 98.2 Z"
              fill={`url(#${uid}-deck)`}
            />
            {/* Top specular lip on base deck */}
            <line x1="12" y1="92.6" x2="168" y2="92.6" stroke="#ffffff" strokeOpacity={isThinkPad ? '0.18' : '0.62'} strokeWidth="0.9" />
            {/* Bottom bevel shadow */}
            <path d="M16 99.6 H164" stroke="#000000" strokeOpacity="0.24" strokeWidth="1.2" strokeLinecap="round" />

            {/* Thumb scoop indent */}
            <path d="M79 92.2 H101 A3 3 0 0 1 98 94.8 H82 A3 3 0 0 1 79 92.2 Z" fill="#000000" fillOpacity={isThinkPad ? '0.45' : '0.24'} />

            {/* ThinkPad iconic red TrackPoint jewel + accent */}
            {isThinkPad && (
              <g>
                <circle cx="90" cy="96.6" r="1.7" fill="#dc2626" />
                <circle cx="89.5" cy="96.1" r="0.5" fill="#fca5a5" fillOpacity="0.7" />
              </g>
            )}
          </g>
        );
      })()}

      {/* ==================== DESKTOP / iMAC / STUDIO DISPLAY ==================== */}
      {isDesktop && (() => {
        const isIMac = style === 'imac';
        return (
          <g>
            {/* Feathered stand shadow */}
            <ellipse cx="90" cy="110.5" rx="44" ry="4.5" fill={`url(#${uid}-shadow)`} />

            {/* Aluminum stand column */}
            <path
              d="M81 90 H99 L102 106.5 H78 Z"
              fill={`url(#${uid}-frame)`}
            />
            {/* Cast shadow from display onto stand neck */}
            <path d="M80.5 90 H99.5 L100 94.5 H80 Z" fill="#000000" fillOpacity="0.18" />

            {/* Weighted aluminum foot */}
            <rect
              x="61"
              y="105.5"
              width="58"
              height="3.4"
              rx="1.7"
              fill={`url(#${uid}-deck)`}
            />
            <line x1="63" y1="106" x2="117" y2="106" stroke="#ffffff" strokeOpacity="0.65" strokeWidth="0.8" />

            {/* Display enclosure */}
            <rect
              x="22"
              y="9.5"
              width="136"
              height="82.5"
              rx="6"
              fill={`url(#${uid}-frame)`}
              stroke={`url(#${uid}-rim)`}
              strokeWidth="0.9"
            />
            {/* Bezel (white/silver on iMac, black glass on Studio Display) */}
            <rect
              x="24.5"
              y="12"
              width="131"
              height={isIMac ? 71.5 : 77.5}
              rx="4.2"
              fill={isIMac ? '#f1f3f7' : '#0c0d11'}
            />
            {/* iMac iconic aluminum chin */}
            {isIMac && (
              <path
                d="M22 83 H158 V86 A6 6 0 0 1 152 92 H28 A6 6 0 0 1 22 86 Z"
                fill={`url(#${uid}-deck)`}
              />
            )}

            {/* 5K Display */}
            <g clipPath={`url(#${uid}-clip)`}>
              <rect x="27.5" y="14.5" width="125" height={isIMac ? 67 : 72} rx="2.2" fill={`url(#${uid}-screen)`} />
              <ellipse cx="64" cy="40" rx="54" ry="38" fill={`url(#${uid}-glowA)`} />
              <ellipse cx="126" cy="68" rx="50" ry="34" fill={`url(#${uid}-glowB)`} />
              <path
                d="M27.5 64 C62 42, 108 70, 152.5 38 L152.5 87 L27.5 87 Z"
                fill={p.glowA}
                fillOpacity="0.14"
              />
              <path d="M27.5 14.5 L98 14.5 L56 87 L27.5 87 Z" fill={`url(#${uid}-glass)`} />
              {/* Subtle macOS/desktop dock */}
              <rect x="66" y={isIMac ? 76.5 : 81.2} width="48" height="3" rx="1.5" fill="#ffffff" fillOpacity="0.24" />
            </g>

            {/* Top center camera */}
            <circle cx="90" cy="13.2" r="0.95" fill={isIMac ? '#94a3b8' : '#374151'} />
          </g>
        );
      })()}

      {/* ==================== TV ==================== */}
      {isTv && (
        <g>
          {/* Ambient wall glow behind OLED panel */}
          <ellipse cx="90" cy="56" rx="78" ry="44" fill={`url(#${uid}-glowA)`} opacity="0.28" />
          {/* Floor shadow */}
          <ellipse cx="90" cy="109" rx="68" ry="4.5" fill={`url(#${uid}-shadow)`} />

          {/* Minimalist brushed metallic dual feet */}
          <path d="M44 98 L36 108.5" stroke={p.frameMid} strokeWidth="3.2" strokeLinecap="round" />
          <path d="M136 98 L144 108.5" stroke={p.frameMid} strokeWidth="3.2" strokeLinecap="round" />

          {/* Ultra-thin gunmetal cinema frame */}
          <rect
            x="14"
            y="14"
            width="152"
            height="86"
            rx="4"
            fill="#17191f"
            stroke="#525866"
            strokeOpacity="0.55"
            strokeWidth="1.1"
          />

          {/* Edge-to-edge 4K OLED panel */}
          <g clipPath={`url(#${uid}-clip)`}>
            <rect x="17.5" y="17.5" width="145" height="79" rx="1.8" fill={`url(#${uid}-screen)`} />
            <ellipse cx="62" cy="48" rx="68" ry="42" fill={`url(#${uid}-glowA)`} />
            <ellipse cx="130" cy="70" rx="60" ry="38" fill={`url(#${uid}-glowB)`} />
            <path d="M17.5 72 C58 48, 114 78, 162.5 46 L162.5 96.5 L17.5 96.5 Z" fill={p.glowB} fillOpacity="0.14" />
            <path d="M17.5 17.5 L102 17.5 L54 96.5 L17.5 96.5 Z" fill={`url(#${uid}-glass)`} />
          </g>

          {/* Subtle center chin + pinpoint LED */}
          <rect x="82" y="99.5" width="16" height="1.6" rx="0.8" fill="#2d313a" />
          <circle cx="90" cy="98.3" r="0.95" fill="#fb923c" />
        </g>
      )}

      {/* ==================== PROJECTOR ==================== */}
      {isProjector && (
        <g>
          {/* Soft table shadow */}
          <ellipse cx="68" cy="97.5" rx="50" ry="5" fill={`url(#${uid}-shadow)`} />

          {/* Volumetric projection light cone */}
          <path d="M108 55 L174 22 V104 L108 75 Z" fill={`url(#${uid}-beam)`} />

          {/* Low-profile damped rubber feet */}
          <rect x="30" y="90" width="14" height="4" rx="2" fill="#272a32" />
          <rect x="88" y="90" width="14" height="4" rx="2" fill="#272a32" />

          {/* Brushed aluminum & charcoal studio projector chassis */}
          <rect
            x="18"
            y="38"
            width="98"
            height="53"
            rx="11"
            fill={`url(#${uid}-frame)`}
            stroke={`url(#${uid}-rim)`}
            strokeWidth="0.9"
          />
          {/* Recessed dark matte front faceplate */}
          <rect x="21.5" y="41.5" width="91" height="46" rx="8.5" fill="#181b22" />

          {/* Top subtle rim sheen */}
          <line x1="29" y1="40" x2="105" y2="40" stroke="#ffffff" strokeOpacity="0.45" strokeWidth="1" strokeLinecap="round" />

          {/* Micro-perforated acoustic speaker / cooling grille */}
          <g fill="#94a3b8" fillOpacity="0.34">
            {[0, 1, 2, 3, 4].map(row =>
              [0, 1, 2, 3, 4, 5].map(col => (
                <circle
                  key={`${row}-${col}`}
                  cx={31 + col * 5.2}
                  cy={52 + row * 5.6}
                  r="1.1"
                />
              ))
            )}
          </g>

          {/* Precision multi-element optical lens barrel */}
          <circle cx="88" cy="64.5" r="18" fill="#0d0f14" stroke="#64748b" strokeOpacity="0.55" strokeWidth="1.4" />
          <circle cx="88" cy="64.5" r="14.2" fill="#11141c" stroke="#334155" strokeWidth="1" />
          <circle cx="88" cy="64.5" r="10.8" fill={`url(#${uid}-lens)`} stroke="#93c5fd" strokeOpacity="0.42" strokeWidth="0.9" />
          {/* Optical coating specular reflections */}
          <ellipse cx="84.2" cy="60.4" rx="3.4" ry="2.1" transform="rotate(-28 84.2 60.4)" fill="#ffffff" fillOpacity="0.62" />
          <circle cx="92.2" cy="68.5" r="1.4" fill="#60a5fa" fillOpacity="0.5" />
          {/* Subtle status indicator */}
          <circle cx="31" cy="81" r="1.3" fill="#fb923c" />
        </g>
      )}
    </svg>
  );
}
