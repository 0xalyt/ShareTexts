/**
 * hop.ts — linked devices, as one small API over the Circle engine.
 *
 * The Circle modules (`../circle/*`) already seal, queue, upload, pull and
 * acknowledge. This file is the product on top: one circle per browser
 * ("My devices"), a link that carries everything the second device needs, the
 * four-emoji check, device names, and a merged timeline.
 *
 * The versioned invite carries the join secret and the inviter's public
 * keys in the fragment. Only the invite digest is sent to the mailbox.
 *
 * Lazy by contract: nothing in the entry chunk imports this file.
 */
import { CircleClient, inviteIdFor, newJoinSecret, type CircleMember, type PendingCircleMember } from '../circle/api';
import { ensureDeviceIdentity, isCircleCapable, requestPersistence, type DeviceIdentity } from '../circle/keys';
import { approveJoiner, comparisonEmoji, createCircle, startInvite, unwrapRawFromInviter } from '../circle/pairing';
import { circleKeyBytes, forgetCircle, listCircles, openStoredCircle, saveCircle } from '../circle/store';
import { b64u, fromB64u, importCircleKey } from '../circle/seal';
import { CIRCLE_ORIGIN } from '../circle/endpoint';
import { cancelItem, enqueue, outboxItems, outboxItemState, retryItem, runOutbox, startOutbox, syncDelivered } from '../circle/outbox';
import { clearInbox, inboxBlob, inboxItems, markSeen, onInboxPull, refreshInbox, startInbox } from '../circle/inbox';
import { membershipDenialTracker } from './membershipDenials';
import { idbAll, idbDelete, idbPut, idbRequest, openDb } from '../circle/idb';
import type { ItemKind } from '../circle/items';
import type { ItemState } from '../itemState';
import { DEVICE_NAME_KEY } from '../session/deviceIdentity';
import { parseHopLink, readHopCache, writeHopCache, type HopDevice, type HopLink } from './flag';
import { CircleLive } from '../circle/live';
import { disablePush, enablePush, pushSupport } from '../circle/push';
import { hexOf } from '../binaryUtils';
import { hybridEmoji, hybridInviteId, hybridTranscript, newHybridDh, signingKeyDigest, unwrapCircleKeyV3, wrapCircleKeyV3 } from '../circle/hybridWrap';

/** The mailbox seals a whole item in memory; bigger files belong to a live room. */
/* The wall is gone. The old 25 MB cap existed because the whole file was
   read, packed, sealed and held in memory at once — three copies deep. The
   streaming pipeline moves one megabyte at a time, so the cap is now the
   protocol's own arithmetic: 200 chunks x ~1 MiB on the worker, with
   headroom for the header and the circle's byte budget. 190 MiB is the
   honest round number that never runs into either ceiling. */
export const HOP_MAX_BYTES = 190 * 1024 * 1024;
const HELLO_MIME = 'application/x-sharetexts-device';
const AUTOCOPY_KEY = 'sharetext.hop.autocopy';
const POLL_MS = 2000;

const SENT_DB = 'sharetext-hop';
const SENT_STORE = 'sent';
const sentUpgrade = (db: IDBDatabase) => {
  if (!db.objectStoreNames.contains(SENT_STORE)) db.createObjectStore(SENT_STORE, { keyPath: 'itemId' });
};

interface SentRecord {
  itemId: string;
  circleId: string;
  kind: ItemKind;
  text?: string;
  name?: string;
  size: number;
  at: number;
}

export type HopProblem =
  | 'UNSUPPORTED' | 'OFFLINE' | 'UNREACHABLE' | 'EXPIRED' | 'USED' | 'MISMATCH' | 'ALREADY_LINKED' | 'FULL' | 'TOO_BIG' | 'STORAGE' | 'WITHDRAWN' | 'UNKNOWN';

export class HopError extends Error {
  constructor(readonly problem: HopProblem) {
    super(problem);
    this.name = 'HopError';
  }
}

function problemOf(err: unknown): HopProblem {
  if (err instanceof HopError) return err.problem;
  const code = (err as { code?: string })?.code ?? '';
  if (code === 'INVITE_EXPIRED' || code === 'NO_INVITE' || code === 'NO_CIRCLE') return 'EXPIRED';
  if (code === 'INVITE_USED') return 'USED';
  // The joiner took the request back (or the sweep did): either way the
  // other device is not waiting any more, and saying so beats a generic
  // failure exactly when the inviter needs the real reason.
  if (code === 'NO_PENDING') return 'WITHDRAWN';
  if (code === 'CIRCLE_FULL') return 'FULL';
  if (code === 'STORAGE') return 'STORAGE';
  if (code === 'TOO_BIG') return 'TOO_BIG';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'OFFLINE';
  // The device is online and the mailbox still did not answer properly: that
  // is the service, and saying "check your network" would blame the person.
  if (err instanceof TypeError || /^HTTP_5|^FAILED$|^OVER_CAPACITY$/.test(code) || /Too many attempts/.test(code)) return 'UNREACHABLE';
  return 'UNKNOWN';
}

/** Run a step and turn whatever it throws into a HopError the UI can word. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw err instanceof HopError ? err : new HopError(problemOf(err));
  }
}

async function ctx(): Promise<{ identity: DeviceIdentity; client: CircleClient }> {
  if (!(await isCircleCapable())) throw new HopError('UNSUPPORTED');
  const identity = await ensureDeviceIdentity();
  return { identity, client: new CircleClient(CIRCLE_ORIGIN, identity) };
}

/* A P-256 SPKI is a fixed 26-byte header plus the 65-byte point. Only the
   point travels in the link, which keeps the QR a third smaller. */
