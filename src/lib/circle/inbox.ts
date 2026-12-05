/**
 * inbox.ts — what the other device sent, once.
 *
 * The rule is the ACK order: fetch, decrypt, WRITE TO DISK, then ACK. Acking
 * first would tell the sender's device "delivered" for an item this device can
 * still lose to a crash — and the mailbox would then never send it again. So
 * the write comes first, and a device that dies mid-pull simply sees the item
 * again next time.
 *
 * Dedupe is local and unconditional: the record key is (circle, item), so a
 * retried pull after a failed ACK cannot produce two copies in the thread.
 *
 * `GET /pending` on the Worker is the queue of devices waiting to be APPROVED,
 * not a list of waiting items (see `worker/src/circle.ts`). Items are
 * discovered through `/items`, whose `acked[]` is the receipt list — that is
 * what this module reads, and what STEP 3's push payload makes the device
 * check.
 */
import { CircleClient, type CircleItemMeta } from './api';
import { ensureDeviceIdentity } from './keys';
import { listCircles, saveCircle, openStoredCircle } from './store';
import { CIRCLE_ORIGIN } from './endpoint';
import { openItemStreaming, type ItemKind } from './items';

const DB = 'sharetext-inbox';
const VERSION = 1;
const ITEMS = 'items';
const PAYLOADS = 'payloads';

/** How many new items one pass will pull. A burst waits for the next trigger. */
const PULL_LIMIT = 50;
/** Items fetched in parallel. Enough to hide latency; not a flood. */
const PULL_CONCURRENCY = 4;
/** Immediate retries for a chunk that failed mid-download. */
const CHUNK_RETRIES = 3;

export interface InboxItem {
  /** `${circleId}:${itemId}` — the dedupe key, and the store's keyPath. */
  key: string;
  circleId: string;
  itemId: string;
  fromDevice: string;
  epoch: number;
  kind: ItemKind;
  name?: string;
  mime?: string;
  size: number;
  /** When the sender sealed it. */
  sentAt: number;
  receivedAt: number;
  seen: boolean;
  /** Text and links live in the record; a file's bytes live beside it. */
  text?: string;
}

export const inboxKey = (circleId: string, itemId: string): string => `${circleId}:${itemId}`;

function upgrade(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(ITEMS)) {
    const store = db.createObjectStore(ITEMS, { keyPath: 'key' });
    store.createIndex('circleId', 'circleId');
  }
  if (!db.objectStoreNames.contains(PAYLOADS)) db.createObjectStore(PAYLOADS, { keyPath: 'key' });
}

