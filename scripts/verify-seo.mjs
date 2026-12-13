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
  return { status: res.status, html };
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
      ok('404 page offers ways forward', html.includes('href="/"') && html.includes('href="/docs"'));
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
  console.log('\n[FAQ HONESTY] / and /docs');
  const home = await get('/');
  const homeFaqs = parseLd(home.html).flatMap(ld => ld['@graph'] ?? [ld]).filter(n => n['@type'] === 'FAQPage');
  const homeFaq = homeFaqs[0];
  ok('exactly one FAQPage JSON-LD node on /', homeFaqs.length === 1, String(homeFaqs.length));
  if (homeFaq) {
    const matchedHome = visibleFaqMatches(home.html, homeFaq);
    ok(`every homepage FAQ answer is visible verbatim (${matchedHome}/${homeFaq.mainEntity.length})`, matchedHome === homeFaq.mainEntity.length);
  }
  const { html } = await get('/docs');
  const faqs = parseLd(html).flatMap(ld => ld['@graph'] ?? [ld]).filter(n => n['@type'] === 'FAQPage');
  const faq = faqs[0];
  ok('exactly one FAQPage JSON-LD node on /docs', faqs.length === 1, String(faqs.length));
  if (!faq) return;
  const strip = s => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  let matched = 0;
  for (const q of faq.mainEntity) {
      const pattern = new RegExp(`<h3>\\s*${q.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/h3>\\s*<p>\\s*${strip(q.acceptedAnswer.text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/p>`);
    if (pattern.test(html)) matched++;
    else console.log(`    ✗ no visible match for: ${q.name}`);
  }
  ok(`every docs FAQ JSON-LD answer is visible verbatim (${matched}/${faq.mainEntity.length})`, matched === faq.mainEntity.length);
}

async function guideLinkContrast(browser) {
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, javaScriptEnabled: false });
    try {
      for (const guide of ['send-a-file-without-an-account', 'compare-quick-share']) {
        await page.goto(`${BASE}/guides/${guide}.html`);
        const ratios = await page.locator('article p a, article li a, article td a').evaluateAll(links => {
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
        const result = ratios.length ? `${min.toFixed(2)}:1 minimum` : 'no prose links found';
        ok(`${guide}: inline links meet WCAG AA in ${colorScheme} mode (${result})`, ratios.length > 0 && min >= 4.5);
      }
    } finally {
      await page.close();
    }
  }
}

async function readingFontStability(browser) {
  for (const path of ['/docs', '/changelog', '/iphone-to-windows']) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    let releaseFont;
    const fontGate = new Promise(resolve => { releaseFont = resolve; });
    try {
      await page.route('**/*', async route => {
        if (route.request().resourceType() === 'script') return route.abort();
        if (/^\/fonts\/allo-crisp(?:-core)?\.woff2$/.test(new URL(route.request().url()).pathname)) await fontGate;
        return route.continue();
      });
      await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
      const geometry = () => page.locator('main :is(h1,h2,p,li)').evaluateAll(elements =>
        elements.map(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const { y, height } = range.getBoundingClientRect();
          return [y, height];
        }));
      await page.waitForFunction(() => document.fonts.status === 'loading');
      await page.waitForTimeout(200);
      const before = await geometry();
      releaseFont();
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const after = await geometry();
      ok(`${path}: a late font does not reflow readable content`, before.length > 0 && JSON.stringify(before) === JSON.stringify(after));
    } finally {
      releaseFont();
      await page.close();
    }
  }
}

async function readingShellContinuity(browser) {
  for (const [path, chunk, content] of [
    ['/docs', 'Docs', '#docs-content'],
    ['/changelog', 'Changelog', '#changelog-content'],
  ]) {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    let releaseChunk;
    let markRequested;
    const gate = new Promise(resolve => { releaseChunk = resolve; });
    const requested = new Promise(resolve => { markRequested = resolve; });
    try {
      await page.route(new RegExp(`/assets/${chunk}-[^/]+\\.js$`), async route => {
        markRequested();
        await gate;
        await route.continue();
      });
      await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
      let timer;
      await Promise.race([requested, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`No ${chunk} chunk requested`)), 5000);
      })]).finally(() => clearTimeout(timer));
      await page.waitForTimeout(450);
      const shellVisible = await page.locator('.st-seo h1').isVisible();
      releaseChunk();
      await page.locator(content).waitFor({ timeout: 5000 });
      ok(`${path}: readable HTML stays visible until the route is ready`, shellVisible);
    } finally {
      releaseChunk();
      await page.close();
    }
  }
}

