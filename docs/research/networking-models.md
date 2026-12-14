# Networking Reference Models: ISO/OSI vs. TCP/IP for ShareTexts

**Decision:** Adopt the **TCP/IP Reference Model (RFC 1122)** as ShareTexts's
underlying Internet-stack model, complementing ShareTexts's own 6-layer
application stack contract in `docs/protocol-stack.md` (Discovery, Transport,
Session, Security, Transfer, Experience).

## Why TCP/IP over ISO/OSI

1. **Browser apps operate on the Internet stack.** ShareTexts has no access to
   OSI Layer 1 (Physical) or Layer 2 (Data Link); the OS and browser own IP
   (Internet) and UDP/TCP/TLS/DTLS/SCTP (Transport). Every wire protocol
   ShareTexts speaks is an IETF/W3C TCP/IP-stack standard.
2. **ISO/OSI is a conceptual taxonomy, not a certification.** Shipping an "ISO"
   seal on the landing page would falsely imply ISO/IEC certification (e.g.
   ISO 27001) that ShareTexts does not hold, violating `docs/claims.md`.
3. **Real protocol boundaries follow TCP/IP.** TLS/DTLS straddles Transport and
   Presentation, and ICE/STUN/TURN straddles Internet and Transport — a clean
   fit for TCP/IP's 4-layer model, awkward under OSI's rigid L5/L6/L7 split.

## Layer Mapping (Verified in Code)

| TCP/IP Layer | Protocols / Mechanisms | Code Proof |
|---|---|---|
| Internet | IPv4 / IPv6 | OS + browser network stack |
| Transport (Direct) | WebRTC DataChannel: SCTP over DTLS over ICE/UDP (RFC 8831, RFC 8445) | `src/lib/webrtc.ts` (`PeerManager`, `iceServers`, `chat` + `control` channels) |
| Transport (Relay / Spaces / Circle) | WSS & HTTPS over TLS/TCP (RFC 6455, RFC 8446, RFC 9110) | `src/lib/cloudflareSocket.ts`, `worker/src/room.ts`, `src/lib/space/api.ts`, `src/lib/circle/api.ts` |
| Application — Session | `hello` capability negotiation (`TRANSFER_PROTOCOL = 2`), 6-digit TOTP pairing, capability-enrolled v2 room credentials (split secrets + ECDSA P-256 device keys), consent, receipts, pause/resume/cancel | `src/lib/webrtc.ts` (`routeControl`, `sendHello`), `src/lib/totp.ts`, `worker/src/room.ts`, `docs/PROTOCOL.md` |
| Application — Presentation / Crypto | AES-256-GCM per-chunk AEAD (96-bit random IV); Circle pairing adds hybrid P-256 + ML-KEM-768 (FIPS 203); streaming SHA-256 (FIPS 180-4) | `src/lib/crypto.ts`, `src/lib/transferChunkCrypto.worker.ts`, `src/lib/circle/pqc.ts`, `src/lib/sha256.ts`, `src/lib/session/fileIntegrity.ts` |
| Application — Transfer | Fixed 128 KiB chunk grid, 20 B binary header, `STFRAG01` fragmentation (relay + SCTP `maxMessageSize` via `dc-fragments-v1`), `bufferedamountlow` backpressure, adaptive pipeline depth (16–96), OPFS/IndexedDB resume | `src/lib/webrtc.ts`, `src/lib/relayBinary.ts`, `src/lib/transferStore.ts`, `src/lib/transferScheduler.ts`, `src/lib/transferMetrics.ts` |

## Practical Engineering Findings Applied

1. **Adaptive pipeline depth (`src/lib/webrtc.ts`, `src/lib/transferMetrics.ts`):**
   `pipelineDepth` was adjusted between 16 and 96 every second, but the send
   loop refilled 1-for-1 and kept actual in-flight work frozen at 48. The refill
   loop now honors `pipelineDepth`, and `finishTransferRecord` records actual
   `finalDepth`, `chunks`, and per-link `transport`.
2. **SCTP `maxMessageSize` framing (RFC 8831 §6.6, `src/lib/webrtc.ts`, `src/lib/relayBinary.ts`):**
   Direct `dc.send()` previously sent 131,120-byte chunk packets without
   checking `pc.sctp?.maxMessageSize`, causing peers negotiating smaller SCTP
   limits (e.g. 64 KiB) to throw and silently fall back to the signaling relay.
   Capability-negotiated `dc-fragments-v1` slices oversized packets into
   `STFRAG01` frames within `maxMessageSize` and reassembles them on the direct
   DataChannel while staying backward-compatible with older peers.

## Substantiated Wordmark Wording (Landing Page Reference)

Every mark below is verified by code and complies with `docs/claims.forbidden.json`:

| Mark | Sub-label | Scope / Note |
|---|---|---|
| `TCP/IP` | `RFC 1122 · INTERNET STACK` (or `BUILT ON TCP/IP`) | Primary reference model mark |
| `WebRTC` | `DTLS · SCTP · ICE` | Direct peer-to-peer rooms |
| `AES-256-GCM` | `IN-TRANSIT AEAD` | Per-chunk authenticated encryption |
| `SHA-256` | `FIPS 180-4 · INTEGRITY` | Streaming file verification |
| `TLS / WSS` | `ENCRYPTED RELAY` | Signaling, relay fallback, Spaces |
| `ML-KEM-768` | `FIPS 203 · CIRCLE PAIRING` | Optional; must stay scoped to linked devices (Circle), never live rooms |

**Do not ship:** `ISO` globe / `ISO/OSI Certified`, `SOC`, `GDPR`, `E2E` / `End-to-End` (rooms are encrypted in transit), or unscoped `Zero-Knowledge`.
