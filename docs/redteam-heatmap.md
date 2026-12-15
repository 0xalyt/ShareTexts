# ShareTexts worker red-team heatmap

Status: **living heatmap** — the original read-only review is complete; remediation status is updated as waves land.

Scope: Cloudflare Worker authorization, abuse economics, Temporary Spaces lifecycle, and rejoin/resume token surface. Evidence uses current working-tree line numbers. “Confirmed” means the exploit path was traced through code, not that it was run against production.

## Remediation status

The two confirmed logic errors from priority 1 are **fixed**:

- **Forgeable Nearby invitation acceptance** — fixed in `ea04fd5e`. The worker lobby records every outstanding invitation keyed to the exact inviter/invitee pair with a crypto nonce and 60s expiry, consumes it atomically single-use inside a storage transaction (wrong nonces do not burn the real invitation), rate-limits invitations to 10/min per inviter, and sweeps expired records. Clients drop nonce-less invitations and accept only results matching an invitation actually in flight. The socket.io dev transport (`server.ts`) implements the same protocol in process memory. Regression coverage: `runLobbyInviteCorrelation` in `scripts/verify-worker.mjs` (forgery, replay, wrong-nonce-no-burn, cross-device, expiry, rate limit, honest flow) and the forgery/replay/cross-device cases in `scripts/verify-nearby.mjs`.
- **Stay Connected empty rooms never expire** — fixed in `0b504f97`. The empty-room deadline is persisted once as `stayExpiresAt` when the last remembered participant is finalized, never extended by intermediate alarms, cleared when a member rejoins, and destroys the room when reached. Regression coverage: `runStayEmptyExpiry` in `scripts/verify-worker.mjs`.

Two priority-2 abuse-economics findings are also **fixed**:

- **Gap-frame write amplification** — fixed in `c80b630f`. Offline relay ciphertext is stored once per room sequence number; recipients hold sequence references in bounded mailbox rows. Regression coverage: `runGapFanoutStorage` and `runGapEvictionRejoin` in `scripts/verify-worker.mjs`.
- **Registry TOTP population scanning** — fixed in the indexed-registry wave. Registration maintains an in-memory code→room reverse index with rolling TOTP windows; a lookup checks only collision candidates and still validates the real TOTP before returning a room. Warm misses perform no room-population HMAC sweep. A cold Durable Object restart rebuilds the cache from durable rows once, paginated, rather than scanning on every lookup. Regression coverage: `runRegistryIndexedLookup`, `runRegistryColdPagination`, `runRegistryRegistrationRaces`, and `runRegistryDayRollover` in `scripts/verify-worker.mjs`, plus bounded-series checks in `scripts/verify-totp-parity.mjs`.
- **Temporary Spaces aggregate storage quotas** — fixed in the aggregate-quota wave. Space objects open exact-once central leases before bytes/items are accepted; per-IP and deployment-wide item budgets plus separate DO/R2 byte lanes are enforced, streamed bytes are metered, ambiguous storage outcomes stay conservatively charged, and expiry-alarm reconciliation releases orphaned leases. Regression coverage: the cross-space aggregate ledger section of `scripts/verify-abuse-budgets.mjs`.

The low-entropy discovery findings are **reduced, not eliminated**: validation is now ±1, and room-code, short-link, and space-code discovery attempts share adaptive proof-of-work with per-IP and deployment-wide pressure accounting, exact-once challenge spending, precise hit refunds, difficulty escalation, and fail-closed edge behavior. Regression coverage: `runDiscoveryProofOfWork` and `runDiscoveryEdgeProofOfWork` in `scripts/verify-worker.mjs`. The credential-shape weakness remains open because a correct low-entropy code or alias still discloses membership-equivalent bearer credentials.

All other findings remain open and are the prioritized backlog for the next hardening wave.

## Heatmap

| Area | Critical | High | Medium | Low | Notes |
|---|---:|---:|---:|---:|---|
| Room join/rejoin authorization | 0 | 1 | 1 | 1 | TOTP population scan; 32-bit `/s/` aliases; client-selected socket ids |
| Space membership authorization | 0 | 0 | 2 | 0 | Human-code scanning; member-slot squatting |
| Lobby presence invite/withdraw authorization | 0 | 1 | 0 | 0 | Invite acceptance is forgeable |
| Hop/circle invite/withdraw authorization | 0 | 0 | 0 | 1 | Invite single-use is not atomic; signatures and pending ownership otherwise enforced |
| Abuse economics / resource exhaustion | 0 | 5 | 4 | 0 | Gap fanout, permanent Stay rooms, registry scan, aggregate space storage, Sybil circle quota bypass, unauthenticated object creation/push parsing, lobby frames, broad origin |
| Temporary Spaces lifecycle | 0 | 0 | 1 | 0 | Abandoned upload lease squatting |
| Rejoin/resume token theft and replay | 0 | 0 | 2 | 1 | Static bearer credentials, no revocation, URL fragment hygiene |
| **Total** | **0** | **7** | **10** | **3** | 20 findings |

## Priority summary

1. Fix the Nearby invitation correlation flaw and the Stay Connected expiry bug first: both are concrete logic errors rather than inherent bearer-tradeoff risks.
2. Then reduce write amplification and scanning economics: canonicalize gap-frame storage, redesign/cap registry TOTP scans, make Circle owner quotas Sybil-resistant, and add aggregate byte/object quotas.
3. Treat low-entropy room/space discovery codes as rate-limited public capabilities, not secrets; the arithmetic in the findings should drive the next design.
4. Longer term, move room/space recovery away from static unbound bearer secrets or explicitly accept and surface that copyable credentials are equivalent to membership.

## Detailed findings (sorted by severity)

### High — One relay frame can be copied into dozens of offline inboxes; one room can write gigabytes from about 100 MiB of attacker upload

**Confidence:** confirmed  
**Area:** abuse economics / Durable Object write amplification

**Evidence.**

- Raw base64-looking relay payloads pass validation; the Worker does not and cannot verify ciphertext structure: `worker/src/room.ts:243-250`.
- The serialized WebSocket text frame is byte-capped before parsing at 512 KiB: `worker/src/room.ts:791-797`, with `RELAY_TEXT_MAX` defined at `worker/src/room.ts:21-22`.
- Text frames are limited to 60 per 10 seconds per socket: `worker/src/room.ts:181-185`, enforced by `allowFrame` at `worker/src/room.ts:445-468`. That still permits 200 near-maximum frames in about 34 seconds.
- A room can contain 64 participants: `worker/src/room.ts:78-80`; disconnected participants keep their seats during 60-second reconnect grace (`worker/src/room.ts:918-941`) before later finalization (`worker/src/room.ts:674-703`).
- An untargeted `relay_message` is addressed to every participant except the sender: `worker/src/room.ts:1289-1297`.
- Every offline target receives an independent full copy through `storeGapFrame`: `worker/src/room.ts:1299-1306`, `worker/src/room.ts:1317-1320`.
- Each participant inbox is capped at 200 frames, but only on overflow and only per participant: `worker/src/room.ts:411-415`, `worker/src/room.ts:1320-1326`.

**Reproduction.**

1. Create or join one room and occupy 64 seats using attacker-controlled sockets.
2. Close 63 sockets so those participants become offline/grace participants, while keeping one sender socket connected.
3. From the sender, send 200 untargeted `relay_message` frames whose `data` fields are near the 512 KiB frame budget. Random ASCII base64 passes validation.
4. The attacker uploads roughly `200 × 0.5 MiB = 100 MiB`. The Worker stores a separate copy for each of the 63 offline participants, or about `200 × 63 × 0.5 MiB ≈ 6.2 GiB` before object/plan limits intervene. This is roughly 63× write amplification.
5. Repeat in more rooms. There is no account-wide quota or per-IP aggregate byte budget.

