# ShareTexts product film

## V13 landing film and V10 vertical launch edit

The 22-second landing cut opens on one photo. It pulls back into the real
ShareTexts composer, establishes the laptop as the destination, follows Send
through the incoming offer and acceptance, and opens the received photo.
A single moving strip of real text/link, PDF+ZIP, and playing video receipts
shows what else moves. Garv’s supplied mark closes the film. The reduced-motion
still combines the actual staged and received views, independently framed for
desktop and mobile.

The separate 30-second vertical cut keeps the approved V7 story. It starts with a
photo on the wrong screen, introduces ShareTexts through real code pairing and a
photo receipt, then returns to the same desk with
the problem resolved. Text/a maps link, an original itinerary PDF and visibly
moving NASA launch footage show different content rather than repeating one image.
The surrounding desktop and phone gallery are editorial illustrations; ShareTexts
itself is footage of two real clients against the local Worker. No chat or transport
state is fabricated, and edited timings are not transfer-speed claims.

Authoring lives in `src/film/LandingFilm.tsx` (`film.html?mode=landing`) and
`StoryFilm.tsx` (`film.html?mode=story&framing=vertical`). None of it enters the
public application bundle. The 9:16 edit stacks the actual pairing panels, changes
camera targets and sizes receipts for portrait; it is not a crop of the desktop.
Allo (ROND 0, display opsz 32) stays in use for the large editorial headlines.
The match cuts are editorial; room and receipt screens are real. The isolated authoring
image `sharetexts-end-mark.png` is cropped and downsized from Garv’s supplied icon.
Encoded copy is English; runtime controls and the hidden description stay localized.

The light cut uses broad ivory lighting, warm metal and shallower device angles.
The dark cut uses a localized graphite light behind the receiver, cooler metal
and deeper device angles. Orange stays with the product and supplied icon. Allo does
the wordmark and the native UI type. The camera establishes two distinct
device planes once, then gets close enough to read the controls and receipts.
The unbranded phone and browser are editorial 2.5D framing, not branded
hardware models or photographs. Native screens keep their aspect ratios.

### Reproduce the film families

Requires the project dependencies, Playwright Chromium or Chrome, ffmpeg, Python 3 with Pillow
and fonttools[woff]. No Blender is required for this 2.5D cut. With the local Worker
on 8787, start the app on 3044 with **both** `VITE_CI_LOCAL_WORKER=1` and
`VITE_SIGNALING_URL=http://localhost:8787`; never capture production signaling.
`FILM_UI_BASE_URL` overrides the local app URL.

```sh
python3 scripts/make-story-fixtures.py
node scripts/capture-story-ui.mjs
FILM_THEME=dark node scripts/capture-story-ui.mjs
node scripts/capture-reference-pairing.mjs
node scripts/render-story-film.mjs probe
node scripts/render-story-film.mjs render
FILM_THEME=dark node scripts/render-story-film.mjs render
FILM_FRAMING=phone node scripts/render-story-film.mjs render
FILM_THEME=dark FILM_FRAMING=phone node scripts/render-story-film.mjs render
FILM_EDIT=vertical node scripts/render-story-film.mjs render
FILM_EDIT=vertical FILM_THEME=dark node scripts/render-story-film.mjs render
```

The fixture generator preserves existing captured payloads and creates the original
PDF artwork under ignored `film/out/`. The current backdrop is neutral CSS lighting,
without large live filters or the earlier blue/orange texture fields.
Both theme captures use semantic states and measured screen/action anchors,
plus timestamped Chromium screencast frames around attach, Send, Accept and
open. The capture accepts each file offer in the receiving client before
recording its receipt and closes the optional device-link prompt.

Native sources are captured into `film/out/story-v8-native-{light,dark}`. In
addition to the original PDF, the fixture generator builds a real ZIP containing
the itinerary and notes. Both are actually sent and received; their measured
joint crop excludes unrelated messages.

Landing families are `sharetexts-landing-v13-{light,dark}`; phone adds `-mobile`.
Inline files are 22 seconds/60 fps, H.264/yuv420p/bt709, square pixels, fast-start
and include a stereo AAC score. Playback starts muted; the localized sound button
unmutes the same stream without reloading or seeking. Reduced-motion and Save-Data
still stay on the poster until Play. Desktop is 1440×810; phone is independently
composed at 960×720. Two-pass 900 kbps video plus 112 kbps audio keep each file
below 3 MB; independently composed posters stay below 150 KB. Each matching
poster is also its reduced-motion still: the same photo is staged in the
phone composer and visible on the laptop without requiring playback.
The renderer captures at decoded delivery resolution rather than upscaling an
editorial preview. The portrait launch families are `sharetexts-launch-v10-{light,dark}`,
30 seconds/60 fps at 1080×1920, 2500 kbps. These social exports are not loaded by
the landing page and do not share its 3 MB limit. Their optional `-full.mp4` adds
the original synthesized score without re-encoding video.
`FILM_PREVIEW=1 FILM_FPS=30` writes an editorial preview under the family’s ignored
output directory instead of replacing production assets. FPS-specific frame folders
and an explicit duration cap prevent a previous preview’s frames leaking into
a later export. `FILM_RANGE=a:b` is only for a bounded change with a complete,
otherwise unchanged frame set; use a full render after composition changes.
Review decoded contacts and full-speed playback, not just authoring stills.
The renderer writes `decoded-contact.jpg` and `original-score.wav` under each
ignored family directory.

