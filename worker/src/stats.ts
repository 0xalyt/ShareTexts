import { DurableObject } from 'cloudflare:workers';
import { json, type Env } from './types';

/**
 * Stats — an approximate live count of seated devices ("N people using").
 *
 * Rooms report their current seated-peer count (an absolute value, keyed by
 * room) after every seat/leave transition, so the counter self-heals: a
 * missed or duplicate event never drifts permanently, because the next event
 * for that room rewrites its true value. `users` is the running sum.
 *
 * This powers a public social-proof widget on the landing page — it reveals
 * only a single aggregate number, never room ids, codes, contents, or IPs.
 * The number is deliberately approximate: it is best-effort per event, and a
 * crashed/evicted DO restarts from zero.
 */
/** How long the Metrics lifetime rooms counter is reused for /stats. */
const ROOMS_CREATED_TTL_MS = 30_000;

/** Rooms re-report presence every alarm wake (see room.ts); an entry that
 *  stops refreshing for three whole windows belongs to a room whose final
 *  zero-report died on the wire — a zombie. The sweep reaps it, because a
 *  live count that only ever grows is a lie in the friendly direction. */
const PRESENCE_ZOMBIE_MS = 30 * 60 * 1000;
const SWEEP_MS = 15 * 60 * 1000;

export class Stats extends DurableObject<Env> {

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/event' && request.method === 'POST') {
      return this.event(request);
    }
    if (url.pathname === '/rate' && request.method === 'POST') {
      return this.rate(request);
    }
    // Internal only (index.ts calls it); never exposed on a public route.
    // Generated once, so sharding is stable across Worker isolates even
    // before the owner sets LOBBY_SALT.
    if (url.pathname === '/lobby-salt') {
      let salt = await this.ctx.storage.get<string>('lobbySalt');
      if (!salt) {
        salt = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
        await this.ctx.storage.put('lobbySalt', salt);
      }
      return json({ salt });
    }

    if (url.pathname === '/' || url.pathname === '/stats') {
      const users = (await this.ctx.storage.get<number>('users')) ?? 0;
      return json({
        service: 'sharetext-signaling-cf',
        users,
        updated_at: new Date().toISOString(),
        note: 'approximate live count of seated devices',
        roomsCreated: await this.roomsCreatedCount(),
        rating: await this.rating(),
      });
    }
    return json({ error: 'not found' }, 404);
  }

  /** Lifetime confirmed rooms created, read from the Metrics DO at most once
   *  per ROOMS_CREATED_TTL_MS. Uses a dedicated cache key and reads only the
   *  confirmed-creations counter so legacy paired-room totals are never
   *  converted or served as created counts. */
  private async roomsCreatedCount(): Promise<number> {
    const now = Date.now();
    const cached = await this.ctx.storage.get<{ value: number; at: number }>('roomsConfirmedCreated');
    if (cached && now - cached.at < ROOMS_CREATED_TTL_MS) return cached.value;
    let value = cached?.value ?? 0;
    try {
      if (this.env.METRICS) {
        const res = await this.env.METRICS.get(this.env.METRICS.idFromName('metrics')).fetch(new Request('https://internal/metrics'));
        if (res.ok) {
          const data = await res.json() as { totals?: Record<string, number>; lifetime_rooms_confirmed_created?: number };
          value = Math.max(data.lifetime_rooms_confirmed_created ?? 0, data.totals?.['rooms.confirmed_created'] ?? 0);
        }
      }
    } catch { /* keep the last known value */ }
    await this.ctx.storage.put('roomsConfirmedCreated', { value, at: now });
    return value;
  }

  private async rating(): Promise<{ average: number | null; count: number }> {
    const count = (await this.ctx.storage.get<number>('ratingCount')) ?? 0;
    if (!count) return { average: null, count: 0 };
    const sum = (await this.ctx.storage.get<number>('ratingSum')) ?? 0;
    return { average: Math.round((sum / count) * 100) / 100, count };
  }

  private async rate(request: Request): Promise<Response> {
    let body: { stars?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'bad request' }, 400);
    }
    if (typeof body.stars !== 'number' || !Number.isInteger(body.stars) || body.stars < 1 || body.stars > 5) {
      return json({ error: 'bad request' }, 400);
    }
    const sum = ((await this.ctx.storage.get<number>('ratingSum')) ?? 0) + body.stars;
    const count = ((await this.ctx.storage.get<number>('ratingCount')) ?? 0) + 1;
    await this.ctx.storage.put('ratingSum', sum);
    await this.ctx.storage.put('ratingCount', count);
    return json({ average: Math.round((sum / count) * 100) / 100, count });
  }

  /** Reap zombie room entries and recompute the total from what survives.
   *  Legacy numeric entries carry no timestamp: they read as ancient and
   *  decay out within one window — correct, since live rooms re-report. */
  async alarm(): Promise<void> {
    const entries = await this.ctx.storage.list<number | { count: number; at: number }>({ prefix: 'room:' });
    const cutoff = Date.now() - PRESENCE_ZOMBIE_MS;
    let users = 0;
    const doomed: string[] = [];
    for (const [key, entry] of entries) {
      const count = typeof entry === 'number' ? entry : entry?.count ?? 0;
      const at = typeof entry === 'number' ? 0 : entry?.at ?? 0;
      if (at < cutoff) doomed.push(key);
      else users += count;
    }
    for (const key of doomed) await this.ctx.storage.delete(key);
    await this.ctx.storage.put('users', users);
    await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
  }

  private async event(request: Request): Promise<Response> {
    let body: { roomId?: unknown; count?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'bad request' }, 400);
    }
    if (typeof body.roomId !== 'string' || typeof body.count !== 'number' || !Number.isInteger(body.count) || body.count < 0) {
      return json({ error: 'bad request' }, 400);
    }
    const key = 'room:' + body.roomId;
    const count = body.count as number;
    // Read-modify-write inside a storage transaction: without it, two rooms
    // reporting in the same instant interleave at the storage awaits and one
    // delta silently overwrites the other — a leak no zero-report can heal.
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm) await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
    await this.ctx.storage.transaction(async () => {
      const entry = await this.ctx.storage.get<number | { count: number; at: number }>(key);
      const prev = typeof entry === 'number' ? entry : entry?.count ?? 0;
      const users = (await this.ctx.storage.get<number>('users')) ?? 0;
      if (count === 0) {
        if (prev > 0) {
          await this.ctx.storage.delete(key);
          await this.ctx.storage.put('users', Math.max(0, users - prev));
        }
      } else {
        // The timestamp is the zombie cure's clock: rooms re-report every
        // alarm wake, and the sweep reaps entries that stop refreshing.
        // Renew it even when the count is unchanged; silence, not change,
        // is what proves a room is still alive.
        await this.ctx.storage.put(key, { count, at: Date.now() });
        await this.ctx.storage.put('users', Math.max(0, users - prev + count));
      }
    });
    return json({ ok: true });
  }
}