**Impact.** On the free-plan 1 GiB per-object ceiling the writes fail/degrade the room sooner, but that is still a successful denial/cost attack; on paid plans the per-object ceiling is higher. Even where storage errors occur, they occur after substantial write work.

**Fix direction.** Store one canonical ciphertext copy per room sequence number and store only references per recipient; alternatively charge relay payload bytes once per room, not once per absent recipient. Add per-room cumulative gap bytes, per-IP/day write budgets, and lower or tiered relay size limits. Consider refusing untargeted large broadcasts when many recipients are offline.

---
### High — “Stay Connected” empty rooms never actually expire

**Confidence:** confirmed  
**Area:** abuse economics / room lifecycle (also relevant to retention claims)

**Evidence.**

- `STAY_EMPTY_MS` is documented in code as how long an empty Stay Connected room survives: 30 idle days (`worker/src/room.ts:52-54`). `RoomState` has `stayConnected`/`stayMembers`, but no empty-since timestamp or absolute stay deadline (`worker/src/room.ts:127-142`).
- When the alarm sees zero live peers, zero remaining participants, and `stayConnected`, it unconditionally computes `now + STAY_EMPTY_MS`, re-arms the alarm, and returns: `worker/src/room.ts:966-977`.
- Because that branch returns before any tombstone/deletion logic and no deadline is persisted, the next alarm repeats the same renewal. Nothing in the branch distinguishes the first empty period from the tenth.
- Grace finalization is what eventually empties the participant list before this branch runs: `worker/src/room.ts:918-941`, `worker/src/room.ts:958-966`.

**Reproduction.**

1. Create a room, enable Stay Connected, then disconnect every participant.
2. After reconnect grace finalizes, the room enters the empty-Stay branch and the alarm is set 30 days out.
3. At that alarm, `live` and `participants` are still zero and `stayConnected` is still true. The code re-arms another 30-day alarm and returns.
4. The room and all its DO state repeat forever unless someone explicitly closes it.

**Impact.** This contradicts the in-code 30-idle-day cap and the protocol-level retention expectation. Combined with the gap-write amplification above, it turns temporary storage into permanent storage. Even without malicious gap fills, it creates unbounded durable object/object-row accumulation.

**Fix direction.** Persist an absolute `stayEmptySince` or `stayExpiresAt` when the last participant is finalized, clear it on rejoin, and destroy/tombstone the room once `now` reaches that deadline. Re-arm only for the remaining time, never for a fresh `now + STAY_EMPTY_MS` after the deadline. Add regression coverage for the first and second empty-room alarm.

---
### High — Nearby invite acceptances are forgeable and can steer a victim into an attacker's room

**Confidence:** confirmed  
**Area:** lobby presence invite/withdraw authorization

**Evidence.**

- `worker/src/lobby.ts:310-327` relays `presence_invite` but does not store any outstanding-invitation record.
- `worker/src/lobby.ts:335-359` accepts `presence_invite_result` from any currently present device and forwards it to any other present device token. It validates only token shape and, on acceptance, UUID/secret shape. It does not verify that the sender was the invitee, that the target ever invited the sender, or that the invitation is still open.
- The forwarded payload at `worker/src/lobby.ts:343-358` contains no invitation id and no inviter/invitee correlation.
- The client accepts the first result while in `inviting` state and immediately joins the supplied room credentials: `src/components/NearbyDevices.tsx:591-606`. There is no `from` field to correlate even if the client wanted to.

**Reproduction.**

1. Put an attacker browser on the same network shard as the victim and announce it in the lobby. The attacker learns the victim's rotating token from `presence_list`.
2. The attacker creates a room they control and keeps its `roomId` and `secret`.
3. The attacker repeatedly emits `presence_invite_result` with `{to: victimToken, accepted: true, roomId, secret}` to the victim. There is no per-frame rate limit in the lobby, so this can be continuous.
4. When the victim invites any nearby device, the victim client is in `inviting` state. The attacker's forged acceptance can arrive before the real invitee's answer. The victim client labels the intended device but joins the attacker's room at `src/components/NearbyDevices.tsx:602-605`.
5. The victim is now in a room with the attacker rather than the displayed nearby device. Because the attacker knows the room secret and is a room peer, subsequent content sent in that room is exposed to the attacker under the room's stated encrypted-in-transit model.

**Impact.** The intended consent ceremony (“I selected that device; it accepted”) is not actually bound to the invited device. Same-network attackers can race or denial-of-service legitimate pairing and can turn a user-initiated nearby pairing into a malicious-room join.

**Fix direction.** Persist an outstanding invitation record keyed by `(invitee token/device, inviter token/device)` with a nonce/expiry. Accept results only from the recorded invitee, only for the recorded inviter, and only once. Include the invitation id and inviter token in the result so clients can correlate it. Add lobby frame-rate and invitation-rate limits.

---
### High — Six-digit room codes are a population-wide oracle; opportunistic scanning can join random live rooms

**Confidence:** confirmed  
**Area:** room join/rejoin authorization

**Status (2026-12-12): reduced, not eliminated.** Validation is now ±1 step rather than ±3, registry lookup is indexed rather than population-scanning, and public discovery attempts pass through an adaptive proof-of-work guard with per-IP and deployment-wide pressure accounting. Misses precharge the buckets; real hits refund only their own charge, so attacker-controlled self-lookups cannot refill scan pressure. Proofs are single-use, IP/scope/expiry-bound, and their difficulty rises with pressure. Low-entropy bearer codes still become membership-equivalent access on a hit, so the credential-shape weakness remains.

**Evidence.**

- `/lookup` is public and rate-limited only per IP at 20 attempts/minute: `worker/src/index.ts:739-769`, with the configured limit at `worker/src/registry.ts:65-67`.
- Registry lookup scans every live room entry and returns the room id if the presented six digits match that room's TOTP: `worker/src/registry.ts:295-312`.
- Before the 2026-12-12 hardening, `validateTOTP` accepted the current counter plus/minus three steps — seven valid 90-second counter values at once. It now accepts ±1 — at most three counter values.
- The same code then joins the room: `worker/src/room.ts:1054-1087`; the successful join acknowledgement returns the full room secret at `worker/src/room.ts:1204-1212`.

**Reproduction.**

1. Send random six-digit codes to `POST /lookup` at the per-IP limit.
2. For each hit, open `/ws?room=<returned roomId>&cid=<fresh uuid>` and send `join_with_code` with the same code within its validation window.
3. On success, the Worker seats the scanner and returns the room secret.

**Arithmetic.** Before hardening, one random six-digit guess matched one live room with probability about `7 / 1,000,000` because seven counter values were accepted. The accepted window is now three counter values, so the unmitigated hit probability is roughly `3N / 1,000,000` for `N` live victim rooms. The adaptive guard additionally makes sustained misses cost proof-of-work both per source IP and across the deployment. The original examples at 20 unchallenged guesses/minute from one IP were:

- 100 live victim rooms: expected hit after roughly 1,429 guesses, about 71 minutes.
- 1,000 live victim rooms: expected hit after roughly 143 guesses, about 7 minutes.
- 100 source IPs reduce those wall-clock expectations by another factor of 100.

**Impact.** This is not a targeted-room attack, and attacker-created rooms do not help because hits on the attacker's own rooms are useless. Nevertheless, opportunistic access to a random victim room is practical at plausible service-population sizes. The per-room 10-failures/minute guard at `worker/src/room.ts:1064-1078` does not blunt population scanning: failures are spread across victim rooms, while the scanner only needs one success.

