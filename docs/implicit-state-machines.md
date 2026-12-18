# Implicit state machines in ShareTexts

Audit date: 2026-12-18. Method: static extraction of every state cluster in the
app. Headline fact: **the codebase contains zero `useReducer` calls** — every
state machine is implicit, encoded as clusters of `useState` booleans/enums
whose valid combinations exist only in the writers' heads. This document names
each machine, its real states, the illegal states the encoding permits, and the
gates that currently catch the illegal ones.

## 1. NearbyDevices phase machine — the one disciplined machine
`src/components/NearbyDevices.tsx` — `type Phase = idle | inviting | connecting | error`
The only machine with an explicit union type. Transitions are still manual
(`phaseRef.current = {...}` scattered across async callbacks), so a missed
transition (e.g. invite expires while connecting) is representable. The overlay
machine gate (`verify-overlay-machine`) covers the overlay half, not this.

## 2. The overlay machine — invariant-gated, not type-gated
`overlayTarget × overlayMode × inviteOpen × pickerOpen` across NearbyDevices
and SingleScreenApp. Invariant: at most one overlay visible. Enforced by a
browser gate, not by types — a new overlay kind added without the gate's
knowledge would slip.

## 3. Panel navigation machine (SingleScreenApp, ~51 useStates)
`panelMode` (idle/sending/receiving) cross-producted with sheet states:
`showSettings, showSaved, showMore, spaceSheet, nearbySheet, hopSheet,
showQROverlay, showQRScan, cmdOpen`. Illegal states representable: two sheets
open, a sheet open over a panel transition, QR overlay over scan sheet.
Reality: disciplined open/close helpers keep most illegal states unreachable,
but nothing proves it — the overlay gate covers only the landing surfaces.

## 4. Pairing/session machine (SessionContext + RoomRuntime)
Encoded across `session.roomId`, connection signals, and the `roomConnection`
projection (`waiting-first-join` etc.). This is the machine the
connection-truth lint exists for: raw signals disagree with the user's truth,
so a canonical projection was built — the one place the architecture
acknowledges the machine explicitly. Still not a typed machine: the projection
is derived per-read, not transitioned.

## 5. Transfer lifecycle machine (transferStore)
`status: waiting | sending | paused | complete` × `waitingReason: queue | consent | null`
× per-recipient legs. Invariants enforced by browser gates (frozen-recovery,
transfer-waiting, multi-device): no false receipts, no consent misattribution,
pause isolation. Strong coverage — but the encoding permits e.g.
`complete + waitingReason` simultaneously; gates catch the visible symptoms only.

## 6. Composer machine (ChatView, ~32 useStates)
`draft × replyDraft × selection × editingName × confirmDisconnect ×
showAttachmentMenu × showFormat × folderJob × dragOver`. The reply/edit/attach
cluster is the densest implicit machine in the app — e.g. what happens when a
reply is active and a drag starts is defined only by the order the handlers
were written in.

## 7. Re-entry/resume machine (SingleScreenApp)
`stayGone × stayUnreachable × isRejoining × hopLink × hopOverRoom ×
codeAccepted` — the stale-room re-entry flow. Highest complexity-per-line in
the app; the "deliberate design" caution flags in the concept-merge spec exist
because this machine's states were tuned by founder feedback.

## 8. Boot machine (index.html shell + main.tsx)
`st-resume × st-nearby-off × dark` html classes × preload-error handling —
the shell/hydration choreography. This audit already found one real defect
here: the shell painted the landing blocks in DOM order rather than visual
order (fixed 2026-12-18 — shell markup reordered, verified pixel-identical).

## What this audit recommends
Not a grand rewrite. The machines that are gate-covered and stable (5, 8) are
fine as-is. Extraction candidates in priority order:
1. **Machine 3 (panel/sheet navigation)** — a typed overlay-kind union would
   make the invariant compile-time; the overlay gate already defines the states.
2. **Machine 6 (composer)** — extract when the next composer feature lands,
   not before.
3. **Machine 1** — already a union; add transition guards only if a bug appears.

The deep truth: the gates ARE the machine specifications today — they encode
the legal states behaviorally. Any extraction should port the gate assertions
into type-level invariants, never delete the gates.
