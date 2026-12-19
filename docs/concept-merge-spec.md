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

### Stage 1 — De-duplicate Quick Share (shipped, corrected by evidence)
REMOVED the accordion row in HomeTools; the Nearby card row survives as the single canonical entry.

The direction reversed mid-flight on hard evidence: the founder-reachability gate encodes Quick Share receiving as a 1-tap invariant (the card row IS that tap; the accordion path costs 2). Re-baselining the gate to fit a change is forbidden, so the card row stays. Conceptually this is also correct IA: Quick Share IS Android's nearby-sharing technology — it belongs in the discovery surface, not a generic tools directory. The row's waiting-state-only rendering is deliberate: it occupies the device-row slot while searching (height-stabilizing placeholder) and swaps for the device grid when discovery lands — a meaningful state swap, not flicker.

### Stage 1b finding — the suggestion strip / device row duplication
A discovered device renders in BOTH the suggestion strip (orange, prominent, aria-live) and the card's device grid simultaneously. Investigation verdict: the strip is deliberate documented design ("the row it points at is right there; the strip only saves the person from having to work out which row to press") — it is the attention-direction moment, aria-live polite because it is the only unsolicited arrival. Not noise to remove. Refinement candidate (marginal): suppress the duplicate grid row for the device while its strip is showing, reveal on dismiss/connect. Deferred — low value, some risk.

### Stage 2 — Quiet the home Nearby card (SHIPPED 2026-12-19, with verdicts)
STATUS: trimmed and shipped. What was cut: the count half of the status line when devices are present ("Available · 1 device") — the rows directly below already say exactly which devices, so the line stated the same fact twice within a hundred pixels. What was deliberately KEPT, with reasoning:
- The countdown stays in the default state. It is not noise — it is the only place a first-time user learns the privacy model (you are broadcasting to this network, and it ends). Moving it into a sheet means most users never learn the broadcast ends; that trades honesty for aesthetics. The deliberate-copy caution is honored by keeping the copy exactly as campaign 2 S4 scoped it.
- The suggestion strip stays even though it duplicates the card row on the home surface. It is the arrival interruption — aria-live, one-tap ember Connect, dismissable — the zero-code path's one moment of unmissable attention, and the product's core differentiator. The card row is the quiet persistent layer beneath it; the duplication is time-limited (connect or dismiss resolves it). Verdict: the interruption earns its cost.
- The searching-state activity signal ("Looking for nearby devices…") stays: the instruction above it says what to do, this says the app is alive and hunting — cutting it leaves a first-timer unsure whether anything is happening.
Measured after the trim: no dead band — searching-state content 177px against the 179px reserve; present state sizes naturally to its rows.

The card currently broadcasts: title, visibility toggle, searching hint, quickshare row, countdown "Visible on this network for 9:25 · Looking for nearby devices…", device grid, "Can't see your device?" — status noise before the user has any intent.

