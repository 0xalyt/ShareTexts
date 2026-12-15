/**
 * Room credential v2 — client membership cryptography (Phase A of the
 * circuit-gateway path, docs/circuit-gateway.md). Implements the primitive
 * layer of docs/paul-room-v2.md: the four scoped secrets, the ECDSA P-256
 * membership key persisted per room in IndexedDB, the deviceId derivation,
 * and the single-use signed proofs the worker verifies for resume_room,
 * refresh_code and rotate_link.
 *
 * Nothing in this module touches the wire yet — the create/join/resume
 * integration slices consume it. It is written and verified standalone so
 * the cryptographic contract with the worker (importKey spki + verify over
 * utf8 "<action>\n<roomId>\n<time>\n<nonce>", P1363 signatures, base64url)
 * is proven before any flow depends on it.
 */

const encoder = new TextEncoder();

// ── base64url / hex primitives ──────────────────────────────────────────

function bytesToBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bytesFromBase64url(input: string): Uint8Array {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let hex = '';
  for (let i = 0; i < view.length; i++) hex += view[i].toString(16).padStart(2, '0');
  return hex;
}

async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

// ── the four scoped secrets ─────────────────────────────────────────────
// pairingSecret and contentSecret are 26-char base32 (130 bits) so they fit
// the existing TOTP seed shape and AES key-derivation input shape exactly.
// linkSecret and pushSecret are high-entropy base64url tickets — they are
// never typed by a human, so they carry more.

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function generateBase32Secret(length = 26): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) out += BASE32_ALPHABET[bytes[i] % 32];
  return out;
}

function generateTicketSecret(byteLength = 32): string {
  return bytesToBase64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export interface RoomSecretsV2 {
  pairingSecret: string;
  contentSecret: string;
  linkSecret: string;
  pushSecret: string;
  linkHash: string;
  pushHash: string;
}

export async function generateRoomSecretsV2(): Promise<RoomSecretsV2> {
  const pairingSecret = generateBase32Secret(26);
  const contentSecret = generateBase32Secret(26);
  const linkSecret = generateTicketSecret(32);
  const pushSecret = generateTicketSecret(32);
  return {
    pairingSecret,
    contentSecret,
    linkSecret,
    pushSecret,
    linkHash: await sha256Hex(linkSecret),
    pushHash: await sha256Hex(pushSecret),
  };
}

/** A fresh enrolment ticket for link rotation: the secret never crosses
 *  the wire — only its hash does (docs/paul-room-v2.md rotate_link). */
export async function generateLinkTicket(): Promise<{ linkSecret: string; linkHash: string }> {
  const linkSecret = generateTicketSecret(32);
  return { linkSecret, linkHash: await sha256Hex(linkSecret) };
}

// ── membership keys ─────────────────────────────────────────────────────
// deviceId is exactly 'd_' + hex(SHA256(utf8(signPub))).slice(0, 24) where
// signPub is the base64url-encoded exported SPKI *text* — the hash input is
// the text, not the decoded bytes (docs/paul-room-v2.md:20). The private
// key is generated non-extractable and the CryptoKey pair is persisted in
// IndexedDB keyed by room id: a non-extractable CryptoKey is structured-
// cloneable, so the private material never exists as bytes in JS memory
// beyond generation.

export interface MembershipKeypair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  signPub: string;
  deviceId: string;
}

export async function generateMembershipKeypair(): Promise<MembershipKeypair> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false, // non-extractable private key where the platform honors it
    ['sign', 'verify'],
  );
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const signPub = bytesToBase64url(new Uint8Array(spki));
  const deviceId = 'd_' + (await sha256Hex(signPub)).slice(0, 24);
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, signPub, deviceId };
}

// ── IndexedDB persistence, keyed by room id ─────────────────────────────
// A room membership is per-room: the same physical device holds a distinct
// keypair per room, so compromise of one room's member set says nothing
// about another. Store shape: { roomId, privateKey, publicKey, signPub,
// deviceId, createdAt }.

const MEMBERSHIP_DB = 'sharetext-membership-v2';
const MEMBERSHIP_STORE = 'keys';

function openMembershipDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(MEMBERSHIP_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(MEMBERSHIP_STORE)) {
          req.result.createObjectStore(MEMBERSHIP_STORE, { keyPath: 'roomId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

interface MembershipRow {
  roomId: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  signPub: string;
  deviceId: string;
  createdAt: number;
}

export async function persistMembershipKeypair(roomId: string, keypair: MembershipKeypair): Promise<boolean> {
  const db = await openMembershipDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MEMBERSHIP_STORE, 'readwrite');
      tx.objectStore(MEMBERSHIP_STORE).put({
        roomId,
        privateKey: keypair.privateKey,
        publicKey: keypair.publicKey,
        signPub: keypair.signPub,
        deviceId: keypair.deviceId,
        createdAt: Date.now(),
      } satisfies MembershipRow);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function loadMembershipKeypair(roomId: string): Promise<MembershipKeypair | null> {
  const db = await openMembershipDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MEMBERSHIP_STORE, 'readonly');
      const req = tx.objectStore(MEMBERSHIP_STORE).get(roomId);
      req.onsuccess = () => {
        db.close();
        const row = req.result as MembershipRow | undefined;
        if (!row) return resolve(null);
        resolve({ privateKey: row.privateKey, publicKey: row.publicKey, signPub: row.signPub, deviceId: row.deviceId });
      };
      req.onerror = () => { db.close(); resolve(null); };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deleteMembershipKeypair(roomId: string): Promise<void> {
  const db = await openMembershipDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MEMBERSHIP_STORE, 'readwrite');
      tx.objectStore(MEMBERSHIP_STORE).delete(roomId);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    } catch {
      db.close();
      resolve();
    }
  });
}

// ── single-use signed proofs ────────────────────────────────────────────
// The exact contract the worker verifies (worker/src/room.ts:1324):
// message = `${action}\n${roomId}\n${time}\n${nonce}` as UTF-8, ECDSA
// P-256/SHA-256, WebCrypto's raw IEEE-P1363 output, base64url-encoded.
// Proofs are single-use: every call mints a fresh nonce, and callers must
// never retry the identical object — call mintProof again instead.

export type ProofAction = 'resume_room' | 'refresh_code' | 'rotate_link';

export interface MembershipProof {
  v: 2;
  pid: string;
  time: number;
  nonce: string;
  sig: string;
}

export async function mintProof(
  keypair: MembershipKeypair,
  action: ProofAction,
  roomId: string,
): Promise<MembershipProof> {
  const time = Date.now();
  const nonce = bytesToBase64url(crypto.getRandomValues(new Uint8Array(16)));
  const message = `${action}\n${roomId}\n${time}\n${nonce}`;
  const sigBytes = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keypair.privateKey,
    encoder.encode(message),
  );
  return { v: 2, pid: keypair.deviceId, time, nonce, sig: bytesToBase64url(new Uint8Array(sigBytes)) };
}
