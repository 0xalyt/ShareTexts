# ShareTexts: business, positioning, brand and distribution

Written 2026-11-30, updated 2026-12-06 after the hardening and zero-knowledge work landed. Sources are linked inline. No usage numbers are quoted because none are public yet; where a number matters, the plan says how to measure it.

See [Positioning, proof and ad engineering](positioning-proof-and-ads.md) for the second brief’s competitor comparisons, on-site proof, and distribution scripts.

## 1. What ShareTexts is for

- **Product:** a browser page that moves text, links, photos, videos and files between any two devices. No app, no account.
- **Job:** "I have it here, I need it there, now." Garv's own words: *What do I want to send? Where do I want to send it? Done.*
- **Who has the problem worst:** people whose devices come from different companies (iPhone + Windows PC, Android + Mac, any phone + a work or borrowed computer), people at a shared computer (print shops, cyber cafés, libraries, school labs, offices), and small groups that need to pass things around for a few days.

## 2. What Apple’s built-in sharing and Quick Share now do

| | Apple's built-in sharing | Quick Share (Google/Samsung) | LocalSend | PairDrop | ShareTexts |
|---|---|---|---|---|---|
| Install needed | Built in (Apple only) | Built in (Android, Chromebook); app on Windows | App on every device | None (browser) | None (browser) |
| Works across Apple/Android | Can receive from supported Android phones | Introduced Nov 2025; now on Pixel 8a+ and certain Samsung, Oppo, OnePlus, Vivo, Xiaomi, Honor, Transsion and Motorola phones | Yes | Yes | Yes |
| Mac / Linux / any PC | Mac only | Windows app only | Yes, with app | Yes | Yes |
| Devices far apart | No | No | No (same network) | Yes, with pairing | Yes |
| Text and links as first-class | Weak | Weak | Yes | Yes | Yes |
| Groups / keep for later | No | No | No | No | Temporary Spaces, up to 7 days |
| Strangers need setup | "Everyone for 10 minutes" toggle, accept prompt | Receive mode + accept | Same network | Same network or code | Code, QR or link |

