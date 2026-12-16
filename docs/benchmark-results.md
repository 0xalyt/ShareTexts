# Benchmark results — the measured core loop

Master Program §3 truth pipeline: every performance claim traces to a row
here. Methodology honesty first, numbers second, remainders always.

## Core-loop waits (Campaign 1 baseline)

Measured 2026-12-16, production build (`vite preview`), loopback, one run
of `node scripts/bench-core-loop.mjs`. Fast 3G profile = 1.5 Mbps down /
750 Kbps up / 560 ms RTT, mobile viewport.

| Measurement | Result | Finish line §1.2 | Verdict |
|---|---|---|---|
| cold-load → home actions visible (Fast 3G) | **3117 ms** | composer interactive < 1 s | violation: 3.1× before any interaction |
| tap-send → send surface interactive (Fast 3G) | **3955 ms** | (same finish line, cumulative) | violation: cold open to send-ready ≈ 7 s total |
| send-intent → first visible transfer feedback | **117 ms** | < 100 ms | violation by 17 ms — closest to the line |
| arrive → interactable (receiver, 8 MiB) | 2812 ms | — | dominated by transfer time; metric needs first-byte anchoring |

### What the numbers mean

- The **cold path** (3.1 s home + 4.0 s send surface under Fast 3G) is the
  biggest measured violation of "zero perceptible wait". The 4-second tap-send
  leg is the room-creation round trips compounding at 560 ms RTT — exactly the
  class of wait Campaign 1 exists to eliminate or fill. Loopback RTT here is
  emulated, so these are honest Fast-3G-class numbers, not lab flattery.
- The **send-intent leg at 117 ms** is nearest the finish line. Honesty note:
  the detector fires on the first visible transfer *feedback* surface (the
  pill/item appearing, possibly indeterminate), not necessarily determinate
  percent progress. The split is the next instrument refinement; either way
  the finish line is not yet met.
- **arrive → interactable** currently measures to download-actionable, i.e.
  after the full 8 MiB transfer. First-byte anchoring is required before this
  number means anything; treat it as unmeasured.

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
13.1 MB/s, relay 12.5 MB/s — relay fallback costs nearly nothing).

## OPFS streaming proof

520 MiB byte-verified sha256-exact, mid-flight backing-file witness —
`scripts/verify-opfs-large-transfer.mjs`, 4/4. iOS Safari leg honestly
unmeasured (needs physical device).
