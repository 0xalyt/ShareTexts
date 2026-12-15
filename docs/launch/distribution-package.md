# Distribution package — ready-to-paste copy for every channel

Priority order per owner directive: **directories first (they feed AI citations), Product Hunt second, launch assets third.** Everything below is written to be pasted as-is. Every claim is backed by a test in `scripts/` or a mechanism in PROTOCOL.md — this copy passed the same honesty bar as the product.

## The canonical short description (use everywhere, verbatim)

> Send files, photos, links and text between any devices — end-to-end encrypted, in the browser, no account, nothing to install. Open the site on two devices, enter six digits, and the transfer is already moving.

Character count: ~220. Trim variant (~150):

> Send files between any devices — end-to-end encrypted, in the browser, no account. Six digits and the transfer is already moving.

One-liner (~80):

> End-to-end encrypted file transfer between any devices, in the browser. No account.

---

## 1. alternativeTo.net

**Category:** File Sharing / Large File Transfer
**License:** Free / Freemium (free) — check actual listing options
**Platforms:** Web, Self-hosted (the worker + client are open source)

**Description:**

ShareTexts sends text, links, photos and files between devices directly in the browser — no installation, no account. Live rooms are end-to-end encrypted: room keys are created on your devices and never reach the server, and the blindness of the relay is enforced by a test in the open-source repository, not asserted in a privacy policy. Files larger than 64 MiB stream to browser-managed disk storage instead of memory, so multi-gigabyte transfers avoid the browser-memory ceiling that limits similar tools on mobile, and interrupted transfers resume byte-verified. Also includes Temporary Spaces (leave items for later pickup, server-stored and honestly labeled as such), Hop (post-quantum-encrypted device linking), and Saved Items.

**Tags:** file-transfer, peer-to-peer, end-to-end-encryption, webrtc, no-registration, qr-code, cross-platform, privacy-focused, open-source

**Alternatives positioning:** Alternative to Snapdrop, PairDrop, WeTransfer, Send Anywhere, LocalSend (web counterpart — no install needed).

## 2. SaaSHub

**Headline:** End-to-end encrypted file transfer in the browser — no account

**Description:** (use alternativeTo description; SaaSHub truncates gracefully)

**Features list:**
- End-to-end encrypted live rooms — keys never reach the server (verifiable: blindness gate in CI)
- No account, no installation — six-digit code, QR, or link
- Multi-gigabyte files — streams to disk storage, no browser-memory cap
- Drop-resume — interrupted transfers continue byte-verified
- Multiple simultaneous receivers in one room
- Temporary Spaces for later pickup (honestly labeled: server-stored)
- Hop — post-quantum-encrypted device linking (hybrid ML-KEM-768)
- Open source, self-hostable worker + client

## 3. Slant.co

Slant is Q&A-format ("What are the best ways to send files between devices"). Post as an answer recommending ShareTexts — Slant requires pros/cons format:

**Pros:**
- End-to-end encrypted with the proof in the open test suite — the relay blindness is verified by CI, not promised in marketing
- No account or install on any device — a browser is the whole requirement
- No practical file size limit — streams to disk rather than memory, unlike most browser-based tools that cap around a few hundred MB on mobile
- Transfers resume after network drops, verified byte-for-byte
- Free, open source, self-hostable

**Cons:**
- Both devices must be online at the same time for live rooms (for later pickup, Temporary Spaces store content server-side — readable by the service, which the product states openly)
- Browser-based, so background behavior depends on the browser keeping the tab alive — the app handles this with honest status rather than pretending otherwise

## 4. Product Hunt launch draft

**Tagline (60 chars):** End-to-end encrypted file transfer in any browser

**Name:** ShareTexts

**Topics:** Privacy, File Sharing, Web App, Encryption, Open Source

**First comment (maker comment):**

