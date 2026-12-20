/**
 * Room credential v2 — enrolment orchestration (Phase A slices 3-5 of
 * docs/circuit-gateway-phaseA-slices.md). This module is the ONLY place
 * that understands how v2 secrets, keypairs and proofs flow through
 * create/join/resume; SessionContext calls these functions and routes the
 * results. Keeping the decision logic out of the context file is both the
 * ratchet's requirement and what makes the cryptography reviewable.
 *
 * The version-detection contract (docs/paul-room-v2.md:117): the worker's
 * acknowledgement shape tells the truth. A v2-capable client on the
 * Cloudflare transport always enrols v2-shaped — for v1 rooms the extra
 * fields are ignored and the ack carries `secret`; for v2 rooms the ack
 * carries `credentialVersion: 2` and `contentSecret`. The legacy socket.io
 * transport stays v1 deliberately — callers gate on signalingTransportMode.
 *
 * Secret routing, the heart of the whole design:
 *   v1: one secret is AES input + pairing seed + resume credential
 *   v2: contentSecret is AES input only; pairingSecret is the pairing seed
 *       (creator only); resume is a signed proof, never a secret replay
 */

import {
  generateLinkTicket,
  generateMembershipKeypair,
  generateRoomSecretsV2,
  persistMembershipKeypair,
  loadMembershipKeypair,
  deleteMembershipKeypair,
  mintProof,
  type MembershipKeypair,
  type MembershipProof,
} from './membershipV2';
import {
  saveRoomCredentialsV2,
  loadRoomCredentialsV2,
  deleteRoomCredentialsV2,
} from './credentialVault';
import { generateEnrolmentKeyExchange, retainEnrolmentKey, type EnrolmentKeyExchange } from './contentKeyExchange';
import { noteRosterKeys } from './contentKeyBrokerage';

export interface V2CreatePreparation {
  /** Fields merged into the create_room emit payload. Includes
   *  `secret: pairingSecret` — the same pairingSecret already present —
   *  so the worker's idempotent-reclaim path (an ack lost to a network
   *  drop means the retry must return the same room, not ROOM_EXISTS)
   *  works exactly as it does for v1. No additional exposure: the value
   *  was already in the payload. */
  payload: {
    v: 2;
    pairingSecret: string;
    linkHash: string;
    pushHash: string;
    signPub: string;
    secret: string;
  };
  keypair: MembershipKeypair;
  linkSecret: string;
  pushSecret: string;
  pairingSecret: string;
  contentSecret: string;
}

/** Generate everything a v2 room creation needs, before any network I/O. */
export async function prepareV2Create(): Promise<V2CreatePreparation> {
  const secrets = await generateRoomSecretsV2();
  const keypair = await generateMembershipKeypair();
  return {
    payload: {
      v: 2,
      pairingSecret: secrets.pairingSecret,
      linkHash: secrets.linkHash,
      pushHash: secrets.pushHash,
      signPub: keypair.signPub,
      secret: secrets.pairingSecret,
    },
    keypair,
    linkSecret: secrets.linkSecret,
    pushSecret: secrets.pushSecret,
    pairingSecret: secrets.pairingSecret,
    contentSecret: secrets.contentSecret,
  };
}

/** How long a v2 joiner waits for the member-brokered content key before
 *  the enrolment fails honestly. 60s covers a member tab reloading; the
 *  harness overrides it — waiting semantics are the product contract. */
// Ten minutes, not one: a memberless-room joiner waits for a member to
// come online and wrap the key — that is the honest semantics of a
// live-person-to-live-person room, and the joining surface escalates the
// wait truthfully (15s/40s copy, cancel always available). The roster-scan
// brokerage keys the joiner the moment any keyed member enters.
let keyWaitBudgetMs = 600_000;
export function setKeyWaitBudgetForTesting(ms: number): void {
  keyWaitBudgetMs = ms;
}

interface EnrolmentAckShape {
  secret?: string;
  credentialVersion?: number;
  contentSecret?: string;
  pairingSecret?: string;
  myParticipantId?: string;
  roster?: { participants?: Array<{ id?: string }> };
  /** v2 public-key roster (public halves only — worker/src/room.ts
   *  credentialAck). Feeds the key-wrap verification roster: a joiner
   *  verifies the wrap signer against exactly these keys. */
  memberKeys?: Record<string, { signPub?: string; ecdhPub?: string }>;
}

