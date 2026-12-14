// Circle pairing gate — the four moves, end to end, against a REAL Worker.
//
// Bundles the production `pairing.ts` (with its `api.ts` + `seal.ts`) and runs
// it against `wrangler dev` on 127.0.0.1:8787, so what is measured is the
// shipped code talking to the shipped Durable Object:
//   create → invite (client-owned secret) → join as pending → four emoji on both
//   sides → approve (wrap + signed chain entry) → the joiner unwraps K and can
//   read what the other device sealed → an invite is single use → a swapped key
//   changes the emoji → wrong code and non-member are refused.
//
// Start the Worker first:  npm run worker:dev
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.WORKER_URL || 'http://127.0.0.1:8787';

let passed = 0;
let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ok  ${name}${extra ? ' — ' + extra : ''}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
};

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sharetext-pairing-'));
const out = await build({
  entryPoints: {
    pairing: path.join(root, 'src', 'lib', 'circle', 'pairing.ts'),
    api: path.join(root, 'src', 'lib', 'circle', 'api.ts'),
    seal: path.join(root, 'src', 'lib', 'circle', 'seal.ts'),
    hybrid: path.join(root, 'src', 'lib', 'circle', 'hybridWrap.ts'),
    hopFlag: path.join(root, 'src', 'lib', 'hop', 'flag.ts'),
  },
  bundle: true, format: 'esm', platform: 'neutral', outdir: tmp, write: false, logLevel: 'silent',
});
for (const f of out.outputFiles) writeFileSync(f.path, f.contents);
const bust = '?t=' + Date.now();
const P = await import(pathToFileURL(path.join(tmp, 'pairing.js')).href + bust);
const A_ = await import(pathToFileURL(path.join(tmp, 'api.js')).href + bust);
const SEAL = await import(pathToFileURL(path.join(tmp, 'seal.js')).href + bust);
const H = await import(pathToFileURL(path.join(tmp, 'hybrid.js')).href + bust);
const { parseHopLink } = await import(pathToFileURL(path.join(tmp, 'hopFlag.js')).href + bust);

const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString('base64url');
const enc = new TextEncoder();

async function device() {
  const sign = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const dh = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const spki = await crypto.subtle.exportKey('spki', sign.publicKey);
  return {
    deviceId: b64(await crypto.subtle.digest('SHA-256', spki)).replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase(),
    signPub: b64(spki),
    dhPub: b64(await crypto.subtle.exportKey('spki', dh.publicKey)),
    // generateKey() returns PAIRS: the identity carries the private halves.
    sign: sign.privateKey,
    dh: dh.privateKey,
  };
}

const health = await fetch(`${BASE}/health`).catch(() => null);
if (!health || !health.ok) {
  console.log(`FAIL  the local Worker is not answering on ${BASE} — run \`npm run worker:dev\` first`);
  process.exit(1);
}

const A = await device();
const B = await device();
const C = await device();
const clientA = new A_.CircleClient(BASE, A);
const clientB = new A_.CircleClient(BASE, B);

// ── 1. create ───────────────────────────────────────────────────────────────
const material = await P.createCircle(clientA);
check('one device creates the circle and holds K', !!material.circleId && material.keyRaw.length === 32);

// ── 2. invite ───────────────────────────────────────────────────────────────
const invite = await P.startInvite(clientA, material.circleId);
check('an invite has a code, a client-owned secret and a fragment',
  /^[A-Z2-9]{8}$/.test(invite.code) && invite.joinSecret.length > 20 && invite.fragment.startsWith('#j='),
  invite.code);
check('the server never receives the join secret',
  !JSON.stringify(await clientA.readLog(material.circleId)).includes(invite.joinSecret));

const parsed = A_.parseInviteFragment(invite.fragment);
check('the fragment round-trips to (circleId, joinSecret)',
  parsed?.circleId === material.circleId && parsed?.joinSecret === invite.joinSecret);

