# Layout and spacing

## Fit the view

A showcase frame fits a laptop browser at 100%: about **1120 × 750 css px** at most. Designs are viewed and recorded full-frame; anything below the fold is lost.

When it doesn't fit, cut components — never grow the frame. Cut the ones the user hasn't praised first; never cut a praised one. (The empty state and the alert were brought back after a cut because they were "worth it".)

Landing pages scroll, but each section is designed to be read in one screen.

## No dead bands

Cards sharing a row never keep an empty band to match a neighbour's height. Why: "that whitespace feels too much needs to be tightened and used appropriately" — a dead band reads as unused space, not calm.

```
A card in a row is shorter than its neighbours.
├── Can the row's height come down to the tallest content? → tighten the row
├── Is there content that belongs here and earns its place (a timeline under an alert)? → add it
└── Otherwise → change the grid (span, stack), never pad
```

## Values and badges

A value and its badge or delta pill sit in **one flex row with an 8px gap**, pinned to a shared baseline with what's beside it (e.g. a sparkline's foot). Never two absolutely positioned pieces. Why: rolling numbers change width, so separately placed pieces collide ("align this nicely please").

```tsx
<div className="flex items-center gap-2">
  <Flow value={n} className="text-[30px] font-semibold tracking-[-0.03em] tabular-nums" />
  <span className="rounded-full px-1.5 py-[2px] text-[11.5px] font-medium">↑ 20%</span>
</div>
```

## Stats

Never one card per number. Several figures that share a comparison become **one flush bar** split by hairline seams, with the comparison said once above it ("November so far, against the same days in October"). Each figure gets the shape of its period (a sparkline) and its own hover readout.

Never lift one segment of a flush bar on hover — the lighter part makes a notch at the seam ("baddd").

## Hero

Not two columns of copy left / decorative blob right. The copy sits on top, and the product itself (a real cropped screen, a pull request with the comment on it) sits under or beside it, masked to fade. The slot where a generated hero puts a blob or a "preview" card is where the real product goes.

## Spacing scale

- Card padding 20px; 16px on compact cards.
- Gap between a title and its row: 12–16px. Between rows in a settings list: one hairline divider, not cards per row.
- Buttons in a pair: 8px apart. The secondary is a quiet link, not a second outlined button.
- Controls: 34–40px tall. Fields 40px with an 11px radius.

## Lead with the result

Dense designs open on the most useful result, with one plain sentence, the hero visual and short outcome-first labels. Everything else sits behind hover or click. Skip an empty state when it can't hold attention at first glance ("fails to hold me at first glance").
