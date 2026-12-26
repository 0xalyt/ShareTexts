/**
 * deviceImage — same-origin real product photo lookup for Nearby device cards.
 *
 * Resolves "/api/device-image?model=<name>&kind=<kind>" to a real photo of that
 * exact device model from Wikimedia Commons / Wikipedia, with no API keys.
 *
 * Accuracy first: a candidate image is only used when its file name (or the
 * Commons category it lives in) carries EVERY significant word of the requested
 * model, and never when it names a different variant (e.g. "Pro Max" for
 * "iPhone 15 Pro", "Redmi 9A" for "Redmi 9 Activ"). When nothing accurate is
 * found the endpoint answers 404 and the card keeps its hardware silhouette.
 *
 * SSRF-safe by construction: the model text is only ever sent as a query
 * parameter to fixed Wikimedia API endpoints, and image bytes are only fetched
 * from https://upload.wikimedia.org/wikipedia/.
 *
 * Runtime-neutral (fetch, AbortController, URL): the Express dev server imports
 * this file directly; worker/src/deviceImage.ts is a generated copy because
 * worker/ may not import src/ (import-boundary gate). Keep them identical via
 * After editing this file, copy it to worker/src/deviceImage.ts.
 */

interface DeviceImageResult {
  status: 200 | 400 | 404;
  body?: Uint8Array;
  contentType?: string;
  source?: string;
}

const API_TIMEOUT_MS = 3500;
const IMAGE_TIMEOUT_MS = 3500;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MODEL_MAX = 80;
const THUMB_WIDTH = 480;
const UA = 'ShareTextsDeviceImage/1.0 (https://sharetexts.online; nearby device portraits)';
const KINDS = new Set(['phone', 'tablet', 'laptop', 'desktop', 'tv', 'projector']);

const GENERIC_MODELS = new Set([
  'phone', 'tablet', 'laptop', 'desktop', 'tv', 'projector', 'computer', 'pc', 'linux pc',
  'windows pc', 'mac', 'android', 'android phone', 'android tablet', 'device', 'smart tv',
  'linux workstation', 'windows', 'linux', 'chromebook', 'desktop pc', 'unknown',
]);

/** Words that describe the picture, not the product. */
const DESCRIPTOR_WORDS = new Set([
  'file', 'jpg', 'jpeg', 'png', 'webp', 'the', 'a', 'an', 'of', 'in', 'on', 'at', 'with', 'and',
  'front', 'back', 'rear', 'side', 'view', 'top', 'bottom', 'left', 'right', 'photo', 'image',
  'black', 'white', 'silver', 'gold', 'golden', 'blue', 'green', 'red', 'pink', 'purple', 'gray',
  'grey', 'graphite', 'midnight', 'starlight', 'titanium', 'natural', 'space', 'sierra',
  'inch', 'gen', 'generation', 'early', 'late', 'mid', 'model', 'new', 'apple', 'lenovo', 'dell',
  'hp', 'asus', 'acer', 'microsoft', 'samsung', 'xiaomi', 'sony', 'lg', 'google', 'huawei',
  'honor', 'oppo', 'vivo', 'realme', 'oneplus', 'motorola', 'nokia', 'epson', 'benq', 'anker',
  'screen', 'open', 'closed', 'laptop', 'notebook', 'phone', 'smartphone', 'tablet', 'desktop',
  'computer', 'tv', 'projector', 'lcd', 'display', 'monitor', 'retouch', 'retouched', 'no',
  'shadow', 'bg', 'background', 'png', 'product', 'official', 'render', 'unsplash', 'flickr',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december',
]);

/** Picture subjects that are not a clean product photo of the device. */
const REJECT_WORDS = /\b(logo|logos|icon|icons|flag|map|wordmark|symbol|badge|headquarters|booth|store|shop|keyboard|battery|motherboard|teardown|disassembl\w*|inside|internal|port|ports|camera|lens|remote|lamp|damaged|broken|swollen|repair|emulator|screenshot|meme|box|packaging|package|case|cases|cover|comparison|compare|versus|vs|diagram|chart|people|person|man|woman|hands?|holding|using|meetup|conference|museum|cinema|theatre|theater|planetarium|stamp|advertisement|ad|manual|schematic|pcb|chip|cpu|vector|series)\b/i;

