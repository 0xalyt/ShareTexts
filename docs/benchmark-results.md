# Benchmark results — the measured core loop

Master Program §3 truth pipeline: every performance claim traces to a row
here. Methodology honesty first, numbers second, remainders always.

## Core-loop waits (Campaign 1 baseline)

Measured 2026-12-16, production build (`vite preview`), loopback, one run
of `node scripts/bench-core-loop.mjs`. Fast 3G profile = 1.5 Mbps down /
750 Kbps up / 560 ms RTT, mobile viewport.

| Measurement | Result | Finish line §1.2 | Verdict |
|---|---|---|---|
| cold-load → home actions visible (Fast 3G) | **3133 ms** | composer interactive < 1 s | violation: 3.1× before any interaction |
| tap-send → send surface interactive (Fast 3G) | **3959 ms** | (same finish line, cumulative) | violation: cold open to send-ready ≈ 7 s total |
| send-intent → first visible transfer feedback | **109–123 ms** | < 100 ms | violation by ~20 ms, stable |
| send-intent → first determinate progress | **1070 ms** (was 1475–2026 before the ack-cadence fix) | < 100 ms | improved ~35–50%; remainder is pipe-fill physics + intentional render deferral |
| receiver first-byte → download interactable (64 MiB) | ~2.8 s | — | first-byte anchored; dominated by transfer time |

### Dead-zone decomposition (measured 2026-12-16, diag-ring timeline)

The send path is NOT one blob — the diag-instrumented timeline shows:

- bytes leave fast: first 64 chunks (8 MiB) handed to the data channel in
  ~200 ms; the pill feedback surface appears at ~110 ms. Neither is the problem.
- **the first ack was the gate**: OPFS-path acks were cadenced at every 32
  chunks (4 MiB) while memory-path acks ran every 4. The sender's progress
  moves only on ack confirmations BY DESIGN (confirmed progress is honest
  progress), so nothing determinate could render before 4 MiB had crossed.
  On a real 1 MB/s network that meant 4+ seconds of silence; on loopback
  ~1.4–2 s. Fixed: ack cadence unified at 4 chunks; durability checkpointing
  stays at 32 (feedback cadence and durability cadence are independent
  decisions — the design already heals ack/persist divergence).
- remainder after the fix: the send window refills at wire speed (pipe-fill
  physics, not a bug) and progress rendering is deliberately
  `startTransition`-deprioritized so the UI never starves the transfer
  itself. Squeezing further means fighting intentional scheduling —
  diminishing returns, honestly out of scope.


Stability note: cold-load measured 3117/3126/3133 ms and tap-send
3955/3461/3959 ms across three independent production runs — the cold-path
numbers are stable within noise, single-run citable internally. External
citation still waits for median-of-N automation.

### What the numbers mean

- The **cold path** (3.1 s home + 4.0 s send surface under Fast 3G) is the
  biggest measured violation of "zero perceptible wait". The 4-second tap-send
  leg is the room-creation round trips compounding at 560 ms RTT — exactly the
  class of wait Campaign 1 exists to eliminate or fill. Loopback RTT here is
  emulated, so these are honest Fast-3G-class numbers, not lab flattery.
- The **send path splits in two** (measured on the unthrottled paired leg, so
  this is pure application-pipeline latency, not network): the feedback surface at 117 ms, but *determinate* progress — an actual percent moving —
  at 1475 ms. The 1.35 s gap between them is pre-transfer setup: enrolment,
  key exchange, WebRTC negotiation, first-chunk encryption. That dead zone is
  where a user decides the app is broken. **It is the single largest measured
  zero-wait violation inside the send path and Campaign 1's primary target.**
- **receiver first-byte → interactable** at 1796 ms for 8 MiB is consistent
  with the measured transfer speeds; the meaningful receiver-side finish-line
  question (how fast the receiver surface acknowledges work) is subsumed in
  the sender-side split above.

### Tap-send decomposition (measured 2026-12-16, network-probe harness)

The 3.9 s tap-send leg is NOT the room path. Isolation experiment: the same
tap after network idle renders the send surface in **70–87 ms** — under the
100 ms finish line. The first-tap cost is bandwidth contention: the app's
own post-boot chunk cascade (motionFeatures, NearbyDevices, LandingBelowFold
— 200 kB+) is still downloading when an impatient user taps, and the send
surface's chunks queue behind them on a 1.5 Mbps pipe. The roundtrip floor
(websocket upgrade + create_room ≈ 2 × RTT ≈ 1.1 s at Fast-3G latency)
governs when the pairing CODE appears, but the creating-state surface is
designed to render instantly — and does, once the bytes are not strangled.

Implication, honestly: cold first-visit cost is bundle physics (638 kB
entry + cascade). The structural lever is the bundle-diet/extraction
program already in flight, not point fixes. Below-fold deferral is a real
but small win (~150 ms of contention). Repeat-visit behavior (service
worker warm) is unmeasured — the harness's SW-enabled context failed to
reach home in isolation; noted as a measurement limitation, not a product
verdict either way.

### Honest remainders

- Single run, loopback, one machine. Median-of-N across repeats is the next
  step; do not cite single-run numbers externally.
- Dev-bundle distortion does not apply here (production build), unlike the
  first instrument smoke run.
- The finish-line comparison for cold-load uses the strict reading
  (composer interactive in the room). Under any reading, 3+ seconds to the
  first actionable home is itself a violation of the vision sentence.

## Transfer speed matrix

See `docs/transfer-speed-methodology.md` and `docs/launch/transfer-speed-results.md`
for the 12/12-run direct/relay × small/large matrix (direct large steady-state
28.7 MB/s steady / 25.1 MB/s end-to-end after the pacing fix (PR #208), relay 12.5 MB/s unchanged — relay fallback cost is now the honest gap to close).

## OPFS streaming proof

520 MiB byte-verified sha256-exact, mid-flight backing-file witness —
`scripts/verify-opfs-large-transfer.mjs`, 4/4. iOS Safari leg honestly
unmeasured (needs physical device).
