# ShareText Transfer Protocol

ShareText is a **temporary device bridge**: one device has something, the
other needs it, ShareText moves it there — then the room expires.

The protocol is transport-agnostic and intentionally **not tied to the React
UI**. It is designed so humans and, eventually, AI agents can use the same
session model.
The browser is the primary client. Scripts can also send text or a small file
to an active room through the [push API](#agent-push-api-implemented).

## Layer model

The layer contracts — what each layer owns, what it must never do, and
how faults map to layers — are defined in [docs/protocol-stack.md](docs/protocol-stack.md),
the project's reference model in the OSI/TCP-IP tradition. The table below
is the fact inventory; that document is the discipline.


| Layer | Responsibility | Implementation |
| --- | --- | --- |
| **Transport** | Move bytes between peers | socket.io WebSocket signaling (`server.ts`, `src/lib/socket.ts`) + WebRTC data channel (`src/lib/webrtc.ts`); encrypted relay fallback when no direct route exists |
| **Session** | Create/join/expire rooms | Rooms keyed by UUID; paired with a 6-digit TOTP code; rooms idle-expire after 5h (`ROOM_TTL`, `worker/src/room.ts`), and a Stay Connected room stays re-enterable for up to 30 idle days with both seats empty (`STAY_EMPTY_MS`); cleanup every 60s |
| **Identity** | Who is in the room | The room `secret` (issued by the server after a successful join) is the only credential; device names are cosmetic only |
| **Encryption** | Keep content private | End-to-end encrypted for v2 rooms: peers derive an AES-GCM key from the content secret via WebCrypto (`src/lib/crypto.ts`), and the content secret is created on the creator device and brokered peer-to-peer — the Worker never holds it (`worker/src/room.ts` rejects any create that carries one). Legacy v1 rooms use a server-issued secret while they age out — do not claim E2E for those. |
| **Transfer** | Reliable chunked delivery | Chunked envelope ordered by `transferId`/`sequence`; files use a compact binary variant; relay mirrors chunks when the data channel is down |
| **Object type** | What is being moved | Typed objects with metadata (`src/lib/protocol.ts`) |


## Room credential generations

Existing v1 rooms use one room `secret` as the shared bearer credential and
encryption seed. The v1 descriptions in this document remain accurate for
those rooms while they age out.

New capability-enrolled v2 rooms separate those uses: a pairing secret only
feeds the rotating human code, a content secret only feeds the existing
AES-GCM key derivation, a high-entropy link secret only enrols a device, and
a scoped push secret only authorizes the agent-push API. A joining device
enrols an ECDSA P-256 public key; resume and code-refresh require a signed,
single-use proof of possession. A valid code or link can still enrol while
valid — that is the instant-join product contract — but enrolment no longer
discloses one reusable master credential.

For v2, `/s/<8-hex>` resolution is discovery-only and returns no secret; the
enrolment secret belongs in the URL fragment. Since the Phase B cutover the
content secret never reaches the service at all: the creator device mints it,
the worker rejects any create carrying it, no ack serves it, and joining
devices receive it wrapped peer-to-peer (ECDH P-256 → HKDF → AES-GCM, signed
by the wrapping member against the joiner key it was wrapped to). v2 rooms
are end-to-end encrypted: the relay forwards ciphertext it cannot read. The
honest remainders are exactly these: the pairing seed stays server-side for
TOTP verification (authentication only — it cannot derive content keys), the
relay sees pairing codes in flight, public key halves, timing and volume
metadata, and rooms created before the cutover age out on v1 terms within
30 days. `scripts/verify-relay-blindness.mjs` is the gate that keeps this
paragraph true.

## Link preview boundary

Web links in rooms, Hop, Spaces and Saved Items remain plain until the person
chooses **Load link preview**. Only then does the browser POST to `/api/preview`
on the frontend host. Query-bearing, credential-bearing, local, ShareTexts and
sensitive-path links are not previewed. Fragments stay on the navigable link
but are removed before the POST; the endpoint rejects fragment-bearing bodies.
The preview service sees the permitted public URL independently of transfer
encryption or local storage. Metadata and raster artwork use POST bodies,
never URL query strings, visitor cookies or headers. The browser displays
validated artwork as a bounded raster data URL, not a third-party image request.
Previews are not persisted, cached, or added to room, Hop or saved-item payloads.

The Node endpoint is shared by Express and a Vercel Function; the Worker is
unchanged. Redirects are refused, all DNS answers must be public, and
the selected answer is pinned to the connection while TLS checks the original
hostname. Each upstream request has a six-second DNS/body deadline; HTML
is capped at 1 MiB and raster images at 2 MiB. SVG/HTML image responses are not
served. A missing endpoint, blocked address, or failed fetch leaves a usable
plain link. Previews never require a Worker deployment or a protocol upgrade.

## Object model

Transfers are typed objects, each with metadata:

```
type: text | url | image | file | audio | video | json | code | structured-data
meta: { transferId, type, size, name?, encoding?, checksum? }
```

The app's current attachment kinds (`image | file | video | audio`) map onto
this taxonomy via `objectTypeOf()` in `src/lib/protocol.ts`. `encoding` and
`checksum` are optional today and become required for structured-data and
agent-to-agent exchanges.

## Wire envelope

Text chunks travel as JSON; files use the same envelope in a compact binary
form (transferId bytes + sequence + encrypted payload):

```
ChunkEnvelope {
  version: 1
  type: 'chunk'
  transferId: string
  sequence: number   // 0-based
  total: number
  payload: string    // encrypted bytes
}
```

Receivers reassemble by `transferId`, verify `sequence`/`total`, and surface
progress. A transfer is complete only when all chunks arrive.

## File-offer consent (file-offer-v1)

Peers advertising `file-offer-v1` ask before bulk bytes move:

```json
{ "type": "file_offer", "transferId": "<uuid>", "offerNonce": "<uuid>", "offerAttempt": 1765700000000, "name": "photo.jpg", "size": 2400000, "mimeType": "image/jpeg", "preview": "data:image/jpeg;base64,…" }
{ "type": "file_offer_result", "transferId": "<uuid>", "accepted": true, "offerNonce": "<uuid>" }
{ "type": "file_offer_result", "transferId": "<uuid>", "accepted": false, "reason": "expired" }
```

Room pairing is the consent. The offer/answer machinery below is the
wire contract and stays exactly as specified — but the answer a current
client sends is yes, immediately, for every offer that arrives inside a
paired room: the short code or QR exchange was the deliberate act of
trust, so re-asking "accept this file?" afterwards would only re-ask a
question the pairing already answered. Refusing bytes you don't want is
the in-flight cancel, not a gate before them. A suspended or frozen
receiver answers nothing (it cannot), so the sender's honest waiting
state survives for exactly the case where the answer genuinely cannot
happen yet.

`reason`, `offerNonce`, and `offerAttempt` are additive and optional for
backwards compatibility. Current negative reasons are `declined`, `expired`, and
`cancelled`; unknown or missing reasons must degrade to an ordinary
cancellation, never to a guessed human choice. While consent is pending, a
cancel echoes the exact `offerNonce` it withdraws, and every answer to a
nonced offer echoes that nonce. Because independently encrypted control frames
can pass one another, a receiver must treat that nonce as already cancelled
even if the cancel is processed before the offer. That cancelled-nonce memory
is page transfer state, not one transport incarnation: a frozen receiver can
replace its link while draining queued frames. `offerAttempt` increases
monotonically for each new consent attempt of the same transfer; a lower
attempt is stale and cannot replace newer consent, including across a
transport replacement. A cancel naming an older nonce must not close newer
consent. A sender must ignore an answer carrying a different nonce because it
belongs to an older attempt. Missing nonces or attempts remain
legacy-compatible. A later retry with a fresh nonce remains actionable. The
receiver's visible-offer lease is two minutes. Only the presented consent
sheet owns that lease; offers queued behind it have not yet been a human
choice, so they do not silently expire. Time passing only on the sender is
not an answer: a frozen receiver can still answer when it wakes, while an
offer that was presented and ignored expires receiver-side. A negative consent
answer is itself the terminal closeout, so the sender does not echo a lesser
`cancel` back over it.

Consent is metadata only. It does not allocate the receive byte sink, and it
settles before the sender enters the bounded bulk-file queue. If those bulk
lanes are occupied, the sender may send additive informational `queue_wait`;
the receiver then knows the accepted file is queued rather than already
moving. `queued_start` (or the first byte, if control is lost) remains the
boundary into receiving. Older peers do not advertise the capability and keep
the original implicit-consent flow.

## Reliable room text (v1)

Text uses the normal encrypted `ChunkEnvelope`; reliability lives INSIDE the
decrypted chat-message object, so older clients parse the message exactly as
before and simply ignore the extra field:

```json
{
  "id": "stable-message-uuid",
  "sender": "partner",
  "text": "…",
  "timestamp": 1733600000000,
  "reliability": { "v": 1, "seq": 7, "baseSeq": 1, "from": "sender-participant-id" }
}
```

`seq` is scoped to one sender→recipient link (the only ordering domain that
means anything in a multi-device room). `baseSeq` is the first sequence the
sender still promises; it advances only when lower rows were acknowledged or
terminally abandoned as expired/cancelled. The sender durably writes the
plaintext payload to its local IndexedDB outbox BEFORE the first wire attempt,
retries the same stable message id, and retires that row only after the
receiver's existing encrypted `{ "type": "receipt", "messageId" }` control
frame. SCTP/WebSocket handoff is never a delivery transition. The first
acceptance receipt is deliberately delayed past the receiver's debounced
room-history persistence window; losing that race must cause a retransmit,
never retirement of the sender's only durable copy.

Receivers dedupe authoritative stable message ids durably, buffer bounded
out-of-order text, and release only contiguous sequence order. A hole triggers
this additive control frame:

```json
{ "type": "message_resync", "afterSeq": 6 }
```

It means “replay your durable stream after this contiguous point.” Unknown
control types already fall through the control table, so a legacy peer ignores
it safely. A legacy peer that lacks receipts cannot prove delivery; a modern
sender therefore leaves that copy honestly unconfirmed rather than inventing
`sent`/`delivered` success.

The local outbox is bounded (count and byte caps) with a seven-day local
backstop; closing or expiring the room sweeps it sooner. Overflow refuses the
new send with a terminal local failure — it never silently evicts an
unacknowledged older message. This is local reliability metadata — no server
message history, and no encryption of its own beyond the room’s end-to-end
layer.

## Peer-to-peer history sync (v1)

Rooms store no history server-side by design — the only place a room's past
exists is the browsers that lived it. When a participant joins or rejoins
blind (a second device, a browser whose storage was cleared, a re-entry past
the server-side seat eviction), the peers already in the room hold the
history locally and can offer it directly. Negotiation rides the existing
capability machinery: `history-sync-v1` appears in the encrypted hello
feature list, and a peer that does not advertise it never sees a sync frame
and behaves exactly as before (empty room, no crash).

Three additive encrypted control frames:

```json
{ "type": "history_sync_offer", "syncId": "hs-…", "count": 42, "newestTs": 1733600000000 }
{ "type": "history_sync_accept", "syncId": "hs-…", "accepted": true, "haveIds": ["id-1", "id-2"] }
{ "type": "history_sync_batch", "syncId": "hs-…", "seq": 0, "done": false, "messages": [ … ] }
```

The final batch carries `"done": true` and `"total": <exact streamed count>`.
`count` in the offer is an upper bound — the true total shrinks once the
accept frame's `haveIds` delta is applied.

**Consent model.** The joiner auto-accepts BY DESIGN: joining a room is
itself consent to receive the room's content, and nothing new leaves the
room — every frame is encrypted exactly like live traffic and the server
relays ciphertext it cannot read, so it learns nothing (no new plaintext, no
new metadata beyond the relay frames it already carries). The explicit
offer/accept exchange still exists at the protocol layer: it carries the
resume set, keeps the negotiation honest and observable, and leaves room for
a future user-facing consent affordance without a wire-format change. The
zero-config common case is intentional and documented here.

**Trust boundary and eviction.** The trust boundary is the room, not the
participant id. Joining requires the pairing code — proof of the room
secret — so a participant rejoining after server-side eviction with a fresh
participant id has re-proven full room membership; they are not a lesser
member entitled to less of the room they just rejoined. Eviction is
liveness bookkeeping (a dead seat is recycled), not security revocation:
the protocol has no per-participant access control to be evicted from,
because every seated member can already read all live traffic, and any
member can copy or reshare room content out of band no matter what the wire
format says. Automating the backlog handoff therefore grants a rejoiner
nothing the membership proof itself does not already grant, and nothing a
cooperating peer could not already do manually. The incremental exposure is
real but bounded: a short-lived code holder who joins and leaves now
receives up to the newest 100 messages of backlog rather than only the
traffic live during their seat — the same cap the source browser itself
retains, inside the same encrypted-in-transit model. When a room's content
must not outlive a member, the honest lever is unchanged: close the room,
which sweeps the reliability stores and ends every seat.

**Scope.** Text and link messages sync fully — they are small. File
attachments sync as metadata bubbles only: the receiving side renders a
normal file bubble in `restoring` state whose bytes transfer lazily when the
recipient explicitly acts, through the existing resend machinery
(`resend_request` / re-offer / checksum verification). Bulk re-transfer on
join is deliberately impossible: the automatic channel-open resend loop
skips synced bubbles, so a joiner with fifty file bubbles triggers zero byte
movement until the person asks. Terminal states (cancelled, failed) sync
as informational history. Files already delivered-and-complete on the devices
that exchanged them are never re-transferred — a lazy fetch is always a copy
the requesting device never had. Any history-holding peer can serve bytes it
still holds (sent or received), not only the original author: the byte
channel is per-link, but the content is the room's.

**Wire copy.** Messages stream oldest-first in small paced batches (24 KiB
serialized cap, ≤ 24 messages, ~120 ms apart — one encrypted envelope per
batch on either transport, live frames interleave). Authorship travels
explicitly as `authorPid` because `me`/`partner` are relative to the device
that wrote the history; the receiver recomputes roles against its own
participant id, so a rejoining device that kept its seat sees its own
messages as its own again, and a second device correctly sees everything as
partner content. Receipt state (`delivered`/`seen`/`delivery`) travels with
the copy because it is the truth of the original message, not a claim about
the sync. Ephemeral runtime fields (blob urls, fan-out bookkeeping, the
`synced` marker itself) never cross the wire. Reaction ownership folds into
plain counts — `mine` is per-device and meaningless across a sync.

**Merge and exactly-once.** The receiver deep-validates every entry, marks
it `synced` locally (never trusted from the wire — the marker exists so the
UI can distinguish history from live arrivals while rendering both as
ordinary room content), dedupes by the same stable message ids live traffic
uses, and inserts in original timestamp order. Exactly-once holds across
interruption and overlapping offers from several devices because merge is
idempotent by id and the accept frame's `haveIds` reflects everything
already merged — a re-offer streams only the missing delta, never a restart.
Synced messages emit no receipts, no seen claims, no typing state and no
notifications. Completeness is honest: the receiver compares what it merged
against the final batch's `total`, a shortfall surfaces `failed` rather than
a silent gap, and a sync whose batches go silent for 30 s produces a
`failed` state instead of an eternal spinner (every arriving batch re-arms
that timer, so a slow live stream is never declared dead).

**Resume.** Interruption recovery does not depend on fresh objects: a channel
that flaps mid-stream usually renegotiates onto the SAME peer connection, so
every channel open re-offers history unless a stream is provably live on that
link, an unanswered offer re-offers after 15 s, and a stream that completes
across a flap re-offers once because frames may have died in the dead window.
Re-offers are cheap by construction — `haveIds` covers everything already
merged, so the re-stream is exactly the missing tail. A receiver that
reloaded mid-sync has no offer state left; it auto-adopts incoming batches
(batches only ever follow an accept, and acceptance is automatic), which is
what makes resumption seamless rather than a restart. An explicit decline is
respected for the life of the link.

**Bounds and priority.** The sync mirror is exactly the local persistence
mirror: the newest 100 messages, honestly truncated — a peer never offers
more than its own browser would survive a reload with. History never blocks
live traffic: before every batch the sender yields while the reliable-text
outbox for that recipient is non-empty, so real-time content always goes
first and history fills the gaps. This is peer-to-peer exchange of local
copies inside the encrypted room — not a server history, no new
encryption layer beyond the room’s existing end-to-end encryption, and no new
retention anywhere.

## Ephemeral control frames: typing

One frame, one meaning, nothing stored anywhere:

```json
{ "type": "typing", "state": "start" }
{ "type": "typing", "state": "stop" }
```

`start` and `stop` are the only values; anything else is ignored. The frame
rides the control lane beside `seen` and `reaction` — small, ordered, never
queued behind bulk transfer — and carries no message id, text or timestamp, so
it can say "someone is writing" and nothing about what.

Receivers treat it as advisory: a `start` expires on its own after 6 s, a
`stop` clears it immediately, a disconnect clears it, and a lost frame is a
missing hint rather than a broken room. Nothing is persisted or logged, so a
room snapshot cannot replay it. Protocol version stays **1**: the frame is
additive, and unknown `type` values fall through the control table exactly as
they always have.

## Session lifecycle

1. **Create** — client emits `create_room` → server creates a room, joins the
   socket, returns `{ roomId, secret }`. The client only navigates on success.
2. **Pair** — the second device emits `join_with_code` (TOTP-validated) or
   `join_with_link` (secret-validated) → server registers the peer and emits
   `peer_joined` to the room.
3. **Connect** — WebRTC offer/answer/candidates flow through `signal` events;
   on channel open the app enters the room. No "connection successful" gate.
4. **Transfer** — objects move over the data channel (or relay), encrypted.
5. **Expire / close** — manual close, idle timeout, or both peers gone;
   `room_closed` notifies the room and the room is deleted server-side.

Reconnection: `connectionStateRecovery` gives a 5-minute grace; a returning
socket is re-added to its room (`peer_recovered`) and the surviving peer
re-establishes WebRTC.

## Security posture

- CORS allowlist — production signaling accepts only configured frontend
  origins (`ALLOWED_ORIGINS`, default: localhost dev + the Vercel frontend).
  Never `*`.
- Per-IP rate limits on room creation and code attempts.
- Public low-entropy discovery (`/lookup`, `/resolve-short`, space-code
  check/join) is additionally protected by adaptive proof-of-work. Under scan
  pressure the Worker answers HTTP 428 with a signed, expiring, single-use
  SHA-256 challenge; clients retry the original request once with the solution
  in `x-discovery-proof`. This is an abuse-cost control, not an authorization
  secret.
- Payload caps on signaling and relay messages; files always prefer the data
  channel.
- Logs never contain message contents, secrets, or tokens (server logs print
  truncated room/socket ids only).

## Agent push API (implemented)

A script or AI agent can push text (or a small file) straight into a room
without a second browser — this is how "tell the agent to send this text to my
phone" works. The creator copies a curl command from the connect screen; it
carries the room secret as a bearer credential.

Set the connection-service URL and room ID in Bash, then enter the room secret
at the prompt. Keep a receiving device connected to the room.

```bash
SIGNALING_URL='https://your-signaling-service.example'
ROOM_ID='your-room-id'
read -rs -p 'Room secret: ' ROOM_SECRET; printf '\n'
```

Send text:

```bash
printf 'Authorization: Bearer %s\n' "$ROOM_SECRET" |
  curl --fail-with-body "$SIGNALING_URL/api/push" -H @- \
  -H "Content-Type: application/json" \
  --data "{\"roomId\":\"$ROOM_ID\",\"text\":\"Hello from my script\"}"
```

Send a file:

```bash
printf '%s\n' 'Hello from my script' > sharetexts-example.txt
printf 'Authorization: Bearer %s\n' "$ROOM_SECRET" |
  curl --fail-with-body "$SIGNALING_URL/api/push?roomId=$ROOM_ID" -H @- \
  -H "Content-Type: application/octet-stream" \
  -H "X-File-Name: sharetexts-example.txt" \
  -H "X-File-Mime: text/plain" \
  --data-binary @sharetexts-example.txt
```

An `{"ok":true,"messageId":"…"}` response means the server accepted the
request. It does not confirm that a device received the item or that anyone
read the text or downloaded the file.

```
POST /api/push                      (JSON text)
  Authorization: Bearer <room secret>
  { "roomId": "<uuid>", "text": "Hello" }

POST /api/push                      (JSON file, base64)
  { "roomId": "<uuid>", "name": "photo.jpg", "mimeType": "image/jpeg",
    "dataBase64": "..." }

POST /api/push?roomId=<uuid>        (binary file, curl --data-binary @file)
  Content-Type: application/octet-stream
  X-File-Name / X-File-Mime headers
```

- Implemented identically on **both** transports: the Node server (Express
  route) and the Cloudflare Worker (`/api/push` → the room's Durable Object).
- Text is truncated at 262,144 UTF-16 code units; files must be 1 byte to
  8 MiB. Files travel to devices as ~45 KB base64
  chunks (fits the 1 MB WS frame cap on both transports); the client
  reassembles them into a normal attachment bubble.
- Authenticated by the room secret (constant-time compare), rate-limited per
  IP on Node and the Worker, and never exposed to browsers
  that aren't allowlisted (same origin policy as /lookup).
- Anyone holding the room secret can push to the room.
- The service forwards the item to connected devices. When received, it
  appears with the label "From your push link".

## Deployment topology (current)

```
Vercel (static frontend)  ──wss://──▶  Cloudflare Worker and Durable Objects
        │                                   │
        └── two browsers pair via the 6-digit code; content flows WebRTC ──┘
```

- Frontend: Vercel static build. The deployed client selects the canonical
  Worker in `src/lib/socket.ts`. See `.env.example` for local settings.
- Node fallback: Express + Socket.IO in `server.ts`, with a `/health`
  endpoint. Node development can serve the frontend from the same origin.

## Nearby device discovery (socket.io transport)

An OPTIONAL landing-page convenience layer: devices that are merely OPEN on
ShareTexts (roomless) can appear to each other, so a tap replaces typing a
code. It reuses the room protocol end-to-end — discovery never transfers data
and never bypasses the room/secret/WebRTC machinery.

Client → server (JSON payloads, existing socket):

| Event | Payload | Ack | Notes |
|---|---|---|---|
| `presence_announce` | `{ deviceId: UUIDv4, name, kind?, browser?, model?, trust? }` | `{ success, token }` | Roomless sockets only. Name sanitized (control chars + `<>` stripped, ≤32 chars). `trust` is optional rotating recognition metadata `{ salt, tag }` — never a public key. Joins the `presence` lobby room. Acts as keepalive — entries expire after 90s without one. |
| `presence_withdraw` | — | `{ success }` | Leave the pool (also implied by disconnect or seating into a room). |
| `presence_update` | `{ name }` | — | Rename while present. |
| `presence_invite` | `{ deviceId: token, trust? }` | `{ success, nonce, expiresIn }` | Server records the outstanding invitation (inviter+invitee bound, crypto nonce as the invitation id, creation time, 30s expiry), resolves the token to the target's CURRENT socket and relays `{ from: token, name, nonce, expiresIn, trust? }`. `trust` is bounded opaque key/proof metadata `{ key, challenge, peerTag?, proof?, automatic? }`; malformed shapes are stripped, not relayed. Withdrawal, disconnect or presence expiry of either side burns the record; when the invitee disappears the server sends the inviter a negative result with the exact nonce, and when the inviter disappears it sends the invitee a cancellation closeout. The sweep also removes expired records. Rate limited to 10/min per inviter. |
| `presence_invite_result` | `{ to, accepted, nonce, roomId?, secret?, trust? }` | `{ success }` | The nonce MUST match the outstanding invitation's: the worker consumes the record atomically (single-use) inside a transaction and rejects forged, replayed, cross-device, wrong-nonce or expired answers with `INVITE_INVALID`. Accept MUST carry a fresh UUID room + its secret; validated server-side and relayed only to the inviter. `trust` is bounded opaque answer metadata `{ key, proof?, untrusted? }`; malformed shapes are stripped. `success: true` means the invitation was consumed and the answer accepted for relay to the inviter; any failure acknowledgement means it was not relayed. |
| `presence_invite_cancel` | `{ deviceId: token, nonce }` | `{ success }` | The inviter withdraws its own still-pending offer. Cancellation consumes the same outstanding invitation record an answer would, with the same inviter/invitee/nonce/expiry checks: cancellation-first burns the answer, answer-first wins the race. Wrong-party, wrong-nonce, replayed or malformed cancellation frames are ignored with a failure acknowledgement. |

Server → client:

| Event | Payload | Notes |
|---|---|---|
| `presence_list` | `{ devices: [{ id: token, name, kind?, browser?, model?, trust? }] }` | Coalesced broadcast (≥800ms apart) delivered only to currently visible devices. Hidden observer sockets receive no rows: Nearby is reciprocal — a device that cannot be seen cannot see. Tokens are `sha256(deviceId + per-process salt)` truncated to 32 hex — deviceIds NEVER leave the server. `trust` carries only the rotating recognition tag from the announce, never the device public key. |
| `presence_invitation` | `{ from: token, name, nonce, expiresIn, trust? }` | To the invited device. Clients drop nonce-less frames without surfacing them; the overlay answers or disappears before `expiresIn` elapses. Clients verify `trust` locally before treating a request as trusted. |
| `presence_invite_result` | `{ accepted, nonce, roomId?, secret?, trust? }` | To the inviter. Usually the invitee's answer; when the invitee withdraws, disconnects or its presence expires, the server synthesizes `{ accepted:false, nonce }` so recovery is immediate. Clients accept only results whose nonce matches an invitation they actually have in flight and whose correlated target is still the invitation being awaited, consuming it on first match. The inviter verifies `trust` locally before remembering the invitee key or completing a zero-tap automatic pairing. |
| `presence_invite_cancelled` | `{ from: token, to: token, nonce }` | To both parties after explicit cancellation wins; when the inviter disappears, the server sends the closeout to the invitee. The inviter uses the echo — not local button state — to close its outgoing offer as `cancelled`; the invitee closes the matching incoming request. Foreign or malformed cancellation frames are dropped client-side. |

Flow: select device → invite → invitee accepts → invitee's client runs the
NORMAL `create_room` → answers with credentials → inviter runs the NORMAL
`join_with_link`. From there it is the standard room: same secret, same
WebRTC, same transfer checks. Decline/gone → nothing is shared.

Trusted-device recognition is deliberately separate from presence routing.
A first manually confirmed pairing exchanges per-device ECDSA P-256 public
keys in the invitation and answer. The keys are remembered locally; private
keys never leave the browser. Each later visibility session announces only
an HMAC recognition tag keyed by the device's own public key under a fresh
session salt, so presence lists do not expose public keys. A copied tag can
imitate the recognition hint, but never authorizes a connection by itself.
Auto Connect may skip a new confirmation solely when the local switch is ON
and fresh signatures prove both directions — the inviter signs the rotating
tokens and challenge, plus the remembered invitee key and tag when the invitee
is recognized (empty positions on a first pairing); the invitee signs those
fields plus the server nonce. Machine-initiated automatic invitations carry
`automatic`; if their proof cannot verify, the invitee declines before any
prompt or room exists and marks the signed answer `untrusted`. A valid
self-proof for an unrecognized key may be anchored only after human
confirmation — that decision is the first-pairing and rekey recovery path. A
missing or cryptographically invalid proof never updates remembered trust. A
failed inviter proof never reaches a prompt or creates a room for an automatic
attempt; a failed answer proof prevents the inviter from joining the answer room.

Privacy posture: opening ShareTexts roomless starts one 10-minute visibility
window per fresh tab session unless the person turned Nearby off; turning it
off is remembered in that browser, expiry does not restart in the same tab,
and a seated device is invisible. Hidden devices neither appear nor receive
presence rows. Presence uses no IPs or persistent ids on
the wire (rotating tokens), is ephemeral (90s TTL, 30s sweep), and is bounded
(24 devices in the socket.io pool; the Cloudflare transport groups network
shards of at most 64). Cloudflare derives that shard from the public IP
network key (IPv6 /64), HMACs it with a daily salt, and drops the raw key
rather than storing it in the Lobby object. Validation covers deviceId UUID
shape, token shape (32 hex), room UUID + secret length, and name sanitization; client-side
parsing re-validates every list entry before render.

Test suite: `npm run test:nearby` (protocol tests incl. existing-flow
regression, duplicates, withdrawal, seated-device removal, XSS-name handling).

## Multi-device rooms (F13)

A room is NO LONGER a pair. Membership is an explicit, server-authoritative
ROSTER; direct data links exist only between pairs that actually exchange
data (link-on-demand — there is deliberately NO full mesh, and NO product
participant cap; the internal seat guard exists solely as a server abuse
limit, invisible in the product).

### Identity

Every member holds a stable `participantId` (UUIDv4): minted client-side
(`sharetext.deviceId`, room-scoped, capped at 20 rooms), confirmed in the
join/resume ack (`myParticipantId`), and echoed by every delta. A refresh
RECLAIMS the same seat (`resume_room` with the pid → `reclaimed`), so churn
never duplicates a member.

### Events (additions)

| Event | Direction | Payload | Notes |
|---|---|---|---|
| `create_room` / `join_with_code` / `join_with_link` / `resume_room` | c→s | `{ ..., pid }` | The client's stable participant id. |
| ack of the above | s→c | `{ ..., myParticipantId, roster: { participants, seq } }` | Authoritative seat + full roster snapshot. |
| `peer_joined` | s→others | `{ peerId, participant, roster, initiatorId }` | Roster DELTA. `initiatorId` = most senior member (joinedAt, tie by id) — deterministic, both sides compute the same answer. |
| `peer_recovered` | s→others | `{ peerId, roster }` | Same logical device came back (reclaimed seat). Survivors re-establish their links; the recovered device answers. |
| `peer_disconnected` | s→room | `{ peerId, remaining }` | CONFIRMED leave (grace elapsed / clean leave). Isolates to that participant's row — never a room-wide teardown. |
| `signal` / `relay_message` | c→s | `{ ..., to: participantId }` | Addressed per-link. The client's signal router dispatches strictly by participant id; an unknown sender's frame goes only to a parked answering link — never to "whatever link exists". |

### Gapless encrypted relay

The room Worker stamps every relayed text frame with a monotonic room-scoped
`s` sequence. If the addressed participant's socket is open the frame is
forwarded live; otherwise the Worker stores the still-encrypted frame under
that participant's gap prefix (capped at 200 frames per participant, oldest
dropped first) and flushes the prefix in sequence order when the participant
resumes. Clients keep a rolling dedupe window of relay sequence numbers.
This is temporary store-and-forward ciphertext plus routing metadata inside
the room's authoritative lifetime — not plaintext message history and not a
separate retention promise; the frames stay end-to-end encrypted ciphertext
the relay cannot read.

### Link discipline

Joining a room of N opens ZERO WebRTC connections (the picker warms an
ANSWERING link only after the first deliberate selection; senders open
senders' links on demand at send time). A 10-device room where one device
sends to two others holds exactly two links on the sender and zero on the
other seven. Two-device rooms keep the classic immediate-connect flow —
the common case must not regress.

### Transfer semantics

One send to N recipients is ONE logical message with N independent
per-recipient transfers (`Attachment.recipients[]` / `ChatMessage.textRecipients[]`,
fresh wire id per recipient, shared checksum). A bounded bulk-lane scheduler
(3 concurrent bulk legs, unbounded control lane) admits every recipient —
queued, never stamped — and partial success is first-class: per-recipient
retry/cancel, failures isolated to their row.

### Disconnect grace

A dropped socket HOLDS the seat for 60s (UI stays calm); recovery reclaims
it silently. After the grace, `peer_disconnected` marks the row offline and
destroys only that pair's links.

## Temporary Spaces (F14)

A **Temporary Space** is a SERVER-BACKED shared shelf — not a WebRTC room that
stays open. Contents persist independently of any browser; the space closes
itself at a precise, server-authoritative `expiresAt` (6h → 30d, absolute).

### Deployment topology
- **Worker**: one SQLite Durable Object per space (`SPACES` binding) holds
  metadata/items/membership. Text rows and direct-upload chunks can live in
  Durable Object storage; R2 (`SPACE_BUCKET`) is used for object storage when
  bound, keys `spaces/<spaceId>/<itemId>/object`. Direct file uploads are
  available up to the 90 MiB per-file direct cap; multipart uploads above
  that threshold require the bucket binding. DO-backed text and file bytes
  share a 256 MiB per-space budget, and logical item rows (including
  unfinished uploads) are capped at 500.
- The public Space UI accepts text, links, and files
  (`FEATURE_SPACE_FILES` in `src/lib/space/capabilities.ts`).
- **Dev/self-hosted** (`tsx server.ts`): `src/lib/space/devSpaceBackend.ts`
  serves the IDENTICAL REST contract; files land on disk under `.spaces/`,
  live updates ride a dedicated socket.io namespace `/space-live`.

### Access model
- **v2 (new protocol):** the share link carries a client-generated enrolment
  secret in `/space/<uuid>#k=<secret>`; the Worker stores only its hash. Link
  or code enrolment registers a device ECDSA public key, subsequent requests
  are signed per device, and creator power comes from the creator member role.
  The creator can rotate enrolment capabilities and remove devices. V2 mints
  no access token or manage key.
- **legacy v1:** 192-bit random access token (members) and manage key
  (creator). The Worker stores the manage key as a SHA-256 hash and the access
  token in plaintext while the space is active so a code join can return it.
  Per-device identity is `pid = sha256(tokenHash + '.' + deviceKey)`. These
  spaces keep the old credential contract and age out within their configured lifetime.
- Permissions in both generations: members add content, remove THEIR OWN
  items, download, copy; the creator additionally removes any item and closes
  early. No other roles.

### Uploads & downloads
- ≤90 MiB: one streaming PUT. With no R2 bucket, the worker stores bounded
  chunks in Durable Object storage; with R2, it can stream to object storage.
- >90 MiB: resumable multipart when R2 is bound — 8 MiB parts (×4 growth,
  512 MiB cap, ≤10k parts), server-recorded part numbers/etags, per-part retry,
  bounded client concurrency (3), pause/resume/cancel, `/items/file/status` for
  resume. Without R2 these larger uploads are unavailable rather than silently
  downgraded.
- The browser client computes SHA-256 incrementally while reading the file.
  Direct uploads validate a supplied hash before READY (the DO path hashes
  the received stream; the R2 path uses it as the object-write integrity
  check) and confirm the stored size. Multipart completion validates the
  server-recorded part numbers/etags and final object size before READY; it
  does not re-verify the whole-file SHA-256. Failed checks are not published.
  Only READY items are listable/downloadable.
- Downloads are per-request authorized and stream; headers are
  `attachment` + `nosniff` + `private, no-store`. Uploaded content is never
  executed on the app origin. A download can never outlive the space.

### Expiry & cleanup
- `expiresAt = createdAt + duration` (absolute; "1 day" = 24h).
- At the boundary: joins, uploads, downloads, text → rejected; a VALID
  credential gets honest `410 {closed:true}` (no existence oracle: bad
  credential stays a plain 401). Live clients get `space_closed`.
- Cleanup phases (DO alarm; dev: sweeper): abort abandoned multipart uploads,
  delete objects (batched), wipe all state, retry on failure. Logical closure
  is precise; physical cleanup is background work.
- One push reminder per space per subscribed device, at a lifetime-scaled
  offset (6h→1h, 12h→3h, 1d→6h … 7d or longer→24h; `reminderOffsetFor`), sent via the
  Worker's VAPID Web Push. Dead subscriptions are pruned. Push is a
  convenience: the in-app countdown always works, and unsupported contexts
  say "Reminders aren't available here" instead of promising.

### Live updates
`space_sync` (snapshot) · `item_added` · `item_deleted` · `members_changed` ·
`space_closed` · `space_auth_failed` (→ client re-joins). Wire frames carry
`v:1`. The namespace never shares event names with room signaling.