const SPKI_P256 = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);
function pointOf(spki: string): string {
  const bytes = fromB64u(spki);
  return bytes.length === 91 ? b64u(bytes.slice(26)) : spki;
}
function spkiOf(point: string): string {
  const bytes = fromB64u(point);
  if (bytes.length !== 65) return point;
  const out = new Uint8Array(91);
  out.set(SPKI_P256);
  out.set(bytes, 26);
  return b64u(out);
}
const sameKey = (a: string, b: string): boolean => {
  const x = fromB64u(a);
  const y = fromB64u(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/** Both sides compute this themselves; the server's copy is never trusted. */
async function transcriptFor(circleId: string, inviteId: string, joinerDeviceId: string): Promise<string> {
  return hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${circleId}:${inviteId}:${joinerDeviceId}`))));
}

function myLabel(identity: DeviceIdentity): string {
  try {
    const name = localStorage.getItem(DEVICE_NAME_KEY)?.trim();
    if (name) return name.slice(0, 40);
  } catch { /* fall through */ }
  return identity.label;
}

/* ── the circle and its devices ─────────────────────────────────────────── */

async function myCircleId(): Promise<string | null> {
  const cached = readHopCache()?.circleId;
  const circles = await listCircles();
  if (cached && circles.some((c) => c.circleId === cached)) return cached;
  return circles[0]?.circleId ?? null;
}

async function hello(circleId: string): Promise<void> {
  const { identity } = await ctx();
  await enqueue({ circleId, kind: 'text', text: JSON.stringify({ label: myLabel(identity) }), mime: HELLO_MIME });
  void runOutbox().catch(() => {});
}

async function labelsFromInbox(circleId: string): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  for (const item of await inboxItems(circleId)) {
    if (item.mime !== HELLO_MIME || !item.text) continue;
    try {
      const label = String((JSON.parse(item.text) as { label?: string }).label ?? '').trim().slice(0, 40);
      if (label) labels.set(item.fromDevice, label);
    } catch { /* a malformed hello names nobody */ }
  }
  return labels;
}

/**
 * Two laptops of the same kind both call themselves "Linux PC". Number the
 * repeats in the order the devices joined, so every device in the circle
 * reaches the same names ("Linux PC", "Linux PC 2") without renaming anyone.
 */
function distinctLabels(members: Array<{ deviceId: string; label: string; joinedAt: number }>): Map<string, { label: string; raw: string }> {
  const ordered = [...members].sort((a, b) => a.joinedAt - b.joinedAt || a.deviceId.localeCompare(b.deviceId));
  const key = (l: string) => l.trim().toLocaleLowerCase();
  const taken = new Set(ordered.map((m) => key(m.label)));
  const used = new Set<string>();
  const out = new Map<string, { label: string; raw: string }>();
  for (const m of ordered) {
    let label = m.label;
    if (label && used.has(key(label))) {
      let n = 2;
      while (taken.has(key(`${m.label} ${n}`)) || used.has(key(`${m.label} ${n}`))) n += 1;
      label = `${m.label} ${n}`;
    }
    if (label) used.add(key(label));
    out.set(m.deviceId, { label, raw: m.label });
  }
  return out;
}

/**
 * Ask the mailbox who is in the circle and refresh the cached names. A device
 * that sees a new member introduces itself, so the newcomer learns every name
 * without anyone holding a directory.
 */
export async function refreshDevices(): Promise<HopDevice[]> {
  const circleId = await myCircleId();
  if (!circleId) {
    writeHopCache(null);
    return [];
  }
  const previous = readHopCache();
  let devices = previous?.circleId === circleId ? previous.devices : [];
  let introducedAs = previous?.circleId === circleId ? previous.introducedAs : undefined;
  try {
    const { identity, client } = await ctx();
    const { members } = await client.members(circleId);
    const labels = await labelsFromInbox(circleId);
    const others = members.filter((m) => m.deviceId !== identity.deviceId);
    const known = new Set(devices.map((d) => d.deviceId));
    const mine = myLabel(identity);
    if (others.length && (others.some((m) => !known.has(m.deviceId)) || introducedAs !== mine)) {
      // If the hello can't be queued, forget the name so the next refresh tries again.
      introducedAs = await hello(circleId).then(() => mine, () => undefined);
    } else {
      introducedAs = mine;
    }
    labels.set(identity.deviceId, mine);
    const named = distinctLabels(members.map((m) => ({
      ...m,
      label: labels.get(m.deviceId) ?? devices.find((d) => d.deviceId === m.deviceId)?.raw ?? '',
    })));
    devices = others.map((m) => ({ deviceId: m.deviceId, ...named.get(m.deviceId)! }));
  } catch {
    // Offline: the last known list is still the truth as far as we know.
  }
  const unread = (await inboxItems(circleId)).filter((i) => i.mime !== HELLO_MIME && !i.seen).length;
  writeHopCache({ circleId, devices, unread, introducedAs });
  return devices;
}

/* ── linking: the device that shows the code ────────────────────────────── */

export interface HopInvite {
  circleId: string;
  joinSecret: string;
  inviteId: string;
  expiresAt: number;
  link: string;
  /** Newest pending request that existed before this invite; older ones are stale. */
  baseline: number;
  hybrid?: Awaited<ReturnType<typeof newHybridDh>> & { signDigest: string };
}

/* ── pairing that survives a closed sheet ────────────────────────────────
 * The server keeps an invite — and the joiner's pending request — alive for
 * the full invite TTL no matter what the sheet does. Forgetting everything
 * on close therefore did not cancel anything; it only hid reality and, on
 * the inviter's side, invited a second zombie invite beside the first. Both
 * halves of a half-made link are written here for the rest of their short
 * lives, so a reopened sheet (or a reloaded page — the joiner stripped the
 * link out of the address bar on arrival) resumes the truth instead of
 * starting over. The joinSecret is pairing bootstrap material of the same
 * sensitivity as the circle keys already in IndexedDB, and it is wiped on
 * completion, cancellation or expiry — never outliving the invite itself. */
const STORED_INVITE_KEY = 'sharetext.hop.invite.v1';
const STORED_JOINING_KEY = 'sharetext.hop.joining.v1';
const PAIRING_DB = 'sharetext-hop-pairing';
const PAIRING_STORE = 'keys';
const pairingUpgrade = (db: IDBDatabase) => { db.createObjectStore(PAIRING_STORE, { keyPath: 'id' }); };
type HybridDh = Awaited<ReturnType<typeof newHybridDh>>;

async function readPairingKey(id: string): Promise<HybridDh | undefined> {
  const db = await openDb(PAIRING_DB, 1, pairingUpgrade);
  try {
    return await idbRequest<HybridDh | undefined>(db, PAIRING_STORE, 'readonly', s => s.get(id));
  } finally {
    db.close();
  }
}

async function savePairingKey(id: string, dh: HybridDh, expiresAt: number): Promise<void> {
  const keys = await idbAll<{ id: string; expiresAt: number }>(PAIRING_DB, 1, PAIRING_STORE, pairingUpgrade);
  for (const key of keys) {
    if (key.expiresAt <= Date.now()) forgetPairingKey(key.id);
  }
  await idbPut(PAIRING_DB, 1, PAIRING_STORE, pairingUpgrade, { id, ...dh, expiresAt });
}

function forgetPairingKey(id: string): void {
  void idbDelete(PAIRING_DB, 1, PAIRING_STORE, pairingUpgrade, id).catch(() => {});
}

export type StoredJoining = HopLink & {
  /** When this device stops waiting, matching the approval poll's deadline. */
  deadline: number;
};

async function writeStoredInvite(invite: HopInvite): Promise<void> {
  clearStoredInvite();
  const { hybrid, ...record } = invite;
  try {
    if (hybrid) await savePairingKey('invite:' + invite.inviteId, hybrid, invite.expiresAt);
    localStorage.setItem(STORED_INVITE_KEY, JSON.stringify(record));
  } catch { /* private mode: pairing stays memory-only */ }
}

export function readStoredInvite(): HopInvite | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORED_INVITE_KEY) || 'null') as HopInvite | null;
    if (!parsed || typeof parsed.circleId !== 'string' || typeof parsed.joinSecret !== 'string'
      || typeof parsed.inviteId !== 'string' || typeof parsed.link !== 'string'
      || typeof parsed.expiresAt !== 'number' || typeof parsed.baseline !== 'number') return null;
    if (parsed.expiresAt <= Date.now()) { clearStoredInvite(); return null; }
    return parsed;
  } catch {
    return null;
  }
}

export function clearStoredInvite(): void {
  try {
    const stored = JSON.parse(localStorage.getItem(STORED_INVITE_KEY) || 'null') as HopInvite | null;
    localStorage.removeItem(STORED_INVITE_KEY);
    if (stored && parseHopLink(stored.link)?.version === 3) forgetPairingKey('invite:' + stored.inviteId);
  } catch { /* nothing to forget */ }
}

/**
 * The stored invite worth resuming: unexpired, and minted for the circle this
 * device still belongs to. Anything else is debris from a circle that has
 * since been left or forgotten, and offering it would resurrect a dead room's
 * twin — so it is dropped instead.
 */
export async function liveStoredInvite(): Promise<HopInvite | null> {
  const stored = readStoredInvite();
  if (!stored) return null;
  const circleId = await myCircleId();
  if (circleId !== stored.circleId) { clearStoredInvite(); return null; }
  const link = parseHopLink(stored.link);
  if (link?.version === 3) {
    const dh = await readPairingKey('invite:' + stored.inviteId).catch(() => undefined);
    if (!dh || dh.publicKey !== link.dh) { clearStoredInvite(); return null; }
    return { ...stored, hybrid: { ...dh, signDigest: link.sign } };
  }
  return stored;
}

function writeStoredJoining(joining: StoredJoining): void {
  try { localStorage.setItem(STORED_JOINING_KEY, JSON.stringify(joining)); } catch { /* private mode: pairing stays memory-only */ }
}

export function readStoredJoining(): StoredJoining | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORED_JOINING_KEY) || 'null');
    if (!parsed || typeof parsed.deadline !== 'number') return null;
    if (parsed.deadline <= Date.now()) { clearStoredJoining(); return null; }
    const fragment = parsed.version === 3
      ? `v3.${parsed.circleId}.${parsed.joinSecret}.${parsed.dh}.${parsed.sign}`
      : `${parsed.circleId}.${parsed.joinSecret}.${parsed.point}`;
    const link = parseHopLink('#hop=' + fragment);
    return link ? { ...link, deadline: parsed.deadline } : null;
  } catch {
    return null;
  }
}

export function clearStoredJoining(): void {
  try {
    const stored = JSON.parse(localStorage.getItem(STORED_JOINING_KEY) || 'null') as StoredJoining | null;
    localStorage.removeItem(STORED_JOINING_KEY);
    if (stored?.version === 3) forgetPairingKey('join:' + stored.joinSecret);
  } catch { /* nothing to forget */ }
}

const inviting = new Map<boolean, Promise<HopInvite>>();

/** Two callers at once share one invite; otherwise each would create a circle. */
export function beginInvite(legacy = false): Promise<HopInvite> {
  const pending = inviting.get(legacy);
  if (pending) return pending;
  const other = inviting.get(!legacy);
  const next = (other ? other.catch(() => {}).then(() => makeInvite(legacy)) : makeInvite(legacy))
    .finally(() => { inviting.delete(legacy); });
  inviting.set(legacy, next);
  return next;
}

function makeInvite(legacy: boolean): Promise<HopInvite> {
  return guarded(async () => {
    const { identity, client } = await ctx();
    const dh = legacy || !identity.kemPub || !identity.kemPriv || (await capabilities(true)).hopVersion !== 3 ? undefined : await newHybridDh().catch(error => {
      if (error instanceof DOMException && error.name === 'NotSupportedError') return undefined;
      throw error;
    });
    const hybrid = dh && { ...dh, signDigest: await signingKeyDigest(identity.signPub) };
    const issue = async (id: string) => {
      if (!hybrid) return startInvite(client, id);
      const joinSecret = newJoinSecret();
      const inviteId = await hybridInviteId(id, joinSecret, hybrid.publicKey, hybrid.signDigest);
      const { expiresAt, hopVersion } = await client.invite(id, inviteId, 3);
      if (hopVersion !== 3) throw new HopError('UNREACHABLE');
      return { inviteId, joinSecret, expiresAt };
    };
    let circleId = await myCircleId();
    const fresh = async () => {
      const material = await createCircle(client);
      await saveCircle({ circleId: material.circleId, epoch: 1, createdAt: Date.now(), key: material.key, keyRaw: material.keyRaw });
      void requestPersistence();
      // A fresh circle means the line (if any) points at a mailbox that no
      // longer represents this device — move it before anyone joins.
      void ensureLive().catch(() => {});
      return material.circleId;
    };
    if (!circleId) circleId = await fresh();
    let invite;
    try {
      invite = await issue(circleId);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const others = readHopCache()?.devices.length ?? 0;
      // The mailbox no longer knows a circle nobody else ever joined: start over.
      if ((code !== 'NO_CIRCLE' && code !== 'NOT_A_MEMBER') || others > 0) throw err;
      await forgetCircle(circleId);
      circleId = await fresh();
      invite = await issue(circleId);
    }
    const { pending } = await client.pending(circleId).catch(() => ({ pending: [] as CircleMember[] }));
    const fragment = hybrid
      ? `v3.${circleId}.${invite.joinSecret}.${hybrid.publicKey}.${hybrid.signDigest}`
      : `${circleId}.${invite.joinSecret}.${pointOf(identity.dhPub)}`;
    const made: HopInvite = {
      circleId,
      joinSecret: invite.joinSecret,
      inviteId: invite.inviteId,
      expiresAt: invite.expiresAt,
      link: `${window.location.origin}/#hop=${fragment}`,
      baseline: Math.max(0, ...pending.map((p) => p.joinedAt)),
      hybrid,
    };
    // The mailbox will honor this invite for its full life whether or not the
    // sheet stays open — remembering it is what lets a reopened sheet resume
    // the wait (and what stops "show the code again" from minting zombie
    // invites beside one a joiner may be scanning right now).
    await writeStoredInvite(made);
    return made;
  });
}

