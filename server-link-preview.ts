import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet, type RequestOptions } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Parser } from 'htmlparser2';
import { previewTarget } from './src/lib/previewTarget.js';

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
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 6000;
const resolveHost = (hostname: string) => lookup(hostname, { all: true, order: 'verbatim' });

export async function fetchPreview(
  url: URL,
  resolve = resolveHost,
  open = requestPage,
) {
  const result = await fetchResource(url, resolve, open, false);
  return result && 'data' in result ? result.data : null;
}

export async function fetchPreviewImage(url: URL, resolve = resolveHost, open = requestPage) {
  const result = await fetchResource(url, resolve, open, true);
  return result && 'body' in result ? result : null;
}

async function fetchResource(url: URL, resolve: typeof resolveHost, open: typeof requestPage, image: boolean) {
  if (!previewTarget(url.href)) return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      controller.abort();
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([deadline, readPreview(url, resolve, open, controller.signal, image)]);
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
  image: boolean,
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
      Accept: image ? 'image/avif,image/webp,image/png,image/jpeg,image/gif' : 'text/html,application/xhtml+xml',
      'Accept-Encoding': 'gzip, deflate, br',
    },
  });
  try {
    const status = response.statusCode ?? 0;
    const type = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (status < 200 || status >= 300 || (image ? !/^image\/(png|jpeg|gif|webp|avif)$/.test(type || '') : type !== 'text/html' && type !== 'application/xhtml+xml')) return null;
    const encoding = response.headers['content-encoding']?.trim().toLowerCase();
    let body;
    switch (encoding) {
      case 'gzip': body = pipeline(response, createGunzip(), () => {}); break;
      case 'deflate': body = pipeline(response, createInflate(), () => {}); break;
      case 'br': body = pipeline(response, createBrotliDecompress(), () => {}); break;
      case 'identity':
      case undefined: body = response; break;
      default: return null;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const cap = image ? IMAGE_MAX_BYTES : MAX_BYTES;
    for await (const bytes of body) {
      if (image && bytes.byteLength > cap - total) return null;
      const chunk = bytes.subarray(0, cap - total);
      chunks.push(chunk);
      total += chunk.byteLength;
      if (!image && total >= cap) break;
    }
    const bytes = Buffer.concat(chunks, total);
    if (!image) return { data: parseMetadata(bytes.toString('utf8'), url) };
    const raster = rasterType(bytes);
    return raster && raster === type ? { body: bytes, type: raster } : null;
  } finally {
    response.destroy();
  }
}

function clean(value: string | null): string | null {
  return value?.replace(/\s+/g, ' ').trim().slice(0, 300) || null;
}

const titleKeys = ['og:title', 'twitter:title'];
const descriptionKeys = ['og:description', 'twitter:description', 'description'];
const imageKeys = ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src'];
const previewKeys = new Set([...titleKeys, ...descriptionKeys, ...imageKeys, 'og:site_name']);

function parseMetadata(html: string, url: URL) {
  const metadata = new Map<string, string>();
  let depth = 0;
  let inTitle = false;
  let titleText = '';
  let title: string | null = null;
  const parser = new Parser({
    onopentag(name, attrs) {
      // Bound the tokenizer's open-tag stack, including for malformed markup.
      if (++depth > 64 || name === 'body') parser.pause();
      if (name === 'title' && title === null) inTitle = true;
      if (name !== 'meta') return;
      const key = (attrs.property ?? attrs.name)?.toLowerCase();
      if (!key || !previewKeys.has(key) || metadata.has(key)) return;
      const value = imageKeys.includes(key) ? attrs.content?.trim().slice(0, 2049) : clean(attrs.content ?? null);
      if (value) metadata.set(key, value);
    },
    ontext(value) {
      if (inTitle && titleText.length < 300) titleText += value.slice(0, 300 - titleText.length);
    },
    onclosetag(name, implied) {
      depth--;
      if (name === 'head') parser.pause();
      if (name === 'title' && inTitle && !implied) {
        title = clean(titleText);
        titleText = '';
        inTitle = false;
      }
    },
  });
  parser.end(html);
  let image: string | null = null;
  try {
    const raw = imageKeys.map(key => metadata.get(key)).find(Boolean);
    if (raw) image = previewTarget(new URL(raw, url).href)?.href ?? null;
  } catch { /* Invalid or private artwork leaves a useful text preview. */ }
  const siteName = metadata.get('og:site_name');
  return {
    title: metadata.get(titleKeys[0]) ?? metadata.get(titleKeys[1]) ?? title,
    description: metadata.get(descriptionKeys[0]) ?? metadata.get(descriptionKeys[1]) ?? metadata.get(descriptionKeys[2]) ?? null,
    ...(image ? { image } : {}),
    ...(siteName ? { siteName } : {}),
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
