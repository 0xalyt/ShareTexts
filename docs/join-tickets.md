# Design proposal: one-time join tickets

Room short links and Space join codes are reusable bearer credentials today. Per-IP and per-code throttles limit repeat traffic, not a first correct guess or a forwarded link. Keep current formats during rollout; longer codes alone would not solve replay.

1. Introduce a versioned invitation endpoint that returns an opaque, randomly generated ticket with at least 128 bits of entropy. Keep only the digest, target, expiry, and issuer on the Room or Space Durable Object. Put the ticket in the URL fragment so it stays out of the request URL and referrer.
2. Redeem with a same-origin or allowlisted POST. The target object validates expiry, session state, and capacity, then consumes the ticket atomically with granting a participant-scoped credential. A retry with the same device-bound idempotency key gets the same result; a different device cannot redeem again. Rotate or revoke outstanding tickets when the issuer closes an invitation.
3. Treat human-entered short codes as locators, not credentials: request approval on the issuing device (or offer a longer ticket via QR). Do not return a room secret or Space bearer token from a locator lookup.
4. Deploy the new endpoints first, keep legacy endpoints for old clients, and enable ticket generation only when both routing and redemption are ready. Observe aggregate success/refusal counts without identifiers. Remove legacy issuance before retiring legacy redemption.

Before rollout, verify simultaneous redemption, timeout and retry, expiry, revocation, full rooms, device binding, and mixed client versions. Decide how a participant-scoped room grant interacts with existing content keys and resume credentials before committing to the wire format. Never place invitation data in logs, telemetry, cache keys, or referrers.