export interface HopJoiner {
  member: PendingCircleMember;
  emoji: string[];
  hybrid?: { transcript: Uint8Array; dh: string; kem: string };
}

/** One look at the mailbox: has a device answered this invite yet? */
export async function findJoiner(invite: HopInvite): Promise<HopJoiner | null> {
  const { identity, client } = await ctx();
  const { pending } = await client.pending(invite.circleId);
  const member = pending.filter(p => invite.hybrid
    ? p.inviteId === invite.inviteId && p.hopX25519 && p.kemPub
    : !p.hopX25519 && (p.inviteId ? p.inviteId === invite.inviteId : p.joinedAt > invite.baseline)
  ).sort((a, b) => b.joinedAt - a.joinedAt)[0];
  if (!member) return null;
  if (invite.hybrid && member.hopX25519 && member.kemPub) {
    const transcript = await hybridTranscript({
      circleId: invite.circleId, inviteId: invite.inviteId, inviterDh: invite.hybrid.publicKey, inviterSign: invite.hybrid.signDigest,
      joinerId: member.deviceId, joinerDh: member.hopX25519, joinerSign: member.signPub, joinerKem: member.kemPub,
    });
    const emoji = await hybridEmoji(invite.hybrid.privateKey, member.hopX25519, invite.joinSecret, transcript);
    return { member, emoji, hybrid: { transcript, dh: member.hopX25519, kem: member.kemPub } };
  }
  const transcript = await transcriptFor(invite.circleId, invite.inviteId, member.deviceId);
  return { member, emoji: await comparisonEmoji(identity.dh, member.ecdhPub, invite.joinSecret, transcript) };
}

