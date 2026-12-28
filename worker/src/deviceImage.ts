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
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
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
  const clean = raw
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MODEL_MAX);
  // Xiaomi sold this phone as Redmi 9 Activ; people also type Active.
  if (/^redmi\s*9\s*active$/i.test(clean)) return 'Redmi 9 Activ';
  return clean;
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

// ---------------------------------------------------------------------------
// Studio product photos (primary source).
//
// Wikimedia Commons mostly hosts amateur snapshots taken in rooms, and has no
// photo at all for many phones (e.g. Redmi 9 Activ). Clean studio product
// shots come from the manufacturers' own product CDNs and from GSMArena's
// official press renders:
//   • phones & tablets → GSMArena brand listings (name → official render)
//   • Apple Macs       → Apple Store product renders
//   • Dell XPS         → Dell product gallery renders
//   • ThinkPad         → Lenovo ThinkPad product renders
//   • projectors       → Epson media server / XGIMI store product images
// Every URL fetched here is on a fixed allowlist; model text is never used to
// build a host, only a path slug or a name comparison.
// ---------------------------------------------------------------------------

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const STUDIO_HOSTS = new Set([
  'fdn2.gsmarena.com',
  'store.storeimages.cdn-apple.com',
  'www.apple.com',
  'i.dell.com',
  'p2-ofp.static.pub',
  'mediaserver.goepson.com',
  'cdn.shopify.com',
]);
const PAGE_HOSTS = new Set(['www.gsmarena.com', 'us.xgimi.com']);

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.includes(':')) return true; // IPv6 literal
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

function allowedStudioImageUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.startsWith('//') ? 'https:' + raw : raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (isPrivateHost(u.hostname) || !STUDIO_HOSTS.has(u.hostname)) return null;
  return u.toString();
}

