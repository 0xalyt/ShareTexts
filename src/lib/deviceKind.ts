/** Coarse device kind from the user agent — display hint only. */
function detectDeviceKind(ua: string, touchPoints = 0): 'phone' | 'tablet' | 'desktop' {
  if (/Macintosh/i.test(ua) && touchPoints > 1) return 'tablet'; // iPadOS desktop user agent
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Android.*Mobile|iPhone|iPod|Windows Phone/i.test(ua)) return 'phone';
  if (/Android/i.test(ua)) return 'tablet';
  return 'desktop';
}

export function currentDeviceKind(): 'phone' | 'tablet' | 'desktop' {
  return typeof navigator === 'undefined' ? 'desktop' : detectDeviceKind(navigator.userAgent, navigator.maxTouchPoints);
}
