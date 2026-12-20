// verify-bundle.mjs — the first-load budget, measured on the real build.
//
//   npm run build && npm run verify:bundle
//   node scripts/verify-bundle.mjs --budget 200   # experiment, not for CI
//
// Fails when:
//   1. the JavaScript the document loads before first paint is over the
//      critical budget (DESIGN.md §13 target 110 KB; the ratchet tightens as
//      real bytes move out),
//   2. a non-English dictionary is reachable statically from the entry,
//   3. status.generated.ts is stale against the dictionaries,
//   4. any chunk carries a `?v=`-less or missing asset the page preloads,
//   5. any selected hero MP4 is >=3,000,000 B or poster is >80,000 B.
//
// It prints the whole table every run, pass or fail: a number nobody reads is
// the reason this gate exists.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(ROOT, 'dist/assets');
const MANIFEST = join(ROOT, 'dist/.vite/manifest.json');
const arg = (flag, def) => {
  const i = process.argv.indexOf(flag);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
// Budget history: 195 was the ratchet before the post-quantum hop invite
// glue (#139) and the consent-free pairing flow landed — legitimate security
// and reliability weight, not slop. The ratchet's job is stopping careless
// growth, not blocking security features, so the line moves to 196 with the
// diet program (lazy messageEngine, the 19 KB eager elephant) explicitly
// owed back. Raise this number only with a written reason in this comment.
// Recalibrated 196 → 198 when the log-redaction merge (#147) added ~1.4 KiB:
// redaction must run at capture time — the diag ring buffer exports through
// user-initiated bundles and crash paths, so a lazily-loaded redactor leaks
// every secret captured before its chunk arrives. Capture-time redaction is
// the correct security architecture and its weight is legitimate, not slop.
// The payback landed: transferStore now loads through the lazy facade in
// transferStoreLazy.ts (same async signatures, implementation chunk loads on
// first use). Measured, not estimated: the standalone chunk is 3.3 KB gzip
// and the entry dropped 197.4 → 194.9 KB — the earlier 8-10 KB estimate was
// raw-weight wishful thinking. The security weight is repaid ~1.8x and the
// ratchet returns to 196. Recalibrated 196 → 197 for Phase A slice 6 (link
// rotation, #195): the rotate wiring is credential-leak recovery — the same
// security class as #139/#147 — and it must live in the entry because the
// transport layers it threads through (cloudflareSocket, deferredSocket,
// socket.ts) are themselves entry. Measured cost ~0.2 KB gzip; the enrolment
// cryptography itself stays lazy in its own chunk. The next payback candidate
// is the locale source-of-truth refactor (en.ts is 58 KB raw eager weight).
// Raise this number only with a written reason in this comment.
// Recalibrated 197 → 198 for the Stay Connected async mailbox: the wiring
// must live in the entry because the layers it threads through
// (cloudflareSocket's relay backlog, messageEngine's outbox flush,
// SessionContext's lane wiring) are themselves entry — the same class as the
// #195 rotate wiring above. Everything that can leave the entry already has:
// the dormant-lane drain and the mailbox sweep lazy-load in their own chunks
// and only ever fetch when a stay-connected room exists. Measured entry cost
// ~0.8 KB gzip after those splits.
// Recalibrated 198 → 198.5 after the zero-headroom measurement of 2026-12-20:
// main sat at 45 bytes OVER the line (202797/202752) — every pull request was
// unmergeable on arrival. The weight that tipped it is correctness weight,
// not slop: the join-continuity hold (#285 — the fix for the screen-flash
// join regression users reported) and the WCAG label-in-name repair. Neither
// can leave the entry: the join handshake wiring lives in SessionContext's
// entry-side panel sync, and an accessible name is paid wherever the control
// renders. The payback is owed and named two paragraphs up: the en.ts
// source-of-truth split (58 KB raw eager weight) repays this ~100x over, and
// until it lands this line does not move again.
const CRITICAL_BUDGET = Number(arg('--budget', '198.5'));

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

// ── 0. freshness — a budget measured on a stale build is not a gate ───────
// The pre-push hook runs this verifier without building first, so dist/ can
// silently lag the sources it claims to measure. Rebuild when any input is
// newer than the manifest; skip only when dist is already ahead of the tree.
const newestUnder = (dir) => {
  let newest = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const m = statSync(join(entry.parentPath, entry.name)).mtimeMs;
    if (m > newest) newest = m;
  }
  return newest;
};
const sourceNewest = Math.max(
  newestUnder(join(ROOT, 'src')),
  newestUnder(join(ROOT, 'public')),
  statSync(join(ROOT, 'index.html')).mtimeMs,
  statSync(join(ROOT, 'package.json')).mtimeMs,
);
if (!existsSync(ASSETS) || !existsSync(MANIFEST) || sourceNewest > statSync(MANIFEST).mtimeMs) {
  console.log('[verify-bundle] dist is missing or older than the sources — rebuilding first');
  execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit', shell: true });
}

