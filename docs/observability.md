# Launch funnel

The existing free, aggregate event collector also counts these milestones:

| Event | When it counts | Deduplication |
| --- | --- | --- |
| `product.page_view` | The app loads | Once per page load |
| `product.code_shown` | A real room code is displayed | Once per page load |
| `product.connected` | A peer link is healthy, not just a room created | Once per page load |
| `product.first_item_received` | Text arrives or a complete file is assembled | Once per page load |
| `product.second_session` | A device connects to a different room after completing an item in an earlier room | Once per browser installation |

These are aggregate counts, not tracked-person conversion rates. A receiver
can arrive by QR or link without seeing a code, and a returning device can
start at a later milestone. Do not divide these numbers and label the result
a cohort conversion rate. No room IDs, codes, device names, filenames or
content leave the browser in these events; only the fixed event name does.
Clearing browser storage resets the local return-session marker.

# ShareText — Privacy-First Observability

ShareTexts uses first-party aggregate counters. This inventory describes
metrics, not data sent by other features such as Temporary Spaces. See the
[Privacy Policy](https://sharetexts.online/privacy) for that distinction.

## What we collect

Anonymous aggregate counters, event-category only. Examples:

`rooms.created` · `rooms.closed:manual_close` · `rooms.closed:idle_timeout` ·
`joins.succeeded` · `joins.failed:invalid_code` · `joins.failed:room_full` ·
`joins.failed:rate_limited` · `joins.failed:session_expired` · `relay.text_messages` ·
`relay.binary_messages`

| Field | What | Why | Where | How long | Who |
|---|---|---|---|---|---|
| Event category | a metric-name string (`rooms.created`) | spot failures + volume | Metrics DO (worker) / in-memory map (Node) | worker: 48 h in hourly buckets, except the lifetime room count; Node: until restart | operators |
| Aggregate totals | summed counts per category | trend + success rates | `/metrics` endpoint | derived on read | operators |
| Lifecycle logs | room/socket id **prefixes**, IP (Node), state | debugging | server stdout | ephemeral (deployment logs) | operators |

## What the counters do not contain

- message contents, file contents, filenames
- room codes (TOTP), room secrets, session secrets
- room IDs in full, peer IDs
- clipboard history, contact lists, personal identities
- permanent device fingerprints, user agents, browser family
- IP addresses (the receiving server still sees the request's IP address)
- personal event histories (client milestones are fixed, aggregate names only)

The browser sends an allowlisted event name, without a request body or a
session identifier. The server aggregates these events by category.

## Where

- **Cloudflare Worker**: `Metrics` Durable Object (`worker/src/metrics.ts`), one
  instance, hourly buckets in SQLite-backed storage, `GET /metrics` on the worker.
  Optional `METRICS_TOKEN` env gates `/metrics` behind a bearer token.
- **Node server**: in-memory counter map + `GET /metrics` (reset on restart,
  documented in the response).

## How to read it

- Session create success: `rooms.created` ≈ expected daily volume.
- Join health: `joins.succeeded` vs. `joins.failed:*` — a spike in `room_full`
  suggests abandoned rooms; `rate_limited` suggests abuse; `invalid_code` is normal
  (typos + probes).
- Relay load: `relay.text_messages` / `relay.binary_messages` — high binary counts
  mean many WebRTC-less sessions (firewalls), a TURN-sizing signal.
- Error categories map 1:1 to the app's machine-readable codes (ROOM_FULL,
  RATE_LIMITED, INVALID_CODE, SESSION_EXPIRED, …), so support conversations and
  dashboards speak the same language.