// ── 3. join as pending ──────────────────────────────────────────────────────
const joined = await P.joinWithInvite(clientB, {
  circleId: material.circleId, inviteId: invite.inviteId, code: invite.code,
});
check('the joiner becomes pending with a transcript hash', /^[0-9a-f]{64}$/.test(joined.transcript));

const pending = await P.pendingJoiner(clientA, material.circleId);
check('the inviter sees exactly one pending device', pending?.deviceId === B.deviceId);

const membersBefore = await clientA.members(material.circleId);
check('a pending device is not a member yet', membersBefore.members.length === 1);

// ── 4a. the four emoji ──────────────────────────────────────────────────────
const sasA = await P.comparisonEmoji(A.dh, B.dhPub, invite.joinSecret, joined.transcript);
const sasB = await P.comparisonEmoji(B.dh, A.dhPub, invite.joinSecret, joined.transcript);
check('both devices show the same four emoji', sasA.join(' ') === sasB.join(' '), sasA.join(' '));

const sasEvil = await P.comparisonEmoji(C.dh, A.dhPub, invite.joinSecret, joined.transcript);
check('a swapped key produces different emoji', sasEvil.join(' ') !== sasA.join(' '), sasEvil.join(' '));

// ── 4b. approval ────────────────────────────────────────────────────────────
const approval = await P.approveJoiner({
  client: clientA, material, joiner: pending, myDh: A.dh,
});
check('approval wraps K for the joiner and records an epoch', !!approval.wrapped && approval.epoch === 1);

const opened = await P.unwrapFromInviter(B.dh, A.dhPub, approval.wrapped, material.circleId);
// K is an HKDF base key (ADR: never a raw bytes handle), so items are sealed
// with a per-item key derived from it — exactly what the app does.
const itemKeyA = await SEAL.deriveItemKey(material.key, 'item-1');
const itemKeyB = await SEAL.deriveItemKey(opened, 'item-1');
const iv = new Uint8Array(12);
const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, itemKeyA, enc.encode('hello other device'));
const clear = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, itemKeyB, sealed));
check('the joiner unwraps the same K and reads what the inviter sealed', clear === 'hello other device');

const membersAfter = await clientB.members(material.circleId);
check('the circle now lists two devices, and B can read it too',
  membersAfter.members.length === 2 && membersAfter.members.some((m) => m.deviceId === B.deviceId));
check('a wrap exists for the joiner at epoch 1',
  membersAfter.wraps.some((w) => w.deviceId === B.deviceId && w.epoch === 1));

// ── refusals ────────────────────────────────────────────────────────────────
let usedCode = '';
try {
  await P.joinWithInvite(await (async () => {
    const d = await device();
    return new A_.CircleClient(BASE, d);
  })(), { circleId: material.circleId, inviteId: invite.inviteId, code: '' });
} catch (err) { usedCode = err.code || err.message; }
check('a spent invite cannot link another device', usedCode === 'INVITE_USED', usedCode);

const wrongInvite = await P.startInvite(clientA, material.circleId);
let wrong = '';
try {
  await P.joinWithInvite(clientB, { circleId: material.circleId, inviteId: wrongInvite.inviteId, code: 'ZZZZZZZZ' });
} catch (err) { wrong = err.code || err.message; }
check('a wrong code is refused', wrong === 'BAD_CODE', wrong);

let outsider = '';
try {
  await new A_.CircleClient(BASE, C).members(material.circleId);
} catch (err) { outsider = err.code || err.message; }
check('a device outside the circle cannot read it', outsider === 'NOT_A_MEMBER', outsider);

let badId = '';
try {
  await new A_.CircleClient(BASE, B).invite(material.circleId, 'deadbeef');
} catch (err) { badId = err.code || err.message; }
check('the server rejects a malformed invite id', badId === 'BAD_INVITE', badId);

