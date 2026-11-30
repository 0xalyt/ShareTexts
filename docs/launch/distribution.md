# ShareTexts launch checklist

Lead with one real task: **Send a file from your phone to your computer, in your browser. No app or account.** Link to [ShareTexts](https://sharetexts.online/) for a live try or to the [phone-to-computer guide](https://sharetexts.online/guides/how-to-transfer-files-from-phone-to-computer.html) when the reader needs steps. Use the existing ShareTexts icon and social card. Mention that live transfers need both devices online; don’t promise a particular file size or search rank.

## Start with people who already need this

1. Ask people you know who regularly move files between a phone and a computer to try it with a real file. Write each note yourself. Ask them to try one transfer and tell you where it was confusing; don't ask for votes or reviews.
2. Use their words to improve the guide and launch copy. Log the browser, device pair, and stage where a transfer failed, not the file, link, or room code. Fix repeat problems before broadening outreach.

## Free launch channels

| Channel | What to do |
| --- | --- |
| [Product Hunt](https://www.producthunt.com/posts/new) | Post as the maker. Use the supplied icon, the launch film or a genuine product screenshot, and a short example transfer. Answer questions yourself; skip paid promotion. |
| [Show HN](https://news.ycombinator.com/showhn.html) | Submit the playable site under a “Show HN: ShareTexts – send files between devices in your browser” title. Explain what you built, how pairing works, and when the relay is used. Make it easy to try without an account. |
| [r/SideProject](https://www.reddit.com/r/SideProject/) and [r/webapps](https://www.reddit.com/r/webapps/) | Check the current rules before posting. Start with the device-sharing problem, disclose you made the tool, and ask for feedback on a specific workflow. Skip any community or thread that prohibits self-promotion. |
| [AlternativeTo](https://alternativeto.net/) | Search for ShareTexts first; add it if absent. List it as a browser-based alternative to PairDrop, Snapdrop, or Send Anywhere where the use cases match. Describe supported platforms, browser requirements, and the live-room versus storage trade-off without unsupported comparisons. |

## Search submission

Do this after the website deploys. It requires the domain owner's accounts, not a paid plan.

1. In [Google Search Console](https://search.google.com/search-console/), add a Domain property for `sharetexts.online` and prove ownership with the DNS TXT record Google provides. Under **Sitemaps**, submit `https://sharetexts.online/sitemap.xml`. Inspect the homepage and primary guide URLs, then request indexing where Google offers it.
2. In [Bing Webmaster Tools](https://www.bing.com/webmasters/), import the verified Search Console property or add and verify the site directly. Submit the same sitemap if it hasn't been imported. Use **URL Inspection** to check the homepage and key guides.
3. After discovery, use search impressions and clicks for questions about phone-to-computer and cross-platform transfers to see which guides are useful. Check sitemap errors and canonical mismatches. Indexing, ranking, and inclusion in AI answers are not guaranteed. Leave session links out of submissions.

## What informed this

- [Alex Vacca’s first-customer notes](https://x.com/itsalexvacca/status/2125696384003371454): find people with a recurring problem, start with your network, write messages by hand, and use one clear ask. Paid outreach, sales qualification, and early charging don’t fit this free consumer tool.
- [George Nuri Janian’s edge-case pass](https://x.com/nurijanian/status/2074047145859228099): check contexts of use, failure, privacy, and accessibility explicitly. Here that means giving readers the no-install steps, explaining the separate storage modes, and checking public pages and session URLs separately.
