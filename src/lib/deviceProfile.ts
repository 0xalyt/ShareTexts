/**
 * deviceProfile — high-entropy device & browser detection plus honest local override.
 *
 * Uses NavigatorUAData.getHighEntropyValues() when available (Chromium) paired
 * with UA parsing for phones, tablets, laptops, desktops, TVs, and projectors.
 * When browser privacy caps hide the exact model (iOS Safari, Firefox, Brave,
 * desktop browsers), `model` stays empty unless the user explicitly chooses
 * their device in the lightweight selector — we never invent or guess a chassis.
 */

export type DeviceKind = 'phone' | 'tablet' | 'laptop' | 'desktop' | 'tv' | 'projector';

export const DEVICE_KINDS: readonly DeviceKind[] = [
  'phone',
  'laptop',
  'desktop',
  'tablet',
  'tv',
  'projector',
] as const;

export interface DeviceProfileOverride {
  kind?: DeviceKind;
  model?: string;
}

export interface DetectedDeviceProfile {
  kind: DeviceKind;
  model: string;
  browser: string;
  detectedModel: string;
  detectedKind: DeviceKind;
  hasOverride: boolean;
}

const PROFILE_STORAGE_KEY = 'sharetext.deviceProfile.v1';
const MODEL_MAX = 40;
const KIND_SET = new Set<string>(DEVICE_KINDS);

let modelCodeMapCache: Record<string, string> | null = null;

async function loadModelCodeMap(): Promise<Record<string, string>> {
  if (modelCodeMapCache) return modelCodeMapCache;
  try {
    const mod = await import('./deviceModelCatalog');
    modelCodeMapCache = mod.MODEL_CODE_MAP;
  } catch {
    modelCodeMapCache = {};
  }
  return modelCodeMapCache;
}

function sanitizeModelText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\x00-\x1F\x7F<>]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, MODEL_MAX);
}

/** Resolve raw hardware build codes to friendly names while preserving unknown real models. */
function resolveModelName(raw: string, map: Record<string, string> | null = modelCodeMapCache): string {
  const clean = sanitizeModelText(raw);
  if (!clean || /^(wv|k|android|linux|generic|unknown)$/i.test(clean)) return '';
  if (map) {
    const upper = clean.toUpperCase();
    if (map[upper]) return map[upper];
    // Prefix match for regional Samsung suffixes (e.g. SM-S928W / SM-S928N → SM-S928B)
    const smPrefix = upper.match(/^(SM-[A-Z]\d{3})[A-Z0-9]*$/);
    if (smPrefix) {
      const match = map[`${smPrefix[1]}B`] || map[smPrefix[1]];
      if (match) return match;
    }
  }
  return clean;
}

/** Parse exact Android/TV/Projector model from a user-agent string when exposed. */
export function parseModelFromUA(ua: string): string {
  if (!ua) return '';
  // Android Build/ form or closing-paren form
  if (/Android/i.test(ua)) {
    const m = ua.match(/Android[^;)]*;\s*([^;)]+?)\s+Build\//i)
      || ua.match(/Android[^;)]*;\s*([^;)]+?)\)(?:\s|$)/)
      || ua.match(/;\s*([^;)]+?)\s+Build\//i);
    const candidate = resolveModelName(m?.[1] ?? '');
    if (candidate) return candidate;
    const wv = ua.match(/;\s*wv\).*?;\s*([^;)]+?)\s+Build\//i);
    if (wv) {
      const wrapped = resolveModelName(wv[1] ?? '');
      if (wrapped) return wrapped;
    }
  }
  // Smart TVs & projectors often announce hardware tokens directly in the UA
  const tvOrProj = ua.match(/\b(BRAVIA\s+[\w-]+|XGIMI\s+[\w-]+|Nebula\s+[\w-]+|MiTV[\w-]*|AFT[A-Z]{2,3}|SHIELD\s+Android\s+TV|AppleTV[\d,]*|Chromecast|Roku[\w\s-]{0,16})\b/i);
  if (tvOrProj) return sanitizeModelText(tvOrProj[1]);
  return '';
}

