import { json } from './types';

type Rater = { id: string; handle: string };
const HANDLE = /^[a-z0-9_]{1,15}$/i;
const PUBLIC_KEY = 'ratings:public';
const TOTAL_KEY = 'ratings:total';
// Serialize only validated vote writes, not slow request bodies or avatar
// fetches. A retried/concurrent first save must reserve only one creation slot.
const writes = new WeakMap<DurableObjectStorage, Promise<unknown>>();

/** Optional public identity is separate from the numeric browser vote. Never
 * return browser IDs. An operator can hide an abusive handle without editing
 * stored votes via the comma-separated RATING_BLOCKED_HANDLES Worker variable. */
export async function ratings(request: Request, storage: DurableObjectStorage, blocklist = '', approvedHandles = '', allowNewVote: () => Promise<boolean> = async () => false): Promise<Response> {
  const blocked = new Set(blocklist.toLowerCase().split(',').map(value => value.trim().replace(/^@/, '')));
  // A typed handle does not prove ownership or consent. Fail closed when the
  // operator's public-profile allowlist is absent, including for old rows.
  const approved = new Set(approvedHandles.toLowerCase().split(',').map(value => value.trim().replace(/^@/, '')).filter(value => HANDLE.test(value)));
  const visible = (raters: Rater[]) => raters.filter(rater => approved.has(rater.handle) && !blocked.has(rater.handle));
  const url = new URL(request.url);
  if (url.pathname.startsWith('/ratings/avatar/')) {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const handle = url.pathname.slice('/ratings/avatar/'.length).toLowerCase();
    const raters = visible(await storage.get<Rater[]>(PUBLIC_KEY) ?? []);
    if (!HANDLE.test(handle) || !raters.some(rater => rater.handle === handle)) return json({ error: 'not found' }, 404);
    try {
      // Fixed host and strict handles: no user-supplied URL, redirect or SVG.
      // Browsers contact only our Worker, not X or the avatar resolver. The
      // resolver receives a public handle, never visitor IPs/cookies/room data.
      const image = await fetch('https://unavatar.io/x/' + handle + '?fallback=false', {
        redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { Accept: 'image/jpeg,image/png,image/webp' },
        cf: { cacheEverything: true, cacheTtl: 3600 },
      });
      const type = image.headers.get('content-type')?.split(';')[0];
      if (!image.ok || !type || !['image/jpeg', 'image/png', 'image/webp'].includes(type) || !image.body) throw new Error('unavailable');
      const reader = image.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 65536) { await reader.cancel(); throw new Error('too large'); }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return new Response(bytes, { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains', 'Cache-Control': 'public, max-age=300' } });
    } catch { return json({ error: 'avatar unavailable' }, 404); }
  }
  if (request.method === 'GET') {
    const tally = await storage.get<{ sum: number; count: number }>(TOTAL_KEY) ?? { sum: 0, count: 0 };
    const raters = visible(await storage.get<Rater[]>(PUBLIC_KEY) ?? []);
    return json({ count: tally.count, average: tally.count ? tally.sum / tally.count : null, raters: raters.map(rater => rater.handle) });
  }
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: { id?: unknown; stars?: unknown; handle?: unknown };
  try {
    const reader = request.body?.getReader();
    if (!reader) return json({ error: 'bad request' }, 400);
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 128) { await reader.cancel(); return json({ error: 'bad request' }, 400); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return json({ error: 'bad request' }, 400); }
  if (!body || typeof body.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)
    || typeof body.stars !== 'number' || !Number.isInteger(body.stars) || body.stars < 1 || body.stars > 5
    || (body.handle !== undefined && (typeof body.handle !== 'string' || (body.handle !== '' && !HANDLE.test(body.handle))))) return json({ error: 'bad request' }, 400);
  const id = body.id.toLowerCase();
  const stars = body.stars;
  const candidate = typeof body.handle === 'string' ? body.handle.toLowerCase() : '';
  const handle = approved.has(candidate) ? candidate : '';
  if (handle && blocked.has(handle)) return json({ error: 'bad request' }, 400);
  const write = (writes.get(storage) ?? Promise.resolve()).then(async () => {
    const key = 'ratings:vote:' + id;
    // This is outside the retryable storage transaction: quota reservation
    // is a side effect and must not repeat on a transaction retry.
    if (await storage.get<number>(key) === undefined && !(await allowNewVote())) return json({ error: 'Too many ratings. Try again later.' }, 429);
    const result = await storage.transaction(async transaction => {
      const previous = await transaction.get<number>(key);
      const tally = await transaction.get<{ sum: number; count: number }>(TOTAL_KEY) ?? { sum: 0, count: 0 };
      const next = { sum: tally.sum - (previous ?? 0) + stars, count: tally.count + (previous === undefined ? 1 : 0) };
      // Another browser typing an approved handle must not replace the
      // existing opt-in's token and gain the ability to remove that entry.
      const raters = (await transaction.get<Rater[]>(PUBLIC_KEY) ?? []).filter(rater => approved.has(rater.handle) && rater.id !== id);
      if (handle && !raters.some(rater => rater.handle === handle)) raters.unshift({ id, handle });
      raters.splice(12);
      await transaction.put({ [key]: stars, [TOTAL_KEY]: next, [PUBLIC_KEY]: raters });
      return { count: next.count, average: next.sum / next.count, raters: visible(raters).map(rater => rater.handle) };
    });
    return json(result);
  });
  writes.set(storage, write.catch(() => undefined));
  return write;
}
