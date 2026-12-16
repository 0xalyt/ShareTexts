# Discovery audit — Campaign 0: SEE THE TRUTH

Method: browser-automated stranger drives (`scripts/verify-founder-test.mjs`) — truly fresh profiles (no localStorage, no device name, no seeded state), desktop 1280×900 and phone 390×844, capabilities located by accessible name as rendered, never by testid. Every click counted as a tap; disclosure expansion costs a tap. Measured 2026-12-16 against the vite dev build on main post-#199. Evidence screenshots in `docs/discovery/`. The gate is in CI with the ratchet baseline at `scripts/founder-test-baseline.json` — this document is the analysis behind the numbers.

## The reachability matrix (stranger truth)

| Capability | Desktop | Phone | Path |
|---|---|---|---|
| Send (start room) | **1 tap** | **1 tap** | → Send |
| Receive (join room) | **1 tap** | **1 tap** | ← Receive |
| Nearby sharing | **1 tap** | **1 tap** | Nearby ↗ |
| Saved items | **1 tap** | 2 taps | desktop: direct button; phone: disclosure → row |
| Spaces | 2 taps | 2 taps | disclosure → Spaces row |
| My devices (Hop) | 2 taps | 2 taps | disclosure → My devices row |
| Quick Share receiving | 2 taps | 2 taps | disclosure → Quick Share row — CLOSED |
| **Circles** | **UNREACHABLE** | **UNREACHABLE** | no entry exists anywhere |

Finish line §1.3 requires every capability in ≤2 taps. Six of eight pass today; two have no path at all.

## Findings, severe first

### S1 — Quick Share receiving is invisible (severe, conceptual) — CLOSED 2026-12-16

Resolution: the capability surface already existed (the bridge card inside the Receive flow) but nothing led a stranger to it. Now a first-class row in the home tools disclosure opens the Quick Share panel with the full honest onboarding — 2 taps on both viewports, gate-confirmed, baseline tightened in the same PR. Original finding kept below as the record of the gap.

The product HAS Quick Share receiving — `QuickShareIncoming` mounts in the app shell and surfaces incoming shares ambiently. But nowhere can a stranger discover that this capability exists: no entry point, no settings surface, no mention on home. If a stranger's goal is "receive from Android's native share sheet," the product gives them nothing to find, verify, or control. The capability works only as a surprise.

This is worse than absence: a feature the user can't discover doesn't exist for them. Campaign 2's job: decide the honest surface — a Nearby-sheet section ("Receive from Quick Share"), a settings entry, or ambient-only with a first-arrival teaching moment — and make the founder-test row green.

### S2 — "Circles" does not exist as a user-facing concept (severe, definitional)

The circle cryptography (ZK-paired multi-device identity) exists as the substrate of Hop, but no surface names it, no entry reaches it, and no copy explains the trusted-circle idea. The master program lists Circles as a first-class capability — today it is invisible plumbing. Campaign 4.4 (trusted-circle zero friction) will build the real surface; until then this row honestly fails.

### S3 — The three-in-one disclosure label (moderate)

Spaces, Hop, and Saved share one collapsed disclosure whose label is the concatenation "My devices · Saved items · Spaces". Findings from the drives:

- The label telegraphs contents honestly (good — this is why 2-tap discovery works at all).
- But it is visually one quiet row under two large primary buttons — the chevron is the only affordance. On the phone screenshot it reads as metadata, not as a menu.
- The grouping is incoherent as a concept: a device-linking system, a personal library, and a collaboration feature share a row only because they're all "secondary." A stranger looking for "leave a file for later" must parse three unrelated words and guess.

### S4 — Nearby card: prominent but cryptic (moderate)

The Nearby card is the third most prominent element on home (good for a core capability) but its content is insider vocabulary: "Visible for 9:57 · Looking for nearby devices…" — a stranger doesn't know what they're visible *as*, to whom, or why there's a countdown. The countdown creates urgency without explaining consequence (what happens at 0:00?). "Open ShareTexts on your other device" is the right instruction — it should lead.

### S5 — Phone home is otherwise strong (positive)

The cold phone home (`docs/discovery/phone-home-cold.png`) is close to the vision: hero line states the outcome in plain words, Send/Receive are unmissable and visually primary, no account wall, no instructions needed for the core loop. The ordering is correct: pairing-first, tools second, marketing film below.

### S6 — Desktop home exposes Saved directly but buries it on phone (minor)

Desktop renders a standalone "Saved items" button in the header nav; phone requires disclosure → row (2 taps). Asymmetric but within budget. Noted because Saved is the only personal-persistence feature and returning users will look for it on phones.

### Self-contamination artifact (environment note, not a product defect)

Early harness runs were poisoned by the nearby discovery network: every harness page advertises presence, so later strangers saw phantom devices ("Connect to Linux PC") covering the canonical home. Fixed in the harness (contexts close immediately after each drive). Documented here because it revealed real behavior: when devices are present, the nearby surface interrupts home completely — correct AirDrop semantics, but it means the "cold home" experience only exists when nothing is discovered. Worth a deliberate design decision about what interrupts what.

## Seconds-to-discover

Harness drives are machine-paced, not human-paced; the honest translation: every reachable capability's entry is visible within the first viewport within ~700ms of load (measured home-ready 540-850ms across 16 drives), so discovery time is bounded by reading, not loading. The unreadable-at-a-glance costs are the disclosure label (S3) and the nearby card copy (S4) — both measured qualitatively above.

## What the gate now pins

`verify-founder-test` fails CI if any currently-reachable capability becomes less reachable (more taps or unreachable). The two unreachable capabilities are recorded in the baseline as gaps — turning either green requires the product work AND the baseline tightening in the same PR, which is exactly the shrink-only ratchet discipline. The gate was red-proven per §2.2: evidence in the PR that introduced it.

## S1 CLOSED — 2026-12-16 (#211)

Quick Share receiving: unreachable → **1 tap both viewports**. The row lives in the nearby card's waiting-state dead space ("Quick Share — Share from Android straight here ›"), opening the honest onboarding panel (QuickShareBridgeCard in an OverlaySheet with focus return). Also reachable via the tools capsule row. Geometry cost: zero — content compressed inside the card's existing 179px floor, verify-first-paint 0.000px at every breakpoint. Founder-test verification 16/16 green post-refactor.

## S2 SCOPED — 2026-12-16

Circles: the plumbing is a complete trusted-circle fabric (pairing/seal/inbox/outbox/items/push/pqc in `src/lib/circle/`). Hop exposes the pairing half (2 taps). The inbox/outbox sharing surface is a product-design program — scoped in `docs/rauchg-principles-audit.md`, not half-shipped.
