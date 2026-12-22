# Failure Ledger — append-only, mistakes are never deleted, only prevented

Rules (from `docs/MASTER-PROGRAM.md` §2): every mistake caught — by the agent, CI, review, or the owner — is ledgered **before the fixing PR merges**. A ledger entry without mechanical prevention is unfinished work. Every new gate is red-proven: break the code it guards, watch it fail, revert, record the proof.

| Date | What happened | Root-cause class | The mechanical prevention now in place | Evidence |
|---|---|---|---|---|
| 2026-02 | Ratchets first landed in an npm script CI never calls — decorative gates, caught in rebase review and rewired as first-class CI steps | decorative-verification | Gates must be first-class CI steps; this ledger + the red-proof law (Master Program §2.2) | PR #194 commit history |
| 2026-02 | Audit's any-type count wrong (57 vs real 62) — shell escaping ate characters in the counting pipeline | measurement-error | Counting reimplemented in pure JavaScript inside `scripts/verify-ratchets.mjs` so the shell cannot corrupt it | PR #194 commit history |
| 2026-02 | Device-recovery test mocked `transferStore` with end-anchored regex `/transferStore$/`; the new lazy import path silently stopped matching — the test would pass while testing nothing | harness-rot | Mock filter widened and interception verified; the red-proof law now requires every new gate/test to be proven red before merge | PR #192 review notes |

| 2026-12-16 | Founder-test harness clicked the disclosure toggle repeatedly in a loop: the toggle's own label mentions every capability, so the scan matched it again after expansion — the harness measured its own dumbness, not the product | measurement-error | The stranger model excludes already-clicked elements (a stranger never clicks the same thing twice expecting different results) and sorts candidates by label specificity | PR founder-test commit history |
| 2026-12-16 | Founder-test harness kept all 16 browser contexts open until the end; every page advertises nearby presence, so later stranger drives saw phantom devices covering the canonical cold home — measurements varied run to run | measurement-error | Contexts close immediately after each capability drive with a settle gap; the harness is now reproducible run-to-run | PR founder-test commit history |
| 2026-12-16 | First founder-test arrival checks used loose text matching ("scan", "Saved items") that matched home-page content itself — capabilities reported reached-in-0-taps that were never opened | harness-rot | Arrival verification restricted to structural surface testids; the red-proof law applied to the gate itself (sabotaged the spaces row, watched REGRESSION fire on both viewports, reverted) | red-proof in this PR's description |

| 2026-12-16 | assumption-unverified | bridge doctor: assumed PowerShell serializes NetworkCategory enum as string; live Windows run returned numeric 0 and the public-profile check — the exact failure the doctor exists to catch — silently passed | compare both string and numeric enum forms; validate any detection check against at least one live machine of the target platform before shipping the detector (the detector was itself validated by its first real run) |

| 2026-02 | `verify-ratchets.mjs` walked files via `new URL(...).pathname` — on Windows this is `/C:/...` and `readdirSync` throws ENOENT, so the suppression/any-type counts NEVER RAN locally. Gates were real in Linux CI but unverifiable on the owner's machine; "counts in pure JS so it cannot lie" was unproven where it mattered | decorative-verification (environment-dependent) | `fileURLToPath` everywhere in the script; red-proof executed (cap=5 → 322 FAILs, restored green); counts reproduce exactly (20/20, 62/62) | scripts/verify-ratchets.mjs on main |
| 2026-02 | Ratchet ceilings shipped with headroom (webrtc 3451 vs actual 3448, SingleScreenApp 2865 vs 2855) and were never tightened; ceilings keyed by exact filename — renaming a file or growing a NEW god-file (SpaceView already 1,541 lines, unlisted) escaped the net entirely | architecture-drift | Ceilings tightened to actuals same-commit; SpaceView added; GLOBAL_FILE_CAP covers every src file regardless of name; gate red-proven per §2.2 | scripts/verify-ratchets.mjs on main |

## Retrospective appendix

(Weekly or per-10-PRs: record pattern observations and the ONE process change decided. Empty — first retrospective pending.)

Pattern note seeded by the founding audit: all three opening entries are verification-shaped failures — verification that didn't verify. Until the pattern breaks, prefer investing in meta-verification over new feature work whenever the two compete for the same session.

## 2026-12-16 — environment-assumption: browser-only globals in shared modules