**Fix direction.** The ±1 window, indexed lookup, and adaptive proof-of-work layer are now implemented. Remaining reduction requires changing the credential shape: a longer pairing secret, an additional server-issued join nonce, approval-gated joins, or separating discovery from authorization. Operator alerting on scan-shaped traffic also remains open.

---
### High — Registry code lookup is an O(number-of-live-rooms) HMAC scan with no per-scan cap

**Confidence:** confirmed  
**Area:** abuse economics / algorithmic denial of service

**Status (2026-12-12): fixed for the scan-cost gap.** Registry entries now maintain indexed current/near-future TOTP code candidates. Warm `/lookup` checks those keyed candidates instead of scanning every live room or evaluating HMACs for the population, including rollover, refresh, restart, malformed-row, pagination, concurrency, and expiry regressions. Discovery misses now carry adaptive proof-of-work cost as an additional abuse control.

**Evidence.**

- Every `/lookup` miss or hit scans **all** entries in each queried daily registry shard; the edge tries today's shard and then yesterday's: `worker/src/registry.ts:301-310`, `worker/src/index.ts:755-768`.
- For each entry it calls `validateTOTP`, which imports the room secret as an HMAC key and evaluates up to seven counter windows: `worker/src/totp.ts:90-97`, `worker/src/totp.ts:36-68`.
- Entries are retained in the registry until their initial `expiresAt`, even if the room enters reconnect grace or becomes empty; registration stores the expiry once and lookup sweeps only entries whose time has passed: `worker/src/registry.ts:276-293`, `worker/src/registry.ts:301-307`.
- Room creation is limited to 30 WebSocket connections/minute/IP (`worker/src/registry.ts:65-70`), but at that limit one IP can create up to about 9,000 registry entries over the five-hour retention window.
- The lookup endpoint permits 20 scans/minute/IP: `worker/src/index.ts:739-769`.

**Reproduction.**

1. From one or more source IPs, create rooms continuously at the allowed 30/minute connection rate. Close or retain the sockets; either way the registry entries persist for their initial expiry window.
2. After several hours, the daily shard contains thousands of attacker-created entries.
3. Send syntactically valid six-digit `/lookup` requests. Each miss performs full storage scans in up to two daily Registry DOs and thousands × seven WebCrypto HMAC operations in each populated shard.
4. Because all entries are in the same daily shard object, this concentrates work in one DO and can saturate its CPU/time budget, causing latency or failure for legitimate lookups.

**Impact.** The attacker can use cheap creation traffic to make every later unauthenticated lookup disproportionately expensive. The scan cost grows with the attacker-controlled room population rather than with the six-digit input, so ordinary pairing availability can be degraded without valid room credentials.

**Fix direction.** Avoid scan-based lookup entirely where possible: index a keyed digest of the current code window, or maintain per-window lookup keys. At minimum cap the number of entries scanned, cache HMAC keys or derived codes inside the entry write path, rate-limit registry writes per IP/aggregate, and split registry shards further. Also treat `/lookup` misses as costly abuse signals.

---
### High — There is no aggregate Temporary Spaces byte quota; spaces can exhaust the account-level DO storage allowance and repeat before expiry

**Confidence:** confirmed  
**Area:** abuse economics / Temporary Spaces storage

**Status (2026-12-12): fixed for the quota gap.** Temporary Spaces now open central exact-once leases in the `space-quotas` registry object before accepting items/bytes. The ledger enforces per-IP and global item budgets plus separate DO and R2 byte lanes, meters streamed bytes rather than trusting declarations, reconciles lost callbacks through a lease-expiry alarm, and preserves charges when a storage failure cannot prove bytes are absent. Pre-upgrade spaces remain on the original per-space contract and age out within seven days. Operator alerting and faster expiry for large inactive spaces are still not implemented; NAT-heavy networks can share one per-IP budget, and the singleton ledger is a scaling hotspot to revisit before much larger traffic.

**Evidence.**

- Per-space DO storage is capped at 256 MiB (`worker/src/space.ts:74-76`), but there is no global/account/per-creator/per-IP cumulative byte limit.
- `docs/THREAT-MODEL.md:133-137` explicitly records the broader unresolved gap: limits are per IP/object, with no aggregate global quota for space storage.
- The repository deployment configuration leaves `SPACE_BUCKET` commented out, so the fallback DO storage path is active in this configuration: `worker/wrangler.toml:42-47`; capabilities consequently advertise DO fallback whenever the bucket is absent: `worker/src/index.ts:254-258`.
- Direct uploads below 90 MiB use the DO fallback when no R2 bucket exists: `worker/src/space.ts:1126-1152`; chunks are written into `fchunk:` keys by `storeDirectInDo`: `worker/src/space.ts:1056-1124`.
- The per-space byte ceiling is enforced transactionally for individual chunk writes (`worker/src/space.ts:1021-1045`), but nothing limits how many independent Space DOs an attacker fills.
- Spaces may live up to 30 days (`worker/src/space.ts:65-69`), so filled storage persists rather than being immediately reclaimed.

**Reproduction.**

1. Create a space, then use direct uploads to fill it to its 256 MiB cap (for example two 90 MiB files plus one 76 MiB file).
2. Repeat with new spaces. At the configured 40 space operations/minute/IP edge budget (`worker/src/registry.ts:65-72`), a complete create+fill cycle needs only about seven counted operations per space; bandwidth, not the operation budget, is the main constraint.
3. Twenty filled spaces approximate the Cloudflare free-plan 5 GiB DO storage ceiling. On paid plans the attack converts directly into storage cost and can be scaled with more IPs.
4. Because expiry can be 30 days, the attacker does not need to sustain the full write rate continuously to keep storage occupied.

**Impact.** Per-object caps only bound one space; they do not bound the attacker's aggregate footprint. A small number of filled spaces can exhaust the free-plan account storage allowance, while on paid plans the same behavior becomes direct operator cost for up to 30 days per wave.

If an operator enables R2 later, the abuse shape changes rather than disappearing: R2 object bytes do not count toward the 256 MiB DO budget (`worker/src/space.ts:78-80`), multipart items can be up to about 4.5 TiB each (`worker/src/space.ts:85-87`), and there is still no cross-space owner/IP/account byte cap that includes R2 storage.

**Fix direction.** Introduce an authenticated-owner and unauthenticated-IP aggregate byte budget, an account-wide circuit breaker, faster expiry for large inactive spaces, and operator alerting on storage growth. If R2 is enabled, carry a cumulative byte budget across DO and R2 rather than exempting R2 objects.

---
### High — Circle owner quotas are Sybil-bypassable; every fresh key receives another 512 MiB of Durable Object storage

**Status: fixed (2026-12-15, branch devin/redteam-economics).** The observe-only per-IP ledger is now enforcement: circle chunk uploads read the rolling today+yesterday intake meters before accepting bytes — past 4 GiB/window per keyed IP-hash the write is refused `IP_BYTE_CAP` (worst-case per-IP amplification ~360 GiB/day → 4 GiB/day), and past 50 GiB/day tenant-wide intake the write is refused `TENANT_BYTE_CAP` even for a never-seen address — the distributed-botnet circuit breaker per the fix direction. The tenant meter rides the same storage transaction as the per-IP charge so the meters cannot drift. Failure mode is closed with distinguishable errors for operator alarming. The keyed owner budgets remain, now correctly scoped as cleanup/accident protection rather than the anti-abuse boundary. Evidence: verify-abuse-budgets 110/110 including over-ceiling refusal, fresh-IP isolation, and never-seen-IP tenant refusal.

**Confidence:** confirmed  
**Area:** abuse economics / Circle storage

**Evidence.**

