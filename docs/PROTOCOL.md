# ShareText Transfer Protocol v1

The application-layer protocol two ShareTexts peers speak over WebRTC (with a
signaling-relay fallback). Payloads are AES-GCM encrypted with a key derived
from the room secret (`src/lib/crypto.ts`). Direct WebRTC legs never expose
bytes to the server. On the Cloudflare path the creating client generates the
128-bit base32 room secret (`src/lib/invitation.ts`) and sends it in
`create_room`; the Worker accepts, stores and returns it (and can still mint
a fallback for a legacy client that omits a valid one). The server therefore
possesses the secret either way and could derive keys for relayed traffic —
"end-to-end" is not claimed; see `docs/claims.md` for the ledger and the open
issue draft.

## Reference model (TCP/IP, RFC 1122)

ShareTexts runs inside web browsers and builds directly on the **TCP/IP
Reference Model (RFC 1122)** rather than ISO/OSI (which is a conceptual
taxonomy with no browser-accessible L1/L2 plane):

| TCP/IP Layer | ShareTexts Implementation |
|---|---|
| Internet | IPv4 / IPv6 (OS + browser) |
| Transport | Direct: WebRTC DataChannel (**SCTP over DTLS over ICE/UDP**, RFC 8831/8445). Signaling & relay fallback: **WSS over TLS/TCP**. Spaces & Circle mailbox: **HTTPS over TLS**. |
| Application | Three internal sub-layers: **Session** (`hello` capability mask, 6-digit TOTP pairing, consent, receipts), **Presentation / Crypto** (AES-256-GCM chunk AEAD; Circle adds hybrid P-256 + ML-KEM-768 FIPS 203; SHA-256 FIPS 180-4 integrity), and **Transfer** (128 KiB fixed chunk grid, `STFRAG01` framing, flow control, adaptive pipeline pacing, OPFS/IDB resume). |

See `docs/research/networking-models.md` for the full OSI vs. TCP/IP analysis.

## Channels

One `RTCPeerConnection`, two SCTP streams:

| Channel   | Label      | Carries                                             |
|-----------|------------|-----------------------------------------------------|
| Bulk      | `chat`     | chat text chunks, binary file chunks                |
| Control   | `control`  | consent / queue state / cancel / ack / pause / resume / receipts / seen / file_hash / hello |

The control channel exists so a Cancel press or a Seen receipt is never
queued behind megabytes of bulk data — each channel has its own send buffer.
Control packets are `'C' + base64-ish encrypted JSON` strings on the wire.
**Compatibility:** a peer on an older build has no control channel; every
control semantic then rides the bulk channel wrapped in a one-chunk envelope
(the `routeControl` table serves both paths, so semantics are identical).
The initiating side opens the control channel; the answering side receives it
via `ondatachannel`.

## Transfer lifecycle

```
METADATA (chat message JSON, includes attachment {id, size, name, mimeType})
   ↓  receiver registers expectation: chunkCountForSize(size) chunks
FILE_OFFER (control, only when both peers advertise file-offer-v1)
   ↓  FILE_OFFER_RESULT accepted=true — no bulk byte moves before consent
optional QUEUE_WAIT when accepted bytes are behind occupied bulk lanes
   ↓  QUEUED_START / first byte
CHUNK_0 … CHUNK_N          (binary frames)
   ↓  receive-complete
HASH_VERIFY (control: {type:'file_hash', transferId, sha256})
   ↓  receiver hashes what arrived; mismatch ⇒ failed card, retry from zero
TRANSFER_CONFIRMED (receiver → sender: {type:'receipt', messageId})
```

A negative `file_offer_result` may carry additive `reason`:
`declined`, `expired`, or `cancelled`. Missing/unknown reasons degrade to an
ordinary cancellation. Only the presented consent sheet owns the two-minute
visible lease; offers queued behind it are not silently consumed. A negative
consent answer is the terminal closeout and must not be overwritten by a
separate cancel echo. While consent is pending, a cancel echoes the exact
additive `offerNonce` it withdraws, and a consent answer echoes the nonce it
answers. Even a reordered cancel/offer pair closes stale consent, including
when a frozen receiver replaces its transport while draining queued frames.
A monotonically increasing additive `offerAttempt` orders retries of the same
transfer, so a lower attempt cannot displace newer consent and a cancel naming
an older nonce cannot close it; a mismatched answer belongs to an older
attempt and cannot settle a fresh retry. `queue_wait` is additive and
informational: it only explains a post-consent bulk wait, while `queued_start`
or the first byte proves movement. Older peers do not advertise `file-offer-v1` and keep the
original implicit-consent flow.

## Wire formats

**Text** (bulk, JSON string):
```json
{ "version": 1, "type": "chunk", "transferId": "<uuid>",
  "sequence": 142, "total": 435, "payload": "<encrypted>" }
```

**Binary file chunk** (bulk, ArrayBuffer) — fixed 20-byte header, no JSON:
```
bytes 0..15  transferId (UUID, big-endian bytes)
bytes 16..19 sequence   (uint32, little-endian)
bytes 20..   AES-GCM ciphertext of the plaintext chunk
```

**The chunk grid is invariant.** `CHUNK_SIZE = 128 KiB` never changes during
a transfer; byte `offset = sequence * CHUNK_SIZE`. The receiver writes
exactly there (OPFS `position` writes) and dedupes by sequence bitmap.
Because offsets can never move, the adaptive pacer below is free to change
*how fast* chunks go without any risk of *what* arrives being wrong.

