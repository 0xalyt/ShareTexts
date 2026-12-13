/**
 * Loopback control client for the Quick Share companion.
 *
 * The browser cannot advertise Quick Share itself. The companion owns the LAN
 * radios; this client owns only localhost status, consent and received-file
 * access. First contact is always user-initiated unless the browser has
 * already granted loopback access, matching the Local Network Access model.
 */

const CONTROL_PORTS = [47653, 47654, 47655, 47656, 47657];
const ENABLED_KEY = 'sharetext.quickshareBridge.enabled.v1';
const CLIENT_HEADER = 'x-sharetexts-bridge-client';

type LoopbackRequestInit = RequestInit & { targetAddressSpace?: 'loopback' };

interface QuickShareFile {
  payloadId: string;
  name?: string;
  sanitizedName?: string;
  mimeType?: string;
  size?: number;
  bytesReceived?: number;
  totalBytes?: number;
  complete?: boolean;
}

interface QuickShareText {
  payloadId: string;
  textTitle?: string;
  textType?: string;
  text?: string;
  size?: number;
  bytesReceived?: number;
  complete?: boolean;
}

export interface QuickShareTransfer {
  sessionId: string;
  state: string;
  pinCode?: string;
  remoteDevice?: { deviceName?: string; deviceType?: number; visible?: boolean };
  files: QuickShareFile[];
  texts: QuickShareText[];
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
  requestedAt?: string;
  completedAt?: string;
  reason?: string;
  error?: string;
}

interface QuickShareSnapshot {
  ok: true;
  name: 'sharetexts-quickshare-bridge';
  apiVersion: number;
  deviceName?: string;
  visible: boolean;
  receiver: { host: string; port: number };
  pendingCount: number;
  pending: QuickShareTransfer[];
  recent: QuickShareTransfer[];
  eventSeq: number;
}

type QuickSharePermission = 'unknown' | 'unsupported' | 'prompt' | 'granted' | 'denied';
type QuickSharePhase = 'setup' | 'permission' | 'checking' | 'missing' | 'connected' | 'error';

interface QuickShareBridgeState {
  phase: QuickSharePhase;
  permission: QuickSharePermission;
  baseUrl: string | null;
  snapshot: QuickShareSnapshot | null;
  error: string | null;
  updatedAt: number;
}

const initialState: QuickShareBridgeState = {
  phase: 'setup',
  permission: 'unknown',
  baseUrl: null,
  snapshot: null,
  error: null,
  updatedAt: 0,
};

