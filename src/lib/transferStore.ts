/**
 * Transfer state persistence — the IndexedDB backing for resumable transfers.
 *
 * WHY: the sender's resume path needs the original File bytes. Until now they
 * lived only in a memory map, so a page refresh (or a laptop sleeping) threw
 * away the one thing a 1.8 GB resume requires. IndexedDB stores File objects
 * natively and survives refreshes, restarts, and crashes.
 *
 * Three stores, one database (`sharetext-transfers`):
 *   sendables  — transferId → { name, size, type, file, savedAt }
 *                (only for in-flight SENDS; deleted on completion/cancel)
 *   states     — transferId → { status, ackedChunks, totalChunks, updatedAt }
 *                (a durable mirror of the resume floor for both directions;
 *                 WRITE-ONLY in production — see the long note at the STATES
 *                 section for why nothing may honestly read it back today)
 *   received   — [roomId, transferId] → verified bytes and checksum
 *                (retained with this device's room history)
 *
 * Nothing here is ever uploaded anywhere; it is local-only durability.
 * Old records are swept: sendables older than 24h and states older than 7d
 * are pruned on write, so storage can't grow without bound.
 */

const DB_NAME = 'sharetext-transfers';
const DB_VERSION = 2;
const SENDABLES = 'sendables';
const STATES = 'states';
const RECEIVED = 'received';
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
      if (!db.objectStoreNames.contains(RECEIVED)) {
        db.createObjectStore(RECEIVED, { keyPath: ['roomId', 'transferId'] }).createIndex('roomId', 'roomId');
      }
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
 * WHY THIS STORE IS WRITE-ONLY IN PRODUCTION (audit verdict, investigated
 * by grepping every reader): nothing in the app reads these rows back —
 * getTransferState below is used only by scripts (verify-reload-resume.mjs
 * probes the rows as the progress truth) and support debugging. A missing
 * read-back is NOT the bug it looks like: honoring the floor after a reload
 * would be a LIE. Reload resume re-negotiates the floor live with the peer
 * (resume_query → ack in webrtc.ts) because the peer's memory is the only
 * honest witness of what it still holds. This device's in-RAM chunks died
 * with the page; even OPFS-backed survivors cannot be trusted, because the
 * bitmap recording WHICH positions landed died too, the persisted count is
 * not the contiguous prefix, and re-opening the OPFS file truncates it
 * (createWritable default). Persisting the floor is still worthwhile — as
 * diagnostic evidence of how far a transfer really got, and as the probe
 * the reload-resume tests gate on. If a future build ever honors the floor
 * for OPFS-backed receives it must first persist the contiguous prefix
 * (firstMissingBitmap), never the raw count, re-open with keepExistingData,
 * and re-verify the bytes it claims to hold.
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

/** True when IDB transfer persistence is available (all evergreen browsers). */
export function transferStoreAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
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
