export const DESKTOP_PROFILE = { viewport: { width: 1280, height: 860 }, locale: 'en' };
export const PHONE_PROFILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en' };

export async function blockProductionWorker(context, { hostOnly = false } = {}) {
  await context.route(hostOnly ? /https?:\/\/[^/]*\.workers\.dev\// : /workers\.dev/, route => route.abort());
  await context.routeWebSocket(hostOnly ? /wss?:\/\/[^/]*\.workers\.dev\// : /workers\.dev/, route => route.close());
}

export function recordPageErrors(page, errors, name) {
  page.on('pageerror', error => errors.push(name ? `[${name}] pageerror: ${error.message}` : error.message));
}
