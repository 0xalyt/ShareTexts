import fs from 'node:fs';
import http from 'node:http';

const CLIENT_HEADER = 'x-sharetexts-bridge-client';
const CLIENT_VALUE = 'browser';
const MAX_BODY_BYTES = 8192;

function jsonResponse(res, status, body, corsHeaders = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...corsHeaders,
  });
  res.end(payload);
}

function contentDisposition(name) {
  const fallback = String(name || 'received-file').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(String(name || 'received-file'))}`;
}

async function readJson(req) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error('request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

export class QuickShareControlServer {
  constructor(runtime, {
    host = '127.0.0.1',
    port = 47653,
    allowedOrigins = ['https://sharetexts.online'],
    allowLocalhostOrigins = false,
  } = {}) {
    if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error('Quick Share control API must bind only to loopback');
    this.runtime = runtime;
    this.host = host;
    this.requestedPort = port;
    this.allowedOrigins = new Set(allowedOrigins);
    this.allowLocalhostOrigins = allowLocalhostOrigins;
    this.server = null;
    this.port = 0;
    this.sockets = new Set();
  }

  isAllowedOrigin(origin) {
    if (!origin) return false;
    if (this.allowedOrigins.has(origin)) return true;
    if (!this.allowLocalhostOrigins) return false;
    try {
      const url = new URL(origin);
      return (url.protocol === 'http:' || url.protocol === 'https:') && ['localhost', '127.0.0.1'].includes(url.hostname);
    } catch {
      return false;
    }
  }

  corsHeaders(req) {
    const origin = req.headers.origin;
    if (!this.isAllowedOrigin(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      vary: 'Origin',
    };
  }

  validHost(req) {
    const host = String(req.headers.host ?? '').toLowerCase();
    return host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}`;
  }

  async start() {
    if (this.server) throw new Error('control server is already started');
    const attempts = this.requestedPort === 0 ? 1 : 5;
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const candidatePort = this.requestedPort === 0 ? 0 : this.requestedPort + attempt;
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch((error) => {
          if (res.headersSent) {
            res.destroy();
            return;
          }
          jsonResponse(res, error.status || 500, { ok: false, error: error.status ? error.message : 'control server error' }, this.corsHeaders(req));
        });
      });
      server.on('connection', (socket) => {
        this.sockets.add(socket);
        socket.on('close', () => this.sockets.delete(socket));
      });
      try {
        await new Promise((resolve, reject) => {
          const onError = (error) => reject(error);
          server.once('error', onError);
          server.listen(candidatePort, this.host, () => {
            server.off('error', onError);
            resolve();
          });
        });
        this.server = server;
        this.port = server.address().port;
        return;
      } catch (error) {
        lastError = error;
        server.removeAllListeners();
        try { server.close(); } catch { /* never listened */ }
        if (error?.code !== 'EADDRINUSE' || attempt + 1 === attempts) throw error;
      }
    }
    throw lastError;
  }

  async stop() {
    const server = this.server;
    this.server = null;
    this.port = 0;
    if (!server) return;
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  mutationAllowed(req) {
    return req.headers[CLIENT_HEADER] === CLIENT_VALUE
      && /^application\/json\b/i.test(String(req.headers['content-type'] ?? ''));
  }

  async handle(req, res) {
    if (!this.validHost(req)) {
      jsonResponse(res, 403, { ok: false, error: 'invalid host' });
      return;
    }
    const cors = this.corsHeaders(req);
    if (req.method === 'OPTIONS') {
      // The Private Network Access opt-in is echoed whenever the preflight asks
      // for it. Chrome's Local Network Access permission replaced PNA, but
      // enterprise policies and older builds still enforce the preflight — and
      // this API only ever binds loopback, so opting in costs nothing.
      const wantsPrivateNetwork = String(req.headers['access-control-request-private-network'] ?? '') === 'true';
      res.writeHead(204, {
        ...cors,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': `content-type, ${CLIENT_HEADER}`,
        ...(wantsPrivateNetwork ? { 'access-control-allow-private-network': 'true' } : {}),
        'access-control-max-age': '600',
        'cache-control': 'no-store',
      });
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/status') {
      const snapshot = this.runtime.snapshot();
      jsonResponse(res, 200, {
        ok: snapshot.ok,
        name: snapshot.name,
        apiVersion: snapshot.apiVersion,
        deviceName: snapshot.deviceName,
        visible: snapshot.visible,
        receiver: snapshot.receiver,
        pendingCount: snapshot.pendingCount,
        eventSeq: snapshot.eventSeq,
      }, cors);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/transfers') {
      const snapshot = this.runtime.snapshot();
      jsonResponse(res, 200, { ok: true, pending: snapshot.pending, recent: snapshot.recent }, cors);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/events') {
      this.handleEvents(req, res, cors);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/events/wait') {
      const requested = Number(url.searchParams.get('timeoutMs') ?? '25000');
      const timeoutMs = Math.min(30000, Math.max(100, Number.isFinite(requested) ? requested : 25000));
      const sinceValue = Number(url.searchParams.get('since') ?? this.runtime.snapshot().eventSeq);
      const since = Number.isFinite(sinceValue) ? Math.max(0, Math.floor(sinceValue)) : this.runtime.snapshot().eventSeq;
      const event = this.runtime.eventAfter(since) ?? await new Promise((resolve) => {
        const timer = setTimeout(() => finish(null), timeoutMs);
        const finish = (value) => {
          clearTimeout(timer);
          this.runtime.off('event', listener);
          resolve(value);
        };
        const listener = (next) => {
          if (next?.seq > since) finish(next);
        };
        this.runtime.on('event', listener);
        req.on('close', () => finish(null));
      });
      jsonResponse(res, 200, { ok: true, event, snapshot: this.runtime.snapshot() }, cors);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/consent') {
      if (!this.mutationAllowed(req)) {
        jsonResponse(res, 403, { ok: false, error: 'browser confirmation required' }, cors);
        return;
      }
      const body = await readJson(req);
      if (typeof body.sessionId !== 'string' || typeof body.accepted !== 'boolean') {
        jsonResponse(res, 400, { ok: false, error: 'sessionId and boolean accepted are required' }, cors);
        return;
      }
      if (!this.runtime.decideConsent(body.sessionId, body.accepted)) {
        jsonResponse(res, 404, { ok: false, error: 'transfer is not waiting for consent' }, cors);
        return;
      }
      jsonResponse(res, 200, { ok: true }, cors);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/visibility') {
      if (!this.mutationAllowed(req)) {
        jsonResponse(res, 403, { ok: false, error: 'browser confirmation required' }, cors);
        return;
      }
      const body = await readJson(req);
      if (typeof body.visible !== 'boolean') {
        jsonResponse(res, 400, { ok: false, error: 'boolean visible is required' }, cors);
        return;
      }
      await this.runtime.setVisible(body.visible);
      jsonResponse(res, 200, { ok: true, visible: this.runtime.visible }, cors);
      return;
    }
    const fileMatch = req.method === 'GET' ? url.pathname.match(/^\/v1\/files\/([a-f0-9-]{36})\/([^/]+)$/) : null;
    if (fileMatch) {
      await this.handleFile(fileMatch[1], decodeURIComponent(fileMatch[2]), res, cors);
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'not found' }, cors);
  }

  handleEvents(req, res, cors) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...cors,
    });
    const write = (eventName, data) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data).replace(/\n/g, '\\n')}\n\n`);
    };
    write('state', this.runtime.snapshot());
    const listener = (event) => write('bridge', event);
    this.runtime.on('event', listener);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);
    heartbeat.unref?.();
    req.on('close', () => {
      clearInterval(heartbeat);
      this.runtime.off('event', listener);
    });
  }

  async handleFile(sessionId, payloadId, res, cors) {
    if (!/^-?\d{1,20}$/.test(payloadId)) {
      jsonResponse(res, 404, { ok: false, error: 'file not found' }, cors);
      return;
    }
    const file = this.runtime.completedFile(sessionId, payloadId);
    if (!file) {
      jsonResponse(res, 404, { ok: false, error: 'file not found' }, cors);
      return;
    }
    let stat;
    try {
      stat = await fs.promises.stat(file.path);
    } catch {
      jsonResponse(res, 404, { ok: false, error: 'file not found' }, cors);
      return;
    }
    res.writeHead(200, {
      'content-type': file.mimeType || 'application/octet-stream',
      'content-length': stat.size,
      'content-disposition': contentDisposition(file.name),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...cors,
    });
    fs.createReadStream(file.path).on('error', () => res.destroy()).pipe(res);
  }
}