/** Detect coarse device class from UA + touch points + optional UA-CH formFactors. */
function detectDeviceKindFromSignals(
  ua: string,
  touchPoints = 0,
  formFactors: readonly string[] = [],
  modelHint = '',
): DeviceKind {
  const combined = `${ua} ${modelHint}`;
  if (/\b(projector|xgimi|nebula|dangbei|jmgo|benq\s*proj|optoma|epson\s*eh|freestyle)\b/i.test(combined)) {
    return 'projector';
  }
  if (
    formFactors.some(f => f.toLowerCase() === 'tv') ||
    /\b(smart-?tv|tizen|web0s|webos|bravia|googletv|android tv|fire\s?tv|aft[a-z]{2,3}|appletv|roku|crkey|mitv|netcast|viera|shield android tv)\b/i.test(combined)
  ) {
    return 'tv';
  }
  if (
    formFactors.some(f => f.toLowerCase() === 'tablet') ||
    (/Macintosh/i.test(ua) && touchPoints > 1) ||
    /\b(iPad|Tablet|Galaxy Tab|SM-X\d+|SM-T\d+|Surface Pro)\b/i.test(combined)
  ) {
    return 'tablet';
  }
  if (
    formFactors.some(f => f.toLowerCase() === 'mobile') ||
    /Android.*Mobile|iPhone|iPod|Windows Phone/i.test(ua) ||
    /\b(iPhone|Pixel\s+\d|Galaxy\s+[SAZF]|Redmi|OnePlus|POCO|Nothing Phone)\b/i.test(modelHint)
  ) {
    return 'phone';
  }
  if (/Android/i.test(ua)) return 'tablet';
  if (/\b(CrOS|Chromebook|MacBook|ThinkPad|ZenBook|IdeaPad|Spectre|XPS\s+\d|Surface Laptop|Laptop|Notebook)\b/i.test(combined)) {
    return 'laptop';
  }
  return 'desktop';
}

/** Infer the best visual device class for a remote peer (also handles legacy servers that normalize kind → desktop). */
export function resolvePeerDeviceKind(kind: DeviceKind | string, model?: string, name?: string): DeviceKind {
  const base: DeviceKind = KIND_SET.has(kind) ? (kind as DeviceKind) : 'desktop';
  if (base !== 'desktop') return base;
  const text = `${model ?? ''} ${name ?? ''}`.trim();
  if (!text) return base;
  if (/\b(projector|xgimi|nebula|dangbei|jmgo|optoma|benq|epson|freestyle)\b/i.test(text)) return 'projector';
  if (/\b(smart\s?tv|oled\s?tv|qled|bravia|apple\s?tv|fire\s?tv|google\s?tv|android\s?tv|roku|mitv|shield tv|\btv\b)\b/i.test(text)) return 'tv';
  if (/\b(macbook|chromebook|thinkpad|laptop|notebook|zenbook|ideapad|spectre|xps\s?\d|surface laptop|vivobook|legion|zephyrus|omen|pavilion|envy|latitude|inspiron|gram)\b/i.test(text)) {
    return 'laptop';
  }
  if (/\b(ipad|galaxy tab|tablet)\b/i.test(text)) return 'tablet';
  if (/\b(iphone|pixel|redmi|oneplus|poco|galaxy s\d|galaxy a\d|galaxy z|phone)\b/i.test(text)) return 'phone';
  return base;
}

