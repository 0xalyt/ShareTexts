# Production-readiness audit — the 50-point checklist

Audited 2026-12-16 against `main` (post-#210). Verdicts are evidence-backed: each item cites the file or gate that proves it, or is honestly marked GAP/PARTIAL. "Your app isn't production-ready just because it works on localhost."

Legend: ✅ proven · 🟡 partial · ❌ gap · ➖ not applicable (by architecture)

## Security

| # | Item | Verdict | Evidence / honest note |
|---|------|---------|------------------------|
| 1 | Authentication | ➖/✅ | No accounts by design. Room membership IS authenticated: room-credential v2 enrolment with server-side pairing seed, membership cryptography live since Phase A (#193/#195). |
| 2 | Authorization | ✅ | Membership checked before room operations; participant id only accepted after the credential check (`worker/src/room.ts`). Phase B: relay is architecturally blind — keys never reach it (`scripts/verify-relay-blindness.mjs` in CI). |
| 3 | RBAC | ➖ | Single role model — no admin tiers exist, so nothing to privilege-separate. Initiator tiebreak is deterministic, not a privilege. |
| 4 | API security | ✅ | Origin allowlist gates every worker route incl. `/health` (`worker/src/index.ts`); strict CSP without unsafe-inline/eval (`server.ts`). |
| 5 | Input validation | ✅ | Worker validates types/ranges on every ingress (`worker/src/index.ts` — integer bounds, string checks, EVENT_BATCH caps). |
| 6 | SQL injection | ➖ | No SQL anywhere — storage is Durable Objects + browser OPFS/IndexedDB. |
| 7 | XSS | 🟡 | React escapes by default. Three `dangerouslySetInnerHTML` uses (Legal/About/Changelog) render build-time static content, not user input — but there is no automated gate pinning that invariant. **Action: add a lint rule or gate forbidding new dangerouslySetInnerHTML with non-static input.** |
| 8 | CSRF | ✅ | No cookies — the credential is never ambient. Origin allowlist blocks cross-site POSTs at the worker. |
| 9 | CORS | ✅ | Explicit allowlist-driven `Access-Control-Allow-Origin`, never `*` for credentialed routes (`worker/src/index.ts` corsHeaders). |
| 10 | Rate limiting | ✅ | Per-IP rate limits on ws, space-code, space routes + 4 GiB/IP rolling byte budget + 50 GiB/day tenant circuit breaker (#198, same-transaction metering, fail-closed). |
| 11 | Secret management | ✅ | No secrets in the client bundle (verifiable: the threat model is zero-trust — the server itself holds no content keys). Worker secrets live in Cloudflare env, not the repo. |
| 12 | Environment variables | ✅ | `wrangler.toml` + env-based config; dev origins separated from production allowlist. |
| 13 | Database permissions | ➖/✅ | Durable Object storage is structurally isolated per room; no shared queryable database exists. |
| 14 | Data encryption | ✅ | Live rooms end-to-end encrypted (AES-GCM, PBKDF2/ECDH lineage in `src/lib/crypto.ts`), relay blind since Phase B. Spaces honestly NOT E2E — copy says exactly that everywhere. |
| 15 | Session management | ✅ | Room credentials rotate (Phase A slice 6); membership is per-room, ephemeral, no long-lived sessions to hijack. |
| 16 | Password hashing | ➖/✅ | No passwords. Key derivation uses PBKDF2 where a human code is the entropy source (`src/lib/crypto.ts`). |
| 17 | Dependency scanning | ✅ | **CLOSED in this PR**: `npm audit --omit=dev --audit-level=high` gate in ci.yml + `dependabot.yml` weekly npm updates. Baseline today: 0 vulnerabilities. |
| 18 | Payment verification | ➖ | No payments. |
| 19 | Webhook security | ➖ | No inbound webhooks. |
| 20 | Error handling | ✅ | ErrorBoundary in `src/App.tsx`; worker fail-closed on metering errors (#198); errors.ts taxonomy. |

## UX quality

| # | Item | Verdict | Evidence / honest note |
|---|------|---------|------------------------|
| 21 | Mobile responsiveness | ✅ | verify:layout gate in CI; founder-test runs both 390px and desktop viewports; mobile-native polish waves shipped. |
| 22 | Cross-browser | ✅/🟡 | CI runs chromium+firefox+webkit on every main push (chromium on PRs). Honest remainder: engine automation is not device truth — iOS Safari OPFS needs the physical-device verification (owner item). |
| 23 | Loading states | ✅ | First-paint shell contract enforced within 1px (verify-first-paint); skeleton gates + aria-busy patterns throughout. |
| 24 | Empty states | 🟡 | Present on key surfaces but no systematic audit. **Action: empty-state inventory in the craft sweep.** |
| 25 | Form validation | ✅ | Code-entry validation client-side; worker re-validates (defense in depth). |
| 26 | Accessibility | 🟡 | aria-labels on interactive elements, focus-return on sheets, reduced-motion enforced by policy. **GAP: no automated axe/screen-reader pass in CI.** |

## Performance

| # | Item | Verdict | Evidence / honest note |
|---|------|---------|------------------------|
| 27 | Code optimization | ✅ | Entry-chunk budget ratchet in CI (verify:bundle); god-file ratchets (#194). |
| 28 | Image optimization | ✅ | Hero film posters pre-selected per viewport; woff2 subset fonts preloaded. |
| 29 | Lazy loading | ✅ | Below-fold surfaces lazy (Suspense boundaries); transferStore/messageEngine split (#192). |
| 30 | Caching | 🟡 | Static asset caching via platform defaults; no explicit cache-budget audit of the service-worker posture. |
| 31 | Database indexing | ➖ | No relational database. |
| 32 | Pagination | ➖ | No long server-driven lists; transfer history is local. |

## Discoverability

| # | Item | Verdict | Evidence |
|---|------|---------|----------|
| 33 | SEO | ✅ | meta/og/twitter tags in index.html, sitemap.xml, static comparison pages (aeo/), AEO citation program (#190/#191). |

## Testing

| # | Item | Verdict | Evidence |
|---|------|---------|----------|
| 34 | Unit tests | ✅ | 196 verify-*.mjs gates + worker tests; vitest suites. |
| 35 | Integration tests | ✅ | verify-relay-protocol (578 assertions), room pairing harnesses, keywrap v2 gates. |
| 36 | E2E tests | ✅ | Playwright founder-test in CI both viewports; verify-composer browser gates. |
| 37 | Load testing | 🟡 | Transfer throughput measured (28.7 MB/s direct); no multi-room concurrent-load test of the worker. **Action: worker load probe before launch.** |
| 38 | Security testing | ✅ | Red-team heatmap program; Sybil economics red-team closed (#198); relay-blindness proof gate. |

## Operations

| # | Item | Verdict | Evidence / honest note |
|---|------|---------|------------------------|
| 39 | Database backups | ➖/✅ | Ephemeral by design — Spaces expire ≤30 days, rooms are transient. There is nothing users expect to be backed up. Copy is honest about this. |
| 40 | Error logging | 🟡 | Metrics pipeline exists (`worker/src/metrics.ts`) with log redaction; no external error-tracking (Sentry-class). **Action: evaluate — privacy-first constraints make third-party trackers a deliberate tradeoff, not an oversight.** |
| 41 | Uptime monitoring | ❌ | **GAP: `/health` exists but nothing external probes it. Action: add an uptime probe (owner: pick a provider).** |
| 42 | Performance monitoring | 🟡 | Internal metrics pipeline; no RUM dashboard. |
| 43 | Privacy policy | ✅ | `/privacy` route live; copy honest per PROTOCOL.md. |
| 44 | Terms of service | ✅ | `/terms` route live. |
| 45 | Account deletion | ➖ | No accounts — nothing to delete. Transfer history is local to the browser; clearing site data deletes it. |
| 46 | HTTPS | ✅ | Cloudflare edge TLS everywhere; loopback companion is the documented exception. |
| 47 | CI/CD | ✅ | ci.yml runs the full gate suite on every PR; merge-to-main deploys production. |
| 48 | Staging | ❌ | **GAP: no staging environment — production is the only deploy. Action: use Cloudflare worker preview deploys or accept-and-document the risk consciously.** |
| 49 | Rollback strategy | 🟡 | Git history + redeploy is the rollback; no documented runbook. **Action: one-paragraph rollback runbook.** |
| 50 | Disaster recovery | 🟡 | Stateless architecture means DR ≈ redeploy; Durable Object data is ephemeral by design. Document, don't engineer. |

## Scorecard

- ✅ proven: 27 · 🟡 partial: 11 · ❌ gap: 3 · ➖ n/a by architecture: 8 (one gap closed in this PR)

## The four real gaps, ordered by launch-criticality

1. **#41 uptime monitoring** — blind to outages. Cheapest fix, highest value.
2. ~~#17 dependency scanning~~ — **closed in this PR**.
3. **#48 staging** — at minimum a documented decision.
4. **#26 accessibility automation** — axe-core pass in CI.

Everything else is either proven or honestly partial with the tradeoff documented.