async function fetchPage(url: string, deadline: number, asJson = false): Promise<string | null> {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || !PAGE_HOSTS.has(u.hostname) || isPrivateHost(u.hostname)) return null;
  const remaining = deadline - Date.now();
  if (remaining <= 150) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(4000, remaining));
  try {
    const res = await fetch(u.toString(), {
      headers: { 'User-Agent': BROWSER_UA, Accept: asJson ? 'application/json' : 'text/html' },
      signal: ctrl.signal,
      redirect: 'manual',
    });
    if (!res.ok || res.status >= 300) return null;
    const text = await res.text();
    if (text.length > 3_000_000 || /Turnstile check/i.test(text.slice(0, 2000))) return null;
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface StudioHit { url: string; source: string }

const APPLE_STORE = 'https://store.storeimages.cdn-apple.com/1/as-images.apple.com/is/';

/** Curated studio renders for computers and projectors, keyed by model pattern. */
const CURATED_STUDIO: { pattern: RegExp; url: string; source: string }[] = [
  { pattern: /^macbook pro\b/i, url: `${APPLE_STORE}mbp14-silver-select-202410?wid=600&fmt=png-alpha`, source: 'apple-store:macbook-pro' },
  { pattern: /^macbook air\b/i, url: `${APPLE_STORE}mba13-midnight-select-202503?wid=600&fmt=png-alpha`, source: 'apple:macbook-air' },
  { pattern: /^imac\b/i, url: 'https://www.apple.com/v/imac/y/images/overview/contrast/product_tile_imac__dw7fbk25xcia_large_2x.png', source: 'apple:imac' },
  { pattern: /\bxps 15\b/i, url: 'https://i.dell.com/is/image/DellContent/content/dam/ss2/product-images/dell-client-products/notebooks/xps-notebooks/xps-15-9530/media-gallery/touch-black/notebook-xps-15-9530-t-black-gallery-1.psd?fmt=png-alpha&pscan=auto&scl=1&hei=402&wid=654&qlt=100,1&resMode=sharp2&size=654,402&chrss=full', source: 'dell:xps-15' },
  { pattern: /\bthinkpad x1\b/i, url: 'https://p2-ofp.static.pub/ShareResource/ww/img/landing-pages/thinkpad/card-1-x1-series-laptop-front-facing.jpg', source: 'lenovo:thinkpad-x1' },
  { pattern: /\bepson\b.*\bprojector\b|\bprojector\b.*\bepson\b/i, url: 'https://mediaserver.goepson.com/adaptivemedia/rendition?id=315602a44f0fcc2b23ef02298f2fac631b8d3618&vid=315602a44f0fcc2b23ef02298f2fac631b8d3618&prid=original&clid=SAPDAM&prclid=productpictures&assetDescr=LS11000_headon_690x460', source: 'epson:projector' },
];

function curatedStudio(model: string): StudioHit | null {
  for (const c of CURATED_STUDIO) if (c.pattern.test(model)) return { url: c.url, source: c.source };
  return null;
}

function normName(s: string): string {
  return s.toLowerCase().normalize('NFKC').replace(/\b(5g|4g|lte)\b/g, ' ').replace(/[^a-z0-9+]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const PHONE_BRANDS: { brand: string; test: RegExp }[] = [
  { brand: 'apple', test: /\b(iphone|ipad)\b/i },
  { brand: 'samsung', test: /\b(samsung|galaxy)\b/i },
  { brand: 'xiaomi', test: /\b(xiaomi|redmi|poco)\b/i },
  { brand: 'google', test: /\b(google|pixel)\b/i },
  { brand: 'oneplus', test: /\boneplus\b/i },
  { brand: 'realme', test: /\brealme\b/i },
  { brand: 'vivo', test: /\b(vivo|iqoo)\b/i },
  { brand: 'oppo', test: /\boppo\b/i },
  { brand: 'motorola', test: /\b(motorola|moto)\b/i },
  { brand: 'nothing', test: /\bnothing\b/i },
  { brand: 'honor', test: /\bhonor\b/i },
  { brand: 'huawei', test: /\bhuawei\b/i },
  { brand: 'nokia', test: /\bnokia\b/i },
  { brand: 'sony', test: /\b(sony|xperia)\b/i },
  { brand: 'asus', test: /\b(asus|rog phone|zenfone)\b/i },
  { brand: 'tecno', test: /\btecno\b/i },
  { brand: 'infinix', test: /\binfinix\b/i },
  { brand: 'itel', test: /\bitel\b/i },
  { brand: 'lenovo', test: /\blenovo\b/i },
];

interface GsmaEntry { href: string; img: string; name: string }

const gsmaBrandCache = new Map<string, { slug: string; id: string }>();
const gsmaListCache = new Map<string, { at: number; entries: GsmaEntry[] }>();
const gsmaIncomplete = new Set<string>();
const LIST_TTL = 24 * 3600 * 1000;

async function gsmaBrand(brand: string, deadline: number): Promise<{ slug: string; id: string } | null> {
  if (gsmaBrandCache.size === 0) {
    const html = await fetchPage('https://www.gsmarena.com/makers.php3', deadline);
    if (!html) return null;
    const re = /href=["']?([a-z0-9_-]+-phones-(\d+)\.php)["']?>([^<]+)<br>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) gsmaBrandCache.set(m[3].trim().toLowerCase(), { slug: m[1], id: m[2] });
  }
  return gsmaBrandCache.get(brand) ?? null;
}

function parseGsmaList(html: string): GsmaEntry[] {
  const out: GsmaEntry[] = [];
  const re = /<li><a href="([^"]+)">\s*<img src=([^\s>]+)[^>]*>\s*<strong><span>(.*?)<\/span>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.push({ href: m[1], img: m[2].replace(/^["']|["']$/g, ''), name: m[3].replace(/<[^>]+>/g, '').trim() });
  return out;
}

