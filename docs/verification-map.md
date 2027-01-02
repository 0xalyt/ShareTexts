# Verification map — symptom → subsystem → gate → evidence

The missing organ identified in `docs/sdlc-audit.md` §2: 188 verify scripts
are useless if the agent facing a bug cannot find the one that covers it.
This is the index. When you fix a defect, the harness you reproduced it
with belongs in this map — wired into a gate lane, or explicitly archived
with a reason. When you change a subsystem, run its row's gates before you
claim done. Evidence means what each row says it means — not "tests passed."

Fast orientation: `verify:fast` (static + unit lane, ~minutes) → the
subsystem rows below (behavioral truth) → the full pre-push browser suite
(everything, serially, ~15 min). Browser gates need the built app served
(`npm run start` after `npm run build` — never bare `node dist/server.cjs`:
the CSP is production-pinned only through the npm script).

## Transfer engine — the heart

| Symptom / feature | Subsystem | Gate | Convincing evidence |
|---|---|---|---|
| Message lost, duplicated, or reordered | outbox/inbox in `src/lib/session/messageEngine.ts` | `node scripts/verify-message-reliability.mjs` | Grace-window, ordering, byte fidelity across reload; outbox caps refuse honestly; zero page errors |
| Transfer dies on network drop / sender stuck terminal | resume machinery `src/lib/webrtc.ts` + completion writeback | `/home/ubuntu/sharetexts-pr179/audit-long-no-retry.mjs` (external repro archive) + `verify-device-recovery.mjs` | 32s outage: both sides complete, SHA-256 exact, no stuck retry |
| Reload mid-transfer loses progress | `transferStore.ts` persistence | `scripts/repro-received-store.mjs`, `verify-device-recovery.mjs` | Resume position survives reload; bytes never restart at zero |
| Large file memory pressure | OPFS streaming `src/lib/webrtc.ts` (`OPFS_THRESHOLD` 64 MiB) | browser transfer gates in pre-push | Multi-hundred-MB transfer completes without tab memory growth |
| Resume skips/mismatches after rejoin | seat identity rebinding | device-recovery + the repro archive | Same device rejoining with a new seat still resumes its transfer |
| Three-device relay file stalls mid-receive | relay batch fragmentation `src/lib/relayBinary.ts` | `node scripts/verify-relay-protocol.mjs`, `BROWSER=firefox node scripts/verify-relay-files.mjs` | A batch larger than the Worker frame reassembles; both receivers verify all three files |

## Room lifecycle and pairing

| Symptom / feature | Subsystem | Gate | Convincing evidence |
|---|---|---|---|
| Room lost on chunk-load failure | stale-deploy recovery | handoff-contracts lanes in pre-push | Network drop never triggers reload; genuine stale chunk does |
| Pairing code wrong/rejected | TOTP `src/lib/totp-sha1.ts` | `verify-totp-parity.mjs` (in verify:fast) | Client/server parity vectors |
| Correcting or retrying a rejected code fails | ReceiveScreen, OtpInput, discovery client | `node scripts/verify-browser.mjs pairing-recovery`; `node --import tsx scripts/verify-discovery-pow.mjs` | Retained digits, middle-slot correction, real service challenge retry and room entry in Chromium, Firefox and WebKit |
| v2 membership proofs | `src/lib/session/membershipV2.ts` | `verify-membership-v2.mjs` (in verify:fast) | 23 interop assertions incl. tamper rejection |
| Draft lost when room dies | room-gone verdict flow | roomgone evidence harness (pre-push browser lanes) | Verdict toast + draft present in next room's composer |
| Reaction stays on the device that tapped it | reaction fan-out in `src/lib/session/messageEngine.ts` | `BROWSER=webkit URL=http://localhost:3311 npm run test:emoji` | The other device shows the same chip; a receiving link with no bound id still delivers |

## Spaces / Hop / Nearby

| Symptom / feature | Subsystem | Gate | Convincing evidence |
|---|---|---|---|
| Circle crypto wrong | `worker/src/circle.ts` + client circle | `verify-circle-crypto.mjs`, `verify-circle-worker.mjs` (verify:fast) | Round-trip vectors both sides |
| Nearby discovery leaks/misses | `src/lib/nearby.ts`, lobby shard | `verify-nearby-visibility.mjs`, `verify-lobby-shard.mjs` | Visibility rules; shard isolation |

## UI / layout / motion

| Symptom / feature | Subsystem | Gate | Convincing evidence |
|---|---|---|---|
| Layout breakage at width | sheet grammar, tiles | `npm run verify:layout` | Geometry assertions at 390/1024/1440 |
| Invisible-first-paint regression | MotionSurface degradation (#180) | no-flash lane in pre-push | Content visible before motion chunk arrives |
| Gesture malfunction | swipe/long-press `src/components/MessageCard.tsx` | gesture contracts lane (13 assertions, both motion modes) | Pixel-measured clearances |
| Copy/claims dishonesty | all locale files, guides | `verify:claims` | FAQ parity, forbidden phrases, privacy contract |

## Bundle / architecture hygiene

| Concern | Gate |
|---|---|
| Entry bundle growth | `verify:bundle` (budget ratchet, written-reason history) |
| Dead code growth | `verify:deadcode` (exact no-growth baseline) |
| God-file / suppression growth | `node scripts/verify-ratchets.mjs` (shrink-only ceilings) |
| Import layering | `verify:import-boundaries` |
| Eager entry graph | `verify-entry-graph` |

## When the map itself lies

A gate that passes while the product is broken is worse than no gate — it
teaches agents to trust green checkmarks over evidence. When you find such
a lie (example this month: the device-recovery mock filter silently
missing the facade import path, caught in #192), fix the gate in the same
commit as the change that exposed it, and say so in the commit message.
The map is maintained by the same rule: rows that rot get repaired or
deleted, never left as decoration.
