# The ShareTexts Stack — a reference model

This document names the layered architecture ShareTexts is built on, in the
tradition of the two reference models every network engineer learns: the
OSI seven-layer model (ISO 7498) and the TCP/IP four-layer model (RFC 1122).

## Why a reference model, honestly

OSI and TCP/IP are *descriptive* models — no software "adopts" them, because
all networked software already lives inside them. Their real gift was never
the diagram; it was the **discipline of layer contracts**:

1. Each layer does exactly one thing.
2. Each layer hides its machinery from the layers above.
3. Each layer fails in its own vocabulary, so a fault has exactly one home.

ShareTexts is an application-layer system in both classical models. But the
systems it is built from are themselves layered stacks — WebRTC is
ICE beneath DTLS beneath SCTP beneath the data channel — and ShareTexts adds
its own layers above them. Naming those layers, and enforcing their
contracts, is how a transfer that fails at 90% has exactly one place to look,
one retry policy, and one honest error — instead of a mystery.

## The six layers

```
┌─────────────────────────────────────────────┐
│ 6 · Experience   messages, files, spaces UI │
├─────────────────────────────────────────────┤
│ 5 · Transfer     frames, bitmaps, resume    │
├─────────────────────────────────────────────┤
│ 4 · Security     key agreement, AEAD, signs │
├─────────────────────────────────────────────┤
│ 3 · Session      pairing, consent, presence │
├─────────────────────────────────────────────┤
│ 2 · Transport    WebRTC data channel /      │
│                  encrypted relay — one API  │
├─────────────────────────────────────────────┤
│ 1 · Discovery    codes, QR, Nearby, links   │
└─────────────────────────────────────────────┘
         everything below this line is the
         internet's own stack: TLS, TCP/UDP,
         IP, ICE — the classical models' home
```

### 1 · Discovery — *how devices find the room*

Owns: the 6-digit pairing code, QR payloads, shareable links, Nearby
same-network announcements (`src/lib/nearby*`), the room-code registry
(`worker/src/room.ts`, `worker/src/registry.ts`).

Must never: carry content, learn secrets beyond the pairing code, or make
pairing decisions. A discovery answer is a *hint*, not an authorization.

Failure vocabulary: `code unknown`, `code expired`, `no devices nearby`.

### 2 · Transport — *how bytes cross the network*

Owns: two interchangeable planes — the WebRTC data channel (P2P plane) and
the encrypted relay through the worker (relay plane), selected by ICE
outcome, with identical frame semantics on both (`src/lib/webrtc.ts`,
`src/lib/relayBinary.ts`). Ordered delivery, backpressure, congestion
reaction.

Must never: interpret frame contents, decide consent, or know what a byte
means beyond "this frame belongs to transfer T". The transport plane is
swappable mid-session; nothing above may notice.

Failure vocabulary: `channel closed`, `relay stalled`, `bufferedAmount high`.

### 3 · Session — *who is here and what is agreed*

Owns: room membership, seats, consent offers and answers, device identity
(Ed25519/ECDSA keys where present), presence heartbeats, reconnection state,
the room secret lifecycle (`worker/src/room.ts`, `src/lib/session/`).

Must never: touch transfer contents or choose cryptographic parameters —
it *carries* the security plane's handshake but cannot read it.

Failure vocabulary: `peer gone`, `consent declined`, `seat taken`.

### 4 · Security — *why only the intended device can read it*

Owns: per-transfer key agreement, AES-256-GCM authenticated encryption of
every chunk, Circle key wrapping — classical P-256 ECDH (v1) or hybrid
P-256 + ML-KEM-768 (v2), where breaking either primitive alone yields
nothing (`src/lib/circle/seal.ts`, `src/lib/circle/pqc.ts`), signatures,
the zero-knowledge boundary: Circle plaintext and keys never exist on the
server, proven by `npm run verify:zk`.

Must never: make product decisions, show UI, or silently downgrade — a v2
wrap with a missing KEM key fails closed (`NO_KEM_KEY`), never falls back
quietly.

