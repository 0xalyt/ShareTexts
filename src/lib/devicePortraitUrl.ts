import { resolveModelName, resolvePeerDeviceKind, type DeviceKind } from './deviceProfile';
import { isGenericDeviceName, isGenericModelLabel } from './nearbyDeviceDisplay';

const MODEL_LIKE =
  /\d|\b(macbook|imac|mac studio|mac mini|thinkpad|redmi|galaxy|pixel|iphone|ipad|xps|xgimi|epson|nebula|projector|bravia|surface|zenbook|ideapad|vivobook|inspiron|pavilion|omen|legion|yoga|oneplus|poco|realme|oppo|vivo|motorola|moto|nothing phone|xperia)\b/i;

/** Real studio stills when every dynamic lookup fails. */
const FAMILY_STUDIO = {
  iphone: '/devices/iphone.webp',
  android: '/devices/android.webp',
  ipad: '/devices/ipad.webp',
  macbook: '/devices/macbook.webp',
  imac: '/devices/imac.webp',
  windowsLaptop: '/devices/windows-laptop.webp',
  phone: '/devices/phone.webp',
  tablet: '/devices/tablet.webp',
  desktop: '/devices/desktop.webp',
} as const;

function familyStudioSrc(kind: DeviceKind, model?: string, name?: string): string {
  const text = `${model ?? ''} ${name ?? ''}`.trim();
  if (/\biphone\b/i.test(text) || (kind === 'phone' && /\bios\b/i.test(text))) return FAMILY_STUDIO.iphone;
  if (/\bipad\b/i.test(text) || (kind === 'tablet' && /\b(ipad|apple)\b/i.test(text))) return FAMILY_STUDIO.ipad;
  if (/\bimac\b/i.test(text)) return FAMILY_STUDIO.imac;
  if (/\b(macbook|mac)\b/i.test(text)) return FAMILY_STUDIO.macbook;
  if (kind === 'tablet') return FAMILY_STUDIO.tablet;
  if (kind === 'phone') {
    if (/\b(android|pixel|galaxy|redmi|xiaomi|oneplus|poco|oppo|vivo|realme|motorola|nothing)\b/i.test(text)) {
      return FAMILY_STUDIO.android;
    }
    return FAMILY_STUDIO.phone;
  }
  if (kind === 'laptop' || kind === 'desktop' || kind === 'tv' || kind === 'projector') {
    if (/\b(mac|apple)\b/i.test(text)) return FAMILY_STUDIO.macbook;
    return FAMILY_STUDIO.windowsLaptop;
  }
  return FAMILY_STUDIO.desktop;
}

function tokenModelQuery(text: string): string {
  const sm = text.match(/\b(SM-[A-Z]\d{3}[A-Z0-9]*)\b/i);
  if (sm) {
    const resolved = resolveModelName(sm[1]);
    return resolved || sm[1];
  }
  const cph = text.match(/\b(CPH\d{4}|A0\d{2,3})\b/i);
  if (cph) {
    const resolved = resolveModelName(cph[1]);
    return resolved || cph[1];
  }
  const m200 = text.match(/\b(M\d{4}[A-Z0-9]+)\b/i);
  if (m200) {
    const resolved = resolveModelName(m200[1]);
    return resolved || m200[1];
  }
  return '';
}

/** The model text to look a real photo up by, or '' when nothing specific is known. */
function devicePhotoQuery(model?: string, name?: string): string {
  const m = (model ?? '').trim();
  if (m && !isGenericModelLabel(m)) {
    const fromModel = tokenModelQuery(m) || m;
    if (!isGenericModelLabel(fromModel)) return fromModel;
  }
  const n = (name ?? '').trim();
  if (!n || isGenericDeviceName(n) || isGenericModelLabel(n)) return '';
  const fromToken = tokenModelQuery(n);
  if (fromToken) return fromToken;
  if (MODEL_LIKE.test(n)) return n;
  const pixel = n.match(/\b(Pixel(?:\s+\d+(?:\s+(?:Pro|a|Fold))?)?)\b/i);
  if (pixel) return pixel[1];
  return '';
}

export type PortraitPhotoSource = 'api' | 'studio' | 'none';

export function portraitImagePlan(
  kind: DeviceKind | string,
  model?: string,
  name?: string,
): { src: string; source: PortraitPhotoSource } {
  const resolvedKind = resolvePeerDeviceKind(kind, model, name);
  const query = devicePhotoQuery(model, name);
  if (query) {
    return {
      src: `/api/device-image?model=${encodeURIComponent(query)}&kind=${encodeURIComponent(resolvedKind)}`,
      source: 'api',
    };
  }
  return { src: familyStudioSrc(resolvedKind, model, name), source: 'studio' };
}

/** Warm portrait bytes before a card paints (Nearby list updates). */
export function studioFallbackSrc(kind: DeviceKind | string, model?: string, name?: string): string {
  const resolvedKind = resolvePeerDeviceKind(kind, model, name);
  return familyStudioSrc(resolvedKind, model, name);
}

export function prefetchPortraitImage(kind: DeviceKind | string, model?: string, name?: string): void {
  if (typeof Image === 'undefined') return;
  const plan = portraitImagePlan(kind, model, name);
  const studio = studioFallbackSrc(kind, model, name);
  for (const src of new Set([plan.src, studio])) {
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
  }
}