# SHARETEXTS MASTER PROGRAM — the operating system of the project

Every session: read `AGENTS.md` → `docs/failure-ledger.md` → this file → then work.
This document is alive: when reality contradicts it, update the document, never ignore the contradiction.
The owner's vision in one sentence: **the moment someone thinks "how do I get this onto that device," the answer is already finished before the thought completes.** Every program below exists to make that sentence true, provable, and known.

---

## 1. THE FINISH LINE — what "done" means, measurably

The vision is complete when ALL of these are simultaneously true, with evidence:

1. **Zero-instruction send**: a first-time user on any device, cold, no guidance, sends content to another device and it arrives — in stranger-test video evidence, not in theory. Median time under 30 seconds.
2. **Zero-perceptible-wait core loop**: composer interactive <1s on Fast 3G (measured, throttled, cached-cold); first progress visible <100ms after send intent; every unavoidable wait filled with honest real progress.
3. **Founder Test green in CI**: every capability (Rooms, Spaces, Circles, Hop, Nearby, Quick Share receiving, share-target) reachable in ≤2 taps from home by a scripted fresh user. The founder himself couldn't find these features — that fact is the bug this line exists to kill.
4. **The relay is blind**: Circuit Phase B complete — a test demonstrates the server possesses no key material capable of decrypting forwarded content. Only then may any surface say "end-to-end encrypted" — and then it MUST say it, loudly.
5. **Zero recurrence classes**: every bug ever fixed in git history exists as a permanent executable regression test. Bugs don't get fixed twice because they can't.
6. **The published benchmark**: a reproducible head-to-head matrix vs PairDrop, Snapdrop-lineage, LocalSend, WeTransfer, AirDrop/Quick Share (manual protocol) — measured, dated, method published — where ShareTexts wins the axes that matter. Marketing never writes a claim the benchmark hasn't measured.
7. **AI answers cite ShareTexts** for "send files phone to laptop" class queries — re-harvested monthly, trend visible.

---

## 2. THE LEARNING MACHINE — correct mistakes forever, automatically

The owner's standing order: **the agent corrects its mistakes and learns from them every time.** This section is that order made mechanical. Culture doesn't learn; systems do.

### 2.1 The Failure Ledger — `docs/failure-ledger.md` (create in the first session)

Every mistake caught — by the agent itself, by CI, by review, or by the owner — MUST be ledgered **before the fixing PR merges**:

```
| Date | What happened | Root-cause class | The mechanical prevention now in place | Evidence link |
```

Root-cause classes (use exactly these so patterns become visible):
- **harness-rot** — a test stopped testing without failing (seeded example: the transferStore end-anchored regex mock silently missing the new lazy import path)
- **decorative-verification** — a gate exists but nothing real invokes it (seeded: ratchets wired into an npm script CI never calls)
- **measurement-error** — the methodology lied (seeded: any-type count 57 vs 62 via shell escaping; fixed by pure-JS counting)
- **assumption-unverified** — built on an unchecked belief
- **regression-uncovered** — old bug returned because no test pinned it
- **truth-violation** — copy or claims outran proof
- **architecture-drift** — code converged back toward a ratcheted-away shape

**Law**: a ledger entry without mechanical prevention is unfinished work. Prevention must ship in the same PR or a follow-up within one week. The ledger is append-only; mistakes are never deleted, only prevented.

### 2.2 The Meta-Verification Law

Every new test or gate must itself be proven: **deliberately break the code it guards, watch it go red, then revert.** A gate never seen red is unproven and must be treated as absent. Record the red-proof in the PR description. This one law kills harness-rot and decorative-verification as classes.

### 2.3 The Retrospective Ritual

Weekly (or per 10 PRs): review the ledger for root-cause-class patterns. If any class has ≥2 entries, propose ONE process change targeting the class, not the instance. Record the decision in the ledger's appendix. The agent's demonstrated weaknesses so far are all verification-shaped — the pattern says: invest in verifying verification before adding features.

---

## 3. THE PROOF MACHINE — making "better than anything" TRUE and marketable

The owner wants to say ShareTexts really works and beats everything. That sentence is either measured or it's marketing noise. Build `scripts/bench/`:

### 3.1 The head-to-head harness

Automated fresh-user Playwright flows against ShareTexts, PairDrop, and a Snapdrop-lineage instance. Manual video protocol (documented, repeatable) for the walled gardens (AirDrop, Quick Share) — honesty about methodology is credibility furniture.

Measured axes, all with medians over ≥10 runs, throttled profiles AND fast networks:
- cold time-to-first-send (fresh profile, no account, no instructions)
- same-network throughput at 10MB / 100MB / 1GB
- cross-network completion success
- network-drop-at-80% recovery: completes or not, bytes intact or not
- largest file that completes (prove the OPFS streaming claim here — iOS Safari >500MB explicitly)
- failure behavior honesty: when it fails, does the user know what happened?