- Circle creation is intentionally unauthenticated-as-member. It validates only device/key shape and length, then stores the attacker-supplied `signPub` as the circle's `ownerKey`: `worker/src/circle.ts:263-297`.
- The aggregate ledger is keyed only by `sha256(ownerKey)` and enforces 512 MiB across at most four byte-bearing circles for that key: `worker/src/registry.ts:181-240`, with the limits at `worker/src/limits.ts:29-42`.
- Nothing expensive or scarce is needed to mint another owner key. A new P-256 keypair is a fresh quota identity even though the attacker controls all of them.
- Chunk uploads do authenticate the member key (`worker/src/circle.ts:1293-1337`), but the attacker possesses the keys they created. Chunks are up to 1 MiB (`worker/src/limits.ts:8-13`) and are written as Durable Object chunk rows after owner/circle accounting checks: `worker/src/circle.ts:790-914`.
- The edge allows 240 Circle operations/minute/IP and 30 creations/hour/IP: `worker/src/index.ts:393-418`, `worker/src/registry.ts:72-80`.
- Items live for 30 days and idle circles for 35 days: `worker/src/limits.ts:15-16`, `worker/src/limits.ts:43-47`.

**Reproduction.**

1. For each new random circle id, generate a fresh P-256 signing keypair and device id, then call `/circle/<uuid>/create`. The first device needs no invitation or prior membership.
2. Sign chunk-upload requests with that circle's key and write 512 one-MiB chunks spread across the permitted item/chunk shape. Stop at the circle's 512 MiB cap.
3. Repeat with a fresh owner key. The owner ledger sees a different quota identity rather than another circle belonging to the same attacker.
4. At the 240 operations/minute edge budget, chunk traffic alone can approach 240 MiB/minute before network and Worker overhead. Ten filled circles approximate 5 GiB — the current free-plan total SQLite DO storage allowance — in roughly 21 minutes of chunk-cap traffic, while 30 creations/hour is not the bottleneck. On paid plans the same shape becomes ongoing storage cost.
5. Because items/circles are retained for weeks, the attacker does not need to rewrite bytes every day to keep storage occupied.

**Impact.** The per-owner control is mechanically correct but ineffective against its main adversary: a deliberate storage abuser who can mint unlimited keys. One source IP can exhaust the free storage allowance or create meaningful paid-plan storage cost; distributed IPs multiply both creation and chunk budgets.

**Fix direction.** Do not treat a self-minted public key as the scarce quota identity for abuse prevention. Add an IP/device/attestation or proof-of-work-weighted aggregate byte budget, an account-wide storage circuit breaker, stricter byte-bearing-circle creation throttles, and operator alerting. If key-based owner quotas remain for product continuity, treat them as cleanup/accident protection rather than the primary anti-abuse boundary and enforce a separate global tenant cost ceiling.

---
### Medium — Abandoned upload leases are invisible, creator-undeletable, and can consume all 500 item slots without uploading a byte

**Status: partially fixed (2026-12-14, dec9961b).** Leases now expire: the lease timestamp is liveness (every landed multipart part refreshes it), and a sweeper reclaims any lease silent for 24 hours — lazily inside file-init and in the space alarm, with the same R2-abort proof-of-cleanup contract as user-driven aborts. Regression: verify-abuse-budgets 82/82. **Remaining:** nothing worker-side — the creator can now list in-flight leases (`GET /leases`, metadata only) and abort any of them with the manage key or v2 creator identity, member tokens get 403 and non-owners still see the privacy-preserving 404. Regression: verify-abuse-budgets 91/91. The product surface for invoking this (a creator control in the Spaces UI) is still to be built. The fresh-lease flood is now bounded in both lanes: at most 64 concurrent unfinished leases per space and a 512 MiB declared-bytes backlog cap, both scan-counted inside the init transaction (drift-proof), refusing with a retryable 429. Regression: verify-abuse-budgets 86/86.

**Confidence:** confirmed  
**Area:** Temporary Spaces lifecycle / availability

**Evidence.**

- `POST /items/file/init` creates a `pending:` or `upload:` row and increments `acct:items` before any file byte exists: `worker/src/space.ts:847-887`, `worker/src/space.ts:900-918`.
- The visible list reads only published `item:` rows, not `pending:`/`upload:` leases: `worker/src/space.ts:778-786`.
- Abort requires the original uploader's participant id; the creator manage key is not accepted as an override: `worker/src/space.ts:1330-1346`. The nearby comment on status says “uploader (or creator),” but the implementation also checks only `addedBy` there: `worker/src/space.ts:1349-1368`.
- There is no lease timeout/sweeper while the space is active; leases are cleaned only when the whole space expires: `worker/src/space.ts:1600-1650`, `worker/src/space.ts:1675-1766`.

**Reproduction.**

1. Join a space as an ordinary member.
2. Call `/items/file/init` 500 times for small direct files. Because no bytes are reserved at init, the byte cap does not stop this; only the row-count cap does.
3. Never upload the bodies. The space now has zero visible files but `acct:items = 500`.
4. Another member tries to add even a small text item and receives the “already has 500 items” 409 path at `worker/src/space.ts:809-835`. The creator cannot see or individually delete the invisible leases; closing the whole space is the only reliable creator action.

**Impact.** Any member can make a space unusable for the rest of its lifetime at very low bandwidth cost. This does not expose content, but it is a lifecycle/authorization-integrity failure because the creator's delete-anything power does not extend to unpublished uploads.

**Fix direction.** Give upload leases a short idle expiry and sweep them before the space expiry; reserve declared bytes or at least bound cumulative pending bytes; let the creator list/abort leases; and exclude or separately cap stale `pending:`/`upload:` rows so they cannot crowd out all visible content indefinitely.

---
### Medium — Space access and manage keys are long-lived unbound bearer credentials; the active access token is also stored plaintext server-side for code joins

**Confidence:** confirmed  
**Area:** rejoin/resume token theft and replay / Temporary Spaces authorization

**Evidence.**

- The client intentionally stores `{token, manageKey?}` in `localStorage`: `src/lib/space/api.ts:5-8`, `src/lib/space/api.ts:57-92`.
- Space tokens/manage keys are random 192-bit values, but they are static bearer credentials: `worker/src/space.ts:686-689`.
- Every member presents the same access token hash; `x-device-key` is explicitly not a secret and only scopes the participant id: `worker/src/space.ts:513-534`, `worker/src/space.ts:1776-1793`.
- The Worker stores the plaintext access token in DO storage so join-by-code can return it later: `worker/src/space.ts:716-727`; code join copies it into `x-space-token`: `worker/src/space.ts:1587-1597`.
- The route table has close but no per-member revoke/token-rotate operation: `worker/src/space.ts:338-352`.
- Early close requires the manage key (`worker/src/space.ts:1555-1566`), so manage-key theft is creator-equivalent for destructive close/delete actions; access-token theft is member-equivalent for content access and additions until expiry.

**Reproduction.**

1. Copy `sharetext.space.creds.v1` from a browser profile/XSS/extension, or obtain a live `#k=` share link from browser history/clipboard.
2. Send REST requests with `Authorization: Bearer <token>` and any `x-device-key`.
3. For the creator's `manageKey`, call creator-only close/delete-capable routes. For the normal token, list/download/add content until the expiry boundary.

**Impact.** Up to 30 days per space. Because the same token represents all members, the server cannot revoke only the compromised device or distinguish a legitimate token holder from a copied one. The server-side plaintext copy means a DO-storage exposure during the active lifetime also exposes the reusable credential, not only its hash.

**Assessment context.** The bearer-share model is deliberate, and the plaintext DO copy is explicitly there to support human-code joins. Those are product tradeoffs, but they remain concrete theft/replay costs.

