# Post-quantum key agreement — what is true, and the proof

## What ships

Compatible devices can wrap the key that protects a circle's items using
both a classical shared secret and ML-KEM-768:

- classical ECDH over P-256 (WebCrypto, non-extractable device keys), and
- ML-KEM-768 (FIPS 203, `@noble/post-quantum` 0.7.1, MIT license),

concatenated as input keying material to one HKDF-SHA-256 with info
`st/wrap/v2`. The construction means the wrap is at least as strong as the
stronger primitive: breaking either alone yields nothing.

Wire format: wraps carrying a KEM ciphertext serialize as
`v2.<kemCt>.<iv>.<ct>`; classical wraps remain the two-segment v1 form. The
version is explicit in the bytes — a parser never guesses.

Hop v3 uses ephemeral X25519 and the existing ML-KEM-768 recipient key
instead. Its `#hop=v3.<circleId>.<secret>.<x25519>.<signDigest>` invite has a
separate digest from the older three-field link. Both peers bind the
version, circle, invite, device identity and public keys into the transcript
used for the emoji comparison and for the AES-GCM wrap
(`v3.<kemCt>.<iv>.<ct>`). V3 requires a v3 wrap; changing the version or
omitting the hybrid key material does not negotiate a fallback. The inviter
can explicitly create a separate older-version link, which retains v1/v2
wrapping. The client only issues a v3 invite when the Worker advertises it;
an older Worker receives the existing invite format. The new Worker still
accepts existing links.

## Why it matters

Hybrid wrapping is meant to protect recorded wraps from a future break of
classical key agreement. It does not protect a circle key also delivered
under a recorded classical-only wrap.

## Honest boundaries

- Legacy device identities, circle membership signatures and VAPID remain
  P-256. The v3 change applies to new Hop wraps, not to existing devices'
  wraps, Rooms, Spaces or WebRTC DTLS.
- WebCrypto does not implement ML-KEM, so KEM private keys live in IndexedDB
  as plain bytes. They cannot be non-extractable the way the P-256 halves
  are; the classical keys remain the non-extractable anchor. This is the
  honest trade-off until browsers ship native ML-KEM.
- Per-device negotiation: a device that publishes `kemPub` is wrapped hybrid;
  a classical-only device still joins with a v1 wrap. v1 circles are NOT
  post-quantum protected and no copy may claim they are.
- Item encryption itself (AES-256-GCM) is already quantum-comfortable:
  Grover's algorithm halves symmetric security, and 128 bits of post-quantum
  security is what AES-256 provides. The vulnerable point was only ever the
  key agreement — which is what this change protects.
- TLS is negotiated separately from the application wrap. Both public hosts
  negotiated X25519MLKEM768 in a Node 24/OpenSSL 3.5 handshake offering the
  hybrid group and X25519. That does not guarantee every client negotiates it.

## Proof

`scripts/verify-circle-pairing.mjs` runs the full pairing against a real
local Worker — create, invite, join, approve, unwrap — for v1, v2 and v3.
The v2 section checks:

- the KEM public key rides the pending record to the inviter (1579 chars),
- the wrap on the wire is the v2 format,
- it unwraps to the same circle key only with the correct KEM private half,
- the hybrid-joined device decrypts what the inviter sealed,
- the wrong KEM key fails loudly (never wrong plaintext),
- a v2 wrap without a KEM key fails closed (`NO_KEM_KEY`),
- a classical-only device still joins the same circle with a v1 wrap.

The v3 section checks that the link fits the room transport, both peers see
the same emoji, the transmitted wrap opens to the same circle key, and wrong
versions, KEM keys or transcripts fail. Reproduce: `npm run worker:dev`
then `node scripts/verify-circle-pairing.mjs`.
