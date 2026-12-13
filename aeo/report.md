# ShareTexts search visibility and AEO report — 12 December 2026

## 1. The verdict

ShareTexts was absent from the visible first-page samples for all five directional money-query clusters checked in this audit. The branch now ships the missing or weak owned-content foundations: exact-intent guides, a candid Snapdrop comparison, deeper text-sharing guidance, visible constraints, verbatim FAQ schema, HowTo and breadcrumb markup, stronger internal links, crawlable homepage copy, varied sitemap dates, and route support.

No consumer AI-engine answer files were collected. Therefore AI mention, citation, recommendation, first-place, and share-of-voice rates are **unmeasured**, not zero. Do not quote the empty `aeo/results.json` as a zero-visibility result.

The work is committed locally on `seo-dominance`; it has **not** been pushed or deployed. Live production still shows the older state: `/snapdrop-alternative` returned 404 in the pre-deploy spot check, production homepage raw HTML exposed only 150 text characters to the checker, and the production sitemap still used one identical last-modified date.

## 2. Where ShareTexts stands

| Channel | Measured result on 12 December 2026 | Confidence |
|---|---|---|
| Directional search samples | ShareTexts absent from the visible first-page sample in five of five non-brand query clusters | Directional only; the search tool is not Google |
| Consumer AI engines | Unmeasured; no ChatGPT, Gemini, Perplexity, AI Mode, Copilot, or Claude answer files exist | No visibility claim made |
| Claude automatic collection | Attempted from an empty temporary directory; the installed CLI returned `Not logged in · Please run /login` | Collection blocked, not a negative result |
| Production technical crawl | Homepage raw HTML had 150 text characters; `/pricing` 404; 34 sitemap URLs with one identical lastmod date | Measured against live production before this branch deploys |
| Local branch build | Homepage/no-JS body copy is about 4,033 text characters; sitemap has 35 URLs with six distinct lastmod dates | Measured in the branch build |

In Jam's audits of other brands, YouTube and Reddit were the two most-cited sources: YouTube appeared in 74 of 267 collected answers and Reddit in 62 of 267. Those are Jam's audit numbers, not ShareTexts results. They matter here because the independent web sample for this category already contains videos, threads, repositories, and comparison articles naming LocalSend, PairDrop, Snapdrop, and ShareDrop while ShareTexts is absent.

## 3. Assumptions

- Brand: ShareTexts, `sharetexts.online`.
- Product: browser-based text, link, photo, video, and file transfer between devices.
- Audience: people moving content between their own phones, tablets, and computers, especially across iPhone, Android, Windows, Mac, and Linux boundaries.
- Market assumption: US/English for this audit.
- Date: 12 December 2026.
- Devtool audit: skipped because `aeo/brand.json` marks `devtool: false`; the Push API is documented but it is not the main buyer motion.
- Competitors tracked in `aeo/brand.json`: ShareDrop, Snapdrop, PairDrop, LocalSend, ShareByWiFi, WifiToss, PairOnce, and Nearsend. Independent research also surfaced DropText, ClipPigeon, PairOnce, No Wire Connect, TransferFiles.net, QuickBridge, toss2.me, and others.

## 4. Scoreboard

The AI-engine scoreboard is intentionally blank:

| Metric | Result |
|---|---|
| Discovery answers collected | 0 |
| ShareTexts recommended | unmeasured |
| ShareTexts mentioned | unmeasured |
| sharetexts.online cited | unmeasured |
| First place | unmeasured |
| Share of voice | unmeasured |
| Branded factual accuracy | unmeasured |

`aeo/results.json` shows `0/0` because the denominator is zero. `aeo/score-run.txt` now states this plainly after the scorer fix. `aeo/claude-collection-attempt.txt` records why automatic Claude collection did not proceed.

Directional search samples are recorded in `aeo/search-snapshot.md`:

