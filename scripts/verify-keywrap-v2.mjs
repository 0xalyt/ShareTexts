/**
 * Cryptographic proof for the Phase B content-key brokerage
 * (src/lib/session/contentKeyExchange.ts). A green run proves:
 *   1. a member's wrap unwraps joiner-side to the exact contentSecret,
 *   2. a wrap whose signed joiner-key is NOT the joiner's own is rejected
 *      (the relay-substitution attack — load-bearing, see the phase doc),
 *   3. a wrap signed by a non-rostered key is rejected,
 *   4. a tampered ciphertext is rejected,
 *   5. a foreign ECDH private half cannot unwrap,
 *   6. consecutive wraps never repeat (fresh ephemeral + iv every time).
 *
 *   node scripts/verify-keywrap-v2.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repoRoot = new URL('..', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'keywrap-'));
const tsc = spawnSync('npx', ['tsc', 'src/lib/session/contentKeyExchange.ts', 'src/lib/session/membershipV2.ts', '--outDir', tmp, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: repoRoot, encoding: 'utf8' });
if (tsc.status !== 0) {
  console.error('FAIL  keywrap modules do not compile standalone\n' + (tsc.stderr || tsc.stdout));
  process.exit(1);
}
const kx = await import(join(tmp, 'contentKeyExchange.js'));
const mv2 = await import(join(tmp, 'membershipV2.js'));

let failures = 0;
const out = (ok, label, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const roomId = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const contentSecret = 'AAAAAAAAAAAAAAAAAAAAAAAAAA'; // 26-char base32 shape, per v2

const memberKeypair = await mv2.generateMembershipKeypair();
const joinerKeypair = await mv2.generateMembershipKeypair();
const memberPid = memberKeypair.deviceId;
const joinerPid = joinerKeypair.deviceId;
const roster = { [memberPid]: memberKeypair.signPub, [joinerPid]: joinerKeypair.signPub };

const joinerKx = await kx.generateEnrolmentKeyExchange();

// 1. round trip
const wrap = await kx.wrapContentKey({
  roomId, fromPid: memberPid, toPid: joinerPid,
  joinerEcdhPub: joinerKx.ecdhPub, contentSecret, signKeypair: memberKeypair,
});
out(!!wrap, 'member produces a wrap');
const unwrapped = wrap && await kx.unwrapContentKey(wrap, joinerKx, roster);
out(unwrapped === contentSecret, 'joiner unwraps the exact contentSecret');

// 2. substitution attack: relay swaps the joiner key, member wraps to the
//    attacker's key — the joiner must reject because the signed tuple names
//    a key that is not its own.
const attackerKx = await kx.generateEnrolmentKeyExchange();
const evilWrap = await kx.wrapContentKey({
  roomId, fromPid: memberPid, toPid: joinerPid,
  joinerEcdhPub: attackerKx.ecdhPub, contentSecret, signKeypair: memberKeypair,
});
const evilResult = evilWrap && await kx.unwrapContentKey(evilWrap, joinerKx, roster);
out(evilResult === null, 'substituted-key wrap is rejected by the real joiner');
// ...and the attacker CAN unwrap it — proof the attack is real, not theoretical
const attackerResult = evilWrap && await kx.unwrapContentKey(evilWrap, attackerKx, roster);
out(attackerResult === contentSecret, 'control: the attacker would have read it without the binding');

// 3. non-rostered signer
const strangerKeypair = await mv2.generateMembershipKeypair();
const strangerWrap = await kx.wrapContentKey({
  roomId, fromPid: memberPid, toPid: joinerPid,
  joinerEcdhPub: joinerKx.ecdhPub, contentSecret, signKeypair: strangerKeypair,
});
// signature IS valid under the stranger's key — but the stranger's pid is
// impersonating a rostered member. Verification must fail because the
// roster pin maps fromPid to the REAL member's signPub.
const strangerResult = strangerWrap && await kx.unwrapContentKey(strangerWrap, joinerKx, roster);
out(strangerResult === null, 'wrap signed by a non-rostered key is rejected');

// 4. tampered ciphertext
if (wrap) {
  const tampered = { ...wrap, ciphertext: wrap.ciphertext.slice(0, -4) + (wrap.ciphertext.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
  const tamperedResult = await kx.unwrapContentKey(tampered, joinerKx, roster);
  out(tamperedResult === null, 'tampered ciphertext is rejected');
} else out(false, 'tampered ciphertext is rejected', 'no wrap to tamper');

// 5. foreign ECDH half
const foreignKx = await kx.generateEnrolmentKeyExchange();
const foreignResult = wrap && await kx.unwrapContentKey(wrap, foreignKx, roster);
out(foreignResult === null, 'foreign ECDH private half cannot unwrap');

// 6. freshness: two wraps of the same secret differ
const wrap2 = await kx.wrapContentKey({
  roomId, fromPid: memberPid, toPid: joinerPid,
  joinerEcdhPub: joinerKx.ecdhPub, contentSecret, signKeypair: memberKeypair,
});
out(!!wrap && !!wrap2 && wrap.ciphertext !== wrap2.ciphertext && wrap.memberEphPub !== wrap2.memberEphPub,
  'consecutive wraps never repeat (fresh ephemeral + iv)');

rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} keywrap assertion(s) FAILED`);
  process.exit(1);
}
console.log('\n[verify-keywrap-v2] GREEN — the brokerage cryptography holds');
