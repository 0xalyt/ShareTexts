# Native interop research — AirDrop / Quick Share / tap-to-share

Full research, 9 Dec 2026. Primary sources cited inline.

## The verdict, honestly tiered

**In-browser protocol interop is impossible.** No web API can transmit BLE
advertisements, advertise/browse mDNS, listen on LAN TCP/UDP ports, create
Wi-Fi Direct/AWDL links, or do NFC peer-to-peer. This is not a matter of
effort — the primitives do not exist in any browser. Every competitor hits
the same wall; nobody has browser-native AirDrop/Quick Share compat.

**But three honest paths exist, and one of them is revolutionary:**

### Path 1 — OS-mediated sharing (available TODAY, already half-built)

navigator.share() hands content to the OS share sheet — which exposes
**AirDrop on iOS/macOS** and **Quick Share on Android**. ShareTexts already
implements this in MessageCard.tsx. Constraints: needs transient user
activation (the current blob-fetch-before-share can consume the activation
window on large files — fix), the page never learns which target was picked
or whether it completed. Web Share Target (manifest.json + sw.js) already
receives content FROM the native sheet on Chromium/Android.

### Path 2 — the Quick Share LAN bridge (the revolutionary one)

Quick Share over Wi-Fi LAN needs ONLY user-space networking: mDNS
advertisement (_FC9F5ED42C8A._tcp.), TCP sockets, protobuf, UKEY2
encryption. NO raw radio, NO root. Protocol fully documented:
github.com/grishka/NearDrop/blob/master/PROTOCOL.md
Google own Apache-2.0 implementation: github.com/google/nearby
The ShareTexts self-host Node server (or a sidecar) can genuinely implement
or wrap this. Android users would see the bridge machine IN THE QUICK SHARE
DEVICE PICKER — a browser product receiving directly from native Quick
Share is something no competitor offers. Receive-first, then send.
Licensing note: RQuickShare is GPL — use as reference only; Apache Google
code or clean-room from the protocol doc for anything shipped.

### Path 3 — AirDrop bridge via Owly (experimental, real)

Owly (github.com/t4t5/owly, MIT license) is a modern ground-up Rust AWDL +
AirDrop implementation for Linux with JSON-lines events — built for exactly
this kind of bridge integration. Constraints: Linux-only, CAP_NET_ADMIN,
uneven Wi-Fi hardware support, receiver must be in Everyone mode, Apple
identity rules, pre-1.0. Lab-grade today; first plausible AirDrop substrate
ever published. OpenDrop/OWL (the older research) is effectively dead.

## What is impossible, forever or now

- Browser tab as AirDrop/Quick Share endpoint: never (missing primitives).
- Cloud-only proximity bridge: a Cloudflare Worker has no radio, no LAN.
- Tap-to-share / NameDrop interop: OS-level NFC+BLE+AWDL features, and Web
  NFC is NDEF-tag-only. ShareTexts can imitate the UX (QR, NFC tag opening
  a room URL) but not join the protocol.
- Silent/forced sends: both ecosystems require recipient visibility and
  consent by design — newer iOS even adds AirDrop codes for unknown senders.

## The strategic validation

Google ITSELF uses the browser as the compatibility surface: Quick Share QR
codes now open a Google webpage in the recipient browser (up to 10 GB, E2E
encrypted, 24h expiry) — proof that browser-as-receiver is the industry
direction. But that is Google page on Google service. Nobody offers the
neutral, no-account, browser-first version. That gap is ShareTexts-shaped.

## The product architecture this implies

Tier 0 (now): make OS-mediated sharing excellent — fix transient activation,
honest copy (share through your device; never claim direct compat).
Tier 1: proof-of-concept Quick Share LAN receive bridge beside server.ts.
Tier 2: Owly lab evaluation for AirDrop on known-good Linux hardware.
Tier 3: thin native companion — small paired local process owning radios,
browser remains the control plane.

The honest one-liner: ShareTexts cannot BE AirDrop — but it can become the
browser control plane for proximity sharing, and the only browser product
that native Quick Share devices can see.
