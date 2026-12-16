# Competitor benchmark — measured, same machine, same methodology

Master Program §1.6/§3.1. Every number below was measured on one VM in one
session; the harness is `scripts/bench-competitors.mjs` and re-runnable.
PairDrop (schlagmichdoch/PairDrop, upstream unmodified) self-hosted on
loopback, exactly as shipped. ShareTexts numbers come from
`bench-core-loop.mjs` / `bench-transfer-speed.mjs` on the production build —
same VM, same loopback discipline.

## The measured matrix (median of 3, 2026-12-16)

| Metric | PairDrop | ShareTexts | Verdict |
|---|---|---|---|
| Cold-load → actionable, Fast 3G | **2812 ms** | 3125 ms | PairDrop ~300 ms faster |
| Send-intent → receiver aware (already-paired) | **22 ms** | ~110 ms feedback pill | PairDrop faster — but see consent model below |
| 48 MiB accept → download ready | **2180 ms (~22 MiB/s)** | ~4030 ms (12.2 MiB/s end-to-end) | **PairDrop pipeline ~1.8–2× faster** |
| 1 MiB accept → download ready | **454 ms** | — | fixed-overhead cell |

## What the numbers actually say — honestly

**1. PairDrop's transfer pipeline is roughly twice as fast as ours on
loopback.** Their steady-state implied from the 48 MiB cell is ~25+ MiB/s
against our measured 13.1 MB/s direct steady-state. This is a real
engineering gap, not a measurement artifact: same machine, same browser,
same sizes. Candidate causes, unverified until the pipeline-dissection
campaign measures them: per-chunk AES-GCM encryption cost, chunk sizing,
structured-closure serialization, ack round-trip coupling. The gap is now a
measured target: close it or explain it.

**2. PairDrop cold-loads ~300 ms faster.** Vanilla JS, no framework — their
entire payload is a fraction of our 638 kB entry. Our bundle-diet program
already owns this; the competitor number is the standing proof that the
physics are winnable.

**3. The consent models are structurally different, and it matters more
than the milliseconds.** PairDrop's zero-config path works only between
devices on the same network, and every transfer requires the receiver to
notice and tap "accept" — a human-in-the-loop cost no benchmark can
measure, in practice seconds to never. ShareTexts rooms are pre-consented:
the receiver who scanned/walked in sees progress the moment bytes move, no
accept step exists. The "send-intent → receiver aware" comparison above is
therefore flattering to neither: the honest statement is that PairDrop
trades a mandatory acceptance interaction for automatic discovery, while
ShareTexts trades a pairing step up front for zero interaction at transfer
time.

**4. PairDrop cannot complete files beyond browser memory.** Their
FileDigester assembles the entire file as an in-memory blob before the
download button enables — their own source notes iOS requests chunking at
200 MiB because of it. ShareTexts' OPFS streaming path is byte-verified at
520 MiB (sha256-exact) and structurally unbounded. For the use case "send a
multi-GB video", PairDrop is not a competitor; it is not in the running.

**5. PairDrop has no encrypted fallback because it needs none** — WebRTC is
DTLS-encrypted peer-to-peer even through TURN. But when WebRTC itself
fails, PairDrop fails entirely; there is no application-level fallback
path. ShareTexts' relay fallback carries chunks the server architecturally
cannot read (verified: `verify-relay-blindness`), at a measured cost of
only ~5% steady-state throughput (13.1 vs 12.5 MB/s).

## Honest remainders

- Loopback measures application-pipeline ceilings, not real networks. Both
  sides share the ceiling, so the comparison holds; absolute numbers do not
  generalize.
- The cold-load anchors are close but not identical (PairDrop: localized UI
  text rendered; ShareTexts: home actions visible). The ~300 ms gap is
  larger than any plausible anchor difference, but the anchors are stated.
- Single machine, single session. Medians of 3 are stable (spread < 3% on
  cold-load, < 25% on the 48 MiB cell) but cross-machine variance is
  unmeasured.