**Fix direction.** Issue per-device member tokens after link/code join and store only token hashes. Make code joins mint a fresh member credential rather than handing out one shared plaintext token. Add creator revocation and token rotation. If that is too large a change, at least shorten lifetimes for token-bearing re-entry records and avoid storing creator manage keys unless the user explicitly asks to keep creator control.

---
### Medium — A copied room secret plus participant id is fully replayable from another device; there is no device binding, rotation, or per-member revocation

**Confidence:** confirmed  
**Area:** rejoin/resume token theft and replay

**Evidence.**

- Rooms use a 128-bit secret as the room credential: `worker/src/room.ts:1011-1029`.
- The browser persists the room id and secret, and often message snapshots, in plaintext `localStorage`: `src/lib/session/persistence.ts:50-67`, `src/lib/session/persistence.ts:100-108`. Stay Connected credentials are separately persisted at `src/lib/session/persistence.ts:134-147`.
- The room-scoped participant id is also persisted in plaintext `localStorage`: `src/lib/roomRoster.ts:63-90`.
- Refresh/reconnect sends `{roomId, secret, pid}` in `resume_room`: `src/lib/SessionContext.tsx:1058-1060`; transport recovery does the same from in-memory `lastSecret`/`lastParticipantId`: `src/lib/cloudflareSocket.ts:263-266`.
- The Worker checks only the room secret, then treats a known attacker-supplied pid as the same logical device, rebinds it to the attacker's socket, and flushes that participant's queued gap frames: `worker/src/room.ts:1118-1152`.
- If the pid is unknown but the secret is right, the fallback path evicts dead seats and admits the caller as a participant when capacity allows: `worker/src/room.ts:1154-1184`.
- No room-secret rotation or per-device revocation event exists in the scoped worker dispatch (`worker/src/room.ts:880-903`); closing the room is the only comprehensive invalidation path reviewed.

**Reproduction.**

1. Copy `sharetext.session.v1` or `sharetext.lastStayRoom.v1` plus the victim's `sharetext.deviceId` map from a browser profile, XSS payload, malicious extension, or shared-machine browser inspection.
2. On another machine, connect to `/ws?room=<roomId>&cid=<fresh uuid>`.
3. Send `resume_room` with the copied `secret` and victim `pid`.
4. The Worker accepts the secret, rebinds the victim participant seat to the attacker's `cid`, and delivers queued relay/gap traffic. Without the pid, the same secret can still admit a new participant when the room is not full.

**Impact.** Token theft is full room compromise for the room lifetime. The victim may receive roster/recovery signals, but there is no authentication step that distinguishes the real device. Stay Connected increases the exposure window; the Stay expiration bug above can make that window unbounded.

**Assessment context.** This is consistent with the documented bearer-secret model, so it is not an implementation accident. It is still the central replay weakness: the resume credential is static, unbound, and sufficient by itself.

**Fix direction.** Move from one static room secret to per-device member credentials: server-issued rotating resume tickets, device public keys/signatures, or at least a secret-derived member proof that never appears in browser storage as a reusable room-wide credential. Add creator-visible member removal and credential rotation. If the static model remains, document “copying the secret is copying the room” plainly and provide one-action close/rotate.

---
### Medium — `/s/<8-hex>` room links are 32-bit bearer aliases that disclose the full room secret

**Confidence:** confirmed  
**Area:** room join/rejoin authorization

**Status (2026-12-12): scan cost reduced, bearer-alias weakness unchanged.** `/resolve-short` is now behind the adaptive proof-of-work guard with per-IP and deployment-wide pressure budgets. This raises distributed scanning cost, but a hit still returns the full room secret because the alias is only 32 bits and discovery remains authorization.

**Evidence.**

- The short code is only the first eight hexadecimal characters of the room UUID — 32 bits: `worker/src/registry.ts:14-24`.
- Public `/resolve-short` is rate-limited per IP but otherwise unauthenticated: `worker/src/index.ts:772-804`.
- On a hit the Registry returns `roomId` **and the full room `secret`**: `worker/src/registry.ts:315-333`.
- The configured budget is 20 resolves/minute/IP: `worker/src/registry.ts:65-68`.

**Reproduction.**

1. Iterate or randomly sample eight-hex codes against `/resolve-short`.
2. On any hit, use the returned `roomId` and `secret` in the normal `join_with_link` flow.

**Arithmetic.** The full alias space is 2^32 ≈ 4.29 billion. With 1,000 live victim rooms, one random guess hits some live alias with probability about 1 in 4.29 million. One IP at 20 guesses/minute would take months in expectation, but a 1,000-IP distributed scanner reduces that to hours.

**Impact.** A successful scan discloses the full room secret, so it is not merely room discovery: it is reusable membership-equivalent access for that room. This is already documented as residual bearer-link risk in `docs/THREAT-MODEL.md:102-112`; it is included here because it is directly in the requested token-theft/authorization scope and remains a weak credential shape.

**Fix direction.** Do not derive bearer aliases from a 32-bit truncation of the room id. Use an independent high-entropy link token, store only its hash, and preferably make links expiring or one-time. If human-readable stability is required, separate discovery from authorization so resolving the alias does not itself disclose the room secret.

---
### Medium — Space join codes are bearer capabilities with only about 38 bits of random entropy, and user-chosen codes can be weaker

**Confidence:** confirmed  
**Area:** space membership authorization

**Status (2026-12-12): scan cost reduced, bearer-code weakness unchanged.** `/space-code/check` and `/space/join-code` now share the adaptive proof-of-work guard with per-IP and deployment-wide pressure budgets. This raises scanning cost, but a hit still returns the active shared access token and user-chosen low-entropy codes remain weak.

**Evidence.**

- Space codes are eight characters from a 27-character alphabet, about 2.8×10^11 possibilities (~38 bits): `worker/src/spaceCode.ts:4-11`, `worker/src/spaceCode.ts:23-25`.
- Creators can choose their own code; validation checks shape, not entropy: `worker/src/space.ts:672-684`.
- Public join-by-code resolves the code and returns the active access token in `x-space-token`: `worker/src/index.ts:260-300`, `worker/src/space.ts:1587-1597`.
- `/space-code/check` is an existence/availability oracle for exact codes: `worker/src/registry.ts:358-364`.
- The per-IP budget for code checks/joins is 30/minute: `worker/src/registry.ts:65-72`.

**Reproduction.**

1. Scan random or dictionary-like space codes through `/space/join-code` (or use `/space-code/check` as an exact existence oracle).
2. On a hit, read `x-space-token` and use it as a normal member bearer token until expiry.

**Arithmetic.** The random-code space is about 2.8×10^11 entries. With 1,000 live spaces using random codes, one guess hits some space with probability about 1 in 282 million; one IP at 30 guesses/minute would need roughly 18 years in expectation, and even 100 IPs about 65 days. Population scanning becomes much more important only at large service scale: with 1,000,000 live random-code spaces, the expectation is about 282,000 guesses — roughly 6.5 days from one IP or 1.5 hours across 100 IPs. The nearer-term weakness is user selection: dictionary-like, calendar-like, repeated-character, or otherwise predictable eight-character codes can be far easier than the random-code model, and spaces can live up to 30 days.

**Impact.** A hit returns the active shared access token, so code scanning can become member-equivalent access to someone else's active space without receiving its link. Randomly generated codes are not trivially scanable at small populations, but weak chosen codes and large-scale/distributed scanning remain practical authorization concerns. This residual risk is acknowledged in `docs/THREAT-MODEL.md:114-124`; it remains a real bearer-capability weakness rather than a hypothetical misuse of links.

**Fix direction.** Do not treat human codes as sufficient long-term bearer credentials. Require an additional high-entropy join secret for sensitive spaces, shorten code lifetimes, reject weak user-chosen codes, add aggregate scan detection/challenges, and consider making code joins one-time or approval-gated.

