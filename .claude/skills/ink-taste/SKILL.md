---
name: ink-taste
description: >-
  Build interface chrome in Ink: bars and panels of one body of ink (paper in light mode,
  graphite in dark), white type, vivid colour only in icons, parts that pour out of each other
  on liquid joins, light held inside the material, springs with weight. Use when creating or
  restyling navigation, breadcrumbs, menus, popovers, tab bars, command bars or any floating
  control in this style, or when someone asks for "Ink", "graphite", "liquid", "poured" or "dark
  chrome that feels like one object". Triggers on: graphite toolbar, ink, liquid menu,
  breadcrumb, popover that pours, gooey join, dark floating nav, vivid icons.
---

# Ink

**Load `taste` alongside this skill.** `taste` owns the build procedure, the rules that hold in every style and the final review; this skill owns the look. Where they disagree on a value, this skill wins.

One idea carries the style: **the chrome is one body of ink**, paper in light mode and graphite in dark. A bar, the panel that hangs off it and the thread that joins them are the same liquid, so nothing appears from nowhere: a panel pours out of the thing you pointed at and drains back into it. White type sits on the ink; colour lives only in the icons.

Exact values are in [references/recipes.md](references/recipes.md). Motion is in [references/motion.md](references/motion.md). `assets/ink.ts` renders the liquid (WebGL2, one draw call); `assets/path.tsx` is a complete working example; it takes the project's icon pack as an `icons` prop, and `assets/ink.css` holds the `@theme` names it uses. Reuse them rather than re-deriving the material per screen.

## Your copy

