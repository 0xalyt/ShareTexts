/**
 * Nearby-discovery protocol tests. Boots the built server (dist/server.cjs) on
 * a scratch port and drives the wire protocol end-to-end:
 *
 *   presence_announce / presence_list / presence_invite /
 *   presence_invite_result / withdrawal / TTL expiry / duplicate handling
 *   malformed-payload validation — and regression-checks the EXISTING
 *   create_room → join_with_link handshake (discovery must not disturb it).
 *
 * Run: npm run build && node scripts/verify-nearby.mjs
 */
import { io } from 'socket.io-client';
import { spawn } from 'child_process';
import { readFileSync, rmSync } from 'fs';

const PORT = 3577;
const URL = `http://127.0.0.1:${PORT}`;
const ENV = { ...process.env, PORT: String(PORT), NODE_ENV: 'production' };

let passed = 0, failed = 0;
function check(name, ok, extra = '') {
  if (ok) { passed++; console.log('  PASS', name); }
  else { failed++; console.error('  FAIL', name, extra ? JSON.stringify(extra).slice(0, 160) : ''); }
}
const waitMs = (ms) => new Promise(r => setTimeout(r, ms));
function uuid() { return crypto.randomUUID(); }

function connect() {
  return new Promise((resolve, reject) => {
    const s = io(URL, { transports: ['websocket'], timeout: 8000 });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}
function emitAck(s, event, payload) {
  return new Promise(resolve => s.timeout(6000).emit(event, payload, (err, res) =>
    resolve(err ? { success: false, error: String(err) } : res)));
}
// create_room takes ONLY an ack — a payload object would be bound as the cb.
const emitBare = (s, event) => new Promise(resolve => s.timeout(6000).emit(event, (err, res) => resolve(err ? { success: false, error: String(err) } : res)));

async function waitEvent(s, event, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), timeoutMs);
    s.once(event, (payload) => { clearTimeout(t); resolve(payload); });
  });
}

