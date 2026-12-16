# Transfer speed — measured results

Measured: 2026-12-16T05:26:30.757Z — production build, 3 repeats per cell, medians reported.

| Path / payload | End-to-end (incl. pairing + assembly) | Steady-state throughput | Completed |
|---|---|---|---|
| Direct WebRTC — 1 MiB | 5.1 MB/s | — | 3/3 |
| Direct WebRTC — 48 MiB | 25.1 MB/s | 28.7 MB/s | 3/3 |
| Forced relay — 1 MiB | 1.1 MB/s | — | 3/3 |
| Forced relay — 48 MiB | 10.9 MB/s | 12.5 MB/s | 3/3 |

Methodology: see docs/transfer-speed-methodology.md.
