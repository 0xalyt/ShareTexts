# ShareTexts — Design Contract v1.7
Read this before every task. If code and this file disagree, tell the owner; do not guess.

## 0. Working rules (every task)
1. Proof rule: every claim in a report needs proof: a screenshot path, command output or file:line. Write "NOT VERIFIED" for anything you did not check.
2. Read before write: open a file and note in one line what it does before editing it.
3. Small commits, one idea each. After each commit run `npx tsc --noEmit`. Before every push also run `npm run build` and the `scripts/verify-*.mjs` gates for the area you touched.
4. Gates are never deleted or weakened to pass. If a gate is wrong, fix it in the same commit and say why in the message.
5. CSP rule: if an inline <script> in index.html changes, re-pin its sha256 in server.ts, and restart the prod server after rebuilding.
6. Stop and ask the owner only when: a change touches protocol or crypto (src/lib/crypto.ts, PROTOCOL.md, signaling in server.ts or worker/), you want to delete a feature, or two instructions conflict. For anything else make the call and note it in the report.
7. Do not invent numbers, claims or features.
8. Screenshots go to audit/<task>/. Third-party screenshots go to audit/refs/ (git-ignored). Never commit other people's assets.
9. Commands are bash-style. On Windows use your shell's version (PowerShell: `$env:URL="http://localhost:3012"; node scripts/verify-theme.mjs`). Dev server: `npm run dev` (PORT=3012). Production check: `npm run build`, then `NODE_ENV=production PORT=3013 node dist/server.cjs`.
10. Push rules. The owner approved working straight on main: no branches, no PRs, no waiting for approval. Safety net:
 a) At the start of each prompt: `git pull`, then `git tag before-<prompt-id>` and `git push origin before-<prompt-id>`.
 b) Push only finished steps that pass tsc, build and the relevant gates.
 b2) Before every push that changes `src/` or `public/`, `npm run smoke:local` must be green. It builds, boots the real `dist` server on a free port, pairs two browsers, sends a text and a link, and checks the share card against its own origin. A green gate run is not a substitute: gates test pages, the smoke tests the product.
 c) One idea per commit. Push after each finished step, not at the end.
 d) After each push, wait until the live page shows your build marker (meta sharetexts-build — added in P0, stamped by scripts/seo-routes.mjs), then run `node scripts/smoke-live.mjs` and record the result.
 e) If a push breaks the live site: `git revert <sha>`, push at once, write it in the report. Do not debug on live.
11. Every push keeps `npm run verify:bundle` green; a change that spends headroom pays it back in the same push. The entry budget is 180 KB gzip; the working target is **177 KB**, so an ordinary change does not walk the gate to its ceiling — that is how M3's last four commits (179.9 → 180.4 KB) slipped past an independent re-run. `.githooks/pre-push` now runs the gate itself (installed by `npm install` via the `prepare` script, or by `git config core.hooksPath .githooks`). Emergency skip: `SKIP_BUNDLE_HOOK=1 git push`, and say in the report why. `npm run build:analyze` writes `audit/bundle.html` and `audit/bundle.json`.
12. **One radius scale, four values: 8, 12, 16, 24 px** (plus `rounded-full` for pills and circles). Before this rule the app shipped fifteen different corner radii — 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 24, 26, 28, 32, 44 — which is what "every card has its own corner" looks like. Map inward, never outward: 5–10 → 8, 11–15 → 12, 16–18 → 16, 20–44 → 24. `npm run verify:basics` fails if a sixth radius appears on the landing.
13. **One vertical rhythm on long pages: 4 px, and sections breathe in 16/20 steps.** Landing sections are `py-16` (CTA `pt-16 pb-20`), headings sit `mb-8` under their section, and every section shares the page's single content column so their left edges land on the same pixel. "Fix your spacing" is a testable claim: `verify:basics` asserts the rhythm is a multiple of 4 and the edges are within 2 px.
14. A performance commit may not lazy-load anything that paints in the first frame at any supported viewport; the gate that proves it (`npm run verify:room-paint`, part of `verify:layout`) runs before the push. `Suspense fallback={null}` around a first-paint surface is the specific shape that shipped a rail-less 1024 px room in `0ebc470`.
15. Every push that changes `src/` or `public/` runs `npm run verify:layout` in `.githooks/pre-push` — desktop geometry, the sheets, no-flash and the room's first frame. One emergency skip for both hooks: `SKIP_PREPUSH=1 git push`, and say why in the report.