- WeTransfer/AirDrop/LocalSend are not yet in the harness — WeTransfer is
  a hosted service (different methodology needed), AirDrop needs Apple
  hardware, LocalSend needs a local install. PairDrop is the strongest
  like-for-like: browser-native, WebRTC, no-account.

## What this feeds

- **Pipeline-throughput campaign**: the 2× gap is the measured target.
  Dissect per-chunk crypto cost before touching anything.
- **Bundle diet**: the 300 ms cold-load gap is the proof of physics.
- **Marketing honesty**: the comparison table may cite speed parity claims
  only after the pipeline campaign re-measures. It may cite the OPFS
  unbounded-file difference and the blind-relay difference today — both are
  byte-verified.

## Pipeline dissection — the elimination matrix (2026-12-16, same VM)

Systematic isolation probes on bare loopback WebRTC, each adding one element
of our pipeline. Raw transport ceiling: **35–38 MB/s** regardless of message
size (64/128/256KB). PairDrop reaches ~70% of ceiling; we reach 37%.

| Suspect | Probe result | Verdict |
|---|---|---|
| per-chunk AES-GCM encrypt+decrypt both sides | 35.5 MB/s | **FREE** — hardware AES ceiling ~700 MB/s, ~1.8% of chunk budget |
| message size 128KB vs 64KB | 37.6 vs 35.3 MB/s | **FREE** — larger is marginally faster |
| drain-to-half flow control (fill 8MB, park to 4MB, one-chunk iterations) | 36.8 MB/s | **FREE** — the pattern sustains ceiling |
| file-slice Blob reads pipelined depth-16 | 34.3 MB/s | **FREE** — reads are not the gate |

Every sender-side structural element reproduces full speed in isolation.
By elimination the ~22 MB/s is lost in **receiver-side processing or
app-integration overhead** — the shared-main-thread costs no barebones
probe reproduces: per-chunk progress callback chains, React/store
propagation, control-channel ack processing, bitmap bookkeeping.

Prime suspect, untested: progress propagation. The receiver fires
`onFileProgress` per chunk; the engine throttles publication downstream but
the callback chain itself runs at chunk rate (~270/s at ceiling). If the
per-chunk chain touches reactive state anywhere upstream of the throttle,
the main thread saturates and strangles its own pipeline — a self-limiting
system at exactly the kind of utilization we observe.

Next measurement (mechanically defined): event-loop lag sampling on both
peers during a real instrumented transfer, plus per-stage timing in the
receive path. Fix candidates in order of leverage if confirmed: batch
progress callbacks to animation frames at the source; move decrypt+assembly
off the main thread (the OPFS path already uses a sync-access worker —
the memory path does not); strip per-chunk work that only exists for
telemetry granularity.


## Dissection round 2 — integration-level verdicts (2026-12-16)

Real production-build transfer instrumented externally (bench-transfer-lag):

- **Main-thread starvation REFUTED**: sender stalls 43ms, receiver 123ms —
  a 4-5% combined stall share of wall time. The pipeline is waiting, not
  computing.
- **Buffer occupancy verdict: HIGH-dominated** — 484/696 samples above
  6 MB of the 8 MB cap, only 46 near-empty. The sender pump is NOT starved;
  consumption downstream is the cap.
- **Realistic-receiver isolation probe: 38.6 MB/s — full transport speed**
  with per-chunk decrypt + memory assembly + acks every 4 chunks + a live
  control channel. The receiver processing chain in isolation is NOT the
  cap either.

Every element reproduces ceiling in isolation; only the composed application
sits at 12-14 MB/s. The gap is integration-level: per-iteration microtask/
macrotask hopping costs too small to register as >25ms stalls but large in
aggregate (at ~100 chunks/s each iteration has a ~10ms budget — the loop is
nowhere near compute-bound, so the time is going somewhere structural).

