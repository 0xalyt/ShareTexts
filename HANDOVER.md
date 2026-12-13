# ShareTexts — handover for the next coding agent

Read this first. It is the owner's vision, the house rules, the exact workflow
(including how and when to push), and the honest state of the work as of
**20 Nov 2026**. Nothing here overrides a gate in the repo; where they disagree,
the gate wins and you fix the code, not the gate.

---

## 1. What the product is

ShareTexts is **"AirDrop for everyone"** — a browser-to-browser transfer tool.
Two devices, one page, nothing to install, no account. Send text, links, files,
images, video; the receiving device gets originals (no compression), and when
the room closes everything disappears. Rooms can also be **hosted for 7 days**
so a link can be opened later.

Live surface: the landing (`/`), a send/receive room (`/r/:code` and the
`?room=` entry points), `/docs`, legal pages, and a small marketing set
(`/guides/*`, comparison pages).

Stack: **Vite + React + TypeScript** front end, an **Express + Socket.IO**
server (`server.ts`, bundled to `dist/server.cjs` by esbuild), an optional
**Cloudflare Worker** in `worker/` for edge pieces. No native app; there is no
Expo/React Native project anywhere — do not add one.

## 2. The owner's vision (this is the brief, not decoration)

Written from repeated instructions across sessions. Treat it as acceptance
criteria, not mood:

- **Apple-level polish.** Every surface should feel considered: typography,
  spacing, motion, the weight of a shadow. "If it looks like a template, it is
  wrong."
- **Buttery smooth, native feel**, on a low-end Android on 3G *and* a 6GHz
  desktop, in every browser. No jank, no layout shift, no blank frames.
- **Animations are never the only carrier of meaning.** On a device with
  animations switched off, *everything must still work and still be
  understandable* — the information an animation would have shown must already
  be in the still state. This is the single most repeated instruction.
- **Everything is touch-, click-, gesture-friendly and interruptible.** A
  gesture in flight must be able to change its mind mid-way.
- **Soul.** The app must not feel dead: micro-interactions, haptics on the
  meaningful actions (never a buzz for every tap), honest feedback, quiet
  details.
- **Honesty in copy.** No invented numbers, no fake social proof, no claim the
  protocol cannot keep (e.g. "delete" says *this device's copy*, because the
  other device keeps what it received).
- **"Don't make mistakes. Strictly."** Verify before saying done. Report what
  was not checked.

Taste rules that have already been settled by the owner — do not re-litigate:

- The hero headline is one statement on two lines at **equal weight** (56px,
  700, full ink), centred at every width: `Share [cycled noun]` /
  `between any devices easily.`
- Under it, a pill: **"Introducing Airdrop for everyone"** (key
  `home.subheading`), then the live count, then the two glossy doors.
- The "Three things it does" stories are **hand-drawn vector scenes**
  (`src/components/landing/StoryArt.tsx`), not screen recordings. Keep it that
  way; the recordings were removed on purpose.
- One corner-radius family on the landing (≤ 4 radii), sections on one left
  edge and one width, 4px spacing grid, ≥ 48px seams, ≥ 48px primary targets.
  `verify:basics` enforces all of this.

## 3. House rules (non-negotiable)

1. **Every user-visible string goes through `t()`** and exists in **all 11
   locales**: `en, de, es, fr, hi, ja, pt-BR, pt-PT, zh-Hans, zh-Hant, ar`
   (`src/lib/messages/*.ts`). Adding a key to `en.ts` alone breaks the gate.
   Arabic is RTL — check it.
2. **Never weaken or skip a gate.** No `skip`, no loosened assertion, no
   `// @ts-ignore`, no disabling a test to get green. If a gate is genuinely
   wrong, say so and fix the gate *visibly*, with the reason in the commit.
3. **`npm run verify:claims` must stay clean** — it greps marketing copy for
   claims the product cannot support. Reword copy rather than exempting it.
4. **`npm run smoke:local` must be green before anything touching `src/` or
   `public/` is pushed.**
5. **Secrets never enter the repo.** No keys in code, `.env` files, logs or
   chat. `.env` is the owner's; don't print it.
6. **The owner has pre-approved pushes to `main`** for this project (that is
   the only branch in use). Do not push to other branches or force-push. Do not
   open PRs. Do not `git push` anything you have not committed deliberately.
7. **Never stage `docs/redesign/shots/m2-desktop-*.png`** — build scripts rewrite
   them; committing them is noise.
8. Work inside `C:\Users\garvd\ShareTexts\.freebuff\ShareTexts`. That is the
   project root.

## 4. How to run it

```bash
cd "C:/Users/garvd/ShareTexts/.freebuff/ShareTexts"
npm run dev                 # tsx server.ts — dev server, default port 3010
PORT=3010 npm run dev       # force the port (see gotcha below)
```

Production check (what the owner looks at):

```bash
npm run build                                   # 3–6 minutes on this machine
PORT=3023 NODE_ENV=production node dist/server.cjs   # http://127.0.0.1:3023
```

**Gotchas that have already cost hours:**

- `PORT` sometimes arrives as `0` from the runner environment; the server then
  binds a random port and prints `http://0.0.0.0:0`. Always pass `PORT=3010`
  explicitly when starting dev yourself.
- **Restart the production preview after every build** — `dist/` is what it
  serves, and the old process keeps the old bytes.
