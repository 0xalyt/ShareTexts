# References, libraries and where to look

Open the link before copying the idea. Prefer an existing library over hand-rolled code.

## Craft references Garv chose
| Reference | Use it for |
|---|---|
| https://preetsuthar.me/ (see [preetsuthar-lessons.md](./preetsuthar-lessons.md)) | Rendering, motion maths, typography and interaction details with live demos |
| https://www.userinterface.wiki/ | Laws of UX and animation principles explained with examples |
| https://detail.design/ | Small interaction details from shipped products |
| https://allo.joshpuckett.me/ | Allo font: weights, oblique faces, optical sizes, symbols. The only typeface in ShareTexts |
| https://serenatan.org/launchvideo | Launch-film pacing, cuts and motion for the hero film |
| https://glassyui.com/ | Liquid-glass React components (registry installs) |
| https://glisse.kelvinzhang.com/ | Glass/refraction rendering on the web |
| https://kobra.systems/components | Component craft reference |
| https://skullet.lochie.me/ | Skeleton loading that matches the real layout |
| https://reanimate.niazmorshed.dev/ | Recreating a reference site's animation (skill: `reanimate`) |
| https://github.com/enesozturk/dimensional-drawing | Technical drawings and spec-sheet films of components (skills: `dimensional-drawing`, `dimensional-drawing-motion`) |
| https://emilkowal.ski/ui | Emil Kowalski on animation and design engineering (skills: `emil-design-eng`, `animate`, `ask-emil`) |
| https://linear.app, https://stripe.com, https://www.apple.com, https://www.notion.so, https://www.framer.com, https://www.aesop.com, https://www.muji.com, https://www.airbnb.com, https://www.duolingo.com, https://www.pentagram.com | The benchmark per area listed in README.md |
| https://orgo.ai | Landing composition and scroll interaction |
| https://x.com/jaydwivedi_/status/2123684031489323073 | Garv's pick; read it if your agent can open X (it needs a login for most agents) |

## Libraries already in the repo (use these first)
- **Motion** `motion/react` (`package.json`): springs, layout animations, `AnimatePresence`, `useReducedMotion`. Docs https://motion.dev/docs/react. Tokens live in `src/lib/motion/tokens.ts` (`DUR`, `EASE`, `SPRING`); use them, do not invent durations.
- **Tailwind v4** for layout utilities; design tokens stay in `src/index.css`.
- **lucide-react** for icons where Allo symbols do not cover the glyph. Size icons to text cap height.

## Libraries to reach for when needed
| Need | Library | Link |
|---|---|---|
| Menus, tooltips, popovers that flip/shift | Floating UI | https://floating-ui.com/docs/react |
| Toasts | Sonner (skill: `ask-sonner`) | https://sonner.emilkowal.ski/ |
| Drawers / bottom sheets | Vaul (only if `src/components/ui/Sheet.tsx` cannot do it) | https://vaul.emilkowal.ski/ |
| Accessible primitives | Radix UI / Base UI | https://www.radix-ui.com/primitives, https://base-ui.com/ |
| Real browser logos | `@browser-logos/*` or Simple Icons | https://github.com/alrra/browser-logos, https://simpleicons.org/ |
| Number/text transitions | NumberFlow | https://number-flow.barvian.me/ |
| Page transitions | View Transitions API (skill: `vercel-react-view-transitions`) | https://developer.chrome.com/docs/web-platform/view-transitions |
| Smooth corners | CSS `corner-shape: squircle` | https://developer.mozilla.org/docs/Web/CSS/corner-shape |
| Browser support checks | Can I use / Baseline | https://caniuse.com/, https://web.dev/baseline |

## Installed skills and when to load them
All live in `.claude/skills/<name>/SKILL.md`. Some ask before installing tools (`reverse-engineer-anything` runs `npx -y rea-agents@latest`, `scrapling-official` pip-installs Scrapling, `design` image generation needs your own API key); only run those when you mean to (provenance and licences in `.claude/skills/SOURCES.md`). Load the skill, follow it, then come back to this playbook.

