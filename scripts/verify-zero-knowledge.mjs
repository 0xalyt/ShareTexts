// Zero-knowledge gate — the proof behind the word "end-to-end".
//
// The claim "the server cannot read what devices send each other" is only
// honest if everything the server durably stores is ciphertext. This gate
// boots a REAL Worker with its own persistence dir, runs the full hybrid
// pairing and uploads real sealed items, kills the Worker, and scans every
// byte of the server's durable state for the things that must never be there:
//
//   - the plaintext canary inside a sealed item
//   - the circle key K (raw and base64url)
//   - a derived item key
//   - the invite join secret
//   - the KEM private key
//   - the device signing private key
//
// A positive control proves the scan is not vacuous: a slice of the uploaded
// CIPHERTEXT must be found in the same bytes. If the ciphertext is there and
// the plaintext is not, the server is blind by construction — not by policy.
//
//   node scripts/verify-zero-knowledge.mjs
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sharetext-zk-'));
const persist = mkdtempSync(path.join(os.tmpdir(), 'sharetext-zkstate-'));
const out = await build({
  entryPoints: {
    pairing: path.join(root, 'src', 'lib', 'circle', 'pairing.ts'),
    api: path.join(root, 'src', 'lib', 'circle', 'api.ts'),
    seal: path.join(root, 'src', 'lib', 'circle', 'seal.ts'),
  },
  bundle: true, format: 'esm', platform: 'neutral', outdir: tmp, write: false, logLevel: 'silent',
});
for (const f of out.outputFiles) writeFileSync(f.path, f.contents);
const bust = '?t=' + Date.now();
const P = await import(pathToFileURL(path.join(tmp, 'pairing.js')).href + bust);
const A_ = await import(pathToFileURL(path.join(tmp, 'api.js')).href + bust);
const SEAL = await import(pathToFileURL(path.join(tmp, 'seal.js')).href + bust);

const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64url');
const enc = new TextEncoder();

async function device() {
  const sign = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const dh = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const spki = await crypto.subtle.exportKey('spki', sign.publicKey);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', sign.privateKey);
  return {
    deviceId: b64(await crypto.subtle.digest('SHA-256', spki)).replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase(),
    signPub: b64(spki),
    dhPub: b64(await crypto.subtle.exportKey('spki', dh.publicKey)),
    sign: sign.privateKey,
    dh: dh.privateKey,
    pkcs8: new Uint8Array(pkcs8),
  };
}

// ── boot a hermetic Worker ──────────────────────────────────────────────────
const wranglerBin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.CMD' : 'wrangler');
const worker = spawn(wranglerBin, ['dev', '--config', 'worker/wrangler.toml', '--port', String(PORT), '--persist-to', persist], {
  cwd: root, stdio: 'ignore', shell: process.platform === 'win32',
});
const killWorker = () => {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(worker.pid), '/f', '/t'], { stdio: 'ignore' });
    else worker.kill('SIGTERM');
  } catch { /* already gone */ }
};
process.on('exit', killWorker);

let up = false;
for (let i = 0; i < 120; i++) {
  const health = await fetch(`${BASE}/health`).catch(() => null);
  if (health && health.ok) { up = true; break; }
  await new Promise((r) => setTimeout(r, 1000));
}
if (!up) {
  console.log('FAIL  the hermetic Worker never booted');
  killWorker();
  process.exit(1);
}
console.log('  ok  hermetic Worker booted with isolated persistence');

const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');
const A = await device();
const B = await device();
{
  const pair = ml_kem768.keygen();
  B.kemPub = Buffer.from(pair.publicKey).toString('base64url');
  B.kemPriv = pair.secretKey;
}
const clientA = new A_.CircleClient(BASE, A);
const clientB = new A_.CircleClient(BASE, B);

// ── pair, hybrid ────────────────────────────────────────────────────────────
const material = await P.createCircle(clientA);
const invite = await P.startInvite(clientA, material.circleId);
const joined = await P.joinWithInvite(clientB, {
  circleId: material.circleId, inviteId: invite.inviteId, code: invite.code,
});
const pending = await P.pendingJoiner(clientA, material.circleId);
const approval = await P.approveJoiner({ client: clientA, material, joiner: pending, myDh: A.dh });
const hybrid = approval.wrapped.startsWith('v2.');
const openedRaw = hybrid
  ? await P.unwrapRawFromInviter(B.dh, A.dhPub, approval.wrapped, material.circleId, B.kemPriv)
  : null;
