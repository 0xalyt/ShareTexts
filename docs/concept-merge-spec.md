# Concept merge: Nearby + Quick Share + rooms as ONE sharing mechanism

Owner direction (Garv, 2026-12-18): "Merge concepts make Nearby + Quick Share + rooms feel like ONE sharing mechanism instead of three." Sequenced deliberately AFTER room polish and surface audits — both now done (verified evidence in session reports).

## The diagnosis, with evidence

The app today presents what feels like three+ separate sharing mechanisms:

1. **Rooms** (code/QR/link pairing) — the transfer pipe
2. **Nearby** — zero-code discovery, a persistent card on home with countdown and scanning status
3. **Quick Share** — Android share-target setup, merchandised in TWO places on one screen (verified screenshot evidence: the accordion row AND inside the Nearby card, identical copy "Share from Android straight here", same destination sheet)

The truth underneath: these are not three mechanisms. They are three PARTS of one pipeline:

```
content IN  →  device FOUND  →  the PIPE  →  content ARRIVES
(typed,      (rendezvous)      (the room)   (the product moment)
 pasted,
 share-sheet,
 Quick Share)
```

- **Quick Share, iOS share sheet, fragment-share, paste** are INPUT methods. They all land content in the same composer. Plumbing, not features to merchandise.
- **Nearby, code, QR, link** are RENDEZVOUS methods — different ways for two devices to find each other before the same pipe opens.
- **The room** is the one pipe. Already unified.

The confusion Garv feels as founder is real UX noise: input merchandising inside a rendezvous card, rendezvous status noise (countdowns) on a screen where the user hasn't decided anything yet, and parallel connect-first vs compose-first flows that never acknowledge each other.

## The unified mental model

**ShareTexts is one pipe. You put something in; it comes out the other device. The app helps you do exactly two things: get content in, and find the other device — in whichever order happens naturally.**

Design consequences:

1. There is ONE rendezvous surface, not two parallel universes. Nearby devices appear inside the pairing flow as the zero-effort first option; code/QR/link is the fallback in the same surface. The home Nearby card stops being a separate discovery universe and becomes ambient status (quiet) plus an entry into the same surface.
2. Input methods are invisible plumbing. Quick Share setup is contextual-only: shown to Android users who haven't set it up, never as a permanent row competing with the pipe. Same for the iOS share sheet (already earned-moment-only per PR #239).
3. The connect-first and compose-first flows converge: whichever you do first, the other step is the obvious next thing. After a Nearby connect with no content yet, the composer IS the room's focus. After composing with no peer, the rendezvous surface IS the send screen's focus.

## Staged implementation (each stage independently shippable, no big-bang)

### Stage 1 — De-duplicate Quick Share (smallest, safest)
Remove the Quick Share row from the Nearby card (`src/components/NearbyDevices.tsx` homePanel, `onOpenQuickShare` block). The accordion row in HomeTools survives as the single canonical entry.

Rationale: same destination, same copy, same screen = pure noise (Hick's law — every extra choice slows the decision that matters). The Nearby card's job is rendezvous; input-setup merchandising there is a non-sequitur. The row also only appears while `waiting` (searching), so it flickers in and out — a presence that comes and goes is worse than an honest permanent home.

Guard: verify Quick Share setup completion rate isn't harmed — the sheet is still reachable from the accordion AND from the Android-contextual surfaces. If the Nearby row was the primary discovery path, stage 1b re-introduces setup as a contextual card ONLY for Android users who haven't completed setup, never for anyone else.

### Stage 1b finding — the suggestion strip / device row duplication
A discovered device renders in BOTH the suggestion strip (orange, prominent, aria-live) and the card's device grid simultaneously. Investigation verdict: the strip is deliberate documented design ("the row it points at is right there; the strip only saves the person from having to work out which row to press") — it is the attention-direction moment, aria-live polite because it is the only unsolicited arrival. Not noise to remove. Refinement candidate (marginal): suppress the duplicate grid row for the device while its strip is showing, reveal on dismiss/connect. Deferred — low value, some risk.

### Stage 2 — Quiet the home Nearby card
The card currently broadcasts: title, visibility toggle, searching hint, quickshare row, countdown "Visible on this network for 9:25 · Looking for nearby devices…", device grid, "Can't see your device?" — status noise before the user has any intent.

Merge direction: the card shows only what helps a decision:
- When devices are present: the device rows ARE the card (the zero-code connect path, one tap). This is the card's peak purpose.
- When searching: one quiet line. No countdown noise in the default state (the countdown is a privacy reassurance — it belongs in the expanded sheet/settings, or as a subtle treatment, per deliberate-copy caution: the countdown copy was deliberately scoped in campaign 2 S4 — review before touching).
- The toggle stays (it's the privacy control).

### Stage 3 — Unify rendezvous inside the pairing flow
The send screen's hand-over surface (currently code/QR/link modes) gains the nearby-devices list as the first option: "Nearby — [device rows], or share a code below." One surface, zero-effort first, fallback present. The receive screen similarly surfaces incoming nearby invitations. This is the structural heart of the merge — the room's two rendezvous methods stop being separate apps-within-the-app.

### Stage 4 — Converge the two flow orders
- Compose-first (today's Send path): after staging content, the rendezvous surface is already focused (stage 3 makes this natural).
- Connect-first (today's Nearby path): after connect, the room opens with the composer focused and empty-state copy that says what to do ("Type or paste — it arrives on [device]"). Verify current behavior; tune copy if the room's empty state doesn't already carry this.

## Non-goals / protected deliberate design
- The desktop one-column layout (deliberate, playbook line 64)
- The connecting→connected choreography (deliberate scene language)
- The countdown privacy copy (deliberately scoped, campaign 2 S4 — review evidence before altering)
- Spaces, hop/My devices, Saved items — separate concepts with their own jobs; NOT part of this merge. They live in the accordion and stay out of the pipe's way.
- No new copy without all 11 locales; no privacy overclaiming (PROTOCOL.md); animate transform/opacity only.

## Verification per stage
- Visual: screenshots before/after at 390px and 1280px, light+dark
- Behavioral: pairing regression gate (first-transfer suite 12/12), nearby connect path verified two-browser
- Gates: lint, verify:deadcode, verify:bundle (entry budget is knife-edge ~196.5/197KB — removal helps), build, claims
- Copy changes: all locales, humanizer pass, branding scan
