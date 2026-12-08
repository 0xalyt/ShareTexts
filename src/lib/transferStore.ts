/**
 * Transfer state persistence — the IndexedDB backing for resumable transfers.
 *
 * WHY: the sender's resume path needs the original File bytes. Until now they
 * lived only in a memory map, so a page refresh (or a laptop sleeping) threw
 * away the one thing a 1.8 GB resume requires. IndexedDB stores File objects
 * natively and survives refreshes, restarts, and crashes.
 *
 * Four stores, one database (`sharetext-transfers`):
 *   sendables    — transferId → { name, size, type, file, savedAt }
 *                  (only for in-flight SENDS; deleted on completion/cancel)
 *   states       — transferId → { status, ackedChunks, totalChunks, updatedAt }
 *                  (the legacy diagnostic progress mirror; tests probe it)
 *   opfsReceives — transferId → bit-packed OPFS receive bitmap + file metadata
 *                  (the honest durable witness for disk-backed receive resume)
 *   received     — [roomId, transferId] → verified bytes and checksum
 *                  (retained with this device's room history)
 *
 * Nothing here is ever uploaded anywhere; it is local-only durability.
 * Old records are swept: sendables older than 24h and states older than 7d
 * are pruned on write, so storage can't grow without bound.
 */

const DB_NAME = 'sharetext-transfers';
const DB_VERSION = 4;
const SENDABLES = 'sendables';
const STATES = 'states';
const OPFS_RECEIVES = 'opfsReceives';
const RECEIVED = 'received';
const MESSAGE_OUTBOX = 'messageOutbox';
const MESSAGE_INBOX = 'messageInbox';
const RECEIVED_BUFFER_LIMIT = 64 * 1024 * 1024; // In-memory receive threshold in webrtc.ts.

interface ReceivedRecord {
  roomId: string;
  transferId: string;
  checksum: string;
  blob?: Blob;
  bytes?: ArrayBuffer;
  type?: string;
}

export interface SendableRecord {
  transferId: string;
  name: string;
  size: number;
  type: string;
  file: File;
  savedAt: number;
}

export interface TransferStateRecord {
  transferId: string;
  status: 'sending' | 'receiving' | 'paused' | 'interrupted';
  /** Sender side: last chunk the peer confirmed (the resume floor). */
  ackedChunks: number;
  totalChunks: number;
  updatedAt: number;
}

/**
 * Durable witness for an incomplete OPFS-backed receive.
 *
 * `bitmap` is bit-packed little-endian by chunk index: bit i of byte i/8 is
 * 1 only after that chunk has been authenticated, position-written, and the
 * writer has acknowledged the write. It is intentionally compact — 1 bit per
 * 128 KiB chunk, so even the protocol's 1 TB ceiling costs about 1 MiB and
 * ordinary gigabyte transfers cost about a kilobyte. It is exact rather than
 * a "progress percent": holes above the contiguous floor survive the restart.
 *
 * The row is local-only metadata, never the file bytes themselves.
 */
export interface OpfsReceiveStateRecord {
  version: 1;
  transferId: string;
  name: string;
  /** Exact byte size from the transfer metadata (not totalChunks × chunk). */
  size: number;
  mimeType: string;
  totalChunks: number;
  /** Bit-packed chunk positions whose writes completed. */
  bitmap: ArrayBuffer;
  /** First missing chunk index at the time the row was written. */
  contiguousFloor: number;
  /** Count of completed chunk positions, including holes above the floor. */
  receivedChunks: number;
  /** Plaintext bytes authenticated and written (chunk lengths summed). */
  verifiedBytes: number;
  /** OPFS backing file name inside the origin-private root. */
  fileName: string;
  /** High-water byte length expected in the OPFS file at this checkpoint. */
  fileSize: number;
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    req.onblocked = () => {
      blocked = true;
      dbPromise = null;
      reject(new Error('Transfer store upgrade blocked by another tab'));
    };
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SENDABLES)) db.createObjectStore(SENDABLES, { keyPath: 'transferId' });
      if (!db.objectStoreNames.contains(STATES)) db.createObjectStore(STATES, { keyPath: 'transferId' });
      if (!db.objectStoreNames.contains(OPFS_RECEIVES)) db.createObjectStore(OPFS_RECEIVES, { keyPath: 'transferId' });
      if (!db.objectStoreNames.contains(RECEIVED)) {
        db.createObjectStore(RECEIVED, { keyPath: ['roomId', 'transferId'] }).createIndex('roomId', 'roomId');
      }
      if (!db.objectStoreNames.contains(MESSAGE_OUTBOX)) db.createObjectStore(MESSAGE_OUTBOX, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(MESSAGE_INBOX)) db.createObjectStore(MESSAGE_INBOX, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      if (blocked) { req.result.close(); return; }
      req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function withStore<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req.result);
    t.onabort = () => reject(t.error);
    req.onerror = () => reject(req.error);
  }));
}