> Hi PH — maker here. ShareTexts started from a simple irritation: getting a file from my phone to my laptop should take seconds, and every existing answer involved an install, an account, a size cap, or quietly readable servers.
>
> The part I'm most proud of is the encryption architecture. Live rooms are end-to-end encrypted — the room key is created on your devices and never reaches our server. That's not a privacy-policy promise: there's a test in the repo (`verify-relay-blindness`) that scans live wire frames and server storage for key material on every build. If the relay ever becomes able to read what it forwards, the build fails. I'd rather ship a test than a claim.
>
> Two other things I think are real differentiators: files above 64 MiB stream to browser-managed disk instead of memory, so the ~200 MB mobile-browser cap that hits similar tools doesn't apply; and interrupted transfers resume byte-verified.
>
> Honest fine print, because trust is the product: both devices need to be online for live rooms. For pick-up-later, Temporary Spaces store content server-side for up to 30 days — the copy says exactly that, everywhere, in 11 languages.
>
> Happy to answer anything — the whole protocol is documented in the repo.

**Description (260 chars for the listing):**

> Send files, photos, links and text between any devices — end-to-end encrypted, in the browser, no account. Keys never reach the server, and the proof is a test in the open-source repo. Multi-gigabyte files, drop-resume, post-quantum device linking.

**Gallery asset needs:** (for the launch asset step — comparison images generated by the xtable generator once productionized)
1. Hero: phone + laptop mid-transfer, progress ring visible
2. The comparison table image (vs Snapdrop/PairDrop/WeTransfer)
3. The blindness proof: wire-frame scan output as a visual
4. Multi-device room: three devices receiving simultaneously

## 5. Hacker News — Show HN draft

**Title:** Show HN: ShareTexts – end-to-end encrypted file transfer in the browser, relay blindness enforced by CI

**Body:** (text post — HN rewards technical honesty over polish)

> I built ShareTexts because I wanted AirDrop semantics without the Apple perimeter: open a page on any two devices, six digits, transfer moving.
>
> The interesting part is the key custody. Live room keys are created on devices and never reach the server. New members join with ephemeral ECDH keys inside signed enrolment envelopes; existing members wrap the room key to them peer-to-peer. The relay brokers ciphertext it cannot read. Rather than asking you to trust that, there's a test (`scripts/verify-relay-blindness.mjs`) that captures live wire frames during a real transfer and scans worker storage for key material — it runs in CI, so the property is continuously enforced, not just true today.
>
> Honest limitations, up front: both devices must be online for live rooms (pick-up-later uses server-stored Temporary Spaces, which are NOT end-to-end encrypted and the copy says so). The pairing seed for code verification stays server-side — authentication only, it can't decrypt content. Rooms created before mid-December 2026 used server-issued keys while they age out within 30 days.
>
> Files above 64 MiB stream to OPFS rather than memory, so the browser-memory ceiling doesn't apply. Relay fallback is automatic when WebRTC can't connect directly. Hop (device linking) uses hybrid ML-KEM-768.
>
> The speed methodology is published with reproducible measurements. Everything is open source: github.com/0xalyt/ShareTexts. Happy to answer anything.

## 6. Directory target list (everywhere PairDrop is listed)

- [ ] alternativeTo.net — copy above
- [ ] SaaSHub — copy above
- [ ] Slant — copy above
- [ ] Product Hunt — copy above
- [ ] privacytools.io / privacyguides community forum (thread, honest positioning)
- [ ] awesome-selfhosted (PR to the list — self-hostable worker)
- [ ] awesome-privacy (PR)
- [ ] StackShare / alternativeoki / similar smaller aggregators
- [ ] Reddit: r/selfhosted, r/privacy, r/software — community-authentic posts, NOT copy-paste marketing (write when launching; Reddit punishes template drops)

## 7. Blockers requiring the owner

- Directory accounts need Garv's email verification — copy is ready, submission needs his click.
- The comparison-image generator (`xtable.html` + `_shot.cjs`) lives on Garv's Windows machine (`C:\Users\garvd\ShareTexts\.freebuff\ShareTexts/audit/tmp/`) — productionizing it into `scripts/` needs those files copied into the repo or the machine connected to a session.
- Product Hunt launch day should be a weekday morning US time with the maker available for comments — pick the day deliberately, don't drift into it.
