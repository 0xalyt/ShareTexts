# Distribution and market position

Working notes for launch. Everything here is drawn from public competitive
research (October–November 2026) and is meant to be acted on, not admired.

## The market timing — why now

The browser file-transfer category just lost its incumbents:

- **Snapdrop and ShareDrop were both acquired by LimeWire in 2025.** The
  hosted sites now redirect uploads into LimeWire's cloud without consent,
  and the code behind the live service is no longer published — nobody can
  audit what it does with files. Snapdrop alone had ~1.7M monthly visits.
  Those users are displaced, distrustful, and actively searching.
- **PairDrop** — the community fork and closest successor — has not released
  since v1.11.2, February 2025. It remains LAN-first with pairing bolted on.
- **LocalSend** requires an app install on every device — the exact friction
  a browser tool doesn't have — and stops at the network edge.
- **Quick Share for Windows** excludes Apple and Linux devices entirely.
- Newer entrants (**Blip**, **BIShare**, **Clipcroft**, **SparkShare**) are
  arriving to contest the vacuum. Blip requires a verified email sign-in and
  is closed-source. The window is months, not years.

## What the incumbents never solved — and ShareTexts now does

Every comparison of the category repeats the same structural complaints.
Each one is a problem ShareTexts has already engineered away:

| Incumbent limitation (verbatim from reviews) | ShareTexts answer |
|---|---|
| "Both sides have to be open at once" | Temporary Spaces, Hop, Stay Connected |
| "Nothing is kept — no history" | Peer-to-peer history sync, local persistence |
| "A big transfer died with the tab" | OPFS crash-resumable receives |
| Hotel/office Wi-Fi isolation breaks discovery | Internet rooms + relay fallback, no LAN dependence |
| Files only | Text, links, images, video, files, folders-as-archives |
| Requires install or account or email | Browser, no account, no email |

This table is the launch story. Not "another Snapdrop clone" — the product
that fixes what the category always lacked, arriving exactly when the
category's users are looking.

## Distribution — the honest growth loops

1. **The handoff is the channel.** Every recipient meets the product at its
   best moment — something they want arriving. The receiver experience is
   therefore the top growth surface: it must end with a natural *send
   something back*. Measure recipient→sender conversion as the core loop.
2. **Capture the displaced-searcher intent.** "snapdrop alternative" is a
   high-intent search cluster that listicle sites update monthly. Actions:
   own comparison guides (compare-pairdrop exists; add snapdrop, localsend,
   quickshare angles) and get ShareTexts onto the third-party lists — the
   authors re-verify services by hand every month.
3. **The iPhone ↔ Windows wedge.** The one pairing no incumbent serves well
   and the most common real-world mismatch. Make the first-run experience,
   guides, and proof content unbeatable for exactly this pair, in both
   directions, before broadening.
4. **The orange code in physical space.** Scanning a QR *is* the product
   action, which makes print distribution unusually natural: classrooms,
   coworking spaces, offices, conference Wi-Fi cards. Nobody else in the
   category can put their core interaction on a poster.
5. **Trust as positioning.** The market was just betrayed — silent cloud
   uploads, closed code. Open source, auditable claims, honest encryption
   scope, and delivery states that never lie are not just ethics here; they
   are the differentiation. "The transfer tool that doesn't lie to you" is a
   launch headline competitors structurally cannot copy without rebuilding.

## Brand notes

- The **ember orange** is distinctive in a category of blue-and-purple
  utility clones. Own it consistently — the orange code, the orange check,
  the orange arrival moment.
- **ShareTexts** undersells the product (it sends everything, not texts).
  Renaming pre-launch is expensive; the cheaper fix is a tagline that
  carries the full meaning wherever the name appears. Decision for the
  owner — flag, don't silently accept.
- Voice: plain words, no filler, never a claim the product can't survive.
  The trust marks on the landing (AES-256-GCM, ML-KEM-768, zero-knowledge
  circles) are the technical credibility layer — all true, all verifiable.

## What not to do

- No fake ratings, testimonials, or invented metrics — the market's trust
  was just burned by exactly this species of move, and honesty is the wedge.
- No feature-list marketing. The category comparison table above is the
  whole message: the things that were impossible are now possible.
- No broad-audience launch before the wedge flow (iPhone ↔ Windows) is
  measurably smooth. A viral spike that hits a broken first-run is worse
  than no spike.
