#!/usr/bin/env node
/**
 * verify-value-copy — delivered value must be communicated where users look.
 *
 * The background-continuation capability (verify-background-speed) is invisible
 * to users unless the FAQ answers the question they actually ask. This gate
 * pins three honest facts:
 *   1. the FAQ renders the background-transfer question,
 *   2. the answer exists in every shipped locale (house rule),
 *   3. the answer never overclaims: it must say the tab stays open.
 */
import { readFileSync } from 'node:fs';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const landing = readFileSync('src/components/marketing/LandingSections.tsx', 'utf8');
check(
  'FAQ renders the background-transfer question',
  /home\.faq\.q8/.test(landing) && /home\.faq\.a8/.test(landing),
);

const LOCALES = ['en', 'hi', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'pt-PT', 'zh-Hans', 'zh-Hant'];
for (const locale of LOCALES) {
  let src = '';
  try { src = readFileSync(`src/lib/messages/${locale}.ts`, 'utf8'); } catch { /* pt-PT partial */ }
  if (!src) { check(`${locale} has q8/a8`, locale === 'pt-PT', 'file missing or empty — partial locale exempt'); continue; }
  check(
    `${locale} has q8/a8 copy`,
    /["']home\.faq\.q8["']/.test(src) && /["']home\.faq\.a8["']/.test(src),
  );
}

const en = readFileSync('src/lib/messages/en.ts', 'utf8');
const a8 = en.match(/["']home\.faq\.a8["']:\s*"((?:[^"\\]|\\.)*)"|["']home\.faq\.a8["']:\s*'((?:[^'\\]|\\.)*)'/);
const answer = a8 ? (a8[1] ?? a8[2] ?? '') : '';
check(
  'the answer is honest about the tab staying open',
  /tab open|keep the tab|don'?t close/i.test(answer),
  answer ? undefined : 'no a8 copy found',
);
check(
  'the answer never claims the room survives a closed tab',
  !/close the tab|even if you close/i.test(answer),
);

const failed = results.filter(r => !r.ok);
console.log(failed.length ? `\n[verify-value-copy] RED — ${failed.length} failing` : '\n[verify-value-copy] GREEN');
process.exit(failed.length ? 1 : 0);
