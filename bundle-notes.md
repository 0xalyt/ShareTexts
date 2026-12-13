# Bundle reduction notes

Scope: mechanical first-load JavaScript reduction in the `bundle-mechanical` worktree. gzip bytes below are exact `zlib.gzipSync(file).length` measurements of the emitted files. The critical-path sum is the entry script plus every `<link rel="modulepreload">` script in `dist/index.html`; it intentionally excludes lazy chunks.

The before/after tables are the canonical `npm run build:analyze` production measurements requested for this task. `npm run smoke:local` later rebuilds with per-run local Worker endpoint values; that verification build can shift hashes and sizes by a few bytes without representing a different production bundle.

## Before

Commit: `8f7e53409868d338e93a4ba07d6a84e4e2aff5f4`

Commands: `npm run build:analyze`, then `npm run verify:bundle`.

### Static critical path

| role | chunk | raw B | gzip B | gzip KiB |
|---|---|---:|---:|---:|
| entry | `index-BslBc7rH.js` | 554402 | 170802 | 166.80 |
| modulepreload | `vendor-motion-DbazUTb8.js` | 147397 | 49157 | 48.00 |
| modulepreload | `vendor-react-BudUzNUc.js` | 3900 | 1522 | 1.49 |
| modulepreload | `vendor-socket-BCT6OVBj.js` | 41616 | 13040 | 12.73 |
| modulepreload | `room-transport-DGbaMWlq.js` | 132382 | 40631 | 39.68 |
| modulepreload | `vendor-icons-CFTPrQbV.js` | 43866 | 8674 | 8.47 |
| **critical-path sum** |  |  | **283826** | **277.17** |

`npm run verify:bundle` was green. Its headline entry measurement was 166.8 KB gzip against the 180 KB budget.

### Top 20 entry modules

Regenerated from `audit/bundle.json` by iterating `nodeMetas[*].moduleParts` for the entry chunk `assets/index-BslBc7rH.js` and ranking by `gzipLength`. Per-module gzip over-counts because shared compression context is absent; this table is for ranking only.

| rank | module | rendered B | gzip B (ranking only) |
|---:|---|---:|---:|
| 1 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/node_modules/react-dom/cjs/react-dom-client.production.js` | 552879 | 95428 |
| 2 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/views/SingleScreenApp.tsx` | 115629 | 21913 |
| 3 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/session/messageEngine.ts` | 87928 | 18140 |
| 4 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/node_modules/tailwind-merge/dist/bundle-mjs.mjs` | 102185 | 16877 |
| 5 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/SessionContext.tsx` | 60330 | 12362 |
| 6 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/LogoTraceLoader.tsx` | 14249 | 5067 |
| 7 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/ui/Sheet.tsx` | 16555 | 4720 |
| 8 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/App.tsx` | 17418 | 3807 |
| 9 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/spaceui/OtpInput.tsx` | 12686 | 3455 |
| 10 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/send/SendScreen.tsx` | 12789 | 3271 |
| 11 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/LanguageMenu.tsx` | 9693 | 2734 |
| 12 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/node_modules/scheduler/cjs/scheduler.production.js` | 11134 | 2610 |
| 13 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/space/api.ts` | 9367 | 2366 |
| 14 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/landing/BrowserCompatibility.tsx` | 9269 | 2302 |
| 15 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/savedStore.ts` | 7528 | 2301 |
| 16 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/receive/ReceiveScreen.tsx` | 7965 | 2289 |
| 17 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/XProfileLink.tsx` | 5937 | 2155 |
| 18 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/roomRoster.ts` | 7020 | 2133 |
| 19 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/i18n.tsx` | 6607 | 2085 |
| 20 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/IntentField.tsx` | 6447 | 2054 |

## After

Implementation commits:

1. `5c4e6615` — socket.io-client is dynamically imported only when socket.io mode is selected; the Cloudflare production default no longer downloads it.
2. `80247a8b` — OPFS writer clients are dynamically imported inside the asynchronous large-receive sink path.
3. `a8615d8c` — the blanket `vendor-icons` manual chunk was removed after the regenerated visualizer showed lazy-only icons being promoted into first load.

Commands: `npm run build:analyze`, then `npm run verify:bundle`.

### Static critical path

| role | chunk | raw B | gzip B | gzip KiB |
|---|---|---:|---:|---:|
| entry | `index-DcJpuYm0.js` | 574065 | 175150 | 171.04 |
| modulepreload | `vendor-motion-CcvU5_KY.js` | 147397 | 49158 | 48.01 |
| modulepreload | `vendor-react-CS4PVf5Y.js` | 3900 | 1522 | 1.49 |
| modulepreload | `room-transport-BeXxmTRF.js` | 129663 | 39677 | 38.75 |
| **critical-path sum** |  |  | **265507** | **259.28** |

`npm run verify:bundle` was green. Its headline entry measurement was 171.0 KB gzip against the 180 KB budget.

### Exact critical-path deltas

The comparison is by role because content hashes changed. “Not preloaded” means the chunk still exists for its lazy consumer but contributes zero bytes to the first-load critical-path sum.

| chunk role | before gzip B | after preload gzip B | delta B | delta KiB | note |
|---|---:|---:|---:|---:|---|
| entry | 170802 | 175150 | +4348 | +4.25 | statically needed lucide runtime/icons folded back into the entry |
| vendor-motion | 49157 | 49158 | +1 | +0.00 | chunking noise |
| vendor-react | 1522 | 1522 | 0 | 0.00 | unchanged |
| vendor-socket preload | 13040 | 0 | -13040 | -12.73 | now lazy-only; emitted lazy chunk is 13338 gzip B |
| room-transport | 40631 | 39677 | -954 | -0.93 | OPFS writer clients moved out |
| vendor-icons preload | 8674 | 0 | -8674 | -8.47 | blanket vendor chunk removed |
| **critical-path sum** | **283826** | **265507** | **-18319** | **-17.89** | **-6.45%** |