/** The person said the four emoji match: hand the circle key to the new device. */
export function approve(invite: HopInvite, joiner: HopJoiner): Promise<HopDevice[]> {
  return guarded(async () => {
    const { identity, client } = await ctx();
    const circle = await openStoredCircle(invite.circleId);
    const keyRaw = await circleKeyBytes(invite.circleId);
    if (!circle || !keyRaw) throw new HopError('UNKNOWN');
    try {
      let hybridWrap;
      if (invite.hybrid) {
        if (!joiner.hybrid || joiner.member.inviteId !== invite.inviteId) throw new HopError('MISMATCH');
        const { transcript, dh, kem } = joiner.hybrid;
        hybridWrap = {
          wrapped: await wrapCircleKeyV3(invite.hybrid.privateKey, dh, kem, keyRaw, transcript),
          expectedHop: { inviteId: invite.inviteId, hopX25519: dh, signPub: joiner.member.signPub, kemPub: kem },
        };
      }
      await approveJoiner({ client, material: { circleId: invite.circleId, keyRaw, key: circle.key }, joiner: joiner.member, myDh: identity.dh, hybridWrap });
    } finally {
      keyRaw.fill(0);
    }
    return linked(invite.circleId);
  });
}

/* ── linking: the device that scanned ───────────────────────────────────── */

export interface HopJoin {
  emoji: string[];
  /** When this device stops waiting — the honest end of the countdown. */
  deadline: number;
  /** Resolves with the other devices once the first device confirms. */
  done: Promise<HopDevice[]>;
  cancel(): void;
}

/* The approval wait is engine work, not sheet work: it keeps asking while
   the sheet is closed, because the mailbox's answer does not care whether
   anyone is looking. At most one machine runs per circle — reopening the
   sheet adopts it (see resumeJoin) instead of doubling the polls. */
let activeJoin: { circleId: string; joinSecret: string; join: HopJoin } | null = null;

/* A take-back in flight. Cancelling and immediately re-scanning is one
   gesture for an impatient user, and the two requests must not race on the
   wire: a withdrawal that lands AFTER the fresh join would delete the very
   request the new wait is counting on. joinLink awaits this before posting. */
let withdrawInFlight: Promise<unknown> | null = null;

/** Clear the remembered wait only if it belongs to this circle, so a dying
 *  machine can never erase the record of a newer one. */
function clearStoredJoiningFor(link: HopLink): void {
  try {
    const raw = localStorage.getItem(STORED_JOINING_KEY);
    const stored = raw && JSON.parse(raw) as StoredJoining | null;
    if (stored && stored.circleId === link.circleId && stored.joinSecret === link.joinSecret) clearStoredJoining();
  } catch { /* nothing to forget */ }
}

