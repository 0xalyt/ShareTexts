// Scan shipped text and generators, not just the landing headline.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) scan(file);
    else if (/\.(?:html|json|webmanifest|xml|txt|ts)$/.test(file)) {
      assert(!/\bairdrop\b/i.test(readFileSync(file, 'utf8')), `Old branding in ${file}`);
    }
  }
}
scan('public');
scan('src/lib/messages');
for (const file of ['README.md', 'index.html', 'scripts/gen-search-pages.mjs', 'scripts/seo-harden.mjs']) {
  assert(!/\bairdrop\b/i.test(readFileSync(file, 'utf8')), `Old branding in ${file}`);
}
assert(!existsSync('public/emoji-apple'), 'Apple artwork must not be distributed');
assert(!readFileSync('public/sw.js', 'utf8').includes('/emoji-apple/'), 'No artwork in offline precache');
if (process.argv.includes('--built')) {
  scan('dist');
  assert(!existsSync('dist/emoji-apple'), 'Apple artwork must not be built');
}
console.log('PASS shipped copy, locales, generators and emoji assets');
