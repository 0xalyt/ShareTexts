/** Reviewed-language launch gate: the device language must boot the app IN
 * that language when it is reviewed, and fall back to English only for
 * locales that are still drafts. World-facing promise: an Arabic phone reads
 * Arabic, a Hindi phone reads Hindi — English is the fallback, not the jail. */
import assert from 'node:assert/strict';
import { launchBrowser, URL } from './lib.mjs';
const args = process.argv.slice(2);
const index = args.indexOf('--base');
const base = index >= 0 ? args[index + 1] : process.env.BASE_URL || URL;

// [device locale, expected html lang, expected dir] — reviewed locales boot
// natively; zh-HK resolves through zh-Hant, which is a draft, so English.
const EXPECTATIONS = [
  ['ar', 'ar', 'rtl'],
  ['hi', 'hi', 'ltr'],
  ['es', 'es', 'ltr'],
  ['pt', 'pt-BR', 'ltr'],
  ['zh', 'zh-Hans', 'ltr'],
  ['zh-HK', 'en', 'ltr'],
];

const browser = await launchBrowser();
try {
  for (const [code, wantLang, wantDir] of EXPECTATIONS) {
    for (const saved of [false, true]) {
      const context = await browser.newContext({ locale: code, viewport: { width: 390, height: 844 } });
      try {
        if (saved) await context.addInitScript(c => localStorage.setItem('sharetext.locale', c), code);
        const page = await context.newPage();
        await page.goto(base);
        await page.getByTestId('home-send').waitFor();
        assert.equal(await page.locator('html').getAttribute('lang'), wantLang, `${code}: boots in ${wantLang}`);
        assert.equal(await page.locator('html').getAttribute('dir'), wantDir, `${code}: direction ${wantDir}`);
        console.log(`PASS ${code}/${saved ? 'saved' : 'device'}: ${wantLang}/${wantDir}`);
      } finally { await context.close(); }
    }
  }
} finally { await browser.close(); }