- **What happened**: the pacing fix used `document.visibilityState` unguarded in webrtc.ts; the Node-harness gates (verify-relay-protocol) extract webrtc.js into Node where `document` is undefined — every transfer crashed with TypeError.
- **Class**: assumption-unverified.
- **Caught by**: CI chromium lane before merge — the gate doing exactly its job.
- **Prevention (mechanical)**: pace-unless-hidden semantics with `typeof document === 'undefined'` guard; rule of thumb — any browser global in src/lib transport modules needs the typeof guard, because the verification harnesses run them in Node.

## 2026-12-16 — harness-rot: timing-sensitive scroll gate sized for the slow pipeline

- **What happened**: verify-composer's "Show file reveals an older row during a tall outgoing batch" raced transfer completion — the 32 MiB fixture transferred in ~2.7s before pacing and ~1.3s after, inside the test's own interaction window. Even pre-pacing it was marginal (0.84s at transport ceiling).
- **Class**: harness-rot (latent, exposed by the pacing improvement).
- **Caught by**: CI chromium lane; local reproduction passed — confirming the fragility is a race, not deterministic.
- **Prevention (mechanical)**: fixture sized to stay in progress through the interaction window at the measured pipeline speed (96 MiB); rule — any test that interacts with in-progress transfer state must size fixtures against the CEILING speed, not the current speed.

## wrong-number merge + branch-delete recurrence (2026-12-16)

Merged dependabot's #213 believing it was my rauchg-audit PR (the real one was #218), then deleted my own branch in cleanup — auto-closing #218 unmerged. Two mechanical failures compounding: (1) PR number assumed from sequence instead of captured from the git_create_pr return — dependabot had opened 5 PRs in between, shifting every number; (2) the merge-confirm-delete rule from the #208 incident was violated again — branch deleted before confirming the PR state. **Prevention, mechanical: capture the PR number from the create tool's output into the working notes before anything else; never type a PR number from memory. Before any branch deletion, confirm the PR that branch belongs to is MERGED by viewing it — not by inference. When both rules conflict with haste, haste loses.**

## 2026-12-16 — protocol constants hardcoded in test assertions (recurrence class)

**What happened**: raising the worker relay frame cap (132KB→520KB, the batching PR) turned CI red in three separate suites — verify-worker ("exact binary frame budget", "cap boundary"), verify-relay-files ("relay frame exceeds cap"). Each failure was a test encoding the OLD constant, not a product regression — but each cost a full CI cycle to discover serially: fix one suite, push, wait 17 minutes, discover the next.

