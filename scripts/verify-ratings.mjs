// Exercise the real durable rating handler: update-in-place, isolated browser
// votes, concurrent submissions, restart persistence and rejected payloads.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = await mkdtemp(join(tmpdir(), 'sharetexts-rating-'));
try {
  const outfile = join(dir, 'metrics.mjs');
  await build({ entryPoints: ['worker/src/metrics.ts'], outfile, bundle: true, format: 'esm', platform: 'node', alias: { 'cloudflare:workers': resolve('worker/test/cf-shim.ts') }, logLevel: 'silent' });
  const { Metrics } = await import(pathToFileURL(outfile).href);
  const values = new Map();
  let queue = Promise.resolve();
  const storage = {
    get: async key => values.get(key),
    put: async entries => { for (const [key, value] of Object.entries(entries)) values.set(key, value); },
    transaction: callback => {
      const result = queue.then(() => callback(storage));
      queue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  const ctx = { storage };
  const approvedFixtures = { RATING_APPROVED_HANDLES: ['alice', 'bob', 'charlie', 'abuse', 'same', ...Array.from({ length: 14 }, (_, i) => 'person' + i)].join(',') };
  let metrics = new Metrics(ctx, { RATING_BLOCKED_HANDLES: 'github' });
  const read = () => metrics.fetch(new Request('https://internal/ratings')).then(response => response.json());
  const post = body => metrics.fetch(new Request('https://internal/ratings', { method: 'POST', headers: { 'X-Rating-New-Allowed': '1' }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  assert.deepEqual(await read(), { count: 0, average: null, raters: [] });
  assert.deepEqual(await (await post({ id: first, stars: 5 })).json(), { count: 1, average: 5, raters: [] });
  assert.deepEqual(await (await post({ id: first, stars: 2 })).json(), { count: 1, average: 2, raters: [] });
  assert.deepEqual(await (await post({ id: second, stars: 4, handle: 'github' })).json(), { count: 2, average: 3, raters: [] }, 'An unapproved handle counts as a vote but is never public');
  assert.equal((await metrics.fetch(new Request('https://internal/ratings/avatar/github'))).status, 404, 'Unapproved handles cannot use the avatar proxy');
  assert.deepEqual(await (await post({ id: first.toUpperCase(), stars: 4 })).json(), { count: 2, average: 4, raters: [] });
  await Promise.all(Array.from({ length: 10 }, () => post({ id: crypto.randomUUID(), stars: 4 })));
  metrics = new Metrics(ctx, {});
  assert.deepEqual(await read(), { count: 12, average: 4, raters: [] });
  for (const body of ['{', 'null', [], { id: first, stars: 0 }, { id: first, stars: 6 }, { id: first, stars: 3.5 }, { id: first, stars: '5' }, { id: '<script>', stars: 5 }, { id: first, stars: 5, extra: 'x'.repeat(200) }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await read(), { count: 12, average: 4, raters: [] }, 'Rejected votes do not affect aggregate');
  values.set('ratings:public', [{ id: first, handle: 'github' }]);
  assert.deepEqual((await read()).raters, [], 'A missing allowlist also hides legacy public handles');
  assert.equal((await metrics.fetch(new Request('https://internal/ratings/avatar/github'))).status, 404, 'A stored handle does not bypass approval');
  metrics = new Metrics(ctx, approvedFixtures);
  assert.deepEqual(await (await post({ id: first, stars: 4, handle: 'Alice' })).json(), { count: 12, average: 4, raters: ['alice'] });
  assert.ok(!values.get('ratings:public').some(rater => rater.handle === 'github'), 'Writes discard unapproved profile data');
  assert.deepEqual(await (await post({ id: first, stars: 4, handle: 'bob' })).json(), { count: 12, average: 4, raters: ['bob'] });
  for (const handle of ['https://evil.test', '<script>', 'x'.repeat(16), '@alice', 42, null]) assert.equal((await post({ id: first, stars: 4, handle })).status, 400);
  assert.equal(JSON.stringify(await read()).includes(first), false, 'Public snapshots must never expose browser identity tokens');
  metrics = new Metrics(ctx, { ...approvedFixtures, RATING_BLOCKED_HANDLES: 'BOB, @abuse' });
  assert.deepEqual((await read()).raters, [], 'Blocklist hides already submitted identities');
  assert.equal((await post({ id: first, stars: 4, handle: 'abuse' })).status, 400);
  const third = crypto.randomUUID();
  assert.deepEqual((await (await post({ id: third, stars: 3, handle: 'charlie' })).json()).raters, ['charlie'], 'An unrelated vote never exposes a blocked handle');
  metrics = new Metrics(ctx, approvedFixtures);
  assert.deepEqual((await read()).raters, ['charlie', 'bob'], 'A temporary block hides rather than deletes another browser opt-in');
  await post({ id: third, stars: 3, handle: '' });
  metrics = new Metrics(ctx, { ...approvedFixtures, RATING_BLOCKED_HANDLES: 'bob' });
  const avatar = handle => metrics.fetch(new Request('https://internal/ratings/avatar/' + handle));
  assert.equal((await avatar('bob')).status, 404);
  assert.equal((await avatar('https://evil.test')).status, 404);
  metrics = new Metrics(ctx, approvedFixtures);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://unavatar.io/x/bob?fallback=false');
      assert.equal(options.redirect, 'manual', 'Use a mode supported by our Worker compatibility date; never follow an avatar redirect');
      return new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } });
    };
    const photo = await avatar('bob');
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(photo.headers.get('strict-transport-security'), 'max-age=63072000; includeSubDomains');
    assert.equal(photo.headers.get('referrer-policy'), 'no-referrer');
    globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/photo.jpg', 'content-type': 'image/jpeg' } });
    assert.equal((await avatar('bob')).status, 404, 'Reject redirects even when the advertised type is an image');
    globalThis.fetch = async () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
    assert.equal((await avatar('bob')).status, 404, 'Never proxy executable/vector payloads');
    globalThis.fetch = async () => new Response(new Uint8Array(65537), { headers: { 'content-type': 'image/jpeg' } });
    assert.equal((await avatar('bob')).status, 404, 'Avatar byte budget is enforced');
    globalThis.fetch = async () => { throw new Error('upstream offline'); };
    assert.equal((await avatar('bob')).status, 404, 'Photo failures must not break ratings');
  } finally { globalThis.fetch = originalFetch; }
  await post({ id: first, stars: 4, handle: '' });
  assert.deepEqual((await read()).raters, [], 'Clearing a handle removes the public identity');
  await post({ id: first, stars: 4, handle: 'same' });
  await post({ id: second, stars: 4, handle: 'same' });
  assert.deepEqual((await read()).raters, ['same'], 'Repeated public handles are shown once');
  await post({ id: second, stars: 4, handle: '' });
  assert.deepEqual((await read()).raters, ['same'], 'Another browser cannot claim and then remove an existing approved public profile');
  assert.equal(values.get('ratings:public')[0].id, first, 'The original opt-in retains its browser identity');
  await post({ id: first, stars: 4, handle: '' });
  assert.deepEqual((await read()).raters, [], 'The original browser can still remove its own approved profile');
  for (let i = 0; i < 14; i++) await post({ id: crypto.randomUUID(), stars: 4, handle: 'person' + i });
  assert.equal((await read()).raters.length, 12, 'Public avatar row storage stays bounded');
  assert.equal((await metrics.fetch(new Request('https://internal/ratings', { method: 'DELETE' }))).status, 405);
  const workerFile = join(dir, 'worker.mjs');
  await build({ entryPoints: ['worker/src/index.ts'], outfile: workerFile, bundle: true, format: 'esm', platform: 'node', alias: { 'cloudflare:workers': resolve('worker/test/cf-shim.ts') }, logLevel: 'silent' });
  const { default: worker, Registry } = await import(pathToFileURL(workerFile).href);
  const registry = new Registry(ctx, {});
  const env = {
    RATING_APPROVED_HANDLES: 'api_fixture',
    METRICS: { idFromName: name => name, get: () => metrics },
    REGISTRY: { idFromName: name => name, get: () => registry },
  };
  metrics = new Metrics(ctx, env);
  const apiId = crypto.randomUUID();
  const apiVote = (id = crypto.randomUUID(), handle = id === apiId ? 'api_fixture' : 'api_' + id.slice(0, 8), stars = 5) => worker.fetch(new Request('https://worker.test/ratings', {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.244', 'Content-Type': 'application/json', Origin: 'http://localhost:3311', 'X-Rating-New-Allowed': '1', 'X-Rating-IP': 'unknown' },
    body: JSON.stringify({ id, stars, handle }),
  }), env);
  // Concurrent retries reserve one slot. Ordinary edits reserve none.
  for (const response of await Promise.all([apiVote(apiId), apiVote(apiId)])) assert.equal(response.status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await apiVote(apiId)).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await apiVote()).status, 200, 'Edits must leave all four remaining creation slots available');
  const countBeforeLimit = (await read()).count;
  assert.equal((await apiVote()).status, 429, 'Fresh caller tokens cannot bypass the dedicated five-per-day quota');
  for (let i = 0; i < 30; i++) await registry.fetch(new Request('https://internal/rate-check', { method: 'POST', body: JSON.stringify({ ip: '203.0.113.244', scope: 'push' }) }));
  const exhaustedPush = await registry.fetch(new Request('https://internal/rate-check', { method: 'POST', body: JSON.stringify({ ip: '203.0.113.244', scope: 'push' }) }));
  assert.equal((await exhaustedPush.json()).ok, false, 'Precondition: unrelated push/telemetry budget is exhausted');
  const optOut = await apiVote(apiId, '', 1);
  assert.equal(optOut.status, 200, 'An existing voter can clear a handle after exhausting daily creation and unrelated telemetry quotas');
  const removed = await optOut.json();
  assert.equal(removed.count, countBeforeLimit);
  assert.ok(!removed.raters.includes('api_fixture'), 'Opt-out actually removes the public handle');
  assert.equal((await apiVote()).status, 429, 'An update does not replenish the new-vote quota and forged internal headers cannot bypass it');
  const realNow = Date.now;
  try {
    const now = realNow();
    Date.now = () => now + 61_000;
    assert.equal((await apiVote()).status, 429, 'Waiting a minute must not replenish the daily rating allowance');
    assert.equal((await read()).count, countBeforeLimit, 'Rejected submissions do not change the tally');
  } finally { Date.now = realNow; }
  console.log('[verify-ratings] numeric votes, concurrency, persistence, approved-profile opt-in/removal, unapproved vote privacy, temporary moderation, safe avatar proxy, rejected payloads and daily edge quota passed');
} finally { await rm(dir, { recursive: true, force: true }); }