- Cold Vite dev SSR is slow on this machine (6–60 s for the first `/`). A gate
  or a Playwright `page.goto` timing out at 30 s usually means "cold and
  loaded", not "broken". Warm it with `curl` first, then run the gate.
- **Kill leftover processes between sessions.** Orphaned `tsx server.ts` and
  `dist/server.cjs` trees from interrupted runs will starve the machine and
  make every browser gate time out. Find them by PID, never by name pattern:
  ```bash
  powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Select-Object ProcessId,CommandLine"
  ```
  Kill by port for a server: `netstat -ano | grep :3010` → `taskkill //PID <pid> //F`.
- Builds and any command over ~4 minutes must run as a **background** command
  with output redirected to a file, then be polled. Do not `nohup … &` inside a
  synchronous command.
- `page.goto` / screenshots: the in-app preview tools are unreliable here.
  Write a throwaway Playwright script under `scripts/_tmp-*.mjs`, write PNGs to
  `film/out/`, read those images, then delete the script.

## 5. How to verify (the honest order)

Cheap → expensive; stop when the change is covered:

| Command | What it protects |
|---|---|
| `npx tsc --noEmit` (`npm run lint`) | types |
| `npm run verify:claims` | marketing honesty |
| `npm run build` | the real artifact |
| `BASE_URL=http://127.0.0.1:3023 node scripts/verify-basics.mjs` | landing layout law |
| `npm run smoke:local` | end-to-end: create room, pair, send text/link, no console errors |
| `npm run verify:layout` | `desktop, sheets, no-flash, room-paint, basics` in a real browser |
| `npm run verify:bundle` | entry ≤ 180 KB gzip, locale chunks, no empty chunk |
| `npm run verify:deadcode` | exact no-growth ratchet over the Knip dead-file/export/type baseline |
| `npm run verify:import-boundaries` | one-way runtime dependency graph; worker, browser, film, bridge and tooling stay separate |
| `npm run lint:connection-truth` | views/components cannot fork the canonical reconnect model from raw connection signals |

Feature-specific gates already exist and should be used instead of inventing
new ones: `verify:landing-motion`, `verify:entrances`, `verify:tabs`,
`verify:sheets`, `verify:sheet-drag`, `verify:composer`, `verify:mobile-ui`
(`test:mobile`), `verify:states`, `verify:form`, `verify:typing`,
`verify:room-feed`, `verify:icons`, `verify:neutrals`, `test:theme`,
`verify:reactions`, `verify:resume`, `verify:csp`, `verify:seo`,
`verify:fast` (the pre-push-safe subset of unit-ish checks).

### Software-factory architecture gates (12 Dec 2026)

- `verify:deadcode` is a **ratchet**, not a cleanup fantasy. Knip 6.51.1
  currently reports the historical baseline in
  `scripts/verify-deadcode.baseline.json` (177 files / 317 exports / 56 types /
  36 duplicate named/default pairs). New dead code fails immediately; fixing an
  old item also fails until the baseline is regenerated with
  `node scripts/verify-deadcode.mjs --write-baseline` in the same commit. The
  baseline file records why dynamic `/src/...` browser-gate URLs, diagnostic
  scripts and legacy dual export shapes are not blindly deleted.
- `verify:import-boundaries` parses real static and dynamic imports with the
  TypeScript AST. The product direction is composition → views → components →
  lib → messages/types. Runtime code may not import `worker/`, `bridge/` or
  `scripts/`; locale files may import only locale siblings; production may not
  import `src/film`; dev pages may be lazy-loaded only by `src/main.tsx`; the
  Worker may share only the pinned pure kernel `src/lib/sha256.ts` and
  `src/lib/binaryUtils.ts`. There is no baseline: the graph was clean when the
  gate was added, so new coupling fails.
- `lint:connection-truth` is the one custom lint added from recurring git
  history. Repeated stale/reconnect fixes led to the canonical
  `deriveRoomConnection` model; the lint forbids `partnerConnected`,
  `peerEverJoined` and `linkEverConnected` in `src/components` and `src/views`.
  `partnerConnecting` remains allowed only because the landing orchestration
  still uses that edge for its pre-room panel transition; do not treat it as a
  general connection verdict.

### Mutation spot-check evidence (12 Dec 2026)

Eleven manual mutants were injected one at a time into four critical pure
functions, the relevant gate was run, and the source was restored after every
run. Initial score: **9 killed / 2 survived**. The survivors were real test
holes, not acceptable behaviour, so regression assertions were added and both
mutants were killed on rerun. Final score: **11/11 killed**.

| Function | Mutation | Result and evidence |
|---|---|---|
| `deriveRoomConnection` | inverted live evidence (`liveCount > 0` → `=== 0`) | killed by `verify-room-connection.mjs` (`first handshake is connecting`) |
| `deriveRoomConnection` | dropped the single-device repair guard around `linkEverConnected` | **survived initially**; added a multi-device never-connected assertion, rerun killed |
| `deriveRoomConnection` | terminal `every` → `some` | killed (`one live recipient keeps the room aggregate live`) |
| `roomMessageGroups` | one-minute boundary `<` → `<=` | **survived initially**; added exact 59.999s/60s boundary assertions, rerun killed |
| `roomMessageGroups` | inverted sender equality | killed by grouped-file shape assertion |
| `roomMessageGroups` | dropped fan-out recipient grouping guard | killed by recipient boundary assertion |
| `transferActivitySummary` | percent cap 99 → 100 | killed (`100% bytes is not completion`) |
| `transferActivitySummary` | inverted complete-progress condition | killed by byte-weighted progress assertion |
| `transferActivitySummary` | dropped `recipients?.length` null-safety | killed with `TypeError` on ordinary messages |
| `totpAt` | counter byte loop starts at 6 instead of 7 | killed: 0/400 Worker parity and 0/100 otpauth parity |
| `totpAt` | HMAC inner pad `0x36` → `0x37` | killed: 0/200 HMAC vectors plus TOTP parity failures |

