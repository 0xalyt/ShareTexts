/**
 * Minimal Cloudflare runtime shim so the real Durable Object classes can be
 * driven in plain Node (workerd doesn't run on every machine). Implements only
 * what room.ts / registry.ts touch: the DurableObject base (this.ctx), key-value
 * storage with alarms, accepted WebSockets with tags, and WebSocketPair.
 */

export class FakeWebSocket {
  readyState = 1; // OPEN — accepted sockets are connected in the emulator
  sent: Array<string | ArrayBuffer> = [];
  peer: FakeWebSocket | null = null;
  onmessage: ((ev: { data: any }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  closedCode: number | null = null;
  closedReason: string | null = null;
  private attachment: unknown = null;

  serializeAttachment(value: unknown) { this.attachment = structuredClone(value); }
  deserializeAttachment(): any { return structuredClone(this.attachment); }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
    if (this.peer?.onmessage) this.peer.onmessage({ data });
  }
  close(code = 1000, reason = '') {
    this.readyState = 0;
    this.closedCode = code;
    this.closedReason = reason;
    // Closing one end of the pair tears down the connection — both ends are
    // dead, exactly like a real WebSocket (the runtime then drops the socket
    // from getWebSockets and eventually calls webSocketClose).
    if (this.peer && this.peer.readyState !== 0) {
      this.peer.readyState = 0;
      this.peer.closedCode = code;
      this.peer.closedReason = reason;
    }
    if (this.peer?.onclose) this.peer.onclose({ code, reason });
  }
}

export class FakeWebSocketRequestResponsePair {
  constructor(public request: string, public response: string) {}
}

if (typeof (globalThis as any).WebSocketRequestResponsePair === 'undefined') {
  (globalThis as any).WebSocketRequestResponsePair = FakeWebSocketRequestResponsePair;
}

export class FakeWebSocketPair {
  client: FakeWebSocket;
  server: FakeWebSocket;
  constructor() {
    this.client = new FakeWebSocket();
    this.server = new FakeWebSocket();
    this.client.peer = this.server;
    this.server.peer = this.client;
  }
}

// The Worker runtime exposes WebSocketPair as a global — expose it to the
// bundled Durable Object code when running under plain Node.
if (typeof (globalThis as any).WebSocketPair === 'undefined') {
  (globalThis as any).WebSocketPair = FakeWebSocketPair;
}

export class FakeStorage {
  map = new Map<string, unknown>();
  alarm: number | null = null;
  get<T>(key: string): Promise<T | undefined>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  get<T>(keyOrKeys: string | string[]): Promise<T | undefined | Map<string, T>> {
    if (Array.isArray(keyOrKeys)) {
      if (keyOrKeys.length > 128) throw new Error('Maximum number of keys is 128');
      return Promise.resolve(new Map(keyOrKeys.filter((key) => this.map.has(key)).map((key) => [key, this.map.get(key) as T])));
    }
    return Promise.resolve(this.map.get(keyOrKeys) as T | undefined);
  }
  put(key: string, value: unknown): Promise<void> {
    this.map.set(key, value);
    return Promise.resolve();
  }
  delete(key: string | string[]): Promise<void> {
    const keys = Array.isArray(key) ? key : [key];
    if (keys.length > 128) throw new Error('Maximum number of keys is 128');
    for (const k of keys) this.map.delete(k);
    return Promise.resolve();
  }
  deleteAll(): Promise<void> {
    this.map.clear();
    return Promise.resolve();
  }
  list<T = unknown>(opts?: { prefix?: string; limit?: number; startAfter?: string }): Promise<Map<string, T>> {
    const prefix = opts?.prefix ?? '';
    // Real DO storage returns keys in sorted order — pagination depends on it.
    const rows = [...this.map.entries()]
      .filter(([k]) => k.startsWith(prefix) && (opts?.startAfter === undefined || k > opts.startAfter))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const limited = typeof opts?.limit === 'number' ? rows.slice(0, opts.limit) : rows;
    return Promise.resolve(new Map(limited as [string, T][]));
  }
  getAlarm(): Promise<number | null> {
    return Promise.resolve(this.alarm);
  }
  setAlarm(t: number): Promise<void> {
    this.alarm = t;
    return Promise.resolve();
  }
  deleteAlarm(): Promise<void> {
    this.alarm = null;
    return Promise.resolve();
  }
  // Real DO storage serializes transactions against each other. A promise
  // chain is the harness equivalent: without it, async callbacks interleave
  // and races that production serializes become impossible to test honestly.
  private transactionLock: Promise<void> = Promise.resolve();

  async transaction<T>(fn: (txn: FakeStorage) => Promise<T>): Promise<T> {
    const previous = this.transactionLock;
    let release!: () => void;
    this.transactionLock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn(this);
    } finally {
      release();
    }
  }
}

export class FakeCtx {
  storage = new FakeStorage();
  sockets: FakeWebSocket[] = [];
  autoResponse: { request: string; response: string } | null = null;
  waitUntilPromises: Promise<unknown>[] = [];
  private tags = new Map<FakeWebSocket, string[]>();

  waitUntil(promise: Promise<unknown>) {
    this.waitUntilPromises.push(Promise.resolve(promise));
  }

  async drainWaitUntil() {
    while (this.waitUntilPromises.length) {
      const pending = this.waitUntilPromises.splice(0);
      await Promise.all(pending);
    }
  }

  setWebSocketAutoResponse(pair: { request: string; response: string }) {
    this.autoResponse = pair;
  }

  acceptWebSocket(ws: FakeWebSocket, tags?: string[]) {
    this.sockets.push(ws);
    if (tags) this.tags.set(ws, tags);
  }
  getTags(ws: FakeWebSocket): string[] {
    return this.tags.get(ws) ?? [];
  }
  getWebSockets(tag?: string | string[]): FakeWebSocket[] {
    if (tag === undefined) return this.sockets;
    const list = Array.isArray(tag) ? tag : [tag];
    return this.sockets.filter((ws) => this.tags.get(ws)?.some((t) => list.includes(t)));
  }
}

/** Mirrors `cloudflare:workers`' DurableObject base class. */
export class DurableObject<Env = unknown> {
  ctx: FakeCtx;
  env: Env;
  constructor(ctx: FakeCtx, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
