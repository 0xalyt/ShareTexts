/** Visual continuity while real movie bytes are delayed; also runs in handoff CI. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { launchBrowser, gotoPage, resolveEngine } from './lib.mjs';

export async function verifyHeroPoster(browser, base) {
  mkdirSync('audit/tmp', { recursive: true });
  for (const [width, theme] of [[390, 'dark'], [1440, 'light']]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 }, colorScheme: theme,
      reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    await context.addInitScript(value => localStorage.setItem('sharetext.theme', value), theme);
    let release;
    const movieBytes = new Promise(resolve => { release = resolve; });
    // Delay delivery, not the media API: play() must really be pending at
    // HAVE_NOTHING. Continuing the request later uses the actual encoded film.
    await context.route('**/film/*.mp4', async route => {
      await movieBytes;
      await route.continue().catch(() => {}); // context may close after a failed assertion
    });
    try {
      const page = await context.newPage();
      await gotoPage(page, base, { waitUntil: 'domcontentloaded' });
      const picture = page.locator('.hero-film-picture');
      await picture.scrollIntoViewIfNeeded();
      await page.evaluate(async () => {
        await document.fonts.ready;
        const poster = new Image();
        poster.src = document.querySelector('.hero-film-picture video').poster;
        await poster.decode();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const prefix = `audit/tmp/hero-poster-${resolveEngine().name}-${width}-${theme}`;
      const before = PNG.sync.read(await picture.screenshot({ path: `${prefix}-before.png` }));
      const video = picture.locator('video');
      const sound = picture.getByRole('button', { name: 'Film sound' });
      assert.equal(await sound.getAttribute('aria-pressed'), 'false');
      assert.equal(await video.evaluate(el => el.muted), true);
      await sound.focus();
      await sound.press('Space');
      assert.equal(await sound.getAttribute('aria-pressed'), 'true');
      assert.equal(await video.getAttribute('src'), null, 'Sound alone must not load the reduced-motion film');
      await sound.press('Space');
      assert.equal(await video.evaluate(el => el.muted), true);
      await sound.blur();
      const requested = page.waitForRequest(request => /\/film\/[^/]+\.mp4$/.test(request.url()));
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await requested;
      await page.waitForFunction(() => {
        const video = document.querySelector('.hero-film-picture video');
        return !video.paused && video.readyState === 0;
      });
      const pending = PNG.sync.read(await picture.screenshot({ path: `${prefix}-pending.png` }));
      assert.equal(pending.width, before.width);
      assert.equal(pending.height, before.height);
      let difference = 0;
      for (let i = 0; i < before.data.length; i += 4) {
        for (let c = 0; c < 3; c++) difference += Math.abs(before.data[i + c] - pending.data[i + c]);
      }
      // Native posters and CSS artwork resample edges differently. Allow a
      // small mean RGB error (8/255), not the uniform field the bug produced.
      const meanError = difference / (before.width * before.height * 3);
      assert.ok(meanError < 8, `${width}/${theme}: pending playback lost the poster (mean RGB error ${meanError.toFixed(1)}/255)`);
      release();
      await page.waitForFunction(() => document.querySelector('.hero-film-picture video').currentTime > .2);
      console.log(`PASS ${width}/${theme}: real poster stays visible until movie data arrives`);
      await sound.click();
      assert.equal(await sound.getAttribute('aria-pressed'), 'true');
      assert.equal(await video.evaluate(el => el.muted || el.paused), false);
      await sound.click();
      assert.equal(await video.evaluate(el => el.muted && !el.paused), true);
      console.log(`PASS ${width}/${theme}: sound is opt-in and independent of playback`);
      if (width === 1440) {
        await context.unroute('**/film/*.mp4');
        await sound.click();
        const phase = await video.evaluate(el => {
          el.currentTime = 5;
          return el.currentTime;
        });
        await page.evaluate(() => {
          const original = document.querySelector('.hero-film-picture video');
          const play = HTMLMediaElement.prototype.play;
          const currentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
          Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
            ...currentTime,
            set(time) {
              if (this !== original && this.matches('.hero-film-picture video')) {
                const containsTime = ranges => Array.from({ length: ranges.length }, (_, i) => i)
                  .some(i => ranges.start(i) <= time && time < ranges.end(i));
                if (!containsTime(this.seekable) || !containsTime(this.buffered)) this.dataset.earlySeek = 'true';
              }
              currentTime.set.call(this, time);
            },
          });
          HTMLMediaElement.prototype.play = function () {
            if (this !== original && this.matches('.hero-film-picture video') && !this.muted) {
              this.dataset.audibleAttempt = 'true';
            }
            return play.call(this);
          };
          document.documentElement.classList.add('dark');
        });
        await page.waitForFunction(phase => {
          const video = document.querySelector('.hero-film-picture video');
          return video.src.includes('-dark') && video.muted && !video.paused && !video.seeking &&
            (video.currentTime >= phase || video.currentTime > .1 && video.currentTime < 2);
        }, phase, { timeout: 10000 }).catch(async error => {
          const state = await video.evaluate(el => ({
            src: el.getAttribute('src'), audibleAttempt: el.dataset.audibleAttempt, muted: el.muted,
            paused: el.paused, currentTime: el.currentTime, readyState: el.readyState,
          }));
          throw new Error(`Replacement did not resume after phase ${phase}: ${JSON.stringify(state)}`, { cause: error });
        });
        const resumedAt = await video.evaluate(el => el.currentTime);
        await page.waitForFunction(at => {
          const video = document.querySelector('.hero-film-picture video');
          return !video.seeking && video.currentTime > Math.max(at + .2, 3);
        }, resumedAt, { timeout: 15000 });
        assert.equal(await video.getAttribute('data-audible-attempt'), null);
        assert.equal(await video.getAttribute('data-early-seek'), null);
        assert.equal(await sound.getAttribute('aria-pressed'), 'false');
        await sound.click();
        assert.equal(await video.evaluate(el => !el.muted && !el.paused), true);
        console.log(`PASS 1440: replacement film resumes muted at ${resumedAt.toFixed(2)}s and requires a fresh sound opt-in`);
        await page.evaluate(() => {
          const play = HTMLMediaElement.prototype.play;
          HTMLMediaElement.prototype.play = function () {
            if (this.matches('.hero-film-picture video') && this.src.includes('-light') && !document.querySelector('[data-stall-exercised]')) {
              this.dataset.stalled = 'true';
              document.documentElement.dataset.stallExercised = 'true';
            }
            if (this.dataset.stalled === 'true') {
              return new Promise(() => {});
            }
            return play.call(this);
          };
          document.documentElement.classList.remove('dark');
        });
        await page.waitForFunction(() => {
          const video = document.querySelector('.hero-film-picture video');
          return document.documentElement.dataset.stallExercised === 'true' && video.src.includes('-light') &&
            video.dataset.stalled !== 'true' && video.muted && !video.seeking && video.currentTime > .2 && video.currentTime < 3;
        }, null, { timeout: 15000 }).catch(async error => {
          const state = await video.evaluate(el => ({
            src: el.src, injectedStall: document.documentElement.dataset.stallExercised,
            stalled: el.dataset.stalled, muted: el.muted, paused: el.paused, time: el.currentTime, seeking: el.seeking,
          }));
          throw new Error(`Stalled replacement did not restart: ${JSON.stringify(state)}`, { cause: error });
        });
        assert.equal(await sound.getAttribute('aria-pressed'), 'false');
        console.log('PASS 1440: a replacement that cannot resume restarts muted from the beginning');
      }
    } finally {
      release();
      await context.close();
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await launchBrowser();
  try { await verifyHeroPoster(browser, process.env.BASE_URL || 'http://localhost:3010'); }
  finally { await browser.close(); }
}
