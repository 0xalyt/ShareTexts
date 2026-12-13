# ShareTexts Quick Share LAN receive companion

This directory implements the Wi-Fi LAN receive side of Android Quick Share / Nearby Share: the bridge advertises a protocol-shaped mDNS service, listens on TCP, performs the UKEY2-style key exchange, decrypts SecureMessage frames, asks for local consent, and writes accepted file payloads into a staging directory.

The browser integration lives in `src/lib/quickShareBridge.ts`, `src/components/QuickShareBridgeCard.tsx`, and `src/components/QuickShareIncoming.tsx`; regression proof lives in `scripts/verify-quickshare-bridge.mjs`.

## Status: honest proof boundary

Proven on this machine by `npm test` / `npm run verify`:

- construction of the Quick Share DNS-SD/mDNS service name and TXT endpoint info at byte level;
- emission of PTR, SRV, TXT and A records and same-host multicast browsing on the test machine;
- TCP length-prefixed framing (4-byte big-endian lengths) with size limits;
- hand-written protobuf encoding/decoding round trips for the implemented protocol subset;
- UKEY2 P-256/SHA-512 commitment handshake, ECDH, HKDF, PIN derivation, AES-256-CBC encryption and HMAC-SHA256 verification round trips;
- a complete sender-to-receiver loopback transfer using the implemented protocol state machine;
- byte-exact reception of empty, one-byte, and multi-chunk files, plus an inert text payload;
- consent-gated writes, filename sanitization, exact offset/size validation, byte accounting, caps, and partial-file cleanup.

Not proven yet:

- appearance in a physical Android phone's native Quick Share picker (emulator proof exists in `docs/emulator-proof/`);
- interoperability with the current production Google Play services implementation across Android versions;
- exact Android PIN/consent UI behavior for this receiver;
- behavior on every firewall, VPN, virtual network interface, IPv6-only network, or client-isolated Wi-Fi network;
- physical-hardware behavior. This is a reverse-engineered protocol implementation and has not had an independent security review.

Do not represent this as physical-device-proven until the hardware checklist passes. The honest current claim is: proven against Google's real Nearby Share implementation in emulation, plus byte-exact loopback file proof.

## Requirements and dependencies

- Node.js 24 or newer for the packaged helper path.
- No npm runtime or development dependencies. The implementation uses only Node standard-library modules and local source files.
- UDP/5353 multicast must be permitted for mDNS. The ephemeral TCP listener port must be permitted for inbound LAN connections.

License audit:

```sh
npm run licenses
```

Google `nearby` and `ukey2` protocol behavior/schemas were used as Apache-2.0 references. NearDrop/RQuickShare were used only to understand behavior; no GPL implementation code was intentionally copied into this bridge.

## Product integration and trust boundary

The helper is now integrated with ShareTexts through a loopback-only control API. The browser never owns the LAN radio or mDNS advertisement. The helper owns Quick Share protocol I/O; the browser owns user consent, visibility, progress, and download actions.

Run it in control mode for local development:

```sh
node src/cli.js receive --control --device-name "My Laptop" --staging-dir ./received
```

The control API binds only to `127.0.0.1`, uses the fixed first-free port range `47653..47657`, accepts only the exact production ShareTexts origin by default, requires a browser-only custom header plus JSON for mutations, and never exposes local filesystem paths. `--dev-browser` is only for local development origin allowlisting. `--control` is incompatible with `--auto-accept`: consent must remain a user decision.

For terminal-only protocol experiments the legacy consent prompt remains available without `--control`:

```sh
node src/cli.js receive \
  --device-name "My Laptop" \
  --port 0 \
  --staging-dir ./received \
  --max-file-bytes 536870912 \
  --max-total-bytes 1073741824
```

For an unattended local experiment only:

```sh
node src/cli.js receive --auto-accept
```

Without `--auto-accept`, terminal consent displays the sender device name, files, sizes, and the four-digit PIN. Compare the PIN with the sender before answering `y`. Events are emitted as JSON lines. Received files are written in the staging directory. Partial `.part` files are removed when a connection fails or is interrupted. At most 16 unauthenticated protocol sessions are held open at once.

## Run the machine-verifiable proof

