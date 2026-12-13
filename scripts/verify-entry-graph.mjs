#!/usr/bin/env node
// verify-entry-graph — the first-paint document must not preload transfer
// machinery nobody can use before choosing Send/Receive. This is a static
// build-graph gate; browser transfer gates prove the dynamic path still works.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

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
}

console.log(`[verify-entry-graph] ${failures === 0 ? 'GREEN' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
