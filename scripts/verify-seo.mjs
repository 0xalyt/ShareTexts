/**
 * verify-seo.mjs — F20 SEO/AEO/GEO verification.
 *
 * Asserts what CRAWLERS see (raw HTML over HTTP, no JS) and what USERS get
 * (the same URLs in a real browser, JS on). Run against a production build:
 *
 *   npm run build
 *   node scripts/start-dist.mjs   (or NODE_ENV=production PORT=… node dist/server.cjs)
 *   URL=http://localhost:3012 node scripts/verify-seo.mjs
 *
 * Checks per route (/, /docs, /privacy, /terms, /about, /nonexistent-404):
 *   HTTP status, <title>, description (present, ≤ 200 chars), canonical,
 *   exactly one H1 (except /about which owns its own), landmark elements,
 *   OG/Twitter tags, valid JSON-LD, and internal <a href> links in the RAW
 *   response — never document.body after React hydrates. Also asserts the
 *   /docs FAQ JSON-LD text matches the visible FAQ text verbatim.
 */

import { chromium } from 'playwright';

// PROD serving model by default (3013): the audit asserts real 404 status,
// noindex on the 404 page, static FAQPage JSON-LD and route-correct
// canonicals — things only the built server emits (the dev SPA fallback
// answers unknown routes with 200 + shell). The old 3012 default is gone;
// 114/114 verified against 3013 after `npm run build`.
const BASE = process.env.URL || 'http://localhost:3013';
const ORIGIN = 'https://sharetexts.online';

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

async function get(path) {
  const res = await fetch(BASE + path, { redirect: 'manual' });
  const html = await res.text();
  return { status: res.status, html, robots: res.headers.get('x-robots-tag') };
}

const meta = (html, key) =>
  html.match(new RegExp(`<meta[^>]*(?:name|property)="${key}"[^>]*content="([^"]*)"`, 'i'))?.[1] ??
  html.match(new RegExp(`<meta[^>]*content="([^"]*)"[^>]*(?:name|property)="${key}"`, 'i'))?.[1] ?? null;

function parseLd(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(m => { try { return JSON.parse(m[1]); } catch { return null; } })
    .filter(Boolean);
}

const count = (html, re) => (html.match(re) || []).length;

function auditRoute(name, path, { expectStatus = 200, expectH1 = true, expectCanonical = true, expectLd = true, expectAboutLink = true } = {}) {
  return async () => {
    console.log(`\n[${name}] ${path}`);
    const { status, html } = await get(path);
    ok('HTTP status', status === expectStatus, `got ${status}, want ${expectStatus}`);

    if (expectStatus !== 200) {
      ok('404 page is noindex', meta(html, 'robots')?.includes('noindex'), String(meta(html, 'robots')));
      ok('404 page offers ways forward', html.includes('href="/"') && html.includes('href="/docs"') && html.includes('href="/guides">browse the sharing guides</a>'));
      return;
    }

    const title = html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    ok('title present & unique', title.length > 10 && title.includes('ShareTexts'), title);
    const desc = meta(html, 'description') ?? '';
    ok('description present', desc.length > 50, `${desc.length} chars`);
    ok('description ≤ 200 chars', desc.length <= 200, `${desc.length} chars`);
    if (expectCanonical) {
      ok('canonical is absolute & route-correct', (html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? '') === ORIGIN + (path === '/' ? '/' : path));
    }
    ok('robots meta allows indexing', (meta(html, 'robots') ?? 'index') .includes('index') && !meta(html, 'robots')?.includes('noindex'), String(meta(html, 'robots')));

    if (expectH1) ok('exactly one H1', count(html, /<h1[\s>]/g) === 1, String(count(html, /<h1[\s>]/g)));
    ok('has <main>', count(html, /<main[\s>]/g) >= 1);
    ok('has <header>', count(html, /<header[\s>]/g) >= 1);

    ok('og:title', !!meta(html, 'og:title'));
    ok('og:description', !!meta(html, 'og:description'));
    ok('og:image absolute', (meta(html, 'og:image') ?? '').startsWith('https://'));
    ok('twitter:card', !!meta(html, 'twitter:card'));

    const ld = parseLd(html);
    if (expectLd) ok('JSON-LD present & parses', ld.length >= 1);
    const internalLinks = [...html.matchAll(/href="(\/[^"]*)"/g)].map(m => m[1]);
    ok('internal links in raw HTML', internalLinks.length >= 3, String(internalLinks.length));
    if (expectAboutLink) ok('About link reachable in raw HTML', html.includes('href="/about"'));
  };
}

