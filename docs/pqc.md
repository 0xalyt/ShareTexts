# Post-quantum key agreement — what is true, and the proof

## What ships

Circle key wraps are **hybrid post-quantum**: the key that protects a circle's
items is wrapped for each device with keying material derived from BOTH

- classical ECDH over P-256 (WebCrypto, non-extractable device keys), and
- ML-KEM-768 (FIPS 203, `@noble/post-quantum` 0.7.1, MIT license),

concatenated as input keying material to one HKDF-SHA-256 with info
`st/wrap/v2`. The construction means the wrap is at least as strong as the
stronger primitive: breaking either alone yields nothing.

Wire format: wraps carrying a KEM ciphertext serialize as
`v2.<kemCt>.<iv>.<ct>`; classical wraps remain the two-segment v1 form. The
version is explicit in the bytes — a parser never guesses.

## Why it matters

Harvest-now-decrypt-later. Mailbox items are stored encrypted on the server
for days. An adversary recording traffic today cannot open them even with a
future quantum computer, because the classical half alone never suffices.

## Honest boundaries

- The classical half stays P-256 rather than X25519 because deployed device
  keys are P-256 and continuity beats churn; ML-KEM carries the quantum
  weight either way. X25519 remains available as a future v3.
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
- TLS: transport encryption key agreement is the browser's and Cloudflare's
  domain, not ours. Modern browsers (Chrome/Edge 131+, Firefox 132+,
  Safari 26+) negotiate X25519MLKEM768 with Cloudflare automatically.

## Proof

`scripts/verify-circle-pairing.mjs` runs the full pairing against a real
local Worker — create, invite, join, approve, unwrap — twice: classical and
hybrid. The hybrid section proves, with the shipped code on the shipped
Durable Object:

- the KEM public key rides the pending record to the inviter (1579 chars),
- the wrap on the wire is the v2 format,
- it unwraps to the same circle key only with the correct KEM private half,
- the hybrid-joined device decrypts what the inviter sealed,
- the wrong KEM key fails loudly (never wrong plaintext),
- a v2 wrap without a KEM key fails closed (`NO_KEM_KEY`),
- a classical-only device still joins the same circle with a v1 wrap.

Last run: 25/25 checks passed (see session history, commit embedding this
file). Reproduce: `npm run worker:dev` then `node scripts/verify-circle-pairing.mjs`.
