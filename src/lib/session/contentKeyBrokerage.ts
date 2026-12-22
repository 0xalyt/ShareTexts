/**
 * Phase B — the live brokerage between the key-exchange cryptography
 * (contentKeyExchange.ts) and the room's socket events. Kept out of
 * SessionContext deliberately: the god-file is under a shrink-only
 * ratchet and this orchestration is exactly the kind of logic that must
 * stay reviewable in isolation.
 *
 * Member side: when a rostered participant appears carrying an ecdhPub,
 * any device holding the contentSecret wraps it for that joiner and emits
 * a targeted key_wrap frame. Multiple members may wrap the same joiner —
 * harmless: the joiner accepts the first valid wrap and the rest unwrap
 * to the same secret.
 *
 * Joiner side: a key_wrap event is verified against the roster's public
 * keys and the joiner's own enrolment key; only then does the unwrapped
 * contentSecret touch the vault.
 */

import { wrapContentKey, unwrapContentKey, enrolmentKeyFor, dropEnrolmentKey, type ContentKeyWrap } from './contentKeyExchange';
import { loadMembershipKeypair } from './membershipV2';
import { loadRoomCredentialsV2, saveRoomCredentialsV2 } from './credentialVault';

/** Dedupe: one wrap attempt per (room, joiner) per page life. A joiner
 *  that somehow never unwraps (left before the wrap arrived) is re-wrapped
 *  on its next join — a new enrolment, a new ecdhPub, a new key. */
const wrapAttempts = new Set<string>();

/** The room's public-key roster as it arrives through acks and roster
 *  frames — public keys only, exactly what the wrap verification pins
 *  against. Memory-only, keyed roomId → pid → signPub. */
const rosterKeys = new Map<string, Record<string, string>>();
const keyReadyListeners = new Map<string, Set<(secret: string) => void>>();

/** Subscribe to the moment a verified peer-brokered content key arrives for
 *  a pending v2 room (Phase B slice B4). Returns an unsubscribe handle. */
export function onContentKeyReady(roomId: string, cb: (secret: string) => void): () => void {
  let set = keyReadyListeners.get(roomId);
  if (!set) { set = new Set(); keyReadyListeners.set(roomId, set); }
  let active = true;
  set.add(cb);
  // Catch wraps that landed in the vault between finalizeV2Join and subscribe.
  void loadRoomCredentialsV2(roomId).then(creds => {
    if (active && creds?.contentSecret) cb(creds.contentSecret);
  }).catch(() => {});
  return () => {
    active = false;
    set?.delete(cb);
    if (set && set.size === 0) keyReadyListeners.delete(roomId);
  };
}

export function noteRosterKeys(roomId: string, entries: Iterable<{ id?: string; pid?: string; signPub?: string }>): void {
  const map = rosterKeys.get(roomId) ?? {};
  for (const e of entries) {
    const pid = e.id ?? e.pid;
    if (pid && e.signPub) map[pid] = e.signPub;
  }
  rosterKeys.set(roomId, map);
}

export function rosterKeysFor(roomId: string): Record<string, string> {
  return rosterKeys.get(roomId) ?? {};
}

/** Harness observability: the verification lane counts these to prove the
 *  wrap path executed — evidence, not telemetry. */
function markWrapEvent(kind: string, detail = '') {
  const w = window as unknown as { __sharetextKeywrap?: string[] };
  w.__sharetextKeywrap = w.__sharetextKeywrap ?? [];
  w.__sharetextKeywrap.push(kind + (detail ? ':' + detail : ''));
}

/** Member side. Fire-and-forget by design: wrapping is a courtesy the
 *  room owes the joiner, never a blocker on the member's own session. */
