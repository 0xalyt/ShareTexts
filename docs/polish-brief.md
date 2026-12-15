# ShareTexts: the high-bar product and frontend execution brief

## Read this first

ShareTexts should not become a prettier file-transfer page. It should become the most understandable and dependable universal sharing layer available in a browser.

The owner’s product sentence is the right north star:

> What do I want to send? Where do I want to send it? Done.

Every visual, interaction, protocol state, and piece of copy should reduce the distance between those two questions and a trustworthy result.

The current repository is not a blank canvas. It already contains valuable engineering work: canonical connection truth, a durable outbox, room rejoin behavior, Hop / stay-connected behavior, Temporary Spaces, Nearby, WebRTC with fallback, IndexedDB/OPFS persistence, a Quick Share bridge proof, i18n across 13 locales, a bundle budget, and browser verification gates.

The job is therefore not “rewrite the frontend.” The job is to expose the quality already present in the system, repair the places where the UI is vague or visually weightless, and add only those capabilities that make the product more useful in real transfer moments.

This document is intentionally written for a capable coding agent. It contains product judgment, interaction contracts, state models, implementation tactics, competitor-derived ideas, and verification requirements. Treat it as a product-and-engineering brief. Do not interpret it as permission to bypass existing gates or rewrite delicate connection code casually.

## Non-negotiable product rules from the handoff

Before making any UI change, preserve these constraints from `CLOUD-HANDOFF.md`:

- ShareTexts is proprietary. Never add “open source,” “public code,” or “self-hostable” to user-facing surfaces.
- Do not add assistant, agent, or coding-tool branding anywhere in the shipped product.
- Ordinary rooms are encrypted in transit. Do not call them end-to-end encrypted.
- The zero-knowledge claim is scoped to Circles. Do not extend it to ordinary rooms or Spaces.
- Spaces are server-backed and retain content for up to 7 days.
- Saved Items are local to the browser and do not sync.
- The canonical connection states come from `src/lib/connectionState.ts`. Do not create a second connection truth in a component.
- Recoverable network states keep the room UI and composer mounted. Do not tear away the composer on reconnecting or away-returning.
- Queued messages are not delivered messages. The UI must not imply delivery before the protocol acknowledges it.
- A dead room must receive an explicit verdict and a next action.
- Nearby is opt-in and time-bounded. Do not imply that an open tab is automatically discoverable.
- Multi-device participant state must remain scoped per device.
- New copy belongs in all locale files, not hardcoded in components.
- Animate only `transform` and `opacity` unless an existing motion primitive proves another property is safe.
- Use the existing motion tokens in `src/lib/motion/tokens.ts`.
- Transfers are individual items, not chat bubbles. The product is a transfer utility, not a messaging app.
- All visible changes need the existing gates, screenshots, and manual craft review.

There is one important correction to the previous report: the repo handoff is the source of truth for product claims. In particular, ordinary rooms should not be described as end-to-end encrypted, and Spaces should be described as expiring within 7 days. The agent must run `npm run verify:claims` after copy changes.

## The product problem in one sentence

ShareTexts has many serious capabilities, but the first-use experience still makes the user assemble the product’s mental model themselves: choose Send or Receive, understand Nearby, decode QR/code/link, infer what “waiting” means, guess whether a transfer is queued or delivered, and discover where the received content goes.

That is why the app can feel weak even when the protocol is sophisticated. The UI is asking the user to act as the state machine’s debugger.

The premium product makes the state machine visible in plain language and gives every state a useful next action.

## The experience to build

The ideal flow is not:

1. Open page.
2. Read product explanation.
3. Find the right control.
4. Enter a room.
5. Wait.
6. Guess what happened.

It is:

1. Open ShareTexts.
2. Choose **Send** or **Receive**.
3. Share or enter a code, scan a QR, or choose a visible nearby device.
4. See exactly when the other device is found and connected.
5. Add text, a link, one file, or a batch of files.
6. See honest preparation, transfer, delivery, and save states.
7. Take the next useful action: open, copy, download, save, send another, or rejoin.

The app should feel calm because the system is clear, not because the UI hides information.

## Competitive research: what each product teaches

The goal of competitor research is not to imitate visual style. It is to identify user expectations that ShareTexts must meet or deliberately exceed.

| Product | What users get today | What ShareTexts should learn | Where ShareTexts can differentiate |
|---|---|---|---|
| AirDrop | Native nearby discovery, recipient selection, accept/decline, familiar save behavior, same-account auto-accept | Make recipients and consent obvious; show who is receiving; provide clear per-transfer approval | Work across iPhone, Android, Windows, Mac, Linux, and browsers without requiring the same ecosystem |
| Quick Share | OS/device visibility settings, PIN matching, notification-based receiving, Windows drag-and-drop | Treat visibility and consent as first-class states; support background/re-entry patterns where the browser allows | No mandatory desktop install for the basic browser flow; explain exactly when the browser must stay open |
| WhatsApp | Familiar attachment picker, multi-select up to documented limits, captions, previews, PDF viewing, download actions | Make content handling rich and predictable; make every item actionable after arrival | No account, no social graph, no chat clutter, direct utility-oriented transfer |
| LocalSend | Fast local-network transfer, offline positioning, no account, native device apps, clear destination behavior | Make nearby transfer feel fast and obvious; communicate local/direct path | Browser-first, QR/code pairing across networks, optional Spaces/Hop, no app requirement for core use |
| PairDrop | Immediate browser discovery, permanent pairing, temporary public room, send-message flow, accept/decline, device identity | Make browser discovery and pairing feel instant; give paired devices a meaningful identity | Stronger state honesty, stronger recovery, richer file history, better cross-network explanation |
| Snapdrop | Device names, same-Wi-Fi discovery, code/QR fallback, accept/progress/save sequence, direct transfer versus share link distinction | Explain direct transfer versus stored/link transfer; use clear device names and step-by-step recovery | More complete product model: live rooms, Hop, Spaces, Saved Items, Nearby, and a more deliberate trust UI |
| AlterSend | Pair once, direct transfer over the internet, browser receiver links, resumable transfers, large-transfer positioning, relay fallback | Persistent pairing, resumability, internet-wide reliability, receiver-without-install path, transfer details | A browser-native product with no desktop client requirement for the main flow, sharper progressive disclosure, and better utility UX |

### AirDrop: the expectation is consent plus identity

Apple’s official flow shows nearby recipients, requires both devices to be available, and gives the receiver an Accept or Decline decision. Current AirDrop also uses a code in some non-contact scenarios. Same-account devices can auto-accept and save.

The lesson is not “copy AirDrop.” The lesson is that a transfer should never feel like bytes appearing from an anonymous machine. ShareTexts needs a stable device identity and a clear consent moment:

- “Garv’s iPhone wants to send 3 items.”
- “This device is connected as MacBook Pro.”
- “Accept 240 MB from Pixel 9?”

If a user is sending between their own linked devices through Hop, the UI may offer a remembered trust path. It must still communicate what is happening and provide a way to remove or forget the device.

