# Failure Ledger — append-only, mistakes are never deleted, only prevented

Rules (from `docs/MASTER-PROGRAM.md` §2): every mistake caught — by the agent, CI, review, or the owner — is ledgered **before the fixing PR merges**. A ledger entry without mechanical prevention is unfinished work. Every new gate is red-proven: break the code it guards, watch it fail, revert, record the proof.

| Date | What happened | Root-cause class | The mechanical prevention now in place | Evidence |
|---|---|---|---|---|
| 2026-02 | Ratchets first landed in an npm script CI never calls — decorative gates, caught in rebase review and rewired as first-class CI steps | decorative-verification | Gates must be first-class CI steps; this ledger + the red-proof law (Master Program §2.2) | PR #194 commit history |
| 2026-02 | Audit's any-type count wrong (57 vs real 62) — shell escaping ate characters in the counting pipeline | measurement-error | Counting reimplemented in pure JavaScript inside `scripts/verify-ratchets.mjs` so the shell cannot corrupt it | PR #194 commit history |
| 2026-02 | Device-recovery test mocked `transferStore` with end-anchored regex `/transferStore$/`; the new lazy import path silently stopped matching — the test would pass while testing nothing | harness-rot | Mock filter widened and interception verified; the red-proof law now requires every new gate/test to be proven red before merge | PR #192 review notes |

## Retrospective appendix

(Weekly or per-10-PRs: record pattern observations and the ONE process change decided. Empty — first retrospective pending.)

Pattern note seeded by the founding audit: all three opening entries are verification-shaped failures — verification that didn't verify. Until the pattern breaks, prefer investing in meta-verification over new feature work whenever the two compete for the same session.
