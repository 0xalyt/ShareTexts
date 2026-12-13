# ShareTexts — the complete agent handbook

Read this entire file before touching anything. It is written so that an agent who
has never seen this repository can work at the standard the owner demands from the
first hour. Everything here is verified against the repository state as of commit
`b415aa5e`+ (December 2026). Where this file and `AGENTS.md` differ in emphasis,
this file is the deeper explanation; `AGENTS.md` is the short law. Neither
outranks the gates.

---

## 1. The vision — what ShareTexts is and why

ShareTexts (https://sharetexts.online/) is a **universal sharing layer** that runs
entirely in the browser. The owner's framing, verbatim in spirit:

> "What do I want to send? Where do I want to send it? Done."
> "open ShareTexts → instantly know what to do → send anything to anyone, zero
> confusion, zero hiccups."

A user sends text, links, images, video, and files across devices and operating
systems with a short code or QR. **No account, no install, no cables, no setup
explanation.** The competitive bar is not other websites — it is AirDrop, Quick
Share, PairDrop, Snapdrop, LocalSend, and "WhatsApp-to-self". The owner wants
ShareTexts to feel meaningfully better than all of them: Apple-level polish,
instant understandability, flawless reliability, and a distinct memorable identity.

The product is **proprietary**. Never write "open source", "public code",
"self-hostable", or anything implying it, anywhere — not in copy, not in meta,
not in `llms.txt`, not in comments intended to be user-facing. There is **no
assistant/developer/agent watermark, naming, or attribution anywhere in the app
or the code it ships** — check built output, not just source, if you ever touch
anything that could carry a string through.

The owner's product psychology, which should shape every decision:

- Users must feel they made a **safe, obvious choice** — and must feel it within
  seconds, without reading a spec sheet.
- Capability is communicated through **calm, useful context** — never technical
  noise, never marketing noise.
- The app should become an **everyday utility** for individuals and organizations.
- Every feature and technology in the app must **justify its existence in use** —
  if the user can't feel why something is there, it's noise.
- "all systems and services and features and functions working **every time**" —
  reliability is not a feature, it is the product.

---

## 2. How the owner wants work done — workflow law

These are not preferences; they are explicit instructions repeated across many
sessions. Violating them is the fastest way to lose the owner's trust.

1. **"Dont keep any queue. complete each single thing which your task include."**
   Finish each task completely before starting the next. Never leave partial
   work silently. If something is blocked, say so explicitly with what you tried.
2. **"Vibe coding is buggy"** — no speculative edits. Every change is surgical,
   evidence-driven, and verified. Understand the existing pattern first, then
   mimic it.
3. **"dont do heavy frontend related tasks"** — the owner has been burned by
   broad frontend rewrites introducing regressions. UI changes must be small,
   bounded, measured, and gate-verified. Never redesign wholesale.
4. **Honesty over comfort.** Never claim a result you didn't verify. Never claim
   emulator results are physical-device results. Never say a gate passed when it
   was skipped. If something failed, report the failure with evidence, not a
   polished summary. The owner explicitly prefers precise bad news over vague
   good news.
5. **Never weaken a gate or an assertion to make it pass.** If a gate fails, fix
   the product or prove the gate wrong with evidence and document why.
6. **Commit to `main` and push to GitHub after every completed wave.** The remote
   is the source of truth. Merging to main deploys production via Vercel.
7. **Micro-details matter everywhere** — loading, empty, error, and recovery
   states; keyboard behavior; focus rings; the exact wording of a label. The
   owner feels the gap between "working" and "finished" even when he can't name
   it. Close that gap in small, verified steps.
8. **Take the time to do it right.** The owner has repeatedly said "take your
   time, make no mistakes." He would rather wait for correct work than receive
   fast broken work.

---

## 3. Architecture map

```
React 19 + Vite + Tailwind v4 + Motion (frontend)
Cloudflare Worker + Durable Objects + R2 (backend)   worker/
WebRTC with WebSocket fallback (live rooms)
Browser persistence (IndexedDB/OPFS) — saved items, drafts, outbox
Service worker / PWA paths                          public/sw.js
```

Key frontend files:

- `src/lib/SessionContext.tsx` — session/rejoin/stay-connected state machine.
  **The most delicate file in the repo.** Read it fully before touching rejoin.
- `src/lib/connectionState.ts` — the canonical connection-state derivation.
  UI must never derive its own (enforced by `lint:connection-truth`).
- `src/lib/hop/hop.ts`, `src/lib/hop/useHopClient.ts` — Hop (stay-connected)
  protocol and client.
- `src/lib/useSpaceClient.ts`, `src/lib/devSpaceBackend.ts`, `src/lib/space/` —
  Temporary Spaces client and the dev-backend mirror.
- `src/lib/webrtc.ts` — transport; OPFS writers are dynamically imported only
  for large receives. `src/lib/socket.ts` — socket.io is dynamically imported
  only in socket.io mode. **Preserve these dynamic imports; they are load-bearing
  for the bundle budget.**
- `src/lib/messages/en.ts` + 12 other locale files — ALL copy lives here.
  Never hardcode strings in components. New copy goes into every locale file;
  if unsure of a translation, keep the English string rather than inventing one.

Key worker files:

- `worker/src/space.ts` — Temporary Spaces Durable Object. Storage model:
  direct uploads ≤90 MiB (DO chunks bounded, or R2 when bound); multipart above
  90 MiB requires the R2 binding; 256 MiB per-space content budget
  (`SPACE_CONTENT_BYTES_MAX`); 500 item rows (`SPACE_ITEMS_MAX`).
- `worker/src/room.ts`, `lobby.ts`, `shard.ts` — live rooms and pairing.
- `worker/src/circle.ts` — Circles (the zero-knowledge pairing path).
- `worker/src/limits.ts` — quotas. Read this before claiming any limit.

The Quick Share bridge: `bridge/` — a zero-dependency Node proof-of-concept
receiver for Google Quick Share (mDNS advertisement, UKEY2 handshake,
AES-256-GCM secure channel, byte-exact assembly). See §10.

---

## 4. The reliability spine — invariants you must never break

These were fixed at great cost and are protected by browser gates. Breaking any
of them is a product-critical regression.

1. **Canonical connection states**: `live`, `away-returning`, `reconnecting`,
   `waiting`, `offline-terminal`. They come from `connectionState.ts` only.
   Terminal offline must be visually distinct from recoverable states.
2. **Composer pinning**: once a room is established, network transitions must
   never unmount the composer or tear away the room UI. A legacy reconnection
   branch once did this — it is gone; never reintroduce anything like it.
3. **Honest delivery state**: queued messages are never marked delivered. The
   durable outbox survives reloads; items send when the connection honestly
   returns.
4. **Dead-room honesty**: rejoining a dead room must produce an explicit verdict
   ("this room is gone") plus a forward action — never silence. The verdict
   outranks queued persistence writes. Once a room is declared dead, it must
   never be re-offered (both `saveStoredSession` and `saveLastStayRoom` cleanup
   paths — they must stay consistent).
5. **Hop is a choice, not a trap**: pending joins can be withdrawn; waiting
   state survives sheet close/reopen and reload on both inviter and joiner
   sides; a withdrawn join stops haunting the inviter.
6. **Spaces truth**: server-backed, content retained up to 30 days, files
   supported per the §3 storage model. Every member must be able to see and
   share the space code (the `codeBySpace` mirror in join responses). A broken
   space link must say which side of the link/token flow failed, not one
   generic error.
7. **Nearby means same-network**: opening ShareTexts outside a room starts one
   time-bounded 10-minute visibility window per fresh tab unless the user turned
   Nearby off. Never imply permanent visibility or discovery across unsupported
   networks.
8. **Multi-device scoping**: per-device participant ids; actions on one device
   must not corrupt another's state.

The browser gates that prove these live in `scripts/verify-*.mjs` and are
**load-sensitive — run them serially, never concurrently with heavy builds or
each other.** Loopback self-healing can outrun Playwright sampling under load;
that is a known flake mechanism, not a product bug. If a gate flakes, rerun it
on a quiet machine before concluding anything.

---

## 5. Truth-in-copy law (privacy/security claims)

`PROTOCOL.md` is the authoritative statement. Rules with teeth:

- **Never write "end-to-end encrypted"** for ordinary rooms. Rooms are encrypted
  in transit. The zero-knowledge claim is scoped to **Circles only** (server
  cannot read Circle ciphertext) — never extend it to rooms or spaces.
- **Never write "nothing is stored"** or equivalent. Temporary Spaces store
  content server-side until closed or expiry (up to 30 days). Saved items live
  in the user's browser.
- Never claim DDoS-proof, unhackable, or absolute security anything. You may
  describe concrete mechanisms factually (rate limits, quotas, encryption in
  transit) when they exist in code.
- Never claim AirDrop/Quick Share protocol compatibility beyond what is proven
  (see §10 for exactly what is proven).
- `npm run verify:claims` enforces much of this mechanically — 11 rules plus
  self-tests. It must stay green.
- Trust pills/facts on the landing page must be **verifiable by a skeptic**:
  "No account", "Nothing to install", "Nearby turns itself off", "Spaces expire
  within 30 days" — that is the caliber of every claim.

---

## 6. The gate system — how this repo verifies itself

The exact commands, in the order to run them for a full wave:

```
npm run lint                        # tsc --noEmit — the type system is strict; keep it so
npm run worker:typecheck
npm run worker:test                 # worker unit/integration (339+ tests)
npm run smoke:local                 # pairing smoke
npm run verify:layout               # desktop geometry, sheets, no-flash, room first frame
npm run build
npm run verify:bundle               # entry-chunk budget ~180 KB gzip — a hard product value
npm run verify:claims               # privacy/copy truth
npm run verify:deadcode             # knip ratchet, exact baseline comparison
npm run verify:import-boundaries    # AST-based architecture enforcement
npm run lint:connection-truth       # no forked connection-state derivations
```

Specialized browser gates (serial only!): `verify:hop`, `verify:stale-room` behavior,
`verify:space`, `verify:browser`, `verify:history-sync`, `verify:multidevice`,
`verify:zero-knowledge`/`verify:zk`, `verify:circle-crypto`, `verify:outbox`,
`verify:message-reliability`, `verify:room-connection`, `verify:sheets` and more —
list them with `node -e "console.log(Object.keys(require('./package.json').scripts).join('\n'))"`.
`verify:fast` bundles the quick deterministic set.

The **pre-push hook** (`.githooks/pre-push`) runs `verify:bundle` always and
`verify:layout` when the push touches `src/` or `public/`. Emergency skip:
`SKIP_PREPUSH=1 git push` — using it without a genuine emergency is a violation
of §2.5.

Dead-code ratchet: `node scripts/verify-deadcode.mjs --write-baseline` rewrites
the baseline — do this only deliberately, after reviewing every item you are
blessing. Never mass-delete baseline entries without understanding whether they
are dynamically referenced.

Mutation testing exists for the room model: the suite's teeth are proven, not
assumed — when you change room logic, expect that injected mutants must die.

### Infrastructure hazards (learned the hard way)

- **HEAD corruption incident**: once, after an interrupted gate process, the
  checkout's HEAD silently moved to an old commit while the working tree stayed
  new. A push rejection exposed it. **Rule: run `git log --oneline -1` and
  confirm HEAD matches `origin/main` before every commit.** If a push rejects
  non-fast-forward after you just pushed, suspect this first.
- Gates write generated files: `public/sitemap.xml`, `docs/redesign/shots/*.png`.
  Inspect before committing; revert unrelated churn (`git checkout -- <paths>`).
- Windows path mangling created a stray worktree directory inside the repo once
  (`UsersgarvdShareTexts...`). Check `git worktree list` periodically.
- Agent processes competing for CPU make browser gates flake. Serialize heavy work.

---

## 7. Mistake catalogue — real incidents, never repeat

1. **The composer vanished during network drops** because a legacy branch
   unmounted chat UI in recoverable states. Lesson: recoverable states keep the
   room UI mounted, always.
2. **Silent dead-room rejoin**: failure set `stayGone` without a closed reason,
   so the user was told nothing. Lesson: every failure path needs an honest
   verdict AND a forward action.
3. **Zombie room re-offer**: one cleanup path cleared session storage but not
   the stay-room pointer. Lesson: cleanup must be total and consistent across
   every path — grep for all writes, not just the one you found first.
4. **Space code invisible to some members**: the chip depended on locally stored
   state missing for some join paths. Lesson: derive display state from server
   truth, not from whichever local cache happened to be populated.
5. **"Public code"/"Self-hostable" trust pills** shipped on a proprietary
   product. Lesson: audit claims surfaces for positioning drift, not just truth.
6. **A generic "something went wrong" for broken space links** hid which side
   failed. Lesson: error copy must distinguish failure causes the user can act on.
7. **The first trust showcase was structurally correct but visually weightless**;
   the owner rejected it. Lesson: correct structure ≠ finished design. Measure
   craft: contrast ratios, target sizes, overflow at 320px–1440px, RTL, German/
   Japanese wrapping, reduced-motion. See §8.
8. **The homepage served crawlers 150 characters** for months while looking fine
   in browsers. Lesson: always check what is served, not what is rendered —
   `curl`, prerendered output, view-source. JS-dependent content is invisible
   to a third of your audience (crawlers, AI engines, link unfurlers).
9. **compare-localsend.html claimed LocalSend is native-only** after LocalSend
   shipped a web version — and the meta description stayed wrong even after the
   body was fixed. Lesson: competitor facts rot; re-verify against official
   sources; check meta/body/FAQ/schema consistency, not just one surface.
10. **Emulator-first proof attempts hit environmental walls** (NAT, first-boot
    load, mDNS). Lesson: understand the networking before concluding a protocol
    failure. A timeout under load is not a bug; prove it before patching.
11. **An agent edited beyond its brief** (code comments when asked for docs) —
    the edits turned out accurate, but the lesson stands: review every hunk of
    delegated work before committing. Trust, but diff.

---

## 8. Design and copy rules (the craft floor)

Read before ANY visible change, no exceptions:
`docs/owner-briefs/vision-and-feelings.md`, `docs/owner-briefs/design-references.md`
(the owner's own words — they outrank everything except the gates),
`docs/design-playbook/README.md`, `docs/craft-rules.md`,
`docs/redesign/motion-policy.md`.

Hard rules:

- One primary action per screen. One radius scale with concentric nesting.
  Aligned edges. 4px spacing steps.
- **Animate only `transform` and `opacity`.** Interruptible motion uses springs;
  tokens from `src/lib/motion/tokens.ts`. Everything works identically under
  `prefers-reduced-motion: reduce` — motion is replaced, information is kept.
- Transfers are represented as **individual items/components, never chat
  bubbles** — this is not a chat app and must not feel like one.
- New copy: plain words, no filler, all 13 locale files. Technical names
  (AES-256-GCM, ML-KEM-768, TLS/TCP/IP) stay in English with `lang="en"
  dir="ltr"` even in RTL locales.
- The trust showcase is the six-layer protocol reference plate (semantic
  `<ol reversed>`, layer numbers, names left, responsibilities right,
  cryptographic lockups inside the Security layer, facts separated from
  proofs because "No account" is a product fact, not a cryptographic proof).
  TLS/TCP/IP/ICE sit below Discovery as the internet's own stack — we reference
  that model honestly, we never claim to own it.
- Accessibility floor: 44px targets, visible 2px focus outlines, measured
  contrast, zero horizontal overflow 320–1440px, RTL mirrors correctly.
- Rams `quick_review` after UI edits is required by user-level rule — it is
  currently unavailable in this environment (no RAMS_TOKEN/MCP). Document that
  honestly; use manual craft review + the mechanical gates as the substitute,
  never claim Rams-certified.

---

## 9. SEO/AEO/GEO state

Done and live (production-verified):

- Crawlable homepage: 150 → 4,126 characters served without JS, truthful
  WebApplication+FAQ schema, crawlable H1, exact limits.
- `/snapdrop-alternative` exists (was a 404 while users search exactly that).
- Eight money pages deepened to ~1,000+ words answer-first content with
  verbatim-matched FAQ schema, HowTo/BreadcrumbList/TechArticle markup,
  checked dates, candid alternatives.
- Changelog consolidated — legacy dated entries moved verbatim into the
  canonical `/changelog`; `/guides/changelog.html` redirects there.
- `aeo/` holds the evidence base: competitor scans, query snapshots, the
  paste-pack for measuring AI-engine answers. `verify:seo` — 288 checks green.

Remaining (mostly owner-side):

- Search Console + Bing verification and sitemap submission — needs the owner.
- Real consumer-AI answer collection using `aeo/paste-pack.md` — the baseline
  is honestly unmeasured.
- External authority (real third parties writing about ShareTexts) — the
  largest gap no on-page work closes. Distribution beats optimization here.
- `/pricing` is a 404 — decide: keep it or make a truthful limits page.

---

## 10. Quick Share / AirDrop compatibility — exactly what is true

**Quick Share — proven end-to-end against Google's real implementation**
(committed evidence in `bridge/docs/emulator-proof/`):

- The bridge advertised via mDNS and was **discovered by the real Nearby Share
  picker** in a stock Android 14 emulator (screenshot: picker-discovery.png).
- Full UKEY2 handshake completed (PIN-derived), AES-256-GCM channel
  established, text payload transferred byte-exact, `transfer-complete` in
  ~1.9 s (log: bridge-session.txt). Sender UI showed the green success check.
- Honest limits: file payloads not yet exercised end-to-end in the emulator
  (Android content-URI automation fought back; file assembly is byte-exact
  proven in loopback). Emulator needed a multicast-injection chain because of
  NAT — **physical phones need none of it**; the physical path is simpler.
- Handshake timeout raised 10 s → 30 s after a first-boot-load timeout —
  tolerance, not a protocol change.
- **NOT yet proven on physical hardware.** The owner's 5-minute test:
  `cd bridge && npm start` on the same Wi-Fi; share text on the phone →
  Nearby/Quick Share → tap the machine → compare PIN → accept. Report three
  outcomes: discovery, connection, delivery. Until then, no marketing claim
  beyond "proven against Google's implementation in emulation".
- The consent prompt is intentional anti-interloper design (`--auto-accept`
  exists only for unattended testing — never present it as the product default).

**AirDrop — the honest truth**: the protocol is proprietary, certificate-pinned,
and no third-party receiver has ever existed outside reverse-engineering
research fragments. Nobody ships it; claiming it would be a lie. The universal
interoperability path is `navigator.share` — on phones it opens the OS share
sheet which itself offers AirDrop. That path is implemented and fires within
~0.4 ms of tap. This is the only honest door, and it is a genuinely good one.

---

## 11. State of the world as of this handoff

Live on main/production: the reliability spine, canonical connection truth,
Hop/Spaces/rejoin honesty wave, keyboard-depth, bundle diet (critical path
~171 KB gzip after the dynamic-import surgery), the protocol-stack trust plate,
proprietary positioning purge, SEO dominance wave, spaces storage-model truth
corrections, software-factory governance (dead-code ratchet, import boundaries,
connection-truth lint, mutation-tested gates), Quick Share bridge proof.

In flight / pending when this was written, with later completion status inline:

- **Red-team heatmap — DONE, and it has teeth.** `docs/redteam-heatmap.md`:
  0 critical / high / medium / low findings, every one with file:line evidence
  and confidence classification, plus honest "looked solid" sections (space
  expiry authz, READY-only visibility, ownership-checked deletes, hashed
  manage keys all verified sound). **Both confirmed logic errors are FIXED**:
  the Stay Connected expiry bug (commit `0b504f97` — persisted `stayExpiresAt`
  deadline, regression test `runStayEmptyExpiry`; never reintroduce recomputed
  deadlines) and the forgeable Nearby invitation acceptance (commit
  `ea04fd5e` — worker records invitations keyed inviter/invitee with crypto
  nonce + 60s expiry, consumes them atomically single-use in a transaction,
  rate-limits 10/min per inviter, sweeps expired records; clients drop
  nonce-less invitations and accept only results matching an in-flight nonce;
  regression test `runLobbyInviteCorrelation` covers forgery, replay,
  wrong-nonce-no-burn, cross-device, expiry, rate limit and the honest flow).
  **Completed after this handoff**: gap-frame write amplification (commit
  `c80b630f` — one canonical ciphertext per room sequence plus bounded
  per-recipient sequence references), registry TOTP population scanning
  (indexed-registry wave — write-time in-memory reverse index, rolling-window
  maintenance, candidate-only validation, paginated cold-start rebuild), and
  Temporary Spaces aggregate quotas (central leased ledger with per-IP and
  global DO/R2 byte lanes plus item budgets, exact-once release, expiry-alarm
  reconciliation, streamed byte metering, conservative ambiguous-write
  accounting, and duplicate-upload publication race fixes; pre-upgrade spaces
  keep the old local-cap contract and age out within seven days), and
  low-entropy discovery hardening (TOTP validation narrowed to ±1; public
  room-code, short-link, and space-code discovery now share adaptive
  hashcash-style proof-of-work with per-IP and deployment-wide pressure
  buckets, exact-once proof spending, precise hit refunds, difficulty
  escalation, expiry sweep, fail-closed edge behavior, and CORS support for
  `x-discovery-proof`). The frontend proof solver/retry flow is intentionally
  not implemented in that backend wave; `docs/paul-discovery-pow.md` is the
  exact handoff for the frontend agent. Until that frontend ships, a user who
  hits a 428 challenge can see an ordinary failure instead of automatic
  progress, so coordinate deployment order carefully. Operator alerting and
  faster expiry for large inactive spaces remain separate work.
  **Remaining backlog, in the report's own order**: abuse economics —
  Sybil circle quotas; abandoned upload lease squatting (lease expiry +
  creator-visible deletion); long-term: static bearer credentials are
  equivalent to membership — accept and surface, or redesign. Low-entropy
  discovery codes are still capabilities rather than secrets; proof-of-work
  raises scan cost but does not remove that credential-shape weakness.
- Physical-phone Quick Share test — owner-side, see §10.
- Repo privacy — DONE: the owner flipped the GitHub repo to private.
- Rams review — blocked on credentials, see §8.
- Locale verification warnings — some natural technical translations trigger
  warnings; review individually, never weaken the checker.

Known-flaky infrastructure: browser gates under CPU load (run serially),
generated-file churn after builds (inspect before committing).

Useful hygiene commands:

```
git log --oneline -1 && git fetch origin && git status   # before ANY commit
git worktree list                                        # stray-worktree check
npm run verify:fast                                      # quick deterministic gate set
```

---

## 12. How to think while working here

- **Evidence before assertions, always.** Measure, then speak. If you cannot
  measure it, say that it is unmeasured — that is an honest and useful answer.
- **The gap the owner feels** between the current product and the dreamed
  product is real, and it is closed by exactly one mechanism: small, verified,
  honest improvements compounding. Not grand gestures.
- **Read the owner's briefs first, every session.** They are short. They are
  the spec.
- **When you finish something, prove it finished** — gates, screenshots, curl
  output, byte comparisons. "Done" without evidence is a guess.
- **When you cannot finish something, say exactly what blocks it** and what you
  tried. Never silently drop it.
- The owner asks direct questions and expects direct answers — including "is it
  done or not", "why didn't you answer", "what exactly happens when I run this
  command". Answer the actual question first, then the context.
