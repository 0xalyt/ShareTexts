# Discovery audit — Campaign 0: SEE THE TRUTH

Method: browser-automated stranger drives (`scripts/verify-founder-test.mjs`) — truly fresh profiles (no `localStorage`, no device name, no seeded state, service workers blocked), desktop 1280×900 and phone 390×844, capabilities located by accessible name as rendered, never by `data-testid`. Every click counts as a tap; disclosure expansion costs a tap. Re-audited 2026-12-20 against latest `main` (post-#294) on a local Wrangler Worker + Vite dev server. Evidence screenshots in `docs/discovery/`. The gate runs in CI with the shrink-only ratchet baseline at `scripts/founder-test-baseline.json`.

## The reachability matrix (stranger truth, 2026-12-20)

| Capability | Desktop taps | Phone taps | Home-ready / discover time | Path | Status |
|---|---|---|---|---|---|
| Send (start room) | **1 tap** | **1 tap** | 0.5–0.9s load → immediate | `→ Send` | PASS |
| Receive (join room) | **1 tap** | **1 tap** | 0.5–1.1s load → immediate | `← Receive` | PASS |
| Nearby sharing | **1 tap** | **1 tap** | 0.5–0.8s load → immediate | `Nearby ↗` | PASS |
| Quick Share receiving | **1 tap** | **1 tap** | 0.6–0.9s load → immediate | `Quick Share — Share from Android straight here ›` | PASS (S1 closed #211) |
| Saved items | **1 tap** | 2 taps | 0.5–0.9s load → 1–2s scan | Desktop: header `Saved items`; Phone: disclosure → `Saved items` | PASS |
| Spaces | 2 taps | 2 taps | 0.6–1.1s load → 2–4s scan | Disclosure → `Spaces` row | PASS |
| My devices (Hop) | 2 taps | 2 taps | 0.6–0.8s load → 2–4s scan | Disclosure → `My devices` row | PASS |
| Settings | 2 taps | 2 taps | 0.6–0.8s load → 2–4s scan | Disclosure → `Settings` row | PASS (S7 closed 2026-12-20) |
| **Share target (OS share sheet)** | **UNREACHABLE** | **UNREACHABLE** | 0 taps on `#share=` arrival; ∞ from cold home | No home/settings entry to set up PWA/iOS share sheet | GAP (S8) |
| **Dead-room recovery** | **UNREACHABLE** | **UNREACHABLE** | 3.0s load → silent drop to home | `/s/dead00#invalid` silently shows cold home with no alert | GAP (S9) |
| **Circles** | **UNREACHABLE** | **UNREACHABLE** | ∞ | No entry exists anywhere (`src/lib/circle/` is plumbing only) | GAP (S2) |

Finish line §1.3 requires every capability in ≤2 taps. Eight of eleven pass today; three (`share-target`, `recovery`, `circles`) remain honestly gated as known gaps in `scripts/founder-test-baseline.json`.

## Findings, severe first

### S1 — Quick Share receiving was invisible (severe, conceptual) — CLOSED 2026-12-16 (#211)

Quick Share receiving moved from unreachable to **1 tap on both viewports** via the Nearby card's waiting-state row ("Quick Share — Share from Android straight here ›"), opening `QuickShareSheet` (`docs/discovery/desktop-quickshare-sheet.png`, `docs/discovery/phone-quickshare-sheet.png`).

### S2 — "Circles" does not exist as a user-facing concept (severe, definitional) — OPEN

The circle cryptography (`src/lib/circle/` — pairing, seal, inbox, outbox, items, push, pqc) is a complete trusted-circle fabric, and Hop ("My devices") exposes the pairing half in 2 taps. However, no surface names Circles, no entry reaches a circle inbox/outbox, and no copy explains trusted-circle zero-tap receiving. Scoped in `docs/rauchg-principles-audit.md` and Campaign 4.4; honestly remains `unreachable` in the Founder Test baseline.

### S7 — Settings was hidden inside an unlabeled disclosure on Home (moderate, fixable) — CLOSED 2026-12-20

Before this audit, `HomeTools` rendered four rows when expanded (`My devices`, `Saved items`, `Spaces`, `Settings` — see `docs/discovery/desktop-tools-expanded.png`), but the collapsed disclosure label read only `My devices · Saved items · Spaces`. A fresh stranger looking for Settings on desktop or phone home saw zero mention of Settings anywhere above the fold (`phone-settings-sheet.png` was reachable only by guessing to expand the disclosure).

**Fix shipped in this PR:** added `Settings` to the `HomeTools` disclosure label (`My devices · Saved items · Spaces · Settings`) and pinned `desktop/settings` and `phone/settings` at 2 taps in `scripts/verify-founder-test.mjs` and `scripts/founder-test-baseline.json` (red-proven before the edit: both viewports failed `NOT reachable`; green after at 2 taps).

### S8 — Share target setup is undiscoverable from cold home (moderate) — OPEN

Arriving via a fragment share (`/#share=hello%20from%20share%20sheet`) works cleanly in ~2.9s and lands directly in `send-screen` with the content staged (0 taps). However, from a fresh cold home screen on desktop or phone, there is **no discoverable entry** teaching a stranger how to add ShareTexts to the Android PWA share sheet or iOS Shortcuts (`IosShareActivation` only triggers 6 seconds after a completed transfer on iOS, and Settings has no "Add to Share Sheet" row). Pinned as a known gap in `verify-founder-test.mjs` (`share-target`).

### S9 — Dead/expired room links silently fall back to cold home (moderate) — OPEN

Navigating to an expired or invalid room link (`/s/dead00#invalid`) on both desktop and phone (`docs/discovery/desktop-recovery-dead-room.png`, `docs/discovery/phone-recovery-dead-room.png`) settles in ~3.0s directly onto the cold home screen with **zero explanation** that the link expired or failed, and no one-tap "Start a new room" recovery prompt. A stranger who clicked a shared link thinks the site ignored their link. Pinned as a known gap in `verify-founder-test.mjs` (`recovery`).

### S10 — Desktop Receive hijacked into Send by preview-room race (critical) — FIXED IN THIS PR

During the Founder Test's 2-second human orientation pause on desktop (`1280×900`), `useLandingInvitation`'s 1500ms preview-room registration raced with clicking `← Receive`. `useLandingInvitation.register()` continued into `createSession()` after `cancel()`, and `SessionContext.createRoomOnce()` did not re-check `creationGeneration` after `await routeCreateAck()`, so `setSession({ isCreator: true })` fired after cancellation and forced the user onto `SendScreen` instead of `ReceiveScreen`. Fixed by guarding `register()` against cancellation before calling `createSession()` and re-checking `creationGeneration.current` after `await routeCreateAck()`. Verified green across all 22/22 Founder Test drives with zero page errors.

### S3 — The four-in-one disclosure label (moderate) — OPEN

`My devices · Saved items · Spaces · Settings` groups four distinct jobs into one quiet collapsed row under two large primary buttons (`docs/discovery/desktop-home-cold.png`, `docs/discovery/phone-home-cold.png`). While telegraphing every label makes 2-tap discovery pass, a stranger looking to "leave a file for later" still has to parse unrelated nouns. Campaign 2's unified surface should surface Spaces and Hop contextually rather than relying on one catch-all disclosure.

### S4 — Nearby card copy & countdown (moderate) — OPEN

The Nearby card leads with "Open ShareTexts on your other device." (improved since #199), but still shows a bare countdown at the bottom: "Visible on this network for 9:58 · Looking for nearby devices…" without explaining what happens at 0:00 or what device name other devices will see.

### S5 — Cold home visual hierarchy (positive + one note)

Cold phone and desktop home (`docs/discovery/phone-home-cold.png`, `docs/discovery/desktop-home-cold.png`) load home-ready in 512–1124ms with Send and Receive immediately above the fold, no account wall, and no instructions needed for the core loop. Note: both `→ Send` and `← Receive` currently carry identical solid orange weight, and the desktop hero QR code sits beside them without an obvious expand affordance — both are queued in the landing polish slice.

### S6 — Desktop exposes Saved directly; phone nests it (minor)

Desktop header nav renders a standalone `Saved items` button (1 tap); phone places it inside the disclosure (2 taps). Within the 2-tap budget, noted for returning mobile users.

## Seconds-to-discover

Across 22 fresh-profile drives (11 capabilities × 2 viewports), home-ready measured **512–1124ms** (median ~680ms) on local dev. Every reachable capability's entry is visible in the first viewport immediately after load; discovery time for a human stranger is bounded by scanning the hero (~1–2s for 1-tap primary actions, ~2–4s to read and expand the secondary disclosure). Unreachable capabilities (`share-target`, `recovery`, `circles`) are honestly ∞ until surfaced.

## What the gate now pins

`scripts/verify-founder-test.mjs` runs in CI across both desktop (1280×900) and phone (390×844) for all 11 capabilities (22 drives + zero page-error assertion). Any regression in tap count or reachability fails CI; the 3 known gaps (`share-target`, `recovery`, `circles`) are pinned in `scripts/founder-test-baseline.json` so closing each one tightens the baseline in the same PR.

## Evidence screenshots (`docs/discovery/`)

- `desktop-home-cold.png`, `phone-home-cold.png` — fresh unseeded home screens
- `desktop-tools-expanded.png`, `phone-tools-expanded.png` — expanded `HomeTools` disclosure
- `desktop-spaces-sheet.png`, `phone-spaces-sheet.png` — Spaces arrival (2 taps)
- `desktop-settings-sheet.png`, `phone-settings-sheet.png` — Settings arrival (2 taps)
- `desktop-quickshare-sheet.png`, `phone-quickshare-sheet.png` — Quick Share arrival (1 tap)
- `desktop-recovery-dead-room.png`, `phone-recovery-dead-room.png` — `/s/dead00#invalid` silent fallback to cold home
