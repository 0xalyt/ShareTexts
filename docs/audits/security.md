# ShareText — Security & Privacy Audit

Scope: frontend, Cloudflare Worker (Durable Object + Hibernation), Node signaling
server, WebRTC, WebSocket protocol, deployment config (Vercel / vercel.json), CSP,
CORS, logging, marketing copy. `npm audit`: **0 vulnerabilities**.

## Threat model

| Threat | Defense | Status |
|---|---|---|
| Random room discovery | roomId = crypto.randomUUID(); rooms never indexed/listed | ✅ |
| Code guessing / brute force | 6-digit TOTP (90s rotation, ±1 validation steps) + per-room 10 fails/min (worker) + per-IP lookup limits (20/min on the Worker, 10/min on Node) + adaptive discovery proof-of-work | ✅ |
| Roster abuse | multi-device rooms are bounded by the internal 64-participant abuse guard; beyond it the join fails with `ROOM_FULL` | ✅ |
| Room hijack / replay | TOTP window validation; resume requires the room-secret bearer credential | ✅ |
| Message injection / malformed frames | protocol version check; event allowlist; type checks; unknown events → `INVALID_MESSAGE` | ✅ |
| Oversized payloads | signal frames >64 KiB are rejected before JSON parse; text frames >512 KiB are rejected before JSON parse; relay binary ≤132 KiB; socket.io `maxHttpBufferSize` 1 MB; Cloudflare frame cap | ✅ |
| Resource exhaustion | room idle-expiry (5 h) + empty-room expiry (5 h) + alarm-driven deletion; per-IP create/ws limits | ✅ |
| XSS | messages render as plain text (`whitespace-pre-wrap`, never HTML); images via `<img>`/blob (no script execution in img context); video/audio native controls only; files are download-only, never inline-rendered | ✅ |
| Origin spoofing | strict origin allowlists on both servers; CORS reflects allowlisted origin only (never `*`); CSP `connect-src https:` for the worker, `frame-ancestors 'none'` | ✅ |
| CSRF | no cookies/auth; state changes require the random roomId; same-origin signals carry no ambient credentials | ✅ |
| Metadata leakage in logs | servers log only room-id prefixes, socket-id prefixes, IPs, lifecycle events — **never text, filenames, SDP, ICE, keys, or secrets** | ✅ |
| Content persistence | rooms keep no product history; encrypted relay frames may be held in DO storage for an offline/Stay Connected member until delivery or room deletion, and room storage is deleted on close/expiry. Temporary Spaces are server-backed by design for their chosen lifetime (up to 30 days) | ✅ |
| Dependency vulnerabilities | `npm audit` clean | ✅ |
| Prototype pollution | inbound payloads are validated per-field before use; no dangerous `__proto__` merging | ✅ |

## Findings

### F1 — (MEDIUM, fixed) Relay privacy copy overstates the guarantee
- **WHAT** — RoomHub "How this works": *"your text is not readable by the relay."*
- **WHY** — The signaling server possesses the room secret, so it *could*
  derive the key and decrypt relayed ciphertext; it does not intentionally read
  or log plaintext. Offline/Stay Connected relay frames may also be held in DO
  storage until delivery or room deletion. The copy claims a technical
  impossibility ("not readable") instead of the honest limited guarantee.
  Honest, defensible copy matters — this is a privacy product.
- **FIX** — *"Text is encrypted between devices. When a direct connection isn't
  possible, an encrypted relay forwards your data and does not intentionally
  read or log plaintext."* Same fix in the chat connection popover
  ("Encryption: Enabled" stays).
- **VERIFY** — grep the UI for "readable by the relay"; re-read the popover copy.

### F2 — (MEDIUM, documented) Join links are bearer capabilities
- **WHAT** — Stable `/s/<8-hex>` links resolve to the room id and room secret while
  the room is live. The 8 hex characters are a 32-bit alias of the room id.
- **WHY** — Anyone who sees the link can use it; that is the product. Brute forcing
  a live alias is bounded by per-IP resolve rate limits and by the tiny population of
  live rooms inside the 32-bit alias space, but per-IP limits are not an aggregate
  scan budget and link leakage is disclosure of full room credentials.
- **FIX** — none required for the current design. The residual risk is documented in
  `docs/THREAT-MODEL.md`; any stronger guarantee needs expiring one-time links or a
  different credential split.

### F3 — (LOW, documented) True E2E against the signaling provider is not claimed
- **WHAT** — On the Node transport the signaling server mints the room secret. On the
  Cloudflare transport the creating client generates the 128-bit base32 secret and
  sends it in `create_room`; the Worker accepts, stores and returns it (with a server-
  minted fallback for legacy omission). Either way the server possesses the secret, so
  the room content key is derivable server-side. The app never claims "end-to-end
  encryption" — it claims encrypted in transit, which is accurate.
- **WHY** — Provider-blind room encryption would require an independent peer key
  exchange and a user-visible verification step. The current room protocol does not
  have one. The honest position — encrypted, relay never intentionally stores/logs
  plaintext — is what the UI says.
- **FIX** — none. If a future version wants peer-verified E2E, do a Signal-style
  key-verification step (compare 2×5 digits) over the already-established channel.

### F4 — (INFO) Session messages persist in localStorage
- **WHAT** — Last 100 messages (including text) are stored client-side for rejoin.
- **WHY** — Standard for a "rejoin anytime" promise; scoped to the device.
- **FIX** — none. Could add a "Clear history" affordance later.

## Verification tests

- Worker protocol suite: `npm run worker:test` (wrong code, expired sessions,
  multi-device joins and the 64-participant abuse bound, malformed frames,
  oversized payloads, etc.)
- Live protocol suite: `node scripts/verify-worker-live.mjs`
- Live browser verification (including refresh/reconnect): `npm run verify:layout`
- CSP/CORS: `curl -D -` against Vercel and the worker (headers asserted in CI/audit)
- `npm audit` → 0 vulnerabilities
