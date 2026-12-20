import type { Attachment } from '../types';
import { discardDraftArchive } from './fileArchive';

/**
 * Composer draft persistence — text + staged attachments survive an
 * accidental refresh, so nothing the user typed (or picked) is lost.
 *
 * Text alone could live in localStorage, but File objects can't be
 * structured-cloned there — IndexedDB can store them natively, so the whole
 * draft (text + files) goes into one record per room.
 */

export interface DraftAttachment extends Attachment {
  file: File;
  archiveStorageId?: string;
}

export function discardDraftArchives(attachments: DraftAttachment[]) {
  for (const { archiveStorageId } of attachments) {
    if (archiveStorageId) void discardDraftArchive(archiveStorageId);
  }
}

export interface ComposerDraft {
  text: string;
  attachments: DraftAttachment[];
  /** Shared batches waiting for attachment space, kept separate from this draft. */
  pendingShares?: { text: string; files: File[] }[];
  updatedAt: number;
}

const DB_NAME = 'sharetext-drafts';
const STORE = 'drafts';
const KEY_PREFIX = 'draft:';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onabort = () => reject(t.error ?? new Error('Draft transaction aborted'));
    req.onerror = () => reject(req.error);
  }));
}

export async function saveDraft(roomId: string, draft: ComposerDraft): Promise<boolean> {
  try {
    await tx('readwrite', (s) => s.put(draft, KEY_PREFIX + roomId));
    return true;
  } catch {
    // Draft saving is best-effort; never let storage failures block typing.
    return false;
  }
}

export async function loadDraft(roomId: string): Promise<ComposerDraft | null> {
  try {
    const v = await tx<ComposerDraft | undefined>('readonly', (s) => s.get(KEY_PREFIX + roomId));
    return v ?? null;
  } catch {
    return null;
  }
}

export async function clearDraft(roomId: string): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(KEY_PREFIX + roomId));
  } catch {
    // best-effort
  }
}

/**
 * Copies every draft record of one room under another room's keys. Used when
 * a nearby pairing hands the session to a DIFFERENT room than the one the
 * composer was staged in: the prepared text and files must follow the user
 * into the room they actually land in. The copies share archive references
 * with the originals — ownership transfers with whichever copy survives, so
 * cleanup of the losing side must use dropRoomDraftRecords (key deletion
 * only), never clearRoomDrafts (which discards the shared archives).
 */
export async function copyRoomDrafts(fromRoomId: string, toRoomId: string): Promise<void> {
  if (!fromRoomId || !toRoomId || fromRoomId === toRoomId) return;
  try {
    const fromKey = KEY_PREFIX + fromRoomId;
    const toKey = KEY_PREFIX + toRoomId;
    const prefix = `${fromKey}:device:`;
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      const request = store.openCursor(IDBKeyRange.bound(fromKey, `${prefix}\uffff`));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const sourceKey = String(cursor.key);
        if (sourceKey === fromKey || sourceKey.startsWith(prefix)) {
          store.put(cursor.value, toKey + sourceKey.slice(fromKey.length));
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } catch { /* best-effort — draft migration must never block a pairing */ }
}

/**
 * Deletes a room's draft records WITHOUT discarding their file archives.
 * Only correct when the archives are owned by a surviving copy — see
 * copyRoomDrafts. A deliberate room exit uses clearRoomDrafts instead.
 */
export async function dropRoomDraftRecords(roomId: string): Promise<void> {
  try {
    const key = KEY_PREFIX + roomId;
    const prefix = `${key}:device:`;
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      const request = transaction.objectStore(STORE).openCursor(IDBKeyRange.bound(key, `${prefix}\uffff`));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (cursor.key === key || String(cursor.key).startsWith(prefix)) cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } catch { /* best-effort */ }
}

/** A deliberate room exit also discards each device's private composer. */
export async function clearRoomDrafts(roomId: string): Promise<void> {
  try {
    const key = KEY_PREFIX + roomId;
    const prefix = `${key}:device:`;
    const db = await openDb();
    const removed: DraftAttachment[] = [];
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      const request = transaction.objectStore(STORE).openCursor(IDBKeyRange.bound(key, `${prefix}\uffff`));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (cursor.key === key || String(cursor.key).startsWith(prefix)) {
          removed.push(...((cursor.value as ComposerDraft).attachments ?? []));
          cursor.delete();
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    discardDraftArchives(removed);
  } catch { /* best-effort */ }
}