Made in the taste studio ([open it](https://taste.kshv.me/studio/ink)). These picks sit on top of Ink. Where they disagree with anything below, they win.

- **Tokens.** `assets/theme.css` holds every value as a CSS variable on `:root`, with light and dark sets, and styles ui-sdk's parts by their `data-slot` attributes. Import it once at the app root, before your own styles. Read values from its `--t-*` variables; never restate one in a component.
- **Base colour: Neutral.** Pure neutral greys, no tint, for page, surfaces, wells, lines and text.
- **Theme: Mono.** No hue: the theme is the text colour, black on light and white on dark. It is the one colour for the current choice and the primary action. Icons keep their own vivid hues; the theme never tints a surface or text. Use `var(--t-accent)`, and `var(--t-accent-ink)` for text in the theme colour.
- **Charts: Spectrum.** `--t-chart-1` to `--t-chart-5`, in that order: five distinct hues: blue, green, orange, violet, rose.
- **Type.** Headings in Inter and body text too. Load it with the project's font loader; `--t-head-font` and `--t-font` name it.
- **Icons: Lucide, regular** (`lucide-react`). Stroke width 1.8 on every icon. Every icon goes through one `Icon` wrapper, so the pack and its style change in one place. One pack, one style.
- **Radius: Default.** Cards 14px, controls 10px. Nested radii stay concentric (outer radius − gap).
- **Menus: Solid.** Menus, selects and popovers are opaque.
- **Menu accent: Subtle.** The highlighted item and the current nav row take a one-step tint; text stays the ink colour.

## 1. Is it ink?

```
Is the element chrome the user drives (navigation, a menu, a bar of tools, a popover)?
├── Yes → ink
│   ├── It floats over content         → a bar of ink, radius 10 on 36px
│   ├── It comes out of another part   → pour it from that part on a neck (section 4)
│   └── It sits beside a sibling       → touching: flush with an engraved seam
│                                        apart: joined by a thread that thins as it stretches
└── No → it isn't ink
    ├── Page and content surfaces stay the page's own colour (white or near-black), never tinted
    └── Content cards, text, tables: plain; Ink is for chrome
```

Why: ink on everything turns a calm page into a dark wall. The material earns its weight only where hands go.

## 2. The surface

- **Dark: graphite**, `#1b1c1f`. **Light: paper**, `#fdfdfd`, drawn by its edge: a ring darker all round (black 9%), faint shade pooled at the bottom, a soft drop. Never graphite chrome on a light page (it reads as a hole, or broken), never pure black.
- One hairline of light along the top edge and a faint ring all round; soft inner light just inside the top; inner shade pooled at the bottom. A neutral soft drop shadow below.
- Radius 10px on 36px controls, 12px on panels. Never fully round: pill ends read as bubbly.
- **Never:** gloss bands, glows, coloured shadows, gradients across the surface, bevel rings. All tried, all rejected as noisy. The detail lives in the material, not in extra elements.

## 3. Type and colour

- Names are one neutral: white on graphite, `#0b0b0d` on paper (others 72% on paper). Current item 100%, other items 88%, secondary rows 65%, meta 50%.
- 13.5px, weight 500, tracking −0.01em. **Weight never changes on interaction**: a bolder hover makes the row jump.
- Colour lives in icons only: distinct vivid named hues (orange, pink, yellow, red, violet, blue, green, cyan) in OKLCH near the gamut edge, each light enough to read on graphite. Not a gradient ramp, never on a surface, never on text.
- Each sibling gets its own hue. Two adjacent icons in the same hue read as a mistake.

## 4. Liquid continuity

Every part comes from somewhere and goes back there.

- **Panels hang off their trigger on a neck.** The panel grows down out of the trigger's bottom edge, pulls away to a 9px gap while a neck of ink still joins them, and the neck slides along the panel's top edge to stay under the trigger. Closing reverses it: the panel draws back up into the trigger.
- **Neighbours join by threads.** Touching parts sit flush with an engraved seam. When they part (on hover, to make room), a fine thread stays between them and thins as it stretches. A thread never snaps visibly; it thins to 1.2px and never below.
- **Going deeper pours, going up drains.** A new level pours out of its parent; leaving a level drinks it back, a droplet running down the thread into where it came from.
- The hovered thing changes one shade (lighter on graphite, darker on paper), and anything poured from it shares the tone, so the eye sees they are one object.

Why: the joins are the signature. A panel that fades in at a fixed spot is ordinary chrome; one that pours from what you pointed at explains itself.

## 5. Details that earn their place

- One highlight slides between rows; it never blinks from one to the next.
- Chevrons only where there is more inside.
- Rows settle in staggered (80ms apart) when a panel opens.
- Nothing slides out from under the cursor. Hover may reveal (a crumb spelling out its name, the bar parting), but what hangs off it stays anchored: panels keep a stable edge and only the neck moves.
- Left-aligned content grows to the right.

## 6. Motion

Springs, never tweens: critically damped (c = 2√k), no visible overshoot; if you can see one, raise c. Widths and positions k 420 / c 34; openings k 300 / c 30; the panel's drop k 260 / c 24 opening and k 420 / c 36 closing. The full table is in [references/motion.md](references/motion.md). Every changing number rolls (blur digit roll), never swaps.

## 7. Light and dark

Ink is paper in light mode and graphite in dark; `createInk(canvas)` picks from the page (`data-theme` on `<html>`, else the system). On paper, icon hues drop 0.1 lightness. A fill marking the one selected thing (a switch knob) may stay graphite: pass `"graphite"`. On a light page it casts its soft drop; on a dark page it lifts off the frame by being lighter than the page and casts no shadow (the renderer's `dark` flag). Page colours come from tokens with a dark value; the ink and icon hues need none.

## 8. Build

1. Find the one piece of chrome the screen depends on (the path, the command bar). Build that in ink first, with the real content of the product, not lorem.
2. Draw the ink with `assets/ink.ts`: boxes for parts, threads between them, beads for droplets. Text and icons stay DOM on top, positioned from the same springs.
3. Let ui-sdk (or the platform) own focus, keyboard and ARIA. Every crumb or item is a real button; focus opens what hover opens.
4. Pair every travel with `prefers-reduced-motion`: snap positions, keep fades.
5. Check it on a light page and a dark page before calling it done.

## Review

Answer yes or no. A "no" is a fix.

- [ ] Only chrome is ink; page and content surfaces keep the page's own colour
- [ ] Every panel pours out of its trigger on a neck, and drains back into it
- [ ] No gloss, glow, coloured shadow or gradient on any surface
- [ ] Colour appears in icons only, and no two adjacent icons share a hue
- [ ] Weight and size are unchanged on hover and selection
- [ ] Every spring is critically damped; every changing number rolls
- [ ] It was checked on a light page and a dark page
- [ ] `prefers-reduced-motion` snaps travel and keeps fades

<!-- common:start (from common.md, run scripts/sync-common.mjs) -->
## Common rules

These hold in every design and every style.

- **Text is a cost.** Each word has to change what the reader does or knows. Fewer is the default. A title needs no sub-label, a section no intro, a control no caption. Models fill space with labels because a label is cheap and looks like design; readers skip all of it, and it buries the lines that matter.
- **Never write** an eyebrow above a title, a tagline or slogan, a sentence that explains what the screen already shows, "Learn more", "Get started", "Welcome back!", an exclamation mark or an em dash. Sentence case only.
- **No card highlights.** No accent left border, tinted header band, glow or "featured" ring to mark one card. Mark importance with position, size, or one value in colour.
- **No decorative gradients.** Not on a page, text, button, badge or icon tile. A gradient that does a job (a fade mask over clipped content) is fine.
- **Typeface and icon pack are the user's.** Use the project's. If it has none, offer options (the taste skill's type-and-icons reference lists them), recommend one, and keep to one family and one pack. Take icons as a prop or through one wrapper so the pack can change in one place.
- **Tailwind: named utilities, no arbitrary values.** Before typing `[…]`: a scale utility (`p-0.75`, `min-w-28`, `rounded-lg`), then a theme token, then a new `@theme` token with a name that says what it is. Then run `npx @tailwindcss/cli canonicalize` from the project.
<!-- common:end -->

## Never

- Coloured surfaces, gradient backgrounds, purple-to-pink anything.
- Glows, gloss bands, coloured shadows.
- A panel that appears somewhere other than out of its trigger.
- Weight or size changes on hover; parts that move away from the cursor.
- Decorative icons. An icon must depict its label's meaning.
- Shipping a half-finished component. Three polished parts beat ten uneven ones.