```sh
cd bridge
npm test
npm run proof
npm run verify
```

`npm run proof` starts the receiver on loopback, connects a protocol-correct local sender client, performs the complete handshake and transfer, compares bytes and PINs, and prints evidence. A passing run in this workspace included:

- PIN match: `3991` in one test run (the PIN is random per connection);
- `empty.bin`, 0 bytes, SHA-256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`;
- `one byte.txt`, 1 byte, SHA-256 `2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881`;
- `multi-chunk.bin`, 150001 bytes, SHA-256 `7f51d1b396b1079528a80756fb5214edefb88587a42ec3abcf3515afa29b0d08`;
- event sequence reaching `transfer-complete`.

The hashes of deterministic inputs are meaningful; the TCP port and PIN change each run.

## mDNS/DNS-SD details and byte evidence

The DNS-SD registration type is:

```text
_FC9F5ED42C8A._tcp.
```

The registration domain is the DNS-SD empty/default domain. On the multicast wire the default local domain appears as:

```text
_FC9F5ED42C8A._tcp.local.
```

DNS names are case-insensitive; inspection tools often lowercase them. The service instance name is 10 bytes encoded as URL-safe base64 without padding:

1. byte `0x23` (`PCP` in Google's terminology);
2. four ASCII alphanumeric endpoint-ID bytes;
3. service-ID hash bytes `fc 9f 5e` (the first bytes of SHA-256(`NearbySharing`));
4. bytes `00 00`.

The deterministic proof uses endpoint ID `Ab1c`, producing instance name `I0FiMWP8n14AAA` and decoded bytes consistent with:

```text
23 41 62 31 63 fc 9f 5e 00 00
```

The TXT record has exactly one required key, `n`. Its value is URL-safe-base64 endpoint information. The deterministic proof uses device name `Proof Laptop`, laptop type 3, visible bit 0, version 0, and identity bytes `00..0f`, yielding:

```text
TXT key:    n
TXT value:  BgABAgMEBQYHCAkKCwwNDg8MUHJvb2YgTGFwdG9w
endpoint:   06000102030405060708090a0b0c0d0e0f0c50726f6f66204c6170746f70
first byte: 0x06
name len:   0x0c
```

`0x06` is version 0, visible bit 0, device type 3 shifted into bits 1..3, reserved bit 0. The proof also checks that the SRV record carries the configured TCP port and that A-record bytes are emitted correctly.

Run the byte-level and best-effort same-host multicast proof:

```sh
node scripts/mdns-proof.js
```

On this Windows workspace the live same-host browser returned `pass`. That is evidence that the responder emits parseable multicast packets on this machine, not evidence that a phone accepts them.

External inspection commands, when installed:

```sh
# macOS / Bonjour for Windows
dns-sd -B _FC9F5ED42C8A._tcp
dns-sd -L <instance> _FC9F5ED42C8A._tcp