**Known pre-existing reds / flakes** (not caused by your change — say so, don't
"fix" them by weakening):

- `verify:visual-system` — raw hex in `HeroDeviceDemo.tsx` / `QrArt.tsx`,
  and a `rounded-br-[3px]`.
- `verify:dna` — sheet-drag flakes.
- `verify-browser sheets` — flakes when run inside the combined gate; reruns
  standalone green (14/14).

## 6. How work is committed and pushed

Commit style in this repo: a **plain-English imperative subject**, then a body
that explains *why* (the problem, what was rejected, what the trade-off was) —
see `git log` for the register. No emoji in the subject.

The repo has hooks installed (`git config core.hooksPath .githooks`):

- **pre-push** runs `npm run verify:bundle` and then, if the push touches
  `src/` or `public/`, `npm run verify:layout`. A red pre-push **aborts the
  push**. That is the intended behaviour: fix the code. `SKIP_PREPUSH=1` exists
  for genuine emergencies only — never use it to ship an unrelated change.
- If the pre-push browser gates die with `page.goto` timeouts, the cause is
  almost always the dev server (cold/orphaned), not your diff: kill the port,
  start one clean server, warm it with `curl`, push again.

Because pre-push can take 4–8 minutes here, run `git push` as a **background**
command with a log file and poll it, otherwise the tool call is cancelled
mid-push and you cannot tell whether the push landed.

Where things go: remote is `https://github.com/0xalyt/ShareTexts.git`, branch
`main`. Owner pre-approved; no PRs.

## 7. Code map

```
server.ts              Express + Socket.IO: rooms, presence, uploads, SSR shells
src/views/             SingleScreenApp (landing + shell), ChatView, SpaceView,
                       NearbyDevices, Docs, Legal, ReceiveScreen
src/components/        The component layer. Notable:
  ShuffleHeading.tsx     hero: "Share [noun]" measured slot + promise line
  landing/StoryArt.tsx   the three hand-drawn landing scenes
  marketing/             LandingSections (ThreeThings, SectionHead, FAQ), FaqSection
  MessageCard.tsx        a message row: long-press / right-click / action menu
  MessageActions.tsx     tapback strip + action menu (portal)
  PullToRefresh.tsx      grain-ring dissolve, wired to chat + space
  ui/                    Detent, ScreenStack, sheets and dialogs
src/lib/               i18n + messages/ (11 locales), motion tokens, haptics,
                       loops.generated.ts (legacy, now unused by the landing),
                       space/useSpaceClient, richText, itemState, speedEngine
src/styles/apple-dna.css   the component layer: glossy buttons, hero type,
                           `.st-*` motion recipes, `.st-art-*` (new)
src/film/              the hero film (canvas) + `?mode=hero` capture mode
scripts/               every gate (verify-*.mjs), smoke, film render, generators
worker/                optional Cloudflare Worker
```

Motion law: `MotionConfig reducedMotion="user"` wraps the app (`src/main.tsx`),
and CSS motion lives behind `@media (prefers-reduced-motion: no-preference)`
with the still state carrying the meaning. Keep both.

## 8. State on 20 Nov 2026

**Everything is pushed.** `main` is level with origin as of the handover
commit, including `729bcf8` (the equal-weight, centred promise line) and this
document. Confirm with `git status -sb` before you start — if it is ahead, a
push is the first job (see §6; warm :3010 with one `curl` first, the pre-push
browser gates only time out on a cold server).

**Shipped this week:** the three landing graphics (`3da2921`), the hero film
rebuild (`bc33a37`), the pull-to-refresh dissolve (`319df43`).

**Known bug, diagnosis finished, fix not written:** the message action menu
(`src/components/MessageActions.tsx`) is unreachable by keyboard. It opens,
renders `role="menu"` with `role="menuitem"` rows, but never moves focus into
it, so a keyboard user's Tab walks to the next message; Escape closes without
returning focus. The fix is specified in the file's own terms:

- capture `document.activeElement` on open, focus the first `[role="menuitem"]`
  (with `preventScroll`) on the next tick;
- `ArrowUp`/`ArrowDown`/`Home`/`End` roving focus inside the menu;
- `Escape` closes **and** restores focus; `Tab` closes without restoring
  (it means "I'm done"); a pointer-outside close must not steal focus back;
- keep the listeners keyed on `open` alone and read `onClose` through a ref —
  `MessageCard` passes a fresh arrow every render, so a naive effect re-runs
  (and would re-focus) on every progress tick.

**Temporary files to delete if present:** `scripts/_tmp-audit.mjs` (a
throwaway a11y sweep: unnamed controls, click-traps, sub-44px targets,
duplicate ids, focusables inside `aria-hidden`). If it survives, it is worth
running once against `/?audit=1` and acting on what it prints.