### Landing choreography

| Beat | Timing | Motion and relationship |
| --- | --- | --- |
| Want and pick | 0–5.36 s | Edge-to-edge payload, then live attachment staging and the nearby Send control. |
| Where and send | 5.36–8.05 s | Brief depth reveal, then a camera move into the sender. |
| Offer and receipt | 8.05–12.68 s | Image handoff, real Accept, then the thumbnail on the laptop. |
| Open | 12.68–15.43 s | Genuine viewer transition resolves to the photo, held large. |
| Anything else | 15.43–19.18 s | One continuous sweep lands on text/link, both files, and playing video. |
| Sign and loop | 19.18–22.00 s | Supplied icon and Allo wordmark resolve back to the first ridge. |

Visual and audio cues share `landing-cut.mjs`. The original synthesis in
`landing-score.mjs` puts the send click on the left, moves filtered air across
the stereo field, and lands a soft impact plus a pitched reply on
the right. The quick receipts get separate hits, then resolve into one chord.
No recordings or samples are used. Inspect the transfer, the 22→0 s seam,
and audio-on playback.

### Reference study

- [CreatorOly portfolio](https://creatoroly.com/projects/): the Clyro cut centers
  the destination before pushing into it. Reworked the following move and its
  stop rather than borrowing the reference's transitions or UI. The 1920×1080
  reference at 8.4 s measured 36.8% lavender-grey, 19.6% off-white and 21.9%
  screen blue with Ibelick's [extract-taste](https://github.com/ibelick/skills/tree/main/skills/extract-taste).
- [Leo's product-film study](https://x.com/i/article/2128126426759208960):
  both links in brief 2 are the same article. Applied its focus on the viewer's
  job, a centered subject, restrained palette, and motion that demonstrates a
  feature. Apple's iPhone page was measured for neutral stage and edge lighting;
  no artwork or type was reused. AlterSend's site did not resolve.
- [AwesomePost](https://awesomepost.app/), [andaui](https://x.com/andaui/status/2116184809470845240)
  and [mishanaer](https://x.com/mishanaer/status/2118042559553646730):
  used matched device/stage lighting, physical edge detail and reproducible
  browser-driven action beats; no external runtime was added.

- [Bitmap launch audio](https://x.com/bitmapstudio/status/2125257448344911958)
  and [storyboard comparison](https://x.com/bitmapstudio/status/2124906133660094712):
  inspect fast transients against picture changes and layer a quieter sound bed;
  leave room for the brand resolve.
- [LinkedIn motion study](https://x.com/billytheboi8/status/2124872926117892348),
  [Fastlane](https://x.com/UseFastlane/status/2116024172430156062) and the
  [Serena launch library](https://serenatan.org/launchvideo): match the outgoing
  and incoming visual focus, cut from context to UI detail, and hold what changed.
  Reference frames and audio were decoded with ffmpeg and are not redistributed.
- [Photographing software](https://www.ui-skills.com/skills/ibelick/photographing-software)
  informed the viewport capture, legibility, angle and light. The existing
  frame-accurate Playwright renderer kept the native footage and the two distinct
  framings; Snapcn/Remotion weren't needed.

### V8 sources

- Three licensed [Unsplash photographs](https://help.unsplash.com/en/articles/2511245-unsplash-license),
  image IDs `photo-1464822759023-fed622ff2c3b`, `photo-1470770841072-f978cf4d019e`
  and `photo-1501785888041-af3ef285b470`. Exact download URLs and provenance are
  generated in `film/out/story-fixtures/sources.json`.
- NASA, [Artemis I Launch (Press Site)](https://images-assets.nasa.gov/video/Artemis%20I%20Launch%202022%20CU%20tracking%20from%20Press%20Site_compressed/collection.json),
  52–64.5 seconds retimed 2.5× into a five-second, muted payload, `Launch — NASA.mp4`.
  The actual received payload supplies the moving video pixels, aligned to the
  captured native player. [NASA media-use guidance](https://www.nasa.gov/nasa-brand-center/images-and-media/)
  applies; NASA does not endorse ShareTexts.
- Itinerary artwork, colour fields and score are original.
- Device chrome is vendored from [Stageshow](https://github.com/benjitaylor/skills/tree/299140fafd08df55a9c234e610c3f64af3f45531/stageshow)
  under MIT; its license and attribution are retained in `src/film/story-kit/`.

The requested [VidScribe skill](https://github.com/SamuelZ12/vidscribe) was
installed for reference inspection. Its runtime targets macOS; on this Linux
authoring machine ffmpeg frame extraction was used instead. The owner's
[Fastlane reference](https://x.com/UseFastlane/status/2116024172430156062) is not
redistributed. NASA fixture attribution and the existing player/release gates
below also apply to V8.

## V5 authoring (review required before release)

The 16.8-second light/dark film uses original Blender 4.5 LTS hardware, an offline Three.js physical-material/HDRI stage, and device-resolution recordings of two real ShareTexts clients connected through a local Worker. Text/files actually cross the room; the receiver copies, saves, opens the photo and plays the received video. Film time is edited for clarity, **not a production transfer-speed benchmark**. Only H.264 movies and JPEG posters ship; no renderer, GLB, HDRI, fixtures or native captures enter production JavaScript.

| Time | Story |
| --- | --- |
| 0–0.8 s | Complete phone and laptop, safe margins, “Text. Files. Videos.” |
| 0.8–4.4 s | Compose/send text and a link; physical handoff; receiver arrives/copies. |
| 4.4–7.6 s | Choose/send an archive; handoff; receive/download confirmation. |
| 7.6–9.35 s | A separate photo arrives, then opens in the real viewer. |
| 9.35–13.8 s | Choose/send video; handoff; receive and play with native controls. |
| 13.8–16.8 s | Moving wide resolution, ShareTexts signature, exact opening pose. |

Dark is separately lit graphite hardware, genuine dark product UI and a #181818 studio, not an inversion or brightness filter. Theme variants share camera geometry/timing. Type matches full Allo (not Friendly): ROND 0, display opsz 32, calt disabled, opener/brand tracking -0.015em and chapter tracking -0.012em.

## Reproduce

Requires Node/project dev dependencies, Playwright Chrome, ffmpeg and [Blender 4.5 LTS](https://download.blender.org/release/Blender4.5/) (authored with 4.5.14 LTS; verify the official checksum). Start a local Worker on 8787 and an app on 3044 configured with `VITE_SIGNALING_URL=http://localhost:8787`; `FILM_UI_BASE_URL` overrides the app URL. Never use the production Worker for capture. A second app checkout belongs **outside** this repository: nesting another TypeScript project in `film/out` can pollute the root typecheck.

```sh
npx playwright install chrome
node scripts/capture-launch-ui.mjs
FILM_THEME=dark node scripts/capture-launch-ui.mjs
FILM_BLENDER=/path/to/blender node scripts/render-launch-film.mjs probe
FILM_BLENDER=/path/to/blender node scripts/render-launch-film.mjs render
FILM_THEME=dark FILM_BLENDER=/path/to/blender node scripts/render-launch-film.mjs probe
FILM_THEME=dark FILM_BLENDER=/path/to/blender node scripts/render-launch-film.mjs render
FILM_FRAMING=phone FILM_BLENDER=/path/to/blender node scripts/render-launch-film.mjs render
FILM_THEME=dark FILM_FRAMING=phone FILM_BLENDER=/path/to/blender node scripts/render-launch-film.mjs render
```

`FILM_FONT_FILE` can select a local full Allo variable file; the default is `public/fonts/AlloVariable.woff2`. Native capture records actual actions, screen anchors and high-resolution checkpoints, with separate photo-receipt/viewer states and real video-playback holds. It verifies the download event and that the received video advances. `native-ui.json` captureVersion 4 rejects earlier incomplete takes. The editor keys both themes to verified outcomes rather than sparse wall-clock samples. The **same transferred video payload** is recomposited at source cadence and its real playback time, feathering into the genuinely captured native controls. No transport/chat state is mocked. Capture uses the in-app owner's final received-file component: primary **Download** first, then responsive **Save item** and **Share** controls (icon-only below `sm`, with accessible names retained). Download confirmation is the real check/active state. A single staged item reads “1 attached”.

The renderer exports Blender `studio.glb` in model-only mode and builds an isolated authoring site under ignored `film/out/launch-v5-{light,dark}` so HMR cannot interrupt capture. UI is unlit on LCD meshes to preserve exact colors. One deterministic `window.__film(t)` owns camera cuts/moves, packet arcs, chapter type and the ending. Shadow maps are static because hardware is stationary; decoded-image caching is bounded. `probe` emits key story frames/timings. `FILM_BENCH=1` samples adjacent opening frames for performance diagnosis. None of these intermediates ship.

## Delivery

Families are `public/film/sharetexts-launch-v5-{light,dark}.mp4`, `-full.mp4` and `-poster.jpg`. Muted desktop exports are 1440×810/60 fps; `-mobile.mp4` and `-mobile-poster.jpg` use 960×720, a closer 4:3 camera, larger native UI close-ups and the exact same 16.8-second timeline. This is a separately composed phone cut, not a CSS crop that hides controls. Both use H.264/yuv420p and fast-start. Full downloadable exports stay 1920×1080 H.264/AAC with an original locally synthesized score. No borrowed audio. Posters show both complete devices in the real opening; final capture equals frame zero. Encoded copy is English; player controls and the hidden description remain localized.

Keep the existing player contract: visibility-gated loading, muted inline looping, offscreen/hidden-document pause, explicit pause persistence, meaningful error poster, saved/OS theme selection and phase-preserving remount. Reduced-motion/Save-Data disable autoplay while explicit Play remains available. Below 640px the picture and preload use the 4:3 phone family; wider screens retain 16:9. Theme/framing changes preserve phase and the visitor's paused choice. The localized description stays hidden; the 44px phone pause target stays outside the picture. Surrounding page layout/control dock otherwise stays unchanged. Run local build, bundle isolation, media and player checks before release; do not bypass required gates.

The cinematic hero budget is **< 3,000,000 bytes per inline MP4**, with each poster **<= 150,000 bytes** (DESIGN.md §20b). `npm run verify:bundle` checks every selectable phone/desktop and light/dark pair in the built output. Only one family is selected on a cold visit; full/audio downloads are never preloaded. The separate short feature-loop limit (six seconds and 1.2 MiB combined) does not apply to this film.

## Sources

- Hardware and packet artwork are original; no manufacturer models/artwork are redistributed.
- [Poly Haven Studio Small 08](https://polyhaven.com/a/studio_small_08), [CC0](https://polyhaven.com/license). Place `studio_small_08_1k.hdr` in `film/out`; verified source MD5 `de3ba64222895aca876b1d1c2e0cf81a`.
- NASA, *Earth Views from the ISS*, media ID `NHQ_2019_0626_Earth Views from the ISS`: [original collection](https://images-assets.nasa.gov/video/NHQ_2019_0626_Earth%20Views%20from%20the%20ISS/collection.json), [media-use guidance](https://www.nasa.gov/nasa-brand-center/images-and-media/). Use an Earth-only five-second excerpt with original audio removed, a derived still and a ZIP containing it. In `film/out/fixtures`, name them `Earth — NASA.mp4`, `Earth — NASA.jpg` and `Earth photos.zip`. NASA is credited in visible filenames/source imagery and does not endorse ShareTexts.
- Craft: [Serena-inspected launch reference](https://x.com/bot/status/2112252507762368684), [device frames](https://www.ui-skills.com/skills/ibelick/device-frames), [animation principles](https://www.userinterface.wiki/12-principles-of-animation), [Detail](https://detail.design/), Preet Suthar on [frame budgets](https://preetsuthar.me/writing/every-frame-has-16ms), [springs](https://preetsuthar.me/writing/what-a-spring-actually-is) and [shape joining](https://preetsuthar.me/writing/how-shapes-melt-into-each-other). Reference footage is not redistributed.

**Release gate:** V13 landing and V10 portrait are the current delivery; earlier authoring studies are not selected by the player. Review decoded contacts and full-speed playback in all four landing cuts. Check all six content types, a sharp opening, arcing handoffs, the arrival hold/poster, a visibly moving received video and an intentional sound toggle. For changes to the vertical cut also review both launch themes, the large laptop-arrival cue, no cropped background words and no opening text ghosting. Keep semantic theme equivalence, codec/duration/budget checks and the dev-only bundle boundary. Verify phone WebKit before play as well as playback, without a duplicate poster or an outer decorative backdrop, and verify that both controls fit at the bottom right. Run the `AGENTS.md` gates, `node scripts/verify-hero-poster.mjs` and `node scripts/verify-handoff.mjs`, and settle CI and Devin Review before merging. Browser capture and testing use the private local Worker; they do not test production signaling, physical phones or real device networks.

Linux Playwright WebKit can wrap native inline repeat playback before the tail,
including the V5 baseline after its first complete cycle. Check multiple
consecutive cycles with presented-frame and wall-clock timestamps, delivered
byte ranges and a non-looping control before diagnosing an encoding problem.
Physical Safari and real-network buffering require separate verification.
