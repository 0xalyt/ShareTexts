# Surfaces and colour

Detail lives in the material, not in extra elements. "Super clean, minimal, professional."

## Principles (any design system)

Apply these through whatever tokens the project uses.

- **The page background is its plain base colour.** No gradients, tints, grids, dots, blobs or noise behind content.
- **A card's edge is a hairline ring in the shadow stack, plus one soft shadow.** Not a `border` with a hard `shadow-sm`, not a floating `shadow-xl`. If the system's own card has a border, keep the system's card and drop the extra shadow.
- **Nested radii nest:** inner radius = outer radius − the gap between them.
- **One primary control per view**, visibly the strongest thing on it, in the system's primary colour. Everything else is quieter: a secondary surface, or a link.
- **Colour is spent, not sprayed:** neutral ink for text and chrome; colour on icons, on one accent element, and on values by meaning (good, bad, urgent). Never a gradient, never a glow.
- **Colour by meaning, not by sign.** A review time going down is good, so it's green.
- **Every colour has a dark value.** Check every component in dark mode.
- **Textures, if any, stay at a few percent of contrast.**

Everything below is **House style**: use it only when the user chose Keshav's house style in step 0.

## House style: page background

Always plain white in light mode and the plain dark base in dark mode. Never a gradient, a tint, a dotted or lined grid, a radial mask, a blurred blob, or a noise layer behind content.

Why: a light-blue gradient frame was "tacky… never do that please", and the flat blue that replaced it got the same verdict. The faint grid with a radial mask sits behind every generated hero; it reads as template.

Surfaces *inside* the page (a code block, a well, a card) may have their own colour.

## House style: cards

```
background: var(--card)            /* #fff · dark #18191c */
border-radius: 16px                /* 14–16 on cards, 12 on panels, 10 on 34–40px controls */
box-shadow:
  0 0 0 1px var(--hair),           /* rgb(9 9 11 / .08) · dark rgb(255 255 255 / .08) */
  0 1px 2px rgb(0 0 0 / .04),
  0 12px 32px -16px rgb(0 0 0 / .22);
```

