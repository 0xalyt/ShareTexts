# ADR 0002: Space capability enrolment

Status: accepted for the v2 Space backend protocol. Existing v1 Spaces keep the legacy bearer contract and age out within their seven-day lifetime.

## Decision

A Space enrolment secret is not membership. It is only a bootstrap capability that lets a device enrol once. Membership is the device's own ECDSA P-256 key pair:

- the client generates a 192-bit enrolment secret and puts it in the share-link fragment;
- create stores only `SHA-256(enrolment secret)` in the Space Durable Object;
- enrolment registers the device's public signing key;
- every later REST or live-socket proof is a signature over method, canonical path, body digest, time, and nonce;
- creator authority is the creator device role in the member roster, not a separate manage key;
- the creator can rotate the enrolment secret, rotate the human code, and remove enrolled devices.

The legacy access token and manage key remain only for v1 compatibility. They are not minted for v2 Spaces.

## Consequences

A copied link or correct human code can still enrol a device while that enrolment capability is valid. The redesign does not pretend otherwise. What changes is the blast radius: enrolment no longer discloses a reusable master credential that authorizes existing members, deletion, close, or every later rejoin. The creator can revoke future enrolment by rotating the capability and can remove devices that already enrolled.

Space content remains server-backed plaintext to the service. Signed requests authenticate devices; they do not make Temporary Spaces end-to-end encrypted. Streaming file bodies are not buffered merely to authenticate them: those proofs authenticate method, path, time, and nonce with the empty-body digest, while content integrity remains the upload hash/transport rules documented in `PROTOCOL.md`.

## Why not approval-first or full key wrapping here

Approval can be added as a product rule, but it is not required for the credential-shape fix and would add a visible join step. Circle-grade key wrapping is the right model for Circle, while Temporary Spaces are deliberately server-backed so content can outlive every browser. Mixing those claims would be dishonest.