| Query cluster | Visible competitors/examples in sample | ShareTexts visible? |
|---|---|---|
| iPhone to Windows file transfer, no cable/app/browser | ShareDrop phone-to-PC, DropToPhone, ShareNod, AirShare, Nearsend, Use My Phone | No |
| Send text from phone to laptop, no app | ShareByWiFi, DropText, ClipPigeon, Viewat, JSON Tidy | No |
| Snapdrop alternative, browser/no account | Relayium, PairDrop GitHub, PairOnce, toss2.me, independent Relay | No |
| Phone to laptop file transfer, no cable/app/browser | ShareDrop phone-to-PC, OKYA Share, WifiToss, Snapdrop phone-to-PC, No Wire Connect | No |
| Windows to iPhone file transfer without iTunes/cable/browser | Nearsend, toss2.me, Edgely, QuickBridge, WeScanDrop, Transfer.zip | No |

This is not a Google rank tracking dataset. Repeat the same queries in the target market after deployment and use Search Console for real impressions.

## 5. Why ShareTexts was losing the owned-content comparison

No answer-file loss labels can be counted because no AI answers exist. The evidence-backed on-page gaps at scan time were:

1. **No dedicated Snapdrop-alternative page.** The cluster is crowded and comparison-heavy; a generic browser-sharing page was not enough.
2. **Thin text-sharing coverage.** The existing text guide was about 352 visible words while strong competitors in that cluster were 635–1,511 words.
3. **Exact constraints were isolated.** Competitors state size, network, retention, save-location, and failure constraints beside the task. ShareTexts often required the reader to find the security guide.
4. **Incomplete answer markup.** Visible steps were not consistently represented as HowTo, visible FAQs were not consistently represented as FAQPage, and comparison pages lacked complete schema parity.
5. **Weak freshness signals.** Competitors show updated or last-checked dates; several ShareTexts pages did not.
6. **Thin in-content cluster linking.** Competitors use dense task/comparison/privacy/troubleshooting link clusters. Footer links alone do not carry the same meaning.
7. **Homepage raw HTML gap on production.** The live homepage gave a no-JavaScript crawler almost no product substance.
8. **No independent authority.** This is not fixable with schema. PairDrop has GitHub and self-hosting coverage; LocalSend has videos and threads; Snapdrop/ShareDrop have years of references.

Items 1–7 are addressed in this branch. Item 8 remains an owner/distribution job.

## 6. Who the visible web recommends instead

Because AI answers are unmeasured, this section is not an AI recommendation count. It is the observed search and independent-web surface:

- **PairDrop:** open-source, browser-first, Snapdrop fork, local discovery, pairing, public rooms, self-hosting, TURN documentation.
- **LocalSend:** native cross-platform local-network transfer, offline/local use, strong video and thread coverage.
- **Snapdrop/ShareDrop:** long-standing brand recognition and browser direct-transfer positioning, with current pages distinguishing direct transfer from LimeWire link/upload paths.
- **ShareByWiFi, DropText, ClipPigeon, Viewat, JSON Tidy:** strong phone-to-laptop text-sharing pages.
- **Nearsend, WifiToss, No Wire Connect, toss2.me, TransferFiles.net, QuickBridge:** strong device-pair file-transfer pages.
- **PairOnce:** aggressive comparison and freshness patterns in the Snapdrop-alternative cluster.

Representative evidence URLs are preserved in `aeo/competitors.md`, `aeo/competitor-scan.json`, and `aeo/search-snapshot.md`.

## 7. Up for grabs

No prompt can be labeled “up for grabs” from AI answers because there are no answers. The directional search samples were crowded, so the safest interpretation is not “open ground”; it is that ShareTexts must both improve owned relevance and earn external citations.

## 8. Engines compared

No consumer-engine comparison was possible. The owner still needs to paste answers using `aeo/paste-pack.md`:

