# Paul handoff: Room credential v2

Backend status: additive Cloudflare Worker protocol support. Existing v1 rooms must keep working byte-for-byte. Do not migrate or rewrite active v1 sessions.

## Model

A v2 room has four separate secrets:

- `pairingSecret`: 26-char base32 TOTP seed. Pairing only. Never encryption. Never membership proof.
- `contentSecret`: 26-char base32 input to the existing room AES key derivation. Encryption only. Never membership proof.
- `linkSecret`: high-entropy enrolment ticket in the URL fragment or Nearby acceptance. Send it once to enrol; it is not an ongoing credential.
- `pushSecret`: scoped agent-push capability. It authorizes only `POST /api/push`.

Membership is an ECDSA P-256 key. `deviceId` is exactly:

```ts
'd_' + hex(SHA256(utf8(signPub))).slice(0, 24)
```

`signPub` is the base64url-encoded exported SPKI text. Hash that text, not decoded SPKI bytes.

Generate the private key non-extractable where possible and persist the `CryptoKey` in IndexedDB keyed by room id. If the key is gone, that device cannot resume; it must enrol again through a valid code/link.

## Create

Client-generate everything before `create_room`:

```ts
{
  v: 2,
  pairingSecret,
  contentSecret,
  linkHash: hex(SHA256(utf8(linkSecret))),
  pushHash: hex(SHA256(utf8(pushSecret))),
  signPub,
}
```

Do not send `linkSecret` or `pushSecret` in create. A creator ack contains `credentialVersion: 2`, `pairingSecret`, `contentSecret`, and **no `secret` field**. Non-creator enrolment/resume acknowledgements omit `pairingSecret`; only the room creator may refresh the pairing window.

The share URL must carry the enrolment secret in the fragment:

```text
/s/<8-hex-short-code>#<linkSecret>
```

Fragments are not sent in HTTP requests. `/resolve-short` for a v2 room returns `{roomId, createdAt, credentialVersion: 2}` and deliberately no `secret`.

For Nearby, keep the existing encrypted-correlated invitation flow. Put the room's `linkSecret` in the existing opaque invitation `secret` field only as transport compatibility; when the inviter joins, map that value to `linkSecret`. Never treat it as the old room master secret.

## Join

Human code:

```ts
socket.emit('join_with_code', { v: 2, code, signPub }, cb)
```

Link:

```ts
socket.emit('join_with_link', { v: 2, roomId, linkSecret, signPub }, cb)
```

A successful enrolment ack contains `contentSecret` and no `secret`. Use `contentSecret` everywhere the old client used the room `secret` as AES input. Do not use `pairingSecret` for encryption.

## Signed membership proof

For `resume_room` and `refresh_code`, sign this exact UTF-8 string with ECDSA P-256/SHA-256:

```text
<action>
<roomId>
<time>
<nonce>
```

joined with `\n`, where action is exactly `resume_room` or `refresh_code`, `time` is integer milliseconds, and `nonce` is random base64url. WebCrypto produces the raw IEEE-P1363 signature the Worker expects; base64url-encode it.

Payload shape:

```ts
{
  v: 2,
  pid: deviceId,
  time,
  nonce,
  sig,
  reconnect?: true, // resume only, when forcing recovery
}
```

Proofs are single-use. Never retry the identical object; mint a fresh nonce. Server skew is ±60 seconds.

## Link rotation

If a complete link may have leaked, the creator can replace the enrolment capability without closing the room. Sign action `rotate_link` with the same proof format and send:

```ts
{ v: 2, pid: deviceId, time, nonce, sig, linkHash: hex(SHA256(utf8(newLinkSecret))) }
```

Then update the fragment in any newly displayed/copied link. Old link secrets stop enroling immediately. Only the creator device can rotate.

## Agent push

The curl/docs command keeps the same transport shape, but the bearer value is `pushSecret`, not a room credential:

```bash
Authorization: Bearer <pushSecret>
```

That value cannot join, resume, refresh, close, or reclaim the room.

## Compatibility and transport rule

- If an ack/resolver has no `credentialVersion`, it is v1: keep the current `secret` flow unchanged.
- If v2 resolution has no fragment secret, show the normal invalid/incomplete-link state; do not ask the server for the missing secret.
- The legacy same-origin Socket.IO/Node fallback remains v1 in this phase. Use v2 creation only on the Cloudflare Worker transport; otherwise create v1 exactly as today. This is a deliberate compatibility boundary, not silent degradation.
- Never write or imply that rooms are end-to-end encrypted. This redesign separates authority; the server-backed relay trust model is unchanged.