/* ------------------------- sender-side: the bytes ------------------------ */

/** Persist the original File so a refresh can still resume this send.
 *  Resolves false when durability was NOT achieved — callers surface that
 *  loss (log/diag), because a silent one turns the next refresh into an
 *  unexplainable broken resume. */
export async function saveSendable(transferId: string, file: File): Promise<boolean> {
  try {
    const rec: SendableRecord = { transferId, name: file.name, size: file.size, type: file.type, file, savedAt: Date.now() };
    await withStore(SENDABLES, 'readwrite', s => s.put(rec));
    void sweepOld();
    return true;
  } catch { /* best-effort durability — reported to the caller */ return false; }
}

export async function getSendable(transferId: string): Promise<File | null> {
  try {
    const rec = await withStore<SendableRecord | undefined>(SENDABLES, 'readonly', s => s.get(transferId) as IDBRequest<SendableRecord | undefined>);
    return rec?.file ?? null;
  } catch { return null; }
}

export async function deleteSendable(transferId: string): Promise<void> {
  try { await withStore(SENDABLES, 'readwrite', s => s.delete(transferId)); } catch { /* ignore */ }
}

export async function saveReceivedFile(roomId: string, transferId: string, checksum: string, blob: Blob, isCurrent = () => true): Promise<boolean> {
  try {
    await withStore(RECEIVED, 'readwrite', s => s.put({ roomId, transferId, checksum, blob } satisfies ReceivedRecord));
    return true;
  } catch (error) {
    if (!['UnknownError', 'DataCloneError'].includes((error as DOMException)?.name) || blob.size > RECEIVED_BUFFER_LIMIT || !isCurrent()) return false;
    try {
      const bytes = await blob.arrayBuffer();
      if (!isCurrent()) return false;
      await withStore(RECEIVED, 'readwrite', s => s.put({ roomId, transferId, checksum, bytes, type: blob.type } satisfies ReceivedRecord));
      return true;
    } catch { return false; }
  }
}

export async function getReceivedFile(roomId: string, transferId: string, checksum: string | undefined, size: number): Promise<Blob | null> {
  try {
    const rec = await withStore<ReceivedRecord | undefined>(RECEIVED, 'readonly', s => s.get([roomId, transferId]));
    if (!rec?.checksum || (checksum !== undefined && rec.checksum !== checksum)) return null;
    const blob = rec.blob ?? (rec.bytes ? new Blob([rec.bytes], { type: rec.type }) : null);
    return blob?.size === size ? blob : null;
  } catch { return null; }
}

export async function deleteReceivedFile(roomId: string, transferId: string): Promise<void> {
  try { await withStore(RECEIVED, 'readwrite', s => s.delete([roomId, transferId])); } catch { /* best-effort */ }
}

/** Completed receive bytes live exactly as long as their local history. */
export async function pruneReceivedFiles(roomId: string, retained: string[] = []): Promise<void> {
  try {
    const keep = new Set(retained);
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RECEIVED, 'readwrite');
      const cursor = tx.objectStore(RECEIVED).index('roomId').openCursor(IDBKeyRange.only(roomId));
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        if (!keep.has(row.value.transferId)) row.delete();
        row.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* best-effort */ }
}