**SCTP maxMessageSize awareness (RFC 8831 §6.6):** Before calling `dc.send()`
on a binary chunk (~128 KiB + 48 B header/IV/tag = 131,120 B), the sender
checks `pc.sctp?.maxMessageSize`. If a peer negotiates a smaller SCTP message
ceiling (e.g. 64 KiB or 16 KiB) and advertises `dc-fragments-v1` in `hello`,
the sender slices the packet into `STFRAG01` frames that fit within
`maxMessageSize` and reassembles them on the direct DataChannel instead of
throwing and downgrading the transfer to the signaling relay. Older peers
without `dc-fragments-v1` fall back to the relay cleanly.

## Flow control (backpressure)

The sender never dumps the file into the browser's send buffer. Per chunk:

1. `bufferedAmount > 8 MiB?` → await `bufferedamountlow` below 4 MiB
   (event-driven; a 100 ms poll is only a fallback for engines that
   under-fire the event; a 5 s timeout declares the channel *wedged* and
   the transfer finishes over the signaling relay instead of hanging).
2. `dc.send(packet)` — or relay if the channel is gone.

## Adaptive pacing (application-level congestion control)

Every 1 s the send loop measures throughput and adjusts **pipeline depth**
(how many read→encrypt→send stages are in flight), never the grid:

- start at depth 48
- avg throughput > 8 MiB/s → depth + 8 (cap 96)
- avg throughput < 2 MiB/s → depth − 4 (floor 16)

SCTP provides transport congestion control; this layer keeps the *browser's*
buffer bounded and the UI responsive.

## Pause / resume / cancel

- `pause` (control) → sender idles at the next chunk boundary (loop stays
  alive; card shows `Paused`; cancel still works).
- `resume` → the same loop continues.
- `cancel` → local loop aborts, partial receives drop, peer is told.
- After a reconnect, the sender sends `resume_query`; the receiver answers
  `ack {received: <first missing index>}` and sending resumes from that
  confirmed prefix — already-received chunks are never re-sent.

## Integrity

- Sender computes SHA-256 of the original file while chunks fly; delivers it
  via `file_hash` (control) **and** in the re-sent metadata.
- Receiver hashes the assembled bytes; match ⇒ `verified` shield on the card;
  mismatch ⇒ honest `failed` card with Retry. Files are never silently kept.

## Resumable across refreshes (IndexedDB)

The sender's original File is persisted in IndexedDB (`sharetext-transfers`
db, `sendables` store) when the send starts, and the receiver's contiguous
progress mirrors into a `states` store. After a refresh or crash, the send
resumes from the restored bytes — the UI continues at the same percentage,
never restarts from zero. Records are swept (24h for sendables, 7d for
states) and deleted the moment a transfer completes or is cancelled.

## Resume state machine (receiver)

Chunks may arrive out of order and duplicates are ignored:
- small files (< 64 MiB): RAM array indexed by sequence, joined to a Blob
- large files: OPFS stream — position writes + a 1-byte-per-chunk bitmap;
  final file is disk-backed, so a 4 GB movie never sits in RAM.

## Reliability / relay fallback

Direct path = WebRTC DataChannel. If it wedges or closes mid-transfer, the
remaining chunks go through the signaling relay (socket.io `relay_message` /
worker room socket) automatically — the transfer degrades in speed, never in
correctness.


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
content secret never reaches the service: the creator mints it, the worker
rejects creates carrying it, no ack serves it, and joiners receive it wrapped
peer-to-peer. v2 rooms are end-to-end encrypted — the relay forwards
ciphertext it cannot read. The pairing seed stays server-side for TOTP
verification (authentication only). Rooms created before the cutover age out
on v1 terms within 30 days. See the root PROTOCOL.md for the full model.

## Temporary Space credentials and upload integrity

Temporary Spaces are a separate server-backed surface, not a room. Two
credential generations exist. Legacy v1 Spaces use a 192-bit access token and
a 192-bit manage key as bearer credentials. The manage key is stored only as
its SHA-256 hash; while a v1 space is active its plaintext access token is
stored under `access-token` so join-by-code can hand it to a joining device,
and deleted when expiry or creator close begins.

The v2 protocol retires those shared bearer credentials for new Spaces. The
client-generated enrolment secret rides only in the share-link fragment and
the Worker stores only its SHA-256 hash. A link or human code enrols a device
public key; after that, each device proves possession of its own ECDSA P-256
signing key using method/path/body-digest/time/nonce signatures and replayed
nonces are rejected. Creator authority is the creator device role rather than
a manage key. The creator can rotate the enrolment secret or human code and
remove enrolled devices. A valid enrolment capability can still enrol while
valid — it is a bootstrap ticket, not a secrecy boundary — but it no longer
becomes a reusable master credential after enrolment. See
`docs/adr/0002-space-capability-enrollment.md`.

Space file integrity is narrower than the client comments once implied:

- Direct upload passes the client-supplied SHA-256 to R2 when one was
  supplied, so that path validates the received bytes only when a hash exists;
  the hash-supplied path also checks the stored object size. Without a
  supplied hash there is no hash validation.
- Multipart completion validates the server-recorded part numbers/etags and
  the assembled object size before marking an item `READY`. It does not verify
  the client-supplied SHA-256 before `READY`.

A Space `sha256` is therefore useful metadata and, on the direct path, an
upload integrity check; it is not a server-verified end-to-end content proof
on every upload path.

## Measurability

Every transfer is recorded locally (`src/lib/transferMetrics.ts`): direction,
bytes, duration, average + peak throughput, transport (local/direct/relay),
max pipeline depth, outcome, verified. A 40-entry ring + lifetime totals live
in `localStorage`; ⌘K → *Transfer stats* renders them with a Clear button.
Nothing identifying is stored and nothing leaves the device.
