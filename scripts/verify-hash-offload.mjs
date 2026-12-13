#!/usr/bin/env node
/**
 * verify-hash-offload — large-file checksums must not occupy the main thread.
 * WebCrypto rejects Blob input in Chromium, so the streaming SHA-256 fallback
 * historically ran its compression rounds in the same event loop as transfer
 * progress rendering and WebSocket writes. This test forces that fallback and
 * proves the hash still matches WebCrypto while no main-thread compression
 * round runs.
 */
import { launchBrowser, URL, gotoPage } from './lib.mjs';

const browser = await launchBrowser();
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));

let result;
try {
  await gotoPage(page, URL, { waitUntil: 'domcontentloaded' });
  result = await page.evaluate(async () => {
    const bytes = new Uint8Array(2 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
    const expectedBuffer = await crypto.subtle.digest('SHA-256', bytes.buffer);
    const expected = [...new Uint8Array(expectedBuffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');

    const nativeDigest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (algorithm, data) => {
      if (data instanceof Blob) return Promise.reject(new TypeError('forced Blob fallback'));
      return nativeDigest(algorithm, data);
    };

    const { Sha256Stream } = await import('/src/lib/sha256.ts');
    let mainThreadCompressions = 0;
    const nativeCompress = Sha256Stream.prototype.compress;
    Sha256Stream.prototype.compress = function (block) {
      mainThreadCompressions++;
      return nativeCompress.call(this, block);
    };

    const { sha256Hex } = await import('/src/lib/session/fileIntegrity.ts');
    const actual = await sha256Hex(new Blob([bytes], { type: 'application/octet-stream' }));
    return { actual, expected, mainThreadCompressions };
  });
} finally {
  await browser.close().catch(() => {});
}

const checks = [
  ['checksum fallback remains byte-exact SHA-256', result?.actual === result?.expected, result?.actual],
  ['streaming checksum compression stays off the main thread', result?.mainThreadCompressions === 0, `mainThreadCompressions=${result?.mainThreadCompressions}`],
  ['no page errors', errors.length === 0, errors.slice(0, 2).join(' | ')],
];
let failed = 0;
for (const [name, ok, detail] of checks) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
}
if (failed) process.exit(1);
console.log(`verify-hash-offload: ${checks.length}/${checks.length} passed`);
