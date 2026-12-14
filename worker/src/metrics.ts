import { DurableObject } from 'cloudflare:workers';
import { json, type Env } from './types';

const BUCKET_MS = 60 * 60 * 1000; // hourly buckets
const KEEP_BUCKETS = 48;          // 48 hours of history
/** Durable storage key holding the legacy lifetime paired-rooms counter. */
const LIFETIME_ROOMS_KEY = 'lifetime:rooms.created';
/** Durable storage key holding the lifetime confirmed-rooms-created counter.
 *  Kept distinct from LIFETIME_ROOMS_KEY so historical paired totals are
 *  never converted into room-creation counts. */
const LIFETIME_CONFIRMED_ROOMS_KEY = 'lifetime:rooms.confirmed_created';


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
    const roomsConfirmedCreated = incoming.find(([name]) => name === 'rooms.confirmed_created')?.[1] ?? 0;

    // Lifetime counters for metrics that must never roll off with the 48h
    // buckets. Guarded to the known names so nothing unbounded can grow here.
    if (roomsCreated > 0) {
      // Counted, not floored. An invented minimum is a number we cannot
      // prove, and a public counter that starts at a fiction is the one
      // thing this product cannot afford to be caught doing.
      const lifetime = (await this.ctx.storage.get<number>(LIFETIME_ROOMS_KEY)) ?? 0;
      await this.ctx.storage.put(LIFETIME_ROOMS_KEY, lifetime + roomsCreated);
    }
    if (roomsConfirmedCreated > 0) {
      const lifetime = (await this.ctx.storage.get<number>(LIFETIME_CONFIRMED_ROOMS_KEY)) ?? 0;
      await this.ctx.storage.put(LIFETIME_CONFIRMED_ROOMS_KEY, lifetime + roomsConfirmedCreated);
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
    const cutoff = Math.floor(Date.now() / BUCKET_MS) - KEEP_BUCKETS;
    const buckets = await this.ctx.storage.list<Record<string, number>>({ prefix: 'h:' });
    const totals: Record<string, number> = {};
    const byHour: Record<string, Record<string, number>> = {};
    for (const [k, counts] of buckets) {
      const bucket = Number(k.slice(2));
      if (!Number.isFinite(bucket) || bucket < cutoff) continue;
      const hour = new Date(bucket * BUCKET_MS).toISOString();
      byHour[hour] = counts;
      for (const [m, c] of Object.entries(counts)) {
        totals[m] = (totals[m] ?? 0) + c;
      }
    }
    const windowTotals = { ...totals };
    // Lifetime counters ride alongside the rolling-window totals; /stats
    // reads confirmed room creations from lifetime_rooms_confirmed_created.
    // Legacy lifetime_rooms_created (paired rooms) stays separate and is never
    // converted into created counts.
    const lifetimeRooms = (await this.ctx.storage.get<number>(LIFETIME_ROOMS_KEY)) ?? 0;
    if (lifetimeRooms > (totals['rooms.created'] ?? 0)) totals['rooms.created'] = lifetimeRooms;
    const lifetimeConfirmedRooms = (await this.ctx.storage.get<number>(LIFETIME_CONFIRMED_ROOMS_KEY)) ?? 0;
    if (lifetimeConfirmedRooms > (totals['rooms.confirmed_created'] ?? 0)) {
      totals['rooms.confirmed_created'] = lifetimeConfirmedRooms;
    }
    return json({
      service: 'sharetext-signaling-cf',
      generated_at: new Date().toISOString(),
      retention_hours: KEEP_BUCKETS,
      totals,
      insights: summarizeInsights(windowTotals),
      lifetime_rooms_created: lifetimeRooms,
      lifetime_rooms_confirmed_created: lifetimeConfirmedRooms,
      by_hour: byHour,
    });
  }
}

function pct(num: number, den: number): number | null {
  if (!den) return null;
  return Math.round((num / den) * 1000) / 10;
}

/** Derived product-health summary from aggregate counters (CTR, bounce,
 *  scroll depth, tap map, funnel drop-offs, friction). Purely aggregate. */
function summarizeInsights(totals: Record<string, number>) {
  const n = (k: string) => totals[k] ?? 0;
  const views = n('product.page_view');
  const bounce = n('insight.visit_bounce');
  const engagedBrowse = n('insight.visit_engaged_browse');
  const engagedAction = n('insight.visit_engaged_action');
  const visits = bounce + engagedBrowse + engagedAction;
  const taps = {
    send: n('insight.tap_send'),
    receive: n('insight.tap_receive'),
    nearby: n('insight.tap_nearby'),
    space: n('insight.tap_space'),
    hop: n('insight.tap_hop'),
    saved: n('insight.tap_saved'),
    settings: n('insight.tap_settings'),
    docs: n('insight.tap_docs'),
    privacy: n('insight.tap_privacy'),
    faq: n('insight.tap_faq'),
    rating: n('insight.tap_rating'),
    install: n('insight.tap_install'),
    hero_film: n('insight.tap_hero_film'),
    qr_copy: n('insight.tap_qr_copy'),
  };
  const coreClicks = taps.send + taps.receive + taps.nearby + taps.space + taps.hop;
  const roomsCreated = n('rooms.created');
  const joinsSucceeded = n('joins.succeeded');
  const codeShown = n('product.code_shown');
  const connected = n('product.connected');
  const firstItemReceived = n('product.first_item_received');
  const transferCompleted = n('product.transfer_completed');
  const pairedSessions = joinsSucceeded || Math.floor(connected / 2) || connected;
  return {
    views,
    visits: {
      total: visits,
      bounce,
      engaged_browse: engagedBrowse,
      engaged_action: engagedAction,
      bounce_rate_pct: pct(bounce, visits),
      action_rate_pct: pct(engagedAction, visits),
    },
    ctr_pct: {
      send: pct(taps.send, views),
      receive: pct(taps.receive, views),
      nearby: pct(taps.nearby, views),
      space: pct(taps.space, views),
      hop: pct(taps.hop, views),
      docs: pct(taps.docs, views),
      install: pct(taps.install, views),
      core_actions: pct(coreClicks, views),
    },
    taps,
    heatmap_zones: {
      hero: n('insight.zone_hero'),
      upper: n('insight.zone_upper'),
      lower: n('insight.zone_lower'),
      footer: n('insight.zone_footer'),
    },
    scroll_depth: {
      p25: n('insight.scroll_25'),
      p50: n('insight.scroll_50'),
      p75: n('insight.scroll_75'),
      p100: n('insight.scroll_100'),
    },
    funnel: {
      rooms_created: roomsCreated,
      joins_succeeded: joinsSucceeded,
      code_shown: codeShown,
      connected,
      first_item_received: firstItemReceived,
      transfer_completed: transferCompleted,
      transfer_failed: n('product.transfer_failed'),
      drop_send_waiting: n('insight.drop_send_waiting'),
      drop_receive_code: n('insight.drop_receive_code'),
      drop_connected_idle: n('insight.drop_connected_idle'),
      connect_rate_pct: roomsCreated ? pct(Math.min(joinsSucceeded, roomsCreated), roomsCreated) : pct(Math.min(connected, codeShown), codeShown),
      transfer_rate_pct: pct(Math.min(firstItemReceived, pairedSessions), pairedSessions),
    },
    friction: {
      dead_tap: n('insight.friction_dead_tap'),
      rage_tap: n('insight.friction_rage_tap'),
      code_error: n('insight.friction_code_error'),
      quick_back: n('insight.friction_quick_back'),
    },
    viewport: {
      mobile: n('insight.vp_mobile'),
      desktop: n('insight.vp_desktop'),
    },
  };
}