- The edge is a 1px **ring** in the shadow stack, never a `border` with a hex grey. A ring doesn't change layout and interpolates when the card morphs.
- Never `border` + `shadow-sm` (that's shadcn's Card, the 2026 default). Never `shadow-xl` drop shadows that read as floating paper.
- Nested radius: inner = outer − padding.
- Cards sharing a row are tightened to their content. See [layout.md](layout.md#no-dead-bands).

## House style: graphite ink (primary controls, knobs, handles)

The Trail material. Use it for the primary button, switch knobs, slider thumbs, the selected item of a segmented control, menus and popovers that belong to a control.

- Fill `#1b1c1f` (shader `vec3(0.106, 0.11, 0.122)`). **Never `#000`.** Pure black looks flat and cheap next to it.
- A hairline of light along the top edge, a faint ring all round, soft light just inside the top edge, inner shade pooled at the bottom, neutral soft drop shadow.
- No gloss bands, glows, coloured shadows or gradients on the ink.
- Radius ~10px on 36px controls, ~12px on panels. Not pill-round, not bubbly.
- Text on ink is white. Current item 100%, others ~88%, secondary rows ~65%, meta ~50%.

CSS version for a button:

```css
.gbtn {
  background: var(--g);            /* light-dark(#1b1c1f, #ececee) */
  color: var(--g-fg);              /* light-dark(#fff, #111113) */
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / .13),
    inset 0 -4px 6px -3px light-dark(rgb(0 0 0 / .35), rgb(0 0 0 / .1)),
    0 0 0 1px light-dark(rgb(0 0 0 / .9), rgb(255 255 255 / .07)),
    0 1px 2px rgb(0 0 0 / .14),
    0 4px 10px -3px rgb(0 0 0 / .22);
  transition: background-color 160ms ease, translate 120ms ease;
}
.gbtn:hover  { background: var(--g-hover); }   /* light-dark(#28292e, #fff) */
.gbtn:active { translate: 0 1px; }
.gbtn:disabled { background: var(--well); color: var(--ink4); box-shadow: inset 0 0 0 1px var(--hair); }
```

On dark, the primary turns light so it still leads.

For knobs that must stretch, pour, or melt into neighbours, use the WebGL ink in `assets/ink.ts` (signed-distance boxes, threads and beads blended into one body). Text and icons stay DOM on top.

## House style: wells

The light recess a knob or segmented control sits in: `background: var(--well)` (`#f4f4f5` · dark `#232428`), `inset 0 0 0 1px var(--hair), inset 0 1px 2px rgb(0 0 0 / .05)`, radius 12px around a 9px knob with 4px inset.

## House style: colour

Colour is spent, not sprayed.

1. **Text and chrome are near-black and cool greys.** Ink scale: `--ink #0b0b0d`, `--ink2 #3f3f46`, `--ink3 #71717a`, `--ink4 #a1a1aa` (dark: `#f4f4f5`, `#c4c4ca`, `#8f9099`, `#5d5e66`).
2. **Colour lives in icons.** Distinct vivid hues in OKLCH near the gamut edge — orange, pink, yellow, red, violet, blue, green, cyan. On graphite use the full values; on white use a step darker so they hold:

   | Hue    | On graphite / dark     | On white                 |
   | ------ | ---------------------- | ------------------------ |
   | blue   | `oklch(0.7 0.19 255)`  | `oklch(0.6 0.2 255)`     |
   | green  | `oklch(0.79 0.21 148)` | `oklch(0.64 0.19 148)`   |
   | orange | `oklch(0.76 0.19 52)`  | `oklch(0.68 0.19 52)`    |
   | violet | `oklch(0.68 0.22 298)` | `oklch(0.58 0.22 298)`   |
   | red    | `oklch(0.67 0.23 27)`  | `oklch(0.6 0.22 27)`     |
   | yellow | `oklch(0.87 0.18 92)`  |                          |
   | cyan   | `oklch(0.8 0.15 212)`  |                          |
   | pink   | `oklch(0.72 0.22 352)` |                          |

   Each icon gets one distinct hue. Not a gradient ramp. Not on surfaces.
3. **One accent:** cobalt, `oklch(0.53 0.2 260)` light / `oklch(0.74 0.15 255)` dark, with a soft (`/0.08`) and ring (`/0.28`) variant. Spend it on one or two things: a "New" pill, a p95 line, a focused field ring, the hovered bar.
4. **Colour by meaning.** Good is green, bad is red, urgent is amber — judged by what the number means, not its sign. Faster review time going down is green, not red.
5. **Blue is an accent, not a wash.** An all-cobalt page "looks very blue". Body type stays near-black.
6. **Cool, never warm.** Shades of blue and cool grey; tint shadows blue if tinted at all (`rgb(15 30 60 / a)`). No creams, browns, kraft, rust or brass — "can we just not do that please? use shades of blue man please cooler tones."
7. **Textures stay light.** Any grain or paper texture is a few percent of contrast. Heavy noise "looks super dark and gritty".

## House style: dark mode

Every colour needs a dark value: `light-dark(a, b)` in CSS. Ink lifts off a dark base and casts no shadow. Hairlines become `rgb(255 255 255 / .08)`. Check every component in dark before calling it done.

## Never

- Gradients on buttons, text (`bg-clip-text`), icon tiles, badges, or backgrounds.
- Glassmorphism panels (`backdrop-blur` + white/20) as decoration.
- Indigo/violet/fuchsia as the brand by default.
- `box-shadow` with blur and a hue anywhere (glows, coloured button shadows like `0 10px 24px -6px rgb(99 70 229 / .55)`).
- Dashed borders as an empty state.
- A coloured left border as emphasis (it becomes a ring or a pill — see the slop catalogue).