// ── hybrid post-quantum pairing (v2) ──────────────────────────────────────
// The same four moves, with both sides carrying ML-KEM-768 keys. The wrap on
// the wire must be the v2 format, it must unwrap to the same K only with the
// right KEM private half, and a classical device must still join the very
// same circle — the negotiation is per-device, never a flag day.
const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');

async function hybridDevice() {
  const d = await device();
  const pair = ml_kem768.keygen();
  return { ...d, kemPub: Buffer.from(pair.publicKey).toString('base64url'), kemPriv: pair.secretKey };
}

const E = await hybridDevice();
const clientE = new A_.CircleClient(BASE, E);
const invite2 = await P.startInvite(clientA, material.circleId);
const joinedE = await P.joinWithInvite(clientE, {
  circleId: material.circleId, inviteId: invite2.inviteId, code: invite2.code,
});
check('hybrid device becomes pending', /^[0-9a-f]{64}$/.test(joinedE.transcript));

const pendingE = await P.pendingJoiner(clientA, material.circleId);
check('the inviter sees the KEM key on the pending record',
  typeof pendingE?.kemPub === 'string' && pendingE.kemPub.length > 1000,
  (pendingE?.kemPub ?? '').length + ' chars');

const approvalE = await P.approveJoiner({
  client: clientA, material, joiner: pendingE, myDh: A.dh,
});
check('a hybrid joiner is wrapped in the v2 format', approvalE.wrapped.startsWith('v2.'),
  approvalE.wrapped.slice(0, 12));

const rawE = await P.unwrapRawFromInviter(E.dh, A.dhPub, approvalE.wrapped, material.circleId, E.kemPriv);
check('the hybrid wrap unwraps to K with the right KEM key', rawE.length === 32);

// Same K proof: derive item keys on both sides and open each other's ciphertext.
const keyE = await SEAL.importCircleKey(rawE);
const itemKeyE = await SEAL.deriveItemKey(keyE, 'item-pqc');
const itemKeyA2 = await SEAL.deriveItemKey(material.key, 'item-pqc');
const iv2 = new Uint8Array(12);
const sealed2 = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv2 }, itemKeyA2, enc.encode('post-quantum hello'));
const clear2 = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv2 }, itemKeyE, sealed2));
check('hybrid-joined device reads what the inviter sealed', clear2 === 'post-quantum hello');

// The wrong KEM private key must fail loudly, never produce wrong plaintext.
const evilPair = ml_kem768.keygen();
let hybridTamper = '';
try {
  await P.unwrapRawFromInviter(E.dh, A.dhPub, approvalE.wrapped, material.circleId, evilPair.secretKey);
} catch (err) { hybridTamper = err?.name === 'OperationError' ? 'OperationError' : (err.code || err.message || 'thrown'); }
check('the wrong KEM key cannot open the hybrid wrap', hybridTamper !== '', hybridTamper || 'no error');

// Without the KEM key at all the unwrap must refuse, not silently downgrade.
let noKem = '';
try {
  await P.unwrapRawFromInviter(E.dh, A.dhPub, approvalE.wrapped, material.circleId);
} catch (err) { noKem = err.code || err.message; }
check('a v2 wrap without a KEM key fails closed', noKem === 'NO_KEM_KEY', noKem);

// The classical path still works in the same circle: C joins without kem keys.
const invite3 = await P.startInvite(clientA, material.circleId);
await P.joinWithInvite(await (async () => {
  const d = await device();
  return new A_.CircleClient(BASE, d);
})(), { circleId: material.circleId, inviteId: invite3.inviteId, code: invite3.code });
const pendingC = await P.pendingJoiner(clientA, material.circleId);
const approvalC = await P.approveJoiner({ client: clientA, material, joiner: pendingC, myDh: A.dh });
check('a classical joiner still gets a v1 wrap in the same circle',
  !approvalC.wrapped.startsWith('v2.') && approvalC.wrapped.split('.').length === 2,
  approvalC.wrapped.slice(0, 12));

