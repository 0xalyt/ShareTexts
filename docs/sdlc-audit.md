# SDLC audit — engineering judgment embedded in the environment

Grounded audit of this repository against the inverted pyramid of
constraints: (1) architecture/APIs, (2) static analysis/types/CI gates,
(3) agent rules and skills, (4) human review comments — strongest first.
Every claim cites the files it was read from. Audited 2026-12-15 against
main at the #192 merge.

## 1. Shape the codebase agents inherit

### Viral anti-patterns found

**`eslint-disable-next-line react-hooks` — 20 of the repo's 26 suppressions.**
Concentrated exactly in the god-files an agent reads most:
`src/lib/SessionContext.tsx` (2,159 lines), `src/views/SingleScreenApp.tsx`
(2,865), `src/views/ChatView.tsx` (2,310), `src/components/MessageCard.tsx`
(1,931). Every one suppresses `exhaustive-deps`. This is the highest-risk
suppression class that exists in a React codebase full of distributed-state
machines: stale closures over transfer/session state are precisely the bug
class that produced the sender-stuck-terminal defect (fixed in #182) and
the seat-identity resume mismatch. A new agent copying the pattern from the
file it is editing inherits invisible lie potential — the closure *looks*
right and compiles fine. Count: `grep -rc "exhaustive-deps" src/` = 20.

**God-file gravitational pull.** The five files above plus
`src/lib/webrtc.ts` (3,451 lines) and `src/lib/session/messageEngine.ts`
(2,928) are both the highest-churn and the highest-copy-probability surface
in the repo. `SingleScreenApp.tsx` alone: 171 touches in 60 days. Every
extracted module in `src/lib/session/` (deviceIdentity, cryptoCache,
persistence, membershipV2…) proves the escape direction works; what is
missing is a *ratchet* — nothing stops the god-files from re-absorbing the
next feature. Measured: no gate anywhere in `scripts/verify-*.mjs` (188 of
them) fails when a god-file grows.

**Locale lockstep editing as a discipline rather than a mechanism.**
`src/lib/messages/{en,ja,de,hi,fr,es,ar}.ts` each churned 131-137 times in
60 days — in perfect lockstep, because AGENTS.md requires copy in every
locale file. The parity is enforced (verify:claims), but the *authoring
pattern* is seven manual edits per key — a copy-paste ritual agents
perpetuate and occasionally botch (each locale file is a separate edit an
agent can forget, misplace, or diverge). Pyramid-level-1 fix exists: a
single source-of-truth key list with per-locale overrides and type-level
completeness (missing keys fall back to en at build time, so partial
translation is impossible to ship *incorrectly* and easy to ship
*incrementally*).

**`as any` count: 57.** Not yet viral, but unguarded — no ratchet prevents
growth, and several sit in the transfer machinery where type lies are
state-machine lies.

### What is already strong (do not regress)

- `scripts/verify-*.mjs`: 188 verification scripts. Browser gates reproduce
  real user flows byte-for-byte (verify-message-reliability,
  verify-device-recovery, the handoff contracts). This is genuinely rare
  and the reason the last month of deep work landed safely.
- The dead-code ratchet (`scripts/verify-deadcode.mjs` + baseline): exact
  no-growth with a sanctioned regeneration path. It caught real rot this
  week (the transferStore facade reshaping *shrank* the baseline 21 lines).
- Redact-at-capture logging (#188) with regression proof in CI.
- The budget ratchet in verify-bundle.mjs with mandatory written reasons —
  the documented 196→198→196 arc this month is exactly how a ratchet
  should carry history.

### Foundational cleanups a senior engineer would bank

1. Extract the remaining session/orchestration logic out of
   `SessionContext.tsx` into `src/lib/session/` modules behind a ratchet
   that fails when any god-file exceeds its current line count. The
   extraction pattern is proven; the missing piece is enforcement.
2. Replace the hooks-suppression pattern with correct dependencies or
   explicit ref-stabilization, file by file, then ban growth mechanically
   (ratchet gate: count must never exceed 20, shrink-only).
3. Locale source-of-truth with type-level completeness and en-fallback —
   turns seven manual edits into one, and the lockstep ritual disappears.

## 2. Hands and eyes — self-verification

**Verdict: this repo is unusually NOT a brain in a vat — with one missing
organ.** An unfamiliar agent can run the app (`npm run start` after build —
but note the isProd CSP trap: bare `node dist/server.cjs` serves a
misconfigured CSP, a real harness trap documented in session memory),
launch browser gates against isolated workers
(`scripts/sharetexts-local-e2e` skill, collision-aware lanes), and capture
byte-verified evidence. The repro harnesses
(`repro-device-recovery.mjs`, the 32s-outage audit) are the gold standard
for what evidence means here: not "tests passed" but "SHA-256 of the
payload before and after a 32-second network death, on video."

**The missing organ: a feature/entry-point map and one driving CLI.**
188 verify scripts is also a discovery problem — an agent facing a bug in
the resume flow must *know* that verify-device-recovery exists and that
verify-message-reliability covers outbox ordering. There is no
`scripts/MAP` or index connecting symptom → subsystem → gate. Cost of the
gap, measured this month: the device-recovery mock filter silently stopped
intercepting when the transferStore import path changed (#192) — caught by
a human-reading-agent, not by any map or index. A one-file map
(`docs/verification-map.md`: feature → entry point → gate script →
evidence artifact) plus a `npm run verify:feature <name>` dispatcher is a
day of work that compounds forever.

## 3. Formal/property-verification targets

**The transfer resume/outbox machinery is the textbook property-testing
candidate and currently has none** (no fast-check or equivalent anywhere
in package.json). The state space: outbox sequencing with count/bytes
caps, resume position negotiation, seat-identity rebinding on rejoin,
completion writeback ordering. Every defect found in the last month lives
in this space (seat-identity skip, sender-terminal-stuck, EOF-watchdog
recovery). Ordinary unit tests wrote the *examples we imagined*; the bugs
were in the interleavings we didn't. Concretely:
`src/lib/session/messageEngine.ts` outbox/inbox state machine +
`src/lib/webrtc.ts` resume-position logic, modeled as pure transitions over
operation sequences (enqueue, drop, reconnect, rejoin-new-seat, complete)
with invariants: no payload loss without terminal state, no sequence gaps
the receiver can't explain, completion exactly-once per transfer id.
fast-check against the real pure functions, no mocks — the transferStore
lazy facade (#192) now makes the pure/impure split cleaner than it has
ever been.

A visual statechart of the room lifecycle from the user's perspective
(creating → waiting → connected → transferring → interrupted → resumed →
terminal) would double as reviewable documentation; the states already
exist implicitly in the waiting-surface copy.

Explicitly skipped per the framework: CRUD-ish space operations, copy/locale
content (verify:claims covers it cheaper), presentational components.

## 4. Agent rules and skills audit

`AGENTS.md` (25 lines) is short and mostly mechanism-backed: the gate list
at its tail is real CI, the privacy wording rule is enforced by
verify:claims, the locale rule is partially mechanical. Risks observed:

- **The locale lockstep rule belongs at pyramid level 1** (see 1 above) —
  it is currently prose enforcing what a type system could guarantee.
- **"dot do heavy frontend related tasks"** — an owner-level session rule
  that does NOT live in AGENTS.md; it lives in session memory only. If it
  is truly standing, it should be written down where agents inherit it;
  if it is contextual, it should not bind every future session. Flagged
  for the owner's decision, not unilaterally written.
- `.claude/skills/` carries 31 skill directories — unaudited for rot in
  this pass; the tokeneconomizer skill itself warns about context cost,
  which is the right instinct. Ablation candidates: the skills that merely
  restate what gates already enforce (motion policy is enforced by
  verify-motion; copy rules by verify:claims). Proposed ablation test:
  run three representative UI-polish tasks with and without
  `motion-policy`-adjacent prose skills and diff gate-pass rates and edit
  quality; delete skills that show no measurable effect.

## 5. One small high-trust feedback loop

**The triage-to-evidence loop already half-exists — formalize it.** This
month's best work followed one shape: reproduce with bytes on video → root
cause → fix → re-run the exact reproduction green → merge with the harness
committed. What is missing is making that the *default path* rather than
the heroic one:

1. `docs/verification-map.md` (the missing organ from section 2) so any
   agent can go symptom → gate in one lookup.
2. A repro-template script (`scripts/new-repro.mjs <name>`) that scaffolds
   the byte-verified two-browser harness boilerplate — the difference
   between writing a repro and skipping it is usually the first 200 lines.
3. The meta-loop: every defect fixed with a repro gets its harness either
   wired into `verify:fast`/CI lanes or explicitly archived with a reason —
   the ratchet pattern already proven by the deadcode gate.

## Prioritized shortlist (leverage ÷ effort)

1. **God-file growth ratchet** (half a day): fail CI when webrtc.ts,
   messageEngine.ts, SingleScreenApp.tsx, SessionContext.tsx, ChatView.tsx
   exceed their current line counts. Zero refactor risk; converts the
   extraction direction from advice into physics. Shrink-only forever.
2. **docs/verification-map.md + verify:feature dispatcher** (a day): the
   missing organ. Highest compounding value per hour in this audit.
3. **Hooks-suppression ratchet at 20, shrink-only** (hours): same gate
   shape as #1, prevents the highest-risk suppression class from metastasizing
   while extraction work pays it down.
4. **Property-based testing of the outbox/resume state machine** (days,
   the deep one): fast-check against pure transitions extracted from
   messageEngine — the exact interleaving space where the last four
   production defects lived.
5. **Locale source-of-truth refactor** (days): eliminates the 7-file
   lockstep ritual mechanically; do after 1-3 have landed so the churn
   surface is stable.
