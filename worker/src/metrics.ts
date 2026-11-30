import { DurableObject } from 'cloudflare:workers';
import { json, type Env } from './types';

const BUCKET_MS = 60 * 60 * 1000; // hourly buckets
const KEEP_BUCKETS = 48;          // 48 hours of history
/** Durable storage key holding the LIFETIME rooms-created counter. Buckets
 *  roll off after 48h; the landing page's "rooms made" tracker must never
 *  shrink, so the count lives on its own storage key instead. */
const LIFETIME_ROOMS_KEY = 'lifetime:rooms.created';


/**
 * Metrics — anonymous aggregate counters for operating the service.
 *
 * Deliberately boring by design:
 *   - Events are single metric-name strings (e.g. "rooms.created",
 *     "joins.failed:room_full"). There is no payload: no room ids, no codes,
 *     no secrets, no contents, no IPs, no user agents.
 *   - Counts live in hourly buckets, retained 48 hours, then dropped.
 *   - The aggregate snapshot (GET /) is what operators read; it reveals only
 *     volumes, never individuals.
 * Room Durable Objects fire events via a best-effort helper that no-ops when
 * the binding is absent (e.g. the emulator test harness).
 */
export class Metrics extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/ratings') {
      if (request.method === 'GET') {
        const tally = await this.ctx.storage.get<{ sum: number; count: number }>('ratings:total') ?? { sum: 0, count: 0 };
        return json({ count: tally.count, average: tally.count ? tally.sum / tally.count : null });
      }
      if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
      // A random browser token, not an account, IP or room identifier.
      // Replacing a vote never adds another person to the displayed total.
      let body: { id?: unknown; stars?: unknown };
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
        || typeof body.stars !== 'number' || !Number.isInteger(body.stars) || body.stars < 1 || body.stars > 5) return json({ error: 'bad request' }, 400);
      const { id, stars } = body as { id: string; stars: number };
      const result = await this.ctx.storage.transaction(async storage => {
        const key = 'ratings:vote:' + id.toLowerCase();
        const previous = await storage.get<number>(key);
        const tally = await storage.get<{ sum: number; count: number }>('ratings:total') ?? { sum: 0, count: 0 };
        const next = { sum: tally.sum - (previous ?? 0) + stars, count: tally.count + (previous === undefined ? 1 : 0) };
        await storage.put({ [key]: stars, 'ratings:total': next });
        return { count: next.count, average: next.sum / next.count };
      });
      return json(result);
    }
    if (url.pathname === '/event' && request.method === 'POST') {
      return this.event(request);
    }
    if (url.pathname === '/' || url.pathname === '/metrics') {
      return this.snapshot();
    }
    return json({ error: 'not found' }, 404);
  }

  private async event(request: Request): Promise<Response> {
    // One event ({ name }) or a batch ({ counts: { name: n } }) — rooms
    // buffer their counters and flush them in one request.
    let body: { name?: unknown; counts?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'bad request' }, 400);
    }
    const incoming: [string, number][] = typeof body?.name === 'string'
      ? [[body.name, 1]]
      : body?.counts && typeof body.counts === 'object'
        ? Object.entries(body.counts as Record<string, unknown>) as [string, number][]
        : [];
    if (!incoming.length || incoming.length > 64) return json({ error: 'bad request' }, 400);
    for (const [name, n] of incoming) {
      if (!/^[a-z0-9_.:-]{1,80}$/.test(name) || !Number.isInteger(n) || n < 1 || n > 1_000_000) {
        return json({ error: 'bad request' }, 400);
      }
    }
    const bucket = Math.floor(Date.now() / BUCKET_MS);
    const key = 'h:' + bucket;
    const counts = (await this.ctx.storage.get<Record<string, number>>(key)) ?? {};
    for (const [name, n] of incoming) counts[name] = (counts[name] ?? 0) + n;
    await this.ctx.storage.put(key, counts);
    const roomsCreated = incoming.find(([name]) => name === 'rooms.created')?.[1] ?? 0;

    // Lifetime counters for metrics that must never roll off with the 48h
    // buckets (currently: total rooms ever created). Guarded to the known
    // name so nothing unbounded can grow here.
    if (roomsCreated > 0) {
      // Counted, not floored. An invented minimum is a number we cannot
      // prove, and a public counter that starts at a fiction is the one
      // thing this product cannot afford to be caught doing.
      const lifetime = (await this.ctx.storage.get<number>(LIFETIME_ROOMS_KEY)) ?? 0;
      await this.ctx.storage.put(LIFETIME_ROOMS_KEY, lifetime + roomsCreated);
    }

    // Opportunistic trim: drop buckets older than the retention window.
    const all = await this.ctx.storage.list({ prefix: 'h:' });
    const cutoff = bucket - KEEP_BUCKETS;
    for (const [k] of all) {
      const b = Number(k.slice(2));
      if (!Number.isFinite(b) || b < cutoff) await this.ctx.storage.delete(k);
    }
    return json({ ok: true });
  }

  private async snapshot(): Promise<Response> {
    const buckets = await this.ctx.storage.list<Record<string, number>>({ prefix: 'h:' });
    const totals: Record<string, number> = {};
    const byHour: Record<string, Record<string, number>> = {};
    for (const [k, counts] of buckets) {
      const bucket = Number(k.slice(2));
      const hour = new Date(bucket * BUCKET_MS).toISOString();
      byHour[hour] = counts;
      for (const [m, c] of Object.entries(counts)) {
        totals[m] = (totals[m] ?? 0) + c;
      }
    }
    // Lifetime counters ride alongside the rolling-window totals; /stats
    // reads roomsCreated from here. It only ever grows while storage survives
    // — and if storage is wiped it reports the truth (small), not a floor.
    const lifetimeRooms = (await this.ctx.storage.get<number>(LIFETIME_ROOMS_KEY)) ?? 0;
    if (lifetimeRooms > (totals['rooms.created'] ?? 0)) totals['rooms.created'] = lifetimeRooms;
    return json({
      service: 'sharetext-signaling-cf',
      generated_at: new Date().toISOString(),
      retention_hours: KEEP_BUCKETS,
      totals,
      lifetime_rooms_created: lifetimeRooms,
      by_hour: byHour,
    });
  }
}
