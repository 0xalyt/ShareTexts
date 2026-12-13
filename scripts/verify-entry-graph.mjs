#!/usr/bin/env node
// verify-entry-graph — the first-paint document must not preload transfer
// machinery nobody can use before choosing Send/Receive. This is a static
// build-graph gate; browser transfer gates prove the dynamic path still works.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

const dist = join(process.cwd(), 'dist');
const htmlPath = join(dist, 'index.html');
let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
};

if (!existsSync(htmlPath)) {
  out(false, 'dist/index.html exists', 'run npm run build first');
} else {
  const html = readFileSync(htmlPath, 'utf8');
  const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  const transportPreload = preloads.find((href) => /\/(?:room-transport|webrtc)-[^/]+\.js$/.test(href));
  out(!transportPreload, 'room transfer protocol is not preloaded before first paint', transportPreload || 'no transfer-protocol preload');

  const assets = join(dist, 'assets');
  const transportChunk = existsSync(assets) && readdirSync(assets).some((file) => /^(?:room-transport|webrtc)-[^/]+\.js$/.test(file));
  out(transportChunk, 'room transfer protocol remains a separately loadable chunk');

  const manifestPath = join(dist, '.vite', 'manifest.json');
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
  const motionFeatures = manifest['src/lib/motionFeatures.ts'];
  out(motionFeatures?.isDynamicEntry === true, 'Motion feature bundle is dynamically loaded');
  const motionFeatureHref = motionFeatures?.file ? `/${motionFeatures.file}` : '';
  out(!motionFeatureHref || !preloads.includes(motionFeatureHref), 'Motion feature bundle stays off the first-paint preload path', motionFeatureHref || 'missing feature bundle');
}

const srcDir = join(ROOT, 'src');
const fullMotionFiles = [];
if (existsSync(srcDir)) {
  for (const entry of readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:ts|tsx)$/.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    const source = readFileSync(file, 'utf8');
    if (/import\s*(?:type\s*)?\{[^}]*\bmotion\b[^}]*\}\s*from\s*['"]motion\/react['"]/.test(source)) {
      fullMotionFiles.push(file.slice(ROOT.length + 1));
    }
  }
}
out(fullMotionFiles.length === 0, 'app components use the lazy m component, not full-motion components', fullMotionFiles.join(', '));

console.log(`[verify-entry-graph] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