// ── the take-back: a pending joiner can un-ask, and only itself ──────────
// "Stop waiting" on the joiner is only honest if the inviter's confirm
// screen stops offering the device that walked away — and only the device
// whose key is on the pending record may ever remove it.
const invite4 = await P.startInvite(clientA, material.circleId);
const D = await device();
const clientD = new A_.CircleClient(BASE, D);
await P.joinWithInvite(clientD, { circleId: material.circleId, inviteId: invite4.inviteId, code: invite4.code });
check('a fresh join is pending before the take-back',
  (await clientA.pending(material.circleId)).pending.some((m) => m.deviceId === D.deviceId));

const withdrew = await clientD.withdraw(material.circleId);
check('the joiner takes its own request back', withdrew.ok === true);
check('the inviter no longer sees the withdrawn device',
  !(await clientA.pending(material.circleId)).pending.some((m) => m.deviceId === D.deviceId));

let twiceGone = '';
try {
  await clientD.withdraw(material.circleId);
} catch (err) { twiceGone = err.code || err.message; }
check('taking back twice is a clean NO_PENDING', twiceGone === 'NO_PENDING', twiceGone);

// A third device knows the victim's deviceId but not its key: the server must
// verify against the stored record, so the forged take-back dies on the sig.
const invite5 = await P.startInvite(clientA, material.circleId);
const F = await device();
const clientF = new A_.CircleClient(BASE, F);
await P.joinWithInvite(clientF, { circleId: material.circleId, inviteId: invite5.inviteId, code: invite5.code });
const G = await device();
const clientG = new A_.CircleClient(BASE, G);
let forged = '';
try {
  // withdraw() signs as G but names G in the body — a forged take-back names
  // the VICTIM instead, which is what must fail. Reach into openCall's shape:
  // same path, victim's deviceId in the body, attacker's key on the wire.
  await clientG.openCall(`/circle/${material.circleId}/withdraw`, { deviceId: F.deviceId });
} catch (err) { forged = err.code || err.message; }
check('another device cannot take back what it never asked', forged === 'BAD_SIGNATURE' || forged === 'NO_PENDING', forged);
check('the victim is still pending after the forged attempt',
  (await clientA.pending(material.circleId)).pending.some((m) => m.deviceId === F.deviceId));

// The legacy link has exactly the deployed three-field shape.
const legacyLink = `#hop=${material.circleId}.${invite.joinSecret}.${b64(Buffer.from(A.dhPub, 'base64url').subarray(26))}`;
check('a hybrid-capable app still recognizes a deployed inviter link', parseHopLink(legacyLink)?.version === 1);

const xA = await H.newHybridDh();
const xF = await H.newHybridDh();
const HybridJoiner = await hybridDevice();
const hybridClient = new A_.CircleClient(BASE, HybridJoiner);
const circleId = material.circleId;
const secret = A_.newJoinSecret();
const inviterSign = await H.signingKeyDigest(A.signPub);
const inviteId = await H.hybridInviteId(circleId, secret, xA.publicKey, inviterSign);
const issued = await clientA.invite(circleId, inviteId, 3);
const link = `#hop=v3.${circleId}.${secret}.${xA.publicKey}.${inviterSign}`;
check('v3 is explicit and fits the in-room link limit', issued.hopVersion === 3 &&
  parseHopLink(link)?.version === 3 && `https://sharetexts.online/${link}`.length <= 400);

async function failureName(run) {
  try { await run(); return ''; }
  catch (error) { return error.code || error.name; }
}

const stripped = await A_.inviteIdFor(secret);
check('stripping the v3 link keys cannot make an existing legacy invite',
  await failureName(() => hybridClient.join(circleId, { inviteId: stripped, code: '' })) === 'NO_INVITE');
