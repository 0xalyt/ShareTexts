# Competitor evidence — 12 December 2026

Scope: 26 ranking or highly visible competitor pages were fetched into `aeo/competitor-scan.json`; five money-query result samples are recorded in `aeo/search-snapshot.md`. The search tool is not Google. All statements below are observations of public pages, not endorsements and not facts ShareTexts may copy without independent verification.

## Quantitative pattern

| Query cluster | Sampled pages | Word-count range | Tables | Schema pattern | Internal links | Notable freshness signals |
|---|---:|---:|---:|---|---:|---|
| iPhone → Windows | 5 | 649–1,743 | 1 of 5 | FAQPage on all; HowTo on 2; WebApplication on 2 | 7–31 | ShareDrop “Updated”; PairOnce “Last checked” |
| Phone ↔ laptop text | 5 | 635–1,511 | 1 of 5 | FAQPage on 4; HowTo/WebApplication on DropText; SoftwareApplication on 2 | 2–53 | none captured |
| Snapdrop alternatives | 5 | 969–1,595 | 3 of 5 | FAQPage on 3; WebApplication on 2 | 7–33 | ShareDrop “Updated”; PairOnce “Last checked” |
| Phone → laptop files | 5 | 299–911 | 1 of 5 | FAQPage on all; HowTo on 2; WebApplication on 2 | 0–30 | ShareDrop “Updated” |
| Windows → iPhone | 5 | 617–1,791 | 1 of 5 | FAQPage on 4; HowTo on 3; Article on 2 | 8–77 | toss2.me, TransferFiles.net and PairOnce show checked/updated dates |

At scan time, ShareTexts' generated money pages were roughly 683–830 visible words, shorter than the strongest competitors, and lacked visible checked dates and HowTo markup. The text-specific guide was only about 352 visible words. After the implementation pass on the same day, the eight generated money pages are roughly 991–1,333 visible words, include checked dates, exact constraints, candid alternatives, comparison tables, BreadcrumbList, TechArticle, HowTo, and verbatim-matched FAQPage markup; the text guide is about 1,340 visible words.

## Factual content patterns worth adopting honestly

1. **Answer the exact query in the first paragraph.** ShareByWiFi, DropToPhone, ShareNod, Nearsend, ClipPigeon, and Viewat all name the device pair or task and the no-app/no-account path immediately.
2. **Put steps before marketing.** Ranking pages generally show numbered steps within the first screen or two. Steps include the receiving-side save action, not just “send”.
3. **State practical constraints next to the instructions.** Examples observed: Snapdrop/ShareDrop explain direct-transfer practical size guidance and separate LimeWire link caps; No Wire Connect publishes a large per-file cap; JSON Tidy states 100 KB text and 10-minute expiry; ClipPigeon offers expiry choices; ShareTexts already has exact Hop/Space/live-room constraints but mostly isolates them in the security guide.
4. **Separate direct transfer, relayed transfer, and upload-for-later.** Snapdrop/ShareDrop have a direct-versus-link table. PairDrop documents WebRTC/TURN behavior. ShareTexts should not copy their stronger claims; its accurate distinction is live room (direct when possible, encrypted relay fallback), Temporary Space (server-held), Hop (browser-encrypted waiting items), and Saved Items (browser-local).
5. **Use candid alternative advice.** PairOnce recommends PairDrop for self-hosting; device-transfer pages recommend cable for large camera-roll copies and cloud storage for asynchronous delivery. This is consistent with ShareTexts' existing “not the best choice” pattern and should be deepened rather than removed.
6. **Comparison pages carry matrices and checked dates.** PairOnce's Snapdrop-alternative page compares Snapdrop, PairDrop, and itself; existing ShareTexts comparison pages already use “Last checked”, but the Snapdrop cluster lacks a dedicated page.
7. **Build hub-and-spoke clusters.** ShareByWiFi and PairOnce expose 20–30+ internal links from money pages to device, alternative, text, privacy, pricing, and guide pages. ShareTexts' footer inflates raw link counts, but the in-content related cluster is only about five links.
8. **Use schema only for visible content.** FAQPage is nearly universal. HowTo appears where numbered steps exist. WebApplication/SoftwareApplication appears on product-led pages. ShareTexts can honestly add HowTo to generated guides because the steps are visible; it should not add ratings, fake prices, unsupported feature schema, or FAQ text that differs from the page.
9. **Localization is a competitor advantage but out of scope for this wave.** ShareByWiFi links localized variants. ShareTexts should first close the English intent and evidence gaps.
10. **Independent authority is part of the result set.** PairDrop ranks through GitHub, not just a landing page. ShareTexts cannot solve that with on-page copy alone; owner outreach, documentation, integrations, and real user citations remain necessary.

## Facts that must not be copied

Several competitors claim direct-only transfer, no upload, end-to-end encryption, nothing stored, or no relay. Those claims are competitor positioning and are not automatically true for ShareTexts. ShareTexts live rooms are encrypted in transit; direct peer transfer is used when possible, encrypted relay fallback otherwise, and the service has the room secret and could read routed data. Temporary Spaces are server-backed. Hop stores browser-encrypted waiting items. Saved Items remain in the saving browser.