# Linux with Avahi
avahi-browse -rt _FC9F5ED42C8A._tcp
```

## Protocol architecture

Source layout:

- `src/mdns/packet.js` — minimal DNS/mDNS name compression parser, question/response encoder, TXT/SRV/PTR/A/AAAA records.
- `src/mdns/responder.js` — UDP/5353 multicast responder, announcements, query responses, goodbye records, same-host browser used by tests.
- `src/proto/wire.js` — small strict proto2 wire reader/writer; no generated code.
- `src/proto/messages.js` — Nearby Connections, SecureMessage/SecureGCM, UKEY2, and Nearby Sharing message subset.
- `src/crypto/ukey2.js` — P-256 keys, SHA-512 commitment validation, ECDH, UKEY2 transcript derivation, PIN derivation.
- `src/crypto/secure-channel.js` — AES-256-CBC/HMAC-SHA256 SecureMessage encryption, decryption, sequence enforcement.
- `src/net/frames.js` — 4-byte big-endian length-prefixed TCP frame codec with maximum frame enforcement.
- `src/protocol/session.js` — plaintext handshake state machine, encrypted payload state machine, pairing fallback, consent, keep-alives, disconnection, cleanup.
- `src/transfer/store.js` — consent-gated staging writes, sanitized unique filenames, exact offsets/sizes, caps, cleanup.
- `src/receiver.js` — TCP server plus mDNS advertisement lifecycle.
- `src/sender.js` — sender-side protocol client used only for loopback verification.
- `src/cli.js` — local command-line receiver/test sender.

High-level wire flow implemented:

1. sender connects to the advertised TCP port;
2. plaintext Nearby Connections `CONNECTION_REQUEST`;
3. plaintext UKEY2 `CLIENT_INIT`, `SERVER_INIT`, `CLIENT_FINISH`;
4. plaintext connection responses in both directions;
5. encrypted SecureMessage frames carrying Nearby Connections offline frames;
6. Nearby Sharing paired-key-encryption and paired-key-result fallback frames inside BYTES payloads;
7. introduction metadata;
8. local consent decision;
9. sharing response `ACCEPT` or `REJECT`;
10. FILE/BYTES payload chunks with exact offsets and final `LAST_CHUNK`;
11. keep-alive handling and disconnection;
12. cleanup of incomplete staging files.

The receiver deliberately sends `UNABLE` for paired-key provisioning. It uses random placeholder `secretIdHash`/`signedData` shapes because account-certificate pairing requires Google-account infrastructure that a local-only bridge does not possess. This matches the documented fallback behavior used by existing interoperable receivers, but production Android behavior still must be tested.

## Security boundaries

- The TCP listener must bind to LAN interfaces to be useful. It is not an arbitrary unauthenticated file-write API: writes occur only after the protocol handshake, introduction, and local consent.
- The consent/control surface is the local terminal or explicit local process configuration. No remote control listener is created.
- Filenames are sanitized; path separators, control characters, Windows-device names, trailing dot/space forms, and traversal fragments are neutralized. Output names are uniquified.
- Default caps are 512 MiB per file and 1 GiB per transfer; configure smaller values for experiments.
- Frames, control payloads, offsets, total sizes, sequence numbers, HMACs, and state transitions are validated. Oversized or malformed input closes the connection.
- Incomplete `.part` files are deleted on connection closure or failure.
- UKEY2 provides encrypted transport for the connection, but the trust decision is the human PIN/consent comparison. Do not bypass `--auto-accept` semantics outside controlled tests.
- Text/URL payloads are received as inert strings/events. The bridge never opens URLs or executes content.

## Physical Android checklist

1. Put the phone and computer on the same Wi-Fi LAN. Disable client isolation, VPNs, and guest-network separation for the test.
2. Allow Node.js through the host firewall for inbound TCP and UDP/5353 multicast.
3. Start the bridge without `--auto-accept` first:
   ```sh
   cd bridge
   npm start -- --device-name "ShareTexts Test Laptop"
   ```
4. Note the JSON `receiver-ready` line: port, instance name, TXT `n`, and endpoint info.
5. On Android, open a file, choose Share → Quick Share, and keep the device picker open. Look for `ShareTexts Test Laptop`.
6. If it appears, select it. Compare the four-digit PIN shown by Android with the bridge terminal before accepting locally.
7. Accept in the terminal. Confirm that JSON `file-progress`, `file-complete`, and `transfer-complete` events appear and that the file bytes match the source.
8. Repeat with a file larger than 64 KiB, an empty file if Android can create/send one, multiple files, a rejection, and a cancellation midway. Confirm no `.part` file remains after failure/cancellation.
9. If the device does not appear, capture `node scripts/mdns-proof.js` output, external `dns-sd`/`avahi-browse` output, host firewall state, router/client-isolation settings, and Android version/Google Play services version. Do not treat loopback success as a substitute for this hardware evidence.

## Next steps toward production quality

- Test multiple physical Android devices and Quick Share versions; document exact behavioral deltas.
- Add IPv6 mDNS advertisement and interface selection hardening.
- Investigate whether BLE-triggered discovery is required by current Android builds and, if so, design a separate platform-specific broadcaster without contaminating this pure-JS core.
- Add persistent resumable-transfer behavior only if the production protocol requires it.
- Add structured progress/backpressure metrics and cancellation propagation.
- Perform an independent protocol and memory-safety/DoS review.
- Decide how a user-approved local browser UI can communicate with the sidecar over loopback without weakening the consent boundary.
