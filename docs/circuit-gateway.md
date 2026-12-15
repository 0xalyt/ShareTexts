# The circuit-level gateway analysis

What the owner asked for, in his words: *"Make sure our app contains Circuit
level gateway."* This document defines what that means precisely, measures
the current architecture against it line by line, and lays out the phases to
get all the way there. Every claim cites the code it was read from.

## 1. What a circuit-level gateway canonically is

In firewall literature (the term originates with the first generation of
network firewalls; SOCKS — RFC 1928 — is the surviving example), a
**circuit-level gateway** is a relay that operates at the session layer
(OSI layer 5):

1. It never connects the two endpoints directly. The client connects to the
   gateway; the gateway connects onward; the gateway **stitches the two
   connections into one circuit** and forwards bytes in both directions.
2. It validates the session *establishment* (handshake, authentication,
   authorization) — and then **forwards payload without inspecting it**.
   Application-layer content is none of its business.
3. What it inevitably sees is **session metadata**: endpoints, timing,
   volume, duration. Never payload.
4. Because endpoints never connect directly, the gateway can also hide each
   endpoint's network address from the other.

The security property that makes it interesting for ShareTexts is not the
topology — it is the **blindness discipline**: a relay whose design makes
payload inspection impossible is a stronger privacy claim than a relay whose
operators merely promise not to look.

## 2. How the ShareTexts relay maps onto it today

The ShareTexts room service (`worker/src/room.ts`, mirrored by `server.ts`
for self-hosting) is already topologically a circuit-level gateway for the
relay path:

- Room participants never need a direct route: when WebRTC fails, every
  byte travels through the room's stitched WebSocket circuits
  (`handleCreate`/`completeJoin` pair sockets into one room circuit —
  worker/src/room.ts:1420-1432).
- The relay validates session establishment aggressively (code, secret,
  signed proofs for v2) before any byte moves.

And one half of the blindness discipline is already real:

**Forwarding opacity — ACHIEVED.** `validateRelayData`
(worker/src/room.ts:311-354) rejects anything that is not recognizably
client-produced AEAD ciphertext before it may fan out. Three accepted
shapes, all ciphertext: `enc:<base64>` blobs, raw base64 ciphertext, and v2
chunk envelopes wrapping `{"i","c"}` AES-GCM ciphertext JSON — validated
field by field, including fragment shape across chunk boundaries. The
comment at worker/src/room.ts:248-261 is explicit: "the relay must not
become a free JSON broadcast service. Content is still opaque to the
server: the ciphertext inside is never readable here." Binary frames are
length-and-shape gated the same way (RELAY_BIN_MAX, worker/src/room.ts:572).

**So the relay never forwards plaintext, and cannot be made to forward
attacker-controlled plaintext.** That half is done, and it is verifiable.

## 3. Where it falls short: key custody

A circuit-level gateway is blind in practice only if it cannot derive the
keys. Today it can — this is the honest gap:

**v1 rooms (what browsers create today — no client code references
`contentSecret` anywhere in src/):** the worker *mints* the room master
secret (worker/src/room.ts:1147-1148) and hands it to every joiner. The
secret is the sole input to the AES-GCM key derivation
(`src/lib/crypto.ts`). Possession of the secret is possession of the key.
The worker holds it in Durable Object storage for the room's life. Every
relayed frame is therefore decryptable by the infrastructure that relays
it. PROTOCOL.md:25 already says exactly this: "This is **not** end-to-end
today — the Worker mints that secret, so it could derive the key."

**v2 rooms (worker-side support exists; no client implements it yet —
`docs/paul-room-v2.md` is the unimplemented design):** the client mints
`contentSecret` but **transmits it to the worker in the create payload**
(worker/src/room.ts:1137), the worker stores it in the room record
(:1175), and `credentialAck` (:1409-1416) hands it to **every** joining
device — only `pairingSecret` is creator-held. The worker remains the key
distribution center. PROTOCOL.md:190 confirms: "the Cloudflare room
service still holds the content secret in this compatibility phase and can
read relayed content."