/* ----------------------- both sides: the resume floor --------------------
 *
 * The legacy `states` rows remain a DIAGNOSTIC mirror: they store the coarse
 * progress counter the tests poll, and they are deliberately not a resume
 * authority (a raw count can overstate the contiguous prefix when arrivals
 * interleave). The resume authority for disk-backed receives is the separate
 * `opfsReceives` row below: an exact bitmap, a contiguous floor, the expected
 * OPFS high-water size, and enough file metadata to reject a mismatched
 * re-offer. Live resume still re-negotiates with the peer — persistence only
 * lets THIS device tell the truth about bytes that verifiably survived locally.
 */

export async function saveTransferState(st: Omit<TransferStateRecord, 'updatedAt'>): Promise<boolean> {
  try {
    await withStore(STATES, 'readwrite', s => s.put({ ...st, updatedAt: Date.now() }));
    return true;
  } catch { /* best-effort — reported to the caller */ return false; }
}

export async function getTransferState(transferId: string): Promise<TransferStateRecord | null> {
  try {
    const rec = await withStore<TransferStateRecord | undefined>(STATES, 'readonly', s => s.get(transferId) as IDBRequest<TransferStateRecord | undefined>);
    return rec ?? null;
  } catch { return null; }
}

export async function deleteTransferState(transferId: string): Promise<void> {
  try { await withStore(STATES, 'readwrite', s => s.delete(transferId)); } catch { /* ignore */ }
}

/* ------------------ receiver-side OPFS bitmap witnesses ------------------ */

/**
 * Persist one checkpoint of an incomplete OPFS receive. This is deliberately
 * separate from `states`: the legacy progress writer in the session layer
 * would otherwise overwrite the exact bitmap with its coarse diagnostic row.
 * Callers checkpoint on chunk boundaries (never once per byte/chunk in a hot
 * loop), so false means durability is degraded but the transfer continues.
 */
export async function saveOpfsReceiveState(st: Omit<OpfsReceiveStateRecord, 'updatedAt'>): Promise<boolean> {
  try {
    await withStore(OPFS_RECEIVES, 'readwrite', s => s.put({ ...st, updatedAt: Date.now() }));
    return true;
  } catch { /* best-effort — reported to the caller */ return false; }
}

export async function getOpfsReceiveState(transferId: string): Promise<OpfsReceiveStateRecord | null> {
  try {
    const rec = await withStore<OpfsReceiveStateRecord | undefined>(OPFS_RECEIVES, 'readonly', s => s.get(transferId) as IDBRequest<OpfsReceiveStateRecord | undefined>);
    return rec ?? null;
  } catch { return null; }
}

export async function deleteOpfsReceiveState(transferId: string): Promise<void> {
  try { await withStore(OPFS_RECEIVES, 'readwrite', s => s.delete(transferId)); } catch { /* best-effort */ }
}

/**
 * Delete every OPFS witness older than `ttlMs` and return the deleted rows.
 * The caller owns removing their OPFS backing files: this module knows the
 * metadata store, while the WebRTC layer owns OPFS file lifecycle.
 */
export async function sweepExpiredOpfsReceiveStates(ttlMs: number, excludeIds?: ReadonlySet<string>): Promise<OpfsReceiveStateRecord[]> {
  try {
    const cutoff = Date.now() - ttlMs;
    const all = await withStore<OpfsReceiveStateRecord[]>(OPFS_RECEIVES, 'readonly', s => s.getAll() as IDBRequest<OpfsReceiveStateRecord[]>);
    const expired = (all || []).filter(r => r && typeof r.updatedAt === 'number' && r.updatedAt < cutoff && !excludeIds?.has(r.transferId));
    for (const row of expired) {
      await withStore(OPFS_RECEIVES, 'readwrite', s => s.delete(row.transferId));
    }
    return expired;
  } catch { return []; }
}

/** True when IDB transfer persistence is available (all evergreen browsers). */
export function transferStoreAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

/* ---------------- reliable room text: durable outbox + dedupe ------------- */

/**
 * Reliable text records are deliberately in THIS database rather than a
 * parallel one: the room's durability lifecycle is already owned here, the
 * upgrade is atomic with the transfer stores, and one quota/availability
 * failure domain means one honest failure answer.
 *
 * Keys are strings because both records are scoped triples:
 *   roomId + recipient/sender participant id + message id.
 * Cursor rows share the store and carry `kind: 'cursor'`; message ids are
 * UUIDs, so the fixed `::cursor` suffix cannot collide with content rows.
 */
