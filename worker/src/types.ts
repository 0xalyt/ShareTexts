/** Environment bindings available to every Worker entry / Durable Object. */
export interface Env {
  ROOMS: DurableObjectNamespace;
  REGISTRY: DurableObjectNamespace;
  METRICS: DurableObjectNamespace;
  STATS: DurableObjectNamespace;
  /** Landing-page presence pool (nearby-device discovery). */
  LOBBY: DurableObjectNamespace;
  /** Secret that salts the per-network Lobby shard (rotated daily). Optional:
   *  when unset, a random salt is generated once and kept in the Stats DO. */
  LOBBY_SALT?: string;
  /** Temporary Spaces (F14) — one Space DO per space id. */
  SPACES: DurableObjectNamespace;
  /** Circle (M3) — one mailbox DO per circle id (sealed bytes only). */
  CIRCLES: DurableObjectNamespace;
  /** Temporary Space content storage (F14). Bound when the feature deploys;
   *  space.ts degrades honestly (503) when the binding is absent. */
  SPACE_BUCKET?: R2Bucket;
  /** Web Push (VAPID) for space-closure reminders. Absent → the Space DO
   *  skips push quietly and clients keep their in-app countdown. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** Test-only injectable clock switch (never set in production). */
  SPACE_TEST_CLOCK?: string;
  /** Comma-separated extra frontend origins allowed to connect. */
  ALLOWED_ORIGINS?: string;
  /** If set, GET /metrics requires `Authorization: Bearer <token>`. */
  METRICS_TOKEN?: string;
  /** Test-only disconnect grace override in ms (never set in production). */
  DISCONNECT_GRACE_MS?: string;
  /** Test-only nearby invitation TTL override in ms (never set in production). */
  PRESENCE_INVITE_TTL_MS?: string;
  /** Optional aggregate Temporary Spaces quota overrides, integer bytes/items
   *  encoded as strings. Defaults live in spaceQuota.ts; tests use small ones. */
  SPACE_QUOTA_IP_DO_BYTES?: string;
  SPACE_QUOTA_GLOBAL_DO_BYTES?: string;
  SPACE_QUOTA_IP_R2_BYTES?: string;
  SPACE_QUOTA_GLOBAL_R2_BYTES?: string;
  SPACE_QUOTA_IP_ITEMS?: string;
  SPACE_QUOTA_GLOBAL_ITEMS?: string;
}

/** Day key used to shard the Registry. Lookups check today + yesterday so a
 *  room registered before midnight stays discoverable after the day rolls over. */
export function dayKey(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** UTF-8 byte length without allocating an encoded copy. Pass a ceiling and
 *  the scan exits as soon as the frame is known to be over it. */
export function utf8ByteLength(text: string, ceiling = Number.POSITIVE_INFINITY): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3; // a lone surrogate encodes as U+FFFD
      }
    } else {
      bytes += 3;
    }
    if (bytes > ceiling) return bytes;
  }
  return bytes;
}

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json',
      // This origin answers nothing but JSON and WebSocket upgrades. Pin the
      // type so a browser can never sniff an error body as HTML, keep the
      // referrer off outbound links, and refuse plain-HTTP afterwards.
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'strict-transport-security': 'max-age=63072000; includeSubDomains',
      ...extraHeaders,
    },
  });
}
