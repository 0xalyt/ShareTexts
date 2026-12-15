# ShareTexts Threat Model

Current as of 2026-12-06. This describes the deployed Cloudflare Worker design,
not the privacy story we wish it had. The Node fallback has a similar room
trust shape but different operational details.

## Assets

- Legacy v1 room secrets: 128-bit bearer credentials from which room content keys are derived.
- v2 room credentials: pairing seeds, content seeds, enrolment link secrets, scoped push secrets, and device private keys. Pairing/content seeds are still server-held in this compatibility phase.
- Room pairing codes: six-digit TOTP codes. In v1 their successful use discloses the master secret; in v2 they only enrol a device key.
- Circle keys: the circle key `K`, derived item keys, and device private keys.
  These are client assets; the current server design never receives `K`.
- Space credentials: the 192-bit access token, 192-bit manage key, and 8-character codes.
- Nearby trusted-device keys: per-device ECDSA key pairs and remembered peer public keys used only for automatic Nearby reconnection.
- User content: room text/files, Space text/files, Circle ciphertext payloads, filenames/names.
- Metadata: room/circle/device ids, rosters, push endpoints/keys, ciphertext sizes,
  timestamps, ack state, and client IP addresses visible to the service.

## Actors

1. **Casual snooper** — on the same network, or sees a link/code incidentally.
2. **Active network attacker** — can interfere with traffic but does not control ShareTexts or Cloudflare.
3. **Malicious peer** — a legitimate member who abuses the access they were given.
4. **Abusive tenant** — a client trying to consume compute, storage or bandwidth.
5. **Compromised server operator** — can inspect or alter the Worker, Durable
   Object storage, R2, logs, or the client code served to browsers.

## Trust boundaries

- **Browser ↔ Worker:** TLS protects the network leg. Origin checks and CORS reduce
  cross-site browser abuse, but they are not authentication; non-browser clients
  do not meaningfully have an Origin.
- **Worker ↔ Durable Object:** internal Cloudflare traffic is trusted. The DO performs
  object-level authorization because the edge router does not know room secrets,
  circle device keys or space bearer tokens.
- **DO storage:** durable and authoritative. Room state, gap ciphertext, circle
  mailbox state, space metadata and active Space access tokens persist there
  until swept or deleted.
- **R2:** stores Space file bytes. Circle chunks are in DO storage, not R2. Space
  cleanup deletes listed object keys; deletion is retryable so a failed delete
  does not orphan bytes behind erased metadata.
- **Client code boundary:** browser crypto is only as trustworthy as the code and
  origin serving it. A service that can change the delivered JavaScript can defeat
  client-side secrecy even when stored server data is zero-knowledge.

## What the server can read

### Rooms

The room secret is stored in plaintext in the Room DO and copied to the Registry
for code/link resolution. On the Cloudflare path the creating client normally
generates it and sends it in `create_room`; the Worker accepts, stores and returns
it. A legacy fallback can still mint one server-side. Either way, the service
possesses the secret.

Direct WebRTC payloads do not pass through the Worker. Relayed payloads are
browser-produced AES-GCM ciphertext. Since the Phase B custody cutover, v2 room
content keys never reach the server: the creator device mints the content secret,
the Worker rejects any enrolment that carries it, and joiners receive it wrapped
peer-to-peer (ECDH P-256, wraps signed by the wrapping member against the joiner
key — relay substitution of the key exchange fails verification).
A compromised or dishonest server can withhold or delay service but cannot decrypt
relayed v2 room content. v2 rooms are end-to-end encrypted;
`scripts/verify-relay-blindness.mjs` proves wire frames and worker durable storage
carry no key material. The honest remainder: the pairing seed stays server-side
for TOTP verification — it proves membership and cannot derive content keys.
Rooms created before the cutover age out on v1 terms (server-issued keys) within
30 days.

The server can read room ids, roster metadata, signaling messages, rates, sizes,
timings and ciphertext. Offline/Stay Connected relay frames may be held in DO
storage until delivery or room deletion.

### Circles

Circles are server-blind by design. Items are sealed client-side; the server stores
wrapped keys it cannot unwrap, signed membership statements and opaque ciphertext
chunks. `scripts/verify-zero-knowledge.mjs` proves the current server-side durable
state does not contain the plaintext canary, circle key, join secret or device
private keys.

The server can still read circle ids, device ids, public keys, ciphertext sizes,
timing, ack state, invite metadata, push endpoints and push text. It can delete,
reorder or withhold data. It cannot undetectably add a member if clients verify
signatures and the four-emoji pairing comparison, and it cannot read current item
plaintext with the current client/server code. A maliciously altered future client
is outside what the storage proof covers.

### Spaces

Spaces are server-backed by design. Text items are stored in DO storage and file
bytes in R2 without application-level end-to-end encryption. The service can read
them. Access credentials authorize API use; they are not a secrecy boundary against
the service operator.