export const MESSAGE_OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000; // bounded local backstop; room close/expiry sweeps sooner
export const MESSAGE_OUTBOX_MAX_PER_RECIPIENT = 200;
export const MESSAGE_OUTBOX_MAX_BYTES_PER_RECIPIENT = 4 * 1024 * 1024;
export const MESSAGE_OUTBOX_MAX_TOTAL = 400;
export const MESSAGE_OUTBOX_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
export const MESSAGE_INBOX_TTL_MS = MESSAGE_OUTBOX_TTL_MS;
export const MESSAGE_INBOX_MAX_PER_SENDER = 500;

export interface MessageOutboxRecord {
  version: 1;
  kind: 'message';
  key: string;
  roomId: string;
  recipientId: string;
  messageId: string;
  /** Exact plaintext JSON payload. The transport encrypts it on every attempt;
   *  local room history already stores the same plaintext in localStorage. */
  payload: string;
  /** Per sender→recipient stream, allocated before the first attempt. */
  seq: number;
  /** First sequence the sender still promises for this stream. Expired or
   *  terminally abandoned lower rows must never reappear after this base. */
  baseSeq: number;
  state: 'queued' | 'sending';
  attempts: number;
  bytes: number;
  createdAt: number;
  updatedAt: number;
  lastAttemptAt?: number;
  expiresAt: number;
}

export interface MessageOutboxCursorRecord {
  version: 1;
  kind: 'cursor';
  key: string;
  roomId: string;
  recipientId: string;
  nextSeq: number;
  baseSeq: number;
  updatedAt: number;
}

export type MessageOutboxStoreRecord = MessageOutboxRecord | MessageOutboxCursorRecord;

export interface MessageInboxRecord {
  version: 1;
  kind: 'message';
  key: string;
  roomId: string;
  senderId: string;
  messageId: string;
  seq: number;
  firstSeenAt: number;
  expiresAt: number;
}

export interface MessageInboxCursorRecord {
  version: 1;
  kind: 'cursor';
  key: string;
  roomId: string;
  senderId: string;
  /** Next contiguous sequence this receiver may release. */
  nextSeq: number;
  updatedAt: number;
}

export type MessageInboxStoreRecord = MessageInboxRecord | MessageInboxCursorRecord;

const messageScopeKey = (roomId: string, participantId: string) => `${roomId}:${participantId}`;
const messageOutboxKey = (roomId: string, recipientId: string, messageId: string) => `${messageScopeKey(roomId, recipientId)}:${messageId}`;
const messageOutboxCursorKey = (roomId: string, recipientId: string) => `${messageScopeKey(roomId, recipientId)}::cursor`;
const messageInboxKey = (roomId: string, senderId: string, messageId: string) => `${messageScopeKey(roomId, senderId)}:${messageId}`;
const messageInboxCursorKey = (roomId: string, senderId: string) => `${messageScopeKey(roomId, senderId)}::cursor`;
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

export type MessageOutboxEnqueueResult =
  | { ok: true; seq: number; baseSeq: number; key: string; alreadyQueued?: boolean }
  | { ok: false; reason: 'unavailable' | 'count-cap' | 'bytes-cap' | 'too-large' };

/**
 * Reserve the per-recipient sequence AND write the pending payload in one
 * IndexedDB transaction. That atomicity is the point: a crash cannot mint a
 * sequence with no durable payload (a permanent receiver gap), and a reload
 * cannot resurrect a payload whose sequence was never reserved.
 *
 * Overflow is refusal, not silent eviction. Evicting an older unacknowledged
 * row would turn it into a lie unless the UI were synchronously repaired;
 * refusing the new row gives the sender a terminal failed state instead.
 */