**Open threads worth taking next, in the owner's priority order:**

1. A real click-through of Send → pair → room → receive on a phone viewport,
   logging every rough edge, then fixing them in order. The gates cover the
   big mechanics; this is where "soul" is won or lost.
2. The chat surface in the same detail: arrival, send, copy, delete, tapbacks,
   selection mode, scroll anchoring, composer behaviour on a real phone
   keyboard.
3. Accessibility sweep: focus order, visible focus rings, `aria-live` on
   arrival/errors, landmarks, the audit script above as the starting list.
4. Reduce-motion parity audit, surface by surface: for each animation, ask
   "what does a user learn from this that the still state does not say?"

## 9. The free server quota is shared with real visitors (added 21 Nov 2026)

The deployed Worker runs on Cloudflare's free tier: 100,000 Durable Object
requests a day, for everyone. On 21 Nov it ran out, and until midnight UTC
nobody could create a room, pair, or use My devices on sharetexts.online.

- **Gates run against a local Worker, never production.** `verify:browser`,
  `verify:layout`, `verify:hop` and `smoke:local` pin
  `VITE_CI_LOCAL_WORKER=1` and `http://localhost:8787` themselves, and
  `scripts/start-ci-worker.mjs` starts that Worker (it works on Windows
  too). `verify-hop.mjs` also refuses to talk to the production mailbox
  unless `HOP_LIVE=1` is set on purpose.
- If a browser gate hangs on its first step, look for more than one process
  listening on 8787 (`netstat -ano | grep :8787`). Several Workers on one
  port answer nobody. Kill them all by PID and start one.
- Anything that asks the Worker on a timer, or on every page load, is a cost
  every visitor pays. Check that `curl <worker>/stats` returns 200 before
  blaming your own change for a pairing failure on the live site.
- A Worker change reaches users only after `npm run worker:deploy`. The
  site deploys from `main`; the Worker does not.

---

## Appendix — backend/core state, 5 Dec 2026 (this session)

Shipped and LIVE in production (commit `a7f0f608`, worker version `06f9bb06`):

- Circle mailbox hardened: RFC 8291-correct Web Push (byte-exact vector match),
  first-frame WS auth (no credentials in URLs), push-endpoint SSRF allowlist,
  invite collision handling, chunk-replacement byte accounting, legacy-item
  readiness, pinned rating shard (24h window survives UTC midnight).
- Client core: `src/lib/circle/live.ts` (CircleLive — signed socket per circle,
  backoff, clock-skew correction, close 4001 = removed), `src/lib/circle/push.ts`
  (subscription lifecycle), hop.ts wiring (instant inbox/receipts/membership,
  `hopPresence()`, `enableHopPush()` — needs user gesture, `removeLinkedDevice()`),
  sw.js hop push handler (doorbell for visible app, single replaceable
  notification otherwise). VAPID secrets set on production worker.
- Proof: verify-circle-e2e 10/10 against production. Worker suites 71/71 + 299/299.

### Gapless room relay — SHIPPED (commit `33b701b7`, deployed)

Store-and-forward per offline participant in the relay hot path; targeted
frames resolve regardless of liveness. 317/317 worker checks. Client dedupe +
hole detection in the engine router.

### Streaming item pipeline — SHIPPED (this session, 6 Dec 2026)

The 25 MB wall was a client memory artifact, not a protocol limit. It is gone.

- `src/lib/circle/sha256.ts`: incremental SHA-256 (FIPS-verified).
- `items.ts`: `sealItemStreaming` / `openItemStreaming` — same wire format as
  the reference seal/open (proven byte-identical in both directions), but
  chunks are produced/consumed one at a time through a `read(start,end)` /
  `fetchChunk(idx)` seam. Memory per item is ~1-2 MB regardless of file size.
- `outbox.ts`: payloads are stored SLICED in IndexedDB (`<itemId>/<idx>`
  records of 1 MiB, meta record carries `slices: N`); enqueue streams the
  source blob a megabyte at a time; the runner hashes in 4 MiB spans, then
  seals and uploads chunk-by-chunk (seal chunk → upload chunk → forget).
  Resume semantics unchanged: `doneChunks` still means uploaded; a resumed
  pass re-seals earlier chunks (CPU-only) but never re-uploads them.
  `payloadReader` handles legacy whole-record payloads transparently.
- `inbox.ts` (receiver side, this session): pieces land on disk AS THEY
  DECRYPT. `openItemStreaming` gained a `sink` seam; `makePieceSink` buffers
  small payloads in memory (below a 2 MiB spill line — zero extra IO for the
  common case) and streams big ones into piece records `<key>/<seq>`, one
  per decrypted chunk piece. The item record is written only after digest
  verification; a failed open discards every written piece. Small files are
  stored whole exactly as before; big ones store only a meta record
  (`pieces: N`). `inboxBlob` reassembles at open time — user-initiated,
  transient — never in the background path. `clearInbox` prefix-sweeps piece
  families. Receive-side peak memory is now ~1-2 MiB regardless of file
  size: the pipeline is memory-flat end to end, both directions.
  Known honest edge: a device that dies mid-download can orphan piece
  records (invisible, overwritten on retry); a sweep is future hygiene.