const VARIANT_WORDS = new Set([
  'max', 'plus', 'ultra', 'mini', 'lite', 'pro', 'air', 'se', 'fe', 'neo', 'prime', 'power',
  'play', 'activ', 'active', 'note', 'edge', 'fold', 'flip', 'carbon', 'yoga', 'nano', 'xl',
  'slim', 'studio', 'touch', 's', 'e', 'c', 'a', 'i', 't', 'x',
]);

function normalizeModelQuery(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MODEL_MAX);
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/^file:/, '')
    .replace(/\.(jpe?g|png|webp|svg|gif|tiff?)$/i, '')
    .replace(/(\d+)\s*(?:"|''|inch|-inch|in\b)/g, '$1')
    .split(/[^a-z0-9+]+/)
    .filter(Boolean);
}

function significantTokens(model: string): string[] {
  return words(model).filter(w => !['the', 'a', 'of', 'with', 'and'].includes(w));
}

interface Candidate {
  title: string;
  mime: string;
  thumburl?: string;
  url?: string;
  score: number;
}

function scoreCandidate(title: string, mime: string, model: string, categoryExact: boolean, kind: string): number {
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return -1;
  const plain = title.replace(/^File:/, '').replace(/_/g, ' ');
  if (REJECT_WORDS.test(plain)) return -1;
  const fileWords = words(title);
  const fileSet = new Set(fileWords);
  const wanted = significantTokens(model);
  if (wanted.length === 0) return -1;

  // A projector request must resolve to a projector photo, never to a
  // same-brand product of another kind (e.g. "Epson.JPG").
  const wantsProjector = kind === 'projector' || wanted.includes('projector') || wanted.includes('projectors');
  const looksLikeProjector = /projector|projektor|beamer|\bpj\b/i.test(plain);
  if (wantsProjector && !looksLikeProjector && !categoryExact) return -1;

  const missing = wanted.filter(t => !fileSet.has(t) && !(t === 'projectors' && fileSet.has('projector')));
  if (missing.length > 0) {
    // Brand-level projector request ("Epson projector"): a file in the
    // brand's projector category that shows a projector is accurate enough.
    const brandLevelProjector = wantsProjector && missing.every(t => t === 'projector' || t === 'projectors');
    if (brandLevelProjector && looksLikeProjector && wanted.some(t => fileSet.has(t))) {
      // ok
    } else if (categoryExact && missing.length === wanted.length && !fileWords.some(w => /\d/.test(w))) {
      // Inside the exact model category, file names may omit the model name.
    } else {
      return -1;
    }
  }

  // Reject a different variant: a variant word or model number in the file
  // name that the requested model does not contain.
  const wantedSet = new Set(wanted);
  for (const w of fileWords) {
    if (wantedSet.has(w) || w === 'projectors') continue;
    if (VARIANT_WORDS.has(w)) return -1;
    if (/\d/.test(w) && !/^(19|20)\d{2}$/.test(w) && !/^\d{6,}$/.test(w)) {
      // Model numbers are fine for a brand-level projector request.
      if (wantsProjector && looksLikeProjector) continue;
      return -1;
    }
  }

  let score = 100 - Math.min(40, fileWords.length * 2);
  if (missing.length === 0) score += 40;
  if (fileWords.join(' ').startsWith(wanted.join(' '))) score += 25;
  if (/\b(back|rear)\b/.test(plain)) score -= 8;
  if (/\b(store|display|mall|stand)\\b/i.test(plain)) score -= 15;
  if (fileWords.some(w => /^\d{6,}$/.test(w))) score -= 20; // Flickr-style snapshots
  if (mime === 'image/jpeg') score += 3;
  return score;
}

function allowedImageUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.hostname === 'thumb.wikimedia.org') u.hostname = 'upload.wikimedia.org';
  if (u.hostname !== 'upload.wikimedia.org') return null;
  if (!u.pathname.startsWith('/wikipedia/')) return null;
  if (/\.svg(\/|$)/i.test(u.pathname)) return null;
  u.search = '';
  u.hash = '';
  return u.toString();
}