// --- Route audits (raw HTML) -------------------------------------------------
const audits = [
  auditRoute('HOME', '/'),
  auditRoute('DOCS', '/docs'),
  auditRoute('PRIVACY', '/privacy'),
  auditRoute('TERMS', '/terms'),
  auditRoute('ABOUT (static guide)', '/about', { expectLd: false, expectAboutLink: false }),
  auditRoute('404', '/this-page-does-not-exist', { expectStatus: 404, expectH1: false, expectCanonical: false }),
];

// --- Entity-graph & FAQ honesty checks (raw HTML) ----------------------------
async function entityChecks() {
  console.log('\n[ENTITY GRAPH] /');
  const { html } = await get('/');
  const graph = parseLd(html).flatMap(ld => ld['@graph'] ?? [ld]);
  const byType = t => graph.filter(n => n['@type'] === t);
  const org = byType('Organization')[0];
  const app = byType('WebApplication')[0];
  const site = byType('WebSite')[0];
  ok('Organization exists', !!org);
  ok('WebApplication exists', !!app);
  ok('WebSite exists', !!site);
  // P7: the repository link came out of the product. x.com is the only
  // profile the product advertises, so sameAs carries exactly one URL and a
  // GitHub entry reappearing here is a failure.
  ok('sameAs = the one verified profile only (x.com, no GitHub)', JSON.stringify(org?.sameAs) === JSON.stringify(['https://x.com/0xalyt']), JSON.stringify(org?.sameAs));
  ok('no GitHub URL in the document JSON-LD', !JSON.stringify(graph).toLowerCase().includes('github'));
  ok('app publisher → Organization @id', app?.publisher?.['@id'] === 'https://sharetexts.online/#organization');
  ok('no AggregateRating anywhere', JSON.stringify(graph).includes('AggregateRating') === false);
  ok('no ContactPoint anywhere', JSON.stringify(graph).includes('ContactPoint') === false);
  ok('brand name consistent', org?.name === 'ShareTexts' && app?.name === 'ShareTexts' && site?.name === 'ShareTexts');
}

async function faqHonestyCheck() {
  console.log('\n[FAQ HONESTY] /docs');
  const { html } = await get('/docs');
  const faq = parseLd(html).flatMap(ld => ld['@graph'] ?? [ld]).find(n => n['@type'] === 'FAQPage');
  ok('FAQPage JSON-LD on /docs', !!faq);
  if (!faq) return;
  const phoneToComputer = faq.mainEntity.find(q => q.name === 'How do I transfer files from my phone to my computer without an app?');
  ok('FAQ answers how to transfer files from a phone to a computer without an app', !!phoneToComputer);
  const llms = await get('/llms.txt');
  ok('llms.txt repeats the phone-to-computer FAQ answer', !!phoneToComputer && llms.html.includes(phoneToComputer.acceptedAnswer.text));
  const iphoneToWindows = faq.mainEntity.find(q => q.name === 'Can I send a file from iPhone to Windows without installing an app?');
  ok('llms.txt repeats the iPhone-to-Windows FAQ answer', !!iphoneToWindows && llms.html.includes(iphoneToWindows.acceptedAnswer.text));
  const strip = s => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  let matched = 0;
  for (const q of faq.mainEntity) {
      const pattern = new RegExp(`<h3>\\s*${q.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/h3>\\s*<p>\\s*${strip(q.acceptedAnswer.text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/p>`);
    if (pattern.test(html)) matched++;
    else console.log(`    ✗ no visible match for: ${q.name}`);
  }
  ok(`every FAQ JSON-LD answer is visible verbatim (${matched}/${faq.mainEntity.length})`, matched === faq.mainEntity.length);
}

