# Ink recipes

Exact values. When the example in `assets/path.tsx` changes, update this file from it; never tune values per screen.

## Surface

| Thing | Value |
|---|---|
| Graphite | `#1b1c1f` (shader `vec3(0.106, 0.110, 0.122)`) |
| Lifted (hover, current) | one shade up, about `#2a2b30` |
| Top hairline | white ~9%, 1px, inside the top edge |
| Ring | white ~4.5%, 1px all round |
| Inner light | `inset 0 10px 14px -10px` white ~5% |
| Inner shade | `inset 0 -10px 14px -10px` black ~40% |
| Drop (light page) | `0 1px 2px` black 14%, `0 14px 32px -12px` black 38% |
| Drop (dark page) | none; the ink lifts off the frame instead |

The same layers as CSS, for chrome that doesn't need the liquid:

```css
.ink, .ink-solid {
  background: #1b1c1f;
  color: #f4f4f5;
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.09),
    inset 0 0 0 1px rgb(255 255 255 / 0.045),
    inset 0 10px 14px -10px rgb(255 255 255 / 0.05),
    inset 0 -10px 14px -10px rgb(0 0 0 / 0.4),
    0 1px 2px rgb(0 0 0 / 0.14),
    0 14px 32px -12px light-dark(rgb(0 0 0 / 0.38), rgb(0 0 0 / 0.7));
}
```

## Sizes

| Thing | Value |
|---|---|
| Bar height | 36 |
| Bar radius | 10 |
| Item padding | 11 left, 14 right |
| Icon | 16, 7px before the label |
| Collapsed crumb | icon + a 17px peek of its name |
| Gap when parted | 16 |
| Panel | 212 wide, rows 32, 6px padding, radius 12 |
| Panel gap under its trigger | 9 |
| Keep from the frame edge | 24 |

## Type

| Role | Value |
|---|---|
| Current item | white 100%, 13.5px / 500, −0.01em |
| Other items | white 88% |
| Secondary rows | white 65% |
| Meta | white 50% |

## Icon hues (on graphite)

```ts
export const HUES = {
  blue: "oklch(0.7 0.19 255)",
  yellow: "oklch(0.87 0.18 92)",
  green: "oklch(0.79 0.21 148)",
  red: "oklch(0.67 0.23 27)",
  violet: "oklch(0.68 0.22 298)",
  orange: "oklch(0.76 0.19 52)",
  cyan: "oklch(0.8 0.15 212)",
  pink: "oklch(0.72 0.22 352)",
};
```

On a white page (icons outside the ink), drop each lightness by about 0.1 so they hold contrast.

## The renderer (`assets/ink.ts`)

```ts
const ink = createInk(canvas);           // null without WebGL2: fall back to the CSS .ink box
ink.resize(width, height);               // css px of the frame
ink.draw({
  ink: [rect(x, y, w, h, 10), thread(ax, ay, bx, by, 6, neckFor(gap)), bead(x, y, 5)],
  lift: [rect(...)],                     // lighter ink inside the body: hover, selection
});
```

- `k` on a shape is how softly it melts into what's before it: ~0 keeps a flush seam, 4–8 pours.
- `neckFor(gap)` gives a thread's waist for a stretch: the farther apart, the finer, never below 1.2px.
- Draw only while a spring is moving; stop the rAF loop when everything has settled.
