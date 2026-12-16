# Security verification notes — exec-brief priority-2 evidence

## Stored-XSS audit of the user-content path (2026-12-16)

Verdict: **guarded by construction** — no injection sink exists in the path that
renders shared content.

Evidence chain:
1. `src/lib/richText.ts` — the message renderer builds React elements from a
   fixed allowlist (strong/em/code/s/a/ul/li). Its own header documents: no
   `dangerouslySetInnerHTML` anywhere in the path; a message cannot inject
   markup, script, or event handlers. Emphasis tight-marker rule prevents
   surprise rendering.
2. `src/lib/utils.ts` `sanitizeUrl` — links pass `new URL()` + protocol
   allowlist (http/https only); `javascript:` and scheme-smuggling variants
   never become anchors — the URL parser normalizes whitespace/entity tricks,
   and non-URLs degrade to plain inert text.
3. `src/components/NearbyDevices.tsx` — device names render as React text
   nodes only (documented invariant at line 59). React text nodes are
   auto-escaped — no interpretation as HTML is possible.
4. The only `dangerouslySetInnerHTML` uses in the app are build-time static
   content: `Legal.tsx` (POLICY_HTML), `About.tsx`/`Changelog.tsx` (generated
   docs HTML) — no user input reaches them.
5. `SavedItemsOverlay.tsx` uses `innerHTML = ''` only for clearing.

Remaining verification gap (honest): this is static analysis. A live browser
probe injecting payloads through a real room would end-to-end prove it; the
probe harness needs the full worker setup. Rank: low residual risk given the
sink-free architecture.

## End-to-end proof (2026-12-16, live-room probe — the static-analysis gap closed)

The residual gap from the static audit is closed: payloads were sent through a
REAL paired room (two browser contexts, local signaling worker) and observed
on the receiver:

- `<img src=x onerror>`, `<svg onload>`, `<script>` — nothing executes, no raw
  markup enters the receiver DOM, and the payload renders as inert VISIBLE text
  (not silently swallowed — the user sees exactly what was sent).
- `javascript:` URLs never become hrefs — including the markdown-link form
  `[clickme](javascript:...)`.
- 10/10 probe assertions green, zero page errors.

Adjacent failure-state evidence from the same probe: unicode/emoji/RTL/zwj
round-trips intact; mashing Enter sends exactly one copy (duplicate-submission
guard works); a receiver reload mid-session rejoins the live room with history
intact; an invalid six-digit code surfaces honest recoverable copy ("That code
didn't work…") instead of hanging. Probe harness: scripts/_qa-failprobe.tmp.mjs
(promotable to a permanent gate — candidate for CI).

## Network-interruption probe (2026-12-16, partial — honest remainder)

Mid-transfer receiver network kill (CDP offline): the sender never claims a
false completion — honest-state language present, zero false-receipt copy.
UNRESOLVED: whether the transfer visibly resumes after network restoration —
the probe capture truncated before the transfer row, recovery confirmation
inconclusive. The adjacent freeze/wake case IS proven by the frozen-recovery
CI gate (transfer completes after wake with zero interaction), but a hard
network death kills the WebRTC transport itself — a harder case than timer
suspension. Open probe: capture the transfer row specifically across a
kill/restore cycle.
