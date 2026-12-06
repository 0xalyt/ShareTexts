import assert from 'node:assert/strict';

const local = url => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type' };
const score = page => page.locator('.landing-rating-score bdi');
const star = (page, n) => page.getByRole('button', { name: `Rate ${n} out of 5`, exact: true });
async function contextFor(browser) {
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  await context.route('**/*', route => local(route.request().url()) ? route.continue() : route.abort());
  await context.routeWebSocket('**/*', async socket => { if (local(socket.url())) socket.connectToServer(); else await socket.close(); });
  await context.addInitScript(() => localStorage.setItem('sharetext.locale', 'en'));
  return context;
}
async function open(context, base) {
  const page = await context.newPage();
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('home-send').waitFor();
  assert.equal(await page.getByTestId('landing-activity').count(), 0, 'The retired activity tracker must stay absent');
  return page;
}
async function reveal(page) {
  await page.getByTestId('landing-rating').scrollIntoViewIfNeeded();
}

/** Truthful replacement for the retired room counter, with no real votes. */
export async function verifyLandingRating(browser, base) {
  for (const [name, payload, status, expected] of [
    ['empty', { count: 0, average: null, raters: [] }, 200, '3.5+'],
    ['aggregate', { count: 7, average: 4.25, raters: [] }, 200, '4.3'],
    ['negative count', { count: -1, average: 4 }, 200, '3.5+'],
    ['fractional count', { count: 1.5, average: 4 }, 200, '3.5+'],
    ['invalid average', { count: 2, average: 6 }, 200, '3.5+'],
    ['malformed', 'not-json', 200, '3.5+'],
    ['old Worker', {}, 404, '3.5+'],
    ['unavailable', {}, 503, '3.5+'],
  ]) {
    const context = await contextFor(browser);
    try {
      let reads = 0;
      await context.route('**/ratings', route => {
        assert.ok(local(route.request().url()), 'A rating read must target the private local Worker');
        reads++;
        return route.fulfill({ status, contentType: 'application/json', body: typeof payload === 'string' ? payload : JSON.stringify(payload), headers: cors });
      });
      const page = await open(context, base);
      assert.equal(reads, 0, 'No aggregate traffic while the section is offscreen');
      const response = page.waitForResponse(response => new URL(response.url()).pathname === '/ratings');
      await reveal(page);
      await (await response).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      if (expected !== '3.5+') await page.waitForFunction(text => document.querySelector('.landing-rating-score bdi')?.textContent === text, expected);
      assert.equal(await score(page).innerText(), expected);
      if (expected === '3.5+') assert.match(await page.getByTestId('landing-rating').innerText(), /Starting display, not a review score/);
      else assert.match(await page.getByTestId('landing-rating').innerText(), /Ratings: 7/);
      assert.equal(await page.getByTestId('rating-maker').count(), 1, 'Known maker portrait, no invented reviewers');
      if (name === 'empty') {
        await page.clock.install();
        for (let i = 0; i < 3; i++) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.waitForTimeout(100);
        assert.equal(reads, 1, 'Visibility events cannot bypass the one-minute read budget');
        const next = page.waitForResponse(response => new URL(response.url()).pathname === '/ratings');
        await page.clock.fastForward(61_000);
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await next;
        assert.equal(reads, 2, 'A visibility refresh is allowed after one minute');
      }
      console.log(`PASS landing rating: ${name}`);
    } finally { await context.close(); }
  }

  // A pending choice is not a hover preview: disabling a focused button can
  // blur it before the first vote has an acknowledged value to fall back to.
  for (const succeeds of [true, false]) {
    const context = await contextFor(browser);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
      await context.route('**/ratings', async route => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        if (route.request().method() === 'POST') {
          await gate;
          return route.fulfill({ status: succeeds ? 200 : 503, json: succeeds ? { count: 1, average: 4, raters: [] } : { error: 'unavailable' }, headers: cors });
        }
        return route.fulfill({ json: { count: 0, average: null, raters: [] }, headers: cors });
      });
      const page = await open(context, base);
      await reveal(page);
      const posted = page.waitForRequest(request => new URL(request.url()).pathname === '/ratings' && request.method() === 'POST');
      await star(page, 4).hover();
      await star(page, 4).focus();
      await star(page, 4).press('Space');
      await posted;
      await page.mouse.move(1, 1);
      await page.getByTestId('rating-maker').focus();
      assert.equal(await star(page, 4).isDisabled(), true);
      assert.equal(await page.locator('.landing-stars button[data-filled="true"]').count(), 4, 'The first choice stays visible after focus leaves during saving');
      assert.equal(await star(page, 4).getAttribute('aria-pressed'), 'true', 'Assistive technology receives the pending choice');
      release();
      await page.getByTestId('landing-rating').getByRole('status').filter({ hasText: succeeds ? 'Thank you.' : 'not saved' }).waitFor();
      assert.equal(await page.locator('.landing-stars button[data-filled="true"]').count(), succeeds ? 4 : 0, 'Only a successful save retains the chosen stars');
      console.log(`PASS landing rating: pending keyboard choice ${succeeds ? 'saved' : 'rolled back'}`);
    } finally { release(); await context.close(); }
  }

  // Share a browser profile, not a network fixture identity: tab B starts
  // offscreen before tab A's first save, so this catches the actual regression.
  for (const interrupted of [false, true]) {
    const context = await contextFor(browser);
    try {
      const votes = new Map();
      const submitted = [];
      await context.route('**/ratings', async route => {
        assert.ok(local(route.request().url()));
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        if (route.request().method() === 'POST') {
          const vote = route.request().postDataJSON();
          votes.set(vote.id, vote.stars);
          submitted.push(vote);
          if (interrupted && submitted.length === 1) return route.abort('failed');
        }
        const count = votes.size;
        return route.fulfill({ json: { count, average: count ? [...votes.values()].reduce((a, b) => a + b, 0) / count : null, raters: [] }, headers: cors });
      });
      const a = await open(context, base);
      const b = interrupted ? null : await open(context, base);
      if (b) assert.ok(await b.getByTestId('landing-rating').evaluate(el => el.getBoundingClientRect().top > innerHeight), 'Precondition: second tab rating is offscreen');
      await reveal(a);
      await star(a, 4).click();
      await a.getByTestId('landing-rating').getByRole('status').filter({ hasText: interrupted ? 'not saved' : 'saved.' }).waitFor();
      const target = b ?? a;
      if (interrupted) await a.reload({ waitUntil: 'domcontentloaded' });
      await reveal(target);
      await star(target, 2).click();
      await target.getByTestId('landing-rating').getByRole('status').filter({ hasText: 'Thank you.' }).waitFor();
      assert.equal(votes.size, 1, 'Retry/edit never creates a second browser vote');
      assert.equal(submitted.length, 2);
      assert.equal(submitted[0].id, submitted[1].id, 'Browser identity survives the offscreen tab or lost response');
      assert.equal(await score(target).innerText(), '2.0');
      console.log(`PASS landing rating: ${interrupted ? 'committed save with lost response' : 'offscreen same-browser tab'}`);
    } finally { await context.close(); }
  }
}
