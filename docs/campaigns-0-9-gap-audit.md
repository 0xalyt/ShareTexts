# Campaigns 0–9 & Vision Docs — Line-by-Line Gap Audit

Audited against `main` (`34826200`) + this PR on **2026-12-20**.
Sources audited:
1. `devin-mega-vision.txt` (Campaigns 0–9, 50-item production checklist, late-append fixes)
2. `first_of_all_bro_continue_and_deep.txt` (pending PRs, hero video, Nearby device imagery, skills, landing/logos/copy)
3. Garv's latest message (hero video, device/browser logos, marquee interactivity, copy removals, Nearby auto-on, Send/Receive polish, fast CI)

Status legend: **Done** (proven in repo/CI) · **Partial** (landed pieces, open gaps remain) · **Open** (not built or still broken) · **Owner-blocked** (needs physical device, production deploy, or external account) · **N/A** (accountless architecture).

---

## 1. Campaigns 0–9 (`devin-mega-vision.txt`)

| Campaign | Item | Status | Current State & Exact Next Slice |
|---|---|---|---|
| **C0 — See the Truth** | Fresh-user discovery audit (`docs/discovery-audit.md`) | **Done** | Measured desktop + phone cold-profile audit with screenshots in `docs/discovery/` (this PR). |
| **C0 — See the Truth** | Founder Test ≤2-tap CI gate (`scripts/verify-founder-test.mjs`) | **Done** | Covers 11 capabilities × 2 viewports (22 drives), shrink-only baseline, wired in CI; caught & fixed Settings label (this PR). |
| **C1 — Core Loop** | Time-to-first-action <2s on Fast 3G | **Open** | `docs/benchmark-results.md` measures **3133ms** cold load to home actions and **3959ms** to interactive send on Fast 3G (single local run; needs median-of-N + lazy/prefetch optimization). |
| **C1 — Core Loop** | One obvious action on first screen | **Partial** | Hero Send/Receive equal-weight symmetry exists, but home still exposes 8+ controls + landing sections; needs audit against one-primary-action hierarchy. |
| **C1 — Core Loop** | Send moment <100ms feedback & real progress | **Partial** | Measured 109–123ms send intent → visible feedback (`docs/benchmark-results.md`), first determinate progress 1070ms; needs sub-100ms optimistic bubble + gated perf budget. |
| **C1 — Core Loop** | Arrive moment & zero confusion states | **Partial** | Connecting/room states improved, but dead-room `/s/dead00#invalid` silently drops to home with zero explanation (`docs/discovery-audit.md`). |
| **C1 — Core Loop** | Stranger-test send video evidence | **Open** | No fresh-profile stranger send recording verifying zero hesitation. |
| **C2 — One Connected System** | Unified ≤2-tap surface for EVERY capability | **Partial** | 8/11 capabilities pass Founder Test in ≤2 taps. **3 open gaps**: `circles` (no UI), `share-target` (no home discoverability), `recovery` (silent fallback on dead link). |
| **C2 — One Connected System** | Contextual surfacing (paste too big → Spaces, Nearby auto-visible, dead room → 1-tap recovery, repeat pair → Circles/Hop) | **Partial** | Nearby card sits on home; dead-room recovery, large-paste → Spaces offer, and repeat-pair → Hop/Circles offer are still missing. |
| **C2 — One Connected System** | Plain vocabulary & teacher empty states | **Partial** | `HomeTools` hides 4 tools behind a collapsed row; empty states across Spaces/Hop/Saved/Nearby need a systematic 1-sentence teacher pass. |
| **C2 — One Connected System** | Cross-connections (Space ↔ Room ↔ Nearby) | **Open** | Flows remain separate sheets/overlays rather than one connected surface (`docs/concept-merge-spec.md` exists as spec only). |
| **C3 — Circuit Gateway** | Phase A slices 3–6 (`docs/circuit-gateway-phaseA-slices.md`) | **Partial** | Slices 3–5 landed; **Slice 6 (link rotation)** remains open. |
| **C3 — Circuit Gateway** | Phase B peer-brokered content keys (`docs/circuit-gateway-phaseB-slices.md`) | **Partial** | Slices B1–B3, B5 landed (`contentKeyBrokerage` wired); **B4 (honest waiting UX for memberless rooms)** and full end-to-end relay-blindness proof + `PROTOCOL.md` E2EE claim update remain open. |
| **C4.1 — Universal Resilience** | Survive screen lock, Wi-Fi→cell switch, backgrounding, browser close + property tests | **Partial** | Drop-resume, gap recovery, OPFS streaming exist; unified property test over interleaving state space and honest browser-close boundary memo remain open. |
| **C4.2 — Native Share-Sheet & Quick Share** | PWA `share_target` E2E on real Android/iOS + Quick Share bridge | **Partial / Owner-blocked** | `#share=` fragment intake works (`src/lib/shareTarget.ts`); Quick Share UI card is 1 tap from home (`QuickShareBridgeCard`), but **real Android/iOS share-sheet verification** and **physical Android Quick Share test** require real devices, and Quick Share "Try again" setup bug reported by Garv needs diagnosis + fix. |
| **C4.3 — Adaptive Transport** | Auto-select LAN vs relay/WebRTC + mid-transfer upgrade + real throughput numbers | **Partial** | `docs/launch/transfer-speed-results.md` has initial methodology/results; mid-transfer path upgrade and multi-network benchmark verification remain open. |
| **C4.4 — Trusted-Circle Zero Friction** | Circles UI + revocable zero-tap auto-accept | **Open** | Crypto plumbing exists, **zero user-facing Circles UI** (unreachable in Founder Test). |
| **C4.5 — Ambient Clipboard** | Honest platform feasibility memo + selective build | **Open** | No feasibility memo or implementation in `docs/research/`. |
| **C5 — Measured Reliability** | SLIs (transfer/rejoin/discovery/TTFA) in CI | **Partial** | Founder Test gates discovery; transfer/rejoin/TTFA SLI baselines & trend tracking not yet instrumented in CI. |
| **C5 — Measured Reliability** | Property-based tests + chaos matrix (drops at every percentile, screen lock, concurrent edits, clock skew) | **Open** | No property-test suite covering outbox/resume/rejoin interleavings or full chaos matrix gate. |
| **C6 — Craft** | WCAG 2.2 AA + keyboard-only + screen-reader audit | **Partial** | Manual focus work exists, but no automated axe/keyboard-trap gate (`docs/production-readiness.md`). |
| **C6 — Craft** | Motion audit (transform/opacity, springs, reduced-motion) + micro-detail & layout-shift sweep | **Partial** | `docs/research/motion-contracts.md` exists; full throttled-3G CLS before/after sweep and skeleton size parity audit still open. |
| **C6 — Craft** | Reduce god-files (`SingleScreenApp.tsx` reducer extraction) | **Partial** | `docs/singlescreen-reducer-plan.md` written; `SingleScreenApp.tsx` is still **2,857 lines** — extraction slices remain open. |
| **C7 — Fastness** | Bundle budget + real-device TTI + iOS Safari >500MB OPFS verification | **Partial / Owner-blocked** | `verify:bundle` runs in CI; **iOS Safari >500MB OPFS** unverified; lazy surface prefetch & QR/link pre-generation open (`docs/rauchg-principles-audit.md`). |
| **C8 — Distribution** | Directory submissions (AlternativeTo, SaaSHub, Slant, PH, awesome lists), Reddit, Show HN | **Partial / Owner-blocked** | Drafts exist in `docs/launch/distribution-package.md` and `docs/strategy/launch-posts.md`; actual external submissions require owner accounts/posting. |
| **C8 — Distribution** | Productionized comparison table (`scripts/`) + launch video | **Partial** | `docs/launch/xtable.html` + `sharetexts-comparison.png` exist; not yet automated in `scripts/`, and hero/launch video quality is explicitly rejected by Garv as slop. |
| **C9 — Launch Gauntlet** | Red-team economics (gap-frame write amp, aggregate quotas, Sybil circle resistance) | **Partial** | `docs/redteam-heatmap.md` & `docs/redteam-sybil-design.md` exist; enforcement + load-test proof still partial. |
| **C9 — Launch Gauntlet** | Real-device matrix (iPhone Safari, Android Chrome, Windows, Mac) + physical Quick Share | **Owner-blocked** | Requires Garv's physical devices. |
| **C9 — Launch Gauntlet** | Incident rehearsal (room server / DO / R2 down) + 100% Founder Test + prod/rollback verify | **Open** | 3 Founder Test gaps open; incident drills, staging, uptime monitoring, and rollback playbook incomplete (`docs/production-readiness.md`). |