async function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => upgrade(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/* Bytes, not a Blob: WebKit private windows refuse to store a Blob in
   IndexedDB. `blob` is how records written before this change read back.

   Big payloads are PIECES: the meta record at `<key>` carries `pieces: N`
   and the bytes live in records `<key>/<seq>`, one per decrypted chunk
   piece. The decrypted stream arrives pre-chunked (about a megabyte a
   piece), so each piece can land on disk the moment it exists — a big file
   arriving in the background never needs its own size in memory. */
interface PayloadRecord {
  key: string;
  bytes?: ArrayBuffer;
  type?: string;
  blob?: Blob;
  pieces?: number;
  /** When this piece was written — the orphan sweep's only clock. Missing on
   *  records written before the field existed, which correctly reads as
   *  ancient: they can only be orphans of sessions long dead. */
  at?: number;
}

/** Below this, holding the payload in memory is simply fine and nothing
 *  touches disk until verification — small items are the common case and
 *  they cost zero extra IO. Above it, the pieces already buffered are
 *  flushed and everything after streams straight to disk. */
const SPILL_BYTES = 2 * 1024 * 1024;

function exactBuffer(piece: Uint8Array): ArrayBuffer {
  return piece.byteOffset === 0 && piece.byteLength === piece.buffer.byteLength
    ? piece.buffer as ArrayBuffer
    : piece.slice().buffer;
}

/**
 * The receiver's end of the streaming pipeline. Pieces arrive in order as
 * they decrypt; small payloads stay in memory, big ones spill to piece
 * records. If the open fails verification, discard() erases whatever was
 * written — nothing unverified is ever visible, and nothing verified is
 * ever in memory twice.
 */
function makePieceSink(key: string) {
  const memory: Uint8Array[] = [];
  let memoryLen = 0;
  let spilled = false;
  let count = 0;
  let conn: IDBDatabase | null = null;

  const db = async (): Promise<IDBDatabase> => {
    if (!conn) conn = await open();
    return conn;
  };

  const writePiece = async (piece: Uint8Array): Promise<void> => {
    const d = await db();
    await new Promise<void>((resolve, reject) => {
      const t = d.transaction(PAYLOADS, 'readwrite');
      t.objectStore(PAYLOADS).put({ key: `${key}/${count}`, bytes: exactBuffer(piece), at: Date.now() });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
    count += 1;
  };

  return {
    write: async (piece: Uint8Array): Promise<void> => {
      if (!spilled) {
        if (memoryLen + piece.length <= SPILL_BYTES) {
          memory.push(piece);
          memoryLen += piece.length;
          return;
        }
        // The crossing: everything buffered so far becomes durable, in
        // order, and from here on every piece streams straight to disk.
        spilled = true;
        for (const bufferedPiece of memory) await writePiece(bufferedPiece);
        memory.length = 0;
        memoryLen = 0;
      }
      await writePiece(piece);
    },
    /** The open verified. What the stream became, honestly. */
    finalize: (): { memory: Uint8Array[] | null; pieces: number } => {
      if (conn) {
        conn.close();
        conn = null;
      }
      return spilled ? { memory: null, pieces: count } : { memory, pieces: 0 };
    },
    /** The open FAILED verification. Every written piece is thrown away. */
    discard: async (): Promise<void> => {
      if (!spilled) {
        memory.length = 0;
        return;
      }
      const d = await db();
      await new Promise<void>((resolve, reject) => {
        const t = d.transaction(PAYLOADS, 'readwrite');
        for (let seq = 0; seq < count; seq++) t.objectStore(PAYLOADS).delete(`${key}/${seq}`);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
      if (conn) {
        conn.close();
        conn = null;
      }
    },
  };
}

/** Read every piece record back as an ordered array. Used at open time —
 *  user-initiated, one file at a time — never in the background path. */
async function readPieces(db: IDBDatabase, key: string, count: number): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (let seq = 0; seq < count; seq++) {
    const rec = await new Promise<PayloadRecord | undefined>((resolve, reject) => {
      const t = db.transaction(PAYLOADS, 'readonly');
      const r = t.objectStore(PAYLOADS).get(`${key}/${seq}`);
      r.onsuccess = () => resolve(r.result as PayloadRecord | undefined);
      r.onerror = () => reject(r.error);
    });
    if (!rec?.bytes) throw new Error('PIECE_MISSING');
    out.push(new Uint8Array(rec.bytes));
  }
  return out;
}

async function putRecord(record: InboxItem, payload?: { bytes?: ArrayBuffer; pieces?: number; type: string }): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const stores = payload ? [ITEMS, PAYLOADS] : [ITEMS];
      const t = db.transaction(stores, 'readwrite');
      t.objectStore(ITEMS).put(record);
      if (payload) t.objectStore(PAYLOADS).put({ key: record.key, ...payload } satisfies PayloadRecord);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

/** Every item this device holds, newest last. */
export async function inboxItems(circleId?: string): Promise<InboxItem[]> {
  const db = await open();
  try {
    const rows = await new Promise<InboxItem[]>((resolve, reject) => {
      const t = db.transaction(ITEMS, 'readonly');
      const r = t.objectStore(ITEMS).getAll();
      r.onsuccess = () => resolve(r.result as InboxItem[]);
      r.onerror = () => reject(r.error);
    });
    return rows
      .filter((r) => !circleId || r.circleId === circleId)
      .sort((a, b) => a.sentAt - b.sentAt || a.itemId.localeCompare(b.itemId));
  } finally {
    db.close();
  }
}

export async function hasInboxItem(circleId: string, itemId: string): Promise<boolean> {
  const db = await open();
  try {
    const row = await new Promise<InboxItem | undefined>((resolve, reject) => {
      const t = db.transaction(ITEMS, 'readonly');
      const r = t.objectStore(ITEMS).get(inboxKey(circleId, itemId));
      r.onsuccess = () => resolve(r.result as InboxItem | undefined);
      r.onerror = () => reject(r.error);
    });
    return !!row;
  } finally {
    db.close();
  }
}

export async function inboxBlob(key: string): Promise<Blob | null> {
  const db = await open();
  try {
    const rec = await new Promise<PayloadRecord | undefined>((resolve, reject) => {
      const t = db.transaction(PAYLOADS, 'readonly');
      const r = t.objectStore(PAYLOADS).get(key);
      r.onsuccess = () => resolve(r.result as PayloadRecord | undefined);
      r.onerror = () => reject(r.error);
    });
    if (rec?.bytes) return new Blob([rec.bytes], { type: rec.type ?? '' });
    if (rec?.pieces) {
      // Open-time assembly: the browser keeps the piece buffers as the
      // Blob's backing without copying, and the whole thing is transient —
      // user-initiated, one file at a time.
      const pieces = await readPieces(db, key, rec.pieces);
      return new Blob(pieces, { type: rec.type ?? '' });
    }
    return rec?.blob ?? null;
  } finally {
    db.close();
  }
}

export async function markSeen(key: string): Promise<void> {
  const db = await open();
  try {
    const rec = await new Promise<InboxItem | undefined>((resolve, reject) => {
      const t = db.transaction(ITEMS, 'readonly');
      const r = t.objectStore(ITEMS).get(key);
      r.onsuccess = () => resolve(r.result as InboxItem | undefined);
      r.onerror = () => reject(r.error);
    });
    if (!rec || rec.seen) return;
    // A second, separate transaction: one read plus one write inside the same
    // transaction only works by luck, and a closed transaction is an error the
    // person would see as "seen" silently not sticking.
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(ITEMS, 'readwrite');
      t.objectStore(ITEMS).put({ ...rec, seen: true });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export async function clearInbox(circleId?: string): Promise<void> {
  const db = await open();
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const t = db.transaction(ITEMS, 'readonly');
      const r = t.objectStore(ITEMS).getAllKeys();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const doomed = keys.filter((k) => !circleId || String(k).startsWith(`${circleId}:`));
    // Piece records are namespaced `<key>/<seq>` — a prefix sweep finds them
    // without knowing how many there are. Read BEFORE the write transaction:
    // an await inside a transaction's executor closes the transaction under
    // your feet, and the deletes would land in a dead one.
    const payloadKeys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const rt = db.transaction(PAYLOADS, 'readonly');
      const rr = rt.objectStore(PAYLOADS).getAllKeys();
      rr.onsuccess = () => resolve(rr.result);
      rr.onerror = () => reject(rr.error);
    });
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([ITEMS, PAYLOADS], 'readwrite');
      for (const k of doomed) {
        t.objectStore(ITEMS).delete(k);
        t.objectStore(PAYLOADS).delete(k);
      }
      for (const pk of payloadKeys) {
        const ps = String(pk);
        if (doomed.some((k) => ps.startsWith(`${k}/`))) t.objectStore(PAYLOADS).delete(pk);
      }
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Orphan pieces: a page that dies mid-download — reload, crash, kill — never
 * runs discard(), so the pieces it spilled sit in the store with no parent
 * meta record. Nothing else ever finds them: even clearInbox only sweeps
 * pieces whose parent key exists. They are invisible, permanent, and a big
 * interrupted download is a lot of disk.
 *
 * Reaping is safe because of what an orphan IS: the execution context that
 * was writing it is dead by definition, so nothing can ever resume appending
 * to it — a retried download starts over at piece 0 and simply overwrites.
 * The one dangerous fantasy is a download that stops writing for hours and
 * then continues; it does not exist, because chunk retries exhaust in
 * seconds once the network is gone and a failed pull discards. Twenty-four
 * hours of silence is therefore not a pause, it is a corpse.
 *
 * Groups reap atomically — either every piece of a prefix goes or none do —
 * so a live download can never lose some of its pieces to a partial sweep.
 */
const ORPHAN_PIECE_MS = 24 * 60 * 60 * 1000;

export async function sweepOrphanPieces(): Promise<void> {
  const db = await open();
  try {
    const rows = await new Promise<PayloadRecord[]>((resolve, reject) => {
      const t = db.transaction(PAYLOADS, 'readonly');
      const r = t.objectStore(PAYLOADS).getAll();
      r.onsuccess = () => resolve(r.result as PayloadRecord[]);
      r.onerror = () => reject(r.error);
    });
    const liveKeys = new Set(rows.filter((r) => !/\/\d+$/.test(r.key)).map((r) => r.key));
    const groups = new Map<string, { newest: number; keys: string[] }>();
    for (const row of rows) {
      const m = /^(.*)\/(\d+)$/.exec(row.key);
      if (!m) continue;
      const group = groups.get(m[1]) ?? { newest: 0, keys: [] };
      group.newest = Math.max(group.newest, row.at ?? 0);
      group.keys.push(row.key);
      groups.set(m[1], group);
    }
    const cutoff = Date.now() - ORPHAN_PIECE_MS;
    const doomed = [...groups.entries()].filter(
      ([prefix, group]) => !liveKeys.has(prefix) && group.newest < cutoff,
    );
    if (!doomed.length) return;
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(PAYLOADS, 'readwrite');
      for (const [, group] of doomed) for (const key of group.keys) t.objectStore(PAYLOADS).delete(key);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

/* ── pulling ────────────────────────────────────────────────────────────── */

export interface PullResult {
  circleId: string;
  received: number;
  /** A CircleApiError code when the whole circle could not be read. */
  error?: string;
  /**
   * Item ids this pass could not take, with the reason. Dropping a foreign or
   * tampered item is correct behaviour, but doing it SILENTLY makes "the other
   * device shows nothing" impossible to diagnose from the outside — which is
   * exactly how `verify-outbox` first found this path.
   */
  skipped?: string[];
}

/** One chunk, retried. Returns null when the item cannot be completed — a
 *  partial item is never stored as a shorter one. */
async function fetchChunk(
  client: CircleClient,
  circleId: string,
  itemId: string,
  idx: number,
): Promise<Uint8Array | null> {
  for (let attempt = 0; attempt < CHUNK_RETRIES; attempt++) {
    try {
      return await client.getChunk(circleId, itemId, idx);
    } catch {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  return null;
}

/**
 * Pull every circle this device holds. Cheap when there is nothing to do: one
 * signed `/items` call per circle, no chunk traffic.
 */
export async function pullInbox(): Promise<PullResult[]> {
  const circles = await listCircles();
  if (circles.length === 0) return [];
  const identity = await ensureDeviceIdentity();
  const client = new CircleClient(CIRCLE_ORIGIN, identity);
  const results: PullResult[] = [];

  for (const summary of circles) {
    const circle = await openStoredCircle(summary.circleId);
    if (!circle) {
      results.push({ circleId: summary.circleId, received: 0, error: 'NO_KEY' });
      continue;
    }
    let received = 0;
    const skipped: string[] = [];
    try {
      const { items } = await client.items(circle.circleId);
      const mine = new Set(
        (await inboxItems(circle.circleId)).map((i) => i.itemId),
      );
      const fresh = items
        .filter((m: CircleItemMeta) => m.fromDevice !== identity.deviceId)
        // An item whose chunks are still landing is not mail yet: pulling it
        // now 404s on the missing pieces and the retry storm costs everyone.
        .filter((m: CircleItemMeta) => m.ready !== false)
        .filter((m: CircleItemMeta) => !m.acked.includes(identity.deviceId))
        .sort((a: CircleItemMeta, b: CircleItemMeta) => a.createdAt - b.createdAt);

      const pullOne = async (meta: CircleItemMeta): Promise<void> => {
        // Already on disk but not acked (the ACK failed last time): finish the
        // receipt instead of downloading the bytes again.
        if (mine.has(meta.itemId)) {
          try {
            await client.ack(circle.circleId, meta.itemId);
          } catch {
            // next pass
          }
          return;
        }
        // Fetch chunk, decrypt chunk, write piece, forget piece — the last
        // memory wall. Small items stay in memory below the spill line and
        // cost nothing extra; big ones stream onto disk a megabyte at a
        // time while they arrive. The digest is still verified before the
        // item record exists, so nothing unverified is ever shown — and if
        // verification fails, whatever the sink wrote is thrown away.
        const key = inboxKey(circle.circleId, meta.itemId);
        const sink = makePieceSink(key);
        let opened: Awaited<ReturnType<typeof openItemStreaming>>;
        try {
          opened = await openItemStreaming({
            circleKey: circle.key,
            circleId: circle.circleId,
            fromDeviceId: meta.fromDevice,
            epoch: meta.epoch,
            itemId: meta.itemId,
            chunkCount: meta.chunks,
            fetchChunk: (idx) => fetchChunk(client, circle.circleId, meta.itemId, idx),
            sink: sink.write,
          });
        } catch (err: unknown) {
          // A tampered or foreign item is dropped, not shown — and counted, so
          // the surface can say "1 item could not be opened" instead of an
          // empty thread that looks like nothing was ever sent.
          await sink.discard().catch(() => {});
          const e = err as Error & { name?: string };
          skipped.push(`open:${meta.itemId.slice(0, 8)}:${e?.name ?? '?'}:${e?.message || 'no-message'}`);
          return;
        }
        const stored = sink.finalize();

        const joinPieces = (pieces: Uint8Array[]): Uint8Array => {
          let totalLen = 0;
          for (const piece of pieces) totalLen += piece.length;
          const out = new Uint8Array(totalLen);
          let at = 0;
          for (const piece of pieces) {
            out.set(piece, at);
            at += piece.length;
          }
          return out;
        };

        const mimeType = opened.header.mime ?? 'application/octet-stream';
        let text: string | undefined;
        let payload: { bytes?: ArrayBuffer; pieces?: number; type: string } | undefined;
        if (opened.header.kind === 'text' || opened.header.kind === 'link') {
          if (stored.memory) {
            text = new TextDecoder().decode(joinPieces(stored.memory));
          } else {
            // A giant paste spilled to disk. Text lives in the item record,
            // so the pieces are read back once, decoded, and thrown away.
            const db = await open();
            try {
              const pieces = await readPieces(db, key, stored.pieces);
              text = new TextDecoder().decode(joinPieces(pieces));
              await new Promise<void>((resolve, reject) => {
                const t = db.transaction(PAYLOADS, 'readwrite');
                for (let seq = 0; seq < stored.pieces; seq++) t.objectStore(PAYLOADS).delete(`${key}/${seq}`);
                t.oncomplete = () => resolve();
                t.onerror = () => reject(t.error);
              });
            } finally {
              db.close();
            }
          }
        } else if (stored.memory) {
          // Small file: one bounded join, stored whole — exactly as before.
          const joined = joinPieces(stored.memory);
          payload = { bytes: joined.buffer as ArrayBuffer, type: mimeType };
        } else {
          // Big file: already on disk as pieces. The meta record is all the
          // item needs; open time reassembles, never the background path.
          payload = { pieces: stored.pieces, type: mimeType };
        }

        const record: InboxItem = {
          key,
          circleId: circle.circleId,
          itemId: meta.itemId,
          fromDevice: meta.fromDevice,
          epoch: meta.epoch,
          kind: opened.header.kind,
          name: opened.header.name,
          mime: opened.header.mime,
          size: opened.header.bytes,
          sentAt: opened.header.ts,
          receivedAt: Date.now(),
          seen: false,
          text,
        };
        // Disk first, ACK second. This order is the module's whole promise.
        await putRecord(record, payload);
        received += 1;
        try {
          await client.ack(circle.circleId, meta.itemId);
        } catch {
          // The item is safe; the receipt retries on the next pass.
        }
      };

      // Four at a time, not one after another. Every item costs a chunk GET
      // plus an ACK, and a phone with six waiting items would otherwise spend
      // six round trips in series — which is how "within two seconds of
      // opening" turns into five. Four keeps a slow Worker from being flooded
      // while still overlapping the latency that actually dominates.
      const queue = fresh.slice(0, PULL_LIMIT);
      const lanes = Math.min(PULL_CONCURRENCY, queue.length);
      await Promise.all(
        Array.from({ length: lanes }, async () => {
          while (queue.length > 0) {
            const meta = queue.shift();
            if (meta) await pullOne(meta);
          }
        }),
      );

      if (received > 0) {
        await saveCircle({ ...circle, lastSeenAt: Date.now() });
      }
      results.push({ circleId: circle.circleId, received, skipped: skipped.length ? skipped : undefined });
    } catch (err) {
      results.push({
        circleId: circle.circleId,
        received,
        skipped: skipped.length ? skipped : undefined,
        error: (err as { code?: string })?.code ?? 'ERROR',
      });
    }
  }
  return results;
}

/* ── triggers ───────────────────────────────────────────────────────────── */

export type InboxListener = (result: PullResult[]) => void;

/**
 * Files usually land as blobs, and a thread wants to re-render when one does.
 * One module-level set keeps the pull a single flight while every mounted Room
 * hears about it.
 */
const listeners = new Set<InboxListener>();

export function onInboxPull(fn: InboxListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let pulling: Promise<PullResult[]> | null = null;
let pullAgain = false;

/**
 * Pull once, shared by every caller and trigger — but a trigger that arrives
 * while a pass is running is NOT discarded. The in-flight pass snapshotted
 * its work before that trigger's item existed; swallowing the trigger is a
 * lost wakeup, and the item then waits for the two-minute backstop on a
 * perfectly healthy network. The dirty bit settles the debt: the moment a
 * pass ends, one more pass runs for everything that landed inside it. The
 * loop is safe because a re-run with nothing new is one cheap round trip —
 * and the chain from loop-exit to cleanup is all microtasks, so no trigger
 * can slip between them.
 */
export function refreshInbox(): Promise<PullResult[]> {
  if (pulling) {
    pullAgain = true;
    return pulling;
  }
  const pass = (async () => {
    let results: PullResult[] = [];
    do {
      pullAgain = false;
      results = await pullInbox();
      if (results.some((r) => r.received > 0)) {
        for (const fn of listeners) {
          try {
            fn(results);
          } catch {
            // A broken listener must not stop delivery to the others.
          }
        }
      }
    } while (pullAgain);
    return results;
  })();
  // Unconditional, no identity comparison: only one pass can exist at a time
  // by construction — a new one cannot start while `pulling` is truthy, and
  // the finally runs in the same microtask flush as the settling, before any
  // external trigger can fire. (An earlier version compared identity against
  // the pre-finally promise — never equal — and wedged the inbox after its
  // first pass. The chaos gate caught it.)
  pulling = pass.finally(() => {
    pulling = null;
  });
  return pulling;
}

/** Wire the triggers; returns a stop function the caller owns. */
export function startInbox(): () => void {
  if (typeof window === 'undefined') return () => {};
  let stopped = false;
  const kick = () => {
    if (stopped) return;
    void refreshInbox().catch(() => {});
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') kick();
  };
  const onMessage = (ev: MessageEvent) => {
    if (ev.data?.type === 'circle-items' || ev.data?.type === 'circle-outbox') kick();
  };

  window.addEventListener('online', kick);
  window.addEventListener('focus', kick);
  document.addEventListener('visibilitychange', onVisible);
  navigator.serviceWorker?.addEventListener?.('message', onMessage);
  // The background look is deliberately slow: every look costs the free
  // server two requests, and focus, visibility, `online` and an open My
  // devices sheet all look at once when it matters.
  const timer = setInterval(() => {
    if (navigator.onLine && document.visibilityState === 'visible') kick();
  }, 120_000);

  // Reap the pieces dead sessions left behind before the first pull starts;
  // best-effort — a sweep failure must never cost the inbox itself.
  void sweepOrphanPieces().catch(() => {});
  kick();

  return () => {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener('online', kick);
    window.removeEventListener('focus', kick);
    document.removeEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.removeEventListener?.('message', onMessage);
  };
}