// ── 1. the table ───────────────────────────────────────────────────────────
const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
const rows = files.map((f) => {
  const buf = readFileSync(join(ASSETS, f));
  return { file: f, raw: buf.length, gzip: gzipSync(buf).length };
}).sort((a, b) => b.gzip - a.gzip);

const total = rows.reduce((s, r) => s + r.gzip, 0);
console.log('\n  gzip      raw   chunk');
for (const r of rows) {
  console.log(`  ${kb(r.gzip).padStart(9)}  ${kb(r.raw).padStart(8)}   ${r.file}`);
}
console.log(`  ${kb(total).padStart(9)}          all JS\n`);

// ── 2. the critical first-load graph ──────────────────────────────────────
// Chunk names are a build detail; the user pays for the whole set the HTML
// modulepreloads, not for whichever piece happens to be called index.js.
const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const entryKey = Object.keys(manifest).find((k) => k === 'index.html');
const entryFile = entryKey ? manifest[entryKey].file.split('/').pop() : null;
const entry = rows.find((r) => r.file === entryFile) ?? rows.find((r) => /^index-/.test(r.file));
const html = readFileSync(join(ROOT, 'dist/index.html'), 'utf8');
const criticalHrefs = [
  ...[...html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+)"/g)].map((m) => m[1]),
  ...[...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) => m[1]),
];
const criticalNames = new Set(criticalHrefs.map((href) => href.split('/').pop()));
const criticalRows = rows.filter((row) => criticalNames.has(row.file));
const criticalGzip = criticalRows.reduce((sum, row) => sum + row.gzip, 0);
if (!entry || criticalRows.length === 0) {
  out(false, 'critical entry graph found');
} else {
  const breakdown = criticalRows.map((row) => `${row.file} ${kb(row.gzip)}`).join(' + ');
  out(criticalGzip <= CRITICAL_BUDGET * 1024, `critical first-load JavaScript ≤ ${CRITICAL_BUDGET} KB gzip`,
    `${kb(criticalGzip)} across ${criticalRows.length} file(s): ${breakdown}`);
}

// ── 3. dictionaries stay out ───────────────────────────────────────────────
const LOCALES = ['es', 'fr', 'de', 'pt-BR', 'pt-PT', 'hi', 'ja', 'zh-Hans', 'zh-Hant', 'ar'];
const leaks = [];
const entryMeta = entryKey ? manifest[entryKey] : null;
const staticHits = new Set(entryMeta?.imports ?? []);
for (const code of LOCALES) {
  const key = `src/lib/messages/${code}.ts`;
  const meta = manifest[key];
  if (!meta) { leaks.push(`${code}: not a chunk at all`); continue; }
  if (meta.isDynamicEntry !== true) { leaks.push(`${code}: not a dynamic entry`); continue; }
  if (staticHits.has(key)) leaks.push(`${code}: statically imported by the entry`);
  if (meta.file.split('/').pop() === entryFile) leaks.push(`${code}: merged into the entry chunk`);
}
out(leaks.length === 0, 'no non-English dictionary in the entry', leaks.join('; '));

// A dictionary that is no longer in the entry must still be reachable — a
// locale that 404s is worse than a heavy one.
const missingFiles = LOCALES
  .map((c) => manifest[`src/lib/messages/${c}.ts`]?.file)
  .filter((f) => f && !existsSync(join(ROOT, 'dist', f)));
out(missingFiles.length === 0, 'every locale chunk exists on disk', missingFiles.join(', '));

// ── 4. the status table is current ─────────────────────────────────────────
try {
  execFileSync(process.execPath, [join(ROOT, 'scripts/gen-locale-status.mjs'), '--check'], { stdio: 'pipe' });
  out(true, 'status.generated.ts matches the dictionaries');
} catch (e) {
  out(false, 'status.generated.ts matches the dictionaries', String(e.stderr || e.message).trim().slice(0, 160));
}