| Task | Skills |
|---|---|
| Any UI change | `impeccable`, `make-interfaces-feel-better`, `web-design-guidelines`, `emil-design-eng`, `fix-layout-shift`, `taste`, `ink-taste` (keep Allo as sole typeface per `AGENTS.md`), `refactoring-ui`, `ux-heuristics`, `design-everyday-things`, `web-typography`, `top-design` |
| New page or section | `frontend-design`, `hallmark`, `design-taste-frontend`, `landing-page-design`, `ui-ux-pro-max` |
| Motion | `animation-vocabulary`, `animate`, `choreograph`, `gestures`, `animation-performance`, `review-animations`, `remove-animations`, `find-animation-opportunities`, `improve-animations`, `interrupt-ui`, `microinteractions` |
| Apple feel | `apple-design`, `ios-hig-design`, `steve-jobs-design-review` |
| Learning a reference site | `learn-taste`, `reverse-engineer-anything`, `reanimate`, `scrapling-official`, `extract-taste` |
| React code | `vercel-react-best-practices`, `vercel-composition-patterns`, `vercel-react-view-transitions`, `high-perf-browser` |
| Less code | `ponytail`, `ponytail-review` |
| Copy | `humanizer`, `writing-guidelines`, `storybrand-messaging`, `made-to-stick`, `obviously-awesome` |
| Psychology, retention and growth | `marketing-psychology`, `influence-psychology`, `hooked-ux`, `improve-retention`, `cro-methodology`, `contagious` |
| Planning | `grill-with-docs`, `grilling`, `domain-modeling`, `research`, `to-spec`, `be-ambitious`, `be-delusional`, `move-37`, `be-superintelligent`, `software-craft-glossary`, `jobs-to-be-done`, `lean-ux` |
| Quality | `test-driven-development`, `systematic-debugging`, `verification-before-completion`, `webapp-testing`, `code-review`, `find-bugs`, `security-review`, `break-ui`, `security-audit`, `pqc-audit`, `theory-of-mind` |
| Films, demos, diagrams | `stageshow`, `dimensional-drawing`, `dimensional-drawing-motion`, `diagram-design` |
| Search and AI answers | `openaeo` |
| Cost & session efficiency | `tokeneconomizer` |