Source: [Apple Support — Use AirDrop to send items to nearby devices](https://support.apple.com/guide/iphone/use-airdrop-to-send-items-to-nearby-devices-iphcd8b9f0af/ios).

### Quick Share: the expectation is OS-level continuity

Google’s official flow has device visibility settings, a recipient notification, accept/decline, PIN matching, Windows drag-and-drop, and a Quick Share folder in Downloads. It also discusses background reception and troubleshooting visibility, Bluetooth, Wi-Fi, VPN, and network conditions.

ShareTexts cannot give a browser page every OS privilege. It can still copy the mental model:

- Give the device a user-editable name.
- Make visibility explicit and time-bounded.
- Explain when the page must remain open.
- Preserve room state on return from another app or tab.
- Show the destination before the user accepts.
- Explain if the transfer is direct or using a relay path.

Source: [Google Android Help — Share files between Android and Windows with Quick Share](https://support.google.com/android/answer/13801258?hl=en).

### WhatsApp: the expectation is content fluency

WhatsApp is not a privacy or architecture model for ShareTexts, but it is a strong content-handling reference. Its Web help describes selecting up to 100 photos or videos, adding captions, drag-and-drop, documents up to 2 GB, PDF preview, download, and quality controls for media.

ShareTexts should borrow the content fluency, not the chat metaphor:

- Multi-select files in one transfer batch.
- Show a batch summary instead of making users manage many isolated uploads.
- Support an optional note or caption attached to a transfer item.
- Preview images and PDFs where safe and practical.
- Give received items direct actions: Open, Copy, Download, Save, Share again.
- Keep files as transfer cards, not message bubbles.

Source: [WhatsApp Help Center — How to send media, contacts, or location](https://faq.whatsapp.com/453914586839706/?cms_platform=web).

### LocalSend: the expectation is speed and local confidence

LocalSend positions itself around fast, private, offline, cross-platform local-network sharing. Its flow is install/open, select files, tap a nearby device. It also exposes a web app alongside native apps.

ShareTexts should win where LocalSend is less universal:

- No install for the primary browser path.
- Work through a code or QR when devices are not discoverable.
- Explain the difference between same-network Nearby and internet-mediated pairing.
- Make the “fast path” visually dominant when Nearby finds a device.

Do not claim that ShareTexts is offline unless the implemented flow truly works without internet. The handoff specifically defines Nearby as same-network and opt-in.

Source: [LocalSend](https://localsend.org/).

### PairDrop and Snapdrop: the expectation is zero ceremony

PairDrop shows a browser-first device discovery model, permanent pairing, public rooms, a short pairing key, accept/decline, sending text, and a received-item action surface. Snapdrop describes same-Wi-Fi discovery, code/QR fallback, device names, accept, progress, save, and a distinction between direct transfers and share links.

These products prove that users understand a visible nearby-device surface quickly when it is designed around names and actions instead of protocol vocabulary.

ShareTexts should borrow:

- Human device names such as “Blue Fox” or a user-edited “My MacBook.”
- A clear “nearby” roster with a freshness timestamp.
- A direct “Send to this device” action.
- One obvious fallback when a device does not appear.
- A clear difference between live room, linked device, and Space.

Sources: [PairDrop](https://pairdrop.net/) and [Snapdrop](https://snapdrop.net/).

### AlterSend: the expectation is durable, internet-wide transfer

AlterSend is the most strategically relevant competitor in the current landscape. Its website positions pair-once behavior, browser receiver links, direct transfer over the internet, relay fallback, resumability, large files, and a shared device identity. Its repository describes a transfer protocol with chunk hashing, resumable offsets, a relay fallback, and a browser receiver.

ShareTexts should treat these as product gaps to investigate, not marketing claims to copy:

- Can a live transfer resume after reload or a short connection loss?
- Can a recipient join from a link without understanding room codes?
- Can the sender see whether the path is direct or relayed?
- Can the receiver choose a save location where browser APIs allow it?
- Can a large file be written incrementally to OPFS or a user-selected file instead of accumulating in memory?
- Can the outbox preserve item identity and offset across a reconnect?

ShareTexts already has durable outbox and OPFS-related architecture. The agent should measure how much of the experience is already possible before adding protocol code.

Sources: [AlterSend](https://altersend.com/) and [AlterSend repository](https://github.com/denislupookov/altersend).

## The strategic position to aim for

The strongest positioning is not “another AirDrop alternative.” That phrase makes ShareTexts a follower.

The product should own this job:

> The universal handoff between the screens you already use.

That positioning is supported by actual behavior:

- Browser-first.
- No account for the core flow.
- No install for the recipient.
- Code, QR, link, or Nearby pairing.
- Live transfer for same-time devices.
- Spaces for asynchronous handoff up to 7 days.
- Hop for linked personal devices.
- Saved Items for local browser memory.
- A clean distinction between direct transfer, relayed transfer, and server-backed Spaces.

The product should not attempt to beat native systems at every OS-level feature. It should beat them at universal clarity, cross-platform reach, recovery, and the quality of the handoff moment.

## Redesign the mental model before redesigning the visuals

The current product exposes several nouns:

- Send.
- Receive.
- Nearby.
- My devices.
- Saved items.
- Spaces.
- Hop.
- Circles.
- Room.
- Code.
- Link.

These are technically meaningful, but too many nouns arrive before the user has a job in mind.

Use a two-layer model.

### Layer one: the user’s job

- Send now.
- Receive now.
- Send to my device later.
- Leave something for someone.
- Keep this here.

### Layer two: the product mechanism

- Live room.
- Nearby.
- Hop.
- Space.
- Saved Item.
- Circle.

The UI should show the job first. The mechanism can appear as a small explanation or advanced option.

Suggested homepage cards:

- **Send now** — “Open a live room and send text, links, or files.”
- **Receive** — “Enter a code or scan a QR from the other device.”
- **Send to my devices** — “Use a linked device without pairing again.”
- **Leave it for later** — “Create a Space that expires within 7 days.”

Do not force all four cards into the above-the-fold region on narrow screens. Use Send and Receive as the primary decision and reveal the other modes progressively.

## The first 10 seconds: exact behavior to implement

At first load, the interface should pass this test:

> A new user can explain what to click without reading the security architecture.

Recommended first viewport:

1. Stable header with logo, Docs, Saved Items, theme, and language.
2. One direct headline: “Move something to another device.”
3. One supporting line: “Text, links, photos, videos, and files. No account.”
4. A dominant two-way choice: Send / Receive.
5. Nearby as a compact optional row, not a competing hero.
6. Existing room / linked device resume only if one exists.
7. A small trust sentence: “Encrypted while it moves. Nothing to install.”

The hero does not need to explain all six protocol layers. The technical showcase should be lower on the page or opened through “How privacy works.”

### First-use progressive disclosure

- On first visit, show the simplest path.
- After Send is selected, reveal QR/code/link methods.
- After Receive is selected, focus the code input and show Scan QR as the alternative.
- After connection, reveal the composer and transfer history.
- After the first successful transfer, explain Hop, Saved Items, and Spaces through a small contextual prompt.

Do not run a product tour before the user has an action to perform.

## State architecture: make UI quality mechanically possible

The interface cannot be polished if each component invents its own interpretation of connection status. Use explicit state machines and derive visual state from protocol truth.

### Room state

Keep the canonical connection state from the repo. Add UI-level substate only where it does not compete with the canonical model.

```ts
type CanonicalConnectionState =
  | 'live'
  | 'away-returning'
  | 'reconnecting'
  | 'waiting'
  | 'offline-terminal';

type PairingUiState =
  | { type: 'idle' }
  | { type: 'creating-room' }
  | { type: 'waiting-for-device'; method: 'nearby' | 'code' | 'qr' | 'link' }
  | { type: 'device-detected'; device: DeviceSummary }
  | { type: 'consent-required'; device: DeviceSummary; itemCount: number }
  | { type: 'connected'; devices: DeviceSummary[] }
  | { type: 'reconnecting'; lastKnownDevice?: DeviceSummary }
  | { type: 'room-expired'; reason: 'closed' | 'expired' | 'server-rejected' }
  | { type: 'error'; code: PairingErrorCode; recoverable: boolean };
```

The UI must never infer “connected” from a socket existing. Use the canonical connection derivation and explicit peer readiness.

### Transfer item state

```ts
type TransferItemState =
  | { type: 'draft' }
  | { type: 'queued'; queuedAt: number }
  | { type: 'preparing'; bytesTotal?: number }
  | { type: 'sending'; bytesSent: number; bytesTotal?: number; rate?: number }
  | { type: 'delivered'; deliveredAt: number }
  | { type: 'saved'; savedAt: number; destination?: string }
  | { type: 'paused'; reason: PauseReason; resumable: boolean }
  | { type: 'failed'; code: TransferErrorCode; retryable: boolean }
  | { type: 'cancelled' };
```

Important semantic rules:

- `queued` is not `delivered`.
- `sending` is not `delivered`.
- `delivered` means the receiver acknowledged the item or the protocol’s defined delivery condition.
- `saved` is a local receiver action, not a sender-side assumption.
- A connection drop can move `sending` to `paused` or `queued`, but should not erase the item identity.
- A failed transfer should preserve metadata and retry context.

### Event vocabulary

Use typed events so transitions are auditable:

```ts
type TransferEvent =
  | { type: 'ATTACH_ITEM'; item: DraftItem }
  | { type: 'QUEUE_ITEM'; itemId: string }
  | { type: 'TRANSFER_STARTED'; itemId: string; totalBytes?: number }
  | { type: 'TRANSFER_PROGRESS'; itemId: string; bytesSent: number }
  | { type: 'DELIVERY_ACK'; itemId: string }
  | { type: 'SAVE_CONFIRMED'; itemId: string; destination?: string }
  | { type: 'CONNECTION_LOST'; reason: string }
  | { type: 'RETRY_ITEM'; itemId: string }
  | { type: 'CANCEL_ITEM'; itemId: string }
  | { type: 'ROOM_DECLARED_DEAD'; reason: string };
```

The reducer should be unit-tested for illegal transitions. The UI should be a projection of the state, not the owner of protocol meaning.

## Motion system: make the app feel alive without making it noisy

The reference post is useful because it highlights a missing layer in most shipped products: interaction craftsmanship. The correct response is a small, coherent motion system tied to real state transitions.

### Motion principles

1. Motion should explain continuity.
2. Motion should confirm input.
3. Motion should show progress.
4. Motion should preserve object identity.
5. Motion should be interruptible.
6. Motion should disappear under reduced motion while information remains.
7. Motion should never hide an error or delay the next action.

Material’s current motion guidance separates spatial motion from effects such as color and opacity. Use spring-like motion for spatial changes and controlled easing for effects. Source: [Material Design 3 motion](https://m3.material.io/styles/motion/overview/how-it-works).

### Existing motion tokens first

Read `src/lib/motion/tokens.ts` and the owner’s `docs/redesign/motion-policy.md` before adding CSS. Do not introduce a second timing system if the repo already has one.

If tokens are missing for a needed interaction, extend the token system deliberately:

```ts
export const motion = {
  fast: { duration: 0.14, ease: 'standard' },
  ui: { duration: 0.22, ease: 'standard' },
  slow: { duration: 0.42, ease: 'emphasized' },
  exit: { duration: 0.16, ease: 'exit' },
  spring: { type: 'spring', stiffness: 420, damping: 34 },
} as const;
```

Use the repo’s actual token shape if it differs. Do not paste this blindly.

### Interaction recipes

#### Send button to Send room

- Keep the page shell stable.
- Give the Send control a pressed state immediately.
- Transition the active control into the room header with a shared identity or layout key if the existing motion library supports it.
- The room panel should enter with `opacity` and `transform` only.
- The QR/code content may settle 80–120ms after the panel begins, but must not delay the code becoming usable.
- The first status should be “Creating private room…” then “Ready to connect.”

#### Receive code entry

- Focus the first digit immediately.
- On each valid digit, advance focus and use a small opacity/scale confirmation.
- When six digits are present, do not animate for the sake of it. Validate immediately.
- Valid code: merge the cells into a connected state and move to the room.
- Invalid code: use a small local error treatment, not a page shake.

#### Device found

- Show the device card appearing from the Nearby region or pairing surface.
- Use one subtle directional cue between this device and the discovered device.
- Do not continuously pulse the entire screen.
- When the user selects a device, the card should enter a “selected / awaiting consent” state without disappearing.

#### Transfer item attachment

- The file chip should originate near the composer.
- Expand into a transfer card with a stable height reservation to prevent layout shift.
- Show thumbnail generation as a local preparation state, not a fake network spinner.
- If several items are attached, use a batch summary plus expandable individual rows.

#### Completion

- Fill the determinate progress track.
- Resolve the track into a checkmark or completed label.
- Move the item from active transfers to settled history without a full reflow.
- Show the next useful action: Open, Download, Copy, Save, or Send again.

#### Errors

- Do not use spring bounce for errors.
- Keep the item’s identity and metadata.
- Explain the cause at the level the user can act on.
- Offer Retry, Cancel, or an alternative path.

### Progress indicator rules

Material guidance recommends an indeterminate indicator for unknown wait time and determinate progress when progress is known. It also recommends avoiding a progress indicator for instant operations and allowing navigation during long operations.

Apply this to ShareTexts:

| Operation | UI treatment |
|---|---|
| Button response under 200ms | No spinner. Use pressed/selected feedback. |
| Room creation under 5s | Small “Creating room…” loading indicator with stable layout. |
| Waiting for a device | No fake percentage. Use a clear waiting status and recovery action. |
| Unknown connection negotiation | Indeterminate status plus “Try another method.” |
| File with known byte total | Determinate linear progress and bytes/speed/ETA where useful. |
| File with unknown total | Indeterminate preparation, then determinate transfer once total is known. |
| Batch of items | One overall progress indicator plus individual status rows. |

Source: [Material Design 3 progress indicators](https://m3.material.io/components/progress-indicators/guidelines).

## Homepage and navigation architecture

### Header

Keep the header quiet. The product action should own the visual hierarchy.

Recommended header groups:

- Left: ShareTexts brand.
- Center/right: Docs.
- Right: Saved Items, language, theme.
- Hide secondary controls behind an overflow menu on narrow screens.

If there is an existing room, show a compact persistent room indicator with status and “Open room,” but do not make it look like an error badge.

### Hero

Use one action-oriented headline. Possible direction:

> Move something to another device.

Supporting copy:

> Text, links, photos, videos, and files. No account.

Avoid placing protocol terms in the headline. Show technical proof lower on the page.

### Primary mode control

Use a two-state control that visually resembles one decision, not two unrelated CTA buttons.

Desktop:

```text
[ Send ] [ Receive ]
```

Mobile:

```text
[ Send something ]
[ Receive something ]
```

The control must have:

- Clear active state.
- Keyboard focus.
- 44px minimum target size.
- No hidden difference in behavior between pointer and keyboard.
- Immediate pressed feedback.

### Nearby panel

Nearby is powerful but can create confusion because it is a different discovery mechanism. Keep it subordinate until a device is actually found.

Idle:

> Nearby is off
> Turn it on for 10 minutes to find devices on this network.

Active:

> Nearby is on
> Visible for 09:32
> Looking for devices on this network…

Found:

> 1 device nearby
> Blue Fox — MacBook Pro
> Send to this device

No result:

> No device found
> Keep both pages open, or use a code instead.

This copy is honest about the handoff’s “same-network” constraint.

### Technical trust section

The six-layer protocol reference plate can remain a distinctive differentiator, but it should be a second-level explanation. Preserve the owner’s semantic structure:

- Semantic reversed ordered list.
- Layer names left.
- Responsibilities right.
- Cryptographic lockups inside Security.
- Product facts separated from cryptographic proofs.
- TLS/TCP/IP/ICE below Discovery as the internet’s stack.

Do not flatten this into decorative cards. The protocol plate is valuable when it behaves like a readable technical reference.

## Room screen: the place where the product must become excellent

### Room header

The room header should answer:

- Who am I connected to?
- Is the connection live?
- Is the connection direct, relayed, or reconnecting if the system can know?
- What is the room’s lifecycle?
- How do I leave, copy the link, or add another device?

Example:

```text
Connected to Blue Fox · MacBook Pro
Live room · encrypted in transit
[Room details] [Add device] [Leave]
```

When offline-terminal:

```text
This room is gone
The room closed or expired. Your unsent items are still on this device.
[Create a new room] [View unsent items]
```

When away-returning:

```text
Reconnecting to Blue Fox…
Your room and unsent items are staying here.
```

The composer remains mounted during recoverable states, per the handoff.

### Composer

The composer should feel like a universal input surface, not a chat box.

Recommended layout:

- Primary field placeholder: “Text, link, or code…”
- Attachment button.
- Paste detection for links and files.
- Drag-and-drop zone on desktop.
- Optional note/caption when files are attached.
- Send action that reflects whether the current input is text, link, or item batch.

When empty, keep it visually light. When populated, make the action obvious. Do not show multiple competing send buttons.

### Transfer history

Use a vertical list of transfer items. Do not render each item as a rounded chat bubble.

Each item should contain:

- Type icon or preview.
- Name or normalized text preview.
- Size and file type when relevant.
- Sender/receiver direction.
- Status.
- Progress.
- Timestamp.
- Contextual actions.

Suggested item actions:

- Text: Copy, Open link if URL, Save.
- Image/video: Preview, Download, Save.
- Document: Open preview if supported, Download, Save.
- Failed: Retry, Remove.
- Queued: Cancel, View details.

Avoid showing five tiny icon buttons by default. Use one primary action and a secondary overflow menu.

## Content handling: compete with WhatsApp’s fluency without becoming chat

### Text and links

Detect URLs, but do not over-parse them.

- Show a link chip with hostname.
- Keep the original URL copyable.
- Do not fetch remote previews unless the privacy and network behavior are explicit.
- Make “Copy” one tap.
- Show “Copied” feedback through both visuals and `role="status"`.

### Images and videos

- Generate local thumbnails where possible.
- Never upload a thumbnail separately just for decoration if that changes privacy or performance characteristics.
- Show original file size and optional estimated transfer time only when meaningful.
- Keep original quality by default.
- If future compression is offered, make it explicit and reversible.

### PDFs and documents

- Show type and size before sending.
- Let users rename only if the product can preserve the original safely.
- Offer Open in browser, Download, Save.
- Avoid embedding a large viewer into the initial bundle. Lazy-load it only when opened, preserving the bundle budget.

### Multiple files

A batch should have:

- A batch title such as “4 items.”
- Total size.
- Overall progress.
- Completed/remaining counts.
- Expandable individual states.
- Cancel all and retry failed actions.

The UI should not make a four-file transfer feel like four unrelated conversations.

## Pairing design: make every path equivalent in meaning

QR, code, link, Nearby, Hop, and Circles can have different mechanics, but they should share a predictable visual language.

### Pairing method model

```ts
type PairingMethod =
  | { type: 'nearby'; visibilityExpiresAt: number }
  | { type: 'code'; code: string; expiresAt?: number }
  | { type: 'qr'; payload: string; expiresAt?: number }
  | { type: 'link'; url: string; expiresAt?: number }
  | { type: 'hop'; deviceId: string }
  | { type: 'circle'; circleId: string };
```

The selected method should never change the basic status vocabulary:

- Ready.
- Waiting.
- Found.
- Confirm.
- Connected.
- Expired.
- Failed.

### Code screen

- Copy the code as one string.
- Support paste on the receiver.
- Show expiry only if the code actually expires.
- Use text that distinguishes room code from Space code.
- Do not call every code a “secret” unless it is a secret by the protocol’s definition.

The handoff explicitly warns that low-entropy discovery codes are rate-limited public capabilities, not necessarily secrets. Copy must reflect that.

### Link screen

The link path is a high-leverage opportunity because it removes the “open both devices, choose modes” burden.

Explore a receiver link that opens directly into a focused receiving state:

```text
ShareTexts link
Ready to receive from Blue Fox
[Accept] [Decline]
```

The link must not silently imply that the file is stored server-side. The UI should say whether it is a live room invitation, a Space link, or another mechanism.

### QR screen

- Keep the QR code high contrast and scannable.
- Provide a code fallback under it.
- Provide “Copy invite link.”
- Do not animate the QR pattern itself.
- A subtle scan-success transition is appropriate after the other device joins.

## Connection truth and recovery UX

The handoff’s reliability spine is a product advantage. Surface it.

### `live`

```text
Connected
Ready to send
```

Show active composer and transfer history.

### `away-returning`

```text
Your other device is coming back
Your room is still here. Unsent items will wait.
```

Keep the composer mounted. Allow drafting and queueing if the current product supports it.

### `reconnecting`

```text
Connection interrupted
Trying again…
```

Show Retry only if the system is not already retrying. Do not create a spinner that gives no indication of the recovery policy.

### `waiting`

```text
Waiting for a device
Scan the QR or enter the code on the other device.
```

Offer the next pairing method without making the user restart.

### `offline-terminal`

```text
This room is no longer available
The room closed or expired. Unsent items remain on this device.
[Create a new room] [View unsent items]
```

This is one of the most important trust states. A dead room must not silently vanish or reappear as a zombie session.

### Error taxonomy

Replace generic errors with actionable codes mapped to user language:

| Technical class | User-facing message | Action |
|---|---|---|
| Invalid code | “That code is not valid.” | Keep input; try again |
| Expired code | “That code expired.” | Create a new room |
| Room gone | “This room is gone.” | Create a new room; view unsent |
| Visibility off | “The other device is not visible.” | Ask them to turn on Nearby or use code |
| Consent declined | “The other device declined the transfer.” | Try again or choose another device |
| Connection lost | “Connection interrupted.” | Retry; keep item queued |
| Storage failure | “This device could not save the file.” | Choose another destination; retry |
| Quota/limit | “This Space cannot accept more content.” | Remove an item or create a new Space |
| Relay/direct limitation | “Direct connection unavailable. Using encrypted relay.” | Continue or cancel if the user has a policy preference |

The agent should keep technical error codes in logs and tests, but map them to copy in locale files.

## Large-file engineering: make “send anything” real

The UI can only feel premium if the transfer engine stays smooth under real load. This is where a smart coding agent can create a meaningful advantage.

### Backpressure

`RTCDataChannel.bufferedAmount` reports bytes queued in the browser’s send buffer. The `bufferedamountlow` event can be used to resume feeding data when the buffer drops below a threshold. Do not continuously call `send()` in a tight loop until the browser throws or the UI stalls.

Source: [MDN — RTCDataChannel bufferedAmount](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel/bufferedAmount).

Implement a bounded producer:

```ts
async function pumpFile(
  channel: RTCDataChannel,
  source: ReadableStream<Uint8Array>,
  signal: AbortSignal,
) {
  const reader = source.getReader();
  const highWater = 8 * 1024 * 1024;
  const lowWater = 2 * 1024 * 1024;

  try {
    while (true) {
      if (signal.aborted) throw signal.reason;

      while (channel.bufferedAmount > highWater) {
        await waitForBufferedAmountLow(channel, lowWater, signal);
      }

      const { done, value } = await reader.read();
      if (done) break;
      channel.send(value);
    }
  } finally {
    reader.releaseLock();
  }
}
```

Adapt this to the project’s existing transport framing and chunk sizes. Do not introduce a second file protocol in a frontend polish wave.

### Progress calculation

Progress should be based on acknowledged bytes or the product’s canonical transfer accounting, not simply bytes pushed into the browser buffer.

Maintain separately:

- `bytesRead` from source.
- `bytesQueued` into the channel.
- `bytesAcknowledged` by receiver.
- `bytesWritten` on receiver.
- `bytesSaved` to user destination.

Use `bytesAcknowledged / bytesTotal` for honest delivery progress when protocol acknowledgements support it. If only sender-side progress is available, label the state “Sending,” not “Delivered.”

### Chunk integrity and resumability

The handoff says durable outbox and OPFS are already present. Explore the existing implementation before adding anything.

For each file item, preserve:

- Stable item ID.
- Content length.
- MIME type.
- Name.
- Chunk size/version.
- Hash or integrity metadata already defined by the protocol.
- Last acknowledged offset.
- Destination state.

A reconnect should resume the same item, not create a duplicate card. A retry should be idempotent at the item/offset level.

### OPFS and local persistence

OPFS can support byte-oriented local persistence without exposing files directly to the user. Use it for:

- Partially received large files.
- Durable outbox payloads where policy permits.
- Resume metadata.
- Temporary previews.

Do not treat OPFS as the user’s Downloads folder. The UI must distinguish “stored temporarily in this browser” from “saved to your device.”

### Save destinations

Where supported, explore `showSaveFilePicker()` for a user-selected destination. The File System Access API requires a secure context and a user gesture. The user gesture must call the picker before long asynchronous processing begins, or the browser can reject it.

Source: [Chrome — The File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access).

Fallbacks should include:

- Normal download link.
- Blob URL download for smaller items.
- Browser-specific download instructions where necessary.
- An explicit success message that says where the browser saved the file when the destination is known.

Do not promise a folder path the browser did not expose.

## PWA and OS integration opportunities

ShareTexts should remain browser-first, but an installed PWA can become a stronger everyday utility.

### Web Share API

On devices that support it, `navigator.share()` can open the native OS share sheet for text, links, and files. Use `navigator.canShare()` before attempting file sharing. The call must happen from a user gesture and only works in a secure context.

Source: [MDN — Web Share API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Share_API).

Use it for:

- “Share this item…” from Saved Items.
- Sharing a Space link through the OS.
- Sharing a received link to another app.
- Sending content outward from ShareTexts.

Do not confuse this with AirDrop compatibility. The OS share sheet may offer AirDrop on Apple devices, but ShareTexts does not implement the proprietary AirDrop protocol.

### Web Share Target

An installed PWA can register as a target for the system share sheet, especially on Android and ChromeOS. This could let a user choose ShareTexts from another app, then land in a “Ready to send” composer with the incoming text, link, or file.

Source: [web.dev — OS integration for PWAs](https://web.dev/learn/pwa/os-integration).

Design the entry state:

```text
Shared from Photos
3 items ready
Choose where to send them
[Nearby device] [My devices] [New room] [Space]
```

Do not require the user to paste into ShareTexts manually when the OS can deliver the payload.

### File handling and protocol handlers

Explore PWA file handling and protocol handlers only after the core flow is reliable. These are multipliers for repeat use, not first-wave polish.

### Install prompt

The current product has an Install control. Make the benefit specific:

> Install ShareTexts for faster access and system sharing.

Do not present installation as required for basic transfer.

## Privacy and trust UI

The owner’s privacy rules are precise. UI copy must be equally precise.

### Plain-language trust layer

Use short facts near the task:

- No account.
- Nothing to install for the browser flow.
- Nearby is opt-in and turns off automatically.
- Live room content is encrypted in transit.
- Spaces are stored until closed or expiry, up to 7 days.
- Saved Items stay in this browser.

### Technical details drawer

A “How privacy works” disclosure can show:

- Signaling metadata.
- WebRTC data channel or encrypted relay.
- Encryption in transit.
- Circle-specific zero-knowledge behavior.
- Browser persistence behavior.
- Space storage and expiry.

Never collapse all these into one claim such as “everything is end-to-end encrypted.”

### Connection-path indicator

If the protocol can reliably expose it, show:

- Direct connection.
- Encrypted relay.
- Reconnecting.

Use explanatory copy:

```text
Direct connection
Data is moving between the browsers directly.
```

```text
Encrypted relay
The direct path is unavailable. The relay forwards encrypted traffic.
```

If the protocol cannot verify the path, do not show a speculative label.

## Saved Items, Spaces, Hop, and Circles: clarify the product map

### My devices / Hop

Hop is a repeat-use feature. Its value is not “another room.” Its value is “I do not have to pair again.”

UI should show:

- Device name.
- Last seen time.
- Connection status.
- Forget device.
- Rename device.
- Send now.

A linked device should be visually distinct from an unknown nearby device.

### Saved Items

Saved Items are local browser storage. Their empty state should teach the model:

> Keep useful text and links in this browser. They do not sync to other devices.

Provide:

- Type filter.
- Search if there are enough items.
- Copy/open/download.
- Delete with Undo.
- Storage or item count if the product can measure it.
- Clear browser-local storage explanation.

### Spaces

Spaces are the asynchronous bridge. Make the distinction from live rooms unmistakable:

```text
Live room
Both devices are here now.
```

```text
Space
Leave content for someone to open later. Expires within 7 days.
```

A Space should expose:

- Space name.
- Share link/code.
- Expiry deadline.
- Stored item count and total bytes.
- Upload progress.
- Close/delete action.
- Broken-link explanation that distinguishes token, expiry, permission, and server failure.

### Circles

Circles should be presented only when the user is intentionally entering that trust model. Keep technical zero-knowledge claims scoped to Circles. Do not make the landing page imply that every ordinary room inherits Circle semantics.

## Accessibility and status semantics

The browser should communicate status to users who cannot see a moving progress bar or a color change.

WCAG 2.2’s status-message guidance says important success, waiting, progress, and error updates should be programmatically determinable without stealing focus.

Source: [W3C — Understanding Success Criterion 4.1.3: Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html).

Implement:

```tsx
<div role="status" aria-live="polite" aria-atomic="true">
  {statusMessage}
</div>
```

Use `role="alert"` sparingly for actionable errors. Do not announce every byte update. Throttle progress announcements by time or meaningful percentage change.

Status examples:

- “Room ready. Scan the QR code on the other device.”
- “Other device connected.”
- “Sending presentation.pdf. 42 percent.”
- “presentation.pdf delivered.”
- “Transfer paused. The room is reconnecting.”
- “The room is gone. Your unsent item remains on this device.”

Required accessibility floor from the handoff:

- 44px targets.
- Visible 2px focus outlines.
- Measured contrast.
- No horizontal overflow from 320px to 1440px.
- RTL mirroring.
- German and Japanese wrapping checks.
- Reduced-motion parity.

## Browser API and platform capability matrix

The agent should create a capability layer rather than sprinkling browser checks through components.

```ts
type BrowserCapabilities = {
  webShare: boolean;
  webShareFiles: boolean;
  fileSystemAccessOpen: boolean;
  fileSystemAccessSave: boolean;
  webShareTargetInstalled: boolean;
  viewTransitions: boolean;
  opfs: boolean;
  serviceWorker: boolean;
  clipboardRead: boolean;
  clipboardWrite: boolean;
};
```

Use progressive enhancement:

- Core code/QR/link transfer works without advanced APIs.
- Web Share adds native outward sharing.
- File System Access adds better save/open behavior.
- View Transitions adds visual continuity.
- OPFS improves large-file resilience.
- Web Share Target improves installed-PWA intake.

Never make a non-Baseline API a hard dependency for the primary flow.

## Visual system: craft, not decoration

### Preserve the identity

The orange, black, and white identity is usable. Improve its discipline rather than replacing it with a trendy palette.

Use:

- Near-white page background.
- White task surfaces.
- Near-black primary text.
- Muted gray text with tested contrast.
- Orange for primary action and product emphasis.
- Green only for verified success.
- Red only for actionable error.
- Cool neutral or blue-gray for connection/information states.

### Geometry

The handoff establishes:

- One radius scale with concentric nesting.
- Aligned edges.
- 4px spacing steps.
- No horizontal overflow.

Turn this into a layout audit:

- Identify the page container max width.
- Align hero, action area, trust section, and footer to the same grid.
- Use consistent vertical rhythm.
- Reserve space for status text so layout does not jump.
- Test long device names and long translated strings.

### Typography

Typography should create an obvious hierarchy:

- Product promise.
- Current task.
- Current state.
- Supporting explanation.
- Technical detail.

Do not use low-contrast gray for essential waiting or error copy. Do not make the status line so small that it becomes invisible while the user is trying to understand whether a device connected.

### Surfaces

Avoid a page made of many equal-weight rounded cards. Use surfaces to show containment:

- One primary task surface.
- One status region.
- One transfer list.
- Secondary disclosures below.

A premium UI often feels simpler because it has fewer competing containers.

## Micro-interactions inventory

The agent should build and verify these deliberately.

### Buttons

- Press: 0.98 scale, immediate.
- Hover: small background or border change, no distracting lift.
- Focus: 2px ring.
- Loading: keep label stable when possible; pair spinner with text.
- Success: icon/label transition, not only color.
- Disabled: preserve readable contrast; do not make it look broken.

### Inputs

- Focus ring.
- Valid character entry feedback.
- Paste support.
- Inline validation.
- Error text anchored to the field.
- No layout jump when an error appears.

### Tabs

- Active indicator moves.
- Content stays mounted if practical.
- Keyboard arrow navigation if implemented as tabs.
- Selection announced.

### Toasts

- Use for low-risk confirmations such as copy or save.
- Give them enough time to read.
- Include Undo where an action is reversible.
- Do not make a toast the only place an important error appears.

### Sheets and dialogs

- Use a bottom sheet on mobile when additional pairing options are secondary.
- Keep primary task context visible where possible.
- Trap focus only for true modal dialogs.
- Close on Escape.
- Restore focus to the trigger.
- Reduced motion should switch to immediate appearance.

### Drag and drop

On desktop:

- Highlight the target only when a valid file is dragged over it.
- Show “Drop to send to Blue Fox.”
- Do not expand the whole page into a drop target if that hides the current room status.
- Support click-to-attach as the non-drag alternative.

## Performance and bundle discipline

The handoff records a critical-path bundle around 171 KB gzip after dynamic import surgery and a hard bundle budget. Any polished feature that causes the first load to regress is not finished.

Rules:

- Do not import a PDF viewer, image processing library, or large icon pack into the entry chunk.
- Lazy-load heavy previews and advanced protocol panels.
- Preserve dynamic imports for OPFS writers and socket.io mode.
- Prefer the existing Motion library and icon system.
- Use CSS and existing primitives before adding a new animation dependency.
- Measure `npm run build` and `npm run verify:bundle` after each wave.
- Keep image thumbnails local and bounded.
- Avoid unbounded `ArrayBuffer` accumulation for large receives.
- Use streams and OPFS where the existing protocol supports them.

### Rendering performance

- Animate `transform` and `opacity`.
- Avoid animating `height` for large lists when a transform or layout-preserving technique works.
- Virtualize long transfer histories if they can grow large.
- Avoid rerendering the entire room on every progress tick.
- Keep transfer progress in a localized store or selector.
- Throttle visual progress updates to a reasonable frame/time budget while keeping protocol accounting exact.
- Use `content-visibility` carefully only where it does not break accessibility or measurement.

### Layout shift budget

Measure layout shift for:

- Room status line.
- QR card.
- Composer.
- Transfer item insertion.
- Error messages.
- Device discovery.

Reserve space for known dynamic regions. A user should not lose the Send button because a connection error inserted three lines above it.

## Suggested component architecture

Names should follow the existing project conventions, but the conceptual boundaries should be explicit.

```text
src/components/share/
  ShareModePicker.tsx
  NearbyPanel.tsx
  DeviceIdentity.tsx
  PairingMethodTabs.tsx
  PairingCode.tsx
  QrPairingCard.tsx
  LinkPairingCard.tsx
  RoomHeader.tsx
  ConnectionStatus.tsx
  RoomRecoveryPanel.tsx
  Composer.tsx
  AttachmentButton.tsx
  AttachmentPreview.tsx
  TransferBatch.tsx
  TransferItem.tsx
  TransferProgress.tsx
  TransferActions.tsx
  DevicePicker.tsx
  TrustDisclosure.tsx
  StatusRegion.tsx
```

Keep protocol logic in existing libraries and contexts. Components should receive typed state and dispatch typed events. Do not move connection truth into visual components.

### State-to-view contract

For every state, define:

- Primary heading.
- Supporting sentence.
- Primary action.
- Secondary action.
- Whether the composer remains mounted.
- Whether the state is recoverable.
- What screen-reader status is announced.
- What motion runs in normal mode.
- What is shown under reduced motion.

Example:

```ts
const waitingView = {
  heading: 'Waiting for your other device',
  description: 'Scan the QR code or enter the six-digit code on the other device.',
  primaryAction: 'Copy invite link',
  secondaryAction: 'Switch pairing method',
  composer: 'hidden-before-room',
  recoverable: true,
  announcement: 'Room ready. Waiting for your other device.',
  motion: 'qr-card-enter',
  reducedMotion: 'visible-immediately',
} as const;
```

This makes design decisions testable.

## Product experiments worth exploring after core polish

These are not all first-wave tasks. Investigate them with prototypes and evidence.

### “Drop zone anywhere” desktop mode

When a live room is connected, dragging a file over the room could reveal a clear target:

> Drop to send to Blue Fox.

This could make ShareTexts faster than a traditional file picker while keeping the UI understandable.

### Paste-to-send intelligence

When a user pastes:

- Plain text: create a text item.
- URL: create a link item with hostname.
- Image from clipboard: create an image item.
- File: create a file item.

Always show a preview and let the user cancel before sending.

### Camera-first QR receive

On mobile, “Scan QR” should open the camera flow directly where supported. Keep manual code entry as a fallback. Permission denial must return to a useful screen rather than leaving the user in a dead state.

### Resume after tab suspension

Mobile browsers suspend background tabs. Preserve room and item state so returning to the tab clearly shows:

- What was sent.
- What is still queued.
- Whether the room is reconnecting.
- Whether any item needs retry.

### Transfer receipts

A small details drawer could show:

- Item name.
- Size.
- Start time.
- Delivery time.
- Path if known.
- Integrity result if available.
- Destination action.

This is useful for organizations and power users without cluttering the default card.

### Send-to-self shortcut

If a user frequently pairs the same devices, Hop should become the one-tap path:

```text
Send to
[My MacBook Pro] [My Pixel 9] [+ Other device]
```

This is how ShareTexts becomes an everyday utility rather than a website users rediscover only when stuck.

### ShareText as a browser clipboard bridge

A powerful future mode is “clipboard handoff” with explicit user action:

- Copy on phone.
- Open ShareTexts.
- Send current clipboard content.

Do not monitor clipboard continuously without a clear permission and privacy model. Use explicit read actions.

### Organization/team spaces

Spaces could become useful for classrooms, support teams, studios, and field work. Only explore this after basic Space retention, permissions, quotas, and copy are trustworthy.

Potential primitives:

- Human-readable Space name.
- Role or access key.
- Upload/download history.
- Expiry countdown.
- Close Space.
- Owner-visible item management.

Do not let this dilute the core personal utility.

## Execution plan: small, verified waves

The handoff explicitly rejects broad, risky frontend rewrites. Use waves that each produce a visible, testable improvement.

### Wave 0: baseline and evidence

Before edits:

```bash
git log --oneline -1
git fetch origin
git status
git worktree list
npm run verify:fast
```

Capture screenshots for:

- Homepage at desktop.
- Homepage at 320px.
- Send waiting.
- Receive code entry.
- Connected room.
- Reconnecting.
- Dead room.
- Transfer in progress.
- Transfer complete.
- Error/retry.
- Dark mode.
- Reduced motion.

Record existing layout and bundle measurements. Do not begin from taste alone.

### Wave 1: state-to-copy and status surfaces

Do not redesign the whole page yet.

- Map existing protocol states to user-facing status models.
- Add missing copy to all 13 locales.
- Improve waiting, reconnecting, dead-room, and transfer statuses.
- Add live-region announcements.
- Fix 7-day Space retention copy everywhere.
- Run `npm run verify:claims`, `npm run lint:connection-truth`, and relevant room gates.

Definition of done: the user always knows what is happening and what to do next.

### Wave 2: Send/Receive hierarchy

- Refine the homepage primary decision.
- Keep advanced methods progressively disclosed.
- Preserve existing route behavior.
- Add route continuity only through existing motion primitives.
- Test 320px, 768px, 1280px, RTL, German, and Japanese.

Definition of done: a first-time user can choose the correct action without reading the technical sections.

### Wave 3: pairing quality

- Improve code entry and paste.
- Improve QR/code/link tabs.
- Improve Nearby lifecycle.
- Add device identity and selection clarity.
- Keep canonical connection state untouched.

Definition of done: pairing is understandable, recoverable, and visually alive without false progress.

### Wave 4: transfer item quality

- Introduce or refine individual transfer cards.
- Add honest state labels.
- Add progress, cancel, retry, completion actions.
- Add batch summary.
- Preserve durable outbox semantics.

Definition of done: text, links, images, videos, and files have clear item-specific handling.

### Wave 5: recovery and resilience

- Verify reconnect without composer loss.
- Verify dead-room verdict and cleanup.
- Verify item queue survives reload.
- Verify paused/resumed states.
- Improve error taxonomy.

Definition of done: interruptions no longer feel like lost work or mysterious failure.

### Wave 6: everyday utility

- Improve Hop device list.
- Improve Saved Items.
- Improve Space creation and expiry surfaces.
- Add PWA install benefit copy.
- Explore Web Share integration behind capability checks.

Definition of done: returning users can send with fewer steps than first-time users.

### Wave 7: advanced platform integrations

Only after the previous gates remain green:

- File System Access save/open enhancement.
- Web Share Target intake.
- View Transitions enhancement.
- Camera QR flow.
- Large-file stream/backpressure tuning.
- Transfer receipts and diagnostics.

Definition of done: progressive enhancement improves supported browsers without breaking the universal core.

## Verification protocol

Run the full gate sequence from the handoff after a completed wave:

```bash
npm run lint
npm run worker:typecheck
npm run worker:test
npm run smoke:local
npm run verify:layout
npm run build
npm run verify:bundle
npm run verify:claims
npm run verify:deadcode
npm run verify:import-boundaries
npm run lint:connection-truth
```

Run specialized browser gates serially. Do not run heavy builds and browser gates concurrently.

Before every commit:

```bash
git log --oneline -1
git fetch origin
git status
```

Review generated-file churn. Do not rewrite dead-code baselines to hide a regression. Do not weaken an assertion to make a gate pass.

### Manual interaction matrix

Test at least:

#### Pairing

- Send via Nearby.
- Send via QR.
- Receive by typing code.
- Receive by pasting code.
- Receive by scanning QR.
- Open invite link.
- Invalid code.
- Expired code.
- Declined consent.
- Multiple devices in one room.
- Hop device.
- Space link.
- Broken Space link.

#### Transfer

- Plain text.
- URL.
- Small image.
- Large image.
- Video.
- PDF.
- ZIP/archive.
- Multiple files.
- Cancel during preparation.
- Cancel during transfer.
- Retry after failure.
- Reconnect during transfer.
- Reload sender.
- Reload receiver.
- Receive in a backgrounded or suspended tab where supported.
- Save item.
- Delete Saved Item with Undo.

#### UI quality

- Keyboard only.
- Screen reader status messages.
- Reduced motion.
- Dark mode.
- 320px width.
- Long device names.
- Long filenames.
- German wrapping.
- Japanese wrapping.
- RTL layout.
- Slow network.
- High latency.
- CPU load.

## Metrics to instrument or manually measure

If analytics are not appropriate for the privacy model, measure locally in development and browser gates. The product still needs observable quality targets.

### Time to first useful action

Measure from page usable to Send or Receive activation. The page should not make the user scroll to find the task.

### Pairing success rate

For each method:

- Nearby.
- QR.
- Code.
- Link.
- Hop.

Track success and failure reasons in local test harnesses or privacy-safe aggregate instrumentation if the product later chooses to add it.

### Time to connected

Record:

- Room creation time.
- First device discovery.
- Consent time.
- Connection-ready time.

Do not use averages alone. Look at p50, p90, and failures.

### Transfer quality

For each item:

- Time to first progress.
- Time to first byte acknowledged.
- Completion time.
- Retry count.
- Resume success.
- Save success.
- UI frame health during transfer.

### UX defects to hunt

- Duplicate item cards after retry.
- “Delivered” before acknowledgement.
- Composer disappears during reconnect.
- Error text causes layout shift.
- QR content is visually present but not scannable.
- Copy action gives no feedback.
- Long filenames destroy card layout.
- Reduced motion removes necessary state information.
- Back button leaves an active room in an ambiguous state.
- The same Space retention claim differs across surfaces.

## Copy quality rules

Use short, concrete sentences. Make the verb visible.

Prefer:

- “Waiting for your other device.”
- “Scan this code on the other device.”
- “Connected to Blue Fox.”
- “Sending 3 items.”
- “Transfer paused. Retry when the connection returns.”
- “This room is gone. Your unsent items remain here.”
- “Saved in this browser.”
- “Space expires within 7 days.”

Avoid:

- “Establishing a secure peer-to-peer session.”
- “Your content is now seamlessly synchronized.”
- “Something went wrong.”
- “Your data is completely private.”
- “End-to-end encrypted” for ordinary rooms.
- “Nothing is stored” when describing Spaces.
- Any open-source/self-hostable claim.

Technical names can appear in technical proof surfaces, with `lang="en" dir="ltr"` where required by the handoff.

## Final coding-agent directive

Cook harder by making the system more truthful, more legible, more resilient, and more satisfying at every state transition.

Do not chase the appearance of polish with gradients, bounces, glass, or a generic animation package. A polished ShareTexts interaction is one where:

- The first action is obvious.
- The selected action preserves identity as the screen changes.
- The device connection is visible.
- The user knows who is involved.
- Waiting has a reason and a next action.
- Progress reflects reality.
- Delivery is not confused with queueing.
- A disconnect does not erase work.
- A dead room says it is dead and offers a way forward.
- A received file is useful immediately.
- The same flow works with keyboard, screen reader, reduced motion, dark mode, narrow screens, and long translations.
- The product’s privacy language is precise enough for a skeptical technical user.
- The code stays within the bundle and architecture budgets.
- Every wave is verified before the next wave begins.

The competitive win is not one spectacular animation. It is the compounding effect of hundreds of small, correct decisions that make the user feel: “I knew what to do, I knew what was happening, and it worked.”

## Sources

### ShareTexts and owner context

- [ShareTexts](https://sharetexts.online/)
- [ShareTexts docs](https://sharetexts.online/docs)
- [ShareTexts privacy policy](https://sharetexts.online/privacy)
- Attached owner handoff: `CLOUD-HANDOFF.md`

### Competitive products

- [Apple Support — Use AirDrop to send items to nearby devices](https://support.apple.com/guide/iphone/use-airdrop-to-send-items-to-nearby-devices-iphcd8b9f0af/ios)
- [Google Android Help — Share files between Android and Windows with Quick Share](https://support.google.com/android/answer/13801258?hl=en)
- [WhatsApp Help Center — How to send media, contacts, or location](https://faq.whatsapp.com/453914586839706/?cms_platform=web)
- [LocalSend](https://localsend.org/)
- [PairDrop](https://pairdrop.net/)
- [Snapdrop](https://snapdrop.net/)
- [AlterSend](https://altersend.com/)
- [AlterSend repository](https://github.com/denislupookov/altersend)

### UX, accessibility, and platform references

- [Material Design 3 — Motion](https://m3.material.io/styles/motion/overview/how-it-works)
- [Material Design 3 — Progress indicators](https://m3.material.io/components/progress-indicators/guidelines)
- [Nielsen Norman Group — Visibility of system status](https://www.nngroup.com/articles/visibility-system-status/)
- [W3C — Understanding WCAG 2.2 Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)
- [web.dev — prefers-reduced-motion](https://web.dev/articles/prefers-reduced-motion)
- [MDN — Web Share API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Share_API)
- [Chrome Developers — File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access)
- [MDN — RTCDataChannel bufferedAmount](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel/bufferedAmount)
- [web.dev — PWA OS integration](https://web.dev/learn/pwa/os-integration)
- [Chrome Developers — View Transition API](https://developer.chrome.com/docs/web-platform/view-transitions)