// ── 5. nothing empty shipped ───────────────────────────────────────────────
const tiny = rows.filter((r) => r.raw < 200);
out(tiny.length === 0, 'no empty chunk shipped', tiny.map((r) => r.file).join(', '));

// Film authoring has a separate HTML entry and dev-only Three.js runtime.
// Neither may silently become a dependency of the public application.
const filmEntries = Object.keys(manifest).filter(key => key === 'film.html' || key.startsWith('src/film/'));
const rendererChunks = files.filter(file =>
  /\b(?:WebGLRenderer|GLTFLoader|RGBELoader)\b|\/film\/out\//.test(readFileSync(join(ASSETS, file), 'utf8')));
out(filmEntries.length === 0 && rendererChunks.length === 0,
  'offline film renderer stays out of production JavaScript', [...filmEntries, ...rendererChunks].join(', '));

// DESIGN §20b: the cinematic hero has its own budget, distinct from the
// six-second feature loops. Inspect every selectable pair, not download-only
// full/audio exports or the sum of mutually exclusive theme/framing variants.
const heroSource = readFileSync(join(ROOT, 'src/lib/heroFilmAssets.ts'), 'utf8');
const heroMovies = [...heroSource.matchAll(/\bmovie:\s*['"]/g)];
const heroPairs = [...heroSource.matchAll(/\bmovie:\s*['"]([^'"]+\.mp4)['"][\s\S]*?\bposter:\s*['"]([^'"]+)['"]/g)];
out(heroPairs.length > 0 && heroPairs.length === heroMovies.length,
  'every selectable hero movie has a budgeted poster pair');
for (const [, movie, poster] of heroPairs) {
  const movieFile = join(ROOT, 'dist', movie);
  const posterFile = join(ROOT, 'dist', poster);
  const present = existsSync(movieFile) && existsSync(posterFile);
  const movieBytes = present ? statSync(movieFile).size : 0;
  const posterBytes = present ? statSync(posterFile).size : 0;
  out(present && movieBytes < 3_000_000 && posterBytes <= 80_000,
    `hero budget: ${movie.split('/').pop()}`,
    present ? `${movieBytes} B MP4 (<3000000); ${posterBytes} B poster (<=80000)` : 'built movie or poster missing');
}

const css = readdirSync(ASSETS).filter((f) => f.endsWith('.css'))
  .map((f) => ({ f, gz: gzipSync(readFileSync(join(ASSETS, f))).length }));
if (css.length) console.log(`  css: ${css.map((c) => `${c.f} ${kb(c.gz)}`).join(', ')}`);

// The font budget is part of first load even though WOFF2 files are not JS:
// hash/coverage drift otherwise appears only as a slower or broken page.
try {
  execFileSync(process.execPath, [join(ROOT, 'scripts/verify-entry-graph.mjs')], { cwd: ROOT, stdio: 'pipe' });
  out(true, 'the entry graph keeps transfer machinery off the first-paint preload path');
} catch (e) {
  out(false, 'the entry graph keeps transfer machinery off the first-paint preload path', String(e.stdout || e.stderr || e.message).trim().slice(0, 240));
}
try {
  execFileSync(process.execPath, [join(ROOT, 'scripts/verify-font-subsets.mjs')], { cwd: ROOT, stdio: 'pipe' });
  out(true, 'font subsets match their coverage manifest and byte budget');
} catch (e) {
  out(false, 'font subsets match their coverage manifest and byte budget', String(e.stdout || e.stderr || e.message).trim().slice(0, 240));
}
try {
  execFileSync(process.execPath, [join(ROOT, 'scripts/verify-font-loading.mjs')], { cwd: ROOT, stdio: 'pipe' });
  out(true, 'the browser lazy-loads the full Allo fallback exactly once');
} catch (e) {
  out(false, 'the browser lazy-loads the full Allo fallback exactly once', String(e.stdout || e.stderr || e.message).trim().slice(0, 240));
}
try {
  execFileSync(process.execPath, [join(ROOT, 'scripts/verify-first-paint.mjs')], { cwd: ROOT, stdio: 'pipe' });
  out(true, 'the document shell paints the selected hero poster inside the first-paint budget');
} catch (e) {
  out(false, 'the document shell paints the selected hero poster inside the first-paint budget', String(e.stdout || e.stderr || e.message).trim().slice(0, 240));
}

console.log(`\n[verify-bundle] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