async function fetchJson(url: string, deadline: number): Promise<unknown | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 150) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(API_TIMEOUT_MS, remaining));
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Api-User-Agent': UA, Accept: 'application/json' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function api(host: string, params: Record<string, string>): string {
  const q = new URLSearchParams({ action: 'query', format: 'json', formatversion: '1', ...params });
  return `https://${host}/w/api.php?${q.toString()}`;
}

interface ImageInfoPage { title: string; imageinfo?: { mime?: string; thumburl?: string; url?: string }[] }

function pagesOf(data: unknown): ImageInfoPage[] {
  const pages = (data as { query?: { pages?: Record<string, ImageInfoPage> } } | null)?.query?.pages;
  return pages ? Object.values(pages) : [];
}

const IMAGEINFO = { prop: 'imageinfo', iiprop: 'url|mime|size', iiurlwidth: String(THUMB_WIDTH) };

async function commonsPrefix(model: string, deadline: number): Promise<Candidate[]> {
  const data = await fetchJson(api('commons.wikimedia.org', {
    generator: 'prefixsearch', gpssearch: model, gpsnamespace: '6', gpslimit: '30', ...IMAGEINFO,
  }), deadline);
  return pagesOf(data).map(p => ({
    title: p.title, mime: p.imageinfo?.[0]?.mime ?? '', thumburl: p.imageinfo?.[0]?.thumburl,
    url: p.imageinfo?.[0]?.url, score: 0,
  }));
}

async function commonsCategoryFiles(category: string, deadline: number): Promise<{ files: Candidate[]; subcats: string[] }> {
  const data = await fetchJson(api('commons.wikimedia.org', {
    generator: 'categorymembers', gcmtitle: category, gcmlimit: '80', gcmtype: 'file|subcat', ...IMAGEINFO,
  }), deadline);
  const files: Candidate[] = [];
  const subcats: string[] = [];
  for (const p of pagesOf(data)) {
    if (p.title.startsWith('Category:')) subcats.push(p.title);
    else files.push({ title: p.title, mime: p.imageinfo?.[0]?.mime ?? '', thumburl: p.imageinfo?.[0]?.thumburl, url: p.imageinfo?.[0]?.url, score: 0 });
  }
  return { files, subcats };
}

async function wikipediaPageFiles(model: string, deadline: number): Promise<Candidate[]> {
  const data = await fetchJson(api('en.wikipedia.org', {
    titles: model, redirects: '1', generator: 'images', gimlimit: '60', ...IMAGEINFO,
  }), deadline);
  // Only trust the article when it is the article for this model: its title
  // must contain every model word (redirects to a series page are fine only
  // if the series name still carries them).
  const d = data as { query?: { pages?: Record<string, ImageInfoPage & { missing?: unknown }>; redirects?: { to: string }[]; normalized?: { to: string }[] } } | null;
  if (!d?.query) return [];
  const resolved = d.query.redirects?.[0]?.to ?? d.query.normalized?.[0]?.to ?? model;
  const resolvedWords = new Set(words(resolved));
  if (!significantTokens(model).every(t => resolvedWords.has(t))) return [];
  return pagesOf(d).map(p => ({
    title: p.title, mime: p.imageinfo?.[0]?.mime ?? '', thumburl: p.imageinfo?.[0]?.thumburl,
    url: p.imageinfo?.[0]?.url, score: 0,
  }));
}

function titleCaseCategory(model: string): string {
  return 'Category:' + model.charAt(0).toUpperCase() + model.slice(1);
}

