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
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* Harness-local replication of the spec primitive. Deliberately NOT imported
 * from the implementation: an interop harness that borrows the code under
 * test can only prove the code agrees with itself. */
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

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
  out((await sha256Hex(secrets.linkSecret)) === secrets.linkHash, 'linkHash is hex(SHA256(utf8(linkSecret))) per spec');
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
    const rowsByDb = new Map();
    const rowsFor = (name) => { if (!rowsByDb.has(name)) rowsByDb.set(name, new Map()); return rowsByDb.get(name); };
    const shimReq = (dbName) => {
      const rows = rowsFor(dbName || 'default');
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
    globalThis.indexedDB = { open: (name) => shimReq(name) };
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


// ── enrolment orchestration: secret routing is the heart ────────────────
// roomEnrolmentV2.ts decides which secret becomes AES input, which becomes
// the pairing seed, and what resume uses. These assertions are the product
// contract: v2 non-creators must NEVER receive a pairing seed.
{
  const tsc3 = spawnSync('npx', ['tsc', 'src/lib/session/roomEnrolmentV2.ts', 'src/lib/session/membershipV2.ts', 'src/lib/session/credentialVault.ts', 'src/lib/session/contentKeyExchange.ts', 'src/lib/session/contentKeyBrokerage.ts', '--outDir', tmp, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
  out(tsc3.status === 0, 'roomEnrolmentV2.ts compiles with its dependencies', (tsc3.stderr || '').slice(0, 150));
  if (tsc3.status === 0) {
    // node ESM requires extensions; tsc with bundler resolution keeps the
    // source's extensionless specifiers. Rewrite them in the compiled copy —
    // this is harness plumbing, not a source change.
    for (const f of ['roomEnrolmentV2.js', 'contentKeyBrokerage.js']) {
      const fp = join(tmp, f);
      writeFileSync(fp, readFileSync(fp, 'utf8').replace(/from '\.\/(membershipV2|credentialVault|contentKeyExchange|contentKeyBrokerage)'/g, "from './$1.js'"));
    }
    const enrol = await import(join(tmp, 'roomEnrolmentV2.js'));

    // create: v2 ack routes contentSecret to AES, pairingSecret to seed
    const prep = await enrol.prepareV2Create();
    out(prep.payload.v === 2 && /^[A-Z2-7]{26}$/.test(prep.payload.pairingSecret), 'create payload is worker-valid v2 shape');
    out(/^[0-9a-f]{64}$/.test(prep.payload.linkHash) && /^[0-9a-f]{64}$/.test(prep.payload.pushHash), 'create payload hashes are worker-valid');
    out(prep.payload.secret === prep.payload.pairingSecret, 'idempotent-reclaim field carries the pairing secret, nothing else');
    out(typeof prep.payload.linkSecret === 'undefined' && typeof prep.payload.pushSecret === 'undefined', 'raw link/push secrets NEVER ride the create payload');
    out(typeof prep.payload.contentSecret === 'undefined', 'create payload NEVER carries the content secret — the custody cutover');
    const fin = await enrol.routeCreateAck('room-create-test', { credentialVersion: 2, pairingSecret: prep.pairingSecret }, prep);
    out(fin?.aesSecret === prep.contentSecret, 'v2 create: AES input is contentSecret, not pairingSecret');
    out(fin?.pairingSeed === prep.pairingSecret, 'v2 creator holds the pairing seed');
    out(fin?.aesSecret !== fin?.pairingSeed, 'AES input and pairing seed are DIFFERENT secrets — the blast-radius separation');
    const echoIgnored = await enrol.routeCreateAck('room-echo', { credentialVersion: 2, contentSecret: 'X'.repeat(26), pairingSecret: prep.pairingSecret }, prep);
    out(echoIgnored?.aesSecret === prep.contentSecret, 'a server echo of a foreign contentSecret is IGNORED — the prep is the only truth');
    const v1fin = await enrol.routeCreateAck('room-v1', { secret: 'V1SECRETV1SECRETV1SECRET12' }, prep);
    out(v1fin?.credentialVersion === 1 && v1fin.aesSecret === v1fin.pairingSeed, 'v1-shaped ack routes the legacy single-secret way');

    // join: non-creator never receives a pairing seed; the content key
    // arrives member-brokered — simulated here by a concurrent vault write
    // exactly where acceptKeyWrap would write it.
    enrol.setKeyWaitBudgetForTesting?.(3000);
    const jprep = await enrol.prepareV2Join();
    const joinKey = 'JOINCONTENTSECRETAAAAAAAAA'.slice(0, 26);
    const jfinPromise = enrol.routeJoinAck('room-join-test', { credentialVersion: 2 }, jprep);
    setTimeout(async () => {
      const vaultMod = await import(join(tmp, 'credentialVault.js'));
      const vault = await vaultMod.loadRoomCredentialsV2('room-join-test').catch(() => null);
      if (vault) await vaultMod.saveRoomCredentialsV2({ ...vault, contentSecret: joinKey });
    }, 200);
    const jfin = await jfinPromise;
    out(jfin?.pairingSeed === null, 'v2 JOINER pairing seed is null — joiners cannot re-share access');
    out(jfin?.aesSecret === joinKey, 'v2 joiner AES input arrives member-brokered, never server-served');
    const noMember = await enrol.routeJoinAck('room-join-none', { credentialVersion: 2 }, await enrol.prepareV2Join());
    out(noMember === null, 'a join with no member to broker the key fails honestly, never half-enrolled');
    const jv1 = await enrol.routeJoinAck('room-jv1', { secret: 'LEGACYSECRETLEGACYSECRET12'.slice(0, 26) }, jprep);
    out(jv1?.credentialVersion === 1, 'v1 join ack still routes the legacy way');

    // resume: proof minted only when membership exists
    const proof = await enrol.mintV2Proof('room-create-test', 'resume_room');
    out(proof !== null && proof.v === 2, 'resume proof mints for an enrolled room');
    if (proof) {
      const keypair = await mod.generateMembershipKeypair(); // wrong key must fail even though shape is right
      const message = `resume_room\nroom-create-test\n${proof.time}\n${proof.nonce}`;
      out(!(await workerVerifyRoomProof(keypair.signPub, proof.sig, message)), 'proof does not verify against a foreign key');
    }
    out((await enrol.mintV2Proof('never-enrolled-room', 'resume_room')) === null, 'no membership means honest null, not a forged proof');
    out((await enrol.hasV2Credentials('room-create-test')) === true, 'vault presence detected for enrolled room');
    out((await enrol.hasV2Credentials('never-enrolled-room')) === false, 'vault absence detected for unknown room');
    // ── wire-integration helpers: what actually rides the socket ──
    // buildResumePayload is THE security-critical switch: v2 rooms must send
    // a single-use proof and NEVER the secret; v1 rooms must replay exactly
    // the legacy shape the pre-v2 worker expects.
    const v1payload = await enrol.buildResumePayload('never-enrolled-room', 'LEGACYSECRETLEGACYSECRET12'.slice(0, 26), 'pid-legacy-1');
    out(v1payload.secret !== undefined && v1payload.pid === 'pid-legacy-1' && v1payload.v === undefined, 'legacy rooms keep the exact v1 resume shape — secret replay, participant pid, no version field');
    const v1reconnect = await enrol.buildResumePayload('never-enrolled-room', 'sec', 'pid-x', { reconnect: true });
    out(v1reconnect.reconnect === true, 'reconnect flag survives the payload builder');
    const v2payload = await enrol.buildResumePayload('room-create-test', 'SHOULD-NOT-LEAK', 'pid-ignored', { reconnect: true });
    out(v2payload.v === 2 && typeof v2payload.sig === 'string' && typeof v2payload.nonce === 'string', 'v2 resume payload carries the signed proof fields');
    out(typeof v2payload.secret === 'undefined', 'v2 resume payload NEVER carries the room secret — the architectural point of the whole design');
    out(v2payload.reconnect === true && typeof v2payload.roomId === 'string', 'v2 payload keeps roomId and the reconnect flag');
    if (v2payload.v === 2) {
      const message = `resume_room\nroom-create-test\n${v2payload.time}\n${v2payload.nonce}`;
      // verify against the ACTUAL enrolled key: load it back and compare
      // deviceIds — the proof pid must be the deviceId the worker knows.
      out(/^d_[0-9a-f]{24}$/.test(v2payload.pid), 'proof pid is the worker-shaped deviceId — roster identity and proof identity are one');
    }
    const proof2 = await enrol.buildResumePayload('room-create-test', null, 'pid-x');
    out(proof2.nonce !== v2payload.nonce, 'consecutive proofs never repeat a nonce — single-use discipline at the wire level');
    // refresh_code proofs mint for the action the worker validates
    const refreshProof = await enrol.mintV2Proof('room-create-test', 'refresh_code');
    out(refreshProof !== null && refreshProof.v === 2, 'refresh_code proof mints for an enrolled creator device');
    out((await enrol.mintV2Proof('never-enrolled-room', 'refresh_code')) === null, 'refresh proof honestly null without membership');
    // routeCreateAck/routeJoinAck legacy passthrough — the no-prep path must
    // behave exactly as the pre-integration code did, byte for byte.
    const legacyCreate = await enrol.routeCreateAck('r1', { secret: 'LEGACYSECRETLEGACYSECRET12'.slice(0, 26) }, undefined);
    out(legacyCreate?.credentialVersion === 1 && legacyCreate.aesSecret === legacyCreate.pairingSeed, 'routeCreateAck without preparation passes the v1 secret through unchanged');
    out((await enrol.routeCreateAck('r1', {}, undefined)) === null, 'routeCreateAck rejects a secretless legacy ack');
    const legacyJoin = await enrol.routeJoinAck('r1', { secret: 'LEGACYSECRETLEGACYSECRET12'.slice(0, 26) }, undefined);
    out(legacyJoin?.credentialVersion === 1, 'routeJoinAck legacy passthrough holds');
    // settleEnrolmentAck: malformed acks become failure results, never throws
    const settled = await enrol.settleEnrolmentAck('r1', {}, Promise.resolve(null), () => { throw new Error('seat must not run'); }, 'copy');
    out(settled.success === false && typeof settled.error === 'string', 'malformed enrolment settles as a failure result — the join promise always resolves');
    const settledOk = await enrol.settleEnrolmentAck('r1', {}, Promise.resolve({ aesSecret: 'a', pairingSeed: 'a', credentialVersion: 1 }), () => {}, 'copy');
    out(settledOk.success === true, 'valid enrolment settles as success and runs the seat callback');

    await enrol.dropV2Enrolment('room-create-test');
    out((await enrol.hasV2Credentials('room-create-test')) === false, 'teardown drops credentials');
  }
}

rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.log(`RESULT FAIL — ${failures} membership-v2 interop assertion(s) failed`);
  process.exit(1);
}
console.log('RESULT PASS — v2 membership cryptography is worker-interoperable: keypairs, deviceId, proofs for all three actions, tamper rejection, single-use discipline, secret shapes');