function storageGet(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function storageSet(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

function storageDelete(key: string) {
  try { window.localStorage.removeItem(key); } catch { /* private mode */ }
}

function pageIsLoopback() {
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

async function queryLoopbackPermissionStatus(): Promise<PermissionStatus | null> {
  if (!('permissions' in navigator) || typeof navigator.permissions?.query !== 'function') return null;
  try {
    return await navigator.permissions.query({ name: 'loopback-network' as PermissionName });
  } catch {
    return null;
  }
}

function targetAddressSpaceSupported() {
  try {
    const request = new Request('http://127.0.0.1/', { targetAddressSpace: 'loopback' } as LoopbackRequestInit);
    return (request as Request & { targetAddressSpace?: string }).targetAddressSpace === 'loopback';
  } catch {
    return false;
  }
}

async function queryLoopbackPermission(): Promise<QuickSharePermission> {
  if (pageIsLoopback()) return 'granted';
  if (!targetAddressSpaceSupported()) return 'unsupported';
  const status = await queryLoopbackPermissionStatus();
  return status ? status.state as QuickSharePermission : 'unknown';
}

function loopbackInit(init: LoopbackRequestInit = {}): RequestInit {
  return {
    mode: 'cors',
    cache: 'no-store',
    credentials: 'omit',
    targetAddressSpace: 'loopback',
    ...init,
  } as RequestInit;
}

async function fetchWithTimeout(url: string, init: LoopbackRequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, loopbackInit({ ...init, signal: controller.signal }));
  } finally {
    window.clearTimeout(timer);
  }
}

function validSnapshot(value: unknown): value is QuickShareSnapshot {
  const snapshot = value as QuickShareSnapshot;
  return !!snapshot && snapshot.ok === true && snapshot.name === 'sharetexts-quickshare-bridge' && typeof snapshot.apiVersion === 'number';
}

async function readControlSnapshot(baseUrl: string, timeoutMs: number): Promise<QuickShareSnapshot | null> {
  const [statusResponse, transfersResponse] = await Promise.all([
    fetchWithTimeout(`${baseUrl}/v1/status`, {}, timeoutMs),
    fetchWithTimeout(`${baseUrl}/v1/transfers`, {}, timeoutMs),
  ]);
  if (!statusResponse.ok || !transfersResponse.ok) return null;
  const body = await statusResponse.json();
  if (!validSnapshot(body)) return null;
  const transfers = await transfersResponse.json() as { pending?: unknown; recent?: unknown };
  if (!Array.isArray(transfers.pending) || !Array.isArray(transfers.recent)) return null;
  return { ...body, pending: transfers.pending as QuickShareTransfer[], recent: transfers.recent as QuickShareTransfer[] };
}

class QuickShareBridgeClient {
  private state: QuickShareBridgeState = initialState;
  private listeners = new Set<() => void>();
  private initPromise: Promise<void> | null = null;
  private connectPromise: Promise<boolean> | null = null;
  private reconnectTimer: number | null = null;
  private permissionStatus: PermissionStatus | null = null;
  private loopToken = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  private setState(patch: Partial<QuickShareBridgeState>) {
    this.state = { ...this.state, ...patch, updatedAt: Date.now() };
    for (const listener of this.listeners) listener();
  }

  remembered() {
    return storageGet(ENABLED_KEY) === '1';
  }

  private watchPermission(status: PermissionStatus | null) {
    if (!status || this.permissionStatus === status) return;
    this.permissionStatus = status;
    status.addEventListener('change', () => {
      const permission = status.state as QuickSharePermission;
      if (permission === 'denied') {
        this.clearReconnect();
        this.loopToken += 1;
        this.setState({ permission, phase: 'setup', baseUrl: null, snapshot: null, error: null });
        return;
      }
      this.setState({ permission });
      if (permission === 'prompt' && this.state.phase !== 'connected') this.setState({ phase: 'permission' });
      if (permission === 'granted' && this.remembered() && this.state.phase !== 'connected') void this.connect(false);
    });
  }

  async init() {
    this.initPromise ??= (async () => {
      const status = pageIsLoopback() ? null : await queryLoopbackPermissionStatus();
      this.watchPermission(status);
      const permission = await queryLoopbackPermission();
      if (permission === 'denied') this.setState({ permission, phase: 'setup' });
      else if (permission === 'prompt') this.setState({ permission, phase: 'permission' });
      else this.setState({ permission });
      if (this.remembered() && (permission === 'granted' || permission === 'unknown')) {
        await this.connect(false);
      }
    })();
    return this.initPromise;
  }

  private async probe(timeoutMs: number) {
    const attempts = CONTROL_PORTS.map(async (port) => {
      const baseUrl = `http://127.0.0.1:${port}`;
      try {
        const snapshot = await readControlSnapshot(baseUrl, timeoutMs);
        return snapshot ? { baseUrl, snapshot } : null;
      } catch {
        return null;
      }
    });
    const settled = await Promise.all(attempts);
    return settled.find(Boolean) ?? null;
  }

  private scheduleReconnect() {
    if (!this.remembered() || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.remembered() && this.state.phase === 'missing') void this.connect(false);
    }, 3000);
  }

  private clearReconnect() {
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  async connect(interactive = true): Promise<boolean> {
    this.connectPromise ??= (async () => {
      const permissionBefore = await queryLoopbackPermission();
      if (interactive && permissionBefore !== 'denied' && permissionBefore !== 'unsupported') storageSet(ENABLED_KEY, '1');
      if (permissionBefore === 'unsupported') {
        this.setState({ phase: 'setup', permission: permissionBefore, baseUrl: null, snapshot: null, error: null });
        return false;
      }
      this.setState({ phase: 'checking', permission: permissionBefore, error: null });
      const timeoutMs = pageIsLoopback() ? 1200 : permissionBefore === 'prompt' ? 60000 : 15000;
      const found = await this.probe(timeoutMs);
      const permissionAfter = await queryLoopbackPermission();
      if (!found) {
        this.setState({
          phase: 'missing',
          permission: permissionAfter,
          baseUrl: null,
          snapshot: null,
          error: null,
        });
        if (permissionAfter !== 'denied') this.scheduleReconnect();
        return false;
      }
      this.clearReconnect();
      this.setState({
        phase: 'connected',
        permission: permissionAfter,
        baseUrl: found.baseUrl,
        snapshot: found.snapshot,
        error: null,
      });
      this.startEventLoop(found.baseUrl);
      return true;
    })().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  forget() {
    storageDelete(ENABLED_KEY);
    this.clearReconnect();
    this.loopToken += 1;
    this.setState({ phase: 'setup', baseUrl: null, snapshot: null, error: null });
  }

  private startEventLoop(baseUrl: string) {
    const token = ++this.loopToken;
    void (async () => {
      let failures = 0;
      while (token === this.loopToken) {
        try {
          const since = this.state.snapshot?.eventSeq ?? 0;
          const response = await fetchWithTimeout(`${baseUrl}/v1/events/wait?timeoutMs=25000&since=${since}`, {}, 28500);
          if (!response.ok) throw new Error(`control ${response.status}`);
          const body = await response.json() as { snapshot?: unknown };
          if (!validSnapshot(body.snapshot)) throw new Error('invalid companion snapshot');
          failures = 0;
          if (token !== this.loopToken) return;
          this.setState({ phase: 'connected', snapshot: body.snapshot, error: null });
        } catch {
          failures += 1;
          if (failures >= 2) {
            if (token !== this.loopToken) return;
            this.setState({ phase: 'missing', snapshot: null, baseUrl: null, error: 'companion-unreachable' });
            this.scheduleReconnect();
            return;
          }
          await new Promise(resolve => window.setTimeout(resolve, 700));
        }
      }
    })();
  }

  private async post(pathname: string, body: unknown) {
    const baseUrl = this.state.baseUrl;
    if (!baseUrl) throw new Error('companion is not connected');
    const response = await fetchWithTimeout(`${baseUrl}${pathname}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_HEADER]: 'browser',
      },
      body: JSON.stringify(body),
    }, 10000);
    if (!response.ok) throw new Error(`companion ${response.status}`);
    return response.json();
  }

  async decideConsent(sessionId: string, accepted: boolean) {
    await this.post('/v1/consent', { sessionId, accepted });
  }

  async setVisible(visible: boolean) {
    await this.post('/v1/visibility', { visible });
    const baseUrl = this.state.baseUrl;
    if (!baseUrl) return;
    try {
      const snapshot = await readControlSnapshot(baseUrl, 2500);
      if (snapshot) this.setState({ snapshot });
    } catch {
      // The mutation already completed; the event loop owns honest loss recovery.
    }
  }

  fileUrl(sessionId: string, payloadId: string) {
    return this.state.baseUrl ? `${this.state.baseUrl}/v1/files/${sessionId}/${encodeURIComponent(payloadId)}` : '#';
  }
}

export const quickShareBridge = new QuickShareBridgeClient();
