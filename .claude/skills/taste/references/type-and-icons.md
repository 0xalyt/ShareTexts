# Type and icons

The typeface and the icon pack belong to the project, not to this skill. Settle both in step 0 ([SKILL.md](../SKILL.md#step-0-whose-design-system)); everything below holds whichever you land on.

## Choosing

```
Does the project already use a typeface / icon pack?
├── Yes → use it. One pack, one family. Never add a second.
└── No → ask once, offer the options below, recommend one, then record it in AGENTS.md or DESIGN.md.
```

Why one pack: two packs mean two stroke weights and two grids on one screen, and the mismatch reads as unfinished before anyone can say why.

### Typefaces

| Family | Install | Character |
| --- | --- | --- |
| Allo | `npm i allo-font`, `import "allo-font"` once | Rounded, warm, tight. Graphite house style. |
| Geist | `npm i geist` (or `next/font/google`) | Neutral, technical. Pair with `tracking-normal` on body. |
| Inter | `npm i @fontsource-variable/inter` | Neutral. Safe, and the most common choice, so it says little. |
| Instrument Sans | `npm i @fontsource-variable/instrument-sans` | Narrow, crisp. Dense UI. |
| DM Sans | `npm i @fontsource-variable/dm-sans` | Geometric, friendly. |
| Satoshi | Fontshare download, self-host | Geometric, sharp. |
| System | `font-sans` | Native feel, zero load. A good default for tools. |

Wire it once as a Tailwind theme token (`--font-sans`), never per component.

### Icon packs

| Pack | Install | Style |
| --- | --- | --- |
| Nucleo | `npm i nucleo-ui-essential-fill-duo-18` (licensed sets vary) | Duotone fills on an 18px grid. |
| Hugeicons | `npm i @hugeicons/react @hugeicons/core-free-icons` | Many styles in one family. |
| Radix Icons | `npm i @radix-ui/react-icons` | 15px, small and plain. Dense UI. |
| Phosphor | `npm i @phosphor-icons/react` | Six weights, including duotone. |
| Pika Icons | `npm i @pikaicons/react @pikaicons/core-free` (full set is paid) | Hand-drawn, even rhythm. |
| Tabler | `npm i @tabler/icons-react` | Large set of outlines. |
| Lucide | `npm i lucide-react` | Outlines. The default of every generated UI, so pick it on purpose or not at all. |

Keep the project's icons behind one thin wrapper (`<Icon name="…" />` or an `icons` prop) so swapping a pack is a one-file change. Size to the text beside it, not to the pack's default.

## Type in Tailwind

Express every size, weight, tracking and leading as a named utility. Reach for an `@theme` token only when no utility has the value, then use that token's utility.

| Role | Classes |
| --- | --- |
| Hero headline | `text-4xl sm:text-6xl font-semibold tracking-tight leading-none text-balance` |
| Section title | `text-2xl font-semibold tracking-tight` |
| Card title, row title | `text-base font-semibold` |
| Control and row label | `text-sm font-medium` |
| Body | `text-sm leading-normal text-pretty` (`text-base` for long reading) |
| Secondary line | `text-sm text-muted` (the project's muted colour) |
| Meta, axis | `text-xs` |
| Big number | `text-4xl font-semibold tracking-tight leading-none tabular-nums` |

- **Tracking is for display sizes.** `tracking-tight` on a heading, `tracking-normal` on body and labels. `tracking-tight` on everything is the 2026 generated tell.
- **Leading tight on display, normal on body.** `leading-none` to `leading-tight` for headings, `leading-normal` for body. `leading-relaxed` and looser is the 2024 tell.
- **Weight never changes on interaction.** Hover, selected and current states change colour, not weight; weight shifts width and jitters the row.
- **Numbers are `tabular-nums`.** Anything that updates or lines up in a column.
- **Sentence case everywhere.** No Title Case headlines, no uppercase tracked labels.
- `text-pretty` on paragraphs, `text-balance` on headlines.
- Mono is for code and values, not for UI chrome.

## Tailwind: no arbitrary values

Write the named utility. Before typing `[…]`, check, in order:

1. A scale utility: `p-[3px]` is `p-0.75`; `min-w-[112px]` is `min-w-28`; `rounded-[8px]` is `rounded-lg`. Spacing is any multiple of 0.25 (1 unit = 4px); radii 2/4/6/8/12/16/24px are `xs`/`sm`/`md`/`lg`/`xl`/`2xl`/`3xl`.
2. The project's theme: a token already generates the utility (`--color-brand` gives `bg-brand`).
3. A new `@theme` token with a name that says what it is (`--radius-ctl-10`, `--text-ctl-sm`) and use its utility. Unique names survive projects that redefine the default scale.

Arbitrary values are only for a one-off that genuinely has no name: a pixel-exact offset tied to an asset, or a computed gradient. Then run `npx @tailwindcss/cli canonicalize` on the file. It collapses shorthands, resolves overrides and swaps an arbitrary value for a named one when one exists. Run it from the project, so it reads the project's theme.

## Every icon depicts its label

On every control, the icon shows the label's meaning and makes it quicker to read. Never a decorative icon chosen because it looks nice.

| Label | Right | Wrong |
| --- | --- | --- |
| With taste | eye (having an eye for it) | sparkle, star, wand |
| AI output | sparkle | robot, brain-circuit |
| Email | envelope | bell |
| Push | phone with a badge | bell |
| Cold start | gauge | lightning bolt |
| Bugs caught | bug | shield-check |
| Time to first comment | stopwatch | clock |
| Reviewed | speech bubbles | git branch |

```
Does the icon show what the label means, faster than reading?
├── Yes → keep it, text size, beside the label
└── No
    ├── Is there an icon that does? → use that
    └── No → no icon. A label alone beats a wrong icon.
```

- **Icons never sit in tiles.** No coloured square, bordered square, circle or gradient tile. The icon-in-tile, title, description card is the most recognisable generated pattern of both years.
- **Secondary labels become icons** in dense views, with the words in a `Tooltip`, instead of a grey line under every item.
- A duotone pack's second layer is already faded; don't fade it again.