let server;
try {
  server = spawn(process.execPath, ['dist/server.cjs'], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', d => process.stdout.write('[srv] ' + d));
  server.stderr.on('data', d => process.stderr.write('[srv!] ' + d));
  for (let i = 0; i < 40; i++) {
    try { await connect().then(s => s.disconnect()); break; } catch { await waitMs(250); }
  }

  /* ================= EXISTING FLOW REGRESSION ================= */
  console.log('\n— existing connection flow —');
  const creator = await connect();
  const created = await emitBare(creator, 'create_room');
  check('create_room still works', created.success === true && !!created.roomId);
  const joiner = await connect();
  const peerJoined = waitEvent(creator, 'peer_joined'); // register BEFORE joining
  const linked = await emitAck(joiner, 'join_with_link', { roomId: created.roomId, secret: created.secret });
  check('join_with_link still works', linked.success === true && !!linked.secret);
  check('joiner got peer_joined', await peerJoined !== null);

  /* ================= ANNOUNCE & LIST ================= */
  console.log('\n— presence announce / list —');
  const A = await connect(); // inviter
  const B = await connect(); // invitee
  const devA = uuid(), devB = uuid();

  const trustAnnounceA = { salt: '1'.repeat(32), tag: 'a'.repeat(43) };
  const trustAnnounceB = { salt: '2'.repeat(32), tag: 'b'.repeat(43) };
  const annA = await emitAck(A, 'presence_announce', { deviceId: devA, name: 'Windows PC', trust: trustAnnounceA });
  check('announce A ok', annA.success === true && /^[0-9a-f]{32}$/.test(annA.token || ''));
  const annB = await emitAck(B, 'presence_announce', { deviceId: devB, name: 'iPhone', trust: trustAnnounceB });
  check('announce B ok', annB.success === true && annB.token !== annA.token);

  const list1 = await waitEvent(A, 'presence_list');
  const names1 = (list1?.devices || []).map(d => d.name);
  check('list broadcasts both devices', names1.includes('Windows PC') && names1.includes('iPhone'), names1);
  check('list has only token ids (no deviceIds/UUIDs)', (list1?.devices || []).every(d => /^[0-9a-f]{32}$/.test(d.id) && d.id !== devA && d.id !== devB));
  // The list carries the rich-presence contract (id · name · kind · browser ·
  // model) — the fields the client's DeviceArt and "Windows PC · Chrome"
  // rows render. The old id+name-only expectation predated rich presence and
  // could never pass against the shipped server.
  check('list entries carry the rich-presence fields', (list1?.devices || []).every(d => Object.keys(d).sort().join(',') === 'browser,id,kind,model,name,trust'), Object.keys(list1?.devices?.[0] || {}).sort().join(','));
  const listedA = (list1?.devices || []).find(d => d.name === 'Windows PC');
  const listedB = (list1?.devices || []).find(d => d.name === 'iPhone');
  check('list forwards exact rotating trust recognition tags',
    JSON.stringify(listedA?.trust) === JSON.stringify(trustAnnounceA) && JSON.stringify(listedB?.trust) === JSON.stringify(trustAnnounceB),
    (list1?.devices || []).map(d => d.trust || null));

  // Reciprocal discovery: a hidden observer must not receive the presence
  // list. Visibility is the consent boundary in both directions.
  const hidden = await connect();
  const hiddenLists = [];
  hidden.on('presence_list', payload => hiddenLists.push(payload));
  check('hidden observer withdrawal is acknowledged', (await emitAck(hidden, 'presence_withdraw')).success === true);
  hiddenLists.length = 0;
  const probe = await connect();
  await emitAck(probe, 'presence_announce', { deviceId: uuid(), name: 'Reciprocal probe' });
  await waitMs(1200);
  check('hidden observer receives no presence list', hiddenLists.length === 0, hiddenLists.length);

  // Names render as plain text: control chars and angle brackets must be
  // stripped server-side before they ever reach another browser.
  const C = await connect();
  const evilName = 'E<script>\u0000vil\nName\u001b';
  await emitAck(C, 'presence_announce', { deviceId: uuid(), name: evilName });
  const list2 = await waitEvent(A, 'presence_list');
  const evil = (list2?.devices || []).find(d => (d.name || '').startsWith('Escript'));
  check('XSS-y name sanitized (no < >, no control chars, capped 32)', !!evil && !/[<>\u0000-\u001f]/.test(evil.name) && evil.name.length <= 32, evil?.name);

  /* ================= INVITE → ACCEPT ================= */
  console.log('\n— invite / accept / decline —');
  const tokenA = annA.token, tokenB = annB.token;
  const invB = waitEvent(B, 'presence_invitation');
  const trustInvite = { key: 'k'.repeat(88), challenge: '3'.repeat(32), peerTag: 'p'.repeat(43), proof: 's'.repeat(88), automatic: true };
  const invRes = await emitAck(A, 'presence_invite', { deviceId: tokenB, trust: trustInvite });
  check('invite delivered with server nonce', invRes.success === true && typeof invRes.nonce === 'string' && /^[0-9a-f]{32}$/.test(invRes.nonce));
  check('invite acknowledgement carries the bounded answer window', invRes.expiresIn === 30_000, invRes.expiresIn);
  const gotB = await invB;
  check('invitee receives invitation with sanitized name', gotB?.from === tokenA && gotB?.name === 'Windows PC', gotB);
  check('invitation carries the same server nonce', gotB?.nonce === invRes.nonce);
  check('invitation carries the bounded answer window', gotB?.expiresIn === 30_000, gotB?.expiresIn);
  check('invitation forwards exact inviter trust material', JSON.stringify(gotB?.trust) === JSON.stringify(trustInvite), gotB?.trust || null);

  // Invitee creates a room, answers accept with credentials.
  const acceptedRoom = await emitBare(B, 'create_room');
  const ackA = waitEvent(A, 'presence_invite_result');
  const trustResult = { key: 'r'.repeat(88), proof: 'v'.repeat(88) };
  const ans = await emitAck(B, 'presence_invite_result', { to: tokenA, accepted: true, nonce: gotB.nonce, roomId: acceptedRoom.roomId, secret: acceptedRoom.secret, trust: trustResult });
  check('invite_result accepted ok', ans.success === true);
  const gotA = await ackA;
  check('inviter receives accept + room credentials', gotA?.accepted === true && gotA?.roomId === acceptedRoom.roomId && gotA?.secret === acceptedRoom.secret, gotA);
  check('answer forwards exact invitee trust material', JSON.stringify(gotA?.trust) === JSON.stringify(trustResult), gotA?.trust || null);
  check('credentials are a REAL room (join_with_link works)', (await emitAck(A, 'join_with_link', { roomId: acceptedRoom.roomId, secret: gotA.secret })).success === true);

  // Decline path.
  const D = await connect();
  const devD = uuid();
  const annD = await emitAck(D, 'presence_announce', { deviceId: devD, name: 'MacBook' });
  const invD = waitEvent(D, 'presence_invitation');
  await emitAck(A, 'presence_invite', { deviceId: annD.token });
  const gotD = await invD;
  const ackD = waitEvent(A, 'presence_invite_result');
  const declineTrust = { key: 'd'.repeat(88), proof: 'u'.repeat(88), untrusted: true };
  const declineAck = await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotD?.nonce, trust: declineTrust });
  check('decline answer is acknowledged', declineAck.success === true, declineAck);
  const gotDecline = await ackD;
  check('decline relayed', gotDecline?.accepted === false);
  check('decline forwards exact untrusted recovery marker', JSON.stringify(gotDecline?.trust) === JSON.stringify(declineTrust), gotDecline?.trust || null);

  /* ============ CANCELLATION ============= */
  // Closing the sender's waiting UI is not merely local state: while the
  // offer is still unanswered, cancellation must consume it atomically and
  // tell the invitee to close the request. Once an answer consumed the offer
  // first, the answer wins — the race is linearizable instead of stranding
  // one side in a room.
  const invCancel = waitEvent(D, 'presence_invitation');
  const cancelOffer = await emitAck(A, 'presence_invite', { deviceId: annD.token });
  const gotCancel = await invCancel;
  check('cancellation fixture invitation delivered', cancelOffer.success === true && gotCancel?.nonce === cancelOffer.nonce, gotCancel);
  const cancelAtInviter = waitEvent(A, 'presence_invite_cancelled');
  const cancelAtInvitee = waitEvent(D, 'presence_invite_cancelled');
  const cancelAck = await emitAck(A, 'presence_invite_cancel', { deviceId: annD.token, nonce: gotCancel?.nonce });
  check('pending invitation cancellation is acknowledged', cancelAck.success === true, cancelAck);
  check('cancellation reaches the inviter with its nonce', (await cancelAtInviter)?.nonce === gotCancel?.nonce);
  check('cancellation reaches the invitee with its nonce', (await cancelAtInvitee)?.nonce === gotCancel?.nonce);
  check('a cancelled invitation cannot be accepted later',
    (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotCancel?.nonce })).success === false);
  check('a cancellation cannot be replayed',
    (await emitAck(A, 'presence_invite_cancel', { deviceId: annD.token, nonce: gotCancel?.nonce })).success === false);

  const invWrongNonce = waitEvent(D, 'presence_invitation');
  await emitAck(A, 'presence_invite', { deviceId: annD.token });
  const gotWrongNonce = await invWrongNonce;
  check('a wrong nonce cannot cancel the live invitation',
    (await emitAck(A, 'presence_invite_cancel', { deviceId: annD.token, nonce: uuid().replace(/-/g, '') })).success === false);
  const wrongNonceAnswer = waitEvent(A, 'presence_invite_result');
  check('the invitation survives a wrong-nonce cancellation',
    (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotWrongNonce?.nonce })).success === true);
  check('the surviving answer is relayed after wrong-nonce cancellation', (await wrongNonceAnswer)?.accepted === false);

  const invRace = waitEvent(D, 'presence_invitation');
  await emitAck(A, 'presence_invite', { deviceId: annD.token });
  const gotRace = await invRace;
  const raceResult = waitEvent(A, 'presence_invite_result');
  check('answer-before-cancel consumes the invitation',
    (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotRace?.nonce })).success === true);
  check('cancellation after consumption loses the race',
    (await emitAck(A, 'presence_invite_cancel', { deviceId: annD.token, nonce: gotRace?.nonce })).success === false);
  check('the consumed answer still reaches the inviter', (await raceResult)?.accepted === false);

  /* ============ FORGERY / REPLAY REGRESSION ============ */
  // The red-team heatmap high finding: results used to be accepted from any
  // present device with only shape validation. Every one of these must fail.
  const evilNonce = uuid().replace(/-/g, '');
  check('forged result (no invitation) rejected', (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: true, nonce: evilNonce, roomId: uuid(), secret: 'x'.repeat(32) })).success === false);
  check('nonce-less result rejected', (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false })).success === false);
  // Real invitation A→D, then D's honest answer — and a byte-identical replay.
  const invD2 = waitEvent(D, 'presence_invitation');
  await emitAck(A, 'presence_invite', { deviceId: annD.token });
  const gotD2 = await invD2;
  const honest = await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotD2?.nonce });
  check('honest nonce answer accepted', honest.success === true);
  check('replayed answer rejected (single-use)', (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotD2?.nonce })).success === false);
  // Cross-device: an invitation for B cannot be answered by D even with B's nonce.
  const invB2 = waitEvent(B, 'presence_invitation');
  await emitAck(A, 'presence_invite', { deviceId: tokenB });
  const gotB2 = await invB2;
  check('cross-device answer rejected', (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotB2?.nonce })).success === false);
  await emitAck(B, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotB2?.nonce });
  // Withdrawal burns the offer even though the same deviceId re-announces to
  // the same per-process token: the old nonce must not resurrect it.
  const invD3 = waitEvent(D, 'presence_invitation');
  await emitAck(A, 'presence_invite', { deviceId: annD.token });
  const gotD3 = await invD3;
  const withdrawnAnswer = waitEvent(A, 'presence_invite_result');
  D.emit('presence_withdraw');
  const gotWithdrawnAnswer = await withdrawnAnswer;
  check('invitee withdrawal notifies the inviter with the exact nonce',
    gotWithdrawnAnswer?.accepted === false && gotWithdrawnAnswer?.nonce === gotD3?.nonce,
    gotWithdrawnAnswer);
  await waitMs(100);
  await emitAck(D, 'presence_announce', { deviceId: devD, name: 'MacBook' });
  check('withdrawal invalidates outstanding invitation', (await emitAck(D, 'presence_invite_result', { to: tokenA, accepted: false, nonce: gotD3?.nonce })).success === false);

  const I = await connect();
  await emitAck(I, 'presence_announce', { deviceId: uuid(), name: 'Leaving inviter' });
  const invD4 = waitEvent(D, 'presence_invitation');
  const leavingInvite = await emitAck(I, 'presence_invite', { deviceId: annD.token });
  const gotD4 = await invD4;
  check('inviter-withdrawal fixture invitation delivered', leavingInvite.success === true && gotD4?.nonce === leavingInvite.nonce, gotD4);
  const withdrawnCancel = waitEvent(D, 'presence_invite_cancelled');
  I.emit('presence_withdraw');
  const gotWithdrawnCancel = await withdrawnCancel;
  check('inviter withdrawal closes the invitee request with the exact nonce',
    gotWithdrawnCancel?.from === gotD4?.from && gotWithdrawnCancel?.to === annD.token && gotWithdrawnCancel?.nonce === gotD4?.nonce,
    gotWithdrawnCancel);
  check('inviter withdrawal invalidates the outstanding invitation',
    (await emitAck(D, 'presence_invite_result', { to: gotD4?.from, accepted: false, nonce: gotD4?.nonce })).success === false);
  I.disconnect();

  /* ================= VALIDATION ================= */
  console.log('\n— payload validation —');
  check('announce rejects non-uuid deviceId', (await emitAck(A, 'presence_announce', { deviceId: 'not-a-uuid', name: 'x' })).success === false);
  check('announce rejects missing deviceId', (await emitAck(A, 'presence_announce', { name: 'x' })).success === false);
  check('invite rejects unknown token', (await emitAck(A, 'presence_invite', { deviceId: 'f'.repeat(32) })).success === false);
  check('invite rejects malformed token', (await emitAck(A, 'presence_invite', { deviceId: '<script>' })).success === false);
  check('invite_result rejects bad room shape', (await emitAck(B, 'presence_invite_result', { to: tokenA, accepted: true, nonce: 'a'.repeat(32), roomId: 'x', secret: 'y' })).success === false);
  check('announce from seated device rejected', (await emitAck(joiner, 'presence_announce', { deviceId: uuid(), name: 'seated' })).success === false);

  /* ================= DUPLICATES & WITHDRAWAL ================= */
  console.log('\n— duplicates / withdrawal / expiry —');
  const E1 = await connect();
  const devE = uuid();
  await emitAck(E1, 'presence_announce', { deviceId: devE, name: 'First socket' });
  const listA = await waitEvent(A, 'presence_list');
  check('E present once', (listA?.devices || []).filter(d => d.name === 'First socket').length === 1);

  const E2 = await connect(); // same deviceId, new socket (refresh case)
  await emitAck(E2, 'presence_announce', { deviceId: devE, name: 'Refreshed name' });
  const listB = await waitEvent(A, 'presence_list');
  const eList = (listB?.devices || []).filter(d => d.name === 'Refreshed name');
  check('re-announce moves the seat to the new socket', eList.length === 1);
  await emitAck(E1, 'presence_invite', { deviceId: tokenA }); // old socket must NOT be in the pool anymore
  check('stale socket cannot invite (no longer present)', (await emitAck(E1, 'presence_invite', { deviceId: tokenA })).success === false);

  const withdrawn = await emitAck(E2, 'presence_withdraw');
  check('withdrawal is acknowledged for observer reconnects', withdrawn.success === true, withdrawn);
  await waitMs(1100); // coalesced broadcast
  const listC = await waitEvent(A, 'presence_list');
  check('withdrawal removes the device from lists', !(listC?.devices || []).some(d => d.name === 'Refreshed name'));

  // Disconnect implies withdrawal.
  const F = await connect();
  await emitAck(F, 'presence_announce', { deviceId: uuid(), name: 'Dying device' });
  await waitMs(400);
  F.disconnect();
  await waitMs(1100);
  const listD = await waitEvent(A, 'presence_list');
  check('socket disconnect withdraws presence', !(listD?.devices || []).some(d => d.name === 'Dying device'));

  // Seating a device removes it from the pool.
  const G = await connect();
  const annG = await emitAck(G, 'presence_announce', { deviceId: uuid(), name: 'About to seat' });
  const seated = await emitBare(G, 'create_room');
  await waitMs(1100);
  const listE = await waitEvent(A, 'presence_list');
  check('seated device no longer listed', !(listE?.devices || []).some(d => d.name === 'About to seat'));

  /* ================= TTL EXPIRY ================= */
  console.log('\n— TTL expiry —');
  const H = await connect();
  await emitAck(H, 'presence_announce', { deviceId: uuid(), name: 'Shortlived' });
  await waitMs(400);
  H.disconnect(); // already covered, but leave the socket gone
  // Force-expiry is covered by the 90s TTL; here we just verify the sweep
  // doesn't remove LIVE entries within one sweep cycle.
  const listF = await waitEvent(A, 'presence_list', 3000);
  check('live entries survive a sweep cycle', (listF?.devices || []).some(d => d.name === 'Windows PC'));

  A.disconnect(); B.disconnect(); C.disconnect(); D.disconnect(); E2.disconnect(); creator.disconnect(); joiner.disconnect(); G.disconnect(); hidden.disconnect(); probe.disconnect();
} catch (e) {
  failed++;
  console.error('TEST ERROR:', e);
} finally {
  if (server) { try { server.kill(); } catch { /* already gone */ } }
  try { rmSync('.stay-rooms.json', { force: true }); } catch { /* ignore */ }
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
