/**
 * In-app SPA navigation for routes rendered by AppContent.
 *
 * RoomWorkspaceProvider sits above AppContent, so keeping route switches
 * inside the SPA preserves live WebRTC data channels, relay sockets, and
 * in-flight file transfers when the user visits Docs, About, Legal,
 * Changelog, a Temporary Space, or returns home.
 *
 * Prerendered static routes outside AppContent (such as /guides) and
 * external links are intentionally left to normal browser navigation.
 */

const STATIC_IN_APP_PATHS = new Set([
  '/',
  '/docs',
  '/about',
  '/privacy',
  '/terms',
  '/changelog',
]);

const SPACE_ACTION_RE = /^\/space\/(create|join)\/?$/i;
const SPACE_VIEW_RE = /^\/space\/[0-9a-f-]{36}$/i;

export function isInAppRoute(pathname: string): boolean {
  return (
    STATIC_IN_APP_PATHS.has(pathname) ||
    SPACE_ACTION_RE.test(pathname) ||
    SPACE_VIEW_RE.test(pathname)
  );
}

export function navigateInApp(target: string): void {
  if (typeof window === 'undefined') return;
  const prevHref = window.location.href;
  const prevPathname = window.location.pathname;
  const prevHash = window.location.hash;
  const current = prevPathname + window.location.search + prevHash;
  if (target !== current) {
    window.history.pushState({}, '', target);
  }
  window.dispatchEvent(new Event('st:navigate'));
  // history.pushState never fires hashchange; notify hash-driven views
  // (such as Docs chapters) when navigating on the same pathname clears or
  // changes the URL fragment.
  if (window.location.pathname === prevPathname && window.location.hash !== prevHash) {
    const hashEvent = typeof HashChangeEvent === 'function'
      ? new HashChangeEvent('hashchange', { oldURL: prevHref, newURL: window.location.href })
      : new Event('hashchange');
    window.dispatchEvent(hashEvent);
  }
  if (!target.includes('#')) {
    window.scrollTo?.(0, 0);
  }
}

export function onInAppLinkClick(event: MouseEvent): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement)) return;
  if (anchor.hasAttribute('download')) return;
  const linkTarget = anchor.getAttribute('target');
  if (linkTarget && linkTarget !== '_self') return;

  const rawHref = anchor.getAttribute('href');
  if (!rawHref || rawHref.startsWith('#')) return;

  let url: URL;
  try {
    url = new URL(anchor.href, window.location.href);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) return;
  if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) {
    return;
  }
  if (!isInAppRoute(url.pathname)) return;

  event.preventDefault();
  navigateInApp(url.pathname + url.search + url.hash);
}