check('v3 invite rejects a join with hybrid keys omitted',
  await failureName(() => hybridClient.join(circleId, { inviteId, code: '' })) === 'BAD_KEYS');
check('legacy invites do not accept a hybrid Hop wire request',
  await failureName(() => hybridClient.join(circleId, { inviteId: wrongInvite.inviteId, code: '', hopX25519: xF.publicKey })) === 'BAD_KEYS');
await hybridClient.join(circleId, { inviteId, code: '', hopX25519: xF.publicKey });
const supplied = (await clientA.pending(circleId)).pending.find(row => row.deviceId === HybridJoiner.deviceId);
check('v3 pending record keeps the signed join keys with the invite', supplied?.inviteId === inviteId &&
  supplied.hopX25519 === xF.publicKey && supplied.kemPub === HybridJoiner.kemPub);
const fields = {
  circleId, inviteId, inviterDh: xA.publicKey, inviterSign,
  joinerId: HybridJoiner.deviceId, joinerDh: xF.publicKey, joinerSign: HybridJoiner.signPub, joinerKem: HybridJoiner.kemPub,
};
const transcript = await H.hybridTranscript(fields);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sas1 = await H.hybridEmoji(xA.privateKey, xF.publicKey, secret, transcript);
const sas2 = await H.hybridEmoji(xF.privateKey, xA.publicKey, secret, transcript);
check('both v3 peers derive the same four emoji', same(sas1, sas2));
const differentTranscript = await H.hybridTranscript({ ...fields, joinerKem: b64(evilPair.publicKey) });
check('replacing the KEM public key changes the v3 pairing transcript',
  !same([...transcript], [...differentTranscript]));
const wrapped3 = await H.wrapCircleKeyV3(xA.privateKey, xF.publicKey, HybridJoiner.kemPub, material.keyRaw, transcript);
const wrapped1 = P.serializeWrap(await SEAL.wrapCircleKey(A.dh, HybridJoiner.dhPub, material.keyRaw, circleId));
const expectedHop = { inviteId, hopX25519: xF.publicKey, kemPub: HybridJoiner.kemPub, signPub: HybridJoiner.signPub };
const approvalV3 = { deviceId: HybridJoiner.deviceId, wrapped: wrapped3, sig: await clientA.signLogBody('v3 pairing check'), expectedHop };
check('a v3 pending request cannot be approved with a legacy wrap',
  await failureName(() => clientA.approve(circleId, { ...approvalV3, wrapped: wrapped1 })) === 'PENDING_CHANGED');
check('v3 approval requires the exact pending public keys',
  await failureName(() => clientA.approve(circleId, { ...approvalV3, expectedHop: { ...expectedHop, kemPub: b64(evilPair.publicKey) } })) === 'PENDING_CHANGED');
await clientA.approve(circleId, approvalV3);
const delivered = (await hybridClient.members(circleId)).wraps.find(row => row.deviceId === HybridJoiner.deviceId);
check('v3 wrap survives the Worker and opens to the same circle key', Boolean(delivered) &&
  same([...material.keyRaw], [...await H.unwrapCircleKeyV3(xF.privateKey, xA.publicKey, HybridJoiner.kemPriv, delivered.wrapped, transcript)]));
check('v3 opening refuses a legacy wrap',
  await failureName(() => H.unwrapCircleKeyV3(xF.privateKey, xA.publicKey, HybridJoiner.kemPriv, wrapped1, transcript)) !== '');
check('v3 opening rejects the wrong KEM key',
  await failureName(() => H.unwrapCircleKeyV3(xF.privateKey, xA.publicKey, evilPair.secretKey, wrapped3, transcript)) === 'OperationError');
check('v3 opening rejects the wrong transcript',
  await failureName(() => H.unwrapCircleKeyV3(xF.privateKey, xA.publicKey, HybridJoiner.kemPriv, wrapped3, differentTranscript)) === 'OperationError');

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