export interface FinalizedEnrolment {
  /** The AES key-derivation input for this room — v1: the room secret;
   *  v2: contentSecret. Everything downstream of key derivation is
   *  identical across versions. */
  aesSecret: string;
  /** The pairing-code seed when this device may display/refresh codes:
   *  v1 rooms — the room secret; v2 creator — pairingSecret; v2
   *  non-creator — null (the pairing surface must handle absence:
   *  joiners cannot re-share access in v2, that separation is the point). */
  pairingSeed: string | null;
  credentialVersion: 1 | 2;
  /** v2 only: the enrolment ticket for the share-link fragment. Creator
   *  create-flow only; joiners never re-share. */
  linkSecret?: string;
  /** Phase B slice B4: true when no online member delivered the wrapped key
   *  yet; the room seats in an honest waiting state until a member arrives. */
  contentKeyPending?: boolean;
}

/** Interpret a create ack and persist the v2 credentials it establishes.
 *  Returns the routed secrets, or null if the ack is malformed. */
async function finalizeV2Create(
  roomId: string,
  ack: EnrolmentAckShape,
  prep: V2CreatePreparation,
): Promise<FinalizedEnrolment | null> {
  if (ack.credentialVersion === 2) {
    // Phase B cutover: the ack never echoes contentSecret — the worker
    // cannot serve what it never holds. The creator's own prep is the key.
    noteRosterKeys(roomId, Object.entries(ack.memberKeys ?? {}).map(([pid, k]) => ({ id: pid, signPub: k.signPub })));
    await Promise.all([
      persistMembershipKeypair(roomId, prep.keypair),
      saveRoomCredentialsV2({
        roomId,
        contentSecret: prep.contentSecret,
        linkSecret: prep.linkSecret,
        pushSecret: prep.pushSecret,
        pairingSecret: prep.pairingSecret,
        credentialVersion: 2,
        createdAt: Date.now(),
      }),
    ]);
    return { aesSecret: prep.contentSecret, pairingSeed: prep.pairingSecret, credentialVersion: 2, linkSecret: prep.linkSecret };
  }
  // The worker fell back to v1 shape — possible only when the room already
  // existed and the create was actually a v1 reclaim. Route the legacy way.
  if (typeof ack.secret === 'string') {
    return { aesSecret: ack.secret, pairingSeed: ack.secret, credentialVersion: 1 };
  }
  return null;
}

export interface V2JoinPreparation {
  /** Fields merged into join_with_code / join_with_link payloads. For v1
   *  rooms these extra fields are ignored worker-side; the deviceId-shaped
   *  pid is a valid pid either way, so the join path is uniform. The
   *  ecdhPub brokers the Phase B content-key wrap: members wrap the room's
   *  contentSecret to this ephemeral key and the relay forwards ciphertext
   *  it cannot read. */
  payloadFields: { v: 2; signPub: string; ecdhPub: string };
  keypair: MembershipKeypair;
  keyExchange: EnrolmentKeyExchange;
}

export async function prepareV2Join(): Promise<V2JoinPreparation> {
  const keypair = await generateMembershipKeypair();
  const keyExchange = await generateEnrolmentKeyExchange();
  retainEnrolmentKey(keyExchange);
  return { payloadFields: { v: 2, signPub: keypair.signPub, ecdhPub: keyExchange.ecdhPub }, keypair, keyExchange };
}

/** Interpret a join ack (code or link) and persist v2 credentials when the
 *  room enrols v2. Joiner records never carry pairingSecret — the type
 *  makes that honest. The linkSecret a joiner used to enter is its own
 *  enrolment ticket, stored so link rotation semantics stay consistent. */
