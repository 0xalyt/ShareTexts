# Circle Sybil quota resistance — scoped design (not yet implemented)

Status: observe-first half live 2026-12-14 (33f730f6, 1a3a974f). The per-IP
byte ledger exists in the registry, the edge forwards keyed IP hashes on
circle traffic, and every accepted chunk charges its exact durable delta —
proven end-to-end in verify-abuse-budgets 106/106. NOTHING is enforced yet,
by design: the free slice below must be sized from what production rows
measure, not guessed. Remaining before enforcement: an operator read path
for aggregate rates, the measurement window itself, then the PoW escalation
chain exactly as scoped. One documented deviation: per-write charging instead
of 1 MiB batching while observe-only — exactness now, batching with
enforcement.

Original design follows.

~~Status: scoped 2026-12-14. Implements the fix direction from
`docs/redteam-heatmap.md` ("Circle owner quotas are Sybil-bypassable").
Implementation is its own wave; nothing here is live yet.~~

## Problem in one line

A self-minted P-256 keypair is a fresh 512 MiB quota identity, so deliberate
storage abusers mint keys; the owner ledger only protects against accidents.

## Design: byte-weighted IP budget with escalating proof-of-work

Reuse the existing discovery PoW machinery (`worker/src/discoveryGuard.ts`,
the Registry PoW ledger, signed single-use challenges) instead of inventing a
second system.

1. **Signal path.** The edge (`worker/src/index.ts`) already knows the client
   IP. For circle chunk-upload requests it forwards a keyed hash of the IP as
   an internal header to the Circle DO. The DO never sees the raw IP.
2. **Charging where bytes are real.** Inside `circle.ts` chunk writes — where
   `readBodyCapped` already measures true bytes — the accepted byte count is
   charged to an IP-keyed ledger row in the Registry (lazy, batched: the DO
   accumulates and flushes at ≥1 MiB boundaries or request end, so cost is
   one Registry write per megabyte, not per chunk).
3. **Budget shape.** Per-IP rolling 24h byte capacity, sized so honest use
   never feels it: first slice free (order: hundreds of MiB/day — one heavy
   honest day), then escalating PoW difficulty required per additional
   upload request, using the same challenge protocol clients already implement
   for discovery (428 + `proof_of_work_required`, solve, retry with proof
   header). Difficulty scales with overage exactly like
   `requiredDiscoveryDifficulty`.
4. **Why PoW and not a hard cap.** A hard per-IP cap punishes honest users on
   shared IPs (offices, carrier NAT). PoW keeps access open but makes bulk
   abuse cost more than the storage is worth — the attacker's 240 MiB/minute
   shape becomes computationally uneconomic while a family sharing videos
   never notices.
5. **Owner-key quotas stay** as cleanup/accident protection, per the heatmap
   direction; they are no longer the primary anti-abuse boundary.

## Honest-user impact analysis (required before implementation)

- Mobile PoW cost: difficulty 18-20 SHA-256 leading-zero-bits is ~0.3-2 s of
  CPU on a phone — acceptable only when triggered, which requires exceeding
  the free slice first. Normal use: zero challenges ever.
- Shared-IP false positives: the free slice must absorb a busy office's day.
  Needs a real-number decision at implementation time (measure production
  byte rates first — do not guess).
- Circles created before this lands: unaffected; enforcement is on new writes.

## What this does NOT solve

Distributed-IP abuse (botnet). That requires operator-level circuit breakers
and alerting on aggregate storage growth — listed in the heatmap as a separate
operational control, not client-visible mechanics.

## Verification plan (when implemented)

- verify-abuse-budgets extension: charge accounting exactness, refund-free
  byte counting, PoW escalation threshold, honest-path zero-challenge proof.
- Edge integration test: 428 → solve → retry succeeds; proof single-use.