function approvalWait(args: {
  client: CircleClient;
  identity: DeviceIdentity;
  link: HopLink;
  inviterSpki: string;
  hybrid?: Awaited<ReturnType<typeof prepareHybridJoin>>;
  deadline: number;
  isCancelled: () => boolean;
}): Promise<HopDevice[]> {
  return guarded(async () => {
    const { client, identity, link, inviterSpki, hybrid, deadline, isCancelled } = args;
    while (!isCancelled() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (isCancelled()) break;
      let state;
      try {
        state = await client.members(link.circleId);
      } catch {
        continue; // not approved yet, or a network blip: ask again
      }
      const wrap = state.wraps.filter((w) => w.deviceId === identity.deviceId).sort((a, b) => b.epoch - a.epoch)[0];
      if (!wrap) continue;
      const inviter = state.members.find((m) => m.deviceId === wrap.wrappedBy);
      // The key must come from the device whose screen was scanned.
      if (!inviter || (hybrid ? await signingKeyDigest(inviter.signPub) !== hybrid.inviterSign : !sameKey(inviter.ecdhPub, inviterSpki))) {
        if (hybrid) continue;
        throw new HopError('MISMATCH');
      }
      let raw;
      try {
        raw = await (hybrid
          ? unwrapCircleKeyV3(hybrid.dh.privateKey, hybrid.inviterDh, hybrid.kem, wrap.wrapped, hybrid.transcript)
          : unwrapRawFromInviter(identity.dh, inviterSpki, wrap.wrapped, link.circleId, identity.kemPriv));
      } catch {
        if (hybrid) continue;
        throw new HopError('MISMATCH');
      }
      if (isCancelled()) { raw.fill(0); break; }
      const key = await importCircleKey(raw);
      await saveCircle({ circleId: link.circleId, epoch: wrap.epoch, createdAt: Date.now(), key, keyRaw: raw });
      void requestPersistence();
      return linked(link.circleId);
    }
    throw new HopError(isCancelled() ? 'UNKNOWN' : 'EXPIRED');
  });
}

function joinMachine(parts: {
  client: CircleClient;
  identity: DeviceIdentity;
  link: HopLink;
  inviterSpki: string;
  hybrid?: Awaited<ReturnType<typeof prepareHybridJoin>>;
  emoji: string[];
  deadline: number;
}): HopJoin {
  let cancelled = false;
  let machine!: HopJoin;
  const settle = <T>(fn: () => T): T => {
    if (activeJoin?.join === machine) activeJoin = null;
    clearStoredJoiningFor(parts.link);
    return fn();
  };
  const done = Promise.resolve().then(() => approvalWait({
    client: parts.client, identity: parts.identity, link: parts.link,
    inviterSpki: parts.inviterSpki, hybrid: parts.hybrid, deadline: parts.deadline,
    isCancelled: () => cancelled || activeJoin?.join !== machine,
  })).then(
    (devices) => settle(() => devices),
    (err: unknown) => settle(() => { throw err; }),
  );
  done.catch(() => {});
  machine = {
    emoji: parts.emoji,
    deadline: parts.deadline,
    done,
    cancel: () => {
      cancelled = true;
      if (activeJoin?.join === machine) activeJoin = null;
      clearStoredJoiningFor(parts.link);
      // The take-back, so the other device's confirm screen stops offering a
      // joiner who is no longer there. Best-effort: whatever the network
      // never hears, the invite's own sweep answers for. Tracked so a fresh
      // join can never overtake it on the wire (see withdrawInFlight).
      const withdrawal: Promise<void> = parts.client.withdraw(parts.link.circleId).then(() => undefined, () => undefined);
      withdrawInFlight = withdrawal;
      void withdrawal.then(() => { if (withdrawInFlight === withdrawal) withdrawInFlight = null; });
    },
  };
  // A machine still waiting on a DIFFERENT circle is orphaned by this one —
  // one circle per browser — so it is cancelled (and its request withdrawn)
  // rather than left to complete a link nobody is looking at any more.
  if (activeJoin && activeJoin.circleId !== parts.link.circleId) activeJoin.join.cancel();
  activeJoin = { circleId: parts.link.circleId, joinSecret: parts.link.joinSecret, join: machine };
  return machine;
}

export function joinLink(link: HopLink): Promise<HopJoin> {
  return guarded(async () => {
    // Scanning the same code twice does not start a second wait: the machine
    // already running is the answer. The secret must match too — a re-minted
    // invite for the same circle is a DIFFERENT pairing, with different
    // emoji, and adopting the old wait would show yesterday's four.
    // (Its join POST already happened — that is the invariant every machine
    // is built on — so nothing is skipped.)
    if (activeJoin && activeJoin.circleId === link.circleId && activeJoin.joinSecret === link.joinSecret) {
      return activeJoin.join;
    }
    const { identity, client } = await ctx();
    const hybrid = link.version === 3 ? await prepareHybridJoin(link, identity) : null;
    const existing = await myCircleId();
    if (existing && existing !== link.circleId) {
      if ((readHopCache()?.devices.length ?? 0) > 0) throw new HopError('ALREADY_LINKED');
      // Nobody else ever joined the old circle, but the mailbox still counts
      // this device as a member — leave it properly rather than haunting a
      // circle nobody uses. Best-effort: local forgetting happens regardless.
      await client.leave(existing).catch(() => {});
      dropLive();
      await forgetCircle(existing);
      // An invite minted for the circle this device just left is a corpse.
      clearStoredInvite();
    }
    const inviteId = hybrid?.inviteId ?? await inviteIdFor(link.joinSecret);
    const inviterSpki = link.version === 1 ? spkiOf(link.point) : '';
    const emoji = hybrid
      ? await hybridEmoji(hybrid.dh.privateKey, hybrid.inviterDh, link.joinSecret, hybrid.transcript)
      : await comparisonEmoji(identity.dh, inviterSpki, link.joinSecret, await transcriptFor(link.circleId, inviteId, identity.deviceId));
    if (withdrawInFlight) await withdrawInFlight;
    await client.join(link.circleId, { inviteId, code: '', hopX25519: hybrid?.dh.publicKey });

    // The mailbox now holds this device's request for the rest of the
    // invite's life. Remembering the wait here — not in the sheet — is what
    // lets a closed sheet or a reloaded page resume it instead of pretending
    // it never began.
    const deadline = Date.now() + 10 * 60 * 1000;
    clearStoredJoining();
    try {
      if (hybrid) await savePairingKey('join:' + link.joinSecret, hybrid.dh, deadline);
      writeStoredJoining({ ...link, deadline });
    } catch { /* private mode: pairing stays memory-only */ }
    return joinMachine({ client, identity, link, inviterSpki, emoji, deadline, hybrid: hybrid ?? undefined });
  });
}