Merge direction: the card shows only what helps a decision:
- When devices are present: the device rows ARE the card (the zero-code connect path, one tap). This is the card's peak purpose.
- When searching: one quiet line. No countdown noise in the default state (the countdown is a privacy reassurance — it belongs in the expanded sheet/settings, or as a subtle treatment, per deliberate-copy caution: the countdown copy was deliberately scoped in campaign 2 S4 — review before touching).
- The toggle stays (it's the privacy control).

### Stage 3 — Unify rendezvous inside the pairing flow (COMPLETE — #254 and #255)
STATUS 2026-12-18: shipped in two halves. Stage 3a (#254): the waiting send room stays discoverable — presence withdraws when the peer ARRIVES, not when the room is created; share-sheet/fragment deep links open visibility explicitly; incoming invites converge into the very room the code/QR would have opened; the consent overlay escapes the in-room null-return (it is an answer surface, not section content). Stage 3b (#255): the outgoing half — nearby device rows portal onto the send screen itself (sendHost from the single engine), and drafts follow the user across the room switch (copyRoomDrafts ahead of the join; losing-side cleanup via dropRoomDraftRecords never clearRoomDrafts — copies share archiveStorageId references).
RECEIVE-SIDE VERDICT: 3c redundant — 3a's overlay architecture surfaces incoming invitations on EVERY surface including the receive screen already.
RECON EVIDENCE (verified with two live browsers): with a nearby device present on the network, the send screen shows ONLY code/QR/link — zero mention of the discoverable device. The user is instructed "tap Receive" on a path they never needed, while the one-tap nearby connect sits invisible on a different surface. This is the structural heart of the merge gap: the two flows never acknowledge each other at the moment of intent.

The send screen's hand-over surface gains the nearby-devices list as the first option: nearby device rows with one-tap Connect, then the code/QR/link card as the fallback below. Copy becomes truth-per-state: "Linux PC is nearby — or share the code." Infrastructure exists: `NearbyDevices` already supports picker embedding (`pickerHeader` variant, `t('picker.nearby')` copy). Key surgery points: embedding the picker variant in the send surface, wiring nearby-connect completion to the same room transition as code pairing, keeping the code card as honest fallback, all locales. The receive screen similarly surfaces incoming nearby invitations.

### Stage 4 — Converge the two flow orders (VERIFIED ALREADY-SATISFIED)
STATUS 2026-12-18: the connect-first requirement is already met — the first-transfer gate proves the empty connected room says "Write a note, paste a link, or add a file below. Either device can send." with the kinds list. Compose-first is satisfied by stage 3b (the rendezvous surface IS on the send screen). Nothing left to build; retained here as the acceptance record.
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

---

## Stage 3 implementation blueprint (execution-ready)

**Architecture law**: `NearbyDevices` IS the discovery engine — one keepMounted instance owns all network presence (SingleScreenApp.tsx:2792 comment). Never instantiate a second copy (double network presence). The correct integration is a portal host from the same instance.

**Pieces**:
1. `NearbyDevices` gains a `sendHost?: HTMLElement | null` prop. When present and `panelMode`-appropriate, it portals a compact nearby section into the send screen: device rows (reuse `NearbyDeviceCard` or a compact variant) each with Connect wired to the existing `handleInvite`. Copy: heading `picker.nearby` family + a fallback line "or share the code below" — all 11 locales.
2. `SingleScreenApp` places the host div inside the `sending` panel ABOVE the code card (zero-effort first), captures it with a `useState<HTMLDivElement|null>` ref exactly like `nearbyHomeHost`/`nearbySuggestHost`.
3. Connect outcome: `handleInvite` already drives the same room transition as code pairing (verify: the nearby-connect path on home ends in the connected room — the invite acceptance creates the room session). No new state machine; the send screen unmounts naturally when the room opens. The draft/staged content must survive — same carry-over law as code pairing (verified existing behavior in audit).
4. Visibility rules: the section renders only when devices are actually present (never an empty noise section); when absent, the code card stands alone exactly as today — no layout shift when a device appears mid-composition (host div reserves nothing when empty; appearing rows push the code card down — acceptable because the event is meaningful, but consider `layout` animation for smoothness per interruptible-motion law).
5. Copy truth: the send screen subtitle (mode-aware since PR #249) gains the nearby variant: when devices present, the lead instruction becomes "Tap your device below — or share the code." Measure entry-bundle cost: NearbyDevices is already in the lazy graph; the send screen is lazy too — portal host wiring should cost near-zero entry bytes. VERIFY with verify:bundle.
6. Receive side (same stage or fast follow): VERIFIED BLIND — the receive screen shows zero nearby presence even with a device discoverable on the network (two-browser probe). Incoming invitations surface nowhere on the receive path. The same portal approach applies; arguably the receive screen is where 'be discoverable' matters most, since a user typing a code has already committed to the fallback.

**Gates to run**: full pre-push browser gate (first-transfer especially — it exercises the send screen heavily), verify:bundle, two-browser live verification screenshots: send screen WITH nearby rows, tap Connect → room opens with draft intact.
