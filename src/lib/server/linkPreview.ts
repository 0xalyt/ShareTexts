import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(ip, prefix);
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6'); // transition/special-use, including Teredo
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6'); // 6to4 can embed a private IPv4 address
blocked.addSubnet('3fff::', 20, 'ipv6');

function publicAddress(ip: string): boolean {
  const family = isIP(ip);
  return family === 4 ? !blocked.check(ip)
    : family === 6 && globalV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

function publicUrl(raw: string): URL | null {
  if (raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (isIP(host) ? !publicAddress(host) : !host.includes('.') || /(?:^|\.)(localhost|local|internal|home|test|invalid|arpa)$/.test(host)) return null;
    url.hash = '';
    return url;
  } catch { return null; }
}

/** Pin the checked DNS answer to the connection; a second lookup would allow rebinding. */
async function publicGet(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  signal.throwIfAborted();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }]
    : await new Promise<LookupAddress[]>((resolve, reject) => {
      const aborted = () => reject(new Error('Preview timed out'));
      signal.addEventListener('abort', aborted, { once: true });
      void lookup(host, { all: true, verbatim: true }).then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', aborted));
    });
  if (signal.aborted || !addresses.length || addresses.some(a => !publicAddress(a.address))) throw new Error('Not a public destination');
  const address = addresses[0];
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      signal, agent: false, family: address.family,
      lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      headers: {
        'User-Agent': 'ShareTextsBot/1.0 (+https://sharetexts.online)',
        Accept: 'text/html,application/xhtml+xml,image/avif,image/webp,image/png,image/jpeg,image/gif',
        'Accept-Encoding': 'identity',
      },
    }, resolve);
    request.on('error', reject);
    request.end();
  });
}

async function readBody(response: IncomingMessage, cap: number, truncate: boolean): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response) {
    const bytes = Buffer.from(chunk);
    const remaining = cap - total;
    chunks.push(bytes.subarray(0, remaining));
    total += Math.min(bytes.length, remaining);
    if (bytes.length > remaining || total === cap) {
      response.destroy();
      if (!truncate) throw new Error('Image too large');
      break;
    }
  }
  return Buffer.concat(chunks, total);
}

function decode(s: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, key: string) => {
    if (!key.startsWith('#')) return entities[key.toLowerCase()] ?? whole;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

function metadata(html: string, url: URL) {
  const head = html.split(/<\/head\s*>/i, 1)[0].replace(/<!--[\s\S]*?(?:-->|$)|<script\b[^<>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, '');
  const tags = new Map<string, string>();
  // Don't rescan the remaining document for every malformed opening tag.
  for (const tag of head.match(/<meta\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi) ?? []) {
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4]);
    const name = (attrs.property || attrs.name || '').toLowerCase();
    if (attrs.content && !tags.has(name)) tags.set(name, attrs.content);
  }
  const meta = (...names: string[]) => names.map(n => tags.get(n)).find(Boolean) || null;
  const clean = (s: string | null) => s?.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  let image: string | null = null;
  try {
    const raw = meta('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src');
    if (raw) image = publicUrl(new URL(raw, url).href)?.href ?? null;
  } catch { /* keep the text card */ }
  return {
    url: url.href,
    title: clean(meta('og:title', 'twitter:title') || decode(head.match(/<title\b[^<>]*>([^<]*)<\/title\s*>/i)?.[1] || '')),
    description: clean(meta('og:description', 'twitter:description', 'description')),
    image, siteName: clean(meta('og:site_name')),
  };
}

function rasterType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /^(avif|avis)$/.test(bytes.toString('ascii', 8, 12))) return 'image/avif';
  return null;
}

async function fetchPreview(raw: string, image: boolean) {
  let url = publicUrl(raw);
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000); // entire redirect/DNS/body budget
  try {
    for (let hop = 0; hop < 4; hop++) {
      const response = await publicGet(url, controller.signal);
      const status = response.statusCode ?? 500;
      if (status >= 300 && status < 400) {
        response.destroy();
        const location = response.headers.location;
        url = location ? publicUrl(new URL(location, url).href) : null;
        if (!url) return null;
        continue;
      }
      const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (status !== 200 || (image ? !/^image\/(png|jpeg|webp|gif|avif)$/.test(type) : !['text/html', 'application/xhtml+xml'].includes(type))) {
        response.destroy();
        return null;
      }
      const body = await readBody(response, image ? 2 * 1024 * 1024 : 1024 * 1024, !image);
      if (!image) return { data: metadata(body.toString('utf8'), url) };
      const raster = rasterType(body);
      return raster ? { body, type: raster } : null;
    }
  } catch { /* blocked, timed out, oversized, or unavailable: keep the original link */ }
  finally { clearTimeout(timer); }
  return null;
}

const cache = new Map<string, { data: unknown; expires: number }>();
const attempts = new Map<string, { count: number; until: number }>();
let active = 0;

/** Shared by Express and Vercel. Never forwards the visitor's cookies, headers or IP. */
export async function handleLinkPreview(req: IncomingMessage, res: ServerResponse, trustedClientIp?: string) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.writeHead(405).end(); return; }
  const query = new URL(req.url || '/', 'http://localhost').searchParams;
  const raw = query.get('url') || '';
  const image = query.get('image') === '1';
  const url = publicUrl(raw);
  if (!url) { res.writeHead(400).end(); return; }
  const now = Date.now();
  // Express supplies its configured proxy-aware identity. The standalone
  // Vercel function uses the platform-replaced header; never trust it on bare Node.
  const ip = trustedClientIp ?? (process.env.VERCEL ? String(req.headers['x-forwarded-for'] || '').split(',')[0] : req.socket.remoteAddress || '');
  let limit = attempts.get(ip);
  if (!limit || now >= limit.until) { limit = { count: 0, until: now + 60_000 }; attempts.delete(ip); attempts.set(ip, limit); }
  if (attempts.size > 1000) attempts.delete(attempts.keys().next().value!);
  if (++limit.count > 60 || active >= 8) { res.setHeader('Retry-After', '60'); res.writeHead(429).end(); return; }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const hit = !image && cache.get(url.href);
  if (hit && hit.expires > now) { res.end(JSON.stringify(hit.data)); return; }
  active++;
  try {
    const result = await fetchPreview(url.href, image);
    if (image) {
      if (!result || !('body' in result)) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type', result.type);
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, max-age=600');
      res.end(result.body);
      return;
    }
    const data = result && 'data' in result ? result.data : { url: url.href, unavailable: true };
    cache.delete(url.href);
    cache.set(url.href, { data, expires: now + (result ? 600_000 : 30_000) });
    if (cache.size > 100) cache.delete(cache.keys().next().value!);
    res.end(JSON.stringify(data));
  } finally { active--; }
}
