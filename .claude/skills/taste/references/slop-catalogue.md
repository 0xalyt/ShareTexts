# The slop catalogue

Slop isn't wrong about the UX. An eyebrow wants to announce something; an accent border wants to mark what matters; a sub-label wants to explain; a stat card wants a comparison. It says it the louder, older or vaguer way. **The fix keeps the intent and changes the expression.** Never just delete a slop element: ask what it was reaching for, then give that a better form.

Two generations. Learn both; the second is the one you will produce by default.

The fixes below are written in the house style (graphite, cobalt). In another design system, make the same move with its tokens: the eyebrow still becomes a changelog link, the left border still becomes a ring, the stat cards still fuse into one bar.

## Spot it fast

```
Looking at a component. Does it have…
├── a gradient (bg, text, button, tile) or a glow?                → 2024 slop
├── an icon in a tile / circle / bordered square?                → slop (both years)
├── a muted sentence under every title?                          → slop (both years)
├── a tracked uppercase or pill "eyebrow" above the headline?     → slop (both years)
├── a border + shadow-sm card around every group?               → 2026 slop
├── one card per number, each saying "from last month"?          → slop (both years)
├── Get started / Book a demo / Learn more / View report?        → slop (both years)
├── a coloured left border for emphasis?                          → 2024 slop
├── a dashed box empty state with an icon in a circle?           → slop (both years)
├── Geist + tracking-tight + zinc + muted-foreground everywhere? → 2026 slop
└── Inter + Plus Jakarta 800 + indigo→purple?                    → 2024 slop
```

## 2024 slop: the stereotype

Inter body, Plus Jakarta 800 headlines, leading 1.75, indigo→purple→pink gradients, emoji, glassmorphism, Lucide outlines.

