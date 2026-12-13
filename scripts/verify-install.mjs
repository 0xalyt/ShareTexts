// Run against a private local build/server and Worker:
//   node scripts/verify-install.mjs [chromium|firefox|webkit]
// The ledger fixture isolates lifecycle tests; it does NOT prove actual
// sharing earns the card. "Native prompt" here means a test on the browser
// API boundary, not a real installation or OS dialog.
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';

const base = new URL(process.env.URL || 'http://localhost:3311');
const worker = new URL(process.env.LOCAL_WORKER_URL || 'http://localhost:8787');
for (const url of [base, worker]) {
  assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Use loopback only');
  assert.equal(url.protocol, 'http:');
}
const allowed = new Set([base.host, worker.host]);
const isLocal = value => {
  const url = new URL(value);
  return ['http:', 'ws:'].includes(url.protocol) && allowed.has(url.host);
};
const engines = { chromium, firefox, webkit };
const ledger = 'sharetext.completedItems.v1';
const refusal = 'sharetext.install.mute.v1';
const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const iPadDesktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const card = page => page.getByTestId('install-nudge');
const footer = page => page.getByTestId('footer-install').first();
const menu = page => page.locator('button[aria-haspopup=listbox]').filter({ visible: true }).first();
const mute = page => page.evaluate(key => localStorage.getItem(key), refusal);
const shown = page => card(page).waitFor({ timeout: 16000 });
const hidden = page => card(page).waitFor({ state: 'hidden', timeout: 4000 });
async function absent(page, ms) {
  assert.equal(await card(page).isVisible(), false);
  await assert.rejects(card(page).waitFor({ timeout: ms }), { name: 'TimeoutError' });
}
async function installable(page, reset = true) {
  assert.equal(await page.evaluate(reset => {
    if (reset) window.installPromptCalls = 0;
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = async () => { window.installPromptCalls++; };
    e.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  }, reset), true);
}
const calls = page => page.evaluate(() => window.installPromptCalls);
async function run(engine) {
  const browser = await engines[engine].launch();
  const external = [];
  const log = text => console.log(`[${engine}] PASS ${text}`);
  try {
    async function context(options = {}, { count = 2, standalone = false, touchPoints, oldMute } = {}) {
      const c = await browser.newContext({
        viewport: { width: 1440, height: 900 }, locale: 'en-US', serviceWorkers: 'block',
        reducedMotion: 'reduce', ...options,
        storageState: { cookies: [], origins: [{ origin: base.origin, localStorage: [
          ...(count ? [{ name: ledger, value: JSON.stringify({ count, ids: ['fixture-a', 'fixture-b'].slice(0, count) }) }] : []),
          ...(oldMute ? [{ name: refusal, value: oldMute }] : []),
        ] }] },
      });
      await c.route('**/*', route => {
        const url = route.request().url();
        if (isLocal(url)) return route.continue();
        external.push(url);
        return route.abort();
      });
      await c.routeWebSocket(/.*/, socket => {
        if (isLocal(socket.url())) socket.connectToServer();
        else { external.push(socket.url()); socket.close(); }
      });
      if (standalone || touchPoints != null) {
        await c.addInitScript(({ standalone, touchPoints }) => {
          if (standalone) Object.defineProperty(navigator, 'standalone', { value: true });
          if (touchPoints != null) Object.defineProperty(navigator, 'maxTouchPoints', { value: touchPoints });
        }, { standalone, touchPoints });
      }
      return c;
    }
    async function home(c, existingPage) {
      const page = existingPage || await c.newPage();
      if (!existingPage) {
        await page.goto(base.href, { waitUntil: 'domcontentloaded' });
      } else if (engine === 'webkit') {
        await page.evaluate(() => {
          window.installTestPreviousDocument = true;
          setTimeout(() => location.reload(), 0);
        });
        await page.waitForFunction(() =>
          !window.installTestPreviousDocument && performance.getEntriesByType('navigation')[0]?.type === 'reload',
        null, { timeout: 15000 });
      } else {
        await page.evaluate(() => { window.installTestPreviousDocument = true; });
        try {
          await page.reload({ waitUntil: 'commit', timeout: 15000 });
        } catch (error) {
          // Firefox Juggler can report an abort during a COOP navigation.
          // Require a new document below; a failed reload is not a pass.
          if (engine !== 'firefox' || !/NS_BINDING_ABORTED/.test(String(error))) throw error;
        }
        await page.waitForFunction(() => !window.installTestPreviousDocument, null, { timeout: 15000 });
      }
      await page.getByTestId('home-send').first().waitFor({ timeout: 15000 });
      return page;
    }
    const scenario = async (name, fn, options, fixture) => {
      const c = await context(options, fixture);
      try { await fn(await home(c), c); log(name); }
      finally { await c.close(); }
    };
    await scenario('fresh, zero completions: no invitation or implicit prompt', async page => {
      await installable(page);
      await absent(page, 12500);
      assert.equal(await calls(page), 0);
    }, {}, { count: 0 });
    await scenario('language Escape withdraws without refusal; sheet closes and card returns', async page => {
      await installable(page);
      await absent(page, 3000);
      await shown(page);
      await menu(page).click();
      const list = page.getByRole('listbox');
      await list.waitFor();
      await page.keyboard.press('Escape');
      await list.waitFor({ state: 'hidden' });
      assert.equal(await mute(page), null);
      await shown(page);
      await page.getByTestId('open-saved').filter({ visible: true }).click();
      await page.getByRole('dialog').waitFor();
      await hidden(page);
      await absent(page, 4300);
      await page.getByTestId('saved-close').click();
      await absent(page, 3000);
      await shown(page);
      assert.equal(await mute(page), null);
    });
    await scenario('26-second auto-retirement is not refusal, even after Escape', async page => {
      await installable(page);
      await shown(page);
      await page.mouse.move(20, 20);
      await card(page).waitFor({ state: 'hidden', timeout: 30000 });
      await page.keyboard.press('Escape');
      assert.equal(await mute(page), null);
      await home(page.context(), page);
      await installable(page);
      await shown(page);
    });
    await scenario('explicit CTA calls simulated native event once; browser refusal survives reload', async page => {
      await installable(page);
      await shown(page);
      assert.equal(await calls(page), 0);
      await page.getByTestId('install-cta').click();
      await page.waitForFunction(key => localStorage.getItem(key) === 'never', refusal);
      await hidden(page);
      assert.equal(await calls(page), 1);
      await installable(page, false);
      await absent(page, 5200);
      assert.equal(await calls(page), 1);
      await home(page.context(), page);
      await installable(page);
      await absent(page, 5200);
      assert.equal(await calls(page), 0);
      await footer(page).waitFor();
    });
    await scenario('X persists and dismisses across tabs; footer remains', async (a, c) => {
      const b = await home(c);
      await installable(a);
      await installable(b);
      await shown(a);
      await shown(b);
      await a.getByTestId('install-close').click();
      await hidden(a);
      await hidden(b);
      assert.equal(await mute(b), 'never');
      assert.equal(await calls(b), 0);
      await footer(b).waitFor();
      await home(c, b);
      await installable(b);
      await absent(b, 5200);
    });
    await scenario('Escape is final while invitation itself is active', async page => {
      await installable(page);
      await shown(page);
      await page.keyboard.press('Escape');
      await hidden(page);
      assert.equal(await mute(page), 'never');
      await home(page.context(), page);
      await installable(page);
      await absent(page, 5200);
    });
    await scenario('appinstalled event closes mounted card and footer', async page => {
      await installable(page);
      await shown(page);
      await footer(page).waitFor();
      await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
      await hidden(page);
      await footer(page).waitFor({ state: 'hidden' });
      assert.equal(await mute(page), 'never');
      assert.equal(await calls(page), 0);
    });
    await scenario('emulated standalone launch shows neither card nor footer', async page => {
      await installable(page);
      await absent(page, 5200);
      assert.equal(await footer(page).count(), 0);
    }, {}, { standalone: true });
    await scenario('expired legacy numeric snooze still prevents automatic offers', async page => {
      await installable(page);
      await absent(page, 5200);
      await footer(page).waitFor();
    }, {}, { oldMute: String(Date.now() - 30 * 86400000) });
    if (engine !== 'chromium') {
      await scenario('unsupported desktop browser shows no fake install action', async page => {
        await absent(page, 14000);
        assert.equal(await footer(page).count(), 0);
      });
    }
    if (engine === 'webkit') {
      const manual = async page => {
        await shown(page);
        assert.match(await card(page).innerText(), /In Safari, tap Share, then “Add to Home Screen” and “Add”/);
        assert.equal(await page.getByTestId('install-cta').count(), 0);
        await page.getByTestId('install-never').click();
        await hidden(page);
        assert.equal(await mute(page), 'never');
        const help = footer(page);
        await help.click();
        const id = await help.getAttribute('aria-controls');
        await page.locator(`[id="${id}"]`).waitFor();
        assert.match(await page.locator(`[id="${id}"]`).innerText(), /Add to Home Screen/);
        await help.click();
        await page.locator(`[id="${id}"]`).waitFor({ state: 'hidden' });
      };
      await scenario('emulated iPhone Safari: manual card and footer after refusal', manual, {
        userAgent: iPhone, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      });
      await scenario('emulated desktop-mode iPad Safari: manual card and footer after refusal', manual, {
        userAgent: iPadDesktop, hasTouch: true,
      }, { touchPoints: 5 });
      await scenario('emulated iOS Chrome: no inaccurate Safari directions', async page => {
        await absent(page, 14000);
        assert.equal(await footer(page).count(), 0);
      }, { userAgent: iPhone.replace('Version/18.0', 'CriOS/130.0') });
    }
  } finally {
    await browser.close();
    assert.deepEqual(external, [], 'External requests were blocked and must be investigated');
    console.log(`[${engine}] Guard: zero attempted non-local HTTP or WebSocket requests`);
  }
}
const selected = process.argv[2];
assert(!selected || Object.hasOwn(engines, selected), 'Select chromium, firefox, or webkit');
for (const name of selected ? [selected] : Object.keys(engines)) await run(name);