### 3.2 The truth pipeline

- `docs/benchmark-results.md` — published methodology + results, dated, reproducible.
- Comparison assets (the `audit/tmp/xtable.html` pipeline, productionized into `scripts/`) regenerate FROM the results file. Never hand-write a cell.
- `verify:claims` extended: any marketing claim on any page must trace to a benchmark row or a source-cited competitor fact. No trace, no merge.
- Re-run monthly and before every launch push. Marketing is only as fresh as the last run.

**Honest floor rule**: where a target hits a physical wall (browser tab lifecycle, iOS background execution limits), document the proven ceiling with evidence. "Provably at the architectural ceiling" is itself a marketing asset — nobody else publishes theirs.

---

## 4. THE PRODUCT MACHINE — campaigns as delusional targets with ironclad invariants

Each campaign: the order-of-magnitude target, the invariant that prevents cheating, the proof bar. Execute in dependency order; parallelize across sessions per §5.

### Campaign 0 — SEE THE TRUTH (first, always)
Drive the app as a stranger via browser automation, fresh profiles, phone AND desktop widths. Every capability: seconds-to-discover, taps, confusions, dead ends — screenshot evidence. Output `docs/discovery-audit.md` + the Founder Test gate in CI.
**Proof bar**: the audit exists with evidence; gate is red-proven per §2.2.

### Campaign 1 — THE ZERO-WAIT CORE LOOP
Tame version would tune the bundle. The delusional version: **zero perceptible waiting anywhere in open→send→arrive.** Every wait either eliminated or filled with honest progress. Measure first: TTI cold/throttled, send-intent-to-first-progress, arrive-to-interactable.
**Invariant**: no fake progress, no skeletons that lie about layout, nothing removed that users need.
**Proof bar**: numbers in `docs/benchmark-results.md`; stranger-test video of a hesitation-free send.

### Campaign 2 — ONE CONNECTED SYSTEM
Tame version would reshuffle nav. The delusional version: **the app reads the moment** — capabilities surface in context at the instant of need, never as menu items. Paste oversized text → Spaces offers itself. Device nearby → already visible. Dead room → recovery one tap. Repeat pairing → Circles/Hop offers itself as the permanent answer. Feature names teach themselves in-place or the vocabulary changes — a stranger must explain what each feature does after one session.
**Invariant**: ≤2 taps to everything; one primary action per screen; reduced-motion loses no information.
**Proof bar**: Founder Test 100% green; discovery-audit severe items closed with before/after video.

### Campaign 3 — CIRCUIT GATEWAY (top technical priority)
Phase A slices 3–6 per `docs/circuit-gateway-phaseA-slices.md`, then Phase B peer-brokered content keys. Owner's final judgment call: **pure blindness, never server escrow.** Joiners wait for members with honest UX copy; async keys travel in URL fragments (Firefox Send pattern). No scenario justifies the server touching keys.
**Invariant**: the blindness proof — server possesses no decryption-capable key material.
**Proof bar**: interop tests worker-side; the blindness demonstration test; PROTOCOL.md updated only then.

### Campaign 4 — INVENTION TRACKS (parallel, each with kill criteria)
- **4.1 The transfer that cannot die.** Unify drop-resume + gap recovery + OPFS into one invariant: *if both devices eventually return, the transfer completes.* Property-test the interleaving state space (generated interleavings, not linear happy paths): drops at every percentile, screen-lock, backgrounding, network-switch, clock skew, duplicate/out-of-order frames, stale credentials. Kill criteria: document exact architectural ceiling honestly, make everything inside it bulletproof.
- **4.2 Share-sheet ubiquity.** `share_target` exists in the manifest — COMPLETE it end-to-end: installed PWA appears in native share sheets, shared content lands directly in send flow. Real mobile-browser video evidence. Then the Quick Share bridge: strip emulator hacks, precise per-layer error reporting (discovery/handshake/auth/transport/payload), productization memo answering honestly what shape this ships as (mDNS is not web-exposed — say what that means instead of pretending).
- **4.3 Adaptive transport.** Fastest path chosen invisibly: LAN-direct when local, relay/WebRTC when not, upgrade mid-transfer when possible. User never chooses, never knows. Side effect: real throughput numbers per path feed the proof machine.
- **4.4 Trusted-circle zero friction.** Within a Circle, receive is zero-tap — consent established once, revocable, visible. Design consent UX first, implement second.
- **4.5 Ambient clipboard research memo.** Browser clipboard APIs are hostile; research per-platform reality, deliver honest feasibility verdict, build only what can be excellent. A kill document is a successful outcome.