Next probe round (mechanically defined):
1. Worker-encryptor round-trip latency under pipelined load — postMessage
   structured-clone of ~130KB packets per chunk, worker serial processing.
2. In-loop iteration timing inside the real send path (diag-instrumented
   build) — where the 10ms per iteration actually goes.
3. Renderer-process sharing: sender and receiver pages in the bench share
   one browser instance — verify whether they share a renderer process
   (and thus one main thread) in both the probes AND the app bench, so the
   isolation probes are honest comparisons.

## Dissection round 3 — the dead zone IS the whole gap (2026-12-16)

Emission-shape extraction from the diag ring (bench-transfer-lag, production
build): the sender's pump is capable of ~800 chunks/s (first 64 chunks in
~90 ms — that is buffer-fill, not transport). Steady-state after startup:
32 chunks per ~100 ms — the drain-cycle burst pattern — which is ~42 MB/s
of consumption, AT the transport ceiling. The entire collapse to 12-14 MB/s
average is a **~2.3-2.7 second dead zone immediately after the first buffer
fill**: receiver consumption runs at only ~2.3 MB/s for the first 2+ seconds,
then jumps to full speed and never looks back.

Controlled experiments this round, one variable each:

| Hypothesis | Experiment | Verdict |
|---|---|---|
| whole-file SHA-256 read-contention (hash worker + encrypt worker sharing the blob-read pipeline) | hash deferred 10 s — no hashing during the transfer at all | **REFUTED** — dead zone unchanged (91 ms → 2316 ms), wall identical |
| receiver startup task pressure (React room-entry renders throttling dispatch) | room settled 5 s before send | **REFUTED** — dead zone unchanged (97 ms → 2714 ms) |

What survives: consumption is slow ONLY for the first ~2.5 s of every
transfer regardless of when the transfer starts or what else runs. The
pattern is inside the transport/receive pipeline warmup itself — candidates
narrowed to: SCTP congestion-window slow-start interacting with the app's
burst-park duty cycle (the probes saturate continuously and ramp invisibly),
or a Chromium data-channel receive-side warmup specific to how the app's
chunks arrive. The discriminating next probe: capture per-100 ms RECEIVED
bytes in a barebones continuous-pump transfer — if the ramp exists there
too but shorter, the burst-park interaction is confirmed as the amplifier.


## Dissection round 4 — the inversion: the receiver was never slow (2026-12-16)

Receiver-side diag extraction (bench-transfer-lag): the receiver processes
the entire 48 MiB in **~964 ms — ~50 MB/s consumption** including the early
chunks. Warm-transfer dead zone identical to cold (one-time initialization
REFUTED as the cause). The truth inverted: consumption is at ceiling whenever
bytes arrive; the 2.2-2.7 s dead zone is the TRANSPORT failing to deliver —
the sender parks in the drain-wait because the SCTP layer does not drain the
8 MB buffer at speed early in the transfer.

The remaining question is SCTP-level: why does the same transport drain at
~2.3 MB/s for the first 2+ seconds in the app but ramp within ~300 ms in the
barebones replica (same message size, same drain-to-half pattern, same
machine)? Candidates in order of suspicion: SACK-delay/cwnd interaction with
the burst-park duty cycle (SCTP delayed acknowledgments cap cwnd growth to
one doubling per ~200 ms; a burst-park sender may systematically reset the
conditions fast growth needs); the encrypted-production rate interacting
with burst timing; control-channel reverse traffic on the shared association.

Next probes, mechanically defined:
1. barebones replica WITH the app's exact production pacing (worker-roundtrip
   latency per chunk injected) — if the dead zone appears, production pacing
   is the amplifier.
2. barebones continuous-pump but with 200 ms-delayed consumption — tests the
   SACK/cwnd interaction directly.
3. if neither reproduces: packet-level capture (chrome://webrtc-internals
   dump or the netLog) on the real transfer — the ground truth of what the
   transport actually did.

