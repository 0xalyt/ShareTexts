# Interaction

## Hover never moves

Hover may **reveal**: a breadcrumb step spells out its name, a bar parts on threads, a chevron nudges 2px, a row lifts a shade. Hover must **not push away** what's attached to it (the card or popup hanging underneath) or drag the whole control out of its column.

Why: an invite card slid sideways as hovered steps widened, and pinning made the trail grow left out of its column ("bad ux… as if it's troubling"). Then freezing the bar entirely overcorrected; the user wanted the reveal back: "keep the mail popup where it is but we can ofc open the nested breadcrumb/reveal".

How:
- Anchor attached panels to a stable edge (the column). Only the neck slides to the hovered item.
- Left-aligned content grows to the right.
- Nothing slides out from under the cursor: the item the pointer arrived on is pinned while the pointer stays.
- The hovered thing lifts a shade; anything poured from it shares the tone.
- Never lift one part of a flush bar.

## Switches

```
How many states?
├── 1 (on/off), e.g. "Taste" → ui-sdk Switch, graphite when checked
├── 2–4 visible options → ui-sdk SegmentedControl, indicator drawn as a graphite knob in a light well
└── more → Select or Radio
```

- In another design system, use its segmented control and give the indicator real material (a raised surface that slides, in a recessed well). The graphite knob below is the house style.
- **Never flat black segmented tabs.** They were rejected for "something nicer".
- The knob carries the word and an icon that depicts it. Checked text white; unchecked `--ink3`, hovering it darkens to `--ink2`; the icon fades to 70% when unchecked.
- The knob pours across (leading edge stiffer spring, trailing edge softer) — see [motion.md](motion.md#liquid-continuity).
- Arrow keys move the selection; one tab stop (ui-sdk gives you this).

Reference implementation (from the Unslop design, two options; three works the same with `KW = (TW − IN·2) / n`):

```tsx
const L = sp(at0), R = sp(at0 + KW)
const frame = (now) => {
  const l = IN + target * KW
  const right = l > L.x + 0.5, left = l < L.x - 0.5
  const kl = left ? 420 : right ? 170 : 300
  const kr = right ? 420 : left ? 170 : 300
  let moving = spring(L, l, kl, 2 * Math.sqrt(kl), dt)
  moving = spring(R, l + KW, kr, 2 * Math.sqrt(kr), dt) || moving
  ink.draw({ ink: [rect(PAD + L.x, PAD + IN, R.x - L.x, TH - IN * 2, 9)] })
}
```

## Merge, don't collide

The craft bar is **Squeeze**: a price-range filter whose graphite thumbs carry their own prices and, when squeezed together, melt into one "$120 – 140" pill — the second `$` drains away, a dash rises at the join, the fill between thumbs is grabbable ink, the histogram splits at the exact thumb x, and digits roll in the direction of change. The user: "oh fuck yeah that's the spirit."

The principle: **find the place where the eye and hand already are and put the data there.** When two things would overlap, design the merged state instead of avoiding it.

- Thumbs and knobs carry their value (no separate readout to look away to).
- The value sits on the control that sets it.
- When labels would collide, they fuse into one reading.
- Every component has one real insight at the point of interaction, set in a real product flow, plus many small finished details (keyboard, dark mode, empty/max/disabled).

## Popovers and panels

- Appear right at their trigger and stay small. Never a big panel somewhere else.
- Lists close up around the selected item; no gap where it was.
- Chevrons only where there's more inside.

## Settings

A toggle with a sentence explaining what it does becomes **the choices the sentence was describing**: "Email notifications — Receive emails about important updates" → a segmented control `Mentions | All | Off` with the outcome under it that updates as you pick ("About 4 a week, only when someone needs you").

## Empty states

The empty state is the first step itself, not a description of emptiness. "No projects yet. Get started by creating your first project" with a dashed box and a big button → "Start your first project" with a name field whose action sits inside its end, and "or start from" templates as chips. The confirmation replaces the hint line in place.

## Alerts

Name the thing, the date and the fix; draw why it's urgent. "⚠️ Important Notice: Your payment method is about to expire" → "Visa ending 4242 · Team plan, $48 a month" with a runway from today to the renewal where the card's expiry falls first, one amber pill ("6 days left"), and `Update card` / `Remind me Friday` (the snooze pins a dot on the same runway).

## Controls a real system couldn't have

Don't add them. No "skip to the end" on a running review, no fake progress. Model the real pipeline, including failure paths.

## Keyboard and focus

- Focus ring: `outline: 2px solid var(--accent-ring); outline-offset: 2px` on `:focus-visible`.
- Every control reachable and operable by keyboard. ui-sdk components already are; your primitives must use `createRovingFocus` or the right `focus` mode.

## Sound

Only at one or two moments that matter (opening, the thing landing). Start from zero sounds and add only where silence feels wrong. Material matches the object. No success chimes, no hover ticks, no per-item clacks. "Too much audio, audio should be used tastefully."
