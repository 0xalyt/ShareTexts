# Predictive room envelope — implementation plan (rauchg G5)

## The measured problem

Post-pick dead zone (send-intent → determinate progress): was 1475ms, halved to
~1070ms by the ack-cadence fix. The remainder is enrolment + key exchange +
WebRTC negotiation — all of which currently start AFTER the user picks files.
None of them depend on the files. That is the definition of wasted serial time.

## The play (rauchg principle 7 — predict behavior)

Start room creation + enrolment + key exchange the moment the send screen opens
(or even on landing intent signals — hover/focus/touchstart on the Send button,
with care for wasted rooms). By file-pick time the envelope is warm; the post-pick
pipeline becomes pure transfer. Target: post-pick dead zone ~1070ms → <300ms.

## Measured baseline required first

bench-core-loop on the production build, current main: exact post-pick dead zone
breakdown. The bench exists — run it, record in docs/benchmark-results.md,
implement, re-measure same instrument. No claims without the before/after pair.

## Implementation archaeology needed (do not guess)

1. Find where room creation is triggered today: trace from the send action in
   the composer/pick handler through src/lib/cloudflareSocket.ts createRoom
   (line 521) — who calls it and when.
2. Enrolment/key exchange: Circuit Phase A/B machinery — roomEnrolmentV2,
   contentKeyBrokerage — when do they run relative to room creation?
3. WebRTC negotiation: starts when a peer joins — can the sender's side
   pre-warm anything? (ICE gathering is per-peer, mostly not — be honest about
   what is NOT predictable.)

## Edge cases that must stay correct

- User opens send screen but never picks: idle envelope. Rooms already expire
  (5h TTL) — but a predictive flood of empty rooms is server cost; consider a
  shorter idle-envelope sweep or creation-on-first-intent rather than on-mount.
- User picks instantly (power user repeat flow): envelope creation must be
  non-blocking — the pick path cannot wait for it, only benefit when ready.
- Cancellation semantics: leaving the send screen without sending must not
  leak enrolment state or ghost presence.
- Rate limiting: room creation is a server operation — prediction must not
  multiply creation calls (exactly-once per send-screen session).

## Constraints

- God-file ratchet: any growth needs extraction payment. The envelope logic
  belongs in a lib module, not the god file.
- Entry chunk budget 196.9/197 — razor tight: zero static glue cost.
- First-paint contract: no layout change whatsoever — this is invisible
  prediction, purely temporal.