---
### Medium — One space member can squat every member slot and permanently block later joiners for that space

**Confidence:** confirmed  
**Area:** space membership authorization

**Evidence.**

- Membership is derived from the shared access-token hash plus caller-supplied `x-device-key`: `worker/src/space.ts:523-534`, `worker/src/space.ts:1776-1793`.
- `x-device-key` is explicitly “NOT a secret” and is attacker-controlled on each request: `worker/src/space.ts:1776-1782`; the browser generates it locally but nothing proves distinct-device possession.
- New member rows are capped at 200: `worker/src/space.ts:90`, `worker/src/space.ts:486-503`.
- There is no membership expiry/eviction path in the space lifecycle; rows live until the whole space is cleaned up.

**Reproduction.**

1. Join a space legitimately with the shared access token.
2. Send `/join` (or any member-authenticated request) 200 times with different random `x-device-key` values.
3. Each request registers a new participant id. Once the roster reaches 200, `registerMember` returns false and new legitimate devices receive 429 at `worker/src/space.ts:530-532` for the rest of the space's life.

**Impact.** A malicious member can deny access to later members without needing the manage key. They cannot use this alone to read content they were not already authorized to read, so this is an availability/authorization-integrity issue rather than a confidentiality breach.

**Fix direction.** Issue per-device membership credentials after join, or at least bind one access-token presentation to a small number of device keys. Add member-slot reclamation for inactive devices and creator removal of squatting member rows. Do not treat a self-asserted non-secret as the only membership identity.

---
### Medium — Unauthenticated agent-push requests buffer and transcode up to 12 MiB before the room secret is checked

**Confidence:** confirmed  
**Area:** abuse economics / unauthenticated request cost

**Evidence.**

- `/api/push` is public apart from the room secret and is limited to 30 attempts/minute/IP: `worker/src/index.ts:451-453`, `worker/src/index.ts:581-587`, `worker/src/registry.ts:65-69`.
- The JSON branch buffers and parses up to 12 MiB before authorization; the binary branch buffers up to 8 MiB, converts it to a binary string, base64-encodes it, and serializes another JSON payload: `worker/src/index.ts:593-637`.
- The shared bounded reader concatenates accepted bodies into one contiguous memory buffer: `worker/src/limits.ts:77-114`.
- Missing credentials and malformed room ids are rejected only after that work (`worker/src/index.ts:645-647`); actual secret verification happens later inside the Room DO (`worker/src/room.ts:1409-1428`). Ironically, the DO checks the secret before parsing its JSON body, but the edge has already performed the expensive read/transcode.

**Reproduction.**

1. Send `POST /api/push` with a random UUID `roomId`, no `Authorization` header or a random bearer value, `Content-Type: application/octet-stream`, and an 8 MiB body.
2. Repeat at the per-IP budget. Every accepted-size request is read into memory, copied/transcoded, and only then rejected or forwarded for an authorization failure.
3. Use many parallel or slow uploads, or multiple source IPs, to multiply Worker CPU-time, memory pressure, bandwidth absorption, and downstream Room DO lookups. No valid room credential is needed for the edge-side cost.

**Impact.** This does not persist attacker bytes, so it is less severe than the storage fills above. It is still a cheap unauthenticated way to convert small attacker concurrency into repeated multi-megabyte Worker work and can crowd out legitimate traffic or increase compute cost.

**Fix direction.** Validate room-id shape and the presence/shape of `Authorization` before reading the body. Better, stream the original body through to the Room DO so the existing secret check runs before any large parse/transcode, or perform a cheap secret/room precheck before accepting bytes. Add per-IP byte and concurrency budgets for this endpoint rather than counting only requests.

---
### Medium — Unauthenticated sockets can create one Durable Object and one storage row each without joining, and unjoined rooms have no expiry alarm

**Confidence:** confirmed  
**Area:** abuse economics / unauthenticated resource creation

**Evidence.**

- Every `/ws` connection is routed to a room id from the query string and accepted by that room object: `worker/src/index.ts:186-195`, `worker/src/room.ts:472-491`.
- The Room DO writes a `conn:<cid>` row before any authentication or membership check: `worker/src/room.ts:482-489`.
- The only room-alarm creation in the reviewed path happens after a real `create_room` command initializes room state: `worker/src/room.ts:1005-1044`. A socket that sends nothing never reaches that handler through the dispatch at `worker/src/room.ts:880-903`.
- Connection rows are removed in `webSocketClose` (`worker/src/room.ts:906-947`), but there is no unauthenticated-join timeout or alarm that closes/reaps a socket the attacker keeps alive.
- The initial connection budget is 30/minute/IP (`worker/src/registry.ts:65-70`), but old sockets can remain open while new ones are created in later windows.

**Reproduction.**

1. Open `/ws?room=<fresh uuid>&cid=<fresh uuid>` and send no join/create command. If the network requires liveness traffic, send only a tiny malformed frame occasionally; it still never creates room state.
2. Keep the socket open. Repeat over time at or below the per-IP budget, or use multiple source IPs.
3. Each connection creates/keeps a separate DO namespace object and writes one SQL row. The rows are small, but the operation consumes DO requests/writes and accumulates objects/metadata with no lifecycle cleanup while the sockets remain open.

**Impact.** This is not large-byte storage exhaustion, but it is unauthenticated object/metadata amplification: long-lived sockets convert a fixed per-minute connection budget into a growing concurrent object/row population and ongoing DO occupancy. Distributed source IPs multiply it further.

**Fix direction.** Schedule a short unauthenticated-expiry alarm for every newly instantiated room, reject or close sockets that do not join within a few seconds, and avoid writing the `conn` row until the first authenticated join/resume. Add a global cap/circuit breaker for room-object creation.

---
### Medium — Lobby WebSocket frames have no per-frame rate or byte budget, and presence announces continuously rewrite Durable Object state

**Confidence:** confirmed  
**Area:** abuse economics / WebSocket message cost

**Evidence.**

- `/lobby` is rate-limited only when the WebSocket is established: `worker/src/index.ts:198-211`.
- After upgrade, `webSocketMessage` dispatches lobby frames without any analogue of the room `allowFrame` limiter: `worker/src/lobby.ts:187-213`.
- Every valid `presence_announce` performs storage writes and schedules broadcast work: `worker/src/lobby.ts:229-265`; broadcasts are coalesced but each broadcast serializes the full device list: `worker/src/lobby.ts:165-181`, `worker/src/lobby.ts:184-190`.
- `presence_invite` and `presence_invite_result` scan all live entries to resolve tokens: `worker/src/lobby.ts:310-359`.
- Presence rows expire after 90 seconds (`worker/src/lobby.ts:29-36`), but an attacker can churn them continuously; pool capacity limits simultaneous entries, not write rate.

**Reproduction.**

1. Open one or more lobby sockets in the attacker’s network shard.
2. Continuously send well-formed `presence_announce` frames with changed names/platforms and intersperse valid-shaped invites.
3. Each frame is an incoming billable DO message and causes storage writes, token scans, broadcast coalescing, and/or alarm scheduling. There is no protocol-level need to send announcements more often than the client heartbeat cadence.

**Impact.** A single upgraded socket can generate continuous DO work after paying only one connection-rate-limit token. With multiple sockets or shards, this can degrade nearby presence latency and increase DO message/storage cost even though individual presence rows expire quickly.

**Fix direction.** Add per-socket frame/token-bucket limits, minimum announce intervals, heartbeat coalescing that writes only when content changes, and upper bounds on invite/result frequency per sender and target. Close sockets that exceed the budget.

---
### Medium — The production origin policy accepts every `*.vercel.app` deployment, enabling browser-based distributed abuse and response reading