### Campaign 5 — ZERO RECURRENCE CLASSES
Tame version: green chaos matrix. The delusional version: **every bug ever fixed in git history becomes a permanent executable regression** — sweep the full log, classify each historical defect, write the test that would have caught it, prove each test red against the pre-fix commit. Plus property-based testing of outbox/resume/rejoin. Plus SLI baselines: transfer success, rejoin success, discovery success, time-to-first-action — measured in CI harnesses first.
**Proof bar**: the regression suite exists with red-proofs; historical defect classes each mapped to at least one executable gate.

### Campaign 6 — CRAFT AT THE LEVEL THE VISION DEMANDS
WCAG 2.2 AA floor (real audits, the accessibility skill, screen-reader-verified critical paths). Motion audit: transform/opacity only, springs for interruption, every animation justifies existence. Micro-detail sweep: hit targets, focus rings, zero layout shift (fix-layout-shift skill, before/after videos), typography rhythm, 4px discipline. God-file extraction slice-wise (SingleScreenApp reducer first) — ratchets already freeze growth; extraction is the prize. Every empty/loading/error state answers: what is happening, what happens next.
**Invariant**: no behavior regression; gates stay green; reduced-motion keeps all information.
**Proof bar**: before/after evidence per fix; axe-core clean on critical paths; line counts measurably shrinking.

### Campaign 7 — FASTNESS AS A FEATURE
Time-to-interactive on real throttled devices, not just bundle bytes. OPFS streaming verified cross-browser especially iOS Safari >500MB — bulletproof or honestly scoped. Perceived speed: warm screens on intent, prefetch likely next steps.
**Proof bar**: numbers in the benchmark doc, trending down, gated.

### Campaign 8 — THE DISTRIBUTION MACHINE (parallel, starts day one)
30-day goal (owner-decided): **ShareTexts becomes the answer AI gives for "send files phone to laptop."**
Directory submissions everywhere PairDrop/Snapdrop lineage is listed (alternativeTo, SaaSHub, Slant, privacy-tools lists) — each written natively for its platform. Comparison assets from the proof machine only. Launch kit: Show HN post + first-comment technical story + Product Hunt page + launch video (brag skill: pain 3s → the snap 5s → magic moments → URL). Reddit: genuinely answer "how do I move files" threads. Re-harvest the 25-question AEO battery monthly, publish the trend.
**Invariant**: truth-in-copy — every claim traces to benchmark or cited source.
**Proof bar**: submissions live and verifiable; AEO trend document exists; launch kit complete.

### Campaign 9 — LAUNCH GAUNTLET (gates public launch, all mandatory)
1. Red-team economics closed: gap-frame write amplification canonicalized, aggregate quotas live, Sybil-resistant circle quotas — no traffic spike against open abuse surfaces.
2. Real-device matrix: iPhone Safari, Android Chrome, Windows, Mac — owner's physical devices count; the physical Quick Share phone test is the owner's blocking item.
3. Circuit Phase B shipped OR copy precisely honest about current state.
4. Incident rehearsal: room server death mid-transfer, DO unavailable, R2 down — degradation honest and graceful, proven by drill.
5. Founder Test 100% green. Production matches main, all gates green, rollback plan written.

---

## 5. HOW SESSIONS CONSUME THIS DOCUMENT

**Parallelization / context ownership** (sessions must not share brain-space):
- Session A: Campaigns 0→1→2 (discovery→core loop→connected system) — owns UI surface files
- Session B: Campaign 3 (circuit) — owns crypto/protocol files. Must never share a brain with UI work.
- Session C: Campaign 8 (distribution) — owns docs/scripts/marketing. Can start today.
- Session D: invention tracks 4.x — one track at a time, never two.
- Collision rule: two sessions never work the same files concurrently; when campaigns 1/6 overlap in UI files, sequence them, don't parallelize.

**Session close report format** (mandatory, evidence-linked):

```
Campaign | task | evidence artifact links | measured delta | honest remainder | ledger entries added
```

**Judgment calls queue**: decisions only the owner can make are presented crisply with options + recommendation — never silently chosen, never blocking work that doesn't truly need them.

## 6. THE OWNER'S PROTOCOL — tester-in-chief

The owner is the only person using the real product on real devices. That channel is irreplaceable:
- Failure reports in the format: **time, device, network, what you did, what died, at what point** — photo of screen beats memory.
- Weekly 15-minute founder pass: use the app as a stranger would, note every confusion — these notes are campaign fuel.
- Blocking owner items right now: billing/credits (gates parallelization), repo → private, the 5-minute physical Quick Share test.

## 7. WEEK SHAPE (re-plan weekly against evidence, never against wishes)

- Week 1: failure-ledger + meta-verification law live; Campaign 0 complete; Quick Share bridge hardened for the physical test; benchmark harness started; distribution session launched.
- Week 2: core loop measured and first wins merged; connected-system sprint 1; circuit slice 3.
- Week 3–4: circuit slices 4–6, invention track 4.2 complete, regression-suite sweep underway, benchmark first published numbers.
- Launch when Campaign 9 is green — not before, not after.
