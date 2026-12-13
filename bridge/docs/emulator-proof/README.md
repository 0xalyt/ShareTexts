# Emulator proof — real Android Nearby Share ↔ ShareTexts bridge

Date: 2026-12-12. Test environment: Android emulator `qsproof` (Android 14, Google Play
services, x86_64) on the same Windows host as the bridge. The emulator runs Google's
real Nearby Share implementation from Play services — the protocol stack under test is
the genuine client, not a reimplementation.

## What is proven

End-to-end transfer of a text payload initiated from the emulator's real system share
sheet into this bridge, captured in `bridge-session.txt`:

1. **Discovery** — the bridge's mDNS advertisement was discovered by the real Nearby
   Share picker, shown as a laptop device ("GARV", "ShareTexts Proof").
   See `picker-discovery.png`.
2. **Connection** — the emulator opened a TCP connection to the bridge and sent a
   valid Nearby Connections `connection-request` (endpoint id, device name
   `sdk_gphone64_x86_64`, medium list).
3. **UKEY2 handshake** — full `client-init` → `server-init` → `client-finish` exchange
   completed; session PIN `1859` derived. See `bridge-first-handshake.txt` for an
   earlier independent completion (PIN 2298) against the first bridge instance.
4. **Encrypted transfer** — over the AES-256-GCM secure channel: transfer request,
   consent (auto-accepted for the unattended test), payload frames, `text-complete`
   with byte-exact content (`proof3`, 6 bytes), `transfer-complete` state `completed`.
   Elapsed time connection-request → transfer-complete: ~1.9 s.
5. **Sender-side success UX** — the emulator rendered the green completion check on
   the target device. See `transfer-success-check.png`.

## Environment caveats (honest limits)

- **Emulator NAT blocks LAN multicast inbound.** The bridge's announcements were
  relayed into the guest by a host-side replayer (multicast group member rebroadcasting
  as unicast UDP into a `redir udp` forward, host `:15353` → guest `:5353`). On a
  physical phone none of this is needed — the phone hears LAN multicast natively, so
  the physical path is simpler than the emulated one, not harder.
- **File payloads were not exercised in the emulator**: automating a file share needs a
  shareable content URI and the shell-driven route kept collapsing the sheet. File
  chunking/assembly is covered byte-exact by `npm run proof` (loopback). The secure
  channel transport is identical for text and files; only payload framing differs.
- **First-attempt variance**: one handshake attempt timed out at the default 10 s
  handshake budget while the emulator was under heavy first-boot load (5.4 s just for
  the first frame). The default was raised to 30 s — tolerance for slow links, not a
  protocol change — and the very next attempt completed in under 2 seconds.
- Activation required turning on Nearby Share once in the emulator
  (`nearby-share-activation.png`); the picker entry is branded "Nearby Share" in this
  Play services build (Google's rename to Quick Share rolled out later than API 34).

## Reproducing

```
cd bridge
node src/cli.js receive --auto-accept   # or npm start for manual consent
```

Then on an Android device sharing the network: share any text/file → Nearby Share /
Quick Share → tap the bridge's device name. For emulator replication details (redir,
replayer script) see the session log and `/tmp/mdns-emulator-inject.js` as used in the
original run; physical devices need neither.

## What remains for a physical-device claim

A physical Android phone on the same Wi-Fi, sharing first text then a real file,
verifying byte-exact landing in `received/`. Until that is done, the honest claim is:
proven against Google's real Nearby Share implementation as shipped in Play services,
in an emulated device; not yet proven on physical hardware.
