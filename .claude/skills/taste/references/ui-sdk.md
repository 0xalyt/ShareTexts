# ui-sdk is the primitive layer

**First check what the project already uses.** If it has a primitive library (Radix, Base UI, React Aria, or ui-sdk), or a component set built on one (shadcn/ui), build with that: it's part of their design system, and step 0 decided whether to follow it. Apply the taste through their components. Use ui-sdk when you're starting fresh, when the project has no primitives, or when a control it needs isn't covered.

For new work, build on ui-sdk (`@ui-sdk/react`, `@ui-sdk/core`) rather than stock shadcn components. ui-sdk ships the behaviour — keyboard, focus, ARIA, dismissal, forms, server rendering, right to left — and renders no styles. That is exactly the split this taste needs: the behaviour is solved and accessible, and every pixel is still yours to decide.

**Why not shadcn:** a shadcn component arrives with a look already decided (bordered card, `shadow-sm`, `rounded-md`, zinc, muted description). That look is the 2026 default slop in [slop-catalogue.md](slop-catalogue.md). Starting from it means every taste decision is an edit against someone else's defaults, and the defaults leak. Starting from an unstyled ui-sdk part means nothing is on screen you didn't put there. Tailwind, `cn()` and the shadcn CLI for non-behaviour pieces (utilities, tokens) are fine; the controls come from ui-sdk.

Everything below is taken from the ui-sdk docs that ship in the package (`node_modules/@ui-sdk/react/docs/`). It's beta: APIs may change. When this file and the installed docs disagree, the installed docs win.

## Setup

1. React 19 and React DOM 19 or newer. With TypeScript, `@types/react` 19.2.10 or newer.
2. Install both packages so they share one core:

   ```bash
   pnpm add @ui-sdk/react @ui-sdk/core
   ```

3. Declare the ui-sdk cascade layer at the very top of the global stylesheet, above Tailwind. ui-sdk adds a little CSS (keeping closed popups hidden, dimming behind a sheet) into this layer, and declaring it first means your styles always win:

   ```css
   @layer ui-sdk;

   @import "tailwindcss";
   ```

   A CSS Module loads too late to declare it. Keep it in the global stylesheet.

4. **Don't import `@ui-sdk/core/web.css`** unless the user wants ui-sdk's default look. It's someone else's decisions; the chosen design system should style the parts. (If a project already uses it, the docs say to import it after Tailwind with `@import "@ui-sdk/core/web.css" layer(components);`.)
5. Add to the project's `AGENTS.md`: *before using ui-sdk, read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `core.md` by heading, and read `rendering.md` next to it.* Read only the component pages you use; `core.md` is over 300 KB, so search it by heading.
6. No provider. Components that hold state need `"use client"` in Next.js.

## Rules from the docs

- **Import from entries.** `@ui-sdk/react/switch`, `@ui-sdk/react/segmented-control`. There is no root import. Never import `@ui-sdk/core/internal/*`.
- **Nest parts as the component page's Composition shows.** Change a part's element with `render`, never an `as` prop: `<MenuItem render={<a href="/settings" />}>`.
- **Default or controlled.** `defaultValue` / `defaultChecked` / `defaultPressed` / `defaultOpen` to start; `value` + `onValueChange(value, details)` to control. `details` has `reason`, `source` (`keyboard`, `mouse`, `touch`, `pen`, `virtual`, `programmatic`, `agent`), `event`, and `cancel()`. `event.preventDefault()` alone does not cancel.
- **Name every control** with its label part (`FieldLabel`, `DialogTitle`) or `aria-label`.
- **Style from state**: `data-slot` plus state attributes (`data-checked`, `data-pressed`, `data-open`, `data-disabled`, `data-highlighted`, `data-pending`, `data-starting-style`, `data-ending-style`…) and the CSS variables each component lists. Never generated ids, never inline styles for state.
- **Don't hand-roll what ships.** A `div` with `role="listbox" | "menu" | "dialog" | "tablist" | "switch" | "slider" | "radiogroup" | "toolbar" | "tree"` next to an installed ui-sdk package is a bug.
- **Key lists by value or id**, never index.