async function gsmaBrandEntries(brand: string, deadline: number): Promise<GsmaEntry[]> {
  const cached = gsmaListCache.get(brand);
  if (cached && Date.now() - cached.at < LIST_TTL) return cached.entries;
  const b = await gsmaBrand(brand, deadline);
  if (!b) return [];
  const first = await fetchPage(`https://www.gsmarena.com/${b.slug}`, deadline);
  if (!first) return [];
  const entries = parseGsmaList(first);
  const pages = new Set<number>();
  const pageRe = new RegExp(`-phones-f-${b.id}-0-p(\\d+)\\.php`, 'g');
  let pm: RegExpExecArray | null;
  while ((pm = pageRe.exec(first))) pages.add(Number(pm[1]));
  const last = Math.min(40, Math.max(1, ...pages));
  const base = b.slug.replace(/-\d+\.php$/, '');
  const missing: number[] = [];
  for (let p = 2; p <= last; p += 4) {
    const nums: number[] = [];
    const batch: Promise<string | null>[] = [];
    for (let q = p; q < p + 4 && q <= last; q++) {
      nums.push(q);
      batch.push(fetchPage(`https://www.gsmarena.com/${base}-f-${b.id}-0-p${q}.php`, deadline));
    }
    const htmls = await Promise.all(batch);
    htmls.forEach((h, i) => {
      if (h) entries.push(...parseGsmaList(h));
      else missing.push(nums[i]);
    });
    if (Date.now() > deadline - 300) break;
  }
  // GSMArena intermittently drops a listing page. Retry those once, sequentially.
  for (const q of missing.splice(0)) {
    if (Date.now() > deadline - 400) { missing.push(q); break; }
    const h = await fetchPage(`https://www.gsmarena.com/${base}-f-${b.id}-0-p${q}.php`, deadline);
    if (h) entries.push(...parseGsmaList(h));
    else missing.push(q);
  }
  const complete = missing.length === 0 && Date.now() <= deadline - 200;
  // Only cache a complete crawl; a truncated list would hide older models.
  if (entries.length && complete) gsmaListCache.set(brand, { at: Date.now(), entries });
  if (!complete) gsmaIncomplete.add(brand);
  else gsmaIncomplete.delete(brand);
  return entries;
}

async function gsmaStudio(model: string, deadline: number): Promise<StudioHit | null> {
  const brand = PHONE_BRANDS.find(b => b.test.test(model))?.brand;
  if (!brand) return null;
  const entries = await gsmaBrandEntries(brand, deadline);
  if (!entries.length) return null;
  const want = normName(model);
  const wantNoBrand = normName(model.replace(new RegExp(`^${brand}\\s+`, 'i'), ''));
  let hit = entries.find(e => normName(e.name) === want || normName(e.name) === wantNoBrand);
  if (!hit) {
    // Listing names sometimes drop suffixes like "5G"; accept a unique prefix match.
    const candidates = entries.filter(e => {
      const n = normName(e.name);
      return n === want || n.startsWith(want + ' ') || want.startsWith(n + ' ');
    });
    if (candidates.length === 1) hit = candidates[0];
  }
  if (!hit) return null;

  // Prefer the larger official picture from the device's pictures page.
  const picPage = hit.href.replace(/-(\d+)\.php$/, '-pictures-$1.php');
  if (picPage !== hit.href && /^[a-z0-9_.-]+$/i.test(picPage)) {
    const html = await fetchPage(`https://www.gsmarena.com/${picPage}`, deadline);
    const pics = html ? [...html.matchAll(/fdn2\.gsmarena\.com\/vv\/pics\/[a-z0-9_\/-]+\.jpg/gi)].map(m => 'https://' + m[0]) : [];
    const first = pics.find(p => /-1\.jpg$/i.test(p)) ?? pics[0];
    if (first && allowedStudioImageUrl(first)) return { url: first, source: `gsmarena:${hit.name}` };
  }
  const big = allowedStudioImageUrl(hit.img);
  return big ? { url: big, source: `gsmarena:${hit.name}` } : null;
}

