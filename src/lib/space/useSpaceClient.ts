/**
 * SpaceClient — one instance per mounted space view (F14). Owns the
 * snapshot, applies live deltas, runs the local countdown, and exposes
 * actions. Keeps SpaceView presentational: all state changes flow through
 * here. Local upload entries are tracked separately (their lifecycle is
 * device-side) and merged into the rendered list.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addText,
  closeSpace,
  deleteItem,
  downloadItem,
  forgetSpace,
  isV2Creds,
  joinSpace,
  localCreds,
  removeSpaceMember,
  rotateSpaceCode,
  rotateSpaceInvite,
} from './api';
import { connectSpaceLive } from './live';
import { abortUpload, uploadFile, type UploadHandle, type UploadProgress } from './uploader';
import type { SpaceItem, SpaceSnapshot } from './types';
import { productEvent } from '../telemetry';

export type ConnState = 'connecting' | 'live' | 'offline' | 'closed' | 'error';

/* Why a space would not open, when the key itself is the reason. The two
   shapes are different stories with different fixes, and one generic error
   for both used to leave the reader guessing which one they were in:
   - missing: the link never carried a key at all (the # part was lost in
     transit) — a client-side fact, no server answer needed.
   - wrong: the server was asked and said no. The no-oracle posture means
     the same answer covers a key that never existed and a space already
     swept away, so the copy must name what to check rather than pretend a
     certainty the server deliberately withholds. */
export type KeyProblem = 'missing' | 'wrong' | null;

export interface LocalUpload {
  key: string; // local tracking id (== itemId once init answers)
  name: string;
  size: number;
  progress: UploadProgress;
  handle: UploadHandle | null;
  /** Kept so a failed upload can be retried without re-picking the file. */
  file: File;
}

export interface SpaceClient {
  snapshot: SpaceSnapshot | null;
  items: SpaceItem[];        // merged: READY server items + local upload rows
  uploads: LocalUpload[];
  conn: ConnState;
  /** Set when the failure is about the link's key itself — drives copy that
   *  says which shape of broken this is instead of one useless generic. */
  keyProblem: KeyProblem;
  nowMs: number;             // ticking clock for countdowns
  addTextItem(text: string, kind: 'text' | 'link'): Promise<void>;
  startUpload(file: File): void;
  cancelUpload(key: string): void;
  dismissUpload(key: string): void;
  pauseUpload(key: string): void;
  resumeUpload(key: string): void;
  retryUpload(key: string): void;
  /** Re-read the space from the server (pull to refresh). Resolves with the
   *  fresh snapshot applied; rejects when the server says no. */
  resync(): Promise<void>;
  removeItem(itemId: string): Promise<void>;
  download(itemId: string): Promise<void>;
  /** True when this space uses v2 per-device credentials (supports rotation & member removal). */
  isV2: boolean;
  /** Shareable v2 invite link secret (if this device created or link-joined the space). */
  inviteSecret: string;
  rotateInvite(): Promise<string>;
  rotateCode(code?: string): Promise<string>;
  removeMember(deviceId: string): Promise<void>;
  closeNow(): Promise<void>;
  forget(): void;
}