**Why the design tolerates this today:** the six-digit pairing code is the
product's soul — type six digits on any device and you are in. A human
code cannot carry a content key, and a device that only knows the code has
no pre-existing channel to receive one. The worker brokers the key because
nobody else can. That is the real constraint any endgame design must
respect: **the instant-join product contract is non-negotiable.**

## 4. The endgame design: blind key transport

The path to a true circuit-level gateway — the relay architecturally
unable to read what it forwards — in three honest phases:

### Phase A — land v2 enrolment in clients (prerequisite, no blindness yet)

Implement `docs/paul-room-v2.md` in the browser: client-generated
pairing/content/link/push secrets, ECDSA P-256 membership keys in
IndexedDB, signed single-use proofs for resume and code-refresh, fragment-
carried link secrets. This is a large but mechanical implementation of an
already-reviewed design. It buys: membership cryptography, scoped push
credentials, per-secret blast-radius separation — not yet key blindness.

### Phase B — peer-brokered content keys (the actual blindness move)

The key insight: once a joiner is authenticated *and connected to at least
one existing member*, the member — not the worker — can deliver the
content key. v2 already enrols an ECDSA P-256 keypair per device
(:1142-1143 validates `signPub`). The enrolment becomes a key exchange:

1. The joiner generates an ephemeral ECDH keypair and publishes the
   public half with its join proof.
2. Any online member (the creator in practice) encrypts `contentSecret`
   to that ephemeral key — an ECDH-derived AES-GCM wrap — and the wrapped
   key travels to the joiner. It may travel *through* the relay: the
   worker forwards ciphertext either way and learns nothing, because the
   ECDH private parts never leave their devices.
3. The worker stores and distributes **only the wrapped key blob**, never
   the plaintext `contentSecret`. `credentialAck` shrinks to delivering
   the wrap, not the key.
4. If no member is online (creator closed the tab before the joiner
   arrived — the Stay-connected case), the room honestly cannot hand out
   content keys. That is the design tension: see "the hard edge" below.

After phase B, the worker's custody reduces to: pairing codes (TOTP seeds
— authentication, not content), wrapped key blobs (opaque), and session
metadata. Rooms whose content never transits the worker in decryptable
form become genuinely end-to-end encrypted *on the relay path too* — and
the relay is a true circuit-level gateway. PROTOCOL.md's copy contract
upgrades honestly at exactly that moment, and not before.

### Phase C — metadata minimization and verification

- A standing gate (`scripts/verify-relay-blindness.mjs`) that captures
  relayed frames in a live transfer and proves: (a) every frame validates
  as ciphertext shape, (b) the worker's durable storage for the room
  contains no string from which the content key is derivable. The second
  half is what turns "trust us" into a test.
- Document what the relay inevitably sees (timing, volume, participant
  count) in the privacy policy in plain words — honesty about metadata is
  part of the circuit-level discipline.

## 5. The hard edge, named honestly

A room whose members are all offline is a room that cannot enrol anyone
into content — no member exists to wrap the key for a joiner. Today's
design solves this by worker custody (the joiner gets the key from the
server and reads the queued backlog). The blind architecture must choose:

1. **Server-escrowed fallback**: the creator optionally escrows a wrapped
   copy encrypted to a worker-held room public key — reintroduces custody
   exactly where we removed it. Rejected as the default.
2. **Honest degradation**: a joiner entering an empty room waits in a
   "waiting for a device to come online" state and receives the key when
   any member arrives. Matches the product's live-room nature; conflicts
   with store-forward habits built on worker custody.
3. **Hybrid**: v2 rooms default blind; the legacy custodial path remains
   for rooms created before the cutover and ages out with them.

Phase B's implementation must make this choice deliberately, with the
owner. It is the only real product decision in the design.

## 6. What is true today, in one paragraph for honest copy

ShareTexts' relay already forwards nothing but validated client-side
ciphertext and cannot be abused as a plaintext broadcast channel. It
topologically is a circuit-level gateway. But because the room service
currently custodies the key material, relayed content is encrypted in
transit rather than end-to-end — the infrastructure could derive the keys.
The v2 enrolment design exists on paper; phases A–C above are the costed
path to making the relay architecturally blind, which is the honest
meaning of "contains a circuit-level gateway."
