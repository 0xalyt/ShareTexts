# Transfer speed — measured results

Measured: 2026-12-16T12:05:15.569Z — production build, 3 repeats per cell, medians reported.

| Path / payload | End-to-end (incl. pairing + assembly) | Steady-state throughput | Completed |
|---|---|---|---|
| Direct WebRTC — 1 MiB | 0 MB/s | — | 0/0 |
| Direct WebRTC — 48 MiB | 0 MB/s | — | 0/0 |
| Forced relay — 1 MiB | 1.1 MB/s | — | 3/3 |
| Forced relay — 48 MiB | 16.4 MB/s | 20.4 MB/s | 3/3 |

Methodology: see docs/transfer-speed-methodology.md.