/**
 * Pick a remembered wait back up. The join itself is not re-asked: the
 * mailbox already holds this device's pending request (re-asking would
 * fail on a spent invite the moment the other device has already confirmed,
 * which is exactly the case a resumed wait must catch). The machine is
 * identical otherwise — the same four emoji, the same poll, the same end.
 */
export function resumeJoin(stored: StoredJoining): Promise<HopJoin> {
  return guarded(async () => {
    if (activeJoin && activeJoin.circleId === stored.circleId && activeJoin.joinSecret === stored.joinSecret) {
      return activeJoin.join;
    }
    const { identity, client } = await ctx();
    const { deadline, ...link } = stored;
    if (link.version === 3) {
      const dh = await readPairingKey('join:' + link.joinSecret);
      if (!dh) { clearStoredJoining(); throw new HopError('EXPIRED'); }
      const hybrid = await prepareHybridJoin(link, identity, dh);
      const emoji = await hybridEmoji(dh.privateKey, hybrid.inviterDh, link.joinSecret, hybrid.transcript);
      return joinMachine({ client, identity, link, inviterSpki: '', emoji, deadline, hybrid });
    }
    const inviterSpki = spkiOf(link.point);
    const inviteId = await inviteIdFor(link.joinSecret);
    const transcript = await transcriptFor(link.circleId, inviteId, identity.deviceId);
    const emoji = await comparisonEmoji(identity.dh, inviterSpki, link.joinSecret, transcript);
    return joinMachine({ client, identity, link, inviterSpki, emoji, deadline: stored.deadline });
  });
}

async function prepareHybridJoin(link: Extract<HopLink, { version: 3 }>, identity: DeviceIdentity, savedDh?: HybridDh) {
  if (!identity.kemPub || !identity.kemPriv) throw new HopError('UNSUPPORTED');
  const dh = savedDh ?? await newHybridDh().catch(error => {
    if (error instanceof DOMException && error.name === 'NotSupportedError') throw new HopError('UNSUPPORTED');
    throw error;
  });
  const inviteId = await hybridInviteId(link.circleId, link.joinSecret, link.dh, link.sign);
  const transcript = await hybridTranscript({
    circleId: link.circleId, inviteId, inviterDh: link.dh, inviterSign: link.sign,
    joinerId: identity.deviceId, joinerDh: dh.publicKey, joinerSign: identity.signPub, joinerKem: identity.kemPub,
  });
  return { dh, inviteId, transcript, kem: identity.kemPriv, inviterDh: link.dh, inviterSign: link.sign };
}

async function linked(circleId: string): Promise<HopDevice[]> {
  // An empty list here makes refreshDevices() see the other device as new,
  // which is what sends this device's name across.
  writeHopCache({ circleId, devices: [], unread: 0 });
  startHop();
  // startHop() only ever runs once — but the circle this device just linked
  // into is NEW, and the live line may still be pointed at the old one (or
  // at nothing). ensureLive re-resolves and moves the line to this circle.
  void ensureLive().catch(() => {});
  void keepPushFresh().catch(() => {});
  return refreshDevices();
}

/** Remove one of the OTHER devices from the circle (any member may). */
export async function removeLinkedDevice(deviceId: string): Promise<void> {
  const circleId = await myCircleId();
  if (!circleId) throw new HopError('UNKNOWN');
  const { client } = await ctx();
  await client.removeDevice(circleId, deviceId);
  await refreshDevices().then(notify).catch(() => {});
}

/** Remove the link, and everything it brought, from this device only. */
export async function unlink(expectedCircleId?: string): Promise<void> {
  const circleId = await myCircleId();
  if (!circleId || (expectedCircleId && expectedCircleId !== circleId)) return;
  dropLive();
  // Tell the mailbox we are gone, so the other devices' lists update now
  // instead of at the 30-day expiry. Best-effort: an offline unlink still
  // forgets everything locally, and the server-side membership is a shell
  // with no keys in it.
  try {
    const { client } = await ctx();
    // Everything the server is told needs this device's keys, so it all
    // happens before the local half — and the take-backs before the
    // farewell, because a delete asked after leave() is a 403 the mailbox
    // is right to refuse (the old order never landed one). One bounded
    // budget covers the whole network phase: a hanging request must not
    // imprison the local removal below, and whatever the network never
    // heard, the 30-day sweep answers for.
    const items = await outboxItems(circleId).catch(() => []);
    await Promise.race([
      (async () => {
        await Promise.allSettled(items
          .filter((item) => item.state !== 'delivered' && item.state !== 'seen')
          .map((item) => cancelItem(item.itemId)));
        await Promise.allSettled([disablePush(client, circleId), client.leave(circleId)]);
      })(),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  } catch { /* offline unlink: local removal is the truth the user asked for */ }
  // One circle per browser, so the local queues go with it.
  await Promise.all(['sharetext-outbox', SENT_DB].map((name) => new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  })));
  await clearInbox(circleId);
  await forgetCircle(circleId);
  // A half-made link dies with the circle it pointed at, on either side of it.
  clearStoredInvite();
  clearStoredJoining();
  membershipDenials.clear(circleId);
  writeHopCache(null);
  notify();
}

/* ── sending ────────────────────────────────────────────────────────────── */

const URL_RE = /^https?:\/\/\S+$/i;

async function send(args: { kind: ItemKind; text?: string; blob?: Blob; name?: string; mime?: string }): Promise<void> {
  const circleId = await myCircleId();
  if (!circleId) throw new HopError('UNKNOWN');
  const item = await enqueue({ circleId, ...args });
  await idbPut(SENT_DB, 1, SENT_STORE, sentUpgrade, {
    itemId: item.itemId, circleId, kind: args.kind, text: args.text, name: args.name, size: item.size, at: item.createdAt,
  } satisfies SentRecord);
  notify();
  void flush();
}