export async function enqueueMessageOutbox(args: {
  roomId: string;
  recipientId: string;
  messageId: string;
  payloadForSeq: (seq: number, baseSeq: number) => string;
  now?: number;
  ttlMs?: number;
}): Promise<MessageOutboxEnqueueResult> {
  if (!transferStoreAvailable()) return { ok: false, reason: 'unavailable' };
  const now = args.now ?? Date.now();
  const key = messageOutboxKey(args.roomId, args.recipientId, args.messageId);
  const cursorKey = messageOutboxCursorKey(args.roomId, args.recipientId);
  try {
    const db = await openDb();
    return await new Promise<MessageOutboxEnqueueResult>((resolve) => {
      let result: MessageOutboxEnqueueResult = { ok: false, reason: 'unavailable' };
      const tx = db.transaction(MESSAGE_OUTBOX, 'readwrite');
      const store = tx.objectStore(MESSAGE_OUTBOX);
      const allReq = store.getAll();
      const cursorReq = store.get(cursorKey);
      let all: MessageOutboxStoreRecord[] | undefined;
      let existingCursor: MessageOutboxCursorRecord | undefined;
      let ready = 0;
      const finishReads = () => {
        if (++ready !== 2) return;
        try {
          const rows = (all ?? []) as MessageOutboxStoreRecord[];
          const existing = rows.find((row): row is MessageOutboxRecord => row.kind === 'message' && row.key === key);
          if (existing) {
            result = { ok: true, seq: existing.seq, baseSeq: existing.baseSeq, key, alreadyQueued: true };
            return;
          }
          // Expired rows are refuse-collected in the same transaction before
          // capacity is counted. Their user-visible terminal transition is the
          // engine's periodic sweep; capacity repair here is only storage truth.
          const expiredKeys = rows.filter((row): row is MessageOutboxRecord => row.kind === 'message' && row.expiresAt <= now).map(row => row.key);
          for (const expiredKey of expiredKeys) store.delete(expiredKey);
          const live = rows.filter((row): row is MessageOutboxRecord => row.kind === 'message' && row.expiresAt > now);
          const scoped = live.filter(row => row.roomId === args.roomId && row.recipientId === args.recipientId);
          if (live.length >= MESSAGE_OUTBOX_MAX_TOTAL || scoped.length >= MESSAGE_OUTBOX_MAX_PER_RECIPIENT) {
            result = { ok: false, reason: 'count-cap' };
            return;
          }
          const seq = Number.isSafeInteger(existingCursor?.nextSeq) && existingCursor!.nextSeq > 0 ? existingCursor!.nextSeq : 1;
          const baseSeq = Number.isSafeInteger(existingCursor?.baseSeq) && existingCursor!.baseSeq > 0 ? existingCursor!.baseSeq : 1;
          const payload = args.payloadForSeq(seq, baseSeq);
          const bytes = utf8Bytes(payload);
          if (bytes > MESSAGE_OUTBOX_MAX_BYTES_PER_RECIPIENT) {
            result = { ok: false, reason: 'too-large' };
            return;
          }
          const scopedBytes = scoped.reduce((sum, row) => sum + row.bytes, 0);
          const totalBytes = live.reduce((sum, row) => sum + row.bytes, 0);
          if (scopedBytes + bytes > MESSAGE_OUTBOX_MAX_BYTES_PER_RECIPIENT || totalBytes + bytes > MESSAGE_OUTBOX_MAX_TOTAL_BYTES) {
            result = { ok: false, reason: 'bytes-cap' };
            return;
          }
          const cursor: MessageOutboxCursorRecord = {
            version: 1,
            kind: 'cursor',
            key: cursorKey,
            roomId: args.roomId,
            recipientId: args.recipientId,
            nextSeq: seq + 1,
            baseSeq,
            updatedAt: now,
          };
          const record: MessageOutboxRecord = {
            version: 1,
            kind: 'message',
            key,
            roomId: args.roomId,
            recipientId: args.recipientId,
            messageId: args.messageId,
            payload,
            seq,
            baseSeq,
            state: 'queued',
            attempts: 0,
            bytes,
            createdAt: now,
            updatedAt: now,
            expiresAt: now + (args.ttlMs ?? MESSAGE_OUTBOX_TTL_MS),
          };
          store.put(cursor);
          store.put(record);
          result = { ok: true, seq, baseSeq, key };
        } catch {
          result = { ok: false, reason: 'unavailable' };
        }
      };
      allReq.onsuccess = () => { all = allReq.result as MessageOutboxStoreRecord[]; finishReads(); };
      cursorReq.onsuccess = () => { existingCursor = cursorReq.result as MessageOutboxCursorRecord | undefined; finishReads(); };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => resolve({ ok: false, reason: 'unavailable' });
      tx.onabort = () => resolve({ ok: false, reason: 'unavailable' });
    });
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

export async function listMessageOutbox(roomId: string, recipientId?: string): Promise<MessageOutboxRecord[]> {
  try {
    const rows = await withStore<MessageOutboxStoreRecord[]>(MESSAGE_OUTBOX, 'readonly', s => s.getAll() as IDBRequest<MessageOutboxStoreRecord[]>);
    return (rows ?? [])
      .filter((row): row is MessageOutboxRecord => row.kind === 'message' && row.roomId === roomId && (!recipientId || row.recipientId === recipientId))
      .sort((a, b) => a.recipientId.localeCompare(b.recipientId) || a.seq - b.seq || a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

/** Update one row while preserving its payload/sequence. Null means the row
 *  disappeared (typically because its ACK landed first). */
export async function writeMessageOutboxState(
  key: string,
  patch: Partial<Pick<MessageOutboxRecord, 'state' | 'attempts' | 'lastAttemptAt' | 'baseSeq'>>,
): Promise<MessageOutboxRecord | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(MESSAGE_OUTBOX, 'readwrite');
      const store = tx.objectStore(MESSAGE_OUTBOX);
      const req = store.get(key);
      let updated: MessageOutboxRecord | null = null;
      req.onsuccess = () => {
        const row = req.result as MessageOutboxStoreRecord | undefined;
        if (row?.kind === 'message') {
          updated = { ...row, ...patch, updatedAt: Date.now() };
          store.put(updated);
        }
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Move the stream base past durable-prefix rows that are gone. Because the
 *  sender lane is FIFO, deleted acknowledged rows are always a prefix; expired
 *  or cancelled rows become an explicit abandoned prefix rather than a silent
 *  hole every later message trips over. */
export async function advanceMessageOutboxBase(roomId: string, recipientId: string): Promise<number> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const cursorKey = messageOutboxCursorKey(roomId, recipientId);
      const tx = db.transaction(MESSAGE_OUTBOX, 'readwrite');
      const store = tx.objectStore(MESSAGE_OUTBOX);
      const allReq = store.getAll();
      const cursorReq = store.get(cursorKey);
      let rows: MessageOutboxStoreRecord[] = [];
      let cursor: MessageOutboxCursorRecord | undefined;
      let ready = 0;
      let answer = 1;
      const finish = () => {
        if (++ready !== 2) return;
        const scoped = rows.filter((row): row is MessageOutboxRecord => row.kind === 'message' && row.roomId === roomId && row.recipientId === recipientId)
          .sort((a, b) => a.seq - b.seq);
        const nextSeq = cursor?.nextSeq ?? 1;
        const firstPromised = scoped[0]?.seq ?? nextSeq;
        answer = Math.max(cursor?.baseSeq ?? 1, firstPromised);
        if (!cursor || cursor.baseSeq !== answer) {
          store.put({
            version: 1,
            kind: 'cursor',
            key: cursorKey,
            roomId,
            recipientId,
            nextSeq,
            baseSeq: answer,
            updatedAt: Date.now(),
          } satisfies MessageOutboxCursorRecord);
        }
      };
      allReq.onsuccess = () => { rows = allReq.result as MessageOutboxStoreRecord[]; finish(); };
      cursorReq.onsuccess = () => { cursor = cursorReq.result as MessageOutboxCursorRecord | undefined; finish(); };
      tx.oncomplete = () => resolve(answer);
      tx.onerror = () => resolve(1);
      tx.onabort = () => resolve(1);
    });
  } catch {
    return 1;
  }
}

export async function deleteMessageOutbox(key: string, roomId?: string, recipientId?: string): Promise<void> {
  try {
    await withStore(MESSAGE_OUTBOX, 'readwrite', s => s.delete(key));
    if (roomId && recipientId) await advanceMessageOutboxBase(roomId, recipientId);
  } catch { /* best-effort */ }
}

/** Remove expired rows and return them so the engine can make their bubbles
 *  terminally honest BEFORE the bytes are forgotten. */
export async function sweepExpiredMessageOutbox(now = Date.now()): Promise<MessageOutboxRecord[]> {
  try {
    const rows = await withStore<MessageOutboxStoreRecord[]>(MESSAGE_OUTBOX, 'readonly', s => s.getAll() as IDBRequest<MessageOutboxStoreRecord[]>);
    const expired = (rows ?? []).filter((row): row is MessageOutboxRecord => row.kind === 'message' && row.expiresAt <= now);
    const scopes = new Set<string>();
    for (const row of expired) {
      await withStore(MESSAGE_OUTBOX, 'readwrite', s => s.delete(row.key));
      scopes.add(messageScopeKey(row.roomId, row.recipientId));
    }
    for (const scope of scopes) {
      const split = scope.indexOf(':');
      const roomId = split >= 0 ? scope.slice(0, split) : '';
      const recipientId = split >= 0 ? scope.slice(split + 1) : '';
      if (roomId && recipientId) await advanceMessageOutboxBase(roomId, recipientId);
    }
    return expired;
  } catch {
    return [];
  }
}

/** A closed/expired room has no immortal queue: every leg and cursor goes. */
export async function deleteMessageOutboxRoom(roomId: string): Promise<void> {
  try {
    const rows = await withStore<MessageOutboxStoreRecord[]>(MESSAGE_OUTBOX, 'readonly', s => s.getAll() as IDBRequest<MessageOutboxStoreRecord[]>);
    for (const row of rows ?? []) {
      if ((row.kind === 'message' || row.kind === 'cursor') && row.roomId === roomId) {
        await withStore(MESSAGE_OUTBOX, 'readwrite', s => s.delete(row.key));
      }
    }
  } catch { /* best-effort */ }
}

export async function getMessageInboxCursor(roomId: string, senderId: string): Promise<number> {
  try {
    const row = await withStore<MessageInboxStoreRecord | undefined>(MESSAGE_INBOX, 'readonly', s => s.get(messageInboxCursorKey(roomId, senderId)) as IDBRequest<MessageInboxStoreRecord | undefined>);
    return row?.kind === 'cursor' && Number.isSafeInteger(row.nextSeq) && row.nextSeq > 0 ? row.nextSeq : 1;
  } catch {
    return 1;
  }
}

export async function advanceMessageInboxCursor(roomId: string, senderId: string, nextSeq: number): Promise<void> {
  if (!Number.isSafeInteger(nextSeq) || nextSeq < 1) return;
  try {
    const key = messageInboxCursorKey(roomId, senderId);
    const existing = await getMessageInboxCursor(roomId, senderId);
    if (existing >= nextSeq) return;
    await withStore(MESSAGE_INBOX, 'readwrite', s => s.put({
      version: 1,
      kind: 'cursor',
      key,
      roomId,
      senderId,
      nextSeq,
      updatedAt: Date.now(),
    } satisfies MessageInboxCursorRecord));
  } catch { /* best-effort */ }
}

/** Durable received-id witness. 'duplicate' means this exact stable message id
 *  was already accepted on this room+sender stream, even if the visible
 *  history was later trimmed or the tab reloaded. */
export async function rememberMessageInbox(args: {
  roomId: string;
  senderId: string;
  messageId: string;
  seq: number;
  now?: number;
  ttlMs?: number;
}): Promise<'new' | 'duplicate' | 'unavailable'> {
  if (!transferStoreAvailable()) return 'unavailable';
  const now = args.now ?? Date.now();
  const key = messageInboxKey(args.roomId, args.senderId, args.messageId);
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      let result: 'new' | 'duplicate' | 'unavailable' = 'unavailable';
      const tx = db.transaction(MESSAGE_INBOX, 'readwrite');
      const store = tx.objectStore(MESSAGE_INBOX);
      const getReq = store.get(key);
      const allReq = store.getAll();
      let existing: MessageInboxStoreRecord | undefined;
      let rows: MessageInboxStoreRecord[] = [];
      let ready = 0;
      const finish = () => {
        if (++ready !== 2) return;
        if (existing?.kind === 'message') {
          result = 'duplicate';
          return;
        }
        const scoped = rows.filter((row): row is MessageInboxRecord => row.kind === 'message' && row.roomId === args.roomId && row.senderId === args.senderId && row.expiresAt > now)
          .sort((a, b) => a.firstSeenAt - b.firstSeenAt);
        // Bound the witness. Rows live exactly as long as a sender may still
        // retransmit; capacity removal starts with the oldest and is only a
        // fallback for abuse/clock damage, never the normal path.
        for (const row of rows.filter((row): row is MessageInboxRecord => row.kind === 'message' && row.expiresAt <= now)) store.delete(row.key);
        const overflow = scoped.length + 1 - MESSAGE_INBOX_MAX_PER_SENDER;
        if (overflow > 0) for (const row of scoped.slice(0, overflow)) store.delete(row.key);
        store.put({
          version: 1,
          kind: 'message',
          key,
          roomId: args.roomId,
          senderId: args.senderId,
          messageId: args.messageId,
          seq: args.seq,
          firstSeenAt: now,
          expiresAt: now + (args.ttlMs ?? MESSAGE_INBOX_TTL_MS),
        } satisfies MessageInboxRecord);
        result = 'new';
      };
      getReq.onsuccess = () => { existing = getReq.result as MessageInboxStoreRecord | undefined; finish(); };
      allReq.onsuccess = () => { rows = allReq.result as MessageInboxStoreRecord[]; finish(); };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => resolve('unavailable');
      tx.onabort = () => resolve('unavailable');
    });
  } catch {
    return 'unavailable';
  }
}