---

## 2. Specific Items from `first_of_all_bro_continue_and_deep.txt` & Garv's Latest Message

| Requested Item | Status | Verified Finding on `main` |
|---|---|---|
| **Hero / launch video ("grok bot level, no AI slop")** | **Open** | `HeroLaunchFilm` exists on landing, explicitly rejected by Garv as slop — needs full rebuild/motion upgrade. |
| **Remove `"Free. No account. Works in your browser."` everywhere** | **Open** | Still present in `src/lib/messages/en.ts:309` (`footer.trust`) and other locales. |
| **Rename `"Before you send"` → `"FAQs"`** | **Open** | Still `"Before you send"` in `src/lib/messages/en.ts:287` (`home.faq.heading`) and other locales. |
| **Remove `"Nothing to install"` / `"Nearby turns itself off"` / `"No account"` / `"Spaces expire within 30 days"` trust pills** | **Open** | `home.trust.pill.noInstall` & `home.trust.pill.nearbyOptIn` still in `src/lib/messages/en.ts:1095-1096`. |
| **Remove `"Written in plain language"` from docs/privacy/terms** | **Partial** | Verify HTML/docs pages; not in `en.ts`, check `public/` / docs views. |
| **Remove `"Tor Browser may restrict some features..."` from landing** | **Partial** | Not in `en.ts`; check landing components & locale files. |
| **Remove technical protocol strip under video (`WEBRTC SCTP DTLS TLS 1.3 AES 256 GCM ML-KEM 768`)** | **Open** | Needs check/removal in landing video section. |
| **Device company logos: fix wrong/low-quality logos, add Android etc., remove grid outline boxes** | **Open** | `.landing-device-list li` in `landing-page.css:732` still uses `border: 1px solid var(--color-apple-divider)` outlined boxes; logo set needs audit against Garv's attached reference. |
| **Browser logo marquee: color logos (not gray), remove dead Arc logo, add Dia & modern browsers, interactive scrub/drag + always-running infinite loop (non-pausable, even with reduced motion)** | **Open** | Current marquee has pause controls & static/gray logos; needs interactive drag/wheel scrub that resumes infinite loop seamlessly, Arc removed, Dia added, full color brand marks. |
| **Nearby auto-on on every device (including new users) + Auto-connect on** | **Open** | Fresh-user discovery audit confirms Nearby visibility defaults to off/toggleable and shows `Nearby turns itself off` copy. |
| **Nearby card UI/UX: exact device model image (phone/desktop/projector) + browser icon instead of text name** | **Open** | Current Nearby card uses generic device icons + text browser labels; exact device-model imagery & browser icon badge not yet built. |
| **Improve Send & Receive screens (desktop + mobile)** | **Open** | Desktop Receive intermittent preview-room race noted in `docs/discovery-audit.md` (S10); desktop/mobile Send & Receive visual polish and layout still requested. |
| **Full-screen drag-and-drop in rooms, spaces, and whole app** | **Partial** | Home drop exists (`SingleScreenApp.tsx`); verify full-viewport drop overlay consistency across Rooms and Spaces. |
| **Rooms-made counter: start >500, auto-update + avatar stack (HeyAnantJ style)** | **Open** | Needs avatar cluster upgrade and >500 baseline counter wired to live stats. |
| **How it works: per-feature looping animated mini-demos + deep links to docs** | **Open** | Current section uses static/minimal CSS illustrations without deep doc links per feature. |
| **Footer: replace X PFP with gray X logo, add monthly users credibility line, Reicon-inspired clean layout** | **Open** | Needs footer visual pass. |
| **Room UX bugs: drawer over-stretch bottom lift, composer box polish, pull-to-refresh messages only (remove dither refresh), disconnect button accessibility, "Add device" in existing room + secondary "+ New room", close-room "That's it" UI, mobile half-black landing bug, room 1/2 tab close `×`** | **Open** | Bundle into a dedicated Room & Drawer Polish slice. |
| **Stay-connected disconnection-proof async room (queue messages when peer offline, sync on return)** | **Partial** | Durable outbox exists; full offline-peer stay-connected send-and-deliver flow needs E2E proof. |
| **Quick Share setup "Try again" error + UX upgrade + AirDrop compatibility research** | **Open / Owner-blocked** | Quick Share setup error needs local repro + fix; AirDrop browser interop requires honest feasibility/kill memo (AirDrop uses proprietary Apple AWDL/BLE). |
| **Make CI super fast** | **Open** | `.github/workflows/ci.yml` needs profiling, caching, and parallel job tuning. |
| **Skills & references (`design.how`, `emilkowalski/skills`, `microinteractions.dev`, `REA-Web`, `batuhankarasakal/Skills`, `mankidev/antialgorithm`, `marked.dev` MCP, `reicon.dev`, `rauchg` 7 principles)** | **Partial** | Many skills already installed in `.claude/skills/` (`apple-design`, `ask-sonner`, `design-system-boss`, `learn-taste`, `microinteractions`, `reverse-engineer-anything`, etc.) and `marked-b255` MCP is connected; `batuhankarasakal/Skills` & `mankidev/antialgorithm` not yet installed, and remaining skills need active application in UI slices. |
| **50-Item Production Checklist (`docs/production-readiness.md`)** | **Partial** | Accountless N/A items documented (Auth/RBAC/SQLi/Password/Payments/Account deletion). Open items: automated XSS gate, automated WCAG/axe gate, empty-state sweep, cache-header audit, Worker load test, external uptime monitoring, staging env, rollback/DR runbook. |