async function guideLinkContrast(browser) {
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, javaScriptEnabled: false });
    try {
      for (const guide of ['compare-device-sharing', 'quick-share-alternative']) {
        await page.goto(`${BASE}/guides/${guide}.html`);
        const ratios = await page.locator('article p a, article li a').evaluateAll(links => {
          const rgb = value => value.match(/[\d.]+/g).map(Number);
          const luminance = values => values.slice(0, 3).reduce((sum, value, i) => {
            const x = value / 255;
            return sum + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
          }, 0);
          return links.map(link => {
            let background = [255, 255, 255];
            const layers = [];
            for (let el = link; el; el = el.parentElement) layers.unshift(rgb(getComputedStyle(el).backgroundColor));
            for (const [r, g, b, alpha = 1] of layers) {
              background = [r, g, b].map((value, i) => value * alpha + background[i] * (1 - alpha));
            }
            const a = luminance(rgb(getComputedStyle(link).color));
            const b = luminance(background);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          });
        });
        const min = Math.min(...ratios);
        ok(`${guide}: inline links meet WCAG AA in ${colorScheme} mode`, ratios.length > 0 && min >= 4.5, `${min.toFixed(2)}:1 minimum`);
      }
    } finally {
      await page.close();
    }
  }
}

// --- Browser pass: the same URLs must still work for real users --------------
async function browserChecks() {
  console.log('\n[BROWSER] JS-on hydration & rendering');
  const browser = await chromium.launch();
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const requests = new Set();
  page.on('request', request => requests.add(new URL(request.url()).pathname));
  // When a production bundle is served on localhost it dials the REMOTE
  // worker (VITE_SIGNALING_URL baked at build time), which rejects localhost
  // origins with 403 on /stats and /api/event. That is documented env noise
  // (see .freebuff/run.md) — on the real origin it does not happen. CSP
  // violations and real JS errors still fail the run.
  const WORKER_NOISE = /sharetext-signaling\.alighttt\.workers\.dev/;
  page.on('pageerror', e => { if (!WORKER_NOISE.test(String(e))) errors.push(String(e)); });
  page.on('console', m => { if (m.type() === 'error' && !WORKER_NOISE.test(m.text()) && !/Failed to load resource.*403/.test(m.text())) errors.push(m.text()); });

  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  const homeH1s = await page.locator('h1').count();
  const heroHeading = page.getByRole('heading', { level: 1, name: /send anything to your other device/i });
  ok('home renders one H1 with an accessible device-sharing name', homeH1s === 1 && await heroHeading.count() === 1, `${homeH1s} h1(s)`);
  ok('home boots interactive (Send button)', await page.getByRole('button', { name: 'Send' }).first().isVisible().catch(() => false));
  ok('cold English home requests only the Latin cut of the regular Allo font',
    requests.has('/fonts/allo-crisp-latin.woff2') && !requests.has('/fonts/allo-crisp.woff2'));
  const requestedSpace = () => [...requests].some(path => /^\/assets\/SpaceView-.*\.js$/.test(path));
  ok('home does not request the Space UI before opening it', !requestedSpace());
  await page.getByTestId('home-tools-toggle').click();
  const spaceRequest = page.waitForRequest(request => /^\/assets\/SpaceView-.*\.js$/.test(new URL(request.url()).pathname), { timeout: 5000 }).catch(() => null);
  await page.getByTestId('home-space').click();
  ok('opening the Space chooser warms the forms before choosing one', !!await spaceRequest);
  const directJoin = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const directRequest = directJoin.waitForRequest(request => /^\/assets\/SpaceView-.*\.js$/.test(new URL(request.url()).pathname), { timeout: 5000 }).catch(() => null);
  await directJoin.goto(BASE + '/space/join', { waitUntil: 'domcontentloaded' });
  const spaceJoin = await directJoin.getByTestId('space-join-code-input').waitFor({ timeout: 5000 }).then(() => true, () => false);
  ok('direct Space join loads and renders the deferred form', spaceJoin && !!await directRequest);
  await directJoin.close();

  await page.goto(BASE + '/docs', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const docsH1 = await page.locator('h1').first().textContent().catch(() => '');
  ok('docs route renders the React Docs view', docsH1.includes('Move something to your other device'), String(docsH1));

  for (const height of [900, 1713]) {
    await page.setViewportSize({ width: 1440, height });
    for (const route of ['/privacy', '/terms']) {
      await page.goto(BASE + route, { waitUntil: 'networkidle' });
      const links = page.locator('.legal-sidebar .reading-nav-link');
      await links.first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const firstSection = await page.locator('.legal-section').first().elementHandle();
      const targets = await links.evaluateAll(items => items.map(item => item.getAttribute('href')));
      for (const target of targets) {
        await page.locator(`.legal-sidebar a[href="${target}"]`).click();
        const current = await page.waitForFunction(href => {
          return document.querySelector('.legal-sidebar [aria-current="location"]')?.getAttribute('href') === href;
        }, target, { timeout: 2000 }).then(() => true, () => false);
        ok(`${route} at ${height}px height marks ${target} current after clicking`, current);
      }
      await page.locator(`.legal-sidebar a[href="${targets[0]}"]`).click();
      await page.evaluate(async () => {
        window.scrollTo(0, 0);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
      const lastIsCurrent = await page.waitForFunction(href => {
        return document.querySelector('.legal-sidebar [aria-current="location"]')?.getAttribute('href') === href;
      }, targets.at(-1), { timeout: 2000 }).then(() => true, () => false);
      ok(`${route} at ${height}px height resumes scroll tracking after a jump`, lastIsCurrent);
      ok(`${route} preserves policy nodes across scroll updates`, await firstSection.evaluate(node => node.isConnected));
      await firstSection.dispose();
    }
  }
  ok('no page errors on home or reading pages', errors.length === 0, errors.slice(0, 2).join(' | '));

  await guideLinkContrast(browser);
  await browser.close();
}

// --- Sitemap & robots ---------------------------------------------------------
async function sitemapAndRobots() {
  console.log('\n[SITEMAP + ROBOTS]');
  const sm = await get('/sitemap.xml');
  ok('sitemap.xml 200', sm.status === 200);
  const locs = [...sm.html.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  ok('sitemap has core routes', ['/','/docs','/about','/privacy','/terms'].every(p => locs.includes(ORIGIN + p)), locs.join(','));
  ok('sitemap URLs absolute', locs.every(u => u.startsWith('https://')));
  ok('no session routes in sitemap', locs.every(u => !/\/(s|space|room)\//.test(u)));
  const mismatches = (await Promise.all(locs.map(async url => {
    if (!url.startsWith(ORIGIN + '/')) return url;
    const page = await get(url.slice(ORIGIN.length));
    const canonical = page.html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    return page.status === 200 && canonical === url ? null : url;
  }))).filter(Boolean);
  ok('every sitemap URL returns 200 with a matching canonical', mismatches.length === 0, mismatches.join(', '));
  const comparisons = ['/guides/quick-share-alternative.html', '/guides/compare-device-sharing.html'];
  const [guides, llms] = await Promise.all([get('/guides'), get('/llms.txt')]);
  ok('both comparisons are discoverable from guides and the sitemap',
    comparisons.every(path => guides.html.includes(`href="${path}"`) && locs.includes(ORIGIN + path)));
  ok('llms.txt does not name the compared products', !/airdrop|quick[- ]share/i.test(llms.html));
  const rb = await get('/robots.txt');
  ok('robots.txt 200', rb.status === 200);
  ok('robots allows /docs and /about', rb.html.includes('Allow: /docs') && rb.html.includes('Allow: /about'));
  const disallowed = [...rb.html.matchAll(/^Disallow:\s*(\S+)/gim)].map(match => match[1]);
  ok('robots blocks only the API so crawlers can read page indexing directives', disallowed.length === 1 && disallowed[0] === '/api/');
  ok('no bot-specific group overrides the shared rules', JSON.stringify(rb.html.match(/^User-agent: .+$/gm)) === JSON.stringify(['User-agent: *']));
  ok('robots declares sitemap', rb.html.includes('Sitemap: https://sharetexts.online/sitemap.xml'));
  for (const path of ['/s/1234abcd', '/space/join', '/seo/docs.html']) {
    const response = await get(path);
    ok(`${path} returns noindex without changing its status`, response.status === 200 && response.robots === 'noindex');
  }
  ok('canonical docs has no noindex header', (await get('/docs')).robots === null);
}

// --- F21 new content: Temporary Spaces guide + llms.txt ---------------------
async function newContentChecks() {
  console.log('\n[NEW CONTENT] temporary-spaces guide + llms.txt');
  const g = await get('/guides/temporary-spaces.html');
  ok('guide 200', g.status === 200, String(g.status));
  const title = g.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
  ok('guide title mentions Temporary Spaces', title.includes('Temporary Spaces'), title);
  ok('guide canonical route-correct', (g.html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? '') === ORIGIN + '/guides/temporary-spaces.html');
  ok('guide exactly one H1', count(g.html, /<h1[\s>]/g) === 1, String(count(g.html, /<h1[\s>]/g)));
  const ld = parseLd(g.html);
  ok('guide JSON-LD has HowTo + FAQPage', ld.some(n => n['@type'] === 'HowTo') && ld.some(n => n['@type'] === 'FAQPage'));
  const faq = ld.find(n => n['@type'] === 'FAQPage');
  if (faq) {
    const strip = s => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    let matched = 0;
    for (const q of faq.mainEntity) {
      const pattern = new RegExp(`<h3>\\s*${q.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/h3>\\s*<p>\\s*${strip(q.acceptedAnswer.text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/p>`);
      if (pattern.test(g.html)) matched++;
      else console.log(`    ✗ no visible match for: ${q.name}`);
    }
    ok(`guide FAQ visible verbatim (${matched}/${faq.mainEntity.length})`, matched === faq.mainEntity.length);
  }
  const lm = await get('/llms.txt');
  ok('llms.txt 200 & mentions Temporary Spaces', lm.status === 200 && lm.html.includes('Temporary Spaces'));
  ok('llms.txt links the guide', lm.html.includes('/guides/temporary-spaces.html'));
  ok('llms.txt links the phone-to-computer guide', lm.html.includes('/guides/how-to-transfer-files-from-phone-to-computer.html'));
  const sm = await get('/sitemap.xml');
  ok('sitemap lists the guide', sm.html.includes('/guides/temporary-spaces.html'));
  const d = await get('/docs');
  ok('docs shell shows Temporary Space FAQ', d.html.includes('What is a Temporary Space?'));
}

// --- Run ----------------------------------------------------------------------
let failed = false;
for (const audit of audits) { try { await audit(); } catch (e) { failed = true; console.log('  ✗ audit crashed:', e.message); } }
try { await entityChecks(); } catch (e) { failed = true; console.log('  ✗ entity crashed:', e.message); }
try { await faqHonestyCheck(); } catch (e) { failed = true; console.log('  ✗ faq crashed:', e.message); }
try { await newContentChecks(); } catch (e) { failed = true; console.log('  ✗ new-content crashed:', e.message); }
try { await sitemapAndRobots(); } catch (e) { failed = true; console.log('  ✗ sitemap crashed:', e.message); }
try { await browserChecks(); } catch (e) { failed = true; console.log('  ✗ browser crashed:', e.message); }

console.log(`\n=== verify-seo: ${pass} passed, ${fail + (failed ? 1 : 0)} failed ===`);
if (failures.length) console.log(failures.map(f => '  FAIL: ' + f).join('\n'));
process.exit(fail + (failed ? 1 : 0) > 0 ? 1 : 0);