Sources: [Google’s Nov 20, 2025 Quick Share announcement](https://blog.google/products-and-platforms/platforms/android/quick-share-airdrop/), [Android supported devices](https://www.android.com/quick-share/with-iphone/), [Pixel help](https://support.google.com/pixelphone/answer/9286773), [MacRumors on the 10-minute limit](https://www.macrumors.com/2022/12/07/airdrop-everyone-limit-ios-16-2/), [iOS 26.2 temporary sharing code discussion](https://forums.macrumors.com/threads/ios-26-2-adds-temporary-airdrop-access-with-shareable-codes.2471348/), [Big Iron: LocalSend vs PairDrop](https://www.bigiron.cc/guides/localsend-vs-pairdrop-replacing-airdrop-in-a-mixed-household), [Snapdrop sold to LimeWire, users move to PairDrop](https://github.com/SnapDrop/snapdrop/issues/651).

**What this means.** Supported devices already have a good nearby option. ShareTexts can win where built-in sharing does not fit:

1. **Any device that has a browser**, including the Windows/Linux PC, the Chromebook, the old phone, the work laptop where you can't install anything, and the shop computer.
2. **Not in the same room.** Built-in sharing needs the devices nearby. ShareTexts works over the internet.
3. **Text first.** People also move links, one-time codes, addresses and paragraphs. Tools already target [sending text from a phone to a computer without an app](https://clipboard.shuttlelab.org/tools/phone-to-computer/). Treat the size of that audience as a hypothesis to test.
4. **More than two people, and later.** A Temporary Space lets a group leave notes and links for up to seven days, even when people are not online together.

**Where ShareTexts stands on privacy, said plainly.** LocalSend, PairDrop, Wormhole and the built-in tools all advertise "end-to-end encrypted". Since 6 Dec 2026, ShareTexts' linked devices are proven server-blind: a scan of everything the server stores finds only ciphertext (`npm run verify:zk`, `docs/claims.md` P1, Circle scope only). Rooms are still encrypted in transit only, and relayed room traffic uses a key the server can derive. Copy still may not say "end-to-end" until Garv approves it for linked devices. So the remaining gap is rooms, plus permission to say what is already true for linked devices.

## 3. Positioning

- **Category we claim:** the share button that works on every device. Not "file transfer", not "chat".
- **One line (use everywhere):** *Send anything to your other device. No app. No account.* (matches the hero and its "No app. No account." line on main; keep it stable for a year so it sticks.)
- **Reason to believe, in order:** opens on anything with a browser; the other device shows up or you type six digits; text, links and files land as things you can use, not as chat bubbles.
- **Against built-in sharing:** never attack it. "Use it when both phones support it. Use ShareTexts for everything else." Honesty is the brand, and it is what wins comparison searches.
- **Not WhatsApp for the web.** People say this because the room looks like a thread. The room session is changing the surface; the words should help too: say *send* and *device*, avoid *chat*, *message*, *conversation*.

## 4. Brand

- **Name:** keep ShareTexts. Domain, existing links and search history are worth more than a rename. The tagline carries "anything" so the name does not have to.
- **Distinctive assets to repeat until people recognise them without the logo:** the six-digit code, the "device shows up" moment, the restrained orange, Allo with its own symbols. Use the same four in the film, the OG image, social posts and the product. Consistency beats novelty for memory.
- **Voice:** short, plain, like a person explaining it to a friend ([the kind Garv pointed to](https://x.com/karthikponna19/status/2125206045354246372): "step away from the terminal"). One idea per sentence. No "seamless", "blazing", "revolutionary", "in seconds".
- **Trust is part of the brand.** Snapdrop lost its users overnight when it was sold and started uploading files to a cloud ([issue #651](https://github.com/SnapDrop/snapdrop/issues/651)). Make "what happens to my stuff" one click away everywhere, keep the privacy page honest, and publish the changelog.

## 5. Business model

Garv's rule stands: ShareTexts is free for everyone, and the team adds no paid services. So:

1. **Now: free, no ads, no tracking.** Ads would break the trust story above. The real constraint is the Cloudflare free plan's daily Durable Object allowance (`sharetexts.md`): when it runs out, the app stops for everyone until 00:00 UTC. Usage growth is therefore a reliability risk before it is a revenue question. HANDOVER.md also lists daily usage caps (rooms, Spaces, bytes per day) as open design work; the cost decision and that design should happen together.
2. **Cost decision for Garv (not taken):** Cloudflare's Workers Paid plan raises those limits. Decide before any launch push, because a launch day that hits the cap is the worst first impression possible.
3. **Free ways to cover costs later:** a "Support ShareTexts" link (GitHub Sponsors is free to set up), and a short "Who made this" note on About. Optional, never nagging.
4. **If revenue is ever wanted, the paid problem is organisations, not people.** "A clever product gets attention. A product that solves an expensive problem gets a budget." The expensive problem: staff and customers moving work files through personal WhatsApp and email on shared computers. A future paid tier would be a managed "drop point" for a shop, school or office (fixed QR at the counter, files go to that screen only, auto-cleared). Validate by talking to 10 such places before building anything.

## 6. Distribution: the first 100, then the first 10,000

Based on the [YC first-100-customers notes](https://x.com/itsalexvacca/status/2125696384003371454) adapted for a free consumer tool, and [Abidur's point](https://x.com/Abidur_C/status/2124984758468067518) that strong products come from conviction and talking to real users, not endless tests.

**Built-in loop (the product is the marketing).** Every transfer to a device that has never used ShareTexts shows the product to a new person. That moment should: finish cleanly, say what ShareTexts is in one line, and make it easy to use it themselves next time (Install, or "Share ShareTexts"). The install nudge already waits until two items have arrived, which is right.

**First 100 users, by hand (Garv, personally):**

1. **Your own network first.** Send it to 30 people you know who own mixed devices, and watch three of them use it. Fix what they trip on.
2. **Find the burning problem, not the passing annoyance.** Hypothesis to test: *print shops and cyber cafés ask customers to WhatsApp files to the shop's number, and both sides dislike it.* Walk into five near you, show the QR, ask if they would put it at the counter. Same test with two teachers (school Chromebooks + student phones) and one office IT person.
3. **Answer the question where it is already asked.** Reddit threads like "send files iPhone to Windows without app", "PairDrop alternative", "share text phone to PC" (r/iphone, r/Windows11, r/androidapps, r/techsupport, r/chromeos). Reply only where it truly fits, say you made it, and give the honest trade-off. Ten good replies beat 100 drops; Reddit bans the rest.
4. **Snapdrop refugees.** People still search for Snapdrop. The PairDrop comparison guide should be the honest answer they find.

**Launch moments (after the 100 have stopped finding problems):**

- **Show HN:** a technical post, not an ad. "How a browser page moves a 2 GB file between a phone and a PC": direct WebRTC first, relay fallback, OPFS for big files, what the server can and cannot see. Hacker News rewards that honesty.
- **Product Hunt:** with the hero film and real screens. Pick a Tuesday–Thursday; reply to every comment that day.
- **X, build in public:** one short screen recording per week of one real moment (the device appearing, a photo landing). No threads of claims.
- **Search:** comparison and how-to guides already exist; add Quick Share (done in this PR). The speed/SEO session owns the technical side.

**What not to do:** buy followers or reviews, post fake testimonials or ratings, use Apple artwork or branding in the product, spam communities.

## 7. Measuring it (honestly)

- **North star:** devices that complete at least one transfer in a week. `activation` and `transfer_completed` already exist.
- **Retention:** `second_session` (a browser comes back). This is the number that says whether the "first name that comes to mind" goal is working.
- **Missing: where people came from.** Today there is no referrer or campaign signal. Proposal for Garv (needs a Worker change, so Garv deploys it): accept an optional `ref` value from a small fixed list (`hn`, `ph`, `reddit`, `x`, `qr-counter`, `friend`) on `page_view`, store only the counter, never the URL or referrer. Until then, use per-channel links and count arrivals by hand.
- **Fixed in this PR:** a short link used to count twice as a link join; QR joins now count as QR, so the method split is usable.

## 8. Edge-case pass for the core flow

Following [nurijanian's eight-category pass](https://x.com/nurijanian/status/2074047145859228099), these are the cases each owning session should check against its spec. Listed, not solved here.

| Category | Cases for "open, see device, send" |
|---|---|
| User types | Child, elderly, low-vision, screen reader, one-handed, non-English, someone in a hurry |
| Contexts | Shop counter, classroom of 30, office with guest Wi-Fi, two networks, roaming data, offline after load |
| Inputs / failures | 0-byte file, 4 GB video, 200 photos, HEIC, filename in Hindi, link with tracking params, OTP text, Worker daily limit reached |
| User error | Wrong device tapped, wrong code, closes the tab mid-send, sends the private photo, leaves a Space open |
| Feature interactions | Room + Space open together, My devices + Nearby both show the same device, share sheet entry while a room is open |
| Load | Launch-day spike against the free-plan DO allowance |
| Security / privacy | Stranger guesses a code, shoulder-surfed QR, shop PC keeps downloads, relayed content readable by server |
| Accessibility | Keyboard-only pairing, reduced motion, 200% zoom, colour-blind state colours |

## 9. Suggestions for Garv, in order

1. **Check the existing Cloudflare quota before any public launch.** If the free plan cannot handle the expected peak, stagger outreach instead of adding a paid service.
2. **Decide whether copy may say "end-to-end encrypted" for linked devices** (proven by `npm run verify:zk`), and keep rooms worded as "encrypted in transit" until rooms get the same key design.
3. **Get the first 100 users by hand** with the list in section 6, starting with five print shops or cyber cafés.
4. **Approve the `ref` counter** in section 7 so the launch can be measured.
5. **Keep the one line for a year:** "Send anything to your other device. No app. No account."
6. **Hold the Show HN / Product Hunt launch** until ten outside users have used it without help. The room picker and the hardening sweep are already on main; do not redo them for launch.
