# ShareTexts

<img src="public/brand/sharetexts-docs-icon.jpg" alt="ShareTexts app icon" width="96" height="96">

Share text, links, photos and files between devices in your browser. No
installation or account is required.

- **Live rooms:** Choose Send on one device and Receive on the other. Enter
  the six-digit code, scan the QR code, or open the room link. Keep both
  devices connected until the transfer finishes.
- **Temporary Spaces:** Leave notes and links for others to open later, for
  6 hours to 30 days or until the creator closes the space.
- **Hop:** Link your own devices once. Encrypted items can wait for a linked
  device to come back online.
- **Saved Items:** Keep a copy in the browser where you save it.

Live transfers are encrypted in transit. ShareTexts has access to the room
secret and may briefly hold encrypted transfer data to help devices reconnect.
See the [user guides](https://sharetexts.online/guides) and
[Privacy Policy](https://sharetexts.online/privacy) for details.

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
