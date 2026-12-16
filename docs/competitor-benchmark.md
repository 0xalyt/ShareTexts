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