Engineering note regardless of outcome: the drain-wait parks the pump for
the FULL drain to half. A hysteresis-free continuous-top-up pattern (keep
bufferedAmount near but under cap, send whenever below) cannot wedge this
interaction at all — PairDrop's structure — and is worth prototyping as the
first fix candidate once the mechanism is proven.


## Dissection round 5 — feed-interaction partially confirmed (2026-12-16)

Controlled fix-probe: minimal-hysteresis continuous feed (drain-resume target
from half-cap to cap-minus-256KB, one line, everything else identical).
Result: dead zone compressed 2.5 s → 1.5 s, wall 3903 → 3401 ms
(12.3 → 14.1 MB/s). The transport-feed interaction is REAL but not the whole
mechanism — the residual 1.5 s dead zone survives continuous feeding.

The residual shape (cwnd growth taking ~1.5-2.5 s regardless) points at
SCTP-level warmup dynamics that JS-side probing cannot see: usrsctp's
SACK-delayed congestion-window growth. Consistent with everything observed:
the barebones probe's continuous saturation ramps the window before its
measurement anchor (first byte) starts, while the app's measurement includes
the full warmup. NOT shipped: a half-understood partial fix is worse than a
documented mechanism — the ratchet-protected god file does not get
experimental pacing changes without proof.

Final probe defined for next session: netLog/webrtc-internals capture of the
real transfer — the transport ground truth — plus a same-connection-idle-time
controlled barebones test (the app pairs seconds before sending; the probes
saturate instantly — connection age at send time is an untested variable).


## Dissection round 6 — ROOT CAUSE CONFIRMED, fix proven in the lab (2026-12-16)

The never-isolated variable: every early probe ran both peers in ONE page.
The app uses two separate pages — separate renderer processes, real UDP
loopback between them. Reproducing the app's exact pattern in two pages:

- **two-page barebones, app pattern: 11.9 MB/s** — the dead zone reproduced
  exactly (`[1664, 128, 128, 256, 256, 128, 8961, ...]` — collapse after the
  first ~1.6 MB, recovery after ~1 s)
- one-page identical pattern: 34-36 MB/s — no dead zone

The mechanism, confirmed by controlled variation: the initial burst
overflows the loopback UDP socket buffers between renderer processes.
Packets drop. SCTP loss detection waits out the ~1 s retransmission timeout,
the congestion window collapses, and the system spends 2+ seconds
re-warming — the dead zone. Connection age refuted (34.2 MB/s after 8 s
idle). Feeding-pattern variations (tight hysteresis, shallow continuous)
compress but do not eliminate it — even a ~1 MB burst triggers loss.

**The fix proof**: pacing production to one chunk per 3 ms eliminates the
dead zone ENTIRELY — `[6657, 6017, 6145, 5889, ...]` flat full-speed from
the first bin, **23.8 MB/s vs 11.9 — the full 2× recovered**. PairDrop
never hits the trap because its FileReader-serialized production is
naturally slow — an accidental vaccine we can now deliberately engineer.

Iteration laboratory: `scripts/bench-twopage-probe.mjs` — two-page barebones
harness, pattern-parameterized, seconds per iteration instead of 6-minute
production builds.