**Confidence:** confirmed  
**Area:** abuse economics / edge admission

**Evidence.**

- Any HTTPS origin ending in `.vercel.app` is accepted as “production”: `worker/src/index.ts:114-120`.
- Nonbrowser curl traffic can omit Origin anyway, so this is not an authentication boundary. The incremental risk is that attacker-controlled Vercel pages can cause ordinary browsers to make credentialed-by-IP, readable cross-origin requests.
- This interacts with all per-IP edge limits: scanning/load can be spread across visitors’ IP addresses rather than attacker infrastructure.

**Reproduction.**

1. Deploy a static page to an attacker-controlled Vercel preview/domain.
2. Serve JavaScript that calls `/lookup`, `/space/join-code`, `/resolve-short`, or upload/create endpoints.
3. Because the origin suffix is accepted and the response carries permissive CORS headers, the page can read results and iterate. Each visitor contributes their own IP budget.

**Impact.** The policy converts arbitrary third-party Vercel deployments into a distributed browser botnet for the scan and cost endpoints above. It does not by itself bypass bearer authentication, but it undermines per-IP economics and makes oracle responses directly readable by attacker-controlled browser code.

**Fix direction.** Allow only explicitly owned production/preview hostnames or use a deployment-generated secret/custom domain. Do not use broad platform suffixes as trusted origins. Treat CORS strictly as a browser-exposure control, not authentication.

---
### Low — Circle invites are not actually single-use until after approval; several pending joiners can be admitted from one invite

**Confidence:** confirmed  
**Area:** Hop/circle invite authorization

**Evidence.**

- The design requires a ten-minute, single-use invite, with approval and emoji comparison as the pairing ceremony: `docs/adr/0001-circle.md:61-71`.
- Joining rejects an invite only when `usedAt` is already set or it is expired; it does not reserve, lock, or consume the invite when writing a pending joiner: `worker/src/circle.ts:412-455`.
- Up to five pending joiners may coexist: `worker/src/limits.ts:48-49`.
- Approval checks only that the target pending row exists, writes membership, and then marks the originating invite used: `worker/src/circle.ts:516-536`. It does not require that the invite is still live, unused, or uniquely associated with only this pending row.
- A joiner's withdraw deletes only that joiner's pending row and likewise does not burn or release the invite: `worker/src/circle.ts:481-500`.

**Reproduction.**

1. A circle member mints one invite and the join secret/link becomes known to two attacker-controlled devices (or one attacker plus the intended recipient).
2. Both devices submit `/join` with the same invite before any approval. Because `usedAt` is still null, both are accepted as separate `pending:` rows, subject only to the five-pending cap.
3. A member approves the first pending device; only then is the invite marked used. The second pending row remains.
4. The same or another member later approves the second pending row. Approval succeeds because it never re-checks the invite state, so one “single-use” invite produced two memberships.

**Impact.** This does not bypass member approval: every admitted device still has to be approved by an existing member, and the emoji comparison is the intended human check. It is therefore Low rather than a direct unauthenticated-membership bug. Nevertheless, the server does not enforce the documented single-use boundary. A leaked invite can create multiple concurrent pending requests for the rest of its ten-minute life, increasing race/social-engineering exposure and weakening the containment expected after the legitimate recipient uses the invite.

**Fix direction.** Make invite consumption an atomic state machine. Reserve the invite to the first pending device at `/join` (or consume it immediately and validate that consumed state at approval), reject concurrent joiners, and make approval require the reservation to match the pending device. Decide whether joiner withdrawal releases or burns the reservation, and implement that state explicitly. If a pairing mismatch should burn the invite as the ADR says, add an authenticated burn/report path rather than relying on expiry.

---
### Low — Space access tokens intentionally remain in the browser address bar and history after navigation

**Confidence:** confirmed  
**Area:** rejoin/resume token theft surface

**Evidence.**

- Space share links place the token in `#k=` so it is not sent in the HTTP path: `src/lib/space/constants.ts:69-74`.
- The router reads the fragment but does not consume/strip it before rendering: `src/App.tsx:281-291`.
- In-place navigation actively writes the full token-bearing URL into browser history: `src/views/SpaceView.tsx:441-453`.
- This differs from the Hop link flow, which explicitly consumes the fragment with `history.replaceState`: `src/views/SingleScreenApp.tsx:273-279`; short room links are also removed after a join attempt: `src/views/SingleScreenApp.tsx:475-496`.

**Reproduction.**

1. Open or create a space in a browser.
2. Inspect the address bar/history entry: it remains `/space/<uuid>#k=<token>`.
3. On a shared machine, synced browser history, screenshot, or copied URL preserves a fully sufficient bearer token for the active space.

**Impact.** This is narrower than localStorage theft because an attacker who can inspect local browser state may already read stored credentials. It is still avoidable extra exposure through history sync, screenshots, accidental paste, and shoulder surfing.

**Fix direction.** Once credentials are saved locally, replace the URL with `/space/<uuid>` and keep the token only in the credential store. If refresh recovery depends on the fragment, use the stored credential as the primary source and strip the fragment after the first successful join.

---
### Low — Room connection ids are client-selected bearer-like socket identifiers

**Confidence:** plausible  
**Area:** room join/rejoin authorization

**Evidence.**

- The edge accepts the connection id directly from the `/ws` query string: `worker/src/index.ts:186-195`.
- The Room DO tags the socket with that caller-chosen id: `worker/src/room.ts:482-487`.
- Membership checks are only `p.cid === cid`: `worker/src/room.ts:546-549`. There is no server-side uniqueness check or proof beyond knowing the id.
- The production client does generate a fresh random UUID per socket (`src/lib/cloudflareSocket.ts:223-228`), which makes remote guessing impractical.

**Reproduction.**

1. Obtain a victim socket's `cid` through a URL-disclosure precondition such as a diagnostic bundle, proxy/log capture, or local browser inspection.
2. While the victim is seated, open `/ws?room=<same roomId>&cid=<copied cid>` without presenting the room secret in the handshake.
3. Because the DO tags the new socket with the same cid and `memberOf` checks only that value, member-only frames sent over the attacker socket can pass the connection check. The victim's cid is a random UUID and is not intentionally exposed to other room clients, so no direct remote exploitation path was traced; this is a defense-in-depth authorization weakness rather than a standalone remote exploit.

**Impact.** If a cid is disclosed together with the room id, the attacker can act through member-only socket paths without presenting the room secret on that connection. The precondition keeps this Low, but the authorization model unnecessarily makes a routing identifier security-sensitive.

**Fix direction.** Ignore client-supplied cids and mint them server-side, enforce one live socket per cid, and avoid putting even bearer-like connection identifiers in URLs. If client-selected cids are needed for recovery, bind them to the room secret during the first authenticated join.

---
## Positive observations and scoped non-findings
### Authorization areas that looked solid

