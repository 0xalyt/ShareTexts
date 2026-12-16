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

## Archaeology findings (2026-12-16 session, verified in source)

- `createSession(invitation, preview, preparedV2)` in src/lib/SessionContext.tsx:1267
  is the single room-creation entry. Flow: ensureSocketConnected → prepareV2Create
  (cloudflare transport only) → createRoomOnce retry loop (max 2, ack timeout 9s)
  → routeCreateAck → new PeerConnectionManager → connMachine.to('PAIRING').
- CRITICAL: a `preview` mode ALREADY EXISTS — `landingPreviewRef` /
  `setIsLandingPreview(preview)`: createSession can run in a preview mode where
  the room is created WITHOUT persisting stored session (line ~1228: stored
  session save is skipped when landingPreviewRef is set). The prediction
  architecture is partially built — investigate what preview mode is FOR today
  (probably the landing hero demo) and whether the send path can reuse the
  envelope: a pre-created preview room might be promotable to a real send room
  when the user picks files. That is potentially a much smaller change than
  building prediction from scratch.
- Callers: src/lib/RoomWorkspace.tsx:96 (void createSession().then — new room
  flow), SingleScreenApp.tsx references around lines 927/975/1209/1314 (creation
  latch — FileList parking until createSession finishes, overlay opens once
  room ready). CommandBar.tsx:85 also consumes createSession.
- The creation latch in SingleScreenApp ("FileList must park until createSession
  finishes") IS the dead zone the user feels — the predictive envelope converts
  that wait into already-done work.
- Retry safety note: generation counter (creationGeneration) invalidates stale
  creation attempts — prediction must integrate with this, not bypass it.

## Next implementation step

Read the preview-mode flow end to end (who calls createSession with
preview=true, what happens to that room when the user acts). Then decide:
(A) promote-and-continue: warm envelope created at send-intent, promoted at
file-pick; or (B) reuse landing preview room. Write the decision + measurements
here before cutting code.

## CRITICAL discovery: the prediction architecture already exists

src/lib/useLandingInvitation.ts already implements a predictive envelope:
- pre-creates invitation + v2prep + room registration in preview mode
  (createSession(invitation, !promote, prep))
- promote mechanism: register(true) / promoteLandingPreview converts the
  preview room into the real one when the user acts
- abandonSession cleanup when the user leaves without acting (line 43)
- desktop-gated: line 71 — `if (!desktop || current.current.promoted)` —
  mobile does NOT get the prediction today

So the remaining gap is NOT building prediction from scratch — it is:
1. verifying what the landing invitation actually warms today (which user
   action promotes it — handoff only, or send intent too?)
2. measuring whether the tap-send path actually benefits (the 1070ms post-pick
   dead zone — is room creation still serial inside it, or already predicted?)
3. closing the mobile gap (desktop-gated today)
4. whatever remains serial post-pick: the enrolment/key-exchange/webrtc legs

THE NEXT STEP IS MEASUREMENT, not code: bench-core-loop already measures
send-intent → determinate progress. Run it, dissect what portion of the
~1070ms is room-creation vs enrolment vs webrtc. THEN cut only what is
actually serial. Do not manufacture prediction for already-predicted legs.

## OPEN ISSUE: bench-core-loop reload phase fails reproducibly (2026-12-16)

Twice in a row: cold-load measures fine (3119ms home visible, tap-after-idle
66-99ms), then the reload-for-realistic-tap phase times out waiting for
home-send (30s). Branch is docs-only — the code under test is main. CI chromium
passes verify-founder on the same testid, so the product path is not simply
broken: suspect harness/environment interaction (service worker on second load?
Fast-3G throttle re-application? spawned-worker health?). INVESTIGATE FIRST
when work resumes: run bench with SW disabled / capture page console errors on
the reload. Until fixed, the post-pick dead-zone composition measurement is
blocked — alternatively dissect with a targeted probe script instead of the
full bench.

## Bench-failure leading hypothesis (cheap to test first)

The reload phase follows a completed tap into the send surface. If that tap
already persisted session state (pendingRoomId/stored session/landing-invitation
preview state), the reloaded app may boot into the stale-room rejoin offer or
preview-resume path where home-send is not visible — product working as
designed, harness measuring the wrong boot state. Test: reload in a FRESH
context vs same context; capture console + which testid IS visible on the
hung reload. Fix is then harness-side (fresh profile for the reload leg), not
product.

## Probe result (decisive): reload boots fine WITHOUT throttle

Reload probe on the production build: first load home-send visible, tap send,
reload → home-send VISIBLE again, no stale-room/rejoin trap, boots even with
the signaling worker entirely absent. So the bench's reload timeout is specific
to the bench's Fast-3G throttled environment — prime suspect: service worker
controlling the page on second load + network-first strategy hanging under
throttle. Next probe: same reload WITH CDP network throttling to reproduce,
then inspect the SW navigation strategy. NOTE: this may be a REAL product
issue (SW behavior on reload under slow networks affects real users on bad
connections) — treat as product investigation, not just harness rot.

## Bonus finding from the probe

After tap-send, the app immediately opens WebSocket room connections (BEFORE
file pick) — room creation may already start at tap-time, not file-pick. If so,
the predictive-envelope target shrinks further: the remaining post-pick serial
legs need direct measurement (targeted probe with timing instrumentation, not
the full bench).

## RESHAPING FINDINGS from the QA probe (2026-12-16, evidence: /tmp/qa-probe-results.txt)

1. ROOM CREATION IS ALREADY AT TAP-SEND, not file-pick: the send surface IS
   the pairing screen — live code "Valid for 1:27 · renews automatically",
   "Waiting for your other device…" — room created the moment the user taps
   Send. The predictive envelope for room creation ALREADY EXISTS in the send
   flow. THEREFORE the measured ~1070ms post-pick dead zone CANNOT be room
   creation — it must be peer-connection/webrtc/enrolment legs or pipeline
   warmup. The remaining prediction opportunity is NOT what the rauchg audit
   assumed. Re-scope: measure what the post-pick dead zone actually is before
   writing ANY envelope code — the original G5 premise is partially invalidated.

2. BENCH RELOAD FAILURE — CASE CLOSED, harness artifact confirmed: after
   tapping send once, a reload does NOT show home-send because the app
   legitimately resumes the live room session (session continuity — a feature,
   verified: probe reload-from-send-surface shows home-send absent, app in
   resumed state). The bench's reload leg measured a product state it didn't
   expect. Fix is harness-side: fresh context per measurement leg. Product
   behavior is CORRECT — arguably exactly the resilience the vision wants.

3. Mobile boot verified clean at 390px — no mobile boot defect.

## Revised envelope scope

- DONE already in product: room creation at send-intent; enrolment v2prep
  minted client-side eagerly; landing preview promotion on desktop.
- REMAINING candidates (measure first): (a) mobile parity for whatever
  desktop-only warming exists; (b) the post-pick pipeline legs — webrtc
  negotiation cannot be pre-done without a peer, but ICE/transport setup
  partial warming may be possible; (c) file-pick → first-chunk-read pipeline
  (OPFS/crypto worker warmup is predictable!). The crypto/OPFS worker warmup
  is the most promising honest prediction left: spawn + warm the workers at
  send-surface mount, not at pick.