12. Every task ends with a report file (F-number): files changed, proof, NOT VERIFIED list, questions for the owner (max 5, each with your recommendation), what you would do next. No adjectives. Evidence only.

## 1. What we are making
A calm, fast, honest tool for moving things between your own devices. It should feel like Apple made it, with Duolingo's warmth and Blinkit's speed.
Blend rule: Apple = structure, type, restraint, motion. Duolingo = friendly illustration and cheerful feedback. Blinkit = speed, one bold action, a clear next step. Warmth comes from illustration, words and feedback, never from extra decoration on controls.
Personality: calm, quick, friendly, honest. Never loud, techy, corporate or gimmicky.

## 2. Ten taste rules (in priority order)
1. One primary action per screen. It is the only filled orange control on that screen.
2. Task screens (pairing, enter code, connecting, room, space) are clean: no footer, no marketing, no stats, no tips panel.
3. At most 3 visible choices per decision. The rest goes behind "More".
4. Show real UI, not decoration. If a visual is not a real state of the product, remove it.
5. Every screen has designed states: empty, loading, error, offline, success.
6. Feedback within 100 ms. No spinner for work under 300 ms. No entrance animation on first load.
7. Familiar before new: chat bubbles, share sheets, bottom sheets, OTP boxes.
8. Always honest: no fake numbers, no fake urgency, no claim the code cannot prove.
9. Thumb first: on phones the main action sits in the bottom 40% of the screen.
10. Spend the polish on two peak moments: "devices connect" and "it arrived". Everything else stays quiet.