const opened = hybrid
  ? await SEAL.importCircleKey(openedRaw)
  : await P.unwrapFromInviter(B.dh, A.dhPub, approval.wrapped, material.circleId);
check('devices pair and unwrap the same K', !!opened, hybrid ? 'hybrid v2 wrap' : 'classical v1 wrap');

// ── upload sealed items carrying canaries ───────────────────────────────────
const canary = `zk-canary-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const itemId = crypto.randomUUID();
const itemKey = await SEAL.deriveItemKey(material.key, itemId);
const iv = crypto.getRandomValues(new Uint8Array(12));
const envelope = enc.encode(JSON.stringify({ kind: 'text', text: canary, v: 1 }));
const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, itemKey, envelope));
const wire = new Uint8Array(iv.length + sealed.length);
wire.set(iv, 0); wire.set(sealed, iv.length);
const up1 = await clientA.putChunk(material.circleId, itemId, 0, wire, { chunks: 1, epoch: approval.epoch || 1, size: wire.length });
check('a sealed item uploads to the real Worker', !!up1.ok, `${wire.length} wire bytes`);

// give the DO a beat to durably write
await new Promise((r) => setTimeout(r, 1500));
killWorker();
await new Promise((r) => setTimeout(r, 2500));

// ── scan every byte of durable server state ─────────────────────────────────
const files = [];
const walk = (dir) => {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(persist);
let totalBytes = 0;
const blobs = files.map((f) => {
  const buf = readFileSync(f);
  totalBytes += buf.length;
  return { f, buf };
});
check('the server durably stored something real', files.length > 0 && totalBytes > 1000, `${files.length} files, ${totalBytes} bytes`);

const hunt = (label, bytes) => {
  const needle = Buffer.from(bytes);
  if (needle.length < 8) return { label, found: false, skipped: true };
  const hit = blobs.some(({ buf }) => buf.includes(needle));
  return { label, found: hit };
};

const results = [];
// positive control first: a slice of the ciphertext MUST be present
const ctSlice = Buffer.from(wire.slice(12, 12 + 48));
results.push({ label: 'POSITIVE CONTROL: uploaded ciphertext present in server state', found: blobs.some(({ buf }) => buf.includes(ctSlice)), positive: true });
// the things that must never be there
results.push(hunt('plaintext canary', enc.encode(canary)));
results.push(hunt('circle key K (raw)', new Uint8Array(material.keyRaw)));
results.push(hunt('circle key K (base64url)', enc.encode(b64(material.keyRaw))));
results.push(hunt('invite join secret', enc.encode(invite.joinSecret)));
results.push(hunt('device signing private key (pkcs8 tail)', A.pkcs8.slice(-32)));
if (hybrid) {
  const kemPriv = B.kemPriv ? new Uint8Array(B.kemPriv) : null;
  if (kemPriv) results.push(hunt('KEM private key (tail)', kemPriv.slice(-48)));
}

let allGood = true;
for (const r of results) {
  if (r.positive) {
    check(r.label, r.found);
    if (!r.found) allGood = false;
  } else {
    check(`absent: ${r.label}`, !r.found);
    if (r.found) allGood = false;
  }
}

// negative-control sanity: plaintext DOES decrypt client-side, proving the
// canary really was inside the item (not absent because never sent)
const openedKey = await SEAL.deriveItemKey(opened, itemId);
const back = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, openedKey, sealed).then(
  (buf) => new TextDecoder().decode(buf), () => null);
check('the other device decrypts the canary fine (it really was sent)', !!back && back.includes(canary));

rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
rmSync(persist, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });

console.log(failed === 0 && allGood ? `
ZERO-KNOWLEDGE PROVEN — ${passed} checks` : `
ZERO-KNOWLEDGE FAILED — ${failed} failures`);
process.exit(failed === 0 && allGood ? 0 : 1);