/** Synchronous browser detection from user-agent string (and optional UA-CH brands). */
export function detectBrowserFromSignals(
  ua: string,
  brands?: readonly { brand: string; version?: string }[],
): string {
  if (brands && brands.length > 0) {
    const names = brands.map(b => b.brand.toLowerCase());
    if (names.some(n => n.includes('brave'))) return 'Brave';
    if (names.some(n => n.includes('vivaldi'))) return 'Vivaldi';
    if (names.some(n => n.includes('opera gx'))) return 'Opera GX';
    if (names.some(n => n.includes('opera'))) return 'Opera';
    if (names.some(n => n.includes('edge'))) return 'Edge';
    if (names.some(n => n.includes('samsung'))) return 'Samsung Internet';
  }
  if (/Brave/i.test(ua)) return 'Brave';
  if (/Vivaldi\//i.test(ua)) return 'Vivaldi';
  if (/OPX\//i.test(ua)) return 'Opera GX';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/Edg\/|EdgA\/|EdgiOS\//i.test(ua)) return 'Edge';
  if (/SamsungBrowser\//i.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS\//i.test(ua)) return 'Firefox';
  if (/CriOS\//i.test(ua)) return 'Chrome';
  if (/Chrome\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return '';
}

interface NavigatorUADataLike {
  brands?: readonly { brand: string; version: string }[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{
    model?: string;
    platform?: string;
    formFactors?: string[];
    fullVersionList?: readonly { brand: string; version: string }[];
  }>;
}

interface NavigatorWithExtras extends Navigator {
  userAgentData?: NavigatorUADataLike;
  brave?: { isBrave?: () => Promise<boolean> };
}

let cachedHighEntropy: { kind: DeviceKind; model: string; browser: string } | null = null;
/** Last profile signature pushed to listeners — avoids duplicate announces. */
let lastProfileSignal = '';
const profileListeners = new Set<() => void>();

function emitProfileChangeIfNeeded(): void {
  const p = getLocalDeviceProfileSync();
  const sig = `${p.kind}\0${p.model}\0${p.browser}`;
  if (sig === lastProfileSignal) return;
  lastProfileSignal = sig;
  for (const listener of profileListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function onDeviceProfileChange(listener: () => void): () => void {
  profileListeners.add(listener);
  return () => { profileListeners.delete(listener); };
}

function readDeviceProfileOverride(): DeviceProfileOverride {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { kind?: unknown; model?: unknown };
    const kind = typeof parsed.kind === 'string' && KIND_SET.has(parsed.kind) ? (parsed.kind as DeviceKind) : undefined;
    const model = typeof parsed.model === 'string' ? sanitizeModelText(parsed.model) : undefined;
    return { ...(kind ? { kind } : {}), ...(model ? { model } : {}) };
  } catch {
    return {};
  }
}

export function writeDeviceProfileOverride(override: DeviceProfileOverride): void {
  const clean: DeviceProfileOverride = {
    ...(override.kind && KIND_SET.has(override.kind) ? { kind: override.kind } : {}),
    ...(override.model ? { model: sanitizeModelText(override.model) } : {}),
  };
  try {
    if (!clean.kind && !clean.model) localStorage.removeItem(PROFILE_STORAGE_KEY);
    else localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(clean));
  } catch { /* private mode */ }
  emitProfileChangeIfNeeded();
}

export function clearDeviceProfileOverride(): void {
  writeDeviceProfileOverride({});
}

/** Synchronous snapshot (uses cached high-entropy values once resolved, plus any local override). */
export function getLocalDeviceProfileSync(): DetectedDeviceProfile {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithExtras) : undefined;
  const detectedModel = cachedHighEntropy?.model ?? parseModelFromUA(ua);
  const detectedKind = cachedHighEntropy?.kind ?? detectDeviceKindFromSignals(
    ua,
    nav?.maxTouchPoints ?? 0,
    [],
    detectedModel,
  );
  const browser = cachedHighEntropy?.browser ?? detectBrowserFromSignals(ua, nav?.userAgentData?.brands);
  const override = readDeviceProfileOverride();
  return {
    kind: override.kind ?? detectedKind,
    model: override.model ?? detectedModel,
    browser,
    detectedModel,
    detectedKind,
    hasOverride: !!(override.kind || override.model),
  };
}

/** Async high-entropy detection (UA-CH getHighEntropyValues + navigator.brave). Cached after first run. */
export async function detectLocalDeviceProfileAsync(): Promise<DetectedDeviceProfile> {
  if (typeof navigator === 'undefined') return getLocalDeviceProfileSync();
  if (!cachedHighEntropy) {
    const nav = navigator as NavigatorWithExtras;
    const ua = nav.userAgent || '';
    const modelMap = await loadModelCodeMap();
    let model = resolveModelName(parseModelFromUA(ua), modelMap);
    let formFactors: string[] = [];
    let brands = nav.userAgentData?.brands;

    try {
      if (typeof nav.userAgentData?.getHighEntropyValues === 'function') {
        const he = await Promise.race([
          nav.userAgentData.getHighEntropyValues(['model', 'platform', 'formFactors', 'fullVersionList']),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 1200)),
        ]);
        if (he) {
          const heModel = resolveModelName(he.model ?? '', modelMap);
          if (heModel) model = heModel;
          if (Array.isArray(he.formFactors)) formFactors = he.formFactors;
          if (Array.isArray(he.fullVersionList) && he.fullVersionList.length > 0) brands = he.fullVersionList;
        }
      }
    } catch { /* UA-CH denied or unsupported */ }

    let browser = detectBrowserFromSignals(ua, brands);
    try {
      if (typeof nav.brave?.isBrave === 'function') {
        const isBrave = await Promise.race([
          nav.brave.isBrave(),
          new Promise<boolean>(resolve => setTimeout(() => resolve(false), 300)),
        ]);
        if (isBrave) browser = 'Brave';
      }
    } catch { /* ignore */ }

    const kind = detectDeviceKindFromSignals(ua, nav.maxTouchPoints ?? 0, formFactors, model);
    cachedHighEntropy = { kind, model, browser };
    emitProfileChangeIfNeeded();
  }
  return getLocalDeviceProfileSync();
}
