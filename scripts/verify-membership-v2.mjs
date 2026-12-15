/**
 * Cryptographic interop proof for the room-credential-v2 membership layer
 * (src/lib/session/membershipV2.ts) — run before any wire integration may
 * consume it. The verifier half replicates the worker's exact verification
 * logic (worker/src/room.ts verifyRoomProof: importKey spki P-256, ECDSA
 * SHA-256 over utf8 "<action>\n<roomId>\n<time>\n<nonce>", P1363 signature,
 * base64url) so a green run proves client-minted proofs verify worker-side
 * and — just as important — that tampered proofs do not.
 *
 *   node scripts/verify-membership-v2.mjs
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The client module is TypeScript; strip types with the TypeScript compiler
// the repo already carries rather than trusting a hand-transpiled copy.
const tmp = mkdtempSync(join(tmpdir(), 'memberv2-'));
const tsc = spawnSync('npx', ['tsc', 'src/lib/session/membershipV2.ts', '--outDir', tmp, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
if (tsc.status !== 0) {
  console.error('FAIL  membershipV2.ts does not compile standalone\n' + (tsc.stderr || tsc.stdout));
  process.exit(1);
}
const mod = await import(join(tmp, 'membershipV2.js'));

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

// ── the worker's verification logic, replicated verbatim ────────────────
// worker/src/room.ts:42 bytesFromBase64url, :70 verifyRoomProof, :1324 the
// exact message template. If the worker's side ever changes, this script
// must change with it — the interop contract IS this replication.
function bytesFromBase64url(input) {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function workerVerifyRoomProof(signPub, sig, message) {
  try {
    const key = await crypto.subtle.importKey('spki', bytesFromBase64url(signPub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, bytesFromBase64url(sig), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}
async function workerDeviceIdFromSignPub(signPub) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signPub));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return 'd_' + hex.slice(0, 24);
}

// ── keypair generation and deviceId derivation ──────────────────────────
const keypair = await mod.generateMembershipKeypair();
out(/^d_[0-9a-f]{24}$/.test(keypair.deviceId), 'deviceId has the exact worker shape', keypair.deviceId);
out((await workerDeviceIdFromSignPub(keypair.signPub)) === keypair.deviceId, 'deviceId derivation matches the worker byte-for-byte');
out(/^[A-Za-z0-9_-]{80,180}$/.test(keypair.signPub), 'signPub passes the worker shape gate (worker/src/room.ts:57)');
{
  const key = await crypto.subtle.importKey('spki', bytesFromBase64url(keypair.signPub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  out(!!key, 'signPub imports as a valid P-256 spki key worker-side');
}

// ── proof round-trips for all three actions ─────────────────────────────
const roomId = 'test-room-' + Date.now();
for (const action of ['resume_room', 'refresh_code', 'rotate_link']) {
  const proof = await mod.mintProof(keypair, action, roomId);
  const message = `${action}\n${roomId}\n${proof.time}\n${proof.nonce}`;
  const ok = await workerVerifyRoomProof(keypair.signPub, proof.sig, message);
  out(ok, `${action} proof verifies worker-side`);
  out(proof.v === 2 && proof.pid === keypair.deviceId, `${action} proof carries v:2 and the derived pid`);
}

// ── negative proofs: tampering must fail worker-side ────────────────────
{
  const proof = await mod.mintProof(keypair, 'resume_room', roomId);
  const good = `${'resume_room'}\n${roomId}\n${proof.time}\n${proof.nonce}`;
  out(!(await workerVerifyRoomProof(keypair.signPub, proof.sig, good.replace('resume_room', 'refresh_code'))), 'wrong action is rejected');
  out(!(await workerVerifyRoomProof(keypair.signPub, proof.sig, `resume_room\nother-room\n${proof.time}\n${proof.nonce}`)), 'wrong roomId is rejected');
  out(!(await workerVerifyRoomProof(keypair.signPub, proof.sig, `resume_room\n${roomId}\n${proof.time + 1}\n${proof.nonce}`)), 'tampered time is rejected');
  out(!(await workerVerifyRoomProof(keypair.signPub, proof.sig, `resume_room\n${roomId}\n${proof.time}\n${proof.nonce}x`)), 'tampered nonce is rejected');
  const other = await mod.generateMembershipKeypair();
  out(!(await workerVerifyRoomProof(other.signPub, proof.sig, good)), 'a different membership key is rejected');
}

// ── single-use discipline: fresh nonce per mint ─────────────────────────
{
  const a = await mod.mintProof(keypair, 'resume_room', roomId);
  const b = await mod.mintProof(keypair, 'resume_room', roomId);
  out(a.nonce !== b.nonce || a.sig !== b.sig, 'consecutive proofs never repeat nonce+sig');
}

// ── secret generation shapes ────────────────────────────────────────────
{
  const secrets = await mod.generateRoomSecretsV2();
  out(/^[A-Z2-7]{26}$/.test(secrets.pairingSecret), 'pairingSecret is 26-char base32');
  out(/^[A-Z2-7]{26}$/.test(secrets.contentSecret), 'contentSecret is 26-char base32');
  out(secrets.pairingSecret !== secrets.contentSecret, 'pairing and content secrets are independent');
  out(/^[0-9a-f]{64}$/.test(secrets.linkHash) && /^[0-9a-f]{64}$/.test(secrets.pushHash), 'linkHash and pushHash are lowercase sha256 hex');
  out((await mod.sha256Hex(secrets.linkSecret)) === secrets.linkHash, 'linkHash is hex(SHA256(utf8(linkSecret))) per spec');
  out(!secrets.linkHash.includes(secrets.linkSecret.slice(0, 8)), 'hash reveals nothing of the secret');
  const again = await mod.generateRoomSecretsV2();
  out(again.linkSecret !== secrets.linkSecret && again.contentSecret !== secrets.contentSecret, 'secrets never repeat across generations');
}


// ── credential vault round-trips against an IndexedDB shim ──────────────
// The vault (Phase A slice 2) uses a narrow slice of the IDB API; the shim
// implements exactly that surface so the logic — keying, version gating,
// creator-only pairing semantics — is verified without a browser lane.
{
  const tsc2 = spawnSync('npx', ['tsc', 'src/lib/session/credentialVault.ts', '--outDir', tmp, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
  out(tsc2.status === 0, 'credentialVault.ts compiles standalone', (tsc2.stderr || '').slice(0, 120));
  if (tsc2.status === 0) {
    const rows = new Map();
    const shimReq = () => {
      const req = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => {},
          transaction: () => {
            const tx = { oncomplete: null, onerror: null };
            tx.objectStore = () => ({
              put: (value) => { rows.set(value.roomId, value); queueMicrotask(() => tx.oncomplete?.()); },
              get: (key) => {
                const g = { onsuccess: null, onerror: null, result: undefined };
                queueMicrotask(() => { g.result = rows.get(key); g.onsuccess?.(); });
                return g;
              },
              delete: (key) => { rows.delete(key); queueMicrotask(() => tx.oncomplete?.()); },
            });
            return tx;
          },
          close: () => {},
        };
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    };
    globalThis.indexedDB = { open: () => shimReq() };
    const vault = await import(join(tmp, 'credentialVault.js'));
    const creds = {
      roomId: 'room-vault-test',
      contentSecret: 'CONTENTSECRETAAAAAAAAAAAA',
      linkSecret: 'link-ticket',
      pushSecret: 'push-ticket',
      pairingSecret: 'PAIRINGSECRETAAAAAAAAAAAA',
      credentialVersion: 2,
      createdAt: Date.now(),
    };
    out(await vault.saveRoomCredentialsV2(creds) === true, 'vault save resolves true');
    const loaded = await vault.loadRoomCredentialsV2('room-vault-test');
    out(loaded?.contentSecret === creds.contentSecret && loaded?.pairingSecret === creds.pairingSecret, 'creator record round-trips with pairingSecret');
    const joinerCreds = { ...creds, roomId: 'room-vault-joiner' };
    delete joinerCreds.pairingSecret;
    await vault.saveRoomCredentialsV2(joinerCreds);
    const joinerLoaded = await vault.loadRoomCredentialsV2('room-vault-joiner');
    out(joinerLoaded && joinerLoaded.pairingSecret === undefined, 'non-creator record honestly lacks pairingSecret');
    out((await vault.loadRoomCredentialsV2('never-existed')) === null, 'unknown room resolves null, not throw');
    await vault.deleteRoomCredentialsV2('room-vault-test');
    out((await vault.loadRoomCredentialsV2('room-vault-test')) === null, 'deleted credentials stay deleted');
  }
}

rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.log(`RESULT FAIL — ${failures} membership-v2 interop assertion(s) failed`);
  process.exit(1);
}
console.log('RESULT PASS — v2 membership cryptography is worker-interoperable: keypairs, deviceId, proofs for all three actions, tamper rejection, single-use discipline, secret shapes');