async function finalizeV2Join(
  roomId: string,
  ack: EnrolmentAckShape,
  prep: V2JoinPreparation,
  linkSecretUsed?: string,
): Promise<FinalizedEnrolment | null> {
  if (ack.credentialVersion === 2) {
    noteRosterKeys(roomId, Object.entries(ack.memberKeys ?? {}).map(([pid, k]) => ({ id: pid, signPub: k.signPub })));
    // Phase B cutover: the ack carries NO content key. The joiner is
    // credentialed immediately, but the key itself arrives wrapped from an
    // online member (key_wrap → acceptKeyWrap writes it into this same
    // vault record). Rooms are live-person-to-live-person: waiting for the
    // other device is the honest semantics, never server custody.
    await Promise.all([
      persistMembershipKeypair(roomId, prep.keypair),
      saveRoomCredentialsV2({
        roomId,
        contentSecret: '',
        linkSecret: linkSecretUsed ?? '',
        pushSecret: '',
        credentialVersion: 2,
        createdAt: Date.now(),
      }),
    ]);
    const hasOtherOnline = Array.isArray(ack.roster?.participants)
      && ack.roster.participants.some((p) => p?.id && p.id !== ack.myParticipantId);
    const fastWaitMs = hasOtherOnline ? Math.min(keyWaitBudgetMs, 2500) : 0;
    const deadline = Date.now() + fastWaitMs;
    let contentSecret = '';
    do {
      const creds = await loadRoomCredentialsV2(roomId).catch(() => null);
      if (creds?.contentSecret) { contentSecret = creds.contentSecret; break; }
      if (Date.now() >= deadline) break;
      await new Promise(r => setTimeout(r, 100));
    } while (Date.now() < deadline);
    if (!contentSecret) {
      return { aesSecret: '', pairingSeed: null, credentialVersion: 2, linkSecret: linkSecretUsed, contentKeyPending: true };
    }
    return { aesSecret: contentSecret, pairingSeed: null, credentialVersion: 2, linkSecret: linkSecretUsed };
  }
  if (typeof ack.secret === 'string') {
    return { aesSecret: ack.secret, pairingSeed: ack.secret, credentialVersion: 1 };
  }
  return null;
}

/** Mint a fresh single-use resume proof for a v2 room, or null when this
 *  device holds no membership for it (cleared storage, new profile — the
 *  honest degradation: re-enrol through a live code or link). */
async function prepareV2Resume(roomId: string): Promise<MembershipProof | null> {
  return mintV2Proof(roomId, 'resume_room');
}

/** Single-use signed proof for any v2 room action ('resume_room' |
 *  'refresh_code' | 'rotate_link'). Null when this device holds no keypair —
 *  the honest-degradation signal every caller must handle. */
export async function mintV2Proof(roomId: string, action: 'resume_room' | 'refresh_code' | 'rotate_link'): Promise<MembershipProof | null> {
  const keypair = await loadMembershipKeypair(roomId);
  if (!keypair) return null;
  return mintProof(keypair, action, roomId);
}

/** Whether this device holds v2 credentials for the room — the branch
 *  the resume path takes instead of secret replay. */
export async function hasV2Credentials(roomId: string): Promise<boolean> {
  const creds = await loadRoomCredentialsV2(roomId);
  return !!creds && creds.credentialVersion === 2;
}

/** Room teardown symmetry: credentials die with the room. */
export async function dropV2Enrolment(roomId: string): Promise<void> {
  await Promise.all([deleteMembershipKeypair(roomId), deleteRoomCredentialsV2(roomId)]);
}

/* ── Wire-integration helpers ───────────────────────────────────────────────
 * SessionContext is under a shrink-only line ratchet — the ack-routing
 * ceremony shared by the create/code/link paths lives here so each call site
 * is a single expression. Every helper returns a nullable/result shape so
 * callers keep their own failure UX; nothing here touches the network. */

export interface JoinAckShape {
  secret?: string;
  credentialVersion?: number;
  contentSecret?: string;
}

/** Route a create ack's secrets. Legacy transport (no preparation): the v1
 *  secret passes through unchanged. v2: the orchestrator validates and
 *  persists. Null = malformed ack — the caller rejects the flow. */
export async function routeCreateAck(
  roomId: string,
  ack: JoinAckShape,
  prep: V2CreatePreparation | undefined,
): Promise<FinalizedEnrolment | null> {
  if (!prep) return ack.secret ? { aesSecret: ack.secret, pairingSeed: ack.secret, credentialVersion: 1 } : null;
  return finalizeV2Create(roomId, ack, prep);
}

/** Route a join ack's secrets (code or link path — the ack shape is the
 *  same). `linkSecretUsed` is recorded in the vault for link enrolments. */