**Mechanical prevention**: protocol constants that tests assert against must be imported or derived from the same source of truth as the product (worker/src/room.ts exports RELAY_BIN_MAX), never hardcoded literals in N suites. Where the harness can't import the worker module directly, the assertion should reference the advertised capability value (what the worker actually negotiates) rather than a literal. When intentionally changing a wire-protocol constant, grep for the old value across scripts/ BEFORE the first push — one command, catches every encoding in one pass: `grep -rn "132 \* 1024\|135168\|128 \* 1024 + 48" scripts/`.
**Rule going forward**: any PR that changes a protocol constant includes the grep evidence in its description showing zero remaining hardcoded encodings (or justification for each intentional one, like verify-relay-protocol's negotiation-fixture values which deliberately test the client against DIFFERENT advertised caps).

## verify-deadcode baseline coupling — new verify scripts trip the shrink ratchet (2026-12-16)

**Mistake**: adding `scripts/verify-axe.mjs` without regenerating the deadcode
baseline — CI red with "baseline shrinks when dead code is fixed — 1 stale
entry". The knip scan treats script files as surface area; the baseline must
be regenerated in the same PR that adds or removes any `scripts/*.mjs`.
**Mechanical prevention**: rule — any PR touching files under `scripts/` runs
`node scripts/verify-deadcode.mjs` locally BEFORE pushing; if it fails with a
stale-entry message, regenerate with `--write-baseline` in the same commit
series. Same class as the protocol-constant/test-coupling entry: grep-or-run
before first push.

## CSP environment parity — addScriptTag passes on dev vite, fails on production CSP (2026-12-16)

**Mistake**: `verify-axe` injected axe-core with `page.addScriptTag({ content })`
— inline `<script>` execution. Local vite dev serves no CSP so the gate passed
5/5 locally; CI serves the built app through `scripts/dist-server.mjs` which
mirrors the production CSP (`script-src 'self' + hashes`), so the injection
was blocked and CI went red. Fix: inject via `page.evaluate(AXE)` — CDP-driven
evaluation is CSP-exempt by spec.
**Mechanical prevention**: rule — any new browser-gate script must be verified
against the PRODUCTION server (`PORT=33xx npm run start` on a built dist), not
only vite dev, before pushing. Browser-gate authors: never use addScriptTag
with inline content; evaluate-inject instead.

## God-file ratchet surprise — additions to racheted files must budget the extraction upfront (2026-12-16)

**Mistake**: the paste-rescue feature added ~34 lines to `ChatView.tsx` —
already at its 2310 ceiling — and the first push went red in CI on
`verify-ratchets` (2340/2310). The fix (extracting `ComposerDraftFeedback`)
was always the honest shape; it should have been the first shape, not the
CI-caught shape.
**Mechanical prevention**: rule — before editing `SingleScreenApp.tsx`,
`ChatView.tsx`, `webrtc.ts` or any racheted file, check its current line count
against the ceiling FIRST (`wc -l` vs `scripts/ratchets` config). If the
addition would cross the ceiling, design the extraction into the initial
implementation — never land inline-then-extract. Run
`node scripts/verify-ratchets.mjs` locally before pushing god-file edits.

## Timing-flake assumption — a flaky assertion can be a real race, not a test artifact (2026-12-16)

**Mistake**: the scroll-reveal flake was first treated as pure wall-clock
contention (timeout 5s → 20s in #228). It kept failing — because the mechanism
was a REAL product race: the reveal animation passes through the bottom region
for 200-400ms, `atBottomRef` honestly reads true the whole time, and any
progress tick in that window yanked the scroll back to the bottom. The test
was CORRECTLY detecting a user-facing defect; relaxing its environment would
never have fixed it. The real fix (#230) disengages the follow at navigation
time and suppresses re-follow for the animation window.
**Mechanical prevention**: rule — before hardening a flaky test's timing
budget, first ask "what USER-VISIBLE behavior does this assertion measure,
and could the flake be that behavior genuinely breaking under contention?"
Timing-sensitive assertions about animated geometry are prime suspects for
real races (animation windows stretch under load exactly when user-visible
races widen). Harden timing only after the mechanism is proven environmental.

## Scroll-semantics iteration — geometry is not intent, and two "obvious" fixes each broke a third case (2026-12-16)

**Mistake**: the reveal/follow race fix took three attempts. Attempt one
(disengage atBottomRef at click time) broke threads too short to scroll —
no scroll events ever fire there, so the disengage could never be undone
and follow died permanently. Attempt two (replay by post-arrival geometry)
was poisoned both ways: arrivals grow the thread under a stationary reader
("not at bottom" for someone who never moved) while progress ticks during
pass-through owe follows to someone merely travelling through. The correct
mechanism turned out to be the SCROLL DELTA — did the journey actually
carry the reader up the thread — because it is the only signal that
separates navigating from staying.
**Mechanical prevention**: rule — for scroll-position semantics, never
treat instantaneous geometry as user intent; geometry is growth-poisoned
and pass-through-poisoned by construction. Design the state machine on
paper for ALL interacting scenarios (racing animation, degenerate no-op
case, mid-animation arrivals) before writing the first line, and probe
the degenerate case FIRST — it is the one that invalidates naive designs.

## Shipped copy almost named a competitor trademark (2026-12-18)

**Mistake**: the iOS activation guide copy said "next to AirDrop" — a
comparative trademark reference in shipped product copy, in all 11 locales.
`verify-launch-branding.mjs` caught it before commit; the gate exists
precisely for this and I had written the copy without checking the
branding constraints first.
**Mechanical prevention**: rule — before writing any copy that references
another product or company, check `verify-launch-branding.mjs`'s scan list
and the privacy/branding copy laws in `PROTOCOL.md`/AGENTS.md. Sell the
user's own outcome ("the share sheet in every app"), never the neighbor.
Comparative marketing is a legal surface, not a writing style choice.

## Wrong-code false alarm — assertion before evidence, twice in one day (2026-12-18)

**Mistake**: raised a "wrong-code feedback may be broken" alarm from a
test artifact (playwright `fill()` never drives the segmented OtpInput,
and the v2 join uses HTTP `/lookup`, not the socket emit I was sniffing).
Production behavior was correct all along. Same session, same class: the
"empty composer" scare was my test typing into a `textarea` locator when
the composer is an `<input>`.
**Mechanical prevention**: rule — before reporting any user-facing defect,
reproduce it with REAL interaction primitives (real keystrokes, the actual
network path the current implementation uses — check the code, not memory
of older versions). Test-methodology artifacts and product bugs look
identical from the outside; only the reproduction path separates them.

## Fragment-share gate — two wrong first-draft assertions (2026-12-18)

**Mistake**: writing the fragment-share gate, two of my first assertions
encoded imaginary contracts: "re-sharing in the same tab re-ingests"
(intake is single-shot per load by design — real carriers always open
fresh navigations) and "reload must leave no draft" (draft restoration is
the persistence feature; the true invariant is no duplication).
**Mechanical prevention**: rule — when writing a new gate, read the
implementation's OWN contracts first (the doc comments in
`src/lib/shareTarget.ts` stated both truths plainly) and assert those —
never assert what the test author imagined the behavior should be. A gate
that tests imaginary contracts either fails forever or, worse, forces the
product to regress to pass it.

## Substring matching lies in dead-key tracing (2026-12-18)

**Mistake**: copy-cutting wave 3's first recon pass reported
`nearby.overlay.connect` and `saved.errLoad` as REFERENCED — they are not;
they are prefixes of the live keys `nearby.overlay.connecting` and
`saved.errLoadTitle`, and plain grep matched the prefix inside the longer
key. Cutting on that evidence would have been fine (they were dead
anyway), but the inverse mistake — declaring a key dead while a longer
sibling is alive, or trusting counts either way — corrupts the analysis.
**Mechanical prevention**: rule — dead-key verdicts require exact-quote
matching (`['"\`]key['"\`]`), never bare substring grep, and the trace
must cover: static t() calls, key arrays/objects, template construction
(the live families are enumerated — `home.proof.${step}`,
`demo.handoff.${name}`), and scripts/worker/public. A key is dead only
when ALL four come back empty.

## Sheet over-stretch lifted the panel off the screen bottom (2026-12-19)

**Mistake**: the pull-up over-stretch branch expressed rubber resistance as a
negative translateY on the whole panel. Because the panel is bottom-anchored,
any negative translate detaches the bottom edge from the viewport floor —
the owner watched the sheet "lift up" with a gap beneath it and read the
content as cut off. The component's own doc contract ("the bottom edge stays
planted") was written in the header comment and violated in the same file.
Additionally, the harness probe initially reported "the drag never engages"
because CDP touch-drag started above the handle rect and the sheet's content
was shorter than its ceiling — nothing visibly moved even when the gesture
worked. Measuring `maxHeight`/computed transform instead of only bounding
boxes separated the two facts.
**Mechanical prevention**: rule — a bottom sheet's translateY must never go
negative; resistance past a detent is always expressed in the dimension the
gesture is changing (here: height). Added as a code comment at the branch.
For gesture verification: measure the style the physics actually writes
(inline maxHeight, computed transform), not just layout boxes, before
concluding a gesture is dead.

## Dark mode: three controls rendered light-on-light (2026-12-22)

**Mistake**: `contrast-audit.mjs` measured the nearby-suggestion "Connect"
button at 1.21:1 in dark — `dark:bg-azure-400` (peach #ffc591) paired with
`dark:text-apple-ink`, but `--color-apple-ink` flips to #e4e4e4 in dark, so
the label was near-white on peach. The same inverted-ink bug shipped twice
more as `dark:bg-white dark:text-apple-ink` (composer send-as-file pill,
copy-confirm chip) — white ground, near-white ink. The codebase already had
the correct token (`dark:text-night-900`, used in ~12 places); these three
call sites hand-rolled the pair and picked the theme-adaptive ink instead
of the fixed dark one.
**Mechanical prevention**: rule — on a `dark:bg-*` that resolves LIGHT
(white, azure-400, parchment), the text token must be a FIXED dark value
(`night-900`, `#202123`), never `apple-ink`/`apple-ink-muted` which flip
with the theme. `scripts/contrast-audit.mjs` is the permanent gate; it now
covers the landing in both schemes.

## verify-basics raced the lazy below-fold chunk (2026-12-22)

**Mistake**: the gate waited for `h1` + a fixed 600 ms, then measured
`main section`. LandingBelowFold is a React.lazy chunk mounted on the first
rAF after boot; on a cold vite dev server its first transform takes seconds
on Windows, so the gate measured "0 sections, h2 -Infinitypx" on a healthy
page and failed the push. Same class as overlay-machine flaking once — both
were environment-timing, not product bugs.
**Mechanical prevention**: rule — a gate must waitFor the element it
measures (with a real timeout), never a fixed sleep shorter than a cold
transform. verify-basics now waits for `main section` (30 s) before the
600 ms settle. Perf-threshold gates (relay-throughput) remain load-flaky by
nature — measured 3.8 then 7.9 MB/s on identical code; treat a lone margin
miss as noise and re-run before believing it.