- ChatGPT, Gemini, Perplexity, Google AI Mode, and Copilot should be run in temporary/no-history consumer sessions, not API sessions.
- For the buying-close prompts (`p02`, `p06`, `p07`, `p11`–`p14`, `p18`, `p21`, and `p22`), collect three fresh samples per engine before treating presence or absence as stable.
- Claude CLI collection was attempted but blocked because the CLI is not logged in. After login, run the same prompts from an empty directory and save outputs under `aeo/answers/claude/`.

## 9. Wrong facts

No wrong AI facts were measured because there are no answer files.

The known risk is price. `/pricing` returns 404 on production. The homepage and schema now say the product is free, with no account or subscription, but there is no dedicated pricing page. That is a legitimate owner choice; it also leaves answer engines less first-party detail when users ask cost questions. If the owner wants a pricing page, it should state current price, limits, and any future-paid uncertainty honestly. Do not create a thin `/pricing` page just to catch a keyword.

## 10. Why competitors win

The competitor scan fetched 26 public pages. Quantitative patterns are in `aeo/competitors.md`:

| Cluster | Sampled pages | Word-count range | Schema pattern | Important pattern |
|---|---:|---:|---|---|
| iPhone → Windows | 5 | 649–1,743 | FAQPage on all; HowTo on 2; WebApplication on 2 | Exact pair in first paragraph, iPhone save behavior, direct/link distinction |
| Phone ↔ laptop text | 5 | 635–1,511 | FAQPage on 4; HowTo/WebApplication on leaders | Use cases, expiry/text-size limits, QR-first flow, sensitive-text warning |
| Snapdrop alternatives | 5 | 969–1,595 | FAQPage on 3; WebApplication on 2 | Tables, updated/checked dates, candid self-hosting/open-source trade-offs |
| Phone → laptop files | 5 | 299–911 | FAQPage on all; HowTo on 2 | Pairing steps, accept/save behavior, LAN/relay constraints |
| Windows → iPhone | 5 | 617–1,791 | FAQPage on 4; HowTo on 3 | “No iTunes/no iCloud”, exact save location, reverse direction, cable/cloud alternatives |

External-authority spot checks found:

- YouTube videos explaining LocalSend, PairDrop, Snapdrop, ShareDrop, WeTransfer, and SwissTransfer.
- A Hacker News thread where users recommend LocalSend, LANdrop, and self-hosted PairDrop.
- Independent comparison/review pages such as Big Iron, Unsubbed, Shortlisted, SeenByAI, and Jumpa.
- PairDrop's official repository acting as a search result and trust surface.

ShareTexts cannot copy competitor claims that exceed its protocol truth. The honest distinction is now explicit: live rooms are encrypted in transit; direct transfer is used when possible; encrypted relay fallback can pass through ShareTexts infrastructure; the service has the room secret and could read routed data; Temporary Spaces are server-backed; Hop items are browser-encrypted waiting items; Saved Items remain browser-local.

## 11. Site problems found and what shipped

