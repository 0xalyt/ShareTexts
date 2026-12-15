# Circuit gateway — Phase B implementation slices

**STATUS 2026-12-15: slices B1-B3 + B5 LANDED on branch devin/circuit-phase-b.**
Evidence: verify-keywrap-v2 8/8 unit · verify-v2-keywrap 7/7 browser (wrap
as the ONLY key path after the B3 cutover) · verify-relay-blindness 8/8 —
18 live frames carry no key material, 63 worker storage files hold none.
B4 (honest waiting UX for memberless rooms) remains: today a memberless
join fails after 60s rather than waiting indefinitely.

Phase B removes the worker's custody of `contentSecret`: today
`credentialAck` (worker/src/room.ts:1410) hands the plaintext content key
to every v2 joiner. After Phase B the key travels member→joiner, wrapped
in ECDH, and the relay forwards ciphertext it architecturally cannot
read. The owner's settled hard edge: **pure blindness, no server escrow —
ever.** A joiner entering a memberless room waits ("waiting for the other
device…"); convenience never justifies the server touching keys.

## The cryptographic protocol

1. **Joiner** generates an ephemeral ECDH P-256 keypair at enrolment time.
   The public half (`ecdhPub`, base64url SPKI) rides inside the join
   payload — and critically inside the *signed* portion: the join proof's
   ECDSA signature already covers the payload, so a relay that substitutes
   its own ECDH key fails signature verification at the worker and is
   rejected at enrolment. MITM on the key exchange requires forging a
   membership signature, not just controlling the wire.
2. **Worker** validates `ecdhPub` shape alongside `signPub`, stores it in
   `memberKeys[pid]`, and forwards it to online members in the
   `peer_joined` roster frame (public keys only — safe to distribute).
3. **Any online member** (the creator in practice) sees the joiner's
   `ecdhPub`, generates its own ephemeral ECDH pair, derives the shared
   secret, and wraps `contentSecret` in AES-GCM. The wrap message carries:
   the member's ephemeral public half, the ciphertext, and the member's
   **signature over the tuple (joiner ecdhPub as received, member ephemeral
   pub, ciphertext)** — the joiner-key binding is load-bearing: without it
   a malicious relay could substitute the joiner's ECDH key, unwrap, and
   re-wrap while passing the member's signature through verbatim. The
   joiner verifies the signature AND that the signed joiner-key is its own
   — substitution then fails verification at the joiner.
4. **Joiner** receives the wrap (relayed opaquely), verifies the signature
   against the member roster (`memberKeys` public halves arrive in the
   credential ack — public keys are safe to serve), derives the shared
   secret, unwraps `contentSecret`, stores it in the credential vault.
5. **No member online**: the joiner waits. The ack carries
   `contentKeyPending: true`; the room surface shows honest waiting copy.
   When any member arrives, steps 3-4 complete. (Slice B4.)

## Slices — each its own commit on the Phase B branch, evidence per slice

### B1 — worker accepts and brokers ephemeral keys (no custody change yet)

- Extend `handleJoinWithLink`/`handleJoinWithCode` validation: v2 join
  payloads must carry `ecdhPub` matching `/^[A-Za-z0-9_-]{86,88}$/` (raw
  base64url SPKI shape, mirroring signPub validation) — reject otherwise.
  Store in `memberKeys[pid].ecdhPub`.
- The signed-proof verification must cover `ecdhPub`: include it in the
  canonical signed string (extends the proof shape — bump nothing, v2 is
  pre-release).
- `peer_joined` roster frames carry each member's `ecdhPub` and `signPub`.
- `credentialAck` gains `memberKeys` (public halves only: signPub +
  ecdhPub + pid, never secrets) for all v2 rooms.
- Evidence: `worker:test` gains a lane — join with ecdhPub accepted,
  missing/malformed rejected, tampered-ecdhPub proof rejected, roster
  frame carries the public halves.

### B2 — client wrap/unwrap machinery (client prefers member delivery)

- `roomEnrolmentV2.ts`: join payloads mint ephemeral ECDH pairs
  (`crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'}, false,
  ['deriveBits'])` — non-extractable private half kept in memory only for
  the enrolment session); public half exported into the payload.
- New `contentKeyExchange.ts`: member-side wrapping (ECDH derive →
  HKDF → AES-GCM wrap of contentSecret, signed with the membership
  signkey) and joiner-side unwrapping (signature verify against roster,
  derive, unwrap, vault-write).
- Wire: on `peer_joined` with `ecdhPub`, any member holding contentSecret
  wraps and emits `content_key_wrap` (addressed to the joiner pid).
  Joiner listens, verifies, unwraps, settles vault.
- Evidence: unit lane — wrap/unwrap round trip; tampered signature
  rejected; wrong-roster signer rejected; foreign-key unwrap fails.
  Browser lane: two-device join where the joiner provably receives the key
  ONLY via the wrap path (worker still serving as fallback this slice).

### B3 — worker stops custoding contentSecret (the cutover)

- `credentialAck` drops `contentSecret` for v2 rooms; gains
  `contentKeyPending: true` when the joiner must wait for a wrap.
- Create path: worker never stores contentSecret — validation requires it
  *absent* in v2 create payloads; the creator keeps it client-side only.
  (RoomState.contentSecret deleted for v2.)
- Client joiner: enrolment does not complete until the wrap arrives; the
  vault write happens at unwrap, not at ack.
- Evidence: the membership-interop harness (`verify-membership-v2.mjs`)
  updated — create/join payloads without contentSecret validate; ack
  shapes carry no content key; browser two-device transfer end-to-end
  with the wrap path ONLY.

### B4 — honest waiting UX for memberless rooms

- Joiner entering a room with zero online members: the room surface shows
  "waiting for the other device…" (copy in all locales) instead of a dead
  room. When a member arrives and the wrap completes, the room activates.
- Copy must never claim more than truth: this is live-person-to-live-
  person enrolment, stated plainly.
- Evidence: browser lane — joiner enrols into a creatorless room, sees
  the waiting state; creator returns, wrap completes, room activates.

### B5 — the blindness gate (proof, not promise)

- `scripts/verify-relay-blindness.mjs`: captures relayed frames in a live
  two-device transfer and proves (a) every frame validates as ciphertext
  shape — no plaintext key material, no contentSecret string anywhere on
  the wire; (b) the worker's durable storage for the room contains no
  string from which the content key is derivable (scan the DO storage
  after a full session). Registered in knip + verify-browser GATES + CI.
- This gate is what upgrades the honest copy: only after it exists and
  passes may PROTOCOL.md's copy contract change — and "end-to-end
  encrypted" becomes TRUE, per the owner's priority order.

## What the worker still custodies after Phase B (honest remainder)

- `pairingSecret` (TOTP seed — authentication only, never content)
- `linkHash`/`pushHash` (one-way hashes of scoped secrets)
- `memberKeys` public halves (public by design)
- session metadata: timing, volume, participant count — documented in
  the privacy policy in plain words (Phase C)

## Ordering and risk notes

- B1+B2 can land together safely (additive). B3 is the irreversible
  cutover: it must not ship until B2's browser lane is green — a joiner
  that can't unwrap is a joiner locked out of content.
- Mixed-version rooms: v2 is pre-release; no legacy v2 rooms exist in the
  wild. v1 rooms are untouched — the legacy custodial path ages out with
  them (the settled hybrid).
- The signature-over-ecdhPub defense is load-bearing: without it the
  relay could MITM the key exchange and blindness would be a lie. Do not
  ship a slice that forwards unsigned ECDH keys.
