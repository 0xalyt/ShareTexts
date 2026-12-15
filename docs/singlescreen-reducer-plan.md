# SingleScreenApp reducer extraction — mechanical plan

Owner directive item 6: reduce the god-files, not just freeze them. SingleScreenApp first — highest churn in the repo (171 touches/60 days), 2,865 lines, 50 `useState` calls. This document is the slice-by-slice execution plan; each slice is its own PR with red-green harnesses. **Do not attempt more than one slice per PR** — the file's churn means rebase cost compounds, and the blast radius of a mistake here is the entire app shell.

## The ratchet context

`scripts/verify-ratchets.mjs` caps this file at its current line count — every extraction slice must LOWER the ceiling in the same PR or the ratchet defeats the purpose. The ceiling is shrink-only: never raise it.

## The 50 states, grouped into extraction domains

Inventory taken 2026-12-15 (line numbers approximate, drift expected):

### Domain A — sheet/overlay machine (~12 states, first target)
`showSettings, settingsEditName, showSaved, showMore, spaceSheet, nearbySheet, hopSheet, hopMounted, hopFromPicker, showQROverlay, showQRScan, cmdOpen`

Why first: clearest invariant — at most one sheet is meaningfully open at a time, and today that exclusivity is implicit in scattered setters. This is precisely the "implicit state machine" class from the audit. The reducer makes exclusivity structural: `state = { activeSheet: 'none' | 'settings' | 'saved' | 'more' | 'space-create' | 'space-join' | 'space-choose' | 'nearby' | 'hop' | 'qr-overlay' | 'qr-scan' | 'command', …per-sheet params }`.

Evidence required: `verify-sheets.mjs` (exists) + overlay-machine gate green; new assertions: open sheet X while sheet Y open → Y is closed (the invariant the reducer now guarantees), escape closes topmost, reduced-motion parity.

Extraction shape: `src/views/single-screen/sheetMachine.ts` — pure reducer + action types, unit-testable without React. The component consumes `const [sheet, dispatchSheet] = useReducer(sheetMachine, initialSheet)`.

### Domain B — hop flow (~7 states)
`hopLink, hopShared, hopSheet, hopMounted, hopFromPicker, hop, hopOverRoom`

Depends on Domain A (hopSheet/hopMounted/hopFromPicker move into the sheet machine first — or hop moves wholesale and the sheet machine references it; decide in the Domain A PR and record the decision here).

### Domain C — connection/join flow (~10 states)
`isJoining, codeAccepted, joinError, stuckConnecting, longStuckConnecting, isRejoining, stayGone, stayUnreachable, retryCount, deadLink`

The most correctness-sensitive domain — the stuck-connecting escalation timings (15s/40s) are honest-UX guarantees verified by gates. Extraction must preserve exact timing behavior. Evidence: verify-connection-truth gates + the joinSlow escalation path in ReceiveScreen.

### Domain D — copy/feedback microstates (~4 states)
`copiedLink, copiedCode, createError, celebrateConnected`

Cheapest slice, good second or third PR for validating the extraction pattern on low-risk ground.

### Domain E — name editing (~3 states)
`editingName, draftName, dismissedNameNotice`

Small, self-contained.

### Domain F — chrome/layout residuals
`mounted ×2, desktop, showLandingBelowFold, isNarrow, nowTick, homeDrop, inAppDismissed, panelMode, isCreating, confirmDisconnect, sharedArrival, hopArrival`

NOT reducer candidates — most are legitimate independent effects (media queries, timers, mount lifecycle). The end-state is not zero useState; it is "every remaining useState is genuinely independent". Document which states were deliberately left and why.

## Execution rules per slice

1. Write the reducer as a pure module FIRST with unit tests (`worker:test`-style node tests or a verify script) — red-green the state transitions before the component touches them.
2. Migrate the component in the same PR; the diff should be mostly mechanical setter→dispatch replacement.
3. Run the domain's evidence gates + `npm run verify:layout` focused + full pre-push chain.
4. Lower the ratchet ceiling in the same commit.
5. Never batch two domains.

## Sequencing note

Domain A first (task 87 in the session task list). Estimated 2-4 hours of careful work per domain with gates — a dedicated fresh session per domain is the honest cost. This plan exists so that session starts mechanical, not exploratory.

## Domain A usage map (extracted 2026-12-15 — the exploration cost is paid; the executing session starts here)

Subtleties discovered that the reducer MUST encode:

1. **Cross-sheet transitions exist**: `hopFromPicker` back-navigation does `setHopSheet(false); setNearbySheet(true)` (line ~2747) — one user action, two sheet mutations. In the reducer this is a single action `HOP_BACK_TO_NEARBY`, not two dispatches.
2. **`hopMounted` ≠ `hopSheet`**: mount lifecycle outlives open state for exit animation (line 2742 renders on hopMounted). Model as derived: the machine keeps `hop` in a `closing` substate until the exit completes, or keep hopMounted as a thin derived useState synced by effect — decide and record.
3. **Exclusivity is manual per call site today**: e.g. more→saved is `setShowMore(false); openSaved(...)` (line ~2778). Nothing structural prevents two sheets true simultaneously — the reducer's core invariant. Every call site pairing a close+open is evidence the invariant is real UX intent.
4. **Insights side-effects on open**: spaceSheet/nearbySheet/hopSheet each fire `noteInsightAction` when truthy (lines ~413-420) — these become effects keyed on machine state transitions, not dispatches.
5. **Send-shortcut gating reads ALL sheet states** (lines ~1197-1217): `panelMode idle && no sheet open` — becomes one derived boolean `anySheetOpen` from the machine.
6. **Focus traps carry close callbacks with extra logic**: showQRScan's trap close also runs cleanup (lines ~805-813); showQROverlay opens via `waitForRoom` async paths (lines ~941-945) — the open actions sometimes arrive from effects deep in session logic, so the dispatch reference must be stable and passed down or accessed via ref.
7. **`useMountedAfterFirstOpen` wrappers** (lines ~462-467) for settings/saved/spaceFlow — these are lazy-mount optimizations independent of the machine; they consume machine state but stay as-is.

Line-count expectation: the machine module adds ~120-150 lines in a new file; the component should NET-shrink by consolidating 12 useState declarations + scattered paired setters into one reducer + action helpers. Lower the ratchet ceiling by the measured delta in the same PR.