- **Room secret checks:** link join compares the full secret in constant-time form at `worker/src/room.ts:1089-1100`; resume does the same at `worker/src/room.ts:1118-1123`; refresh-code requires the secret at `worker/src/room.ts:1222-1235`; agent push requires it at `worker/src/room.ts:1409-1421`. No missing room-secret check was found in those paths. The weaknesses are credential strength/replay and abuse economics, not absent comparisons.
- **Space bearer shape:** access and manage credentials are 192-bit random values (`worker/src/space.ts:129-131`); the manage key is stored only as a hash and creator-only close/delete checks are present (`worker/src/space.ts:1555-1562`, `worker/src/space.ts:1432-1445`). Wrong credentials and expired credentials are distinguished as designed (`worker/src/space.ts:509-535`).
- **Direct `/code-join` exposure:** the edge explicitly rejects externally supplied `/space/<id>/code-join` tails at `worker/src/index.ts:314-320` before dispatch. The DO handler itself trusts the edge (`worker/src/space.ts:1587-1597`), so this separation is fragile, but no concrete path normalization or encoding bypass was confirmed.
- **Lobby withdraw/update ownership:** withdraw and update resolve the caller's own connection/device through `entryForCid` before mutation (`worker/src/lobby.ts:267-307`), so a caller cannot directly withdraw another device merely by naming its public token.
- **Hop/circle join and withdraw:** join requires a live invite plus a signature with the joiner's submitted key (`worker/src/circle.ts:399-436`); pending joiners are not members (`worker/src/circle.ts:454-456`); withdrawal verifies against the stored pending record's key rather than caller-supplied key material (`worker/src/circle.ts:481-500`); ordinary member routes require membership plus ECDSA signature and nonce replay checks (`worker/src/circle.ts:1293-1337`). Invites are marked used on approval at `worker/src/circle.ts:532-536`, but that consumption is late rather than atomic — see the Low single-use finding above. No unauthenticated join withdrawal or direct member-approval bypass was found in the scoped code.
### Abuse controls that looked solid

- Circle bodies have an explicit edge content-length cap before DO dispatch, with the DO streaming reader remaining authoritative (`worker/src/index.ts:409-418`, `worker/src/limits.ts:61-63`).
- Room payloads and frame rates have explicit caps (`worker/src/room.ts:21-34`, `worker/src/room.ts:181-185`, `worker/src/room.ts:445-468`). The problem is what those permitted frames can write, not the absence of any cap.
- Space routes are member-authorized before dispatch (`worker/src/space.ts:334-352`); direct uploads validate the pending lease/uploader and stream through bounded readers (`worker/src/space.ts:1128-1167`, `worker/src/space.ts:1056-1124`).
- Circle storage accounting is transactional for individual writes (`worker/src/circle.ts:790-914`). That mechanical consistency is real, but it does not negate the Sybil quota bypass above because the owner identity itself is cheap to mint. Spaces do have per-object byte/item caps, but no comparable cross-space owner or account aggregate.
### Lifecycle behavior that looked solid

- **Logical expiry is authoritative before every authenticated REST route:** `fetch` calls `ensureAuthorized` before items, uploads, downloads, subscription, heartbeat, close, or info dispatch (`worker/src/space.ts:334-352`). A valid credential on an expired/closed space receives `410 {closed:true}` rather than access (`worker/src/space.ts:517-522`); invalid credentials receive 401 first, avoiding a simple existence oracle (`worker/src/space.ts:509-516`). Downloads independently re-check active state at `worker/src/space.ts:1375-1378`.
- **WebSocket join also checks active state and closes unauthorized sockets:** `worker/src/space.ts:592-606`. Expiry broadcasts closure and closes live sockets at `worker/src/space.ts:1611-1616`.
- **READY-only visibility is real:** direct uploads publish by moving `pending:` to `item:` only after the declared byte count and optional digest pass (`worker/src/space.ts:1108-1119`, `worker/src/space.ts:1176-1199`); multipart publishes only after server-recorded parts and final size match (`worker/src/space.ts:1257-1274`, `worker/src/space.ts:1301-1323`). Interrupted direct chunks are cleaned in the error path (`worker/src/space.ts:1117-1120`).
- **Deletes are ownership-checked and retry-aware:** ordinary members delete only their own items; the creator manage key can delete any item (`worker/src/space.ts:1432-1445`). R2 deletion failure preserves metadata for retry (`worker/src/space.ts:1448-1468`); DO chunk deletion and accounting reversal are transactional (`worker/src/space.ts:1470-1513`).
- **Expiry cleanup is broad and retryable:** `beginExpiry` removes the plaintext access token and code handoff immediately (`worker/src/space.ts:1600-1617`); the cleanup alarm aborts multipart sessions, deletes named and prefix-discovered R2 objects, deletes DO chunks, then calls `deleteAll()` (`worker/src/space.ts:1642-1649`, `worker/src/space.ts:1675-1766`). No stale-token read path after expiry was found.
- **Metadata exposure matches the bearer model:** item names, sizes, uploader labels, roster, and expiry are returned only after bearer authentication (`worker/src/space.ts:334-352`, `worker/src/space.ts:739-792`). A holder of the access token is intentionally allowed to see them. The concern is token strength/theft, not an unauthenticated metadata endpoint.
- **Caveat, not counted as a finding:** cleanup is retry-forever rather than hard-deadlined. If the backing service or binding is permanently broken, physical bytes can outlive logical expiry. I did not trace an attacker-controlled way to make cleanup fail permanently, so this is operational residual risk rather than a confirmed vulnerability.
### Token-handling behavior that looked solid

- Room and space secrets are transmitted over `wss`/HTTPS rather than custom plaintext transports; the room socket URL contains room id and cid, not the room secret (`src/lib/cloudflareSocket.ts:223-229`).
- In-memory reconnect state is cleared when the transport is explicitly stopped: `src/lib/cloudflareSocket.ts:589-596`.
- I did not find worker log statements that print full room secrets, space tokens, or manage keys. Room creation logs only a truncated room id (`worker/src/room.ts:1043-1045`); space creation likewise logs a truncated space id (`worker/src/space.ts:728-735`).
- Room share URLs use `/s/<short>` rather than placing the room secret in the client URL, and the client strips that path after a join attempt. The weakness is that the resolver discloses the secret for a low-entropy alias (covered above), not URL leakage in the normal share string.
- Space manage keys are stored server-side only as hashes (`worker/src/space.ts:686-697`), unlike the active access token needed for code joins.
## Coverage note

This was a targeted, static red-team review of the Cloudflare Worker backend and the client code needed to trace credentials. I followed the principal room, Temporary Space, lobby/presence, registry, circle/hop invite, rate-limit, lifecycle, and token persistence paths in `worker/src/room.ts`, `space.ts`, `lobby.ts`, `registry.ts`, `circle.ts`, `index.ts`, `limits.ts`, `totp.ts`, and the relevant client files under `src/lib/`, `src/views/`, and `src/components/`.

Not fully analyzed:

- I did not execute attacks against production, create load, scan live codes, or validate Cloudflare bill effects. Reproduction steps are code-traced exploit plans, not observed production incidents.
- I did not audit the WebRTC/encryption implementation, message ciphertext correctness, browser XSS/dependency surface, service-worker behavior, or client-side rendering security. Those affect token theft in practice but were outside the requested Worker-focused trace.
- Circle/hop authorization was reviewed mainly for invite, withdraw, membership authentication, replay, and storage-accounting bypasses. I did not perform a full cryptographic proof review of ECDH/ML-KEM wrapping, membership-log chaining, or client key generation.
- Metrics, Stats, push/VAPID, shard derivation, ratings, telemetry, and operational logging were only reviewed where they intersected the scoped authorization or abuse paths; they were not exhaustively audited as independent attack surfaces.
- I did not verify deployed environment variables, secrets, Cloudflare account-plan limits, R2 binding state in production, access logs, alert rules, or WAF/Bot Management configuration. The checked-in `worker/wrangler.toml` was treated as repository evidence, not proof of the live deployment.
- HTTP/request-smuggling, path-normalization, race-condition, and hibernation behavior were reviewed by inspection only. I did not fuzz the Worker or Durable Objects, and I did not exhaustively model every concurrent transaction interleaving.
- I did not assess privacy/compliance, traffic analysis, operator abuse beyond the documented threat model, or denial-of-service controls imposed outside this repository by Cloudflare.

The findings therefore should be read as a prioritized heatmap of the scoped backend trust and resource boundaries, not as a complete application-security audit or a proof that no other vulnerabilities exist.
