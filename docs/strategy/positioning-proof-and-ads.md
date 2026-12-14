# ShareTexts: positioning, proof and ad engineering (second brief)

Follows `business-and-growth.md`. Sources are listed at the end with what each gave.

## 1. Who we are up against, and where we honestly win

| Product | What it does well | Where ShareTexts wins | What we must not say |
|---|---|---|---|
| Apple's built-in sharing | Instant between nearby Apple devices, built in | Any browser on any device; devices that are not nearby; text and links as first-class; groups through Spaces | Any claim that ShareTexts joins or talks to it. It is reached only through the phone's share sheet |
| Quick Share / Tap to Share | Built into supported Android phones and Chromebooks, with an app for select Windows PCs | Browser handoffs across distance without installing an app | The browser is not a Quick Share peer. An optional installed [desktop helper](../../bridge/README.md), controlled by the site over loopback, can receive Android Quick Share transfers over the local network. This is receiving only, with Android emulator and byte-exact loopback evidence, not physical-device or broad Android compatibility proof. |
| AlterSend | Native apps plus a browser link; the receiver accepts a whole batch once and saves it in one go ("Download all"); resumable native transfers | Its browser side only receives; ShareTexts sends and receives in the browser on both ends, does text and links, has Spaces and linked devices | Its "end-to-end", "no cloud" or "unlimited" claims. Our rooms are encrypted in transit; only linked devices are proven server-blind |
| PairDrop | Open-source browser sharing on the same network | Distance, Spaces, linked devices, short codes and QR built for a stranger's computer | That PairDrop is unsafe or dead |
| WhatsApp (and Telegram "Saved Messages") | Everyone already has it | No account or phone number; a borrowed or office computer needs nothing signed in; nothing left behind in a chat history | Claims about WhatsApp's compression or privacy we have not measured |

**The AlterSend gap to close (from the AlterSend study):** we ask the receiver about each file and Save All fires separate downloads. The AlterSend session is building folder send as one archive and Save All as one archive. Positioning should not talk about batches until that lands.

**One-line position (unchanged):** "Send anything to your other device. No app. No account."
**Long form for guides and answers:** ShareTexts is the sharing layer that works where built-in sharing doesn't: across brands, across distance, on a computer you don't own, and for text as much as files.

## 2. Proof and psychology on the site (no ads, nothing invented)

Proof we actually have, in order of strength:
1. **Try it right now.** The demo is the product: two tabs on one screen connect in seconds. The strongest proof is a first send under 10 seconds.
2. **Linked devices are proven server-blind**: a scan of everything the server keeps finds only ciphertext. This is Circle scope only; say "your linked devices", never "everything".
3. **Post-quantum key wrapping for linked devices** (hybrid, tested). Say it once, plainly, on the privacy page; it is not a headline for normal people.
4. **Open about limits**: the claims ledger and the protocol page. Saying where we are weaker (nearby native sharing) is itself proof.
5. **Live count**, only as honest as the counter is.

Psychology to apply, each tied to a real place:
- **Recognition over recall**: the home shows the other device appearing, not instructions about it.
- **Peak-end**: the moment a file arrives is the peak; the end is "Done", plus a calm "Share ShareTexts" offer on the receiving side (see 4).
- **Social proof without fake people**: real usage moments (a print shop counter, a classroom) shown as scenes with no invented names, quotes or logos.
- **Loss aversion, used gently**: "Nothing to install, nothing to sign out of" speaks to the fear of leaving an account on a borrowed computer.
- **Hick's law**: one primary action per screen. Already a house rule.

## 3. What the video taught us (Field Notes by Brycent, "I Studied Three $1B Startups", youtu.be/sTcizRL5-8c)

Transcript read in full. Its three models:
- **Cursor, local virality:** become unavoidable inside one tight group that talks to itself, then spend on the product, not on marketing. Five thousand views from the right people beat ten million from anyone.
- **Lovable, democratize and let the output be the ad:** build for people who feel shut out by complex tools; the product's result is visible, so every user shows it off and answers "where did you make this?".
- **Higgsfield, content machine:** many creator posts, measured by attributable signups, with money only behind proven winners. Risky until people keep coming back.

