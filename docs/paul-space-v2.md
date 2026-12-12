# Paul handoff: Space credential v2

Backend protocol is in `worker/src/space.ts`. Existing v1 Spaces must keep working unchanged; create v2 only for newly created Spaces after this ships.

## Key model

1. Generate a non-extractable ECDSA P-256 signing key per device. Store it in IndexedDB like Circle keys (`src/lib/circle/keys.ts` is the model).
2. Export the public key as SPKI base64url: `signPub`.
3. `deviceId = 'd_' + hex(SHA-256(utf8(signPub))).slice(0, 24)`. Note: this hashes the base64url text, not the decoded SPKI bytes.
4. Generate the creator enrolment secret as 24 random bytes, base64url. Put it only in the link fragment. Never send it at create.
5. At create send `v: 2`, `inviteHash: hex(SHA-256(utf8(inviteSecret)))`, `signPub`, `name`, `durationMs`, optional `code`.

V2 create returns `credentialVersion: 2` and **no** `token` or `manageKey`.

## Enrolment

Link join:

```ts
POST /space/<uuid>/v2/join
{ inviteSecret, signPub }
```

Human-code join:

```ts
POST /space/join-code
{ code, signPub }
```

The edge resolves the code and forwards `signPub`. V2 code join returns a normal snapshot but no `x-space-token`.

After enrolment the invite secret is not needed for that device. Do not use it as a rejoin credential.

## Signed REST requests

Every authenticated v2 REST call sends:

```
x-st-device: deviceId
x-st-time: milliseconds
x-st-nonce: 12 random bytes, base64url
x-st-sig: base64url(WebCrypto ECDSA signature)
x-device-name: display name
```

The signed string is exactly:

```
METHOD
/space/<uuid><tail-without-query>
hex(SHA-256(bodyBytes))
time
nonce
```

joined with `\n` characters, UTF-8 encoded, signed with ECDSA P-256/SHA-256.

Rules:

- GET/DELETE use the empty byte string for `bodyBytes`.
- JSON body bytes are the exact serialized bytes sent.
- `/join`, `/close`, and `/heartbeat` are canonicalized by the edge to `{}`; always send and sign exactly `{}` for those three.
- Direct and multipart streaming PUTs sign the empty-body digest. Do not buffer a large file merely to authenticate it.
- Query strings are not signed.
- A 401 `{error:'STALE', now}` means correct the clock once and retry with a new nonce.
- A 409 `{error:'REPLAY'}` means generate a fresh nonce; never reuse one.

## Live socket

Open `/space-ws?space=<uuid>` as today. The first `join_space` frame for v2 is:

```ts
{
  v: 1,
  event: 'join_space',
  payload: { deviceId, time, nonce, sig, name }
}
```

`sig` signs the same canonical string with:

```
GET
/space/<uuid>/ws
hex(SHA-256(empty bytes))
time
nonce
```

The socket attachment stores only device identity, never the enrolment secret.

## Creator controls

All are ordinary signed POSTs:

- `/v2/invite/rotate` body `{ inviteHash }` — kills future use of the old link secret; existing enrolled devices stay until removed.
- `/v2/code/rotate` body `{}` or `{ code }` — replaces the human code and unregisters the old one.
- `/v2/members/remove` body `{ deviceId }` — removes that device and closes its live sockets.
- `/close` body `{}` — closes the space.

## Product honesty

A valid link/code can still enrol a device while valid. V2 removes shared master bearer credentials; it does not make enrolment impossible for someone who truly possesses the enrolment capability. Rotation and removal are the revocation story. Temporary Spaces remain server-backed; never write end-to-end encrypted copy for them.