export async function routeJoinAck(
  roomId: string,
  ack: JoinAckShape,
  prep: V2JoinPreparation | undefined,
  linkSecretUsed?: string,
): Promise<FinalizedEnrolment | null> {
  if (!prep) return ack.secret ? { aesSecret: ack.secret, pairingSeed: ack.secret, credentialVersion: 1 } : null;
  return finalizeV2Join(roomId, ack, prep, linkSecretUsed);
}

/** Settle a successful join/create ack end to end: route the secrets, run
 *  the caller's seating side-effect with the routed credentials, produce the
 *  promise result. On malformed acks or any enrolment failure, produces a
 *  failure result instead of throwing — the join promise always resolves. */
export async function settleEnrolmentAck(
  roomId: string,
  ack: JoinAckShape,
  routed: Promise<FinalizedEnrolment | null>,
  seat: (fin: FinalizedEnrolment) => void,
  failureError: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const fin = await routed;
    if (!fin) return { success: false, error: 'Malformed room credentials.' };
    seat(fin);
    return { success: true };
  } catch {
    return { success: false, error: failureError };
  }
}


/** Build the resume_room payload for whichever credential generation the
 *  room uses. v2 rooms send a single-use signed proof instead of the room
 *  secret — the server verifies membership cryptographically and the secret
 *  never crosses the wire again after enrolment. Legacy rooms replay the
 *  secret exactly as before. Honest degradation: a v2 room whose keypair is
 *  missing falls back to the legacy shape, which the server rejects — the
 *  person rejoins fresh rather than silently holding a half-membership. */
/** Link rotation (Phase A slice 6): the creator — and only the creator,
 *  the worker checks pid against creatorPid — replaces the enrolment
 *  capability without closing the room. Returns null when this device is
 *  not a v2 creator for the room: no keypair, no credentials, or no
 *  pairingSecret in the vault (joiners never hold one — its presence IS
 *  the creator proof, see credentialVault). The payload carries the new
 *  ticket's HASH only; the secret itself never crosses the wire. */
export async function prepareLinkRotation(
  roomId: string,
): Promise<{ payload: Record<string, unknown>; linkSecret: string } | null> {
  const creds = await loadRoomCredentialsV2(roomId);
  if (!creds || creds.credentialVersion !== 2 || !creds.pairingSecret) return null;
  const proof = await mintV2Proof(roomId, 'rotate_link');
  if (!proof) return null;
  const ticket = await generateLinkTicket();
  return {
    payload: { ...proof, roomId, linkHash: ticket.linkHash },
    linkSecret: ticket.linkSecret,
  };
}

/** The whole rotation ceremony: prepare, emit, settle. The emit is
 *  injected so this module never touches the transport — the worker
 *  answer decides whether the vault updates. Returns the new ticket on
 *  success so the caller can refresh what the share surface displays. */
export async function executeLinkRotation(
  roomId: string,
  emit: (payload: Record<string, unknown>) => Promise<{ success: boolean }>,
): Promise<{ success: boolean; linkSecret?: string }> {
  const prep = await prepareLinkRotation(roomId).catch(() => null);
  if (!prep) return { success: false };
  const res = await emit(prep.payload).catch(() => ({ success: false }));
  if (!res.success) return { success: false };
  await settleLinkRotation(roomId, prep.linkSecret).catch(() => {});
  return { success: true, linkSecret: prep.linkSecret };
}

/** Persist the rotated ticket after the worker accepts it — the vault is
 *  the source of truth for everything the share surface displays. */
export async function settleLinkRotation(roomId: string, linkSecret: string): Promise<void> {
  const creds = await loadRoomCredentialsV2(roomId);
  if (!creds) return;
  await saveRoomCredentialsV2({ ...creds, linkSecret });
}

export async function buildResumePayload(
  roomId: string,
  secret: string | null,
  legacyPid: string,
  extra?: { reconnect?: boolean },
): Promise<Record<string, unknown>> {
  if (await hasV2Credentials(roomId)) {
    // v2: the proof's pid IS the deviceId, and join enrolment seated this
    // device under that same deviceId — one unified identity end to end
    // (worker: pid = deviceIdFromSignPub(signPub)). No separate participant
    // id crosses the wire for v2 rooms.
    const proof = await prepareV2Resume(roomId).catch(() => null);
    if (proof) return { ...proof, roomId, ...(extra ?? {}) };
  }
  return { roomId, secret, pid: legacyPid, ...(extra ?? {}) };
}
