# Craft sweep recon — the 16-principle read of the core screens (2026-12-16)

First-pass nudge critique of the shipped screens (phone 390px + desktop 1440px,
production-equivalent local build). Screenshots evidence: captured live, states
audited were home, send, receive, paired-room empty state. Implementation waves
to follow; ordered by severity-to-first-use.

## High-value findings

1. **Nearby card rhythm (2. Grids / 8. Order)** — the card stacks four vertical
   rhythms in 180px: title+toggle row, instruction line, the Quick Share row in
   its own bordered pill (reads as a floating foreign element, not part of the
   card's grid), and the status line. The nested pill should either align to the
   card's content edges exactly or drop its border and use spacing/divider as the
   grouping mechanism.
2. **Hero subcopy rag (1. Typography)** — "No app / or account." breaks the
   sentence's most important claim across lines at phone width. Rewrap or
   rebalance so "No app or account" survives intact — it's the conversion line.
3. **Room empty state vertical placement (2. Grids)** — the ready-to-share block
   floats at ~40% with no compositional relationship to the composer below or the
   header above. Either anchor it to the composer (as a unit that collapses when
   messages arrive) or center it deliberately in the available space.
4. **Capsule row density (8. Order)** — "My devices · Saved items · Spaces" +
   chevron crams three targets into one pill with middot separators. The chevron
   implies expansion while the items are links — one metaphor should win.
5. **Connection status redundancy (4. Communication)** — header shows green dot +
   "Connected" + device name: the dot and the word carry the same fact. Pick the
   word (accessible) and let the dot be decoration, or drop the word in connected
   steady-state.

## Working well (do not regress)

- Primary action hierarchy: one orange Send, one quiet Receive — the screen's one
  job is unmistakable (6. Clarity).
- The instruction-first copy in the nearby card ("Open ShareTexts on your other
  device") — copy doing design work.
- Composer simplicity and the plus/send affordance pairing.
- Type scale discipline — no screen exceeds three sizes per section.

## Method note

Contrast values are estimates from screenshots, not measurements; the sweep's
accessibility pass should run the automated contrast audit before hand-tuning.
Desktop variants of the same screens share the findings except where noted.