- `hop.ts`: HOP_MAX_BYTES 25 MB → 190 MiB (protocol arithmetic: 200 chunks x
  ~1 MiB minus header, with headroom under the worker's byte budget).
- Proof: verify-circle-e2e now sends a 2.5 MB + 137 file (3 chunks straddling
  every slice boundary) — byte-identical sha256 through production, 10/10.
  Slice-straddle arithmetic port-tested exhaustively (491/491).

### Lost-wakeup cure + chaos gate (this session)

`refreshInbox`/`runOutbox` shared in-flight passes — correct against double
sealing, but a trigger arriving mid-pass was swallowed by a pass whose
snapshot predated the item. On a healthy network, rapid-fire sends could go
silent for up to the 120-second backstop. Both runners now carry a dirty
bit: a trigger during a pass schedules exactly one more pass when it ends.
CAUTION — the obvious-looking identity cleanup (`pass.finally` comparing
`pulling === pass`) is a wedge: `.finally()` returns a NEW promise, the
comparison is never true, and the runner locks after its first pass. The
cleanup is unconditional; correctness comes from the single-pass invariant,
not identity. The chaos gate (`npm run verify:chaos`) is what caught it:
playwright's routeWebSocket does NOT intercept these sockets (empirically —
probe proved the socket exists while the route never fired), so chaos lives
inside the page: a non-subclassing WebSocket factory wrapper plus forcible
closes. 7 kills in 18 s, delivery 8/8 in order, receipts back. The vite
mid-test reload flake is harness-level: warm() now pre-imports hop.ts so
dependency re-optimization never force-reloads a page mid-assertion.

### Big-file memory proof, measured not inferred (this session)

`npm run verify:bigfile` moves a 30 MB file — six times the old wall —
through production byte-identical while sampling `performance.memory` in
both pages. Sender heap peak growth during the pass: ~52 MB; settled after
five idle seconds: 12.9 MB on a 30 MB file, and most of that residue is the
test page's own payload references, not pipeline state. The lesson the gate
encodes: megabyte-scale transients land in V8's large-object space, which
only major GC reclaims, so PEAK-DURING-ACTIVITY IS NOT A LEAK MEASUREMENT —
it mostly counts dead garbage awaiting collection. The honest assertion is
settled-after-idle. Sha256Stream audited and confirmed genuinely incremental
(64-byte block buffer only).

### Harness lesson: the dev server is the flake (this session)

`startDevServer` spawned the FULL server.ts (tsx compiling 1800 lines +
socket.io + helmet) for tests that only ever talk to the production Worker.
On a contended machine the process burned minutes of CPU with a starved
event loop before answering anyone — "dev server never answered" was never
a port problem. verify-multidevice spawns plain `vite` instead (the tests
never touch Express) and waits patiently: vite's first-request transform
burst is one-time per server process. ALSO: zombie node processes
accumulate across runs (each `npm run dev` is a tree: npm → tsx → node);
before blaming timeouts, count them (`Get-CimInstance Win32_Process
-Filter "Name='node.exe'"`) and kill only trees clearly spawned by tests
(tsx server.ts / npm run dev) — never the user's chrome/vite-preview/Kilo
processes. Windows Hyper-V port exclusion ranges are a separate real cause
of bind failures: `netsh interface ipv4 show excludedportrange protocol=tcp`.

### Multi-device correctness — PROVEN (this session)

`npm run verify:multidevice` — three real browser profiles chain-linked
through single-use invites against production, 15/15: fan-out reaches every
member exactly once in order; acks are tracked per device, never as a blur;
the sender's "delivered" fires on the FIRST ack (the receipt does not wait
for the slowest device); an offline device's backlog waits sealed in the
mailbox while other members keep receiving; nothing is ever acked on the
absent device's behalf; the waking device pulls the full backlog in order;
a chain-joined device sends back into the circle. Receipt semantics, stated
precisely: `syncDelivered` = at least one other member has it; mailbox
deletion (`tidy`) waits for every cached member — and membership refreshes
from the server, so a removed device stops blocking cleanup.

Hardening lessons encoded in the harness: the gates now navigate to
`public/test-shell.html` instead of the app shell — vite was pre-transforming
the ENTIRE app graph on first request — and vite watches are told to ignore
`**/.freebuff/**`: this checkout lives inside a Freebuff mirror that
recursively copies the repo into itself (node_modules included, several
levels deep), and watching that tree starved the event loop for minutes.
THAT was the true cause of every "dev server never answered" flake — not
ports, not load. The same exclusion now protects the app's own vite.config.

### Other open backend horizons (in priority order)

1. Bad-network chaos run of the hop live line (throttled 3G + flapping).
2. Real-phone push test: iOS PWA installed to home screen is the only iOS push
   path; confirm the silent re-subscribe on cold start keeps endpoints fresh.
3. Pairing without internet (mDNS-ish local discovery is impossible in
   browsers; the honest version is same-network Lobby discovery — verify the
   Lobby flow end-to-end on real phones, it exists but is lightly tested).
4. Anonymous usage counters for the landing page live count honesty.

### Reload-resume cure + the S6/S7/S8 proof (6 Dec 2026, late session)

