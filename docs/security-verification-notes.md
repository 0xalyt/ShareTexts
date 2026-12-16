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