// --- Browser pass: the same URLs must still work for real users --------------
async function browserChecks() {
  console.log('\n[BROWSER] JS-on hydration & rendering');
  const browser = await chromium.launch();
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // When a production bundle is served on localhost it dials the REMOTE
  // worker (VITE_SIGNALING_URL baked at build time), which rejects localhost
  // origins with 403 on /stats and /api/event. That is documented env noise
  // (see .freebuff/run.md) — on the real origin it does not happen. CSP
  // violations and real JS errors still fail the run.
  const WORKER_NOISE = /sharetext-signaling\.alighttt\.workers\.dev/;
  page.on('pageerror', e => { if (!WORKER_NOISE.test(String(e))) errors.push(String(e)); });
  page.on('console', m => { if (m.type() === 'error' && !WORKER_NOISE.test(m.text()) && !/Failed to load resource.*403/.test(m.text())) errors.push(m.text()); });

  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  // The hero H1 types a rotating noun into "Share ___", and every word is
  // decorative: its single accessible sentence is the sr-only line. The old
  // assertion looked for "Move anything", copy the hero stopped using, so it
  // failed on a page that was correct. Assert the heading the page really has:
  // exactly one h1, and the accessible sentence names the product's job.
  const homeH1s = await page.locator('h1').allTextContents();
  const homeH1 = (homeH1s[0] || '').replace(/\s+/g, ' ').trim();
  ok('home renders hero H1', homeH1s.length === 1 && /(?:send|share) anything/i.test(homeH1), `${homeH1s.length} h1(s): “${homeH1.slice(0, 60)}”`);
  ok('home boots interactive (Send button)', await page.getByRole('button', { name: 'Send' }).first().isVisible().catch(() => false));

  await page.goto(BASE + '/docs', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const docsH1 = await page.locator('h1').first().textContent().catch(() => '');
  ok('docs route renders the React Docs view', docsH1.includes('Move something to your other device'), String(docsH1));

  for (const route of WEDGE_GUIDES) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
    const renderedTitle = await page.title();
    const renderedH1 = await page.locator('h1').first().textContent().catch(() => '');
    ok(`${route} browser renders its guide title and H1`, renderedTitle.length > 20 && Boolean(renderedH1), `${renderedTitle} / ${renderedH1}`);
  }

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
  await readingFontStability(browser);
  await readingShellContinuity(browser);
  await browser.close();
}

// --- Cross-ecosystem answer-first guides -------------------------------------
const WEDGE_GUIDES = [
  '/iphone-to-windows',
  '/windows-to-iphone',
  '/android-to-iphone',
  '/android-to-mac',
  '/android-to-linux',
  '/phone-to-laptop-without-cable',
  '/snapdrop-alternative',
  '/browser-sharing',
  '/guides/send-a-file-without-an-account.html',
];

function visibleFaqMatches(html, faq) {
  const strip = value => value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let matched = 0;
  for (const q of faq.mainEntity) {
    const pattern = new RegExp(`<h3>\\s*${escapeRe(q.name)}\\s*<\\/h3>\\s*<p>\\s*${escapeRe(strip(q.acceptedAnswer.text))}\\s*<\\/p>`);
    if (pattern.test(html)) matched++;
  }
  return matched;
}

