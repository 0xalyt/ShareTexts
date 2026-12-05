/**
 * live.ts — the live line to the circle's mailbox.
 *
 * One WebSocket per circle, authenticated by a signed first frame (never the
 * URL — a URL is a log entry waiting to happen). The server pushes small
 * events: an item landed, a receipt was written, the membership changed, a
 * device came online. Each one is a hint to refresh the thing it names; the
 * mailbox stays the source of truth, so a missed event costs nothing but time
 * — the polling loops this line replaces are still there underneath.
 *
 * Reconnects with backoff while the page is visible and online. Close codes:
 *   4000 another line took this device's slot — reconnect gently
 *   4001 removed from the circle       — the link is over, do not reconnect
 *   4002 auth refused                  — correct the clock if told, retry once
 */
import type { CircleClient } from './api';

export type LiveEvent =
  | { t: 'hello'; online: string[] }
  | { t: 'presence'; online: string[] }
  | { t: 'item'; id: string }
  | { t: 'ack'; id: string; by: string }
  | { t: 'gone'; id: string }
  | { t: 'members' }
  | { t: 'pending' }
  | { t: 'removed' }
  | { t: 'open' }
  | { t: 'closed' };

type Handler = (event: LiveEvent) => void;

const BACKOFF_STEPS = [1000, 2000, 5000, 10_000, 30_000];

export class CircleLive {
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempts = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private skewRetried = false;

  constructor(
    private readonly client: CircleClient,
    private readonly circleId: string,
    private readonly onEvent: Handler,
  ) {}

  get open(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.dropSocket();
  }

  /** A visible-again or back-online moment: skip whatever backoff remains. */
  nudge(): void {
    if (this.stopped) return;
    if (this.open || this.ws?.readyState === WebSocket.CONNECTING) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.connect();
  }

  private connect(): void {
    if (this.stopped) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.schedule();
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      // A hidden page holds no line: the server would only pay hibernation for
      // a socket nobody reads, and waking back up reconnects in a second.
      return;
    }
    const url = `${this.client.origin.replace(/^http/, 'ws')}/circle/${this.circleId}/live`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.schedule();
      return;
    }
    this.dropSocket();
    this.ws = ws;

    ws.onopen = () => {
      // Authenticate first thing. If the signature cannot even be produced
      // (a key API hiccup), close quietly and let backoff try again.
      this.client.liveAuthFrame(this.circleId).then((frame) => {
        try { ws.send(frame); } catch { /* closing anyway */ }
      }).catch(() => { try { ws.close(); } catch { /* already closing */ } });
    };

    ws.onmessage = (event) => {
      let msg: { t?: string; error?: string; now?: number };
      try {
        msg = JSON.parse(String(event.data)) as typeof msg;
      } catch {
        return;
      }
      if (msg.t === 'auth-error') {
        // One clock correction, exactly like the REST path: the server told
        // us what time it is, so the next attempt's signature is fresh.
        if (msg.error === 'STALE' && typeof msg.now === 'number' && !this.skewRetried) {
          this.skewRetried = true;
          this.client.correctClock(msg.now);
        }
        return; // the close that follows drives the retry logic
      }
      if (msg.t === 'hello') {
        this.attempts = 0;
        this.skewRetried = false;
        this.onEvent({ t: 'open' });
        // Keep the line warm through NATs and proxies; the server's
        // auto-response answers these without even waking the object.
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          try { ws.readyState === WebSocket.OPEN && ws.send('ping'); } catch { /* closing */ }
        }, 45_000);
      }
      if (msg.t === 'hello' || msg.t === 'presence') {
        this.onEvent({ t: msg.t, online: (msg as { online?: string[] }).online ?? [] } as LiveEvent);
      } else if (msg.t === 'item' || msg.t === 'gone') {
        this.onEvent({ t: msg.t, id: (msg as { id?: string }).id ?? '' } as LiveEvent);
      } else if (msg.t === 'ack') {
        const m = msg as { id?: string; by?: string };
        this.onEvent({ t: 'ack', id: m.id ?? '', by: m.by ?? '' });
      } else if (msg.t === 'members' || msg.t === 'pending') {
        this.onEvent({ t: msg.t });
      }
    };

    ws.onclose = (event) => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.ws === ws) this.ws = null;
      if (this.stopped) return;
      if (event.code === 4001) {
        // Removed from the circle: the link is over. No reconnect — the
        // surface that owns the circle decides what happens next.
        this.stopped = true;
        this.onEvent({ t: 'removed' });
        return;
      }
      if (this.skewRetried && event.code === 4002) {
        // Auth failed even after the clock fix: retrying fast would hammer
        // the mailbox with frames it keeps refusing. Full backoff.
        this.attempts = BACKOFF_STEPS.length - 1;
      }
      this.onEvent({ t: 'closed' });
      this.schedule();
    };

    ws.onerror = () => {
      // onclose follows; nothing to do here.
    };
  }

  private schedule(): void {
    if (this.stopped || this.retryTimer) return;
    const delay = BACKOFF_STEPS[Math.min(this.attempts, BACKOFF_STEPS.length - 1)];
    this.attempts += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private dropSocket(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try { ws.close(); } catch { /* already gone */ }
  }
}