| Slop element | What it was reaching for | Taste fix |
| --- | --- | --- |
| Uppercase tracked eyebrow pill "🚀 INTRODUCING MARGIN AI ✨" | Announce what's new | A changelog link that says *what* is new: `[New] Margin now reads your whole repo ›`, a white pill with a hairline ring, cobalt "New" chip, chevron that nudges on hover |
| Gradient-text headline in Title Case | Emphasis | One plain claim in the project's typeface at 600, tight tracking: "Catch bugs before your reviewer does." |
| Grey paragraph of hype | Explain the product | One sentence of what it does, `--ink3`, leading 1.5 |
| Gradient "Get Started Free →" with a coloured drop shadow | The primary action | Graphite ink button named for the real first step: `Try it on a PR` |
| Bordered "Learn More" | A second path | A quiet underlined link to proof: `Read a real review ›` |
| "✓ No credit card required ✓ Cancel anytime" | Reduce risk | Delete. The product shown is the reassurance. |
| Gradient blob with a brain icon, "AI-Powered" glass chip, "+127% Productivity Boost 🔥" | Show the product | The product itself: a cropped pull request, the changed line highlighted, the AI's comment hanging off line 40 on a hairline, masked to fade |
| Dotted grid behind the hero | Texture, depth | Delete. White. |
| Feature card: 4px indigo **left border** | Mark this one as important | The border sweeps out into a 1px ring round the card, or into one accent pill inside it |
| 48px gradient **icon tile** above the title | Make the feature scannable | An 18px duotone glyph beside its label, coloured by its own hue |
| "NEW" gradient badge in the corner | Freshness | The real change as a pill: `−62% since v3` |
| "Lightning‑Fast Performance" + paragraph + ✓ bullets + "Learn more →" | Prove speed | Measure it: `140 ms` in Flow, "p95 across 2.1M requests this week", a histogram you can hover (each bar's share and range in the caption), the p95 line in cobalt, the v3 distribution as a dashed ghost |
| Yellow box, 4px yellow left border, "⚠️ Important Notice" | Urgency | The left border travels into one amber pill (`6 days left`); the card names the Visa ending 4242 and the plan; a runway shows the card expires before the renewal; actions `Update card` / `Remind me Friday` |
| Dashed-border empty state, icon in a circle, "+ Create Project" | Get the user started | The first step itself: a field with the action inside its end, the circle shrinks into the field's leading icon, templates as chips |
| Settings: icon tile + "Notification Preferences" + "Manage how you receive notifications." + toggles each with a sentence | Explain each toggle | Title "Notifications"; each toggle's track stretches into the choices the sentence described (`Mentions / All / Off`), the knob becomes the thumb, the outcome updates under it |
| Three stat cards: UPPERCASE LABEL, icon in a circle, number, "↑ +20.1% from last month", "View Report →" | Compare performance | One flush bar with seams; comparison said once above; each figure in Flow beside its delta pill; a sparkline you can scrub; delta coloured by meaning |

## 2026 slop: a strong model with no direction

What a strong model builds today with no skill and no direction: competent, current, generic. **Nothing is broken; nothing is decided.** This is the one you'll produce unless you follow this skill.

shadcn `Card` everywhere (1px `#e4e4e7` border + `shadow-sm`, `rounded-xl`), Geist, zinc, `text-muted-foreground` description under every title, `tracking-tight` headings, Lucide icons in bordered `bg-muted` squares, primary `#18181b`, "Get started" + "Book a demo", every number in its own card.

| Slop element | Taste fix |
| --- | --- |
| Hero as a bordered Card on a faint masked grid | A white surface with a hairline ring and float shadow; no grid |
| Badge "✨ New · Introducing Margin 2.0 →" | Changelog link saying what changed |
| "AI code review that understands your codebase" (Geist 600, −0.025em, leading 1.15) | A claim in the project's typeface: "Catch bugs before your reviewer does." |
| Muted paragraph "…with full codebase context, catching bugs and security issues before they ship." | One concrete sentence about what it does and for whom |
| `Get started →` (`#18181b`, rounded-md) + `Book a demo` outline | `Try it on a PR` in graphite ink + `Read a real review ›` link |
| "Preview" card assembled from Card parts: icon box, "PR #4127 / Fix retry logic", green "Reviewed" badge, three check rows ("No security issues / Scanned 14 files"), "Review completed in 42s · View details" | It *describes* the product. Show the product: the diff and the comment. |
| Feature card: icon in a bordered `bg-muted` square, "New" badge, "Lightning-fast cold starts", muted description, "140ms p95 latency", "62% faster than v3", divider, "View benchmarks →" | Label `Cold start` beside a gauge glyph, the number in Flow, the caption, the distribution, one pill for the change |
| Amber Alert component: icon, "Payment method expiring soon", muted description, outline "Update payment method" | Name, plan, runway, amber pill, graphite `Update card`, quiet `Remind me Friday` |
| Empty state: circle icon, "No projects yet", "Create your first project to get started.", `+ New project` | First step itself |
| Settings card: "Notifications" / "Choose how you want to be notified." / divider / switch rows each with a description | Segmented outcomes |
| Three dashboard cards, `gap-4`: "Pull requests reviewed" + icon right, number, "+20.1% from last month" | One flush bar, Flow numbers, sparkline, delta pill in the same row |

## Fix procedure for any slop component

1. Name each slop element and write what it was reaching for (one line each).
2. For each intent, pick the better form from the tables above. If none fits, apply the general rule: data at the point of interaction, colour by meaning, outcome-first copy.
3. Rebuild the component on ui-sdk parts.
4. Run the SKILL.md review checklist.
5. If the user asked for a before/after, keep the slop version, make each surviving element *one element with two looks*, and play the scored pass from [motion.md](motion.md#beforeafter-is-a-scored-pass).

## A parody of slop gets full polish

When you draw slop on purpose (for a comparison, a gag), render it as carefully as the tasteful side — real fonts, real shadows, real layout. The joke is a pointed dig at the decisions, not a page that looks broken or silly. A gag built with flat 2D fills "doesn't look that nice, feels very funny… not just a parody it's supposed to be a dig".
