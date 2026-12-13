import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');
const legal = read('src/views/Legal.tsx');
const seo = read('scripts/seo-routes.mjs');
const docs = read('src/views/Docs.tsx');
const faq = JSON.parse(read('src/views/docs-faq.json'));
const built = process.argv.includes('--built');

for (const page of ['privacy', 'terms']) {
  const path = `src/views/${page}-content.html`;
  const content = read(path);
  assert(legal.includes(`'./${page}-content.html?raw'`), `${page}: React uses the shared policy`);
  assert(seo.includes(`readFileSync('${path}', 'utf8')`), `${page}: no-JS uses the shared policy`);
  const ids = [...content.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, `${page}: unique anchor IDs`);
  const headings = [...content.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)];
  assert.equal(headings.length, 6, `${page}: every indexed section has a heading`);
  for (const [, id, title] of headings) {
    assert(legal.includes(`'${title}'`), `${page}: heading matches the index`);
    assert(ids.includes(id.replace(/-title$/, '')), `${page}: index target exists`);
  }
  if (built) assert(read(`dist/seo/${page}.html`).includes(content), `${page}: deployed HTML contains the exact policy`);
}

assert(legal.includes('lang="en" dir="ltr"'), 'Legal has English reading semantics');
assert(legal.includes('<ReadingLanguageNote />'), 'Legal discloses untranslated copy');
assert(docs.includes('lang="en" dir="ltr"'), 'Docs has English reading semantics');
assert(docs.includes('<ReadingLanguageNote />'), 'Docs discloses untranslated copy');
assert(docs.includes("import docsFaq from './docs-faq.json'"), 'React reads the canonical FAQ');
assert(seo.includes("readFileSync('src/views/docs-faq.json', 'utf8')"), 'FAQ structured data reads the same source');
assert(new Set(faq.map(item => item.question)).size === faq.length, 'FAQ questions are unique');
for (const { question, answer } of faq) {
  assert(question && answer, 'FAQ has a question and answer');
  if (built) {
    const html = read('dist/seo/docs.html');
    assert(html.includes(`<h3>${question}</h3>`), 'FAQ is visible without JavaScript');
    assert(html.includes(`<p>${answer}</p>`), 'Visible FAQ answer matches structured data');
  }
}
for (const id of ['spaces', 'hop', 'api']) {
  assert(docs.includes(`id: '${id}'`) && docs.includes(`case '${id}':`), `${id}: reachable Docs chapter`);
}
if (built) assert(read('dist/seo/docs.html').includes('<h2 id="api">'), 'Push API anchor resolves without JavaScript');

const guides = readdirSync('public/guides').filter(file => file.endsWith('.html')).map(file => file.slice(0, -5));
assert(guides.includes('compare-quick-share'), 'Quick Share comparison exists');
for (const name of guides) {
  const html = read(`public/guides/${name}.html`);
  assert.equal([...html.matchAll(/<h1[ >]/g)].length, 1, `${name}: one page title`);
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert(blocks.length, `${name}: crawlable structured data`);
  for (const [, json] of blocks) JSON.parse(json);
  if (name === 'compare-quick-share') {
    const questions = blocks.map(([, json]) => JSON.parse(json)).find(block => block['@type'] === 'FAQPage')?.mainEntity;
    assert(questions?.length, 'Quick Share comparison has FAQ structured data');
    for (const { name: question, acceptedAnswer: { text: answer } } of questions) {
      assert(html.includes(`<h3>${question}</h3>`) && html.includes(`<p>${answer}</p>`), 'Quick Share FAQ is visible verbatim');
    }
    const path = '/guides/compare-quick-share.html';
    for (const file of ['public/guides/index.html', 'public/guides/compare-device-sharing.html', 'public/sitemap.xml']) {
      assert(read(file).includes(path), `${file} links to the Quick Share comparison`);
    }
    if (built) assert(read(`dist${path}`).includes('<h1>ShareTexts vs Quick Share — Which Should You Use?</h1>'));
  }
  if (name === 'hop-linked-devices') {
    const questions = blocks.map(([, json]) => JSON.parse(json)).find(block => block['@type'] === 'FAQPage')?.mainEntity;
    assert(questions?.length === 6, 'Hop guide has six FAQ entries');
    for (const { name: question, acceptedAnswer: { text: answer } } of questions) {
      assert(html.includes(`<h3>${question}</h3>`) && html.includes(`<p>${answer}</p>`), 'Hop FAQ is visible verbatim');
    }
    for (const text of ['four emoji', '190 MiB', '30 days', 'not a backup', 'not a way to send to anyone later']) {
      assert(html.toLowerCase().includes(text.toLowerCase()), `Hop guide states: ${text}`);
    }
    const path = '/guides/hop-linked-devices.html';
    for (const file of ['public/guides/index.html', 'public/guides/how-it-works.html', 'public/guides/security.html', 'public/sitemap.xml', 'public/llms.txt']) {
      assert(read(file).includes(path), `${file} links to the Hop guide`);
    }
  }
  if (name === 'security') {
    for (const text of ['4 GiB', '190 MiB', '64 participant seats', '512 KiB', '90 MiB', '256 MiB', '500 item rows', 'Both devices must join']) {
      assert(html.includes(text), `security guide publishes verified limit: ${text}`);
    }
  }
  for (const [, id] of html.matchAll(/href="\/docs#([^"]+)"/g)) {
    assert(docs.includes(`id: '${id}'`), `${name}: Docs link resolves to a chapter`);
  }
}
console.log(`[verify-reading-content] legal sources, anchor targets, language, FAQ parity, and ${guides.length} guide contracts passed${built ? ' (including built HTML)' : ''}`);