Not installed, and why: `senlindesign/taste-skill` (no licence file), Graphify and Craft Anything (tools, not skills; install with their own CLIs if you want them: https://github.com/Graphify-Labs/graphify, https://github.com/storytold/craft-anything), Microsoft TokenEconomizer's Python hook runtime (multi-agent hook plugin for Claude Code, Codex, Copilot CLI, and Pi; Devin is not a native hook host — no automatic hooks or global settings are installed here; see https://github.com/microsoft/TokenEconomizer, and use `.claude/skills/tokeneconomizer/` for limited project guidance on ShareTexts' micro-skills, tool/context pruning, and loop-guard practices), Vidscribe (Apple Silicon only: https://github.com/SamuelZ12/vidscribe), Supabase skills (ShareTexts does not use Supabase), Last30Days (re-verified at v4.10.0: reads X/Reddit browser cookies, sends queries and person lookups to third-party APIs, and writes keys to `~/.config/last30days/.env` and your keychain; install it per user if wanted: https://github.com/mvanhorn/last30days-skill), and the 47 non-product `wondelai/skills` folders (B2B outbound sales, pricing/monetization, team management, generic business metaskills, and overlapping code/system summaries; ShareTexts is a free consumer web app). Uizze (http://uizze.com) and ThinkUI (http://thinkui.xyz) are websites, not repos; browse them for anti-slop examples.

## References added from the second brief (devin-next-prompt.md)
Garv supplied these as inspiration for specific purposes. They are catalogued here so they drive work instead of dying in chat logs. Open before copying; inspiration, not imitation, unless noted.

| Reference | Intended use (Garv's words, condensed) |
|---|---|
| https://x.com/americosmjr/status/2124556178327814579 | Dynamic room surfaces: files/audio as individual components with their own actions, not chat bubbles — the anti-"WhatsApp for web" direction |
| https://x.com/emilkowalski/status/2124828365823615017, https://x.com/eliakuratli/status/2124850779639181567, https://x.com/tobiadonadon_/status/2124632816701051271 | Interaction/motion craft references |
| https://x.com/nickpyl/status/2124837342284235239 | Interactions, details, animations, working feel — study deeply |
| https://kinetikui.singhgourav.site/docs/components/folder | Folder component ideas (folder-as-archive UI) |
| https://bencho.dev | General exploration |
| https://magicui.design/docs/components/animated-beam | Connection/pairing visualization candidate |
| https://magicui.design/docs/components/animated-gradient-text, animated-circular-progress-bar, animated-grid-pattern, animated-shiny-text, avatar-circles, border-beam, dither-field, dia-text-reveal, file-tree, globe, safari, shine-border | MagicUI catalog — use sparingly, only where they earn their place; slop risk if stacked |
| https://www.boardui.com/components/skeleton | Skeleton patterns |
| https://reactbits.dev/get-started/index, https://ui.aceternity.com/components, https://uiland.design/explore, https://transitions.dev/library, https://ui.watermelon.sh/home, https://www.inspora.design/ | Doom-scroll inspiration libraries |
| https://ui.aceternity.com/blocks/feature-sections/feature-grid-with-minimal-illustrations, feature-section-bento-skeletons | Feature-section candidates for landing |
| https://ui.aceternity.com/components/images-badge, https://ui.aceternity.com/blocks/illustrations/folder-with-files | Illustration patterns |
| https://ui.aceternity.com/blocks/cta-sections/simple-cta-with-images | CTA section shape (NOTE: the rating/avatar idea must be honest — no invented ratings, no real users' photos without consent) |
| https://ui.aceternity.com/blocks/footers/huge-footer-with-grid | Footer direction |
| https://uiland.design/screens/signal/screens/01f56c49-8e48-4769-af41-50ff75b29733/flows/... | Signal message flows: deleting, replying, sending, message details — UX flow patterns |
| https://x.com/billytheboi8/status/2124872926117892348, https://x.com/UseFastlane/status/2116024172430156062 | Hero-film smooth transitions + visual/story quality bar |
| https://x.com/bitmapstudio/status/2124906133660094712 | Motion frames to analyze with ffmpeg for the hero film |
| https://x.com/bitmapstudio/status/2125257448344911958 | Custom sound design inspiration for launch video |
| https://x.com/Ibelick/status/2125503167941214657 | Skill referenced for hero video |
| https://www.checklist.design/ | Design checklists |
| https://x.com/pontusab/status/2125238513478296021 | Performance inspiration |
| https://x.com/karthikponna19/status/2125206045354246372 | Simplicity of language — the human, non-slop copy bar |
| https://x.com/emilkowalski/status/2126363152254443942, https://x.com/rileybrown/status/2126431351914233943, https://www.aidesign.guide/design-systems | Design systems + craft |
| https://x.com/nurijanian/status/2074047145859228099 | Read and judge usefulness |
| https://x.com/BleapApp/status/2125577218797768948 | Sharing/receiving animation idea |
| https://snapcn.dev/ or remotion | Hero-video tooling candidates |
| https://x.com/Kubai087/status/2125808746047971329 | Icon source |
| https://x.com/itsalexvacca/status/2125696384003371454 | Growth/distribution knowledge |
| https://x.com/Abidur_C/status/2124984758468067518 | X/Reddit research approach for product improvement |
| https://x.com/Abmankendrick/status/2125881099066736793 | Fable 5.2 design praise — bar for design quality |
| https://youtu.be/icRjQePEa_A | Accessibility/keyboard usability reference |
| https://fable-5-2-uiux-serein-az.vercel.app/#prompts | Prompt library for design improvement — apply one by one |
| https://github.com/ayghri/i-have-adhd | ADHD-friendly design skill — install and use |
| marked.dev MCP (config in devin-next-prompt.md) | Design-inspiration MCP — install if free; skip if payment required |

## Explicit design-lead instructions from the second brief
- Name the product, audience, and job of the screen before designing; write the plan (4-6 colors, type roles, layout, motion policy per emil's frequency/easing rules); reject generic defaults with reasons; then implement — typography, color, layout, empty/error/loading, motion, 390px width.
- Do not invent metrics, quotes, or logos. Do not use ease-in on UI. Do not enter from scale(0). Reduced motion is gentler, not zero.
- A hover state should never move anything around it.
- The app must explain itself: what it is, what it does, how to use it — without onboarding tours; through intentional placement, visual hierarchy, and honest defaults.
- Logo marquee must work on mobile and with reduced motion.
- Micro-interactions and polish must be present in ALL required places, not islands — consistency is the anti-slop signal.
- Test against "what if this happens, what if that happens" — polish lives in edge cases.
- Target every user: one person, a group, an organization, a child, an old man, a person in a hurry. Every device, every browser, every network.

## Where things are in the code
| Thing | File |
|---|---|
| Landing composition, header, footer | `src/views/SingleScreenApp.tsx` (`landingNode`, `idleHeroNode`, `headerNode`, `footerNode`) |
| Hero film | `src/components/HeroLaunchFilm.tsx`, `src/lib/heroFilmAssets.ts`, `src/components/landing/hero-film.css`, `public/film/` |
| Browser row | `src/components/landing/BrowserCompatibility.tsx`; old marquee CSS `.st-marquee*` in `src/index.css`, `src/components/marketing/PlatformStrip.tsx` |
| How it works, FAQ | `src/components/marketing/LandingSections.tsx` (`ThreeThings`, `LandingFaq`) |
| Brand lockup | `src/components/BrandLockup.tsx`, `src/components/PageHeader.tsx` |
| Pairing | `src/components/send/SendScreen.tsx`, `src/components/receive/ReceiveScreen.tsx`, `src/components/spaceui/OtpInput.tsx` |
| Room and messages | `src/views/ChatView.tsx`, `src/components/MessageCard.tsx`; Spaces `src/views/SpaceView.tsx` |
| Sheets | `src/components/ui/Sheet.tsx`, `OverlaySheet.tsx`, `ConfirmSheet.tsx` |
| Loading | `src/components/SkeletonScreen.tsx`, `src/components/ui/StatePanel.tsx`, `RouteSkeleton` in `src/App.tsx` |
| Glass | `.st-lens` in `src/index.css`; `--st-glass-*` in `src/styles/apple-dna.css` |
| Motion tokens | `src/lib/motion/tokens.ts`, `src/lib/motion.ts` |
| Radius, colour tokens, Allo `@font-face` | `src/index.css`; fonts in `public/fonts/` |
| Copy (all languages) | `src/lib/messages/en.ts` and siblings; `src/lib/i18n.tsx` |
| Design gates | `scripts/verify-*.mjs` (visual-system, dna, allo, icons, theme, sheets, landing-motion, axe, rtl, …) |
