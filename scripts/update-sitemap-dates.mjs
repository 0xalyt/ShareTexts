#!/usr/bin/env node
/**
 * Regenerate public/sitemap.xml with honest lastmod dates.
 *
 * A date comes from git for a clean tracked source file. If the file is dirty
 * or new in this working tree, its filesystem modification date is the only
 * honest date available before commit. If git history is unavailable (for
 * example in a stripped source archive), lastmod is omitted rather than
 * invented from checkout time.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const ORIGIN = 'https://sharetexts.online';

const generated = (slug) => [`public/guides/${slug}.html`, 'scripts/gen-search-pages.mjs'];
const guide = (name) => [`public/guides/${name}`];

/** loc, content sources, changefreq, priority */
const ROUTES = [
  ['/', ['index.html', 'src/views/SingleScreenApp.tsx', 'src/lib/messages/en.ts'], 'monthly', '1.0'],
  ['/docs', ['src/views/Docs.tsx', 'src/views/docs-faq.json'], 'monthly', '0.8'],
  ['/privacy', ['src/views/privacy-content.html'], 'yearly', '0.5'],
  ['/terms', ['src/views/terms-content.html'], 'yearly', '0.4'],
  ['/about', ['src/views/about-content.html'], 'monthly', '0.7'],
  ['/changelog', ['src/views/changelog-content.html'], 'monthly', '0.4'],
  ['/guides', guide('index.html'), 'monthly', '0.7'],
  ['/guides/how-it-works.html', guide('how-it-works.html'), 'monthly', '0.9'],
  ['/guides/security.html', guide('security.html'), 'monthly', '0.7'],
  ['/guides/hop-linked-devices.html', guide('hop-linked-devices.html'), 'monthly', '0.8'],
  ['/guides/compare-device-sharing.html', guide('compare-device-sharing.html'), 'monthly', '0.8'],
  ['/guides/compare-pairdrop.html', guide('compare-pairdrop.html'), 'monthly', '0.7'],
  ['/guides/compare-localsend.html', guide('compare-localsend.html'), 'monthly', '0.7'],
  ['/guides/compare-quick-share.html', guide('compare-quick-share.html'), 'monthly', '0.7'],
  ['/guides/compare-cloud.html', guide('compare-cloud.html'), 'monthly', '0.7'],
  ['/guides/compare-whatsapp.html', guide('compare-whatsapp.html'), 'monthly', '0.7'],
  ['/guides/how-to-transfer-files-between-devices.html', guide('how-to-transfer-files-between-devices.html'), 'monthly', '0.9'],
  ['/guides/send-a-file-without-an-account.html', guide('send-a-file-without-an-account.html'), 'monthly', '0.8'],
  ['/guides/how-to-transfer-files-from-phone-to-computer.html', guide('how-to-transfer-files-from-phone-to-computer.html'), 'monthly', '0.8'],
  ['/guides/how-to-transfer-files-from-computer-to-phone.html', guide('how-to-transfer-files-from-computer-to-phone.html'), 'monthly', '0.8'],
  ['/guides/send-text-between-devices.html', guide('send-text-between-devices.html'), 'monthly', '0.7'],
  ['/guides/share-clipboard-between-phone-and-pc.html', guide('share-clipboard-between-phone-and-pc.html'), 'monthly', '0.7'],
  ['/guides/transfer-photos-without-an-app.html', guide('transfer-photos-without-an-app.html'), 'monthly', '0.7'],
  ['/guides/browser-file-transfer.html', guide('browser-file-transfer.html'), 'monthly', '0.7'],
  ['/guides/privacy.html', guide('privacy.html'), 'monthly', '0.7'],
  ['/guides/supported-devices.html', guide('supported-devices.html'), 'monthly', '0.6'],
  ['/guides/temporary-spaces.html', guide('temporary-spaces.html'), 'monthly', '0.9'],
  ['/guides/troubleshooting.html', guide('troubleshooting.html'), 'monthly', '0.6'],
  ['/iphone-to-windows', generated('iphone-to-windows'), 'monthly', '0.9'],
  ['/android-to-iphone', generated('android-to-iphone'), 'monthly', '0.9'],
  ['/windows-to-iphone', generated('windows-to-iphone'), 'monthly', '0.9'],
  ['/android-to-mac', generated('android-to-mac'), 'monthly', '0.9'],
  ['/android-to-linux', generated('android-to-linux'), 'monthly', '0.9'],
  ['/phone-to-laptop-without-cable', generated('phone-to-laptop-without-cable'), 'monthly', '0.9'],
  ['/snapdrop-alternative', generated('snapdrop-alternative'), 'monthly', '0.9'],
  ['/browser-sharing', generated('browser-sharing'), 'monthly', '0.9'],
];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

let gitAvailable = true;
try {
  git(['rev-parse', '--is-inside-work-tree']);
} catch {
  gitAvailable = false;
}

// Two git calls total: one working-tree status, then one newest-first path
// history. Spawning git twice per sitemap route made every Windows build pay
// for dozens of process starts even when nothing had changed.
const dirtyFiles = new Set();
const committedDates = new Map();
if (gitAvailable) {
  try {
    for (const line of git(['status', '--porcelain']).split(/\r?\n/)) {
      if (!line) continue;
      const file = line.slice(3).split(' -> ').at(-1);
      if (file) dirtyFiles.add(file);
    }
    let date = null;
    for (const line of git(['log', '--format=%cs', '--name-only', '--diff-filter=AM', '--']).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        date = trimmed;
      } else if (trimmed && date && !committedDates.has(trimmed)) {
        committedDates.set(trimmed, date);
      }
    }
  } catch {
    gitAvailable = false;
    dirtyFiles.clear();
    committedDates.clear();
  }
}

function sourceDate(file) {
  if (!fs.existsSync(file) || !gitAvailable) return null;
  if (dirtyFiles.has(file)) return fs.statSync(file).mtime.toISOString().slice(0, 10);
  return committedDates.get(file) || null;
}

function latestDate(files) {
  const dates = files.map(sourceDate).filter(Boolean).sort();
  return dates.at(-1) || null;
}

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${ROUTES.map(([path, sources, changefreq, priority]) => {
  const lastmod = latestDate(sources);
  return `  <url>
    <loc>${ORIGIN}${path}</loc>
${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ''}    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>`;
}).join('\n')}
</urlset>
`;

fs.writeFileSync('public/sitemap.xml', xml);
console.log(`wrote public/sitemap.xml (${ROUTES.length} URLs${gitAvailable ? '' : '; git unavailable, lastmod omitted'})`);