Legacy v1 Spaces store the manage key only as a SHA-256 hash, but store the active
access token in plaintext so join-by-code can hand it to a joining device. The v2
protocol stores only the hash of a high-entropy enrolment secret and authorizes
ongoing access by per-device ECDSA signatures. A valid v2 link or code can still
enrol a device while valid; rotation, device removal, expiry, and close are the
revocation boundaries. Neither generation makes Space content unavailable to the
service operator.

### Nearby trusted devices

Nearby presence tokens remain routing addresses, not identity. A manually confirmed Nearby pairing exchanges per-device ECDSA public keys through the signaling path; later presence announcements carry only rotating HMAC recognition tags. Auto Connect requires the receiver's local switch plus fresh proofs in both directions, so a copied tag, reused device name or rotating token cannot by itself authorize a zero-tap connection.

Machine-initiated automatic reconnects are not consent prompts: an unverifiable inviter proof declines before a prompt or room exists, and an unverifiable answer proof prevents the inviter from joining; the sender must make an explicit manual retry. That manual approval is also the rekey recovery path and may remember a replacement public key only when that key signs a valid proof; cryptographically invalid proofs never update remembered trust. This is not end-to-end key verification. The first exchange has no fingerprint comparison and the signaling service relays the public keys, so a compromised server operator could substitute keys or learn them. The keys therefore add protection against ordinary nearby spoofing and accidental token/name confusion; they do not remove the service from the trust domain, and they do not encrypt room content. Clearing browser data erases the local private key and remembered peer keys.

## Bearer links and codes

### Room pairing codes

A correct six-digit TOTP joins the room, and the join acknowledgement returns the
room secret. Codes rotate every 90 seconds and validation accepts ±1 step, so up
to three counter values are valid at once. Mitigations are per-room failure limits
(10 failures/minute), per-IP lookup limits (20/minute on the Worker), expiry, the
need to guess a currently valid code, and adaptive discovery proof-of-work. The
discovery guard charges well-formed misses into per-IP and deployment-wide token
buckets; successful lookups refund only their own charge. As pressure rises, the
client must solve a hashcash-style SHA-256 puzzle whose cost increases with scan
pressure. This preserves availability for clients that implement the proof flow,
but it is a cost control, not a secrecy boundary: low-entropy codes remain suitable
only for short-lived human pairing, not as long-lived access-control secrets.

### `/s/<8-hex>` room links

The 8 hex characters are a stable 32-bit alias derived from the room id. Resolving
a v1 alias returns the room id and room secret while the room is live. For v2
rooms the alias returns only discovery metadata; the high-entropy enrolment
secret travels in the URL fragment. Anyone who sees a valid complete link can
still enrol while it is valid; that is the product's sharing model, but the
link is not an ongoing membership credential.

Random room ids make the live population sparse inside the 32-bit alias space, and
`/resolve-short` is limited to 20 attempts/minute/IP and shares the adaptive
discovery proof-of-work guard, including its deployment-wide scan-pressure budget.
Those controls raise distributed-scanning cost, but they do not make leaked links
safe and they do not turn a 32-bit alias into a strong credential. Residual risk:
link disclosure, distributed guessing, proof-solving botnets, and credential reuse
for the room's lifetime.

### 8-character Space codes

Random Space codes use 8 characters from a 27-character alphabet, about 2.8×10^11
possibilities. In legacy v1, join-by-code also returns the active access token
(`x-space-token`), making the code equivalent to a reusable bearer credential while
the space is open. In v2 the code is only an enrolment ticket: join-by-code enrols
the joining device's public key and returns no reusable member credential. A correct
code can still enrol while valid, so it remains a bootstrap capability rather than
a secret boundary.

Mitigations are the large random code space, per-IP code lookup limits (30/minute),
adaptive discovery proof-of-work with a deployment-wide scan-pressure budget,
no-oracle join responses, expiry, unregistration at close, and v2 creator code
rotation. User-chosen codes can be much weaker than random codes. Distributed
guessing, proof-solving botnets, and deliberate code sharing or disclosure remain
residual risks.

## Abuse economics

The Worker caps request sizes, frame sizes, frame rates, circle item/chunk counts
and bytes, space membership/subscription counts, upload sizes, room roster size (64),
and per-IP request rates. Spaces and circle items expire. These controls raise the
cost of simple abuse and bound the blast radius of a single tenant.

Known gap: limits are primarily per IP and per object. Temporary Spaces storage
now has central per-IP and deployment-wide byte/item quotas with exact-once
leases, but there is still no aggregate global quota for room creation, circle
storage, or bandwidth across all tenants beyond Cloudflare/account-level
limits. A distributed abusive tenant can amplify cost even while each IP stays
under its own limit. Malicious legitimate members can consume the quota of
objects they belong to until caps stop them.

## Compromised server operator

A compromised server operator can read room secrets and Space content, censor or
corrupt every surface, and read Circle metadata. With current deployed Circle
crypto and unmodified clients, they cannot read Circle item contents merely by
inspecting stored server state. If they can alter the client code users run, even
that protection collapses.

## Non-goals

This design does not provide anonymity, traffic-analysis resistance, guaranteed
availability against the operator, or protection for a compromised endpoint device.
