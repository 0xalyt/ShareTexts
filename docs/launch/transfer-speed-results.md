# Transfer speed — measured results

Measured: 2026-12-16T11:31:25.372Z — production build, 2 repeats per cell, medians reported.

| Path / payload | End-to-end (incl. pairing + assembly) | Steady-state throughput | Completed |
|---|---|---|---|
| Direct WebRTC — 1 MiB | 4.9 MB/s | — | 2/2 |
| Direct WebRTC — 48 MiB | 24.9 MB/s | 28.8 MB/s | 2/2 |
| Forced relay — 1 MiB | 1.1 MB/s | — | 2/2 |
| Forced relay — 48 MiB | 16.4 MB/s | 20.9 MB/s | 2/2 |

Methodology: see docs/transfer-speed-methodology.md.
