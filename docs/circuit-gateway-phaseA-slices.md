# Phase A integration slices — the mechanical execution plan

The v2 membership cryptography foundation is merged (#193,
`src/lib/session/membershipV2.ts`, interop-proven in
`scripts/verify-membership-v2.mjs`). What remains is wire integration.
This plan exists so each slice is mechanical: exact integration points,
exact verification, exact rollback shape. Execute in order; each slice is
its own PR. Do not batch them — cryptographic integration wants small diffs
and full gate runs.

## Slice 2 — the credential vault (half a day, zero behavioral surface)

**Why first:** every later slice needs somewhere to keep per-room v2
secrets, and the vault is verifiable in isolation.

- New module `src/lib/session/credentialVault.ts`: per-room record
  `{ roomId, pairingSecret, contentSecret, linkSecret, pushSecret,
  credentialVersion: 2, createdAt }` in IndexedDB (own DB, own store —
  follow the membershipV2 persistence conventions; module-level DB promise,
  null-on-failure resolution). Pairing secret is stored only on the creator
  device — non-creator enrolment acks omit it (paul-room-v2.md:39), so the
  vault schema must treat it as optional and the type must make that honest:
  `pairingSecret?: string`.
- v1 credentials keep living exactly where they live today
  (`src/lib/session/persistence.ts`) — the vault is additive, v1 rooms
  never migrate.
- Verification: extend `verify-membership-v2.mjs`-style node harness —
  write, read, delete round-trips against real IndexedDB in the browser
  lane (the repro-received-store pattern), plus deadcode registration as
  ahead-of-integration.

## Status update (2026-12-15)

Slices 3+4+5 landed as one coupled integration (they share the enrolment
triangle and cannot land independently without breaking rooms): create,
code/link/short-code/nearby join, resume and refresh all route through the
v2 enrolment layer on the Cloudflare transport, with the legacy socket.io
path untouched at v1. Evidence: verify-membership-v2 (60+ assertions),
verify-v2-link-join (7/7 — fragment enrolment end to end, deviceId roster,
fragment-less link never reaches the room), multi-device-speed 12/12 with
v2 live, full verify:layout green. Slice 6 (link rotation) remains open.

## Slice 3 — v2 room creation, creator side only (the first wire touch)

Integration points, all in `src/lib/SessionContext.tsx`:

1. `create_room` emission (:1293): when the transport is the Cloudflare
   worker — and ONLY then (paul-room-v2.md:119: the node/socket.io fallback
   stays v1 deliberately) — generate `generateRoomSecretsV2()` +
   `generateMembershipKeypair()` and emit `{ v: 2, pairingSecret,
   contentSecret, linkHash, pushHash, signPub }` instead of the v1
   invitation shape. Transport detection: `src/lib/cloudflareSocket.ts` is
   the worker transport; `src/lib/socket.ts` is the legacy one — the
   decision must key off which socket implementation is active, not off
   hostname strings.
2. Ack handling (:1299): v2 acks carry `credentialVersion: 2`,
   `pairingSecret`, `contentSecret` and **no `secret` field**. The AES key
   derivation input becomes `contentSecret` wherever v1 used `res.secret`
   (the `PeerConnectionManager` constructor at :1310 takes the secret —
   trace every consumer of that value before editing).
3. Persist: keypair via `persistMembershipKeypair(roomId, …)`, secrets via
   the vault (creator record includes pairingSecret).
4. Share URL: `/s/<shortCode>#<linkSecret>` — the fragment never reaches
   the server. Find the share-link construction (grep `/s/` in src/) and
   gate the fragment on credentialVersion 2.
5. `selfPidRef` becomes the derived deviceId — the worker computes it from
   signPub identically; verify the echoed `myParticipantId` matches
   `keypair.deviceId` and treat mismatch as a hard error, not a fallback.

**Verification (evidence before the fix):** a two-browser harness that
creates a v2 room on the worker transport, asserts the worker never
receives linkSecret/pushSecret in the create payload (socket spy), asserts
the persisted vault + keypair records exist, and completes a text transfer
creator→self-join. Red first (v2 payload against v1 client logic fails),
green after.

## Slice 4 — v2 join: code, link, fragment parsing

1. `join_with_code` emission gains `{ v: 2, code, signPub }` when the
   resolved room is v2. How does the joiner know before joining? It does
   not — the honest flow: attempt v2-shaped join when the client is
   v2-capable; the worker's ack shape (`credentialVersion`) tells the
   truth. v1 rooms keep answering v1 joins byte-for-byte — verify both
   directions in the same harness.
2. Fragment parsing: `/s/<code>#<linkSecret>` — missing fragment on a v2
   resolution shows the invalid/incomplete-link state and **must not** ask
   the server for the secret (paul-room-v2.md:118). Find the resolve-short
   consumer and gate it.
3. Enrolment ack carries `contentSecret` and no `pairingSecret` — vault
   record without pairingSecret; the type already forces honesty.
4. Nearby invitations: the opaque invitation `secret` field carries
   linkSecret as transport (paul-room-v2.md:49) and is mapped to linkSecret
   on acceptance — never treated as a room master secret. The nearby flow
   is `src/lib/nearby.ts`; read the invitation construction before touching.

**Verification:** the full pairing matrix in one harness — v2 creator ×
v2 code joiner, v2 creator × v2 link joiner, v1 room × v1 joiner
(unchanged), v2 link missing fragment → honest invalid state, Nearby
invitation round-trip. Byte-verified text transfer in each success case.

## Slice 5 — resume and refresh with signed proofs

1. `resume_room`: when a vault record + membership keypair exist for the
   room, emit the minted proof shape instead of secret replay:
   `mintProof(keypair, 'resume_room', roomId)` — fresh nonce every attempt,
   never retry the identical object (paul-room-v2.md:93).
2. `refresh_code`: creator-only, same proof shape. Non-creators never hold
   pairingSecret, so the capability separation is already physical.
3. Missing keypair (cleared storage, new browser profile): the honest
   degradation — cannot resume, must re-enrol through a live code/link.
   The UX copy for this state exists implicitly in the invalid-link flow;
   verify the wording before reusing.

**Verification:** the 32-second-outage repro
(`/home/ubuntu/sharetexts-pr179/audit-long-no-retry.mjs`) adapted to v2 —
resume after outage completes byte-exact with proof auth, and a tampered
proof (wrong nonce reuse, stale time beyond ±60s) is rejected worker-side.

## Slice 6 — link rotation (small, independent)

**Landed 2026-12-15** on `devin/room-v2-enrolment`: creator-only rotation through the real UI control (`rotate_link` signed proof + new ticket hash; the secret never crosses the wire). Evidence: `verify-v2-rotation` 6/6 — vault ticket rotates, the old fragment stops enroling immediately, the new fragment enrols. Phase A complete.

Creator signs `rotate_link` with a fresh `linkHash`; update displayed/copied
links. Verify: old linkSecret stops enrolling immediately (harness enrols
with the stale secret and expects refusal).

## Standing rules for every slice

- v1 rooms behave byte-for-byte as today — the worker's additive design
  depends on it, and the compatibility harness asserts it.
- Never write or imply end-to-end encryption in any copy — the trust model
  is unchanged until Phase B lands (paul-room-v2.md:120, circuit-gateway.md).
- Each slice extends `docs/verification-map.md` with its harness row.
- The ratchet gate (`verify-ratchets.mjs`) means SessionContext.tsx cannot
  grow: the v2 integration logic lives in new `src/lib/session/` modules
  the context file *calls*, not in the context file itself. Budget for
  extraction as part of each slice — that is the ratchet working as
  designed, not scope creep.
