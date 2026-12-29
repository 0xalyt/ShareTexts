import { resolvePeerDeviceKind, type DeviceKind } from './deviceProfile';
import { isGenericDeviceName, isGenericModelLabel } from './nearbyDeviceDisplay';

const MODEL_LIKE =
  /\d|\b(macbook|imac|mac studio|mac mini|thinkpad|redmi|galaxy|pixel|iphone|ipad|xps|xgimi|epson|nebula|projector|bravia|surface|zenbook|ideapad|vivobook|inspiron|pavilion|omen|legion|yoga|oneplus|poco|realme|oppo|vivo|motorola|moto|nothing phone|xperia)\b/i;

/** Curated studio product stills when the exact model is unknown (privacy-capped
 *  browsers) — still a real photo tile, not the vector silhouette. */
const STUDIO_BY_KIND: Record<DeviceKind, string> = {
  phone: '/devices/phone.webp',
  tablet: '/devices/tablet.webp',
  laptop: '/devices/desktop.webp',
  desktop: '/devices/desktop.webp',
  tv: '/devices/desktop.webp',
  projector: '/devices/desktop.webp',
};

/** The model text to look a real photo up by, or '' when nothing specific is known. */
export function devicePhotoQuery(model?: string, name?: string): string {
  const m = (model ?? '').trim();
  if (m && !isGenericModelLabel(m)) return m;
  const n = (name ?? '').trim();
  if (!n || isGenericDeviceName(n) || isGenericModelLabel(n)) return '';
  if (MODEL_LIKE.test(n)) return n;
  // Hardware build codes sometimes land in the display name before model is set.
  const sm = n.match(/\b(SM-[A-Z]\d{3}[A-Z0-9]*)\b/i);
  if (sm) return sm[1];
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
  return { src: STUDIO_BY_KIND[resolvedKind], source: 'studio' };
}

/** Warm portrait bytes before a card paints (Nearby list updates). */
export function studioFallbackSrc(kind: DeviceKind | string, model?: string, name?: string): string {
  const resolvedKind = resolvePeerDeviceKind(kind, model, name);
  return STUDIO_BY_KIND[resolvedKind];
}

export function prefetchPortraitImage(kind: DeviceKind | string, model?: string, name?: string): void {
  if (typeof Image === 'undefined') return;
  const { src } = portraitImagePlan(kind, model, name);
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
}