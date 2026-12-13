# ADR 0003: Room capability enrolment

Status: proposed implementation contract for the next backend phase. Existing v1 rooms remain compatible until replaced by a v2 client/protocol release.

## Decision

Split the current room master secret into separate objects with separate trust boundaries:

1. **Pairing secret** — server-held TOTP seed. It only validates short human pairing codes. It is never accepted as proof of membership. In v2 it is disclosed to the creator rather than every member, and only the creator device may re-anchor the pairing window.
2. **Content secret** — the seed for the existing client-side AES-GCM payload keys. In the pragmatic v2 phase the server still holds it for relay compatibility and returns it only after successful enrolment or authenticated resume; therefore rooms remain encrypted in transit, not end-to-end encrypted.
3. **Link enrolment secret** — a high-entropy client-generated capability carried in the URL fragment or Nearby invitation. The server stores only its hash. It enrols a device key and is rotatable; it is not an ongoing credential.
4. **Device signing key** — each device enrols an ECDSA P-256 public key. Reconnect/resume and other membership-recovery operations require proof of possession of the private key. The room content secret is never accepted as proof of membership.
5. **Agent push capability** — a separate scoped credential may authorize only `/api/push`. It cannot join, resume, refresh codes, close, or reclaim a room.

The short-link alias becomes discovery only for v2 rooms: resolving `/s/<8-hex>` returns the room id and credential version, never the content secret or enrolment secret. A v2 link must carry the enrolment secret in its fragment.

## Security meaning

A correct short code or valid link can still enrol a device while that enrolment capability is valid. This is unavoidable for instant join and must remain explicit. The redesign changes what enrolment discloses: there is no longer one shared bearer string whose possession equals permanent membership, resume authority, refresh authority, push authority, and encryption access.

Because content secrets remain server-held in this phase, server-operator confidentiality is unchanged. Do not claim end-to-end encryption. A later Circle-grade wrapping design can remove passive server access only by accepting online-member wrapping, pending joins, and agent-push redesign.

## Implementation order

1. Room DO credential state and signed proof verification.
2. Registry/edge split: pairing lookup remains a hint; short-link resolution stops returning master credentials for v2 rooms.
3. Node fallback parity.
4. Regression coverage for enrolment, resume replay, wrong-key rejection, link-alias secrecy, scoped push, Stay Connected recovery, and v1 compatibility.
5. Paul frontend handoff before any v2 client rollout.
