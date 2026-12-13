#!/usr/bin/env node
/**
 * verify-font-subsets — the preloaded Allo cut must stay small without losing
 * one glyph the interface can paint.
 *
 * The build script writes fonts/allo-manifest.json beside the WOFF2 files.
 * This gate trusts no timestamp or hand-written range: file bytes must hash to
 * the manifest, the core cut must stay inside its byte budget, the page must
 * preload only that cut, and every static copy glyph the full Allo cut can
 * paint must still exist in the core coverage. User text outside that coverage
 * is not broken — normal family fallback fetches the full cut for it.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const sha256 = (file) => createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex');

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const manifestPath = 'public/fonts/allo-manifest.json';
const manifest = existsSync(join(ROOT, manifestPath)) ? JSON.parse(read(manifestPath)) : null;
out(!!manifest, 'font coverage manifest exists', manifestPath);

const coreFile = manifest?.core?.file ? `public/fonts/${manifest.core.file}` : 'public/fonts/allo-crisp-core.woff2';
const fullFile = manifest?.full?.file ? `public/fonts/${manifest.full.file}` : 'public/fonts/allo-crisp.woff2';
const coreExists = existsSync(join(ROOT, coreFile));
const fullExists = existsSync(join(ROOT, fullFile));
out(coreExists, 'core Allo cut exists', coreFile);
out(fullExists, 'full Allo fallback cut exists', fullFile);

if (manifest && coreExists && fullExists) {
  out(sha256(coreFile) === manifest.core.sha256, 'core font matches its committed hash');
  out(sha256(fullFile) === manifest.full.sha256, 'full font matches its committed hash');
  out(statSync(join(ROOT, coreFile)).size === manifest.core.bytes, 'core font byte size matches the manifest', `${statSync(join(ROOT, coreFile)).size} B`);
  out(statSync(join(ROOT, coreFile)).size <= 72 * 1024, 'core Allo cut is at most 72 KB', `${(statSync(join(ROOT, coreFile)).size / 1024).toFixed(1)} KB`);
  out(statSync(join(ROOT, coreFile)).size <= statSync(join(ROOT, fullFile)).size * 0.7,
    'core Allo cut is at least 30% smaller than the full cut',
    `${(statSync(join(ROOT, coreFile)).size / 1024).toFixed(1)} KB vs ${(statSync(join(ROOT, fullFile)).size / 1024).toFixed(1)} KB`);
  out(JSON.stringify(manifest.core.weightRange) === '[400,700]', 'core weight axis is limited to the interface range', JSON.stringify(manifest.core.weightRange));
  const gsub = new Set(manifest.core.features?.GSUB ?? []);
  const gpos = new Set(manifest.core.features?.GPOS ?? []);
  out(['case', 'liga', 'ss02', 'tnum', 'zero'].every((feature) => gsub.has(feature)) && gpos.has('kern'),
    'core Allo keeps the interface OpenType features',
    `GSUB=${[...gsub].sort().join(',') || 'none'} GPOS=${[...gpos].sort().join(',') || 'none'}`);
}

const html = read('index.html');
const typography = read('public/typography.css');
out(html.includes('/fonts/allo-crisp-core.woff2'), 'the page preloads the core Allo cut');
out(!html.includes('/fonts/allo-crisp.woff2"'), 'the page does not preload the full Allo cut');
out(typography.includes('/fonts/allo-crisp-core.woff2'), 'the core face is wired into typography.css');
out(typography.includes('/fonts/allo-crisp.woff2'), 'the full fallback face remains wired into typography.css');
const fontFaces = [...typography.matchAll(/@font-face\s*\{([\s\S]*?)\}/g)].map((match) => match[1]);
const coreFace = fontFaces.find((block) => /font-family:\s*"Allo";/.test(block) && block.includes('/fonts/allo-crisp-core.woff2'));
const fullFace = fontFaces.find((block) => /font-family:\s*"Allo Full";/.test(block) && block.includes('/fonts/allo-crisp.woff2'));
out(typography.includes('--st-font-sans: "Allo", "Allo Full",'), 'the interface font stack falls back from core Allo to full Allo');
out(!!coreFace && /font-weight:\s*400 700;/.test(coreFace), 'the normal Allo core face is limited to interface weights');
out(!!fullFace && /font-weight:\s*100 900;/.test(fullFace), 'the full Allo fallback keeps the complete weight range');
out(!fontFaces.some((block) => /font-family:\s*"Allo";/.test(block) && block.includes('/fonts/allo-crisp.woff2')), 'full Allo is not redeclared in the core family');

const expandRanges = (ranges) => {
  const coverage = new Set();
  for (const [start, end] of ranges ?? []) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) continue;
    for (let cp = start; cp <= end; cp++) coverage.add(cp);
  }
  return coverage;
};

function copyGlyphs(file) {
  let source = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // Copy may write punctuation as a JavaScript unicode escape. Decode before
  // scanning: the browser paints U+2019, not the seven ASCII characters of
  // the escape sequence.
  source = source
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
  if (file.endsWith('.ts')) {
    // Keys are ASCII; string values are where interface copy lives. Scanning
    // literals avoids comments and decorative box-drawing in source comments.
    const glyphs = new Set();
    for (const match of source.matchAll(/(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
      for (const ch of match[2]) glyphs.add(ch.codePointAt(0));
    }
    return glyphs;
  }
  return new Set([...source].map((ch) => ch.codePointAt(0)));
}

if (manifest && coreExists) {
  const coreCoverage = expandRanges(manifest.core.coverageRanges);
  const fullCoverage = expandRanges(manifest.full.coverageRanges);
  const copyFiles = ['src/lib/messages/en.ts', 'src/lib/messages/status.generated.ts', 'index.html'];
  const missing = [];
  for (const file of copyFiles) {
    for (const cp of copyGlyphs(file)) {
      // ASCII controls are not glyphs. Anything Allo never painted at all is
      // fallback text in both the old and new loading design, not coverage lost.
      if (cp < 0x20 || !fullCoverage.has(cp)) continue;
      if (!coreCoverage.has(cp)) missing.push(`${file}: U+${cp.toString(16).toUpperCase()} ${String.fromCodePoint(cp)}`);
    }
  }
  out(missing.length === 0, 'static interface copy is covered by the preloaded core cut', missing.slice(0, 8).join('; '));
}

console.log(`\n[verify-font-subsets] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