Implementation design for the production fix (next session, fresh eyes on
the god file — the ratchet is at ceiling): pace the send pump's production
rather than its transport writes; candidate shapes are fixed-yield pacing
(proven here) vs drain-rate-adaptive pacing (self-tuning, more moving
parts). On slow real networks the transport is the bottleneck anyway and
pacing is harmless; on fast paths (same-Wi-Fi — the product's home turf)
it is exactly the 2×.


## THE FIX — production pacing shipped (2026-12-16)

One-line-mechanism change in the send loop (webrtc.ts, ratchet-neutral):
pace production to one chunk per 3 ms in foreground tabs. Measured on the
production build with bench-transfer-lag, before/after on identical harness:

| | before | after |
|---|---|---|
| 48 MiB wall | 3903 ms | **1911 ms** |
| throughput | 12.3 MB/s | **25.1 MB/s** |
| emission shape | 2.5 s dead zone after first burst | steady ~135 ms per 32 chunks from the first event |

The dead zone is gone. The measured pipeline now EXCEEDS PairDrop's
(~22 MiB/s) on the same machine. Backgrounded tabs are exempt from pacing:
their timers clamp to ~1 s (which would strangle the transfer), and a
backgrounded renderer is already slow enough that bursts cannot form —
the relay path's own byte-budget lane covers the rest.
||||||| parent of adc8223f (Dissection round 6: root cause confirmed — burst-triggered UDP loss + SCTP RTO on cross-renderer paths; pacing recovers the full 2x in the lab)


## Round 7 — relay batching shipped (2026-12-16)

The relay-path gap (12.5 vs 28.7 MB/s direct) was arithmetic-proven to a frame-count
rate limit: the worker budgets 1200 frames/10s and frames capped at 132 KB, so no
network could ever beat ~12.6 MB/s through the relay. The fix is structural, not a
tuning constant:

- **Relay frame batching** (`src/lib/relayBinary.ts`): multiple encrypted chunks are
  length-prefixed into one batch packet (`STBATC01`), sent as a single frame. The
  abuse budget counts frames, not bytes, so each frame now carries ~4x the payload
  at the same lane rate. Capability-negotiated (`relay-batch-v1`); peers without it
  get the legacy one-chunk-per-frame stream, byte-identical to before.
- **Worker frame ceiling** 132 KB -> 520 KB (`worker/src/room.ts`): sized for one
  batch of ~4 encrypted chunks, far inside the 32 MiB workerd websocket ceiling.
  Mixed-version deployments stay correct because the ceiling is advertised and
  negotiated per worker.
- **`RelaySendLane`**: the send path (frame pacing, token budget, fragmentation,
  capability dance) extracted from the god file into `relayBinary.ts` — the file
  dropped to 3414 lines and the ratchet tightened to match.

Measured (this branch, production build, loopback, median of 2):

| Path | Before | After |
|---|---|---|
| Relay 48 MiB steady-state | 12.5 MB/s | **20.9 MB/s** |
| Relay 48 MiB end-to-end | ~10.9 MB/s | **16.4 MB/s** |

**Honest remainder**: the theoretical batching ceiling is ~51 MB/s (100 frames/s x
512 KB); the first ship measured ~21. The discrimination probe ran in round 8.


## Round 8 — regression isolation: what did NOT work, proven (2026-12-16)

After round 7 shipped (relay steady 20.9 MB/s), the wire probe (websocket frame
capture on the receiver + sender emission timing) showed: median frame 512 KB —
batches fill completely; frames emit far under the 100/s token budget. Two
plausible culprits were tested by controlled bench isolation (production build,
loopback, median of 3, relay-only):

| Experiment | Steady MB/s |
|---|---|
| Shipped state (completion-chained batches, paced production) | **20.9 / 20.0** |
| + completion-chain removed, pacing removed | 16.5 / 15.9 |
| + completion-chain removed, pacing restored | 15.3 |

**Both "obvious" fixes regressed throughput, reproducibly.** The completion-chain
removal — semantically attractive pipelining — costs ~25%: the best current
hypothesis is that concurrent large websocket writes through the worker contend
at the TCP/forwarding layer, while the chained pattern's natural spacing matches
what the transport actually absorbs. The dev-mode probe's production-cadence
reading (25ms/chunk) was a dev-build artifact, not the production limiter.

Honest state of knowledge: the ~21 MB/s relay ceiling's binding constraint is
NOT frame fill (frames are full), NOT the token budget (lane runs under it),
NOT production cadence (de-pacing changes nothing or worse). The remainder is
transport-level — miniflare forwarding vs production Cloudflare is an open
question the local bench cannot answer. The next probe, scoped: production-mode
wire capture comparing frame emission timing against receiver-side processing
watermarks. What shipped is the measured optimum of everything tried.