async function wedgeGuideChecks() {
  console.log('\n[WEDGE GUIDES] cross-ecosystem search pages');
  const titles = new Set();
  const h1s = new Set();
  for (const route of WEDGE_GUIDES) {
    const { status, html } = await get(route);
    ok(`${route} answers 200`, status === 200, String(status));
    const title = html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    const h1 = html.match(/<h1>([^<]*)<\/h1>/)?.[1] ?? '';
    titles.add(title);
    h1s.add(h1);
    ok(`${route} title is specific`, title.length >= 35 && title.length <= 75, `${title.length} chars`);
    ok(`${route} canonical is route-correct`, (html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? '') === ORIGIN + route);
    ok(`${route} exactly one H1`, count(html, /<h1[\s>]/g) === 1, String(count(html, /<h1[\s>]/g)));
    const lead = html.match(/<p class="subtitle">([\s\S]*?)<\/p>/)?.[1]?.replace(/<[^>]+>/g, '') ?? '';
    const words = lead.split(/\s+/).filter(Boolean).length;
    ok(`${route} answer is immediate`, words >= 35 && words <= 70, `${words} words`);
    const lower = html.toLowerCase();
    ok(`${route} explains browser pairing without an account`, lower.includes('browser') && lower.includes('qr code') && lower.includes('six-digit code') && lower.includes('no account'));
    ok(`${route} names candid alternatives`, lower.includes('when sharetexts is not the best choice') && lower.includes('built-in apple sharing') && lower.includes('quick share') && lower.includes('localsend') && lower.includes('cloud storage'));
    ok(`${route} has cluster internal links`, (html.match(/href="\//g) || []).length >= 8);
    const graph = parseLd(html).flatMap(ld => ld['@graph'] ?? [ld]);
    const faq = graph.find(n => n['@type'] === 'FAQPage');
    const crumbs = graph.find(n => n['@type'] === 'BreadcrumbList');
    const howto = graph.find(n => n['@type'] === 'HowTo');
    const article = graph.find(n => n['@type'] === 'TechArticle');
    ok(`${route} has FAQ and breadcrumb JSON-LD`, !!faq && !!crumbs);
    ok(`${route} has honest HowTo and article JSON-LD`, !!howto && !!article && Array.isArray(howto?.step) && howto.step.length >= 4);
    ok(`${route} shows review date and exact constraints`, lower.includes('guide last checked') && lower.includes('exact limits before you start') && lower.includes('190 mib') && lower.includes('90 mib'));
    if (faq) {
      const matched = visibleFaqMatches(html, faq);
      ok(`${route} FAQ schema matches visible answers`, matched === faq.mainEntity.length, `${matched}/${faq.mainEntity.length}`);
    }
    ok(`${route} sitemap entry`, (await get('/sitemap.xml')).html.includes(ORIGIN + route));
  }
  ok('wedge guide titles unique', titles.size === WEDGE_GUIDES.length, `${titles.size}/${WEDGE_GUIDES.length}`);
  ok('wedge guide H1s unique', h1s.size === WEDGE_GUIDES.length, `${h1s.size}/${WEDGE_GUIDES.length}`);
}

// --- Sitemap & robots ---------------------------------------------------------
// Robots groups do not inherit one another's rules: a named crawler uses its
// most specific group and ignores the wildcard group. Parse the small file as
// groups instead of grepping it, so an inviting `Allow: /` for an answer
// crawler cannot accidentally reopen /room/, /space/ or the other sessions.
function parseRobotsGroups(text) {
  const groups = [];
  let agents = [];
  let rules = [];
  let sawRule = false;
  const flush = () => {
    if (agents.length) groups.push({ agents, rules });
    agents = [];
    rules = [];
    sawRule = false;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === 'user-agent') {
      if (sawRule) flush();
      agents.push(value.toLowerCase());
    } else if ((field === 'allow' || field === 'disallow') && agents.length) {
      rules.push(`${field === 'allow' ? 'Allow' : 'Disallow'}: ${value}`);
      sawRule = true;
    }
  }
  flush();
  return groups;
}

function robotsRulesFor(text, agent) {
  const token = agent.toLowerCase();
  const groups = parseRobotsGroups(text);
  const specific = groups.filter(group => group.agents.includes(token));
  const matching = specific.length ? specific : groups.filter(group => group.agents.includes('*'));
  return matching.flatMap(group => group.rules);
}

async function sitemapAndRobots() {
  console.log('\n[SITEMAP + ROBOTS]');
  const sm = await get('/sitemap.xml');
  ok('sitemap.xml 200', sm.status === 200);
  const locs = [...sm.html.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  ok('sitemap has core routes', ['/','/docs','/about','/privacy','/terms'].every(p => locs.includes(ORIGIN + p)), locs.join(','));
  ok('sitemap URLs absolute', locs.every(u => u.startsWith('https://')));
  ok('no session routes in sitemap', locs.every(u => !/\/(s|space|room|connect)\//.test(u)));
  const noAccount = '/guides/send-a-file-without-an-account.html';
  for (const route of ['/', '/guides', '/guides/compare-quick-share.html']) {
    const { html } = await get(route);
    ok(`${route} links to the no-account guide`, html.includes(`href="${noAccount}"`));
    ok(`${route} does not link to the duplicate comparison`, !html.includes('/guides/quick-share-alternative.html'));
  }
  ok('llms.txt links to the canonical no-account guide', (await get('/llms.txt')).html.includes(ORIGIN + noAccount));
  ok('sitemap lists only the existing Quick Share comparison', locs.includes(ORIGIN + '/guides/compare-quick-share.html') && !locs.includes(ORIGIN + '/guides/quick-share-alternative.html'));
  const rb = await get('/robots.txt');
  ok('robots.txt 200', rb.status === 200);
  ok('robots allows /docs and /about', rb.html.includes('Allow: /docs') && rb.html.includes('Allow: /about'));
  const sessionBlocks = ['Disallow: /s/', 'Disallow: /space/', 'Disallow: /room/', 'Disallow: /connect/', 'Disallow: /seo/'];
  const wildcardRules = robotsRulesFor(rb.html, 'ExampleSearchBot');
  ok('robots wildcard group blocks session routes', sessionBlocks.every(rule => wildcardRules.includes(rule)), wildcardRules.join(' | '));
  const answerAgents = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'Claude-Web', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot'];
  ok('robots named answer crawlers keep public access', answerAgents.every(agent => robotsRulesFor(rb.html, agent).includes('Allow: /')));
  ok('robots named answer crawlers cannot crawl session routes', answerAgents.every(agent => {
    const rules = robotsRulesFor(rb.html, agent);
    return sessionBlocks.every(rule => rules.includes(rule));
  }));
  ok('robots declares sitemap', rb.html.includes('Sitemap: https://sharetexts.online/sitemap.xml'));
}

// --- F21 new content: Temporary Spaces guide, Hop guide + llms.txt ----------
async function newContentChecks() {
  console.log('\n[NEW CONTENT] temporary-spaces + hop guides + llms.txt');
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
  const sm = await get('/sitemap.xml');
  ok('sitemap lists the guide', sm.html.includes('/guides/temporary-spaces.html'));
  const d = await get('/docs');
  ok('docs shell shows Temporary Space FAQ', d.html.includes('What is a Temporary Space?'));
  ok('robots still blocks /space/ session routes', (await get('/robots.txt')).html.includes('Disallow: /space/'));

  const hop = await get('/guides/hop-linked-devices.html');
  ok('Hop guide 200', hop.status === 200, String(hop.status));
  const hopTitle = hop.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
  ok('Hop guide title is specific', hopTitle.includes('Hop') && hopTitle.includes('linked devices'), hopTitle);
  ok('Hop guide canonical route-correct', (hop.html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? '') === ORIGIN + '/guides/hop-linked-devices.html');
  ok('Hop guide exactly one H1', count(hop.html, /<h1[\s>]/g) === 1, String(count(hop.html, /<h1[\s>]/g)));
  const hopLd = parseLd(hop.html);
  ok('Hop guide JSON-LD has FAQPage + BreadcrumbList', hopLd.some(n => n['@type'] === 'FAQPage') && hopLd.some(n => n['@type'] === 'BreadcrumbList'));
  const hopFaq = hopLd.find(n => n['@type'] === 'FAQPage');
  if (hopFaq) {
    const matched = visibleFaqMatches(hop.html, hopFaq);
    ok(`Hop FAQ visible verbatim (${matched}/${hopFaq.mainEntity.length})`, matched === hopFaq.mainEntity.length);
  }
  for (const [label, text] of [
    ['four-emoji comparison', 'four emoji'],
    ['browser encryption before upload', 'encrypts each item before upload'],
    ['mailbox metadata honesty', 'delivery metadata'],
    ['30-day lifetime', '30 days'],
    ['190 MiB limit', '190 MiB'],
    ['not a backup', 'not a backup'],
    ['not send-to-anyone-later', 'not a way to send to anyone later'],
  ]) {
    ok(`Hop guide states ${label}`, hop.html.toLowerCase().includes(text.toLowerCase()));
  }
  ok('llms.txt links the Hop guide', lm.html.includes('/guides/hop-linked-devices.html'));
  ok('sitemap lists the Hop guide', sm.html.includes('/guides/hop-linked-devices.html'));
  ok('guide hub links the Hop guide', (await get('/guides')).html.includes('/guides/hop-linked-devices.html'));
  ok('how-it-works links the Hop guide', (await get('/guides/how-it-works.html')).html.includes('/guides/hop-linked-devices.html'));

  const security = await get('/guides/security.html');
  for (const [label, text] of [
    ['live-room 4 GiB cap', '4 GiB'],
    ['Hop 190 MiB cap', '190 MiB'],
    ['Temporary Space 90 MiB direct cap', '90 MiB'],
    ['Temporary Space item cap', '500 item rows'],
    ['participant ceiling wording', '64 participant seats'],
    ['browser/device caveat', 'Browser memory'],
  ]) {
    ok(`security limits table states ${label}`, security.status === 200 && security.html.includes(text));
  }
}

// --- Run ----------------------------------------------------------------------
let failed = false;
for (const audit of audits) { try { await audit(); } catch (e) { failed = true; console.log('  ✗ audit crashed:', e.message); } }
try { await entityChecks(); } catch (e) { failed = true; console.log('  ✗ entity crashed:', e.message); }
try { await faqHonestyCheck(); } catch (e) { failed = true; console.log('  ✗ faq crashed:', e.message); }
try { await newContentChecks(); } catch (e) { failed = true; console.log('  ✗ new-content crashed:', e.message); }
try { await wedgeGuideChecks(); } catch (e) { failed = true; console.log('  ✗ wedge-guide crashed:', e.message); }
try { await sitemapAndRobots(); } catch (e) { failed = true; console.log('  ✗ sitemap crashed:', e.message); }
try { await browserChecks(); } catch (e) { failed = true; console.log('  ✗ browser crashed:', e.message); }

console.log(`\n=== verify-seo: ${pass} passed, ${fail + (failed ? 1 : 0)} failed ===`);
if (failures.length) console.log(failures.map(f => '  FAIL: ' + f).join('\n'));
process.exit(fail + (failed ? 1 : 0) > 0 ? 1 : 0);
