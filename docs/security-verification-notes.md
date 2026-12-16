
## Network-interruption recovery — probe CLOSED with positive evidence (2026-12-16)

Forced-relay file transfer (160 MiB, RTCPeerConnection disabled so the blind
relay carries everything), receiver network hard-killed mid-transfer via CDP
offline emulation:

- Progress **stalled** at 10% for the full 5-second outage — the transport is
  honestly frozen, never fabricating progress.
- The user sees honest status copy ("offline") during the outage.
- On network restore the transfer **resumed automatically** (10% → 46% within
  4 seconds) and **completed** — `transfer-download` appeared.

Verdict: RECOVERY-PROVEN for the relay path. Methodology note: the same probe
is meaningless for the direct WebRTC path because CDP offline emulation does
not interrupt WebRTC data-channel traffic (progress continued 8% → 28% during
the "outage" in the control probe) — loopback WebRTC uses raw UDP/SCTP sockets
outside the HTTP network layer the emulation controls. Direct-path recovery is
covered instead by the frozen-recovery CI gate (timer-suspension case) and the
queued-relay-recovery worker tests.
