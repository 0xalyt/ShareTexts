# ShareTexts

<img src="public/brand/sharetexts-docs-icon.jpg" alt="ShareTexts app icon" width="96" height="96">

**Send text, links, photos and files between any devices — end-to-end
encrypted, in the browser, with no account and nothing to install.**

Open [sharetexts.online](https://sharetexts.online/) on two devices. One
chooses Send, the other Receive. Six digits or a QR scan later the transfer
is already moving.

## Why it's different

- **End-to-end encrypted — verifiably.** Live room keys are created on your
  devices and never reach the server. The relay forwards ciphertext it
  architecturally cannot read, and the proof is a test that runs on every
  build (`scripts/verify-relay-blindness.mjs`), not a promise in a privacy
  policy. New member keys are brokered peer-to-peer inside signed enrolment
  envelopes; a malicious relay substituting keys produces a wrap the joiner
  refuses.
- **No browser-memory size cap.** Files above 64 MiB stream to
  browser-managed disk storage (OPFS) instead of memory, so multi-gigabyte
  transfers don't hit the ~200 MB ceiling that limits other browser tools on
  mobile. If the network drops, the transfer resumes byte-verified.
- **Instant by design.** No accounts, no uploads-then-downloads when devices
  can talk directly, no app store. Transfers go device-to-device over WebRTC
  when possible and fall back to the relay automatically — the fallback is a
  tested path, not an error.
- **Post-quantum where it matters.** Hop — the device-linking vault — uses
  hybrid ML-KEM-768 encryption, so items you store for your own devices stay
  sealed against harvest-now-decrypt-later.

## The honest fine print

- **Live rooms** are end-to-end encrypted as described above. Rooms opened
  before 15 December 2026 used server-issued keys while they age out — all rooms
  expire within 30 days of creation regardless.
- **Temporary Spaces** store readable content on the server for up to 30
  days so people can open them later. Spaces are not end-to-end encrypted
  and the copy never pretends otherwise.
- The pairing seed that verifies room codes stays server-side — it proves
  membership and cannot decrypt content.

Every claim in this README is either a test in `scripts/` or a statement in
[PROTOCOL.md](PROTOCOL.md) / [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md)
with the mechanism behind it. The transfer-speed methodology is published in
[docs/transfer-speed-methodology.md](docs/transfer-speed-methodology.md) —
measurements are reproducible with one command.

## What you can do with it

- **Live rooms:** send text, links, images, video and files between devices
  that are online at the same time. Multiple receivers, grouped multi-file
  transfers, replies, reactions, code-aware text bubbles.
- **Temporary Spaces:** leave notes and links for others to open later, 6
  hours to 30 days or until you close the space.
- **Hop:** link your own devices once; encrypted items wait for a linked
  device to come back online.
- **Saved Items:** keep a copy in the browser where you save it.

## Development

```bash
npm ci
npm run dev        # vite + signaling server
npm run build      # client bundle + server bundle
npm start          # run the production build
npm run lint       # typecheck
npm run worker:typecheck
npm run worker:test
```

Production uses the Cloudflare Worker for signaling. For local Worker
integration tests, start `npm run worker:dev` in a separate terminal and run:

```bash
VITE_CI_LOCAL_WORKER=1 VITE_SIGNALING_URL=http://localhost:8787 npm run smoke:local
VITE_CI_LOCAL_WORKER=1 VITE_SIGNALING_URL=http://localhost:8787 npm run verify:layout
```

Do not point these tests at the production Worker. See
[the protocol overview](PROTOCOL.md), [file transfer details](docs/PROTOCOL.md),
and [observability](docs/observability.md) for implementation notes.

## Credits

Interface components were adapted from these projects — thank you:

- [Rare UI](https://www.rareui.com) — `OtpInput`, `EmojiReaction`
  (MIT + Commons Clause; attribution required and provided here and on the
  About page)
- [OpenSourceUI](https://opensourceui.in) — `ThreeDButton`, `ShareMenu`,
  `SlideToConfirm`, `SpinLoader`, `SegmentedToggleButton`, `PresenceDock`,
  `IconButton3D`, `SystemAlert`, `AnnotatedHint`, copy/download keycaps, and
  the pattern/background studies
- [Great UI](https://www.great-ui.com) — device mockup chassis geometry and
  the blur-fade theme transition
- [UI Arc](https://uiarc.dev) — FAQ, data-flow, footer, marquee, tooltip,
  announcement bar, and skeleton studies
