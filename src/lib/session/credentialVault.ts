/**
 * The v2 credential vault — per-room storage for the four scoped secrets
 * (docs/paul-room-v2.md, Phase A slice 2 of docs/circuit-gateway-phaseA-slices.md).
 *
 * Separate from v1 credential persistence (src/lib/session/persistence.ts)
 * by design: v1 rooms never migrate, and the two credential shapes have
 * different authority semantics. The type makes the authority separation
 * physical: pairingSecret is optional because non-creator enrolment acks
 * omit it — only the creator device may refresh the pairing window.
 *
 * Follows the membershipV2.ts persistence conventions: own database,
 * module-level open promise, null-on-failure resolution so private-mode
 * or blocked-storage environments degrade rather than throw.
 */

export interface RoomCredentialsV2 {
  roomId: string;
  contentSecret: string;
  linkSecret: string;
  pushSecret: string;
  /** Creator-only. Absent on devices that enrolled rather than created —
   *  the worker's non-creator acks omit it, so its presence IS the
   *  proof this device may refresh the pairing window. */
  pairingSecret?: string;
  credentialVersion: 2;
  createdAt: number;
}

const VAULT_DB = 'sharetext-credential-vault-v2';
const VAULT_STORE = 'credentials';

function openVaultDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(VAULT_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(VAULT_STORE)) {
          req.result.createObjectStore(VAULT_STORE, { keyPath: 'roomId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveRoomCredentialsV2(creds: RoomCredentialsV2): Promise<boolean> {
  const db = await openVaultDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_STORE, 'readwrite');
      tx.objectStore(VAULT_STORE).put(creds);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function loadRoomCredentialsV2(roomId: string): Promise<RoomCredentialsV2 | null> {
  const db = await openVaultDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_STORE, 'readonly');
      const req = tx.objectStore(VAULT_STORE).get(roomId);
      req.onsuccess = () => {
        db.close();
        const row = req.result as RoomCredentialsV2 | undefined;
        if (!row || row.credentialVersion !== 2) return resolve(null);
        resolve(row);
      };
      req.onerror = () => { db.close(); resolve(null); };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deleteRoomCredentialsV2(roomId: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_STORE, 'readwrite');
      tx.objectStore(VAULT_STORE).delete(roomId);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    } catch {
      db.close();
      resolve();
    }
  });
}
