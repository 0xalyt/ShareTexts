import type { SignalingSocket } from './socket';

type Handler = (...args: any[]) => void;
type DeferredTransport = SignalingSocket & { destroy?: () => void };

export class DeferredSocket implements DeferredTransport {
  private transport: DeferredTransport | null = null;
  private listeners = new Map<string, Set<Handler>>();
  private pending: Array<{ event: string; args: any[] }> = [];
  private failure: Error | null = null;
  private endpoint: string | null = null;
  private ready: Promise<void>;
  private destroyed = false;

  constructor(load: () => Promise<() => DeferredTransport>) {
    this.ready = Promise.resolve().then(load).then(create => {
      if (this.destroyed) return;
      const socket = create();
      this.transport = socket;
      for (const [event, listeners] of this.listeners) {
        for (const listener of listeners) socket.on(event, listener);
      }
      if (this.endpoint) socket.retarget?.(this.endpoint);
      for (const { event, args } of this.pending) socket.emit(event, ...args);
      this.pending = [];
    }).catch(cause => {
      if (this.destroyed) return;
      this.failure = cause instanceof Error ? cause : new Error(String(cause));
      for (const listener of [...this.listeners.get('connect_error') ?? []]) listener(this.failure);
      for (const { args } of this.pending) this.failAck(args);
      this.pending = [];
    });
  }

  get connected(): boolean { return !this.destroyed && (this.transport?.connected ?? false); }
  get connectsOnDemand(): boolean { return !this.destroyed && this.transport?.connectsOnDemand === true; }

  roomTransportReady(): boolean {
    return !this.destroyed && (this.transport?.roomTransportReady?.() ?? this.transport?.connected ?? false);
  }

  on(event: string, listener: Handler): this {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
    this.transport?.on(event, listener);
    if (this.failure && event === 'connect_error') {
      queueMicrotask(() => {
        if (this.listeners.get(event)?.has(listener)) listener(this.failure);
      });
    }
    return this;
  }

  once(event: string, listener: Handler): this {
    const wrapped: Handler = (...args) => { this.off(event, wrapped); listener(...args); };
    return this.on(event, wrapped);
  }

  off(event: string, listener?: Handler): this {
    if (listener) this.listeners.get(event)?.delete(listener);
    else this.listeners.delete(event);
    this.transport?.off(event, listener);
    return this;
  }

  emit(event: string, ...args: any[]): this {
    if (this.destroyed) this.failAck(args);
    else if (this.transport) this.transport.emit(event, ...args);
    else if (this.failure) this.failAck(args);
    else this.pending.push({ event, args });
    return this;
  }

  retarget(endpoint: string): void {
    this.endpoint = endpoint;
    this.transport?.retarget?.(endpoint);
  }

  cancelPendingJoin(): void {
    this.transport?.cancelPendingJoin?.();
    this.pending = this.pending.filter(command => {
      if (command.event !== 'join_with_code') return true;
      this.failAck(command.args);
      return false;
    });
  }

  async relayBinaryFrameLimit(): Promise<number> {
    await this.ready;
    if (this.destroyed || this.failure || !this.transport) return 126 * 1024;
    const limit = await this.transport.relayBinaryFrameLimit?.();
    return typeof limit === 'number' && limit > 0 ? limit : 126 * 1024;
  }

  async sendRelay(payload: { roomId: string; to?: string; data: string | ArrayBuffer }, signal?: AbortSignal): Promise<void> {
    await this.ready;
    if (this.destroyed || this.failure || !this.transport) throw this.failure ?? new Error('Relay unavailable');
    if (this.transport.sendRelay) await this.transport.sendRelay(payload, signal);
    else this.transport.emit('relay_message', payload);
  }

  async refreshCode(roomId: string, secret: string, proofPayload?: Record<string, unknown>): Promise<{ success: boolean; createdAt?: number }> {
    try {
      await this.ready;
      if (this.destroyed) return { success: false };
      return await this.transport?.refreshCode?.(roomId, secret, proofPayload) ?? { success: false };
    } catch {
      return { success: false };
    }
  }

  async rotateLink(roomId: string, payload: Record<string, unknown>): Promise<{ success: boolean }> {
    try {
      await this.ready;
      if (this.destroyed) return { success: false };
      return await this.transport?.rotateLink?.(roomId, payload) ?? { success: false };
    } catch {
      return { success: false };
    }
  }

  dispose(): void { this.destroy(); }

  destroy(): void {
    this.destroyed = true;
    const transport = this.transport;
    if (transport) {
      if (transport.destroy) transport.destroy();
      else transport.disconnect?.();
    }
    for (const { args } of this.pending) this.failAck(args);
    this.pending = [];
  }

  private failAck(args: any[]): void {
    const callback = args.at(-1);
    if (typeof callback === 'function') callback({ success: false, error: 'CONNECT_ERROR' });
  }
}