What this means for ShareTexts:
1. **We are a Lovable-shaped product.** Our users are ordinary people (parents, older people, students, shop staff), not experts. Simplicity is the strategy, not a compromise.
2. **Pick local virality pockets** and become the default inside each: (a) print shops and cyber cafés, where customers send files from their phones to the shop PC; (b) school and college computer labs; (c) offices with shared PCs; (d) families with mixed iPhone/Android/Windows. Each pocket talks to itself.
3. **Make the result carry the name.** When something arrives, the receiver should see where it came from. Recommendation: a quiet "Sent with ShareTexts" on the receiving side of rooms and on Space pages someone opens from a link (not inside the sender's view). This is a product change for the room/landing owners; flagged, not shipped here.
4. **No content machine yet.** First prove people come back (returning-device rate). Only then pay creators, and only with tracked links.
5. **Ask the hypothesis question first:** "Who feels ShareTexts was made for them?" Test each pocket with one founder-led week before scaling it.

## 4. In-product growth loops (shipped and next)

- **Shipped ([PR #117](https://github.com/0xalyt/ShareTexts/pull/117), merged):** "Share ShareTexts" in Settings; QR and link joins counted once each, so we can see which pairing method spreads.
- **Next, small:** tag the shared product URL by source (`?via=settings`) only once the stats allowlist can take it; today it cannot, so no change.
- **Next, owned by others:** the receiver's "Sent with ShareTexts" line; batch accept and one-archive save (AlterSend session); a "Works on" device/browser strip on the landing (landing session).

## 5. Ad engineering playbook (nothing paid is launched)

**Rule:** no paid spend until the returning-device rate is known and one pocket works by hand.

**Hooks (first 2 seconds), each true:**
1. "Your iPhone and your office PC have never talked. Watch." (two screens, one tap)
2. "Printing from your phone at a shop? Don't log in to WhatsApp on their computer."
3. "Send a link from your phone to your laptop in 5 seconds. No app."
4. "Android to Mac. No cable, no app, no account."
5. "The teacher's laptop, 30 students, one code."

**Script shape (15–20 s):** problem on a real screen (2 s) → open sharetexts.online on both (4 s) → device appears, tap (3 s) → file or text lands (3 s) → end card "sharetexts.online — no app, no account" (3 s). Real UI only, no Apple artwork, no faked speeds.

**Channels, in order:** founder posts on X and LinkedIn showing one real use a week → honest answers in Reddit threads that ask "how do I get a file from my phone to a PC I don't own" (disclose that it's yours) → short vertical clips (Reels/Shorts) built from the hooks → print-shop counter card with a QR → Product Hunt and Hacker News only after the batch-save gap closes. Paid creator posts come later, with tracked links, money only behind clips that bring returning devices.

**Measure:** joins by method (link vs QR), returning devices at 7 days, sends per room. Never views alone.

## 6. The podcast (studied last): Raj Shamani FO589 with Sachin Puri (Newfold Digital: Bluehost, HostGator)

Spotify gives no transcript, but the same episode is on Raj Shamani's YouTube channel (youtu.be/8ol3j7o1U7o). I read its full transcript. What applies:
- **"When a customer comes to your website, they should know they have come to the right place."** Garv's "right place in one look". The first screen must show the other device appearing, not explain it (landing and home-flow sessions own the screen; this line goes to them).
- **"If 50% open the site, do nothing and leave, you have a problem."** Our first metric is visitors who make a first send, not page views. Measuring it per visit needs a new stats event; noted, not shipped.
- **"More than half of page views are already bots and agents, heading to 80%+."** Guides and FAQ must state one plain true fact per sentence so assistants can quote them, and the site must look legit and safe to an agent (HTTPS, CSP, honest claims). Applied to the opening sentences of the Quick Share and WhatsApp comparison FAQs, with matching visible and structured answers.
- **"Tell your story in your world, because if you won't, nobody else will."** Founder-led posts and honest comparison guides; no fake reviews.
- **"Nothing loses trust faster than a bot with no way to reach a human."** Keep a plain way to reach a person; no chat bot on the site.
- **"It starts with the name, before the visit."** Keep "ShareTexts" and teach "send anything" in the first line.
- Not applicable: hosting, AI tools for small businesses, the jobs discussion.

## 7. What I recommend Garv does next, in order
1. Pick the first pocket: print shops near you. Ten shops, one week, a QR card at the counter.
2. Let the AlterSend session land batch accept and one-archive save before any launch post.
3. Approve the receiver's "Sent with ShareTexts" line for the room/landing owners.
4. Decide whether linked devices may be called "end-to-end encrypted" now that the server-blind scan passes (rooms stay "encrypted in transit").

## Competitor growth and mistakes: what ShareTexts copies and avoids

These are observed distribution choices and failure modes, not proof of what caused growth. The ShareTexts actions below are recommendations, not shipped features.

| Product | What the evidence shows | What ShareTexts copies or avoids |
|---|---|---|
| Snapdrop → PairDrop | The [original Snapdrop repository](https://github.com/SnapDrop/snapdrop) announced the LimeWire acquisition. [Users objected in the project tracker](https://github.com/SnapDrop/snapdrop/issues/651) that the hosted flow changed without making the cloud path clear. [PairDrop is a fork](https://github.com/schlagmichdoch/PairDrop), not a rename or successor company; it offers code and QR pairing. [Snapdrop later announced that direct transfers were back](https://snapdrop.net/blog/snapdrop-direct-transfer-back/), with a separate LimeWire cloud-link option. | In Send and Receive, keep the live room distinct from Temporary Spaces and label any change in transfer or storage mode before a file leaves the device. In the [PairDrop guide](../../public/guides/compare-pairdrop.html), compare actual flows rather than treating the backlash as proof that today's Snapdrop is unsafe. |
| LocalSend | [LocalSend](https://localsend.org/) distributes a free, open-source app across platforms and leads with local, offline transfer without cloud storage; it also ships through [F-Droid](https://f-droid.org/packages/org.localsend.localsend_app/). That is a different proposition from a browser-only handoff. | In the [LocalSend guide](../../public/guides/compare-localsend.html), recommend it for an offline local transfer when both ends can install it. Show ShareTexts' alternative with one phone-to-computer example, including the internet and open-tab requirements. |
| WeTransfer | WeTransfer [sells full-screen advertising](https://wetransfer.com/explore/advertising). In July 2025, updated content-license language [drew criticism](https://www.bbc.com/news/articles/cp8mp79gyz1o). WeTransfer [revised the terms](https://wetransfer.com/blog/story/wetransfer-terms-of-service-changes-july-2025), removed the machine-learning reference, and said it did not use AI to process customer content. The backlash is not evidence that files were used for training. | Keep the room's receiving and download actions free of ad takeovers. On the cloud comparison and privacy pages, explain live-room relay and Space retention separately and keep the labels consistent with the policy. |
| AirDrop | Apple first limited the “Everyone” setting to ten minutes on [iPhones bought in mainland China](https://techcrunch.com/2022/11/09/apple-limits-airdrop-everyone-option-to-10-minutes-in-china/) and [later rolled the limit out globally](https://techcrunch.com/2022/12/07/apple-changes-airdrop-security-for-all-with-ios-16-2-after-backlash-over-restrictions-in-china/). Separately, [NBC reported unsolicited transfers on the New York subway](https://www.nbcnews.com/health/sexual-health/sexual-harassment-goes-high-tech-iphone-s-airdrop-n932326) and [CNN reported an incident on a Southwest flight](https://www.cnn.com/travel/article/southwest-airlines-nude-airdrop). Those reports illustrate the risk of open discovery; they do not establish why Apple launched the change in China first. | In Nearby, make discoverability opt-in, visibly time-limited, and easy to stop. For incoming files, show who is sending and what they are offering before any preview or download. Keep this competitor name in internal research, not ShareTexts product copy. |
| Quick Share | [Google and Samsung combined Nearby Share and Quick Share under one name in 2024](https://blog.google/products-and-platforms/platforms/android/ces-2024-android-updates/). In November 2025 [Google announced two-way sharing with iPhones, starting with the Pixel 10 family](https://blog.google/products-and-platforms/platforms/android/quick-share-airdrop/). That is a launch scope, not a current list of supported devices. | Keep the [Quick Share guide](../../public/guides/compare-quick-share.html) date-scoped and recommend built-in sharing for supported nearby pairs. Keep browser-to-browser sharing separate from the optional desktop-helper receive path described above. |
| WhatsApp | [WhatsApp raised its file limit from 100 MB to 2 GB in 2022](https://blog.whatsapp.com/reactions-2gb-file-sharing-512-groups). Its [help center](https://faq.whatsapp.com/453914586839706/?cms_platform=android) separates the document path, which supports up to 2 GB, from standard and HD media sharing, and warns that shared media is usually compressed. | In the [WhatsApp guide](../../public/guides/compare-whatsapp.html), distinguish document and gallery sending rather than saying it always reduces quality. In ShareTexts' composer and received-file row, show the filename and size; prove byte preservation with a verified download rather than a blanket quality claim. |
| Send Anywhere | The [help center](https://support.send-anywhere.com/hc/en-us/articles/115005113874-What-is-6-digit-Key-Transfer) describes a one-use six-digit key valid for ten minutes. When [Rakuten announced it had agreed to acquire Estmob in 2021](https://global.rakuten.com/corp/news/press/2021/1025_01.html), it reported more than 43 million Send Anywhere users worldwide; that's a company-reported figure at the time, not an active-user figure or evidence that the key caused growth. | In the Send code and Receive entry screens, make it obvious which device reads the code, which enters it, and what to do if it expires. Do not borrow Send Anywhere's expiry or claim ShareTexts codes behave the same way. |
| AlterSend | [AlterSend's site](https://altersend.com/) positions installed apps alongside a link for a recipient; its [video-editor use case](https://altersend.com/use-cases/video-editors) gives the pitch a specific job. Its [browser receive code](https://github.com/denislupookov/altersend/blob/main/apps/web/src/useReceiveViewModel.ts) exposes a single `downloadAll` action over all current offers. That code proves the action, not the archive format or every platform's behavior. | Use a specific job for ShareTexts' proof, such as passing a print file from phone to computer. For the room's receive card, target one clearly labeled batch decision and one save action, with individual file actions still available; do not advertise a batch archive until it ships and is verified. |
| Firefox Send | [Mozilla said](https://blog.mozilla.org/en/uncategorized/update-on-firefox-send-and-firefox-notes/) Firefox Send grew out of Test Pilot and had a loyal audience. It went offline after people abused it to distribute malware and conduct spear phishing. Mozilla weighed cost and product focus and chose not to relaunch in 2020. | Treat misuse of shareable links as a documented product risk. Before promoting Temporary Spaces links broadly, make expiry and a clear abuse-reporting route visible in the receiving flow. This is a risk and response recommendation, not a claim about ShareTexts' security. |

## Sources for this part
- AlterSend study (shared by the Bot): batch consent, receive-only browser side, resume limits.
- youtu.be/sTcizRL5-8c: transcript read via youtubetotranscript.com (YouTube's own transcript was blocked here).
- Spotify episode 4BP5p7B1OHEK25qxSN0a1Y: no transcript on Spotify; read the full transcript of the same episode's YouTube upload, youtu.be/8ol3j7o1U7o, via youtubetotranscript.com.
- MDN Web Share: the Settings share button's cancel handling.
