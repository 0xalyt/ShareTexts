# Performance and discovery sources

## Reconciled PR #113

- `scripts/gen-search-pages.mjs` generates the no-account guide using the existing guide template. Its room and storage wording follows `PROTOCOL.md`. The homepage fallback, guides index, existing Quick Share comparison, sitemap, and `llms.txt` link to the same canonical URL.
- [Google’s Quick Share for Windows setup](https://support.google.com/android/answer/13801258) supports the Windows app requirement in `public/guides/compare-quick-share.html`. The draft comparison was removed in favor of this existing route.
- `public/guides/_template.css` colors and underlines prose links in both themes. `scripts/verify-seo.mjs` measures those links against the rendered background and checks canonical discovery and main’s private-route crawl blocks.
- [Emil’s layout-shift skill](https://github.com/emilkowalski/skills/tree/main/skills/fix-layout-shift) recorded cold mobile and desktop loads on current main and the reconciled branch. Reading uses an optional Allo swap without changing the homepage’s font path, and Docs and Changelog keep readable HTML while the route chunk loads.
- The reference notes below record earlier research and experiments. They are not a list of changes still carried by #113; main owns the existing cold-path work, metadata, storage copy, and device guides. No search submissions or edits to DNS were made.

## Skills

- [Anthropic frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) — used the existing Allo hierarchy and task-first wording in the phone-to-computer guide and 404; no restyle.
- [emil-design-eng](https://github.com/emilkowalski/skills/tree/main/skills/emil-design-eng) — treated avoided waiting as polish: checked the guide’s first screen and kept the Space forms off the initial UI path.
- [animate](https://github.com/emilkowalski/skills/tree/main/skills/animate) — applied the “should it animate?” test; no motion needed for instructions or error recovery.
- [review-animations](https://github.com/emilkowalski/skills/tree/main/skills/review-animations) — used its still-state criterion on the guide; all steps are readable without animation. No room or landing motion review in this pass.
- [gestures](https://github.com/emilkowalski/skills/tree/main/skills/gestures) — did not add gestures: the guide and 404 rely on ordinary links usable by touch and keyboard.
- [learn-taste](https://github.com/emilkowalski/skills/tree/main/skills/learn-taste) — used the existing decisions on Allo and restrained orange as constraints; no new house rules or broad visual edits.
- [Impeccable](https://github.com/pbakaus/impeccable) — used its Read mode for a narrow guide review: inspected the 390px render and ran the markup detector on public guides. The repeated intro was the practical reading issue; kept the numbered hierarchy and used the intro for network requirements. This was not a full independent two-reviewer critique.
- [before-skills](https://github.com/alexszczurek/before-skills) — reviewed and installed the ASO prompt locally; its search-versus-conversion distinction informed simple metadata while its App Store keyword fields do not apply to a browser app.
- [Linejig](https://github.com/37degree-studio/linejig) — reviewed and loaded the open-source prompt; did not ship a Three.js scene or use paid gallery figures. Recovery links are more useful than a 3D illustration on this 404.
- [i-have-adhd](https://github.com/ayghri/i-have-adhd) — reviewed and installed the prompt locally; put the next action first and kept the guide’s steps numbered.
- [Ibelick’s photographing-software](https://github.com/ibelick/skills/tree/main/skills/photographing-software) — reviewed and loaded locally; no new staged device render for text guides, and kept the real brand image in social metadata.
- [Humanizer](https://github.com/blader/humanizer) — removed repeat setup instructions and used direct verbs in the FAQ, guide, 404, and search copy.
- Test-driven-development — the SEO check rejected the old crawl rules before the robots edit.
- Systematic-debugging — traced the old Firefox failure to a particular native warning and compared the branch with current main before changing any test.

## Performance, reach, and general design

- [Pontus Abrahamsson](https://x.com/pontusab/status/2125238513478296021) — the attached prompt favors loading on intent, a small cold path, and before/after measurements. Applied to Space forms and the Lighthouse run; did not replace the React/Vite stack.
- [Alex Vacca](https://x.com/itsalexvacca/status/2125696384003371454) — start with people who have the problem, send manual notes, and make one clear ask; applied in the free distribution checklist.
- [George Nuri Janian](https://x.com/nurijanian/status/2074047145859228099) — check context, failures, privacy, and accessibility; applied to FAQ, the separate storage wording, and the indexability verifier.
- [Abidur Chowdhury](https://x.com/Abidur_C/status/2124984758468067518) — use direct experience, user conversations, and testing. Reddit blocked native search and X redirected to login; public results, including [the Pixel-to-Windows question on XDA](https://xdaforums.com/t/transfer-files-wirelessly-from-pixel7-to-windows-10.4607405/), surfaced no-cable and discovery questions. The guide, FAQ, and llms.txt now distinguish internet access from needing the same network. No user interviews were claimed.
- [Checklist Design](https://www.checklist.design/) — checked a concrete landing benefit and FAQ objection handling; applied title, description, canonical, preview image, and page-level indexing checks rather than adding a landing section.
- [Checklist Design: Landing Page](https://www.checklist.design/website/landing-page) — says to name the outcome quickly; applied to homepage metadata. Did not invent social proof or change the two sharing actions.
- [Checklist Design: 404](https://www.checklist.design/website/404) — kept the brand mark and clear error heading, explained how to recover, and linked directly to sharing and guides.
- [Linear design video](https://youtu.be/icRjQePEa_A) — metadata and chapter list opened; transcript was not available from the fetched page or caption endpoint. No specific implementation attributed to it.
- [AI Design Guide: Design Systems](https://www.aidesign.guide/design-systems) — reviewed examples as references for consistency; retained ShareTexts’ own Allo and guide shell instead of importing another system.
- [Emil Kowalski: interaction details](https://x.com/emilkowalski/status/2126363152254443942) — post and thumbnail opened, but the video did not render in the text reader; no interaction change attributed to it.
- [Riley Brown: v2video](https://x.com/rileybrown/status/2126431351914233943) — versioned agent video editing; belongs to the film work, not discovery or initial load.
- [Karthik Ponna](https://x.com/karthikponna19/status/2125206045354246372) — describes the practical job before the technology; used that pattern in the homepage description and the phone-to-computer answer.
- [Abraham John: Fable 5.2](https://x.com/Abmankendrick/status/2125881099066736793) — model endorsement and demos, not an SEO/performance technique; no product change tied to it.
- [Fable 5.2 UI/UX resources and prompts](https://fable-5-2-uiux-serein-az.vercel.app/#prompts) — used the narrow critique and 390px check; no redesign, model change, or runtime component import.
- [Ibelick’s announcement](https://x.com/Ibelick/status/2125503167941214657) — identified the product-photography skill and its device-frame dependency; no new film or artwork shipped here.
- Brief: “hyper-generalist product designer” — connected the search result, readable guide, and free launch checklist around the same task.
- Brief: “solves an expensive problem” — named the practical friction (getting a file to another device without a cable or install); avoided claiming business savings.

## Other design references from the brief

- [Emil Kowalski interaction reference](https://x.com/emilkowalski/status/2124828365823615017) — post opened via the reader; no new animated interaction in this scope.
- [Elia Kuratli](https://x.com/eliakuratli/status/2124850779639181567) — keep the result specific to the product; applied by preserving the guide shell and explaining actual pairing.
- [Tobi Adonadon](https://x.com/tobiadonadon_/status/2124632816701051271) — anti-template UI reference; no visual system replacement.
- [Nick Pyl](https://x.com/nickpyl/status/2124837342284235239) — interaction and motion reference; did not add effects to reading pages.
- [Kinetik Folder](https://kinetikui.singhgourav.site/docs/components/folder) — file interaction reference, not needed to explain a transfer.
- [Bencho](https://bencho.dev) — React interaction gallery; none needed by the static guides or 404.
- [Magic UI Animated Beam](https://magicui.design/docs/components/animated-beam) — illustrative connection motion; no runtime added.
- [Magic UI Animated Gradient Text](https://magicui.design/docs/components/animated-gradient-text) — decorative text motion; not used on readable guide titles.
- [Magic UI Animated Circular Progress Bar](https://magicui.design/docs/components/animated-circular-progress-bar) — appropriate to live progress, not static instructions.
- [Magic UI Animated Grid Pattern](http://magicui.design/docs/components/animated-grid-pattern) — decorative backdrop; not used.
- [Magic UI Animated Shiny Text](https://magicui.design/docs/components/animated-shiny-text) — decorative emphasis; not used.
- [Magic UI Avatar Circles](https://magicui.design/docs/components/avatar-circles) — no verified avatars to display and no new social proof.
- [Magic UI Border Beam](https://magicui.design/docs/components/border-beam) — animated border; not useful for static recovery links.
- [Magic UI Dither Field](https://magicui.design/docs/components/dither-field) — returned HTTP 404.
- [Magic UI Dia Text Reveal](https://magicui.design/docs/components/dia-text-reveal) — keep instructions immediately visible instead.
- [Magic UI File Tree](https://magicui.design/docs/components/file-tree) — tree navigation does not fit a linear transfer guide.
- [Magic UI Globe](https://magicui.design/docs/components/globe) — a globe does not help readers connect the two devices.
- [Magic UI Safari](https://magicui.design/docs/components/safari) — browser frame was not needed; the instructions apply across browsers.
- [Magic UI Shine Border](https://magicui.design/docs/components/shine-border) — no decorative border needed.
- [BoardUI Skeleton](https://www.boardui.com/components/skeleton) — static HTML has no loading placeholder to style.
- [React Bits](https://reactbits.dev/get-started/index) — component reference; no additional runtime UI in this pass.
- [Aceternity components](https://ui.aceternity.com/components) — the URL responded, but exposed no readable component list in the fetch; specific blocks below opened separately.
- [Uiland Explore](https://uiland.design/explore) — discovery reference, not a reason to change reading navigation.
- [Transitions.dev](https://transitions.dev/library) — motion examples; the guide and fallback need no new transitions.
- [Watermelon UI](https://ui.watermelon.sh/home) — layout/component reference; no new app UI patterns in this pass.
- [Inspora](https://www.inspora.design/) — visual inspiration; kept the incumbent brand.
- [Aceternity Feature Grid](https://ui.aceternity.com/blocks/feature-sections/feature-grid-with-minimal-illustrations) — landing feature layout, outside this pass.
- [Aceternity Bento Skeletons](https://ui.aceternity.com/blocks/feature-sections/feature-section-bento-skeletons) — not a fit for static ordered instructions.
- [Aceternity Images Badge](https://ui.aceternity.com/components/images-badge) — no new badge warranted.
- [Aceternity Folder With Files](https://ui.aceternity.com/blocks/illustrations/folder-with-files) — illustrates files, but would not clarify pairing better than the steps.
- [Aceternity Sticky Banner](https://ui.aceternity.com/components/sticky-banner) — no announcement to place over the guide.
- [Aceternity CTA With Images](https://ui.aceternity.com/blocks/cta-sections/simple-cta-with-images) — no invented ratings or avatars.
- [Aceternity Grid Footer](https://ui.aceternity.com/blocks/footers/huge-footer-with-grid) — kept existing guide and legal links; no landing footer restructure.
- [Uiland Signal: Delete](https://uiland.design/screens/signal/screens/01f56c49-8e48-4769-af41-50ff75b29733/flows/deleting-selected-messages?flow=deleting%20selected%20messages) — room interaction, outside this scope.
- [Uiland Signal: Reply](https://uiland.design/screens/signal/screens/01f56c49-8e48-4769-af41-50ff75b29733/flows/replying-to-a-message?flow=replying%20to%20a%20message) — room interaction, outside this scope.
- [Uiland Signal: Send](https://uiland.design/screens/signal/screens/01f56c49-8e48-4769-af41-50ff75b29733/flows/sending-message-to-a-user?flow=sending%20message%20to%20a%20user) — room interaction, outside this scope.
- [Uiland Signal: Details](https://uiland.design/screens/signal/screens/01f56c49-8e48-4769-af41-50ff75b29733/flows/viewing-message-details?flow=viewing%20message%20details) — room interaction, outside this scope.
- [Watermelon Inline Disclosure Menu](https://registry.watermelon.sh/r/inline-disclosure-menu.json) — inspected registry response; ordinary static links suffice.
- [Watermelon Gooey Menu](https://registry.watermelon.sh/r/gooey-menu.json) — inspected registry response; no animated menu added.
- [Watermelon Feedback Action](https://registry.watermelon.sh/r/feedback-action.json) — inspected registry response; not a fit for SEO pages.
- [Watermelon Show QR](https://registry.watermelon.sh/r/show-qr.json) — inspected registry response; no QR UI change in this pass.
- [Americo room inspiration](https://x.com/americosmjr/status/2124556178327814579) — room design reference, not applied here.
- [Billy hero transitions](https://x.com/billytheboi8/status/2124872926117892348) — film reference, not applied here.
- [Fastlane launch video](https://x.com/UseFastlane/status/2116024172430156062) — film storytelling reference, not applied here.
- [Bitmap Studio motion](https://x.com/bitmapstudio/status/2124906133660094712) — hero film reference, not applied here.
- [Bitmap Studio sound](https://x.com/bitmapstudio/status/2125257448344911958) — launch sound reference, not applied here.
- [Bleap animation](https://x.com/BleapApp/status/2125577218797768948) — transfer animation reference, not applied here.
- [Snapcn](https://snapcn.dev/) — film/prototyping reference, not applied here.
- [Kubai icon reference](https://x.com/Kubai087/status/2125808746047971329) — no additional icons needed for search or the guide.
- Marked connector — intentionally skipped at Garv’s request.

## Second brief

- [AlterSend reel](https://www.instagram.com/reel/DgXYZwfgkY0/) — caption only; the Windows app is positioning context, not evidence of tested behavior.
- [be-delusional post](https://x.com/daniel_mac8/status/2127073307912511722) — the ledger identifies the ambitious-goal prompt; used a measured latency target rather than claiming a 100× speedup.
- [Build Something New](https://aiforui.dev/build-something-new) — the ledger maps Emil’s design workflow; there is no new interaction design in this pass.
- [AwesomePost](https://x.com/okooo5km/status/2128046244132180210) — Mac-only video tool; not used for web performance or search.
- [Layout-shift announcement](https://x.com/emilkowalski/status/2128144147479708045) — located and read the upstream skill to audit cold mobile and desktop loads and interactions.
- [fix-layout-shift skill](https://github.com/emilkowalski/skills/tree/main/skills/fix-layout-shift) — installed locally; used the Layout Instability API, throttled fresh contexts, and a regression check for a delayed landing count.
- [Theory of Mind](https://x.com/Vtrivedy10/status/2128146776066601372) — image-only skill with no installable source identified; not used.
- [PQC timeline](https://x.com/dr_cintas/status/2128360832358641836) — backend/security scope; no cryptography claims added.
- [PQC audit announcement](https://x.com/peteyburn/status/2128379727371276513) — backend/security scope; not run.
- [PQC discussion](https://x.com/TokenGremlin/status/2128365332297285898) — backend/security scope; not used as product evidence.
- [Design details](https://x.com/0lgaKo/status/2128452276918554704) — image reference not examined in detail; no visual redesign here.
- [dmacstack](https://x.com/daniel_mac8/status/2128633365142102406) — planning prompts identified in the ledger; no new workflow dependency.
- [Extract Taste](https://x.com/Ibelick/status/2128766346716500384) — visual teardown belongs to the landing and room work, not the comparison facts.
- [Product vocabulary](https://x.com/chenchengpro/status/2128692083011789077) — ledger points to CLS and feedback checks; no conversion assumptions used.
- [REA-SEO announcement](https://x.com/treg_ai/status/2128807264320696621) — read for crawler and answer-discovery ideas; no third-party visibility result claimed.
- [REA-SEO](https://treg.to/rea-seo) — reviewed the landing page; kept crawler/canonical tests local instead of adding an external data dependency.
- [Tenor](https://x.com/_andresjasso/status/2128315281214980401) — component generator; free tier unverified and no generated components needed.
- [Touch feedback video](https://x.com/EnriTarta/status/2128750323204505999) — video not watched; haptics belong to the room interaction work.
- [Native nearby interoperability](https://x.com/thomasmc/status/2128556800119017893) — not used to test interop; the comparisons say ShareTexts pairs browser tabs rather than using native discovery.
- [Field Notes video](https://youtu.be/sTcizRL5-8c) — title only; transcript blocked and no startup finding used.
- [Behind AirPods reel](https://www.instagram.com/reel/DfXin53xhbM/) — caption only; no Apple visual or pairing-flow changes.
- [Juice](https://x.com/skirano/status/2128907175087022383) — app content unavailable as readable text; no generated landing work.
- [Shift Nudge](https://x.com/ajwaxman/status/2128931467233275938) — skill is email-gated; not installed.
- [Product film article, first link](https://x.com/leomeethewoo/status/2128915227790176319?a=l3fBC70ALOZqlJMrKEQ&s=19) — hero film scope, not applied here.
- [Sachin Puri podcast](https://open.spotify.com/episode/4BP5p7B1OHEK25qxSN0a1Y) — title only; audio not consumed and transcript blocked.
- [AEO course](https://x.com/notdwd/status/2128961952403849361) — read the text mirror; put the buyer-language iPhone-to-Windows question in Docs and repeated the answer in `llms.txt`.
- [OpenAEO skill](https://github.com/wespreadjam/openaeo) — reviewed and installed locally; distinguish a mention, citation, and recommendation. No external-engine baseline or ranking measurement was run.
- [Ambition](https://github.com/sorrycc/skills/tree/master/skills/ambition) — general goal-setting prompt; not installed for the targeted fixes.
- [Aceternity Liquid Glass](https://ui.aceternity.com/components/liquid-glass) — visual component outside this pass; no new library or paid assets.
- [Ponytail](https://github.com/DietrichGebert/ponytail) — read the repo’s vendored skill; reused the existing chunk and probe rather than adding dependencies or new requests.
- [Ten skill ideas](https://x.com/suraj_sharma14/status/2129100962682069391) — list of ideas, not installable skills; used the existing SEO verifier instead.
- [Product film article, repeated link](https://x.com/leomeethewoo/status/2128915227790176319?a=zu4dIBPmZN_p_mvL7mc&s=19) — same film article; not applied in this pass.
- [Security checklist](https://x.com/suraj_sharma14/status/2124397471937782005) — hardening scope; not applied.
- [Launch checklist](https://x.com/suraj_sharma14/status/2124321975460090364) — used the legal, sitemap, and recovery-page items as checks, not as evidence of acquisition.
- [Sixteen skills](https://x.com/saurav_tweets/status/2123724003781255599) — inventory, not a new task; the relevant installed skills are accounted for separately.
- [Six design projects](https://x.com/jaydwivedi_/status/2123684031489323073) — design/business background in the ledger; not applied to static SEO surfaces.
- [Cloudflare security-audit skill announcement](https://x.com/suraj_sharma14/status/2120698094044266919) — hardening scope; not run.
- [Learn Taste announcement](https://x.com/emilkowalski/status/2120886540788486199) — kept the existing Allo and restraint decisions; no new design rules.
- [Distribution automation](https://x.com/everestchris6/status/2119837042167484885) — paid Grok/Apify route skipped; the distribution guide keeps outreach manual and free.
- [REA workflow post](https://x.com/0xMovez/status/2118736658006769893) — teardown methodology; no native app teardown for comparisons backed by support docs.
- [Reverse Engineer Anything skill](https://github.com/morluto/rea) — read the vendored scope rules; official documentation was sufficient for these claims, so no tool run or reconstructed competitor code.
- [UI cheatsheet](https://x.com/Vedantdzn/status/2118395557689561558) — styling reference; reused the existing guide template instead of introducing a new type or spacing scale.
- [Copy and onboarding post](https://x.com/raroque/status/2129290758813606380) — text context only; kept answer-first steps and did not reuse its conversion figures.
- [Antidraw](https://x.com/buriedstupidity/status/2118373240817275335) — optional prototype canvas; not needed for existing templates.
- [Demo video framework](https://x.com/mishanaer/status/2118042559553646730) — video not watched; hero film scope.
- [Phone mockup](https://x.com/andaui/status/2116184809470845240) — unreleased visual reference; no mockup added.
- [Distribution 101](https://x.com/eptwts/status/2082083321383997553) — ledger identifies niche communities and a founder voice; consistent with the existing free distribution guide, no traffic results claimed.
- [Noah Zhang’s REA case study](https://x.com/noah_z_zhang/status/2129032067904135300) — reference for a separate teardown; not a reason to copy competitor features into this pass.
- [Software Craft Glossary](https://github.com/Learnmore-smart/software-craft-glossary) — vocabulary reference from the case study; no glossary or new engineering process shipped.
- [Google Quick Share help](https://support.google.com/android/answer/9286773) — checked supported nearby and Android-to-iPhone options for the comparison.
- [Quick Share for Windows help](https://support.google.com/android/answer/13801258) — checked the Windows app requirement.
- [Apple support](https://support.apple.com/en-us/119857) — linked from the Apple comparison for compatibility and setup.
- [Apple iPhone guide](https://support.apple.com/guide/iphone/use-airdrop-to-send-items-iphcd8b9f0af/ios) — checked the nearby-sharing workflow; removed unsupported file-type and range assumptions from the comparison.