**The unlink that never finished** (`958b23b8`): `navigator.serviceWorker.ready`
pends FOREVER where no worker is active — every dev session, every test
browser, every failed registration — and `disablePush` awaited it inside
`unlink()`. The device left on the server but never locally; runners flooded
`/items` with 403s; the sheet silently stayed open because `doUnlink` had
`.then` with no `.catch`. Three cures: `getRegistration()` everywhere
immediate answers suffice (it never pends), a bounded race around the whole
server farewell in `unlink()` (the network owes this device nothing; the
30-day sweep is the backstop), and `.finally()` in the sheet so the person's
confirmed choice can never wedge. verify-hop fully GREEN after, including
both unlink assertions and the no-console-errors gate.

**The watcher that never reloaded** (same commit): this checkout lives INSIDE
a `.freebuff` mirror, so `**/.freebuff/**` matched every project file —
invalidation died completely and vite served stale transforms forever. This
is why the first unlink fix "didn't work": the test was being served pre-fix
code. The ignore is now anchored absolutely at the project root. Verify any
dev-server mystery FIRST by curling the served module and comparing it to
disk — minutes were lost to that ordering.

**Consent now survives link re-formations** (`0f5e546d`): the new
verify-reload-resume gate caught a deadlock on its maiden run — sender
reloads mid-transfer, receiver is asked to accept the file AGAIN, and every
resumed chunk is silently dropped meanwhile. Cause: `acceptedFileOffers`
lived on the PeerManager INSTANCE; a re-formed link is a new instance with
an empty memory, and both the auto-accept check and the byte gate read it.
The set is module-scoped now (bounded 128, forgotten on cancel, destroy()
does not clear it — links dying IS the resume scenario). Consent belongs
to the transfer id, not to whichever socket carries it.

**S6/S7/S8 GREEN** (`npm run test:resume` — repointed at the new gate):
20 MB forced-relay transfers, byte-identical after: sender reload mid-send,
receiver reload mid-receive, both together. Known honest edges the gate
encodes: a receiver-side reload is asked for consent once more (that memory
honestly died with the page) and the transfer restarts from zero — the
receiver writes a durable contiguous floor to IDB every ~1% but NOTHING
reads it back yet. Wiring the floor into resume_query (or restoring OPFS
partials) is the performance follow-up, not correctness: bytes are never
lost either way.

### CI access + state notes

- The repo moved: it is `github.com/0xalyt/ShareTexts` now (not
  cookies0012 — the old API path 404s). Unauthenticated API reads work for
  runs/jobs metadata; job LOGS return 403 — when CI goes red, reproduce
  locally with the same step command instead of fighting for logs.
- CI hop failures rotate across engines (webkit one run, firefox the next)
  with chromium usually green — systemic flake, not assertion regressions.
  Prime suspect: the verify-hop timing surface against the 120 s backstop
  plus workerd-under-load instability (locally the runtime crashed
  repeatedly under circle chunk traffic — latency degraded to seconds
  first). Unproven either way; treat any single red engine as suspect until
  the same step fails twice in a row.

### Session closes: live-count honesty, workerd mystery, orphan reaper

- LIVE COUNT IS NOW HONEST BOTH WAYS. Two real lies died: (1) the users
  total was read-modify-written outside any transaction while DO requests
  interleave at storage awaits — simultaneous room events overwrote each
  other permanently; now transactional. (2) A room whose final zero-report
  died on the wire counted forever; entries now carry a re-report clock,
  rooms re-report from the alarm handler every 10min, and the Stats DO
  sweeps every 15min, reaping anything silent for 30. Proven in the worker
  harness: 326 pass incl. 9 new honesty checks.
- THE WORKERD CRASH MYSTERY IS SOLVED AND IT WAS NEVER LOAD. audit/worker.log
  lines 49-53 show the runtime crashing within seconds of BOOT, before any
  traffic — wrangler 4.120.1's miniflare on Windows. Bumped to 4.169.1:
  zero crashes across a 75s boot watch, health green. Half the historic
  "flaky test" noise was this dev-runtime, not the product.
- Orphan pieces are reaped: page death mid-download left permanent invisible
  piece records; startInbox now sweeps parentless groups silent for 24h.
  verify-orphan-sweep proves it in a real browser: corpses reaped, the
  in-flight and the living untouched.
- WEBKIT CI FLAKE — final honest position: failures rotate engines (webkit
  one run, firefox the next, chromium mostly green), predate this session's
  changes, and job logs are 403 without a GitHub token. WebKit cannot run
  on Windows so no local repro exists. The likeliest amplifier — the
  crashy dev-runtime — is now gone upstream; if CI stops rotating red,
  that was it. If a SINGLE engine fails the SAME step twice in a row,
  treat it as real and reproduce with the step's exact command locally.

### Open backend gaps (honest list, priority order)

1. REST 403 reconciliation: a device removed while offline learns it from
   the live line (4001) fast — but if the line stays down, `/items` polling
   403s forever with no escalation. Deliberately unfixed: endLink on a
   single 403 is too destructive if DO state is ever lost; needs a
   consecutive-failure design.
2. unlink() cancelItem ordering — FIXED this session: take-backs now speak
   before the farewell inside one bounded budget. Watch for the verify-hop
   re-proof in the commit history.
3. RESOLVED this session: live-count honesty — transactional counter plus
   clocked entries, room re-reports, and the zombie sweep. See above.
4. RESOLVED this session: the old verify-resume.mjs paper gate is deleted
   and `npm run test:resume` drives the byte-verified gate instead.

