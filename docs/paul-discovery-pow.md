# Paul handoff: discovery proof-of-work client

Backend scope for this protocol is complete. Implement only the frontend/client side; do not redesign pairing UI or change backend semantics. If the backend deploys before this client, a challenged user can see an ordinary failure, so treat compatibility as deployment-blocking for this wave.

## What changed

These public discovery endpoints can now answer **HTTP 428** when scan pressure is high:

- `POST /lookup`
- `POST /resolve-short`
- `GET /space-code/check?code=...`
- `POST /space/join-code`

A 428 is **not** failure, not rate limiting, and not “invalid code”. It is a solvable challenge. Normal success/error responses are unchanged.

Response shape:

```json
{
  "error": "proof_of_work_required",
  "proofOfWork": {
    "v": 1,
    "scope": "room-code",
    "nonce": "server-random",
    "issuedAt": 1800000000000,
    "expiresAt": 1800000120000,
    "difficulty": 17,
    "payload": "v1|room-code|ip-hash|nonce|issuedAt|expiresAt|difficulty",
    "signature": "server-signature"
  }
}
```

`scope` is one of `room-code`, `short-link`, `space-code`. Challenges expire 120 seconds after issue, are bound to the caller IP and scope, and are single-use.

## Client protocol

1. Send the original request normally.
2. If the response is not 428, handle it exactly as today.
3. If it is 428, parse `proofOfWork` and find a decimal string `solution` such that:

```ts
sha256(`${challenge.payload}|${solution}`)
```

has at least `challenge.difficulty` leading zero bits. Count bits from the first byte of the digest: each zero byte adds 8; for the first nonzero byte, count its leading zero bits and stop.

4. Retry the **same original request**, same method/body/query, adding:

```ts
'x-discovery-proof': base64Url(JSON.stringify({ challenge, solution }))
```

Use base64url without padding (`+` → `-`, `/` → `_`, strip `=`). The header is already in the Worker CORS allowlist.

5. If the retry again returns 428, discard the old proof and solve the newest challenge. Never reuse one proof, including concurrent retries; the backend spends it exactly once. Cap challenge rounds at 3 and then show a transient “try again” path, not an invalid-code path.

## Implementation guidance

Put this in one shared helper, for example `src/lib/discoveryPow.ts`, and wrap only the four call sites:

- `src/lib/cloudflareSocket.ts` — `joinWithCode()` `/lookup`
- `src/lib/socket.ts` — `resolveShortCode()` `/resolve-short`
- `src/lib/space/api.ts` — `checkCode()`
- `src/lib/space/api.ts` — `joinByCode()`

Use `Sha256Stream` from `src/lib/sha256.ts`; it is already audited/tested and synchronous. A tiny one-shot helper is enough:

```ts
const digestOf = (text: string) => {
  const hash = new Sha256Stream();
  hash.update(new TextEncoder().encode(text));
  return hash.final();
};
```

Difficulty is adaptive. Light pressure may be ~14–17 bits; sustained attack pressure can reach 21–23 bits. Do not use one awaited WebCrypto call per guess as the only solver: it can be slow on phones. Either optimize the loop or run it in a worker/thread-like task. If solving on the main thread, yield in small chunks so the UI does not freeze.

The interaction should feel invisible in the normal case. While solving, keep the existing pending/checking state. If it takes long enough to be visible, use calm copy such as “Checking…” only after a short delay; any new copy must go through `src/lib/messages/en.ts` and every locale file.

Cancellation matters for `checkCode()`: if the user keeps typing, cancel or ignore stale solves and stale responses. Never send an old proof for a newer code challenge.

## Solver test vector

For this payload at difficulty 8:

```text
v1|room-code|0123456789abcdef|nonce-test|1800000000000|1800000120000|8
```

solution `"128"` is valid. The digest of

```text
v1|room-code|0123456789abcdef|nonce-test|1800000000000|1800000120000|8|128
```

is:

```text
0051c12847fbc6ed80d3f2162c62e6f4937cd8734e36a866294d04225ad18a07
```

It has 9 leading zero bits. Add a unit test for the bit-counting function and the solver loop, plus integration tests that a first 428 is retried with the header and a second 428 discards the prior proof.

## Product constraints

- Do not expose cryptographic details to users.
- Do not say the user is blocked or rate limited when a challenge can be solved.
- Do not weaken validation, cache proofs across scopes, or persist proofs.
- Do not turn 428 into “invalid/expired code”; that would make a scan look like user error.
