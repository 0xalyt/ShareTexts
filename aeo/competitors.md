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

ShareTexts' current generated money pages are roughly 683–830 visible words. They are not thin, but they are shorter than the strongest competitors and lack visible checked dates and HowTo markup. The text-specific guide is only about 352 visible words, far below the 635–1,511-word competitors in that cluster.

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

## Highest-value gaps for ShareTexts

1. No dedicated `/snapdrop-alternative` page despite a crowded, high-intent query cluster.
2. Text-sharing guide depth is weak relative to DropText, ClipPigeon, ShareByWiFi, Viewat, and JSON Tidy.
3. Money pages do not expose exact constraints in context; users must find the security guide.
4. Generated money pages lack HowTo schema even though visible steps exist.
5. Generated money pages lack visible checked/reviewed dates.
6. Money pages need richer in-content links to text, Spaces, Hop, security, troubleshooting, and comparison guides.
7. Production homepage raw HTML currently exposes only about 150 characters according to `aeo/site-check.json`, while the source homepage contains substantially more crawlable copy. This likely indicates stale or divergent production deployment and must be verified after the next deploy rather than “fixed” blindly in source.
8. `/pricing` is 404. That is acceptable if there is no pricing page, but branded price answers and AI engines may invent cost unless pages clearly say no account is required and the owner publishes accurate current pricing/free-tier facts.

## Source URLs sampled

Representative pages fetched or surfaced include `sharebywifi.com/iphone-to-windows-pc`, `sharedrop.io/airdrop-for-windows/`, `wifitoss.com/iphone-to-windows`, `nowireconnect.com/transfer-files/iphone-to-windows-pc/`, `paironce.com/guides/iphone-to-pc`, `droptext.app/send-text-between-devices`, `icyzip.com/copy-text-between-phone-and-computer`, `clip.jsontidy.com`, `quicknoteshare.com/share-text-between-devices`, `clippigeon.com/send-text-from-phone-to-pc`, `realtimeclipboard.com/snapdrop-alternative/`, `sharedrop.io`, `clipcroft.com/best-snapdrop-alternative`, `toss2.me`, `paironce.com/guides/snapdrop-alternative`, `sendtoanyone.com/phone-to-laptop`, `sharedrop.io/phone-to-pc/`, `nearsend.app/send-files-phone-to-pc`, `zippit.io/transfer/phone-to-laptop`, `wifitoss.com/phone-to-laptop`, `nearsend.app/send-files-windows-to-iphone`, `toss2.me/pc-to-iphone`, `quickbridge.app/how-to/send-files-windows-to-iphone`, `transferfiles.net/transfer/windows-to-iphone/`, and `paironce.com/guides/computer-to-phone-files`.