## 2026-12-06 — PQC + zero-knowledge session, audit backlog

### Shipped this session
- **Hybrid post-quantum circle wraps** (X25519-classical P-256 ECDH + ML-KEM-768
  through one HKDF, `v2.` wire format, per-device negotiation, classical v1
  fallback intact). Proven 25/25 against the real DO: `scripts/verify-circle-pairing.mjs`.
  Honest boundaries documented in `docs/pqc.md` — KEM private keys are
  IndexedDB bytes, not non-extractable; v1 circles are NOT PQ-protected.
- **Zero-knowledge proven**: `npm run verify:zk` — hermetic real-Worker scan of
  every durable byte: ciphertext present (positive control), plaintext canary /
  circle key / join secret / signing key / KEM private key all absent. 11/11.
  claims.md P1 moved to PROVEN for Circle scope only. Rooms stay in-transit.
- **Audit-driven fixes**: OPFS bitmap reservation now releases on chunk failure
  (a transient decrypt/write error no longer permanently stalls a disk-backed
  receive) + one finalization retry; `fileIntegrity` fallback now computes TRUE
  SHA-256 (was hash-of-hashes — two browsers could disagree on identical bytes);
  clipboard actions no longer lie (shared `src/lib/clipboard.ts` copyText with
  textarea fallback; false "copied" states dead in SingleScreenApp/CommandBar);
  room registry registration checks status and retries once (the
  room-exists-but-code-never-resolves bug class).

### Prioritized audit backlog (two deep read-only audits, 2026-12-06)
Ordered by user impact. Full findings in session history — dense, evidenced.

1. **webrtc control-plane error swallowing** (`webrtc.ts:925-931,1347-1359,1675-1704`):
   control decrypt/parse/handler failures and sendControl failures are dropped;
   ACKs/offers/cancels can silently never leave. State machines can't tell.
2. **Persistence failures invisible**: transferStore write failures (resumable
   bytes, resume floor, received files), session persistence, space credentials
   (`space/api.ts:75-77` — create/join can lose its token immediately),
   SessionContext rename never reaching peers (`:1281-1291` — sendHello re-reads
   localStorage). Needs an observable-degraded-durability surface.
3. **Short bearer credentials**: `/s/<8-hex>` (32 bits!) discloses full room
   credentials incl. secret; 8-char space codes yield the plaintext access token
   via join-code. Only 20 guesses/min/IP protects them. Design direction:
   one-time join tickets or approval-mediated joins; minimum: per-code throttles.
   Also: space codes are LOGGED in full (`worker/src/space.ts:555`), filenames
   logged at upload completion (`:713,:783`).
4. **outbox poisoned-item cascade** (`outbox.ts:495-535`): payloadReader outside
   per-item try — one bad item aborts the whole pass, outer catch swallows.
5. **space.ts R2 delete ordering** (`:871-875`): metadata deleted even when R2
   deletion fails → orphaned bytes the cleanup can no longer find.
