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
  let metrics = new Metrics(ctx, {});
  const read = () => metrics.fetch(new Request('https://internal/ratings')).then(response => response.json());
  const post = body => metrics.fetch(new Request('https://internal/ratings', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  assert.deepEqual(await read(), { count: 0, average: null });
  assert.deepEqual(await (await post({ id: first, stars: 5 })).json(), { count: 1, average: 5 });
  assert.deepEqual(await (await post({ id: first, stars: 2 })).json(), { count: 1, average: 2 });
  assert.deepEqual(await (await post({ id: second, stars: 4 })).json(), { count: 2, average: 3 });
  assert.deepEqual(await (await post({ id: first.toUpperCase(), stars: 4 })).json(), { count: 2, average: 4 });
  await Promise.all(Array.from({ length: 10 }, () => post({ id: crypto.randomUUID(), stars: 4 })));
  metrics = new Metrics(ctx, {});
  assert.deepEqual(await read(), { count: 12, average: 4 });
  for (const body of ['{', 'null', [], { id: first, stars: 0 }, { id: first, stars: 6 }, { id: first, stars: 3.5 }, { id: first, stars: '5' }, { id: '<script>', stars: 5 }, { id: first, stars: 5, extra: 'x'.repeat(200) }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await read(), { count: 12, average: 4 }, 'Rejected votes do not affect aggregate');
  assert.equal((await metrics.fetch(new Request('https://internal/ratings', { method: 'DELETE' }))).status, 405);
  console.log('[verify-ratings] real handler: empty, new/replaced votes, case normalization, concurrency, restart and malformed/oversized bodies passed');
} finally { await rm(dir, { recursive: true, force: true }); }