Stage attribution:

| stage | critical-path delta B | critical-path delta KiB |
|---|---:|---:|
| socket.io dynamic-only + OPFS writers dynamic | -13994 | -13.67 |
| icon chunking correction | -4325 | -4.22 |
| **total** | **-18319** | **-17.89** |

Lazy bytes that replaced first-load bytes: `vendor-socket-CLUg8hQX.js` is 13338 gzip B, `opfsSyncWriter-BG4Yufn3.js` is 1120 gzip B, and `opfsStreamWriter-CmgK__GQ.js` is 285 gzip B. None is modulepreloaded. `opfsWriter.worker-DIKYdRmM.js` remains a separately emitted worker asset.

### Why `space/live.ts` stayed untouched

`src/views/SpaceView.tsx` is already a React lazy boundary (`src/App.tsx`), and `src/lib/space/live.ts` is reached through `useSpaceClient` inside that lazy view. After the static socket.io import was removed from `src/lib/socket.ts`, socket.io no longer entered the first-load graph through Spaces either. The live Spaces connection remains a static dependency of the lazy SpaceView chunk, which is the correct boundary; changing it would not reduce first-load JavaScript.

### Icon evidence

The regenerated visualizer data for the pre-fix chunking showed 106 non-zero lucide icon modules in `vendor-icons`. Cross-referencing those modules with the static entry module set showed 49 used by first-load modules and 57 used only by lazy surfaces. Examples of lazy-only promoted icons were `camera-off` (QR scanner), file-type icons, `trash-2`, `eye`/`eye-off`, `keyboard`, `sun`, `moon`, and `zap`. Removing the blanket manual chunk did move statically needed icon bytes back into the entry (+4348 gzip B), but it removed the 8674 gzip B preload, for a real net critical-path reduction of 4325 gzip B after the 1 B vendor-motion noise. This is not a shell game: first-load-required icon bytes remain in the critical path; lazy-only icon bytes are the bytes that left it.

### Top 20 entry modules after

Regenerated from the after-build `audit/bundle.json` for `assets/index-DcJpuYm0.js`. Per-module gzip over-counts because shared compression context is absent; this table is for ranking only.

| rank | module | rendered B | gzip B (ranking only) |
|---:|---|---:|---:|
| 1 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/node_modules/react-dom/cjs/react-dom-client.production.js` | 552879 | 95428 |
| 2 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/views/SingleScreenApp.tsx` | 115629 | 21913 |
| 3 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/session/messageEngine.ts` | 87928 | 18140 |
| 4 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/node_modules/tailwind-merge/dist/bundle-mjs.mjs` | 102185 | 16877 |
| 5 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/SessionContext.tsx` | 60330 | 12362 |
| 6 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/LogoTraceLoader.tsx` | 14249 | 5067 |
| 7 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/ui/Sheet.tsx` | 16555 | 4720 |
| 8 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/App.tsx` | 17418 | 3807 |
| 9 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/spaceui/OtpInput.tsx` | 12686 | 3455 |
| 10 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/send/SendScreen.tsx` | 12789 | 3271 |
| 11 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/LanguageMenu.tsx` | 9693 | 2734 |
| 12 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/node_modules/scheduler/cjs/scheduler.production.js` | 11134 | 2610 |
| 13 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/space/api.ts` | 9367 | 2366 |
| 14 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/landing/BrowserCompatibility.tsx` | 9269 | 2302 |
| 15 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/savedStore.ts` | 7528 | 2301 |
| 16 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/receive/ReceiveScreen.tsx` | 7965 | 2289 |
| 17 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/XProfileLink.tsx` | 5937 | 2155 |
| 18 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/roomRoster.ts` | 7020 | 2133 |
| 19 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/lib/i18n.tsx` | 6607 | 2085 |
| 20 | `C:/Users/garvd/ShareTexts/.freebuff/wt-bundlefix/src/components/IntentField.tsx` | 6447 | 2054 |

### Verification log

Final gates run in this worktree:

| command | result | evidence |
|---|---|---|
| `npm run lint` | PASS | TypeScript no-emit check exited 0 |
| `npm run worker:typecheck` | PASS | Worker TypeScript check exited 0 |
| `npm run worker:test` | PASS | Worker, relay protocol, deferred socket, invitation, grouping, device-tab, workspace, recovery and presence suites exited 0 |
| `npm run build` | PASS | production build, server bundle, SEO pages and CSP pin check exited 0 |
| `npm run verify:bundle` | PASS | entry `171.0 KiB` gzip against the `180 KiB` gate; `[verify-bundle] GREEN` |
| `npm run verify:claims` | PASS | claims, footer, reading-content and launch-branding checks exited 0 |
| `npm run smoke:local` | PASS | production build marker matched HEAD; two devices paired; text and link arrived; no console errors; `[smoke-local] GREEN` |
| `node scripts/verify-browser.mjs connection-lifecycle` | PASS | all connection-lifecycle assertions passed; `[verify-browser] GREEN` |
| `node scripts/verify-deferred-socket.mjs` | PASS | deferred signaling queued/late-event contract passed (also included in `worker:test`) |
| `node scripts/verify-socketio-dev-transport.mjs` | PASS | real same-origin Socket.IO dev server paired two browsers, text arrived, `/socket.io/` WebSocket was observed, pre-load listener/emit replayed after module load, no browser console errors |

`verify:layout` was intentionally skipped per the task instruction because the integrator owns that gate.