6. **Duplicate implementations** (user's core complaint): SHA-256 ×3 + hex ×7,
   base64url VAPID decoders ×2, IDB open helpers ×5, device-name classifiers ×3.
   Canonical candidates identified: circle/sha256.ts, circle/idb.ts. Dead legacy
   cluster: items.ts sealItem/openItem/packItem/unpackItem (non-streaming).
   `getTransferState` is written-but-never-read in production — either the
   resume-floor read path is missing or the writes are dead work. INVESTIGATE.
7. **No aggregate abuse quotas**: per-minute IP limits only; nothing caps total
   rooms/spaces/items/bytes/day. Registry lookup scans ALL rooms per lookup —
   cost grows linearly with active rooms.
8. **Validation gaps**: SIGNAL_MAX never enforced as a hard cap; pre-auth socket
   frames uncapped; no schema validation anywhere in worker (casts, not checks);
   `/api/event` body uncapped; multipart SHA-256 never verified server-side.
9. **Worker header normalization**: several response paths lose even baseline
   headers (`/space-code/check`, `/api/push`, `/api/event`, circle chunk
   downloads, lobby errors). Needs a final response-wrapper discipline.
10. **Docs staleness**: PROTOCOL.md "worker mints room secret" wrong for
    Cloudflare path (client generates, sends to worker); security.md TOTP/TTL/cap
    numbers stale; space token "stored only as hashes" false while active;
    no docs/THREAT-MODEL.md or docs/CRYPTO.md yet. Space subscription endpoints
    lack Circle's push-host allowlist (blind egress primitive).
11. **CSP**: add `object-src 'none'`; consider narrower connect-src; ws: cleartext
    only needed in dev.

## 2026-12-06 (cont.) — audit backlog executed, what remains

### Completed from the backlog (subagent-implemented, verified, committed)
- items 1/2/4 (control-plane visibility, persistence observability, outbox
  poison isolation): commit e5676831. Resume-floor mystery RESOLVED honestly:
  write-only is correct — a persisted raw count cannot represent a contiguous
  prefix after reload; documented in transferStore.ts. An honest persisted-
  resume design would need bitmap persistence + byte verification — future
  work, spec'd in the code comments.
- item 6 (duplication consolidation): commit 97c1292e — sha256 promoted to
  src/lib/sha256.ts, dead legacy cluster deleted (-348/+47), hex/base64url/idb
  consolidated, byte-equivalence proven across 17 sizes before deletion.
- items 5/7-partial/8-partial/9/10-partial (worker validation, R2 ordering,
  header normalization, docs truth): commit 18b4bef5 + threat model created.
  Worker suite green with everything in-tree.

### Remaining — the design-level items (do NOT rush these)
1. **Bearer-credential model** (/s/<8-hex> = 32-bit, discloses room secret;
   space codes yield access tokens). Rate limits help but the model itself is
   the question. Design direction: one-time join tickets or approval-mediated
   joins. This is a PROTOCOL change — needs a design doc first, then staged
   rollout with backwards compatibility. Estimated proper scope: a full focused
   effort, not a patch.
2. **Aggregate abuse quotas** — per-minute IP limits exist; nothing caps
   total daily rooms/spaces/bytes. Needs durable counters + economics design.
3. **Script-vs-production pairing divergence** — scripts validate pairing.ts
   abstractions; production hop.ts uses its own lower-level flow. Converging
   means refactoring hop onto pairing.ts (or vice versa) — medium risk,
   do with full browser verification loop available.
4. **WebKit CI rotation** — monitor; the crashy dev-runtime fix may have
   reduced it.
5. **connect-src CSP narrowing** — possible but risky (blob/wss/https needed
   for worker+push+webrtc signaling); measure before tightening.
6. **/lookup scan cost grows linearly with active rooms** — indexing design
   needed when room volume grows; not urgent at current scale.



## 2026-12-09 — reliability plane, history sync, and the audit wave

Landed this session (all gate-proven, see commit messages):

- **Durable reliable room text** (abaa4876): IndexedDB outbox/inbox,
  exactly-once across dead channels, reconnects, reloads; per-recipient FIFO
  lanes; receipts; honest terminal failure. THE cure for the worst bug the
  product ever had — messages silently dying in the 60s grace window while
  stamped sent.
- **Peer-to-peer history sync** (9685c69e): history-sync-v1 capability;
  a blind joiner (fresh device, or rejoin after eviction with a new seat)
  receives the room history — newest 100 messages, exactly-once,
  resumable, lower priority than live traffic. Files sync as metadata
  bubbles in restoring; bytes move lazily through the existing resend
  machinery. UI integration remaining: session.historySync state and a
  fetch affordance for synced restoring bubbles (never auto-trigger).
- **The composer now queues while the peer is away** (509d46bb): the send
  path gates on destination-exists, not destination-live. Only a room
  nobody ever joined refuses.
- **Transfer-metadata allocation caps** (d63ffdc1): the 1 TB protocol
  maximum is now enforced at file_offer validation, expectBinaryTransfer,
  and the allocation boundary — a malicious peer can no longer allocate
  receivers to death.
- **Truthful trust marks** on the landing (9b5ec495) + the six-layer
  reference model in docs/protocol-stack.md (fb18829c).
- **SEO audit fixes** (c867ce3a): titles, descriptions, canonicals,
  heading hierarchy, PairDrop link. verify-seo/smoke-local harnesses
  aligned to the new metadata in 509d46bb.
- **Six room/space UX-state fixes** (42ced5be): celebration replay,
  disconnect-banner honesty, reconnect outcome, composer copy, space
  handoff without full reload, mobile rejoin code.
- **Keyboard accessibility pass** (14753297): roving tabindex, palette,
  sheets, language menu — browser-verified 20/20.
- docs/distribution.md — market timing and launch strategy notes.

### In flight at the time of writing

- Security-economics agent: cumulative storage quotas for Spaces/Circles,
  per-IP budgets, abuse-cost asymmetry (red-team confirmed: ~21 min of
  unauthenticated uploads could fill the free-tier DO storage). Owns
  worker/src/*, server.ts, several verify scripts — do not touch.
- P0 keyboard agent: duplicate skip links, OTP code entry as one stop,
  focus restoration on the home/join/spaces surfaces.

### The audit backlog (two independent live audits, prioritized)

P0 done or in flight above. Remaining, in priority order:

1. verify-prod-transfer.mjs passes on a filename appearing — upgrade the
   release gate to the byte-compare standard already in the repo.
2. QR copy: the homepage QR joins a room — say scan-to-connect-this-device,
   not scan-with-your-phone. Locale files, all of them.
3. Stale-room re-entry: a NEW visit should put an old disconnected handoff
   behind a Resume-handoff affordance instead of landing inside it; keep
   reload-restore seamless. Consider a use-once mode for shared machines.
4. Keep-linked prompt must wait for confirmed arrival, not mere sending.
5. Device-naming collision: both sides displayed as Windows PC 2.
6. Share-sheet staged-bundle race: staged files can be deleted before the
   surface that accepts them mounts.
7. Bigger design work (deliberately not started here — heavy frontend is
   the design lane): Transfer Shelf instead of chat-shaped history,
   connection-state unification (waiting vs disconnected are different
   states), Nearby demotion below Send/Receive, receiver-side arrival
   moment. The design playbook has the references.
8. verify:message-reliability gate premise vs the composer re-gating:
   reconciled in 509d46bb — re-run the gate to confirm green.

### Machine note

verify:layout flakes HARD under parallel load (vite stops responding —
page.goto timeouts across independent gates). Push with a quiet machine:
wait for running agents to finish before retrying. Never SKIP_PREPUSH
except a true emergency.