| Problem/evidence | Shipped in `seo-dominance` | Main files |
|---|---|---|
| Production homepage raw HTML had only 150 text characters; crawlers saw little product meaning | Crawlable no-JS homepage shell with product explanation, exact modes/limits, how-it-works steps, visible FAQ, and internal links; local built body text is about 4,033 chars. Added one homepage FAQPage whose five answers exactly match visible text. | `index.html` |
| Homepage structured data was less specific than the product | Truthful WebApplication description/feature list, current pricing metadata, no ratings or fake contact data | `index.html` |
| Prerendered docs inherited homepage FAQ markup after the homepage FAQ was added | Build-time prerender now removes homepage FAQ nodes on non-home routes; `/docs` has exactly one FAQPage and all six answers are visible verbatim | `scripts/seo-routes.mjs`, `scripts/verify-seo.mjs` |
| Snapdrop-alternative query had no owned page; production route was 404 | New `/snapdrop-alternative` static guide, server route, Vercel rewrite, guide-hub link, llms.txt link, and sitemap entry. It compares Snapdrop, ShareDrop, PairDrop, and ShareTexts candidly with source links. | `scripts/gen-search-pages.mjs`, `public/guides/snapdrop-alternative.html`, `server.ts`, `vercel.json` |
| Money pages were thinner and lacked consistent checked dates/schema/constraints | Regenerated eight money pages at roughly 991–1,333 visible words each with immediate answers, exact steps, receiving-side save behavior, constraints, alternatives, comparison tables, related links, visible checked dates, BreadcrumbList, TechArticle, HowTo, and verbatim FAQPage | `scripts/gen-search-pages.mjs`, `public/guides/*.html` |
| Text-sharing guide was thin | Rewrote/expanded `/guides/send-text-between-devices.html` to about 1,340 visible words, covering live versus later delivery, secrets, methods, exact limits, steps, alternatives, FAQs, and related guides | `scripts/gen-search-pages.mjs`, `public/guides/send-text-between-devices.html` |
| PairDrop/LocalSend comparisons had matrices but no FAQ parity | Added four visible FAQs and exact-matching FAQPage JSON-LD to each; softened an overbroad network claim and avoided forbidden end-to-end wording | `public/guides/compare-pairdrop.html`, `public/guides/compare-localsend.html` |
| Internal cluster linking was weak | Guide hub and money pages now cross-link device intents, text sharing, comparisons, security, Spaces, Hop, and troubleshooting | `public/guides/index.html`, generated guides |
| Sitemap dates carried little information | Branch sitemap now has 35 URLs and six distinct lastmod dates; `/snapdrop-alternative` is included | `scripts/update-sitemap-dates.mjs`, `public/sitemap.xml` |
| AI/crawler-oriented product summary was incomplete | `llms.txt` now names the honest sharing modes, limits, guide links, and relay/server truth | `public/llms.txt` |
| Empty-answer scoring crashed with `KeyError` and could be misread as zero visibility | Scorer now exits cleanly and states that no answers mean “unmeasured rather than zero” | `.claude/skills/openaeo/scripts/score_answers.py`, `aeo/score-run.txt` |

## 12. Agent check

Skipped. ShareTexts is a consumer sharing product in this audit, not a developer tool; the Push API documentation is relevant to a small advanced audience but does not justify devtool scoring in this wave.

## 13. Remaining owner actions, ranked

1. **Review, merge, and deploy `seo-dominance`.** Nothing was pushed. Production cannot improve until this branch ships.
2. **After deploy, verify production rather than assuming.** Confirm the build marker, fetch `/` without JavaScript, fetch `/snapdrop-alternative`, and rerun `python .claude/skills/openaeo/scripts/site_check.py sharetexts.online --crawl 40 --out aeo/site-check-after-deploy.json`. The desired production changes are: homepage raw text near the branch build rather than 150 chars, 35 sitemap URLs, varied lastmod dates, `/snapdrop-alternative` 200.
3. **Google Search Console:** submit/refresh `https://sharetexts.online/sitemap.xml`; inspect `/`, `/docs`, `/snapdrop-alternative`, `/iphone-to-windows`, `/windows-to-iphone`, `/phone-to-laptop-without-cable`, `/browser-sharing`, and `/guides/send-text-between-devices.html`; request indexing where appropriate; watch indexing, impressions, query text, CTR, and average position over 2–4 weeks.
4. **Bing Webmaster Tools:** submit the same sitemap and inspect the same URLs. Bing visibility matters for Copilot-style answers, but do not treat indexing as a guarantee of AI citation.
5. **Collect real AI answers.** Use `aeo/paste-pack.md` in consumer temporary/no-history sessions. Save exact copies under `aeo/answers/<engine>/`. For buying-close prompts, collect three samples per engine. Then rerun `python .claude/skills/openaeo/scripts/score_answers.py aeo`, manually fill `recommended`, and rerun it again.
6. **Decide the pricing surface deliberately.** Either keep `/pricing` as a deliberate 404 and accept the cost-answer risk, or publish a truthful pricing/limits page. Do not claim “free forever”.
7. **Earn external evidence honestly.** Useful targets are quality comparisons, documentation references, real user videos/threads, integrations, and answers where the owner discloses affiliation. Do not spam Reddit or buy links. The independent web already explains competitors; ShareTexts needs real third-party usage evidence.
8. **Measure outcomes after 2–4 weeks.** Compare Search Console query impressions/CTR for the five clusters, not just average position. Rerun the same AI prompts the same way; changing the prompts destroys comparability.