Failure vocabulary: `decrypt failed`, `signature invalid`, `no kem key`.

### 5 · Transfer — *how a file becomes chunks and becomes whole*

Owns: frame layout, chunk sizing, per-chunk bitmaps, the contiguous-floor
resume contract, OPFS durable sinks and crash witnesses
(`src/lib/opfsSyncWriter.ts`, `src/lib/transferStore.ts`), retransmission,
completion verification against SHA-256.

Must never: know whether bytes rode P2P or relay, or render progress —
it reports state upward and lets Experience decide what a user sees.

Failure vocabulary: `floor at chunk N`, `hash mismatch`, `witness stale`.

### 6 · Experience — *what a person actually touches*

Owns: the room UI, message cards, Spaces surfaces, sheets, progress
honesty — a transfer is never "done" until layer 5 says the hash verified.

Must never: reach around the layers below — no direct socket writes, no
crypto in components, no optimistic completion.

Failure vocabulary: the user's own words, translated from the honest
vocabularies underneath.

## What the discipline buys

- **A fault has one home.** A stall at 90% is a Transfer-layer question
  about floors and bitmaps — never a Transport mystery, because Transport
  only knows frames.
- **Planes are swappable.** P2P and relay are interchangeable because
  nothing above layer 2 knows which one is carrying bytes.
- **Claims are checkable.** Every public claim in `docs/claims.md` names
  its layer and its proof harness. "Zero-knowledge" is a layer-4 boundary
  proven by scanning server storage; "crash-resumable" is a layer-5
  property proven byte-for-byte by `npm run test:resume`.


## The intellectual lineage — results this design stands on

The layers are new only in arrangement. Each one rests on a published,
battle-tested result, and naming them is not decoration: it tells the next
engineer *why* the machinery is shaped exactly this way and no other.

- **The end-to-end argument** (Saltzer, Reed & Clark, 1981). A function can
  only be completely implemented with the knowledge and help of the
  application at the endpoints — the network cannot do it for you. This is
  why delivery honesty lives in the room's endpoints (the durable outbox,
  the receipt protocol) and never in the transport: a data channel that
  accepts bytes has told you nothing about arrival, exactly as the paper
  predicts. Layer 5's receipts exist because layer 2 cannot mean them.
- **Exactly-once effect from at-least-once delivery** (the standard
  distributed-systems construction). True exactly-once delivery is
  impossible over an unreliable channel — but exactly-once *effect* is not:
  retry freely, deduplicate by stable identifier at the receiver. Every
  message id, every resume floor, every haveIds set in the sync protocol is
  this construction wearing work clothes.
- **The Two Generals Problem** (Akkoyunlu, Ekanadham & Huber, 1975). No
  protocol can guarantee agreement across an unreliable channel in bounded
  time. Consequence, not trivia: the system must have terminal failure
  states — a message that cannot be confirmed after bounded effort must be
  allowed to *fail*, visibly, rather than spin forever. The failure
  vocabulary at every layer is the Two Generals accepted with grace.
- **TCP's machinery and TCP's mistake.** Sequence numbers, cumulative
  acknowledgement, retransmission — the per-recipient lanes are TCP's
  inventory at message granularity. But lanes are per-recipient because
  TCP's head-of-line blocking is the cautionary tale: one recipient's dead
  channel must never hold another recipient's messages hostage.
- **Lamport ordering** (1978). Within a room, what matters is per-sender
  causal order, not global wall-clock consensus — which is why the history
  sync can order by timestamp honestly, and why its documented edge
  (cross-device clock skew reordering same-moment messages cosmetically)
  is a known Lamport-shaped limitation rather than a bug.

None of this is claimed as novelty. The novelty is the assembly: these
results, applied with discipline, in a browser tab, with no account.

## The honest relationship to OSI and TCP/IP

ShareTexts does not implement TCP/IP — it *rests* on it, the way every web
application does. What it adopts from the reference-model tradition is the
contract discipline above, and the humility the models teach: a layer that
does everything is a layer that fails everywhere. Where the classical
models end — at the application layer — this document begins.