export async function sweepExpiredMessageInbox(now = Date.now()): Promise<void> {
  try {
    const rows = await withStore<MessageInboxStoreRecord[]>(MESSAGE_INBOX, 'readonly', s => s.getAll() as IDBRequest<MessageInboxStoreRecord[]>);
    for (const row of rows ?? []) {
      if (row.kind === 'message' && row.expiresAt <= now) await withStore(MESSAGE_INBOX, 'readwrite', s => s.delete(row.key));
    }
  } catch { /* opportunistic */ }
}

export async function deleteMessageInboxRoom(roomId: string): Promise<void> {
  try {
    const rows = await withStore<MessageInboxStoreRecord[]>(MESSAGE_INBOX, 'readonly', s => s.getAll() as IDBRequest<MessageInboxStoreRecord[]>);
    for (const row of rows ?? []) {
      if ((row.kind === 'message' || row.kind === 'cursor') && row.roomId === roomId) {
        await withStore(MESSAGE_INBOX, 'readwrite', s => s.delete(row.key));
      }
    }
  } catch { /* best-effort */ }
}

/* ------------------------------- sweeping -------------------------------- */


const SENDABLE_TTL = 24 * 60 * 60 * 1000;   // a day — in-flight sends only
const STATE_TTL = 7 * 24 * 60 * 60 * 1000;  // a week — resume metadata

async function sweepOld(): Promise<void> {
  try {
    const cutoffS = Date.now() - SENDABLE_TTL;
    const old = await withStore<IDBValidKey[]>(SENDABLES, 'readonly', s => s.getAllKeys());
    for (const k of old) {
      const rec = await withStore<SendableRecord | undefined>(SENDABLES, 'readonly', s => s.get(k) as IDBRequest<SendableRecord | undefined>);
      if (rec && rec.savedAt < cutoffS) await withStore(SENDABLES, 'readwrite', s => s.delete(k));
    }
    const cutoffT = Date.now() - STATE_TTL;
    const all = await withStore<TransferStateRecord[]>(STATES, 'readonly', s => s.getAll() as IDBRequest<TransferStateRecord[]>);
    for (const r of all) {
      if (r.updatedAt < cutoffT) await withStore(STATES, 'readwrite', s => s.delete(r.transferId));
    }
  } catch { /* sweeping is opportunistic */ }
}
