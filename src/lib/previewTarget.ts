const privatePath = /(?:^|[\/._;=-])(?:auth|authorize|callback|invite|invitation|join|login|log-in|magic-link|oauth2?|password|reset|secret|session|sign-in|signin|sso|token|verify)(?:$|[\/._;=-])/i;
const shareTextsHost = /(?:^|\.)(?:sharetexts\.online|sharetext-phi\.vercel\.app|sharetext-signaling\.(?:0xalyt|alighttt)\.workers\.dev)$/;

export function previewTarget(raw: string, localHostname?: string): URL | null {
  if (raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.port ||
        url.username || url.password || url.search ||
        hostname === localHostname?.toLowerCase().replace(/\.$/, '') || shareTextsHost.test(hostname) ||
        /(?:^|\.)(?:localhost|local|internal|test|lan|home\.arpa)$/.test(hostname) ||
        !/[.:]/.test(hostname)) return null;
    const pathname = decodeURIComponent(url.pathname);
    if (privatePath.test(pathname) || /%(?:[a-f\d]{2})/i.test(pathname)) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}