/**
 * Upload until nothing is due. A pass only sees what was queued when it
 * started, so an item added mid-pass would otherwise wait for the next timer.
 */
async function flush(): Promise<void> {
  for (let pass = 0; pass < 5; pass++) {
    const run = await runOutbox().catch(() => null);
    notify();
    if (!run || run.skipped || run.failed > 0) return;
  }
}

export function sendText(text: string): Promise<void> {
  const clean = text.trim();
  return guarded(() => send({ kind: URL_RE.test(clean) ? 'link' : 'text', text: clean }));
}

export function sendFile(file: File): Promise<void> {
  return guarded(async () => {
    if (file.size > HOP_MAX_BYTES) throw new HopError('TOO_BIG');
    await send({ kind: file.type.startsWith('image/') ? 'photo' : 'file', blob: file, name: file.name, mime: file.type || undefined });
  });
}

export async function retry(itemId: string): Promise<void> {
  await retryItem(itemId);
  notify();
  void flush();
}

/** Take a sent item back: off the mailbox if it got that far, and off this device. */
export async function withdraw(itemId: string): Promise<void> {
  await cancelItem(itemId);
  await idbDelete(SENT_DB, 1, SENT_STORE, sentUpgrade, itemId);
  notify();
}

/* ── the timeline ───────────────────────────────────────────────────────── */

export interface HopEntry {
  id: string;
  dir: 'out' | 'in';
  kind: ItemKind;
  text?: string;
  name?: string;
  mime?: string;
  size: number;
  at: number;
  /** Outgoing only. */
  state?: ItemState;
  /** Incoming only: the sender's name, and the key that opens its bytes. */
  from?: string;
  key?: string;
  seen?: boolean;
}

export async function timeline(): Promise<HopEntry[]> {
  const circleId = await myCircleId();
  if (!circleId) return [];
  const [sent, out, inbox] = await Promise.all([
    idbAll<SentRecord>(SENT_DB, 1, SENT_STORE, sentUpgrade),
    outboxItems(circleId),
    inboxItems(circleId),
  ]);
  const names = new Map((readHopCache()?.devices ?? []).map((d) => [d.deviceId, d.label]));
  const states = new Map(out.map((o) => [o.itemId, outboxItemState(o)]));
  const entries: HopEntry[] = [];
  for (const rec of sent) {
    const state = states.get(rec.itemId);
    if (rec.circleId !== circleId || !state) continue;
    entries.push({ id: rec.itemId, dir: 'out', kind: rec.kind, text: rec.text, name: rec.name, size: rec.size, at: rec.at, state });
  }
  for (const item of inbox) {
    if (item.mime === HELLO_MIME) continue;
    entries.push({
      id: item.itemId, dir: 'in', kind: item.kind, text: item.text, name: item.name, mime: item.mime, size: item.size,
      at: item.sentAt, from: names.get(item.fromDevice) || undefined, key: item.key, seen: item.seen,
    });
  }
  return entries.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

export async function markAllSeen(): Promise<void> {
  const circleId = await myCircleId();
  if (!circleId) return;
  const fresh = (await inboxItems(circleId)).filter((i) => !i.seen);
  if (!fresh.length) return;
  for (const item of fresh) await markSeen(item.key);
  const cache = readHopCache();
  if (cache) writeHopCache({ ...cache, unread: 0 });
}

export const fileOf = (key: string): Promise<Blob | null> => inboxBlob(key);

/* ── auto-copy: asked for once, at the moment it would have helped ──────── */

export type AutoCopy = 'on' | 'off' | 'unasked';

export function autoCopy(): AutoCopy {
  try {
    const v = localStorage.getItem(AUTOCOPY_KEY);
    return v === '1' ? 'on' : v === '0' ? 'off' : 'unasked';
  } catch {
    return 'off';
  }
}

export function setAutoCopy(on: boolean): void {
  try { localStorage.setItem(AUTOCOPY_KEY, on ? '1' : '0'); } catch { /* stays unasked */ }
}

/** Id of the entry the engine copied by itself, so the UI can say so. */
let lastAutoCopied: string | null = null;
export const autoCopiedId = (): string | null => lastAutoCopied;

/* Only text that arrived after this moment is ever copied unasked: opening
   the app must not overwrite the clipboard with something from yesterday. */
let copyFloor = Date.now();

async function copyNewest(): Promise<void> {
  if (autoCopy() !== 'on') return;
  const circleId = await myCircleId();
  if (!circleId) return;
  const fresh = (await inboxItems(circleId))
    .filter((i) => i.mime !== HELLO_MIME && i.text && i.receivedAt > copyFloor)
    .sort((a, b) => a.receivedAt - b.receivedAt)
    .pop();
  if (!fresh?.text) return;
  copyFloor = fresh.receivedAt;
  if (!document.hasFocus()) return;
  try {
    await navigator.clipboard.writeText(fresh.text);
    lastAutoCopied = fresh.itemId;
  } catch {
    // Safari wants a tap for this. The Copy button is still right there.
  }
}

/* ── the engine ─────────────────────────────────────────────────────────── */

const listeners = new Set<() => void>();
function notify(): void {
  for (const fn of listeners) {
    try { fn(); } catch { /* one broken listener must not silence the rest */ }
  }
}

/** Fires whenever the timeline or the device list may have changed. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/* ── the live line: instant instead of eventual ─────────────────────────── */

let live: CircleLive | null = null;
let liveCircle: string | null = null;
let onlineNow: string[] = [];

/** Device ids with an open line right now, as the mailbox sees them. */
export function hopPresence(): string[] {
  return onlineNow;
}

function dropLive(): void {
  live?.stop();
  live = null;
  liveCircle = null;
  onlineNow = [];
}

/**
 * The circle has spoken about this device in the past tense: another member
 * removed it, or the mailbox forgot the circle entirely. Either way the link
 * is over here too — keeping the local half would only show a dead device
 * list and a queue that can never move.
 */
async function endLinkLocally(expectedCircleId?: string): Promise<void> {
  await unlink(expectedCircleId);
}

function handleLiveEvent(event: import('../circle/live').LiveEvent): void {
  switch (event.t) {
    case 'open':
      // The line just (re)authenticated: whatever happened while it was down
      // is waiting in the mailbox. One sync pays for the whole gap.
      void syncNow();
      break;
    case 'hello':
    case 'presence':
      onlineNow = event.online;
      notify();
      break;
    case 'item':
      // Something landed. The pull loop would find it within its interval;
      // finding it NOW is the difference between instant and eventual.
      void refreshInbox().catch(() => {});
      break;
    case 'ack':
      void syncDelivered().then(notify).catch(() => {});
      break;
    case 'gone':
    case 'members':
    case 'pending':
      void refreshDevices().then(notify).catch(() => {});
      break;
    case 'removed':
      void endLinkLocally();
      break;
    case 'closed':
      break;
  }
}

async function ensureLive(): Promise<void> {
  const circleId = await myCircleId();
  if (!circleId) {
    dropLive();
    return;
  }
  if (live && liveCircle === circleId) {
    live.nudge();
    return;
  }
  dropLive();
  const { client } = await ctx();
  liveCircle = circleId;
  live = new CircleLive(client, circleId, handleLiveEvent);
  live.start();
}

/* ── push: waking a device whose app is closed ──────────────────────────── */

interface CircleCapabilities {
  hopVersion?: 3;
  push?: boolean;
  pushKey?: string | null;
}
let capsCache: { at: number; caps: CircleCapabilities } | null = null;

async function capabilities(fresh = false): Promise<CircleCapabilities> {
  if (!fresh && capsCache && Date.now() - capsCache.at < 60 * 60 * 1000) return capsCache.caps;
  try {
    const res = await fetch(`${CIRCLE_ORIGIN}/circle/capabilities`, { credentials: 'omit', ...(fresh ? { cache: 'no-store' } : {}) });
    if (!res.ok) return fresh ? {} : capsCache?.caps ?? {};
    const caps = (await res.json()) as CircleCapabilities;
    capsCache = { at: Date.now(), caps };
    return caps;
  } catch {
    return fresh ? {} : capsCache?.caps ?? {};
  }
}

/**
 * Turn on wake-up notifications for this device. Must be called from a user
 * gesture (the browser's permission sheet demands one). Returns whether the
 * device can actually be woken — the UI words the answer, not this file.
 */
export async function enableHopPush(text: { title: string; body: string }): Promise<'yes' | 'no'> {
  const circleId = await myCircleId();
  if (!circleId) return 'no';
  const caps = await capabilities();
  if (!caps.push || !caps.pushKey) return 'no';
  const { client } = await ctx();
  const result = await enablePush(client, circleId, caps.pushKey, text).catch(() => 'no-subscribe' as const);
  return result === 'yes' ? 'yes' : 'no';
}

/**
 * Silently (re)register push when permission was granted before. Browsers
 * rotate endpoints; a stale subscription on the mailbox means the wake-up
 * never arrives, so every cold start refreshes it without asking anyone.
 */
async function keepPushFresh(): Promise<void> {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if ((await pushSupport()) !== 'yes') return;
    const circleId = await myCircleId();
    if (!circleId) return;
    const caps = await capabilities();
    if (!caps.push || !caps.pushKey) return;
    const { client } = await ctx();
    await enablePush(client, circleId, caps.pushKey, { title: 'ShareTexts', body: 'Something is waiting for you' });
  } catch {
    // Push is a bonus layer over the live line and the pull loop, never a
    // reason the rest of linking should fail.
  }
}