## Pick the component

| The person needs to                         | Use                                         | Taste note |
| ------------------------------------------- | ------------------------------------------- | ---------- |
| Run an action                               | `Button` (`@ui-sdk/react/button`)           | Graphite ink primary. Return a Promise from `onClick` and it stays `data-pending` until it settles — use that instead of a hand-made loading flag. |
| Turn one setting on or off                  | `Switch` + `SwitchThumb`                    | A single toggle like "Taste on/off" is a plain switch, not tabs. |
| Choose one of 2–4 options, all visible      | `SegmentedControl` + `SegmentedControlIndicator` + items | The indicator becomes the graphite ink knob (see interaction.md). Never flat black tabs. |
| Choose one of a few with descriptions       | `Radio` group                               | Description says the outcome, not the mechanism. |
| Keep a button pressed                       | `Toggle`                                    | Keep the label the same in both states; `aria-pressed` carries it. |
| Pick from a popup list                      | `Select`                                    | Popup hangs off its trigger, stays small. |
| Search and choose                           | `Combobox`; commands → `Command`            | |
| Enter text                                  | `Input` / `Textarea` inside `Field`         | Put the action inside the field's end, not a separate big button. |
| Edit or explore beside a trigger            | `Popover`                                   | Pours out of the trigger; never a big panel elsewhere. |
| Confirm before acting                       | `AlertDialog`                               | |
| Notifications                               | `Toast`                                     | No success chime. |
| A measurement in a range                    | `Meter`; task progress → `Progress`         | Value on the bar, rolled with Flow. |
| Pick a number/range by dragging             | `Slider`                                    | Thumb carries its value; heavy spring. |
| Name a control / short hint                 | `Tooltip`                                   | Secondary labels become icons with a tooltip. |
| Show dated events                           | `Timeline`                                  | |
| Anything else                               | Read `llms.txt`; if nothing fits, define a primitive (below) | |

## Style a ui-sdk part with taste

Tailwind variants read the state attributes directly.

```tsx
"use client"

import { Switch, SwitchThumb } from "@ui-sdk/react/switch"

function TasteSwitch() {
  return (
    <label className="flex items-center gap-2 text-[14px] font-medium text-ink">
      Taste
      <Switch className="relative h-6 w-10 rounded-full bg-zinc-200 transition-colors duration-200 data-checked:bg-[#1b1c1f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600/30">
        <SwitchThumb className="block size-5 translate-x-0.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.15)] transition-transform duration-300 ease-[linear(...)] data-checked:translate-x-[18px]" />
      </Switch>
    </label>
  )
}
```

Replace `linear(...)` with the critically damped spring from `assets/spring-ease.ts`. The docs say to slide the thumb with `translate` on `data-checked` and reverse it under `dir="rtl"`.

`className` and `style` can also be functions of state, and `children` can be a function of state:

```tsx
<Toggle aria-label="Mute">{(state) => (state.pressed ? "Mute on" : "Mute off")}</Toggle>
```

Keep the accessible name stable when content changes.

### Popups enter and leave with state attributes

```tsx
<PopoverContent className="origin-(--transform-origin) transition-[opacity,scale] duration-150 data-starting-style:scale-96 data-starting-style:opacity-0 data-ending-style:scale-96 data-ending-style:opacity-0 motion-reduce:transition-none">
```

Exit styles go on `data-ending-style`; `data-closed` is state only and doesn't keep the element mounted. Popups expose `--anchor-width`, `--available-height` and `--transform-origin`. The ui-sdk layer strips the browser's popover border/padding/background from Popover, Dialog, Drawer, Tooltip and Hover Card; Menu, Select, Combobox and Date Picker keep them, so give those a surface.

### Segmented control → graphite knob

`SegmentedControlIndicator` measures the checked item and exposes `--segmented-control-indicator-left | -top | -width | -height`. Two ways to give it taste:

- **CSS knob:** style the indicator as graphite (`#1b1c1f`, hairline, inner light, radius 9–10px on a 36–40px well), transition `left, width` on the spring ease. Items: white text when `data-checked`, `--ink3` otherwise; weight never changes.
- **Poured ink knob** (preferred for a hero control): keep the indicator unstyled for its measurement and keyboard semantics, and draw the knob with `assets/ink.ts`, driving its left and right edges with two springs so the leading edge runs ahead and the trailing edge catches up (see interaction.md).

Control it with `value` / `onValueChange`; `createSegmentedControlController()` checks an item from outside the tree.

### Button pending

```tsx
<Button onClick={() => startCheckout()} className="gbtn h-10 rounded-[10px] px-4 text-[14px] font-medium">
  <span data-show="idle">Buy for $9.99</span>
  <span data-show="pending">Opening checkout</span>
</Button>
```

```css
[data-slot="button"]:not([data-pending]) [data-show="pending"],
[data-slot="button"][data-pending] [data-show="idle"] { display: none; }
```

## Build a component ui-sdk doesn't ship

Define the behaviour once as a **primitive**, render it with `createParts`, style it from state. Example from the docs — a mute button:

```ts
// lib/mute-button.ts
import { definePrimitive } from "@ui-sdk/core"

const muteButton = definePrimitive({
  name: "mute-button",
  state: () => ({ muted: false }),
  api: (context) => ({
    toggle: () => context.store.set({ muted: !context.store.get().muted }),
  }),
  slots: (slot) => ({
    root: slot({
      attrs: (state) => ({ type: "button", "aria-pressed": String(state.muted) }),
      press: ({ api }) => api.toggle(),
    }),
  }),
})

export { muteButton }
```

```tsx
// components/ui/mute-button.tsx
"use client"
import { createParts } from "@ui-sdk/react/primitive"
import { muteButton } from "@/lib/mute-button"

const { Root: MuteButton } = createParts(muteButton, { root: "button" })
export { MuteButton }
```

The parts:

- `state(options)` — starting state. `api(context)` — methods; `context.store.get()` / `.set()`, `context.options()`.
- `slots: (slot) => ({ … })` — each slot becomes a part. `data-slot` is the primitive name, plus the slot name for non-root slots (`rating-star`).
- Slot fields: `attrs(state, part)` (pure, runs on the server; `""` adds an attribute, `undefined` leaves it off), `state` (what render functions see), `present`, `press` (click, Enter, Space, screen readers), `on` (DOM handlers, user's run first), `bind(el, part)` (browser only, return a cleanup), `props`, `role`, `focus`, `keys`.
- Controlled state: `options` with kinds (`"number"`, `"callback"`…), `controlled: ["value"]`, `sync`, and `createChange(context)` to report changes with a `reason`.
- Composable behaviours from `@ui-sdk/core`: `createRovingFocus`, `createGridFocus`, `createTypeahead`, `createSelection`, `createReorder`, `createPopup` with presets, `animateIn` / `animateOut`, `solveSpring`, `createVelocityTracker` and more. Search `core.md` by heading for the one you need.
- A value as a CSS variable: `attrs: (state) => ({ style: css({ "--volume": `${state.value}%` }) })` — it's in the server HTML too.
- `openAttrs(open)` and `checkedAttrs(checked)` return the conventional `data-open/closed`, `data-checked/unchecked/indeterminate`.

The docs' complete worked example is the star rating in `core.md#complete-primitive` (roving focus, arrow keys, `createChange`). Its React parts are in `rendering.md`; a custom root with `usePrimitive` + `usePart` is in `custom-parts.md`. Plain wrappers with the same `render` prop use `renderElement` and work in Server Components.

Test with `@ui-sdk/core/testing`: `mount`, `checkPattern(root, "radio-group")`, `checkServer`, `checkDirection`.

## Where taste sits on top

ui-sdk owns: element, role, focus, keys, ARIA, form participation, state attributes.
The chosen design system, with this skill's taste applied, owns everything you see and feel — surfaces, type, colour, spacing, motion, copy, and what data sits on the control. Never fight ui-sdk for the behaviour; never let a default decide the look.
