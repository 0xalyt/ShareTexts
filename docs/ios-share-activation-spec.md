# iOS share activation — the Apple half of universal sharing

Status: mechanism shipped (PR #235), activation layer designed here, not yet built.

## The platform facts (verified 2026-12)

- Web Share Target (the PWA mechanism that works on Android Chrome) has **no
  iOS implementation**. Adding the PWA to the iOS home screen does not put
  ShareTexts in the iOS share sheet. Do not design as if it does.
- iOS Shortcuts *can* appear in the share sheet natively ("Receive input from
  share sheet" shortcuts) and can open URLs — and `sharetexts.online/#share=…`
  ingests text/links with zero install. This is the honest path.
- Unsigned `.shortcut` files **cannot** be imported on stock iOS 15+. Apple
  signs shared shortcuts only when exported through an iCloud sharing link,
  and creating an iCloud link requires an Apple device signed into iCloud.
  **Open question for implementation: can Garv (or a borrowed device/Mac)
  create the canonical shortcut once and host the iCloud link?** If yes, the
  activation UX becomes one tap. If no, fall back to the guided manual build.
- `shortcuts://create-shortcut` exists but cannot receive action parameters —
  it cannot auto-build the shortcut. Dead end confirmed.

## The shortcut itself (either distribution path)

Name: **ShareTexts** (or "Send with ShareTexts"). Two actions:

1. Receive `[Text, URLs, Safari web pages]` input from the share sheet
   (if no input: stop — never offer a dead end).
2. Open URL `https://sharetexts.online/#share=` + `[URL-encoded input]`.
   In Shortcuts the encoding step is "URL Encode" on the input variable,
   then a "Text" block composing the final URL, then "Open URL".

Limits to document honestly: carries text and links, not files (a URL cannot
carry a photo). Files remain a future layer — the Shortcut *can* POST files
("Get contents of URL" with method POST), but that needs an authenticated
ingest endpoint with abuse design (PoW / pairing seed), a separate program.

## The activation UX (what to build)

1. **Surface detection**: iOS Safari only (`/iphone|ipad/i` UA + Safari,
   not already-running-standalone where irrelevant). Never show on other
   platforms — Android has the real share-target already.
2. **Moment**: after the first successful send or receive from the phone —
   commitment after value, same law as the install nudge. Never on first
   paint. One-time, dismissable forever, no re-nagging (mirror the
   `pwaInstall` mute pattern exactly — reuse its storage conventions).
3. **Content**: one honest sentence of payoff ("Next time, share straight
   here from any app") + the path:
   - If the iCloud link exists: one button "Add the Shortcut" → the link.
   - Fallback: a short numbered guide (Shortcuts app → + → receive from
     share sheet → URL Encode → Text → Open URL), with the exact URL pattern
     pre-written for copying. The guide must be verifiable against Apple's
     current Shortcuts documentation at implementation time — do not ship
     steps invented from memory.
4. **Copy laws**: plain words, no PRD-speak; every string in all 11 locale
   files; never imply files are supported when they are not.

## Verification plan

- The ingest end is already e2e-verified (PR #235): fragment → exact draft
  text → URL stripped.
- The shortcut itself cannot be automation-tested without an iOS device —
  document this gap honestly in the PR, exactly as the Chrome-142 permission
  prompt gap was documented in PR #233.
- What CAN be gate-tested: the surface appears only for iOS-Safari UAs after
  the earned moment, dismissal persists, the composed URL encodes correctly
  (unit-level assertions in a verify script).

## Implementation notes (PR follow-up)

- The guide copy must never name AirDrop or any other trademark —
  `verify-launch-branding.mjs` enforces it across every locale file. The
  payoff sentence sells the share sheet itself, not the neighbor.
- The feature shipped with the manual guided build only. When an iCloud
  link for the canonical shortcut exists, it slots into the same surface
  as a single primary button — the guide becomes the fallback expander.