let started = false;
const membershipDenials = membershipDenialTracker();

/** Start pulling and sending. Safe to call from every surface; runs once. */
export function startHop(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  onInboxPull(results => {
    for (const result of results) {
      const id = result.circleId;
      if (membershipDenials.record(id, result.membershipDenied === true)) {
        void endLinkLocally(id).catch(() => membershipDenials.clear(id));
      }
    }
    if (results.some(result => result.received > 0)) {
      void copyNewest().catch(() => {}).then(refreshDevices).then(notify).catch(() => {});
    }
  });
  startInbox();
  startOutbox();
  void refreshDevices().then(notify).catch(() => {});
  void ensureLive().catch(() => {});
  void keepPushFresh().catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void ensureLive().catch(() => {});
    }
  });
  window.addEventListener('online', () => {
    void ensureLive().catch(() => {});
  });
}

let tidiedAt = 0;

/**
 * Take this device's items off the mailbox once every other device has them.
 * The 30-day expiry is the backstop; this is what keeps a daily habit from
 * filling the circle's 500-item shelf.
 */
async function tidy(): Promise<void> {
  const cache = readHopCache();
  if (!cache?.devices.length || Date.now() - tidiedAt < 60_000) return;
  tidiedAt = Date.now();
  // Only what this device already recorded as delivered: removing an item
  // whose receipt has not been read yet would leave it "waiting" here forever.
  const delivered = new Set(
    (await outboxItems(cache.circleId)).filter((i) => i.state === 'delivered' || i.state === 'seen').map((i) => i.itemId),
  );
  if (!delivered.size) return;
  const { client } = await ctx();
  const { items } = await client.items(cache.circleId);
  const others = cache.devices.map((d) => d.deviceId);
  for (const item of items) {
    if (!delivered.has(item.itemId) || !others.every((id) => item.acked.includes(id))) continue;
    await client.deleteItem(cache.circleId, item.itemId).catch(() => {});
  }
}

/** One round trip now, for a surface that is on screen and wants to be current. */
export async function syncNow(): Promise<void> {
  // Offline there is nobody to ask; the `online` event restarts everything.
  if (navigator.onLine === false) { notify(); return; }
  const receipts = async () => {
    // Asking for receipts costs a request; only ask while one is outstanding.
    const circleId = await myCircleId();
    if (circleId && (await outboxItems(circleId)).some((i) => i.state === 'stored')) await syncDelivered();
  };
  await Promise.allSettled([refreshInbox(), flush().then(receipts)]);
  void tidy().catch(() => {});
  notify();
}
