# Rauchg 7-principles audit — evidence-mapped

Audited 2026-12-16 against main. Each principle: what the app already does (evidence), what remains (honest gaps, ranked).

## 1. Pre-rendered pages are not optional
**Strong.** The document shell paints the real hero poster before JavaScript arrives; geometry contract enforced within 1px at all breakpoints (verify-first-paint in CI). Static prerendered routes for /docs /about /privacy /terms /changelog + aeo comparison pages.

## 2. Act immediately on user input
**Mostly strong.** Haptic tick on nearby interactions; press states (.press) on rows; feedback pill inside 117ms of send intent (measured, docs/benchmark-results.md).
**Gaps:**
- G1: the 1475ms→1070ms determinate-progress dead zone remains over the 100ms finish line (measured — pairing + key exchange physics). Partially mitigated by the ack-cadence fix (#206) but the residual is honest work.
- G2: sheet-open latency on first tap of lazy surfaces (QuickShare panel, Spaces sheets) — the chunk downloads AT intent time on a cold session. **Fix: prefetch lazy surface chunks on hover/pointerdown/idle — prediction, not reaction.**

## 3. React to data changes
**Strong** — realtime is the core architecture: presence, transfer progress, room state all push-driven.

## 4. Control the data exchange
**Strong** — pacing fix (#209) is literally this principle at transport level; honest speed adaptation, relay fallback.

## 5. Don't break history, enhance it
**Strong** — popstate-driven rerender, in-app navigation layer, room URLs resumable.

## 6. Push code updates
**Partial.** Service worker exists (public/sw.js). **Gap G3: no versioned update prompt — users on long-lived tabs can run stale code after a deploy. Fix: version check + gentle reload prompt.**

## 7. Predict behavior
**Partial.** prewarmSignaling() on boot (evidence: socket.ts). Honest gaps:
- G2 above (lazy-chunk prefetch on intent signals).
- G4: no prefetch of the receive surface when the user's device is a phone arriving from a shared link (strong prediction signal — the link itself is the intent).
- G5: QR/link pre-generation — the send flow could prepare the room envelope BEFORE the user picks files, collapsing the tap-send roundtrips (measured 3959ms cold). This is the biggest measured prediction win available.

## Ranked actions
1. G5 — predictive room envelope (kills the biggest measured wait)
2. G2 — intent-driven chunk prefetch (cheap, broad)
3. G3 — versioned update prompt
4. G1 — residual dead-zone physics (hard)
5. G4 — link-arrival receive prefetch

## Circles scoping note (discovery audit S2)

The circle plumbing (`src/lib/circle/` — pairing, seal, inbox, outbox, items, push, pqc) is a complete trusted-circle sharing fabric: persistent device groups with asynchronous item exchange. Its user-facing form today is partial: Hop ("My devices — link once, send any time") exposes the pairing half, reachable in 2 taps. The circle as a *shared space with an inbox/outbox* has no surface at all — that is the audit's "unreachable" truth.

Surfacing it is a product-design program, not a row addition: what a circle IS for a stranger (a persistent trusted group? a family? your own devices?), how items flow, what the empty state teaches. Scoped honestly for the campaigns ahead rather than half-shipped.