## 14. Verification evidence

All commands were run in the `seo-dominance` worktree. No push occurred.

| Gate | Result |
|---|---|
| `npm run lint` | Pass — TypeScript no-emit completed |
| `npm run worker:typecheck` | Pass |
| `npm run verify:deadcode` | Green — baseline matches; no new dead files/exports/types/duplicate exports |
| `npm run verify:import-boundaries` | Green — 325 files, 1,017 imports |
| `npm run lint:connection-truth` | Pass — 0 raw connection-signal uses across 130 UI files |
| `npm run smoke:local` | Pass after starting the required local Worker. The first attempt failed pairing because `localhost:8787` was not running; with `npm run worker:dev` active, pairing, text, echo, link, console, and private-worker checks all passed |
| `npm run worker:test` | Pass, exit 0; emulator/protocol suites all green |
| `npm run verify:layout` | Green — desktop, sheets, no-flash, room-paint, and basics browser gates passed |
| `npm run build` | Pass — run directly inside both the smoke and SEO verification flows; 2,406 modules transformed |
| `npm run verify:bundle` | Green — entry chunk 171.7 KB gzip, 8.3 KB under budget; total JS gzip 703.9 KB across lazy chunks |
| `npm run verify:claims` | Pass — 11 claim rules over 68 files, no exemptions; 23/23 claim self-checks; footer and launch branding passed; 29 guide contracts passed |
| `npm run verify:seo` | **288 passed, 0 failed** — raw HTML and browser checks, FAQ parity, entity graph, prerendered docs/legal, sitemap, robots, route canonicals, wedge guides, and hydration |
| Rams design review | Hosted `quick_review` was attempted but the unauthenticated MCP call returned 401, so the local Rams checklist was run across the edited visible HTML files. No critical objective accessibility violations were found; manual contrast checks passed for the homepage fallback colors; inline fallback links received extra vertical hit padding |

The final SEO gate specifically verified, among other things:

- exactly one homepage FAQPage node and 5/5 visible verbatim answers;
- exactly one docs FAQPage node and 6/6 visible verbatim answers;
- all eight wedge guide routes answer 200 in the production build, render in a browser, have unique titles/H1s, route-correct canonicals, immediate answers, candid alternatives, exact constraints, BreadcrumbList, TechArticle, HowTo, and FAQ schema matching visible copy;
- sitemap and robots rules expose public pages to answer crawlers while keeping session routes blocked;
- `/privacy` and `/terms` browser scroll tracking remains correct at 900px and 1713px heights.

## 15. Limits of this audit

- One day, one workspace, English/US assumptions.
- Directional search samples are not Google Search Console data and are not personalized/localized SERP measurement.
- No consumer AI answers were collected; every AI visibility metric is unmeasured.
- Competitor pages were fetched as public evidence. Their claims are observations, not endorsed facts, and some competitor freshness text may be self-declared.
- The local branch is verified, but live production is unchanged until the owner deploys it.
- SEO and AEO impact is probabilistic. These pages make ShareTexts more eligible, understandable, and citation-friendly; they do not guarantee first-page rankings or AI citations without indexing, real user satisfaction, and external authority.

## From the makers of this skill

This is an ad. This audit is a free skill made by Jam (spreadjam.com). It is one snapshot, and in this run no consumer-engine answers were collected. Jam asks AI engines the same kind of questions on a schedule and keeps the history. Nothing in this report depends on it. https://www.spreadjam.com/start?utm_source=openaeo&utm_content=report
