# Transfer speed methodology

How ShareTexts measures the transfer-speed numbers it publishes. This document exists so the numbers survive hostile scrutiny: everything here is reproducible with one command.

## The command

```
node scripts/bench-transfer-speed.mjs
```

Results land in `audit/transfer-speed.json` (raw) and `audit/transfer-speed-results.md` (table). `BENCH_REPEATS=5` increases repetition count (default 3).

## What is measured

Real browser-to-browser transfers of the **production build** — the exact JavaScript users run — between two real Chromium instances paired through the real signalling path, exercised end-to-end: pair, pick file, send, assemble, download-ready.

The matrix:

| Axis | Values | Why |
|---|---|---|
| Transport | Direct WebRTC / forced relay | The relay is the availability promise; the direct path is the common case. Both are measured because both are real. |
| Payload | 1 MiB / 48 MiB | Small files are dominated by handshake and pipeline fill; large files reach steady state. One number cannot honestly describe both. |
| Repetition | 3+ runs per cell, median reported | Single runs lie. Medians resist the outliers that means amplify. |

Two rates per cell:

- **End-to-end**: send-click to download-ready, including pairing consent and receive assembly. This is what a user experiences.
- **Steady-state**: sustained throughput after the pipeline-fill warm-up interval, derived from the sender's own `transfer.sent` diagnostic samples. Small payloads never reach steady state — the cell reports end-to-end only, which is the honest number for them.

## What this measurement is — and is not

The benchmark runs both browsers on one machine over loopback. This is deliberate and is stated wherever the numbers are cited:

- **It isolates the application pipeline** — encryption, chunking, framing, IndexedDB assembly — from network variance. The numbers answer: "how fast can ShareTexts itself move bytes?"
- **It is an upper bound.** On same-Wi-Fi, the network rarely limits below these numbers; across the internet, the network usually does. Marketing copy must never present these as typical real-world speeds — they are the application's own ceiling, and the citation must say so.
- The forced-relay cell uses the production Cloudflare Worker code running locally in Miniflare — the same Durable Object logic, without the internet round-trip.

## Why not measure "real network" numbers in CI

Real-network numbers depend on the measurer's network, not on the software. They belong in field reports from real devices, collected over time — not in a reproducibility artifact. When such field numbers exist they are reported separately and labelled as field measurements with device, network, and date.

## Prior art inside the repo

`verify-relay-throughput` (a CI gate) enforces the relay floor of 4 MB/s steady-state so regressions cannot silently ship. This bench is the measurement instrument; the gate is the regression alarm. They share the warm-up-aware steady-state method so their numbers are comparable.
