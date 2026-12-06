# ShareTexts: positioning, proof and ad engineering (second brief)

Follows `business-and-growth.md`. Sources are listed at the end with what each gave.

## 1. Who we are up against, and where we honestly win

| Product | What it does well | Where ShareTexts wins | What we must not say |
|---|---|---|---|
| Apple's built-in sharing | Instant between nearby Apple devices, built in | Any browser on any device; devices that are not nearby; text and links as first-class; groups through Spaces | Any claim that ShareTexts joins or talks to it. It is reached only through the phone's share sheet |
| Quick Share / Tap to Share | Built into new Android phones, Chromebooks, some Windows PCs; nearby only | Mac, Linux, older phones, borrowed and work computers; distance; no setup | Same: no compatibility claim. Our guide compares, it does not connect |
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

## Sources for this part
- AlterSend study (shared by the Bot): batch consent, receive-only browser side, resume limits.
- youtu.be/sTcizRL5-8c: transcript read via youtubetotranscript.com (YouTube's own transcript was blocked here).
- Spotify episode 4BP5p7B1OHEK25qxSN0a1Y: no transcript on Spotify; read the full transcript of the same episode's YouTube upload, youtu.be/8ol3j7o1U7o, via youtubetotranscript.com.
- MDN Web Share: the Settings share button's cancel handling.