## Highest-value gaps at scan time, and the implementation status

1. **Closed in this branch:** no dedicated `/snapdrop-alternative` page despite a crowded, high-intent query cluster. The branch now ships a candid comparison with tables, sources, limitations, FAQPage, HowTo, and related links.
2. **Closed in this branch:** text-sharing guide depth was weak relative to DropText, ClipPigeon, ShareByWiFi, Viewat, and JSON Tidy. The regenerated text guide now explains live delivery, later delivery, secrets, exact limits, alternatives, steps, and FAQs.
3. **Closed in this branch:** money pages did not expose exact constraints in context. They now state live-room, Hop, Temporary Space, browser/device, and save-copy constraints beside the flow.
4. **Closed in this branch:** generated money pages lacked HowTo schema even though visible steps exist. HowTo JSON-LD is now generated from the same visible steps.
5. **Closed in this branch:** generated money pages lacked visible checked/reviewed dates. They now expose a visible “Guide last checked” line and `dateModified` where truthful.
6. **Closed in this branch:** money pages needed richer in-content links to text, Spaces, Hop, security, troubleshooting, and comparison guides. The generator and guide hub now cross-link the cluster.
7. **Partly closed, verify production after deploy:** production homepage raw HTML exposed only about 150 characters according to `aeo/site-check.json`, while this branch's source homepage contains substantially more crawlable copy, verbatim FAQ markup, exact mode/limit copy, and internal links. The production result must be re-run after deployment because the earlier result may reflect a stale deployment or CDN behavior.
8. **Still an owner decision:** `/pricing` is 404. That is acceptable if there is no pricing page, but branded price answers and AI engines may invent cost unless pages clearly say no account is required and the owner either publishes accurate current pricing/free-tier facts or deliberately keeps the no-pricing-route position.

## YouTube, Reddit, and independent-authority spot check — 12 December 2026

A short non-exhaustive web sample found competitors already present in third-party explanations where ShareTexts is absent:

- YouTube result `Meet LocalSend - A Cross-Platform, Open Source Alternative to AirDrop and Quick Share!` (`https://www.youtube.com/watch?v=2ITezMkbAqE`) describes Snapdrop, PairDrop, and LocalSend as answers to mixed-OS sharing.
- YouTube result `Top 6 Best PairDrop Alternatives to Help Transfer Files Seamlessly` (`https://www.youtube.com/watch?v=Lbxo8FiJzmU`) names LocalSend, WeTransfer, ShareDrop, Snapdrop, and SwissTransfer.
- YouTube result `La alternativa universal a Airdrop - PairDrop y Snapdrop` (`https://www.youtube.com/watch?v=Vydq1K9b9gQ`) teaches PairDrop/Snapdrop as the universal browser answer.
- Hacker News discussion `YouTransfer: Self-hosted file transfer and sharing` (`https://news.ycombinator.com/item?id=38982035`) includes users recommending LocalSend, LANdrop, and a self-hosted PairDrop instance; one comment links the official PairDrop repository.
- Independent comparison pages surfaced in the same sample include `bigiron.cc/guides/localsend-vs-pairdrop-replacing-airdrop-in-a-mixed-household`, `unsubbed.co/tools/pairdrop/`, `shortlisted.tools/products/pairdrop`, `seenbyai.io/best/airdrop-alternatives-windows`, and `jumpaapp.com/guides/pairdrop-snapdrop-alternative-iphone-to-windows/`.

This is not a statistically valid share-of-voice measure. It does show the mechanism behind the search gap: competitors are embedded in videos, threads, independent comparisons, repositories, and alternative lists. On-page improvements can make ShareTexts eligible and understandable, but external citations and real user coverage remain necessary for durable first-page visibility.

## Source URLs sampled

Representative pages fetched or surfaced include `sharebywifi.com/iphone-to-windows-pc`, `sharedrop.io/airdrop-for-windows/`, `wifitoss.com/iphone-to-windows`, `nowireconnect.com/transfer-files/iphone-to-windows-pc/`, `paironce.com/guides/iphone-to-pc`, `droptext.app/send-text-between-devices`, `icyzip.com/copy-text-between-phone-and-computer`, `clip.jsontidy.com`, `quicknoteshare.com/share-text-between-devices`, `clippigeon.com/send-text-from-phone-to-pc`, `realtimeclipboard.com/snapdrop-alternative/`, `sharedrop.io`, `clipcroft.com/best-snapdrop-alternative`, `toss2.me`, `paironce.com/guides/snapdrop-alternative`, `sendtoanyone.com/phone-to-laptop`, `sharedrop.io/phone-to-pc/`, `nearsend.app/send-files-phone-to-pc`, `zippit.io/transfer/phone-to-laptop`, `wifitoss.com/phone-to-laptop`, `nearsend.app/send-files-windows-to-iphone`, `toss2.me/pc-to-iphone`, `quickbridge.app/how-to/send-files-windows-to-iphone`, `transferfiles.net/transfer/windows-to-iphone/`, and `paironce.com/guides/computer-to-phone-files`.
