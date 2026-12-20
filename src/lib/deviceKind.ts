export type DeviceKind = 'phone' | 'tablet' | 'laptop' | 'desktop' | 'tv' | 'projector';

/** Lightweight sync kind hint so the entry chunk does not pull in full deviceProfile.ts. */
export function currentDeviceKind(): DeviceKind {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/\b(projector|xgimi|nebula|dangbei|jmgo|optoma|freestyle)\b/i.test(ua)) return 'projector';
  if (/\b(smart-?tv|tizen|web0s|webos|bravia|googletv|android tv|fire\s?tv|appletv|roku|crkey|mitv)\b/i.test(ua)) return 'tv';
  if ((/Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1) || /\b(iPad|Tablet)\b/i.test(ua)) return 'tablet';
  if (/Android.*Mobile|iPhone|iPod|Windows Phone/i.test(ua)) return 'phone';
  if (/Android/i.test(ua)) return 'tablet';
  if (/\b(CrOS|Chromebook|MacBook|ThinkPad|Laptop)\b/i.test(ua)) return 'laptop';
  return 'desktop';
}