/** Resolve the best accurate photo URL for a model, or null. */
async function resolveDeviceImage(modelRaw: string, kindRaw: string): Promise<{ url: string; title: string } | null> {
  const model = normalizeModelQuery(modelRaw);
  const kind = KINDS.has(kindRaw) ? kindRaw : '';
  if (model.length < 2 || GENERIC_MODELS.has(model.toLowerCase())) return null;
  if (!/[a-z0-9]/i.test(model)) return null;
  const deadline = Date.now() + 6000;

  const categoryNames = [titleCaseCategory(model)];
  // "iPhone" is spelled "IPhone" on Commons; try that too.
  if (/^iphone/i.test(model)) categoryNames.push('Category:IPhone' + model.slice(6));
  // "Epson projector" → "Category:Epson projectors"
  const genericKindTail = model.match(/^(.+?)\s+(projector|projectors)$/i);
  if (genericKindTail) categoryNames.push(`Category:${genericKindTail[1]} projectors`);
  if (kind === 'projector' && !/projector/i.test(model)) categoryNames.push(`Category:${model} projectors`);

  

  const [prefix, wiki, ...cats] = await Promise.all([
    commonsPrefix(model, deadline),
    wikipediaPageFiles(model, deadline),
    ...categoryNames.map(c => commonsCategoryFiles(c, deadline)),
  ]);

  const pool: { c: Candidate; exact: boolean }[] = [];
  for (const c of prefix) pool.push({ c, exact: false });
  for (const c of wiki) pool.push({ c, exact: false });
  cats.forEach((cat, i) => {
    const exact = i < categoryNames.length && !/projectors$/.test(categoryNames[i]);
    for (const c of cat.files) pool.push({ c, exact });
  });

  // Brand-level projector category ("Epson projectors"): accept files that
  // name the brand and a projector, since the request itself is brand-level.
  let best: { url: string; title: string; score: number } | null = null;
  const consider = (c: Candidate, exact: boolean) => {
    let score = scoreCandidate(c.title, c.mime, model, exact, kind);
    if (score < 0) return;
    const url = allowedImageUrl(c.thumburl) ?? allowedImageUrl(c.url);
    if (!url) return;
    if (!best || score > best.score) best = { url, title: c.title, score };
  };
  for (const { c, exact } of pool) consider(c, exact);

  if (!best) {
    // Look one level down into subcategories of the exact model category
    // (e.g. "ThinkPad X1 Carbon gen7").
    const subcats = cats.flatMap(c => c.subcats).filter(s => {
      const sw = new Set(words(s.replace(/^Category:/, '')));
      return significantTokens(model).every(t => sw.has(t)) && !/taken with|people|advert/i.test(s);
    }).slice(0, 2);
    for (const sub of subcats) {
      const { files } = await commonsCategoryFiles(sub, deadline);
      for (const c of files) consider(c, true);
    }
  }
  return best ? { url: (best as { url: string }).url, title: (best as { title: string }).title } : null;
}

async function fetchImageBytes(url: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const safe = allowedImageUrl(url);
  if (!safe) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), IMAGE_TIMEOUT_MS);
  try {
    const res = await fetch(safe, {
      headers: { 'User-Agent': UA, Accept: 'image/jpeg,image/png,image/webp' },
      signal: ctrl.signal,
      redirect: 'manual',
    });
    if (!res.ok || res.status >= 300) return null;
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|webp)$/.test(contentType)) return null;
    const len = Number(res.headers.get('content-length') || '0');
    if (len > MAX_IMAGE_BYTES) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) return null;
    return { bytes: buf, contentType };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const memoryCache = new Map<string, { at: number; result: DeviceImageResult }>();
const HIT_TTL = 7 * 24 * 3600 * 1000;
const MISS_TTL = 6 * 3600 * 1000;

/** Full lookup with an in-process cache (the Worker adds edge caching on top). */
export async function lookupDeviceImage(model: string, kind: string): Promise<DeviceImageResult> {
  if (typeof model !== 'string' || model.length > 200) return { status: 400 };
  const clean = normalizeModelQuery(model);
  if (!clean) return { status: 400 };
  const key = `${clean.toLowerCase()}|${kind}`;
  const cached = memoryCache.get(key);
  if (cached && Date.now() - cached.at < (cached.result.status === 200 ? HIT_TTL : MISS_TTL)) return cached.result;

  let result: DeviceImageResult = { status: 404 };
  const found = await resolveDeviceImage(clean, kind);
  if (found) {
    const img = await fetchImageBytes(found.url);
    if (img) result = { status: 200, body: img.bytes, contentType: img.contentType, source: `wikimedia:${found.title}` };
  }
  if (memoryCache.size > 500) memoryCache.clear();
  memoryCache.set(key, { at: Date.now(), result });
  return result;
}

export const DEVICE_IMAGE_CACHE_CONTROL = 'public, max-age=604800';