async function xgimiStudio(model: string, deadline: number): Promise<StudioHit | null> {
  if (!/\bxgimi\b/i.test(model)) return null;
  const raw = await fetchPage('https://us.xgimi.com/products.json?limit=250', deadline, true);
  if (!raw) return null;
  let products: { title?: string; images?: { src?: string }[] }[] = [];
  try { products = (JSON.parse(raw) as { products?: typeof products }).products ?? []; } catch { return null; }
  const want = normName(model.replace(/\bxgimi\b/i, '').replace(/\bprojector\b/i, ''));
  if (!want) return null;
  const scored = products
    .map(p => ({ p, n: normName(p.title ?? '') }))
    .filter(x => x.n === want || x.n.startsWith(want + ' ') || x.n.includes(' ' + want + ' ') || x.n.endsWith(' ' + want))
    .sort((a, b) => a.n.length - b.n.length);
  const src = scored[0]?.p.images?.[0]?.src;
  if (!src) return null;
  const url = allowedStudioImageUrl(src + (src.includes('?') ? '&' : '?') + 'width=600');
  return url ? { url, source: `xgimi:${scored[0].p.title ?? ''}` } : null;
}

function gsmaSlug(model: string): string {
  return model.toLowerCase().normalize('NFKC').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Deterministic GSMArena press-render URL when the brand listing crawl misses. */
async function gsmaGuessStudio(model: string, deadline: number): Promise<StudioHit | null> {
  const brand = PHONE_BRANDS.find(b => b.test.test(model))?.brand;
  if (!brand) return null;
  const slug = gsmaSlug(model);
  if (!slug || slug.length > 80) return null;
  const prefixed = slug.startsWith(brand + '-') ? slug : `${brand}-${slug}`;
  const candidates = [
    `https://fdn2.gsmarena.com/vv/pics/${brand}/${prefixed}-1.jpg`,
    `https://fdn2.gsmarena.com/vv/bigpic/${prefixed}.jpg`,
  ];
  for (const url of candidates) {
    if (Date.now() > deadline - 200) break;
    if (!allowedStudioImageUrl(url)) continue;
    const img = await fetchImageBytes(url, true);
    if (img && img.bytes.byteLength >= 1500) return { url, source: `gsmarena:${model}` };
  }
  return null;
}

async function resolveStudioImage(model: string, kind: string, deadline: number): Promise<StudioHit | null> {
  const curated = curatedStudio(model);
  if (curated) return curated;
  if (kind === 'projector' || /\bxgimi\b/i.test(model)) {
    const x = await xgimiStudio(model, deadline);
    if (x) return x;
  }
  if (kind === 'laptop' || kind === 'desktop') return null;
  const listed = await gsmaStudio(model, deadline);
  if (listed) return listed;
  return gsmaGuessStudio(model, deadline);
}

async function fetchImageBytes(url: string, studio = false): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const safe = studio ? allowedStudioImageUrl(url) : allowedImageUrl(url);
  if (!safe) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), IMAGE_TIMEOUT_MS);
  try {
    const res = await fetch(safe, {
      headers: { 'User-Agent': studio ? BROWSER_UA : UA, Accept: 'image/png,image/jpeg,image/webp' },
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
  if (clean.length >= 2 && !GENERIC_MODELS.has(clean.toLowerCase())) {
    const studio = await resolveStudioImage(clean, kind, Date.now() + 12000);
    if (studio) {
      const img = await fetchImageBytes(studio.url, true);
      if (img) result = { status: 200, body: img.bytes, contentType: img.contentType, source: studio.source };
    }
  }
  if (result.status !== 200) {
    const found = await resolveDeviceImage(clean, kind);
    if (found) {
      const img = await fetchImageBytes(found.url);
      if (img) result = { status: 200, body: img.bytes, contentType: img.contentType, source: `wikimedia:${found.title}` };
    }
  }
  if (memoryCache.size > 500) memoryCache.clear();
  // A miss caused by a dropped GSMArena listing page must not stick for hours.
  if (!(result.status === 404 && gsmaIncomplete.size > 0)) {
    memoryCache.set(key, { at: Date.now(), result });
  }
  return result;
}

export const DEVICE_IMAGE_CACHE_CONTROL = 'public, max-age=604800';
