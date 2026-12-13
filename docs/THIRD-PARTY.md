# Third-party decisions — every skill, package and MCP reviewed

Master rule (playbook rule 4): check the source, pin the version, read what
it can access, run without production secrets, review the diff, log the
decision here.

| what | version | source / publisher | access it gets | decision |
|---|---|---|---|---|
| `@noble/post-quantum` | 0.7.1 (exact pin) | github.com/paulmillr/noble-post-quantum — Paul Miller, the maintainer of the noble cryptography family used across the industry; ML-KEM implementation audited (Cure53, 2024) per the project README | none beyond math: pure implementation of FIPS 203/204/205, no network, no storage, no environment access. Lazy-loaded only inside pairing paths, never in the entry chunk. | accepted 2026-12-06 — the hybrid wrap depends on it; alternatives evaluated: none maintained at the same audit standard in pure JS. |
| `fflate` | 0.8.4 (exact pin) | github.com/101arrowz/fflate — MIT-licensed zip/deflate implementation by 101arrowz; widely used, dependency-free | none beyond local byte compression: no network, storage, workers it controls, or environment access in the folder path. Loaded only after the person confirms archive generation, so it stays out of the entry chunk. | accepted 2026-12-07 — needed for standards-compliant streaming ZIP output; alternatives evaluated: hand-writing ZIP (rejected as unsafe duplication), JSZip (larger and buffer-oriented rather than the streaming API this feature needs). |
