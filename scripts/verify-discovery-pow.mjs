import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { discoveryFetch } from '../src/lib/discoveryPow.ts';
import { leadingZeroBits, solveDiscoveryProof } from '../src/lib/discoveryPowSolver.ts';

// The independent HTTP fixture checks the documented service contract. It
// never contacts production or changes a real Worker's discovery rules.
const payload = 'v1|room-code|0123456789abcdef|nonce-test|1800000000000|1800000120000|8';
const digest = text => new Uint8Array(createHash('sha256').update(text).digest());
assert.equal(leadingZeroBits(digest(`${payload}|128`)), 9, 'published test vector');
assert.equal(leadingZeroBits(new Uint8Array([0, 0, 1])), 23);
assert.equal(leadingZeroBits(new Uint8Array([128])), 0);
assert.equal(leadingZeroBits(new Uint8Array(32)), 256);
const challenge = (scope = 'room-code', nonce = 'first') => ({
  v: 1, scope, nonce, issuedAt: Date.now(), expiresAt: Date.now() + 120_000,
  difficulty: 8, payload: `${payload}|${nonce}`, signature: 'fixture-signature',
});
const solution = await solveDiscoveryProof({ ...challenge(), payload });
assert.ok(leadingZeroBits(digest(`${payload}|${solution}`)) >= 8, 'solver result verifies independently');

const aborted = new AbortController();
aborted.abort();
await assert.rejects(solveDiscoveryProof(challenge(), aborted.signal), { name: 'AbortError' });
const cancel = new AbortController();
const hard = solveDiscoveryProof({ ...challenge(), difficulty: 23 }, cancel.signal);
setTimeout(() => cancel.abort(), 0);
await assert.rejects(hard, { name: 'AbortError' }, 'solver yields so typing/cancellation can interrupt');

const seen = [];
const latest = new Map();
let cancelChecking;
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString();
  const url = new URL(req.url, 'http://fixture');
  const scope = url.searchParams.get('scope') || 'room-code';
  const key = req.url;
  const header = req.headers['x-discovery-proof'];
  seen.push({ key, method: req.method, body, header, original: req.headers['x-original'] });
  let proof;
  if (header) {
    assert.doesNotMatch(header, /[+/=]/, 'unpadded base64url');
    proof = JSON.parse(Buffer.from(header, 'base64url').toString());
    assert.deepEqual(proof.challenge, latest.get(key), 'only the most recent challenge can be spent');
    assert.ok(leadingZeroBits(digest(`${proof.challenge.payload}|${proof.solution}`)) >= proof.challenge.difficulty);
  }
  const attempt = seen.filter(row => row.key === key).length;
  if (url.pathname === '/ordinary') { res.writeHead(404).end('missing'); return; }
  if (url.pathname === '/rate-limit') { res.writeHead(429).end('wait'); return; }
  if (url.pathname === '/malformed') { res.writeHead(428).end('{'); return; }
  if (url.pathname === '/wrong-scope') {
    res.writeHead(428).end(JSON.stringify({ proofOfWork: challenge('space-code') })); return;
  }
  if (url.pathname === '/cancel') {
    setTimeout(() => cancelChecking.abort(), 20);
    res.writeHead(428).end(JSON.stringify({ proofOfWork: { ...challenge(), difficulty: 23 } })); return;
  }
  if (url.pathname === '/expired') {
    res.writeHead(428).end(JSON.stringify({ proofOfWork: { ...challenge(), issuedAt: Date.now() - 120_001, expiresAt: Date.now() - 1 } })); return;
  }
  if (!proof || url.pathname === '/always' || (url.pathname === '/rotate' && attempt === 2)) {
    const next = challenge(scope, `${key}:${attempt}`);
    latest.set(key, next);
    res.writeHead(428, { 'content-type': 'application/json' }).end(JSON.stringify({ proofOfWork: next }));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
try {
  const init = { method: 'POST', headers: { 'content-type': 'application/json', 'x-original': 'retained' }, body: '{"code":"628194"}' };
  const response = await discoveryFetch('room-code', `${base}/rotate?code=628194`, init);
  assert.equal(response.status, 200);
  assert.equal(seen.length, 3, 'new challenge gets a fresh proof');
  assert.ok(seen.every(row => row.method === 'POST' && row.body === init.body && row.original === 'retained'));
  assert.notEqual(seen[1].header, seen[2].header);
  assert.equal(init.headers['x-discovery-proof'], undefined, 'caller headers are not mutated');
  for (const scope of ['short-link', 'space-code']) {
    assert.equal((await discoveryFetch(scope, `${base}/flow?scope=${scope}`, { method: 'GET' })).status, 200);
  }
  assert.equal((await discoveryFetch('room-code', `${base}/always`, init)).status, 428);
  assert.equal(seen.filter(row => row.key === '/always').length, 4, 'three challenge rounds, no unbounded retry');
  for (const [path, status] of [['ordinary', 404], ['rate-limit', 429], ['malformed', 428], ['wrong-scope', 428], ['expired', 428]]) {
    assert.equal((await discoveryFetch('room-code', `${base}/${path}`, init)).status, status);
    assert.equal(seen.filter(row => row.key === `/${path}`).length, 1, `${path} is not silently retried`);
  }
  const concurrent = await Promise.all([1, 2].map(id => discoveryFetch('room-code', `${base}/flow?id=${id}`, init)));
  assert.ok(concurrent.every(result => result.status === 200), 'concurrent requests do not share proofs');
  cancelChecking = new AbortController();
  await assert.rejects(discoveryFetch('room-code', `${base}/cancel`, { signal: cancelChecking.signal }), { name: 'AbortError' });
  assert.equal(seen.filter(row => row.key === '/cancel').length, 1, 'an abandoned check never sends a stale proof');
  console.log('verify-discovery-pow: solver, cancellation and local HTTP contract passed');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