export async function brokerWrapForJoiner(params: {
  roomId: string;
  joinerPid: string;
  joinerEcdhPub: string;
  myPid: string;
  emit: (event: 'key_wrap', payload: { roomId: string; wrap: ContentKeyWrap }) => void;
}): Promise<void> {
  const key = `${params.roomId}:${params.joinerPid}:${params.joinerEcdhPub.slice(0, 16)}`;
  if (wrapAttempts.has(key)) return;
  wrapAttempts.add(key);
  try {
    const [creds, keypair] = await Promise.all([
      loadRoomCredentialsV2(params.roomId),
      loadMembershipKeypair(params.roomId),
    ]);
    if (!creds?.contentSecret || !keypair) return;
    const wrap = await wrapContentKey({
      roomId: params.roomId,
      fromPid: params.myPid,
      toPid: params.joinerPid,
      joinerEcdhPub: params.joinerEcdhPub,
      contentSecret: creds.contentSecret,
      signKeypair: keypair,
    });
    if (!wrap) return;
    params.emit('key_wrap', { roomId: params.roomId, wrap });
    markWrapEvent('wrap-sent', params.joinerPid);
  } catch { /* courtesy path — never surface */ }
}

/** The whole member-side reaction to a peer_joined frame: record the
 *  public-key roster, wrap for every joiner carrying an enrolment key.
 *  `emit` is the socket's emit — the brokerage never touches transports. */
export function onPeerJoinedBrokerage(
  roomId: string,
  payload: { roster?: { participants?: unknown[] }; participant?: unknown },
  selfPid: string | null,
  emit: (event: 'key_wrap', pl: { roomId: string; wrap: ContentKeyWrap }) => void,
): void {
  if (!selfPid) return;
  const entries = (payload.roster?.participants ?? (payload.participant ? [payload.participant] : [])) as { id?: string; signPub?: string; ecdhPub?: string }[];
  noteRosterKeys(roomId, entries);
  for (const e of entries) {
    if (e.id && e.ecdhPub && e.id !== selfPid) {
      void brokerWrapForJoiner({ roomId, joinerPid: e.id, joinerEcdhPub: e.ecdhPub, myPid: selfPid, emit });
    }
  }
}

/** The joiner-side reaction to a key_wrap event — one line at the call
 *  site, all decisions here. Races the enrolment finalize: the wrap can
 *  arrive before the ack processing has written the roster keys or the
 *  keypair retention is visible, so acceptance retries briefly instead of
 *  dropping the only copy. The member's keepalive reseats re-announce the
 *  join and re-wrap anyway — this loop just makes the common case instant. */
export function onKeyWrapEvent(roomId: string, wrap: ContentKeyWrap): void {
  void (async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const secret = await acceptKeyWrap(wrap, rosterKeysFor(roomId));
      if (secret) return;
      await new Promise(r => setTimeout(r, 300));
    }
  })();
}

/** Joiner side. `rosterSignPubs` must be the public key roster exactly as
 *  the room delivered it (ack memberKeys ∪ roster frames). Returns the
 *  unwrapped contentSecret when the wrap is genuine — null otherwise. */
export async function acceptKeyWrap(
  wrap: ContentKeyWrap,
  rosterSignPubs: Record<string, string>,
): Promise<string | null> {
  markWrapEvent('wrap-seen');
  const own = enrolmentKeyFor(wrap.joinerEcdhPub);
  if (!own) { markWrapEvent('wrap-nokey'); return null; }
  const secret = await unwrapContentKey(wrap, own, rosterSignPubs).catch(() => null);
  if (!secret) { markWrapEvent('wrap-invalid:' + Object.keys(rosterSignPubs).length); return null; }
  dropEnrolmentKey(own.ecdhPub);
  // Persist over the vault record: in the B1+B2 transition the ack still
  // carries contentSecret, so this write confirms the wrap-derived key is
  // byte-identical to what the server custody delivered — and after the
  // B3 cutover this write is the ONLY way the vault gains the secret.
  try {
    const creds = await loadRoomCredentialsV2(wrap.roomId);
    if (creds) {
      if (creds.contentSecret && creds.contentSecret !== secret) {
        // The wrap and the server disagree — the server's custody is the
        // thing Phase B exists to eliminate, so the verified wrap wins,
        // but this divergence is exactly what must be visible in harnesses.
        markWrapEvent('divergence');
      }
      await saveRoomCredentialsV2({ ...creds, contentSecret: secret });
    }
    markWrapEvent('wrap-accepted');
  } catch { /* vault write failure must not eat the proof */ }
  const listeners = keyReadyListeners.get(wrap.roomId);
  if (listeners) {
    for (const cb of [...listeners]) {
      try { cb(secret); } catch { /* listener errors must not eat the key */ }
    }
  }
  return secret;
}