## 3. Colour (source of truth: src/index.css)
Target token names (P1 renames the old ones; values stay): --color-accent, -accent-press, -accent-soft, -accent-ink; -canvas, -band, -raised; -ink, -ink-2, -ink-3; -divider, -line, -line-strong; -success/-soft/-ink, -warning/-soft/-ink, -danger/-soft/-ink.
Light: canvas #fbfbfd · band #f5f5f7 · ink #1d1d1f · ink-2 #6e6e73 · ink-3 #8e8e93 · line rgb(0 0 0 / 0.08) · divider rgb(0 0 0 / 0.08)
Dark: canvas #181818 · band #141414 · raised #262626 · ink #e4e4e4 · ink-2 #888888 (see 17: lightened to #949494 on raised, 4.5:1) · line #333333 · divider #2a2a2a
Accent (brand orange "ember"): #f06413 light, #fb7a2e dark. Press #d9560e. Orange TEXT on light: #b3450b.
Status: success #34c759 (text on light #1d7a35) · warning #ff9500 (text on light #9a5a00) · danger #ff3b30 (text on light #c22e24)
Rules:
- Orange is for the primary button, the logo and one highlight per screen. Never body text or big backgrounds.
- #f06413 on white is only 3.2:1. Small orange text on white must use #b3450b (5.6:1).
- White text on #f06413 is 3.2:1: allowed only for labels 18.7px bold or larger. Smaller labels on orange use ink #1d1d1f (5.2:1).
- ink-3 (#8e8e93) is 3.3:1 on white: decoration, placeholder and disabled only, never informative text.
- Neutrals are true neutrals in both themes. No cream, brown or tinted greys.
- No gradients on UI. No glow shadows. No page-level colour washes.
- Toggle ON = success green, like iOS.

## 4. Type
- Allo is the text face on every platform, per Garv's latest direction. This supersedes the historical SF/Inter ordering below. Never ship Apple font files.
- `public/typography.css` defines the face once for the app, static guides and generated HTML. `allo-crisp.woff2` fixes roundness at 0 while retaining all characters, optical sizes 9–32 and weights 100–900. Rebuild with `python3 scripts/build-allo-fonts.py`; OFL.txt remains beside the fonts.
- Use explicit optical sizes by role and semibold headings, not a roundness axis or heavy weight everywhere. WebKit ignores automatic opsz in some versions. `ss02` distinguishes I/l/1; contextual substitution is off by default so user text stays literal.
- The eight decorative control marks use a 1.4 KB Allo symbol cut at weight 500 / optical size 20. Detailed QR, file, device, copy and share pictograms remain Lucide; accessible labels stay on their controls.
- Real Allo obliques load only for italic content. The first-paint fallback is the local system font, not a second webfont request.
- Hindi, Arabic, Japanese and Chinese use coherent script-specific local stacks through :lang(). Preserve RTL and embedded Latin text.
- Keep the responsive size ramp and tabular codes/counts. Tighten large headings only; small labels need neutral or slightly open tracking.
- Line length 60 characters or less. Headings text-wrap: balance. Paragraphs text-wrap: pretty.

## 5. Shape, space, depth
- 4px grid. Spacing steps 4/8/12/16/24/32/48/80.
- Radius: 12 small controls · 14 buttons · 16 cards · 24 sheets · full for chips.
- Depth comes from 1px lines and tone, not shadows. One shadow token exists, for floating layers only (menus, sheets, toasts).
- Never more than two nested surfaces (page → card).
- Minimum touch target 44x44, even if the icon is smaller.

## 6. Buttons (one grammar for the whole app)
- Primary: flat orange fill, label white 19px/700, 3px darker bottom edge (#c04b09), radius 14, height 52 (hero) or 44. On press it moves down 2px and the edge shrinks to 1px, in 60 ms.
- Secondary: surface fill, 1.5px line, ink label 17px/600.
- Tertiary: text only, ink-2.
- Destructive: text in the danger colour, always behind a confirm sheet. Never a large red block.
- Disabled: 40% opacity, no press.
- Focus (keyboard only): 2px orange ring, 2px offset.
- State changes happen inside the same button at a fixed width: Send → Sending → Sent.

## 7. Icons and emoji
Lucide only, stroke 1.5, 20px in chrome, 24px in feature areas, currentColor. No emoji as icons in UI. Emoji appear as message reactions, quick chips, and Hop's matching check. Reactions use native Unicode glyphs through src/lib/emoji.ts and the shared Emoji component; no third-party artwork or emoji fonts are distributed. Keep fixed boxes and platform emoji-font fallbacks so glyphs stay legible in both themes and offline.

## 8. Motion and haptics
- Durations from src/lib/motion/tokens.ts (60/120/180/280/480 ms). Springs without overshoot for UI. One playful spring is allowed, only for the two peak moments.
- Animate transform and opacity only. Everything is interruptible. Everything respects prefers-reduced-motion.
- Loops only for live state (connecting, live dot). At most one loop per screen.
- Haptics only through src/lib/haptics.ts: tap light, toggle tick, success double tick, error firm. Do not promise haptics on iOS Safari unless tested.

## 9. Voice
- Write like a kind person talking. Short. Verbs. 12 words or fewer per sentence. No "!", no "Oops", no "Welcome to".
- Every button is a verb. Every error says what happened and what to do next.
- Banned: seamless, effortless, unlock, supercharge, elevate, empower, revolutionize, magic, blazing, "in seconds", "whether you're".
- Never claim what the code does not do. Claims are listed in docs/redesign/claims.md.
- All user-visible text lives in src/lib/messages/*.ts. No inline strings.
- Good: "That's it. It arrived." Bad: "Your file was successfully delivered!"

## 10. Illustration (from P4)
Original characters only. Never copy Duolingo's owl or any brand art. Flat colour, rounded geometric shapes, 2.5px ink outline, a small palette (orange plus four helper colours used only inside illustrations). At most one illustration per screen, always next to a clear action. If a real UI state can be shown instead, show the UI.

## 11. Psychology map (each principle has one named place; never used as a trick)
- Hick's law: fewer choices → Home offers Send and Receive only.
- Jakob's law: familiar patterns → chat bubbles, share sheet, OTP boxes.
- Fitts's law: big, near targets → sticky bottom action on phones, 44px minimum.
- Doherty threshold: under 400 ms feels instant → 100 ms feedback, optimistic UI.
- Peak-end rule: polish "connected" and "arrived"; end every session calmly.
- Von Restorff: one orange thing per screen.
- Goal gradient: real progress on pairing and transfers, never fake.
- Aesthetic-usability: polish builds trust in a tool that touches private files.
- Trust cues: say plainly who can see the data, only what is true.
Banned: fake scarcity or urgency, fake counters, streak guilt, confirm-shaming, hidden opt-outs.

## 12. Devices and accessibility
WCAG AA contrast. Visible focus. Screen-reader names on every control. aria-live for connection status. 200% text zoom works. RTL for Arabic, Hebrew, Persian, Urdu. prefers-reduced-motion and prefers-contrast. Works at 320px wide, in portrait and landscape, with safe areas and the on-screen keyboard. Chrome, Edge, Firefox, Safari, Samsung Internet, and in-app browsers (WhatsApp, Instagram, Telegram).

## 13. Performance budget (mobile, Slow 4G, 4x CPU)
LCP 2.0 s or less · INP 150 ms or less · CLS 0.05 or less · landing JavaScript 110 KB gzip or less · no layout shift from fonts · no loading screen over 300 ms unless a network call is really pending.

## 14. Never (anti-slop list)
Glossy gradients · glow shadows · dot-grid or pattern backgrounds · page colour washes · cards inside cards inside cards · 3D bevels · marquees · announcement bars · emoji bullets in UI · stock-style isometric art · stats dashboards on task screens · two primary CTAs for the same action on one screen · a footer on task screens · any third-party component pasted without being restyled to this file.

## 15. References: what to take, what not to take
- Apple (apple.com, HIG): structure, type, restraint, motion. Not: SF files, SF Symbols, Apple logos.
- Duolingo (public site, blog.duolingo.com design posts): illustration language, celebration moments. Not: the owl, streaks, XP, their art.
- Blinkit (public site/app, 60fps.design shots): speed, one bold promise, sticky bottom action, in-place button states.
- obry.app: landing = short real-product loops, 3 big features then small ones, honest FAQ, price/trust line, key-hint chips, maker signature.
- x.com/i/chat: skeleton = quiet grey blocks matching the final layout, shown only after 300 ms. The owner will provide screenshots.
- popl.co app: the share/connect flow, like popl.co app: one obvious next step, few taps. Study it; do not copy it.
- LocalSend, PairDrop, AirDrop: discovery and accept/decline states (see docs/research/rea-sharetexts-reference-study.md).
- Linear: type and elevation discipline. Cursor app: neutral near-black dark theme (not brown).
- Galleries for browsing, not copying: designeer.xyz, saved.design, appinspo.com, bestdesignsonx.com, recent.design.
- Component sites (ideas only; restyle everything; check licences first): opensourceui.in, uiarc.dev, evilbuttons.com, bluma.design. Rare UI is MIT + Commons Clause.

## 16. Activity numbers
The live line shows two real counts: rooms made, and times people used the app (the definition is set by the owner after docs/redesign/ACTIVITY-COUNTERS.md). They come only from counters stored on the server for real events. No floor, no multiplier, no invented growth. The label says exactly what is counted. If the service cannot be reached, hide the numbers.

## 17. Decisions (owner approved)
Where the code and this contract disagreed, the owner chose. This table is the record; the "Done in" column says which phase carries the change.

| Row | Decision | Done in |
| --- | --- | --- |
| Light canvas #fbfbfd | code wins | n/a |
| Dark values #181818/#141414/#262626/#e4e4e4/#888/#333 | code wins, but ink-2 #888888 is only 4.27:1 on raised #262626: lighten it to at least 4.5:1 (about #949494) | P1c |
| Warning text #c77a00 (3.4:1) | contract wins: #9a5a00 | P1c |
| Toggle ON #5CCB67 | contract wins: success green | P1c |
| Font order (Inter first) | contract intent wins, order corrected in P2: Inter leads the token; SF is restored first only on Apple via `html.apple-type`, because Blink resolves `-apple-system` on Windows too and the stack never reached Inter there (B22) | P2 |
| size-adjust fallback, :lang() rules, text-wrap: pretty | contract wins | P1b |
| Tracking below 20px | contract wins: none | P1b |
| Five names for orange, six for white | merge identical values only | P1b |
| Buttons: gradient, sheen, 16px label, rounded-full, edge #8a3608, disabled 60–80% | contract wins: flat, 19/700 label, radius 14, edge #c04b09, disabled 40% | P1c |
| Sheet radius 20 | contract wins: 24 | P1c |
| 10 shadow tokens | contract wins: one floating token | P1c |
| Controls with min-h 40px | contract wins: 44 | P1c |
| strokeWidth mix (2, 1.5, 3, 2.5…) | contract wins: 1.5 at 20/24px, 1.75 at 16–18px, 2 only for check marks | P1c |
| Two motion ladders, springs with small overshoot | contract wins: one ladder 60/120/180/280/480; springs with damping ratio of at least 1 | P5 |
| Haptic names | contract wins: tap, toggle, success, error | P5 |
| Hard-coded aria-labels outside messages | contract wins | P6 |
| Emoji: native Unicode through src/lib/emoji.ts | shipped in STEP 1 | P1a |

## 18. Apple DNA grammar (v1.3, owner approved)
Source: the Apple DNA reference kit (docs/references/apple-dna/ if present). Its numbers are inferred starting points, not official Apple values. We take the grammar, not the look.
Screens
- App screens are content-first: large left-aligned title (h2 32/700), flat canvas, inset hairline separators. No dashboards of tiles.
- Task screens have a floating glass Back circle (44) on the left, an optional centred title (17/600) and an optional glass capsule of at most 2 actions on the right. No bar background; a 12px canvas fade sits under the controls.
- The bottom has at most one floating control group (composer, or status plus primary action).
Glass (selective)
- Allowed only on: the Back circle, the trailing action capsule, the bottom floating group, a sheet's grabber area. Never on cards, rows or the page.
- Light: fill rgb(255 255 255 / 72%), 1px inner rim rgb(0 0 0 / 6%), shadow 0 3px 16px rgb(0 0 0 / 8%), blur 16px, saturate 1.2.
- Dark: fill rgb(38 38 38 / 72%), 1px rim rgb(255 255 255 / 12%), shadow 0 3px 16px rgb(0 0 0 / 40%), blur 16px.
- Budget: at most 3 glass elements on screen; never animate blur. Solid fallback (canvas or raised) when backdrop-filter is unsupported, prefers-reduced-transparency is set, html.no-glass is set (low-memory phones or the Settings switch).
Press
- Every tappable control: on contact scale .975 in 95 ms, release 155 ms, never delaying the action. Primary buttons use the translateY(2px) plus edge press from section 6 instead.
Navigation
- Hierarchy pushes: the new screen slides in from the right in 280 ms, the parent shifts -8% and dims to .96; Back reverses. Mode changes (for example Code | QR | Link) crossfade in 190 ms. A segmented control slides one shared thumb in 240 ms. Sheets rise in 320 ms with a grabber; the drag follows the finger; dismiss when the drag passes 28% of the height or the velocity passes 0.6 px/ms (minimum 36px); otherwise snap back.
- Browser and Android Back always equal the in-app Back. Parent screen state (scroll, selection, drafts) is kept.
- Reduced motion: no translation or parallax; crossfade 140 ms; the same information and controls.
Desktop
- From 1024px use a master-detail layout (left column 320, detail beside it), never a stretched phone layout. Single-purpose screens (Send, Receive) use one centred column of 480px.
Colour decision (owner): the primary fill is the brand orange #f06413 in both themes; the label is white 19px/700 (WCAG large text, 3.2:1). Never darken the brand colour to pass contrast; change the label size or use ink instead.
Haptics: success and error moments only by default; taps off. Android uses navigator.vibrate; iOS stays off until the owner tests it. One Settings switch controls all of it.

## 19. Room grammar (owner approved)
- Bar: floating Back circle, centred title = device name (17/600) with a status line (live dot + "Same network" or "Through ShareTexts"), trailing glass capsule with at most 2 actions: Devices (count) and More. More holds Settings, Saved, Leave room (destructive row behind ConfirmSheet).
- Bar, as built (P8): ONE line — partner tile, name, one dot, one word. It used to stack name + readiness counts + state at 12px inside 56px, which on a phone read "4 devices / 1 connecting / Connected": three statements in space for one, two of them contradicting. The count survives as the same single suffix ("Room · 2 ready · 1 connecting"); the dot and its colour come from the count that is printed, never from the legacy 1:1 `connectionType` — so "4 ready" is never painted in the warning tone. At 320px the name truncates first and the state word never does ("Wi… · Disconnected" is readable; "Windows PC · Disconne…" is not). The centred-title/capsule arrangement above is still the target; the current bar is the same information in a left-aligned row.
- Empty room: the thread's first entry, not a poster. Left-aligned, top-anchored: 112px drawing, one 18px sentence naming the destination, one 13px line, then the three starters as quiet underlined text actions (muted ink, ember on hover) — never three pill chips centred in a 400px void, which is the empty-state template every generated app ships. While the arrival toast is up, this block steps down 40px so the toast never cuts the drawing in half.
- Feed (revised for Garv's item-first room brief): a responsive board, not sent/received chat lanes. Every text, link, image, video, audio and file is an independent content-sized item, radius 16, neutral fill in both directions. One column on narrow rooms becomes two or three columns as the room container grows; long notes scroll inside their own body so type, sender, time and actions stay available. Recipient details expand inside the item and reveal themselves above the composer. Transfer activity has a reserved dock; optional keep-linked setup lives in connection details and only applies to a pair. Each item identifies its kind, sender, shared time and own status; actions include reply, details, save, select and confirmed local deletion. Images keep radius 16 and their inset outline; file progress and retry/pause controls remain driven by real bytes. New content is usable immediately. The 200ms warm-to-cool handoff wash stays inside the item, never loops, never fabricates progress, and is decorative only under reduced motion. This item-local wash is the narrow exception to §3's ban on UI gradients.
- Composer: one floating group: "+" glass circle, a capsule field (grows 1–5 lines), a Send circle (orange, scales in when there is content). No formatting toolbar, no hint row, no recipient chip in the default view.
- Tapbacks: long-press (500 ms), right-click, or a keyboard "React" button opens a reaction strip above the bubble and an action menu below (Copy, Save, Share, Delete). The chosen reaction is a small badge on the bubble corner.
- Sheets: the scrim is plain rgb(0 0 0 / 36%) with NO backdrop-filter; the panel is solid (raised), radius 24, one floating shadow. Glass is only for the Back circle, the trailing capsule and the composer group (at most 3 on screen).
## 20. Front door (owner approved, P5)

The landing is the only surface a stranger sees. It has to be believed as well as
liked: every sentence on it must be a row in `docs/redesign/claims.md` or be
provable from the code. If a sentence cannot be proved, it is deleted, not
softened.

### 20a. Scroll

- **Revised (P7, owner request).** One frame for every mode: the shell is
  always exactly the viewport (`h-dvh overflow-hidden`) and the landing scrolls
  inside it, exactly like every other screen. §20a's earlier rule — "the front
  door is a page, so the window scrolls it" — was the reason the first Send
  collapsed the document from ~4200px to the viewport in one frame, re-centring
  the hero and letting the new screen "fit" into the space the old one left.
  The owner's instruction was that no screen may appear suddenly or refit the
  page, so the frame is now constant and the screen inside it owns the scroll.
- Consequences that are part of the rule now: `scrollbar-gutter: stable` on the
  frame's scroll region (the landing grows as the demo plays; a scrollbar
  appearing used to narrow every aspect-ratio device frame by 15px), and the
  scroll offset is reset on every mode change so a screen never opens
  mid-scroll.
- The first viewport still has to compose: headline, two doors and the running
  product all inside one screen at every desktop size the gate covers. Scrolling
  down reveals the story; it never reveals the hero.
- Sections in order, each at most one phone viewport high:
  1. hero (headline, one subline, Send and Receive, the live product)
  2. **Three things** — three stories. Each is one bold lead word, ONE plain
     sentence, and a looping recording of the real product doing it. Pair, Send,
     Keep.
  3. **The small things** — six to eight items, icon plus four to seven words,
     every one true.
  4. **FAQ** — eight questions, answers quoted from `claims.md`, limits stated
     plainly (file size, what a space stores, what the relay can and cannot see,
     supported browsers).
  5. **Final call** — the same two doors, plus the one trust line:
     "Free. No account. Works in your browser."
  6. **footer**.

### 20b. Product recordings: hero film and short feature loops

- A loop shows only behaviour the product has. No invented names, numbers,
  notifications or devices.
- Short feature-loop playback: poster first; muted, loop, playsinline;
  `preload="none"`; plays only
  while at least 50% visible (IntersectionObserver) and pauses when hidden;
  under `prefers-reduced-motion` or `Save-Data` the poster is the final state
  and nothing downloads; width and height are always set, so the section never
  shifts.
- **Hero-film budget** (the cinematic brief in
  `docs/design-playbook/PROMPTS.md` §5): a 15–25 s silent film, up to 60 fps,
  with synchronized light/dark and phone/desktop cuts. Each inline H.264 MP4
  must be **less than 3,000,000 bytes**; each JPEG poster at most **150,000
  bytes**. One selected movie plus its poster is therefore under 3,150,000
  bytes, not the sum of every alternative on disk. `npm run verify:bundle`
  enforces those limits on the actual build and every selectable family.
  A first visit preloads only the matching theme/framing poster, never an
  alternate cut or a full/audio export. Loading the page does not wait for
  the movie; its source remains visibility-gated. Full-resolution audio
  exports are download-only and excluded from the inline budget.
- **Short feature-loop budget**, not the hero: at most 6 s at 30 fps,
  MP4 (H.264, no audio) at most 350 KiB, WebM (VP9) at most 300 KiB, poster
  WebP at most 40 KiB, and all feature-loop variants together at most
  1.2 MiB. Nothing loads before the visitor scrolls near it. Recorded by
  `npm run record-loops`; this command does not measure or render the hero.
- Re-record when the depicted room UI changes. Hero authoring and release
  checks are in `film/README.md`; a missing recording is a build failure,
  not a blank box.

### 20c. Illustration

- §10 stands. Additions: at most one scene per screen; a scene sits next to a
  clear action, never in place of one; each SVG at most 4 KB; `aria-hidden`,
  because the words carry the meaning.
- The character is **Beacon**, built from the logo: a round body, two eyes, a
  small smile, and the signal arcs above. Never trace or imitate another
  company's character.
- Palette comes from CSS variables that work in both themes (`--st-art-*`);
  flat colour only, 2.5px `currentColor` outline, no gradients, no shadows.
- Scenes: Waiting, Connected, EmptyRoom, Offline, CodeExpired, RoomEnded,
  NotFound, Arrived. Reduced motion makes them static. Only Waiting may carry
  one gentle loop.
- `/__kit/art` (dev only) shows every scene in both themes.

### 20d. Footer

- Text links only: Docs, About, Privacy, Terms, Guides. No icon row, no social
  buttons, no marketing band.
- Every link is a 44px hit area even when the text is 13px.
- A language row that names the current language and opens the Language sheet.
- The wordmark, "Free. No account. Works in your browser.", a GitHub link, and
  the maker signature "Made by Mr. Garv" linking to x.com/0xalyt.

### 20e. Activity

- Real numbers only, from counters for real events (§16). No floor, no
  multiplier, no invented growth.
- A number is shown only when it is **10 or more**; below that the line says
  "Live" and nothing else. A number that would read "1 transfer" is worse than
  no number.
- `aria-live="polite"`, refreshed at most every 30 s, tweened 400 ms (instant
  under reduced motion), and hidden entirely when `/stats` cannot be reached.
- The Activity screen lists **this device's** events only, stored on this device
  (cap 200), with the line "Stored on this device only." and a Clear history
  action in Settings.

### 20e. Front door: one label per idea (2026-11)

The landing is judged against Linear's site and Apple Notes: a screen that
needs a subtitle to explain itself is a layout problem, not a copy problem.
What that removed, and what to keep out:

- **No eyebrows.** "What it does" sat above "Three things it does." — the same
  sentence twice, in two sizes. A section heading is its own label.
- **No hint pairs.** Every primary button used to carry a second line under it
  (Send → "Create a room", Receive → "Join with a code"). The verb already
  says it; if it doesn't, the empty room says it better, at the moment it
  matters.
- **No row subtitles that describe the row.** A list row states a fact, not a
  sentence: Temporary Space carries `7 days` in its trailing slot, and Nearby
  shows a live status or nothing at all.
- **No tagline under a picture.** The hero demo's second caption line ("It goes
  straight across. / Device to device when it can be.") restated the frame it
  sat under. The state word is the caption.
- The hero demo stage is as tall as its taller object: a stage taller than the
  devices leaves a white band under the laptop, which is the empty corner the
  framing rules forbid.

### 20f. Share card (owner's artwork — do not redesign)

The link preview **is the owner's file**. They attached a 1200×630 JPEG — the
app tile at ~272px, centred, on a plain white field, nothing else — and asked
for that image, as it is, everywhere. So the shipped asset is their bytes,
copied verbatim, with no generator between the two.

- `public/og/sharetext-og-icon-v6.jpg` is byte-identical to the file they
  attached (18,334 B, sha256 `41bd084c…b7ada`). `scripts/verify-brand-assets.mjs`
  pins that hash: any script that re-encodes, re-renders or "tidies" this card
  fails the gate instead of shipping a lookalike.
- There is deliberately no generator. v4/v5 were rendered recreations of this
  composition — close, never the same file — and that is precisely the drift
  the owner kept seeing. Do not add one back.
- v2/v3 filled the whole frame with the tile's gradient and blew the mark up to
  340px. That is a *different* picture from the owner's reference, and it is
  what shipped while they kept reporting the preview as wrong. Do not go back
  to it, and do not "fix" a small-looking card by enlarging the tile.
- The owner has asked for this card to stay as it is: it changes when they say
  it changes, not when a pass decides it could be stronger.
- Every surface that advertises the card names the same file: `index.html`
  (og + Twitter + JSON-LD), `public/guides/*.html`, `public/sw.js` (precache,
  with its `CACHE` bumped) and `scripts/seo-harden.mjs`.
- Cache-busting is by FILENAME only — never `?v=`. WhatsApp's image scraper has
  a history of dropping an og:image that carries a query string, which previews
  the previous card while the URL itself still answers 200.
- `scripts/verify-brand-assets.mjs` fails if the bytes are not the owner's, if
  the card gains any ink, loses the tile, or if the head advertises a different
  file, or if any page carries a retired card name.
- This artwork is not a design decision for an agent to revisit. It changes
  when the owner says it changes.

## 21. Performance (v1.7)

The budget in §13 is still the target. This section is what a gate can hold.

- **Entry JavaScript hard gate: 180 KB gzip** (P7). The §13 target stays
  110 KB and this number comes down as the work lands. The gate is
  `node scripts/verify-bundle.mjs`, and it reads the real build, not a
  source-level estimate.
- **Never in the entry:** a non-English dictionary, the below-the-fold
  landing, or an overlay that is not on screen. A locale loads when it is
  the active language; the landing tail loads when the hero is idle or
  600px away; Settings, Language, Docs and Legal load on first open.
- **No modulepreload for anything non-critical.** A preload of a chunk the
  first screen does not use is a fetch that competes with the one that
  paints.
- **The frame gate is advisory.** It prints the frame timings and never
  fails a run: measured on this host the same build has read 78 ms and 678 ms
  for the same click, which is more noise than signal. The real frame check
  is the owner's phone.
- **Every lazy chunk reserves its height.** Loading later is a bandwidth
  decision; it must not become a layout shift (CLS stays ≤0.05, and the
  landing measured 0.000 after §20a).

## 22. The ladder (v1.8) — tokens, not one-offs

The system in `src/index.css` was already right; the components were not using
it. A launch audit found 18 type sizes, 9 radii and 8 ink opacities in the app,
most of them typed by hand. This section is the contract, and the audit number
next to each line is the drift it closed.

### Type — one ramp, eight steps

| Step | Size | Used for |
|---|---|---|
| `st-display` | clamp 34→46 | the page headline, one per page |
| title | 34 | section and route titles |
| heading | 22 | sub-sections |
| subhead | 17 | the hero's supporting line, docs lede |
| body | 16 | body copy, row titles, controls |
| ui | 13 | labels, meta, buttons in dense surfaces |
| meta | 12 | uppercase group labels, captions |
| micro | 9 | the floor for information that is not inside a device mock |

15px and 14px were collapsed to 16 and 13; 32 to 34. Anything outside this
table is a defect, with one exception below.

### Radii — five shapes

`8` chip/inline · `12` control/row · `16` card · `20` sheet · `24` display
card · `full` pill. The 4px and 10px hand values are gone. `14` survives only
as the device frame, because a phone's corner is drawn, not styled.

### Elevation — three levels

`--st-elev-flat` (border or tone only) · `--st-elev-raised` (a card you can act
on) · `--st-elev-floating` (a surface above the page). A fourth level is not
allowed and nothing rests at floating.

### Ink — four opacities

`/40` disabled · `/60` muted · `/70` secondary · `/80` near-ink. 50, 75, 85,
90 and 15 were collapsed onto these. Tint alphas for *fills* (`/10`, `/25`,
`/35`) are a separate scale and are not affected.

### The mock exemption

Text inside `HeroDeviceDemo` renders at 7–9px. It is a picture of a phone at
1:1, not UI: it is `aria-hidden`, never zoomable, and a 9px label in a 1:1
mockup is a texture, not a sentence. It is therefore exempt from the ramp and
from the 4.5:1 floor — and it must stay faithful to the real CTA it depicts
rather than being recoloured for a contrast number nobody reads at that size.

### The rule

If a number appears twice in a component, it belongs in `@theme`. If it appears
once, ask whether it is a drawing.

### States, one pass later

- Every button sinks: `active:scale-[0.99]` on rows and links, the full key
  press on the primaries. Press feedback is not opt-in per component.
- The 404 is an `h1`: a document that starts at `h2` has no title in a screen
  reader's heading list. `/docs`, `/privacy` and `/terms` already had theirs.
- A dead `/s/<code>` says so. It used to fall through to the marketing page
  with no explanation; it now states that the link is inactive and how to get a
  new one, in the reader's language.
- Menu rows all carry one leading glyph and one trailing affordance. The
  language row used to show a leading icon *and* the menu's own globe.
- `aria-expanded` follows the sheet it opens.
