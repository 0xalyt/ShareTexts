import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet, type RequestOptions } from 'node:https';
import { BlockList, isIP } from 'node:net';

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) nonPublic.addSubnet(network, prefix, 'ipv6');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(address: string, family: number): boolean {
  if (isIP(address) !== family) return false;
  if (family === 4) return !nonPublic.check(address, 'ipv4');
  return family === 6 && globalIPv6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
}

function requestPage(url: URL, options: RequestOptions): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    get(options, resolve).once('error', reject);
  });
}

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 6000;

export async function fetchPreview(
  url: URL,
  resolveHost = (hostname: string) => lookup(hostname, { all: true, order: 'verbatim' }),
  open = requestPage,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      controller.abort();
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([deadline, readPreview(url, resolveHost, open, controller.signal)]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readPreview(
  url: URL,
  resolveHost: (hostname: string) => Promise<{ address: string; family: number }[]>,
  open: typeof requestPage,
  signal: AbortSignal,
) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await resolveHost(hostname);
  if (!addresses.length || !addresses.every(({ address, family }) => isPublicAddress(address, family))) return null;
  signal.throwIfAborted();

  const selected = addresses[0];
  // Use the vetted IP as the actual socket destination. Preserve the HTTP
  // Host and TLS server name without resolving the hostname a second time.
  const response = await open(url, {
    hostname: selected.address,
    family: selected.family,
    port: url.protocol === 'https:' ? 443 : 80,
    servername: family ? '' : hostname.replace(/\.$/, ''),
    agent: false,
    path: url.pathname,
    signal,
    headers: {
      Host: url.host,
      'User-Agent': 'Mozilla/5.0 (compatible; ShareTextsBot/1.0; +https://sharetexts.online)',
      Accept: 'text/html,application/xhtml+xml',
    },
  });
  try {
    const status = response.statusCode ?? 0;
    const type = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (status < 200 || status >= 300 || (type !== 'text/html' && type !== 'application/xhtml+xml')) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const bytes of response) {
      const chunk = bytes.subarray(0, MAX_BYTES - total);
      chunks.push(chunk);
      total += chunk.byteLength;
      if (total >= MAX_BYTES) break;
    }
    const html = Buffer.concat(chunks, total).toString('utf8');
    const end = html.search(/<\/head>/i);
    const head = end < 0 ? html : html.slice(0, end);
    const title = metaContent(head, ['og:title', 'twitter:title'])
      ?? decodeEntities(head.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)?.[1] ?? '');
    const description = metaContent(head, ['og:description', 'twitter:description', 'description']);
    return { title: clean(title), description: clean(description) };
  } finally {
    response.destroy();
  }
}

function clean(value: string | null): string | null {
  return value?.replace(/\s+/g, ' ').trim().slice(0, 300) || null;
}

function metaContent(html: string, names: string[]): string | null {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]*?(?:property|name)=["']${name}["'][^>]*?content=["']([^"']*)["']`, 'i');
    const re2 = new RegExp(
      `<meta[^>]*?content=["']([^"']*)["'][^>]*?(?:property|name)=["']${name}["']`, 'i');
    const m = html.match(re) || html.match(re2);
    if (m && m[1].trim()) return decodeEntities(m[1].trim());
  }
  return null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; } });
}
