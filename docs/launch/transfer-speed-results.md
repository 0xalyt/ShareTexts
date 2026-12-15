# Transfer speed — measured results

Measured: 2026-12-15T17:51:03.847Z — production build, 3 repeats per cell, medians reported.

| Path / payload | End-to-end (incl. pairing + assembly) | Steady-state throughput | Completed |
|---|---|---|---|
| Direct WebRTC — 1 MiB | 5.3 MB/s | — | 3/3 |
| Direct WebRTC — 48 MiB | 12.2 MB/s | 13.1 MB/s | 3/3 |
| Forced relay — 1 MiB | 1.1 MB/s | — | 3/3 |
| Forced relay — 48 MiB | 10.9 MB/s | 12.5 MB/s | 3/3 |

Methodology: see docs/transfer-speed-methodology.md.