export function useSpaceClient(spaceId: string, token: string): SpaceClient {
  // The URL fragment token wins; recent-space re-entry or v2 code-join may
  // arrive without one — fall back to this device's stored credential.
  const initialCreds = localCreds(spaceId);
  const authToken = token || initialCreds?.token || '';
  const [snapshot, setSnapshot] = useState<SpaceSnapshot | null>(null);
  const [items, setItems] = useState<SpaceItem[]>([]);
  const [uploads, setUploads] = useState<LocalUpload[]>([]);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [keyProblem, setKeyProblem] = useState<KeyProblem>(null);
  const [isV2, setIsV2] = useState<boolean>(() => isV2Creds(initialCreds));
  const [inviteSecret, setInviteSecret] = useState<string>(() => (
    isV2Creds(initialCreds) && initialCreds?.isCreator ? (initialCreds?.inviteSecret || token || '') : ''
  ));
  const closed = conn === 'closed';
  const [nowMs, setNowMs] = useState(() => Date.now());
  const uploadsRef = useRef(new Map<string, LocalUpload>());
  const seqRef = useRef(0);

  const upsertSorted = useCallback((next: SpaceItem[]) => {
    next.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq);
    setItems(next);
  }, []);

  // ── join + live connection ────────────────────────────────────────────
  useEffect(() => {
    if (closed) return;
    let disposed = false;
    let disposeLive: (() => void) | null = null;
    // A fresh attempt is a fresh question: the last failure's shape must not
    // outlive the join that replaces it.
    setKeyProblem(null);

    (async () => {
      try {
        // No key at all is a different story from a key the server refused:
        // the first never leaves this device, the second is the server's
        // answer. An already-enrolled v2 device needs no URL fragment key.
        const currentCreds = localCreds(spaceId);
        if (!authToken && !isV2Creds(currentCreds)) {
          throw Object.assign(new Error('no access'), { status: 401, keyMissing: true });
        }
        const snap = await joinSpace(spaceId, authToken);
        if (disposed) return;
        const nextCreds = localCreds(spaceId);
        const v2 = isV2Creds(nextCreds);
        setIsV2(v2);
        if (v2) setInviteSecret(snap.isCreator ? (nextCreds?.inviteSecret || token || '') : '');
        setSnapshot(snap);
        seqRef.current = Math.max(seqRef.current, ...snap.items.map(i => i.seq), 0);
        upsertSorted([...snap.items]);
        productEvent('product.space_joined');
        disposeLive = connectSpaceLive(spaceId, authToken, snap.name, {
          onStatus: (s) => { if (!disposed) setConn(s); },
          onEvent: (e) => {
            if (disposed) return;
            switch (e.event) {
              case 'space_sync': {
                setSnapshot(prev => prev ? { ...prev, name: e.payload.name, expiresAt: e.payload.expiresAt, memberCount: e.payload.memberCount, members: e.payload.members ?? prev.members, isCreator: e.payload.isCreator } : prev);
                seqRef.current = Math.max(seqRef.current, e.payload.seq);
                upsertSorted([...e.payload.items]);
                break;
              }
              case 'item_added': {
                const it = e.payload.item;
                if (it.state !== 'READY') break;
                seqRef.current = Math.max(seqRef.current, it.seq);
                setItems(prev => {
                  const next = prev.filter(p => p.id !== it.id);
                  next.push(it);
                  next.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq);
                  return next;
                });
                break;
              }
              case 'item_deleted': {
                setItems(prev => prev.filter(p => p.id !== e.payload.itemId));
                break;
              }
              case 'members_changed': {
                setSnapshot(prev => prev ? { ...prev, memberCount: e.payload.memberCount, members: e.payload.members ?? prev.members } : prev);
                break;
              }
              case 'space_closed': {
                setConn('closed');
                break;
              }
              case 'space_auth_failed': {
                setKeyProblem('wrong');
                setConn('error');
                disposeLive?.();
                break;
              }
              default:
                break;
            }
          },
        });
      } catch (err) {
        if (disposed) return;
        const status = (err as { status?: number }).status;
        if (status === 410 || (err as { closed?: boolean }).closed) setConn('closed');
        else {
          if ((err as { keyMissing?: boolean }).keyMissing) setKeyProblem('missing');
          else if (status === 401 || status === 403) setKeyProblem('wrong');
          setConn('error');
        }
      }
    })();

    return () => {
      disposed = true;
      disposeLive?.();
    };
  }, [spaceId, authToken, closed, upsertSorted]);

  // ── local countdown tick (1 Hz) ───────────────────────────────────────
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Server-authoritative closure: never show an active space past expiry (§6).
  const expired = !!snapshot && nowMs >= snapshot.expiresAt;
  useEffect(() => {
    if (expired) setConn(prev => (prev === 'closed' ? prev : 'closed'));
  }, [expired]);

  // A closed space is never re-openable — drop the local credential so it
  // stops appearing in "recent spaces" (the share link still works if kept).
  useEffect(() => {
    if (conn === 'closed') forgetSpace(spaceId);
  }, [conn, spaceId]);

  // ── actions ───────────────────────────────────────────────────────────
  const addTextItem = useCallback(async (text: string, kind: 'text' | 'link') => {
    const item = await addText(spaceId, text, kind);
    seqRef.current = Math.max(seqRef.current, item.seq);
    setItems(prev => {
      if (prev.some(p => p.id === item.id)) return prev;
      const next = [...prev, item];
      next.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq);
      return next;
    });
  }, [spaceId]);

  const startUpload = useCallback((file: File) => {
    const key = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const entry: LocalUpload = {
      key, name: file.name, size: file.size,
      progress: { phase: 'preparing', sent: 0, size: file.size, prepare: 0 },
      handle: null,
      file,
    };
    uploadsRef.current.set(key, entry);
    setUploads([...uploadsRef.current.values()]);

    const { handle, done } = uploadFile(spaceId, file, (p) => {
      const cur = uploadsRef.current.get(key);
      if (!cur) return;
      cur.progress = p;
      setUploads([...uploadsRef.current.values()]);
    });
    entry.handle = handle;

    done
      .then((item) => {
        productEvent('product.space_item_uploaded');
        uploadsRef.current.delete(key);
        setUploads([...uploadsRef.current.values()]);
        seqRef.current = Math.max(seqRef.current, item.seq);
        setItems(prev => {
          if (prev.some(p => p.id === item.id)) return prev;
          const next = [...prev, item];
          next.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq);
          return next;
        });
      })
      .catch(() => {
        const cur = uploadsRef.current.get(key);
        if (cur && cur.progress.phase !== 'cancelled') {
          cur.progress = { ...cur.progress, phase: 'failed' };
          setUploads([...uploadsRef.current.values()]);
        }
      });
  }, [spaceId]);

  const cancelUpload = useCallback((key: string) => {
    const cur = uploadsRef.current.get(key);
    if (!cur) return;
    cur.progress = { ...cur.progress, phase: 'cancelled' };
    setUploads([...uploadsRef.current.values()]);
    cur.handle?.cancel();
    setTimeout(() => {
      uploadsRef.current.delete(key);
      setUploads([...uploadsRef.current.values()]);
    }, 2500);
  }, []);

  const dismissUpload = useCallback((key: string) => {
    const cur = uploadsRef.current.get(key);
    cur?.handle?.cancel();
    uploadsRef.current.delete(key);
    setUploads([...uploadsRef.current.values()]);
  }, []);

  const pauseUpload = useCallback((key: string) => {
    const cur = uploadsRef.current.get(key);
    if (!cur || (cur.progress.phase !== 'uploading' && cur.progress.phase !== 'preparing')) return;
    cur.handle?.pause();
  }, []);

  const resumeUpload = useCallback((key: string) => {
    const cur = uploadsRef.current.get(key);
    if (!cur || cur.progress.phase !== 'paused') return;
    cur.handle?.resume();
  }, []);

  const retryUpload = useCallback((key: string) => {
    const cur = uploadsRef.current.get(key);
    if (!cur || cur.progress.phase !== 'failed') return;
    uploadsRef.current.delete(key);
    setUploads([...uploadsRef.current.values()]);
    startUpload(cur.file);
  }, [startUpload]);

  /**
   * Pull-to-refresh: one fresh join snapshot, applied in place. The live
   * socket already carries new items, but a pull is the user asking for the
   * truth NOW — after a reconnect, a long sleep, or a cached tab. Local
   * in-flight uploads live separately, so replacing the server list is safe.
   */
  const resync = useCallback(async () => {
    if (!authToken && !isV2Creds(localCreds(spaceId))) return;
    const snap = await joinSpace(spaceId, authToken);
    setSnapshot(snap);
    seqRef.current = Math.max(seqRef.current, ...snap.items.map(i => i.seq), 0);
    upsertSorted([...snap.items]);
  }, [authToken, spaceId, upsertSorted]);

  const removeItem = useCallback(async (itemId: string) => {
    await deleteItem(spaceId, itemId);
    setItems(prev => prev.filter(p => p.id !== itemId));
  }, [spaceId]);

  const download = useCallback(async (itemId: string) => {
    const item = items.find(i => i.id === itemId);
    if (item) await downloadItem(spaceId, item);
  }, [spaceId, items]);

  const rotateInvite = useCallback(async () => {
    const { inviteSecret: next } = await rotateSpaceInvite(spaceId);
    setInviteSecret(next);
    if (typeof window !== 'undefined' && window.location.pathname.toLowerCase() === `/space/${spaceId}`) {
      window.history.replaceState(window.history.state, '', `/space/${spaceId}#k=${next}`);
    }
    return next;
  }, [spaceId]);

  const rotateCode = useCallback(async (code?: string) => {
    const { code: next } = await rotateSpaceCode(spaceId, code);
    setSnapshot(prev => prev ? { ...prev, code: next } : prev);
    return next;
  }, [spaceId]);

  const removeMember = useCallback(async (deviceId: string) => {
    await removeSpaceMember(spaceId, deviceId);
    setSnapshot(prev => {
      if (!prev) return prev;
      const members = (prev.members ?? []).filter(m => m.participantId !== deviceId);
      return { ...prev, members, memberCount: members.length };
    });
  }, [spaceId]);

  const closeNow = useCallback(async () => {
    await closeSpace(spaceId);
    setConn('closed');
  }, [spaceId]);

  const forget = useCallback(() => forgetSpace(spaceId), [spaceId]);

  return {
    snapshot, items, uploads, conn, keyProblem, nowMs, isV2, inviteSecret,
    resync, addTextItem, startUpload, cancelUpload, dismissUpload, pauseUpload,
    resumeUpload, retryUpload, removeItem, download, rotateInvite, rotateCode,
    removeMember, closeNow, forget,
  };
}