---

## 3. Recommended Immediate Dispatch Order for Paul

1. **Slice A — Landing Quick Wins & Copy Truth (Fast, High-Visibility)**: Remove `"Free. No account. Works in your browser."`, trust pills, `"Written in plain language"`, Tor warning, and protocol strip; rename `"Before you send"` → `"FAQs"`; fix device-company logos (no outline boxes) + color browser marquee (interactive loop, remove Arc, add Dia) + footer X logo/credibility + >500 rooms counter with avatars.
2. **Slice B — Hero Launch Film Rebuild**: Replace current hero video with a high-craft, non-slop product launch film + per-feature looping mini-demos in How It Works with doc links.
3. **Slice C — Nearby Auto-On + Device Card + Send/Receive & Room UX**: Default Nearby visibility on, exact device-model visuals + browser logo badge, Send/Receive desktop/mobile polish, drawer bottom-stretch fix, composer & disconnect polish, room tab `×`, and dead-room 1-tap recovery (closes Founder Test `recovery` gap).
4. **Slice D — Close Remaining Founder Test Gaps (C2)**: Ship user-facing Circles surface (`circles` gap) and home/onboarding Share Sheet discoverability (`share-target` gap) so Founder Test reaches **100% (22/22)**.
5. **Slice E — Circuit Gateway Finish (C3)**: Land Phase A Slice 6 (link rotation) + Phase B Slice B4 (honest waiting UX) + relay-blindness proof + `PROTOCOL.md` update.
6. **Slice F — Speed, Reliability & Fast CI (C1/C5/C7)**: Profile & speed up CI; push Fast 3G TTFA under 2s; add outbox/resume property tests & chaos matrix; extract `SingleScreenApp.tsx` reducer slices.
