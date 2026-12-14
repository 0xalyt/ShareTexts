# Motion

Springs, not tweens. Things have mass, pour out of what they came from, and never bounce on a control.

## Springs have weight

Controls (sliders, knobs, switches, thumbs) use a critically damped spring: **stiffness k 120–420, damping c = 2√k**. No visible overshoot. Why: "too bouncy though need a little mass to it."

```ts
// assets/ink.ts exports this; integrate at 240 Hz substeps.
spring(p, to, k, 2 * Math.sqrt(k), dt)
```

Typical values: knob edge leading 420, trailing 170, resting 300. Slider thumbs 420/41. Row highlight 520/40. Panel body 260/30.

For CSS transitions, bake the same curve into `linear()` with `assets/spring-ease.ts`:

```ts
const springEase = (w: number) => {
  const pts: string[] = []
  for (let i = 0; i <= 48; i++) {
    const t = i / 48
    pts.push(i === 48 ? "1" : (1 - (1 + w * t) * Math.exp(-w * t)).toFixed(4))
  }
  return `linear(${pts.join(", ")})`
}
const SPRING = springEase(8.5) // boxes, colour, radius
const SNAPPY = springEase(10)  // digits, glides
```

Durations: structure changes 1100ms, content 860ms, colour 720ms, type 620ms, small glides 480ms. Hover colour 150–160ms `ease`. Press: `translate: 0 1px`, 120ms.

The one place a little give is right is the digit roll (`bounce: 0.22` in Flow): a number is not a control.

## Liquid continuity

- Things pour out of what they came from: a panel hangs off its trigger on a neck, drains back into it to close.
- A knob moving between options stretches: its leading edge runs ahead on a stiffer spring, the trailing edge catches up on a softer one, so it elongates on the way and gathers when it lands.
- Touching parts sit flush with an engraved seam. Neighbours join on fine threads that thin as they stretch.
- One highlight slides between rows; rows don't each light up on their own.
- Rows settle in staggered as a pour finishes.

## Every number rolls

Every number that changes — counters, stats, prices, hover readouts, timers, remaining counts — uses **`Flow`** from `assets/flow.tsx`: each changed digit slides out blurring while the next slides in, in the direction the number moved; columns are keyed from the right so units stay units, and a column that comes or goes opens its own width. Never a text swap, never a one-off count-up.

```tsx
<Flow value={ms} className="text-[44px] font-semibold tracking-[-0.035em] tabular-nums" />
<Flow value={seconds} format={(s) => `${Math.floor(s / 60)}m ${s % 60}s`} />
```

Use ` ` (non-breaking space) for spaces inside formatted strings. Set `tabular-nums`. It needs `motion` (`motion/react`) and respects reduced motion.

## Text that changes

A caption or label that changes eases in: `opacity 0 → 1`, `blur(3px) → 0`, `translateY(3px) → 0`, ~420ms on SNAPPY, keyed by its text.

## Data arrives

Bars grow off their baseline (`scale: 1 0 → 1`, origin bottom, staggered ~16ms per bar). Lines draw themselves (`stroke-dasharray: 1; pathLength={1}`, 1100ms). Areas bloom in after the line. Never fade a whole chart in at once.

## Before/after is a scored pass

A switch between two versions of a page plays **one scored pass of about 4–6 seconds** with named beats. Every component changes on every beat together, offset only by a small spatial ripple. Never one component after another; never an instant swap.

Why: the user first asked for a longer "process", then rejected a fast swap ("i didnt mean kill the longer animation… all the components should animate together"), and settled on "a well thought cinematic sequence".

The score (times from the click):

| t (ms) | Beat | What happens on every component |
| --- | --- | --- |
| 0–1500 | inspect | A scan line crosses the page. Brackets lock onto each component as it passes; redlines tag each measured part with its current size. |
| 1750 | type | Fonts, icons, leading. |
| 2200 | colour | Gradients drain, the left border sweeps into a ring, dashed boxes fill. |
| 2650 | structure | On a slower, heavier spring (1100ms): tiles shrink, cards fuse, eyebrows settle, sub-labels go. |
| 3500 | content | Copy becomes specific, the product appears, numbers are measured; bars grow, lines draw. |
| 4200 | meaning | Colour by meaning (good/bad). |
| 5500 | outro | Brackets let go, redlines retract. |

- Ripple: ~85ms per column across the page, ~40ms per row, rolling from the side the scan came in.
- Reversing mid-pass picks up from the current beat and runs the beats backwards.
- Each element that survives a fix is **one element** whose box, radius, colour and shadow transition between its two looks (a left border literally sweeps out into the ring). Shadows keep the same count and order on both sides so they interpolate layer by layer.
- Content that exists on only one side swaps with blur-and-rise (leave 200ms, enter 520ms delayed 110ms).
- Reduced motion: durations collapse to ~1ms, swaps to 120ms opacity, scan hidden.

## Annotations have a cause

Redlines, dimension tags and brackets appear **only after a visible cause** (the scan line passing the part, or the element changing) and **re-measure the real element every frame** with `getBoundingClientRect()`, so values tick through every in-between. A tag reads **red while off-target and turns green** on reaching the target. Never hard-code a label's value or position.

Why: pre-placed rulers felt "very random and an afterthought"; the user wanted them tagged "only after the line is passed" and updating "in real-time smoothly".

`assets/redlines.tsx` implements this: give it `RulerSpec[]` (`w`, `h`, `gapX`, `padL`, `text`) that name elements by `data-m` and the tasteful value in px. Under a CSS transform (zoom), divide by `rect.width / el.offsetWidth`.

Redline styling: blue scan `oklch(0.62 0.19 255)` at 70% with a 3px blurred halo, 10px corner brackets at 1.5px, tags 10px mono 600 on red `oklch(0.6 0.22 25)` → green `oklch(0.56 0.15 152)`, 3.5px radius.

## Never

- Bounce or overshoot on a control.
- Fade-in-on-scroll for marketing sections, parallax, scroll hijacking.
- Hover scale on cards, hover lift on a flush segment.
- Animating weight.
- Sequential reveals that make the user wait for content they came for.
- A "skip to the end" control on a running process — it "makes it look it's faked".
