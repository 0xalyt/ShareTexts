/**
 * Space live updates (F14) — a dedicated socket.io connection on the
 * /space-live namespace (dev) or /space-ws WebSocket (Cloudflare worker).
 *
 * The namespace is deliberately separate from room signaling: no shared
 * event names, no interference with the WebRTC control channel. Events:
 *   space_sync (snapshot on join) · item_added · item_deleted ·
 *   members_changed · space_closed · space_auth_failed (one re-join).
 */

import { io, Socket } from 'socket.io-client';
import { signalingHttpBase, signalingTransportMode } from '../socket';
import { spaceDeviceKey } from './api';
import type { SpaceLiveEvent } from './types';

export interface SpaceLiveHandlers {
  onEvent(e: SpaceLiveEvent): void;
  onStatus(s: 'connecting' | 'live' | 'offline'): void;
}

export function connectSpaceLive(
  spaceId: string,
  token: string,
  name: string,
  handlers: SpaceLiveHandlers,
): () => void {
  let disposed = false;
  let socket: Socket | null = null;
  let ws: WebSocket | null = null;
  let rejoinTimer: ReturnType<typeof setTimeout> | null = null;
  let ended = false;
  let rejoined = false;

  const emitEvent = (e: SpaceLiveEvent) => { if (!disposed && !ended) handlers.onEvent(e); };
  const finish = (event: Extract<SpaceLiveEvent, { event: 'space_closed' | 'space_auth_failed' }>) => {
    if (disposed || ended) return;
    ended = true;
    if (rejoinTimer) clearTimeout(rejoinTimer);
    handlers.onEvent(event);
    socket?.disconnect();
    try { ws?.close(1000, 'bye'); } catch { /* noop */ }
  };
  const unauthorized = () => finish({ event: 'space_auth_failed', payload: {} });
  const onFrame = (event: SpaceLiveEvent, rejoin: () => void) => {
    if (disposed || ended) return;
    if (event.event === 'space_closed') { finish(event); return; }
    if (event.event === 'space_auth_failed') {
      if (rejoined) { unauthorized(); return; }
      rejoined = true;
      handlers.onStatus('connecting');
      rejoin();
      return;
    }
    if (event.event === 'space_sync') {
      rejoined = false;
      handlers.onStatus('live');
    }
    emitEvent(event);
  };

  const joinPayload = () => ({ spaceId, token, name, deviceKey: spaceDeviceKey() });

  if (signalingTransportMode() === 'cloudflare') {
    // ── Cloudflare: raw WebSocket to /space-ws?space=<id> ──────────────
    const base = (signalingHttpBase() ?? window.location.origin)
      .replace(/^http/, 'ws')
      .replace(/\/+$/, '');
    let retry = 0;
    const dial = () => {
      if (disposed || ended) return;
      handlers.onStatus('connecting');
      let current: WebSocket;
      try {
        current = new WebSocket(`${base}/space-ws?space=${encodeURIComponent(spaceId)}`);
        ws = current;
      } catch {
        scheduleRetry();
        return;
      }
      const join = () => {
        try { current.send(JSON.stringify({ v: 1, event: 'join_space', payload: joinPayload() })); }
        catch { current.close(); }
      };
      current.onopen = () => {
        if (disposed || ended) return;
        rejoined = false;
        join();
      };
      current.onmessage = (ev) => {
        try {
          const frame = JSON.parse(String(ev.data)) as { type?: string; event?: string; payload?: unknown };
          if (frame.type === 'event' && frame.event) {
            if (frame.event === 'space_sync') retry = 0;
            onFrame({ event: frame.event, payload: (frame.payload ?? {}) } as SpaceLiveEvent, join);
          }
        } catch { /* ignore malformed frames */ }
      };
      current.onclose = (event) => {
        if (disposed || ended) return;
        if (event.code === 4001) unauthorized();
        else if (event.reason === 'space_closed') finish({ event: 'space_closed', payload: { reason: event.reason, expiresAt: Date.now() } });
        else scheduleRetry();
      };
      current.onerror = () => { try { current.close(); } catch { /* noop */ } };
    };
    const scheduleRetry = () => {
      if (disposed || ended) return;
      retry = Math.min(retry + 1, 6);
      handlers.onStatus('offline');
      rejoinTimer = setTimeout(dial, Math.min(1500 * Math.pow(2, retry - 1), 15_000));
    };
    dial();
    return () => {
      disposed = true;
      if (rejoinTimer) clearTimeout(rejoinTimer);
      try { ws?.close(1000, 'bye'); } catch { /* noop */ }
    };
  }

  // ── Dev / self-hosted: socket.io namespace ────────────────────────────
  const base = signalingHttpBase() ?? window.location.origin;
  socket = io(base + '/space-live', {
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    reconnection: true,
    reconnectionAttempts: 30,
    reconnectionDelay: 1500,
    reconnectionDelayMax: 10_000,
  });

  socket.on('connect', () => {
    rejoined = false;
    handlers.onStatus('connecting');
    socket!.emit('join_space', joinPayload());
  });
  socket.on('disconnect', () => {
    if (rejoinTimer) clearTimeout(rejoinTimer);
    if (!disposed && !ended) handlers.onStatus('offline');
  });
  socket.io.on('reconnect_attempt', () => handlers.onStatus('connecting'));
  socket.io.on('reconnect_failed', () => handlers.onStatus('offline'));
  socket.on('space_event', (frame: { event: string; payload: unknown }) => {
    if (!frame || typeof frame.event !== 'string') return;
    onFrame({ event: frame.event, payload: (frame.payload ?? {}) } as SpaceLiveEvent, () => {
      rejoinTimer = setTimeout(() => {
        if (!disposed && !ended && socket?.connected) socket.emit('join_space', joinPayload());
      }, 2000);
    });
  });

  return () => {
    disposed = true;
    if (rejoinTimer) clearTimeout(rejoinTimer);
    try { socket?.disconnect(); } catch { /* noop */ }
  };
}
