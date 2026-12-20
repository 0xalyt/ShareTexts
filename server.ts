import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import * as OTPAuth from 'otpauth';
import crypto from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import helmet, { type HelmetOptions } from 'helmet';
import compression from 'compression';
import { lookup } from 'node:dns/promises';
import { redactLogArgs } from './src/lib/logRedaction';

const app = express();

// Production builds have zero inline scripts (Vite emits module scripts only),
// so the shipped CSP is strict — no unsafe-inline/unsafe-eval. The dev server
// (Vite middleware) needs them for HMR, so they're dev-only.
const isProd = process.env.NODE_ENV === 'production';
// The Quick Share companion is a user-consented loopback service. CSP must
// name that scheme/host explicitly: `https:` does not cover http://127.0.0.1,
// and omitting it silently makes native receiving impossible in production.
const companionConnectSrc = [47653, 47654, 47655, 47656, 47657].map((port) => `http://127.0.0.1:${port}`);

// Hash-pin the inline scripts we actually ship, computed from the built HTML
// at boot. A hand-maintained pin drifts the first time its script changes —
// and a stale pin blocks the theme bootstrap on EVERY load (two different
// dead pins had shipped: vercel.json held one, this file another). Reading
// the served files means the CSP can never disagree with the HTML.
function inlineScriptPins(): string[] {
  const pins: string[] = [];
  const seen = new Set<string>();
  for (const rel of ['index.html', 'guides/index.html']) {
    let html: string;
    try {
      html = readFileSync(path.join(__dirname, rel), 'utf8');
    } catch {
      continue; // absent in this layout — nothing to pin for it
    }
    // JSON-LD never executes; module scripts are already covered by 'self';
    // external scripts (src=) are covered by 'self' too and must be skipped —
    // their empty body would otherwise pin a hash of "nothing".
    const re = /<script(?![^>]*\bsrc=)(?![^>]*type="module")(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      // The HTML parser normalizes CRLF/CR to LF before the script text ever
      // reaches the JS engine, so the browser hashes the NORMALIZED body —
      // hashing raw CRLF bytes pins a hash no browser will ever produce
      // (that mismatch is what blocked the theme bootstrap on live).
      const body = m[1].replace(/\r\n?/g, '\n');
      const pin = `'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`;
      if (!seen.has(pin)) { seen.add(pin); pins.push(pin); }
    }
  }
  return pins;
}

// Text compresses 4–6×: the entry bundle leaves at ~170 KB instead of 746 KB,
// which is the difference between a usable page and a stalled one on a slow
// link. This runs before every router so HTML, JSON, JS, CSS and SVG all
// benefit; the content-type filter skips images and film, which are already
// compressed.
app.use(compression());

const securityOptions = {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // The hash whitelists ONLY hashable inline scripts (sha256 of each
      // exact body): (1) the index.html pre-paint script — theme bootstrap +
      // slow-boot escalation; it must run before first paint or dark users
      // get a white flash on every reload; (2) the static guides' year stamp.
      // JSON-LD blocks never execute, so they need no hash. Hash-pinning
      // keeps the CSP strict; 'unsafe-inline' would defeat the whole policy.
      // If either inline script changes, re-pin its hash (scripts/verify-seo.mjs
      // catches a mismatch as a console error).
      scriptSrc: isProd
        ? [
            "'self'",
            // index.html boot script (theme class + meta before first paint)
            // and the static guides' year stamp — hashed from the shipped HTML
            // above, never by hand.
            ...inlineScriptPins(),
          ]
        : ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
      // Fonts are self-hosted (public/fonts/inter-*.woff2, @font-face in
      // src/index.css), so the Google Fonts origins are gone from both
      // directives — no third-party request on the text-critical path.
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'", "data:"],
      // Received images/videos render from blob: object URLs.
      imgSrc: ["'self'", "data:", "blob:"],
      mediaSrc: ["'self'", "blob:"],
      workerSrc: ["'self'"],
      // NOTE: `stun:` schemes are not valid connect-src sources; WebRTC is not
      // subject to connect-src anyway, so they were removed.
      // `https:` is required so the Cloudflare transport can POST to the
      // Worker's /lookup endpoint from a browser served by this server; the
      // dev-only localhost entries cover `wrangler dev` on a local port.
      // Fonts are self-hosted, so their origins are not here either: the
      // only third party left is the signaling Worker (https/wss).
      connectSrc: [
        "'self'",
        "blob:",
        "ws:",
        "wss:",
        "https:",
        ...companionConnectSrc,
        ...(isProd ? (process.env.VITE_CI_LOCAL_WORKER === '1' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(process.env.VITE_SIGNALING_URL || '') ? [process.env.VITE_SIGNALING_URL!] : []) : ["ws://localhost:*"]),
      ],
      frameAncestors: ["'none'"],
    }
  },
  // Helmet's default X-Frame-Options is SAMEORIGIN, which contradicts the
  // CSP above: the policy says no framing at all, the header said "same
  // origin is fine". One of them was lying to every browser old enough to
  // read the header instead of the policy.
  xFrameOptions: { action: 'deny' },
  crossOriginEmbedderPolicy: false
} satisfies HelmetOptions;

const publicSecurityHeaders = helmet(securityOptions);
const loopbackSecurityHeaders = helmet({
  ...securityOptions,
  contentSecurityPolicy: {
    directives: {
      ...securityOptions.contentSecurityPolicy.directives,
      // Safari upgrades even localhost assets to HTTPS. Local HTTP has no
      // TLS listener; keep every other directive, including script hashes.
      upgradeInsecureRequests: null,
    },
  },
});
app.use((req, res, next) => {
  const peer = req.socket.remoteAddress;
  const localPeer = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname);
  const directLocalHTTP = localPeer && localHost && !req.secure && !req.headers['x-forwarded-proto'];
  return (directLocalHTTP ? loopbackSecurityHeaders : publicSecurityHeaders)(req, res, next);
});

// Never serve build metadata. `dist/server.cjs.map` contains the ENTIRE server
// source (esbuild writes it beside the bundle), and express.static would hand
// it to anyone who requests it — source maps are a debugging aid, not a
// published artifact. The build also deletes it; this guard covers a stale
// dist that was built before that change.
app.use((req, res, next) => {
  if (/\.map$/i.test(req.path)) return res.status(404).type('text/plain').send('Not found');
  next();
});

// HTTPS everywhere in production. The platform terminates TLS, so the only
// signal is the proxy's X-Forwarded-Proto; without this an http:// request was
// served the whole app in cleartext, making the HSTS and CSP headers moot.
// /health stays reachable so a plain-HTTP probe is not bounced mid-handshake.
app.use((req, res, next) => {
  if (!isProd || req.path === '/health') return next();
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto !== 'http') return next(); // undefined = direct TLS, or no proxy
  const host = req.headers.host;
  if (!host) return next();
  return res.redirect(
    req.method === 'GET' || req.method === 'HEAD' ? 301 : 308,
    `https://${host}${req.originalUrl}`,
  );
});

// --- Health + origin policy -------------------------------------------------

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'sharetext-signaling' });
});

// Anonymous aggregate counters. `metrics` is in-memory and resets on
// restart; `roomsConfirmedCreatedTotal` is persisted to its own JSON file so
// confirmed room creations survive restarts without converting legacy paired
// totals from `.rooms-total.json`.
const metrics: Record<string, number> = {};
const ROOMS_CONFIRMED_TOTAL_FILE = path.join(process.cwd(), '.rooms-confirmed-total.json');
let roomsConfirmedCreatedTotal = 0;
try {
  roomsConfirmedCreatedTotal = JSON.parse(readFileSync(ROOMS_CONFIRMED_TOTAL_FILE, 'utf8')).count || 0;
} catch { /* first run — starts at 0 and grows from here */ }
function count(name: string, delta = 1) {
  metrics[name] = (metrics[name] ?? 0) + delta;
  if (name === 'rooms.confirmed_created') {
    roomsConfirmedCreatedTotal += delta;
    try { writeFileSync(ROOMS_CONFIRMED_TOTAL_FILE, JSON.stringify({ count: roomsConfirmedCreatedTotal })); } catch { /* read-only fs — counter stays in memory */ }
  }
}

function pctMetric(num: number, den: number): number | null {
  if (!den) return null;
  return Math.round((num / den) * 1000) / 10;
}

function summarizeInsights(totals: Record<string, number>) {
  const n = (k: string) => totals[k] ?? 0;
  const views = n('product.page_view');
  const bounce = n('insight.visit_bounce');
  const engagedBrowse = n('insight.visit_engaged_browse');
  const engagedAction = n('insight.visit_engaged_action');
  const visits = bounce + engagedBrowse + engagedAction;
  const taps = {
    send: n('insight.tap_send'),
    receive: n('insight.tap_receive'),
    nearby: n('insight.tap_nearby'),
    space: n('insight.tap_space'),
    hop: n('insight.tap_hop'),
    saved: n('insight.tap_saved'),
    settings: n('insight.tap_settings'),
    docs: n('insight.tap_docs'),
    privacy: n('insight.tap_privacy'),
    faq: n('insight.tap_faq'),
    rating: n('insight.tap_rating'),
    install: n('insight.tap_install'),
    hero_film: n('insight.tap_hero_film'),
    qr_copy: n('insight.tap_qr_copy'),
  };
  const coreClicks = taps.send + taps.receive + taps.nearby + taps.space + taps.hop;
  const roomsCreated = n('rooms.created');
  const joinsSucceeded = n('joins.succeeded');
  const codeShown = n('product.code_shown');
  const connected = n('product.connected');
  const firstItemReceived = n('product.first_item_received');
  const transferCompleted = n('product.transfer_completed');
  const pairedSessions = joinsSucceeded || Math.floor(connected / 2) || connected;
  return {
    views,
    visits: {
      total: visits,
      bounce,
      engaged_browse: engagedBrowse,
      engaged_action: engagedAction,
      bounce_rate_pct: pctMetric(bounce, visits),
      action_rate_pct: pctMetric(engagedAction, visits),
    },
    ctr_pct: {
      send: pctMetric(taps.send, views),
      receive: pctMetric(taps.receive, views),
      nearby: pctMetric(taps.nearby, views),
      space: pctMetric(taps.space, views),
      hop: pctMetric(taps.hop, views),
      docs: pctMetric(taps.docs, views),
      install: pctMetric(taps.install, views),
      core_actions: pctMetric(coreClicks, views),
    },
    taps,
    heatmap_zones: {
      hero: n('insight.zone_hero'),
      upper: n('insight.zone_upper'),
      lower: n('insight.zone_lower'),
      footer: n('insight.zone_footer'),
    },
    scroll_depth: {
      p25: n('insight.scroll_25'),
      p50: n('insight.scroll_50'),
      p75: n('insight.scroll_75'),
      p100: n('insight.scroll_100'),
    },
    funnel: {
      rooms_created: roomsCreated,
      joins_succeeded: joinsSucceeded,
      code_shown: codeShown,
      connected,
      first_item_received: firstItemReceived,
      transfer_completed: transferCompleted,
      transfer_failed: n('product.transfer_failed'),
      drop_send_waiting: n('insight.drop_send_waiting'),
      drop_receive_code: n('insight.drop_receive_code'),
      drop_connected_idle: n('insight.drop_connected_idle'),
      connect_rate_pct: roomsCreated ? pctMetric(Math.min(joinsSucceeded, roomsCreated), roomsCreated) : pctMetric(Math.min(connected, codeShown), codeShown),
      transfer_rate_pct: pctMetric(Math.min(firstItemReceived, pairedSessions), pairedSessions),
    },
    friction: {
      dead_tap: n('insight.friction_dead_tap'),
      rage_tap: n('insight.friction_rage_tap'),
      code_error: n('insight.friction_code_error'),
      quick_back: n('insight.friction_quick_back'),
    },
    viewport: {
      mobile: n('insight.vp_mobile'),
      desktop: n('insight.vp_desktop'),
    },
  };
}

// Counters, not a public page. The only caller is an operator or a monitor
// with the token; on a local box, loopback is enough. Everything else gets a
// 404 rather than a 403, so the route does not advertise itself.
app.get('/metrics', (req, res) => {
  const remote = req.socket.remoteAddress || '';
  const loopback = remote === '::1' || remote.startsWith('127.') || remote === '::ffff:127.0.0.1';
  const token = process.env.METRICS_TOKEN;
  const sent = req.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
  const allowed = loopback || (!!token && sent.length === token.length && secretMatches(sent, token));
  if (!allowed) return res.status(404).type('text/plain').send('Not found');
  res.json({
    service: 'sharetext-signaling',
    generated_at: new Date().toISOString(),
    uptime_s: Math.round(process.uptime()),
    note: 'in-memory aggregate counters, reset on restart',
    totals: metrics,
    insights: summarizeInsights(metrics),
  });
});

// Live seated-device count for the landing-page social-proof widget. Only a
// single aggregate number is exposed — never room ids, codes, or IPs.
// CORS: the landing page may be served from a different origin (e.g. Vercel)
// than this signaling server, so this read-only aggregate is open to browsers
// while every signaling route stays behind the socket.io origin allowlist.
app.get('/stats', (_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const seated = new Set<string>();
  for (const room of rooms.values()) {
    for (const pid of room.activePeers) seated.add(pid);
  }
  res.json({
    service: 'sharetext-signaling',
    generated_at: new Date().toISOString(),
    users: seated.size,
    // Lifetime total of confirmed room creations, persisted across restarts.
    // No floor, no seed, and never converted from legacy paired-room totals.
    roomsCreated: Math.max(roomsConfirmedCreatedTotal, metrics['rooms.confirmed_created'] ?? 0),
    note: 'approximate live count of seated devices + total rooms ever created (lifetime, persisted)',
  });
});

// --- Agent push API --------------------------------------------------------
//
// Lets a script or AI agent push text (or a small file) straight into a room,
// addressed by the room's secret — the same credential the devices hold. This
// is how "tell the agent to send this text to my phone" works: the creator
// copies a curl command from the connect screen, runs it (or hands it to an
// agent), and the message lands in the room on every seated device.
//
//   JSON text:    POST /api/push   { roomId, text }
//   JSON file:    POST /api/push   { roomId, name, mimeType, dataBase64 }
//   Binary file:  POST /api/push?roomId=...  (Content-Type: application/octet-stream,
//                 X-File-Name / X-File-Mime headers, raw body)
//   Auth:         Authorization: Bearer <room secret>
//
// Files travel to the devices as base64 chunks (~45KB each) so they fit the
// 1MB WebSocket frame cap on both transports; the client reassembles.

const PUSH_TEXT_MAX = 256 * 1024;      // text cap
const PUSH_FILE_MAX = 8 * 1024 * 1024; // file cap (raw bytes)
const PUSH_CHUNK = 45 * 1024;          // raw bytes per base64 chunk

function secretMatches(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// Parse a push request body (JSON text/file OR raw binary) into a uniform
// { roomId, kind, text?, file? } shape. Never trusts the client's size claim.
function parsePushBody(req: express.Request): { roomId?: string; kind?: 'text' | 'file'; text?: string; file?: { name: string; mimeType: string; data: Buffer } } | null {
  const auth = req.headers.authorization || '';
  const secret = auth.startsWith('Bearer ') ? auth.slice(7) : '';

  const roomId =
    (typeof (req.body as any)?.roomId === 'string' && (req.body as any).roomId) ||
    (typeof req.query.roomId === 'string' && req.query.roomId) ||
    '';
  if (!/^[0-9a-f-]{36}$/i.test(roomId)) return null;

  const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();

  if (ct === 'application/json') {
    const body = req.body as any;
    if (typeof body?.text === 'string' && body.text.trim().length > 0) {
      const text = body.text.slice(0, PUSH_TEXT_MAX);
      return { roomId, kind: 'text', text, file: undefined };
    }
    if (typeof body?.name === 'string' && typeof body?.dataBase64 === 'string') {
      const data = Buffer.from(body.dataBase64, 'base64');
      if (data.length === 0 || data.length > PUSH_FILE_MAX) return null;
      return {
        roomId,
        kind: 'file',
        file: {
          name: body.name.slice(0, 200),
          mimeType: typeof body.mimeType === 'string' ? body.mimeType.slice(0, 100) : 'application/octet-stream',
          data,
        },
      };
    }
    return null;
  }

  if (ct === 'application/octet-stream' && Buffer.isBuffer(req.body) && req.body.length > 0) {
    if (req.body.length > PUSH_FILE_MAX) return null;
    const name = (req.headers['x-file-name'] as string) || 'file';
    const mimeType = (req.headers['x-file-mime'] as string) || 'application/octet-stream';
    return {
      roomId,
      kind: 'file',
      file: { name: name.slice(0, 200), mimeType: mimeType.slice(0, 100), data: req.body },
    };
  }

  return null;
}

function pushRateLimited(ip: string): boolean {
  return limited(ip, pushAttempts, 40, 60 * 1000);
}

function handlePush(req: express.Request, res: express.Response) {
  const ip = clientIpFrom(req);
  if (pushRateLimited(ip)) {
    return res.status(429).json({ error: 'Too many pushes. Try again shortly.' });
  }

  const parsed = parsePushBody(req);
  const auth = req.headers.authorization || '';
  const secret = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!parsed || !parsed.roomId) {
    return res.status(400).json({
      error: 'Bad request. Send { roomId, text } (or { roomId, name, dataBase64 } / binary body) with an Authorization: Bearer <secret> header.',
    });
  }

  const room = rooms.get(parsed.roomId);
  if (!room) {
    count('push.failed:not_found');
    return res.status(404).json({ error: 'Room not found — it may have expired.' });
  }
  if (!secret || !secretMatches(secret, room.secret)) {
    count('push.failed:unauthorized');
    return res.status(401).json({ error: 'Invalid secret. Copy the command from the connect screen.' });
  }

  const messageId = crypto.randomUUID();
  const timestamp = Date.now();
  room.lastActive = Date.now();

  if (parsed.kind === 'text') {
    io.to(room.id).emit('push_message', {
      id: messageId,
      kind: 'text',
      text: parsed.text!,
      timestamp,
    });
    count('push.text');
  } else {
    // Files travel as base64 chunks (~45KB raw each) so every frame stays
    // well under the 1MB socket frame cap; the client reassembles them.
    const file = parsed.file!;
    const chunkCount = Math.ceil(file.data.length / PUSH_CHUNK);
    const base = {
      id: messageId,
      kind: 'file',
      name: file.name,
      mimeType: file.mimeType,
      size: file.data.length,
      chunkCount,
      timestamp,
    };
    for (let i = 0; i < chunkCount; i++) {
      const slice = file.data.subarray(i * PUSH_CHUNK, (i + 1) * PUSH_CHUNK);
      io.to(room.id).emit('push_message', {
        ...base,
        chunkIndex: i,
        dataBase64: slice.toString('base64'),
      });
    }
    count('push.file');
  }

  res.json({ ok: true, messageId });
}

// Both body parsers in ONE route: whichever matches the content-type populates
// req.body and the other skips it (body-parser calls next() on type mismatch).
// Two separate mounts would let the first handler see an empty body for the
// octet-stream case and reject it before the raw parser ever ran.
// ---------------------------------------------------------------------------
// Product telemetry — anonymous, aggregate-only product events from the
// client. Same contract as the rest of the metrics pipeline: a single event
// name from a fixed whitelist, no payload, no identifiers. Rate limited so
// a script can't inflate counters. Answers: which connection method people
// use, where they fail, when activation (first completed transfer) happens.
// ---------------------------------------------------------------------------
const CLIENT_EVENTS: ReadonlySet<string> = new Set([
  'product.page_view',
  'product.code_shown',
  'product.connected',
  'product.first_item_received',
  'product.second_session',
  'product.first_interaction',
  'product.activation',
  'product.transfer_completed',
  'product.transfer_failed',
  'product.method_nearby',
  'product.method_code',
  'product.method_qr',
  'product.method_link',
  'product.qr_opened',
  'product.docs_opened',
  'product.diagnostics_opened',
  'product.space_created',
  'product.space_joined',
  'product.space_item_uploaded',
  'insight.tap_send',
  'insight.tap_receive',
  'insight.tap_nearby',
  'insight.tap_space',
  'insight.tap_hop',
  'insight.tap_saved',
  'insight.tap_settings',
  'insight.tap_docs',
  'insight.tap_privacy',
  'insight.tap_faq',
  'insight.tap_rating',
  'insight.tap_install',
  'insight.tap_hero_film',
  'insight.tap_qr_copy',
  'insight.zone_hero',
  'insight.zone_upper',
  'insight.zone_lower',
  'insight.zone_footer',
  'insight.scroll_25',
  'insight.scroll_50',
  'insight.scroll_75',
  'insight.scroll_100',
  'insight.visit_bounce',
  'insight.visit_engaged_browse',
  'insight.visit_engaged_action',
  'insight.drop_send_waiting',
  'insight.drop_receive_code',
  'insight.drop_connected_idle',
  'insight.friction_dead_tap',
  'insight.friction_rage_tap',
  'insight.friction_code_error',
  'insight.friction_quick_back',
  'insight.vp_mobile',
  'insight.vp_desktop',
]);
const EVENT_BATCH_MAX_KEYS = 32;
const EVENT_BATCH_MAX_COUNT = 50;

function parseClientEventBody(raw: string): Record<string, number> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { return null; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const countsObj = (parsed as { counts?: unknown }).counts;
    if (!countsObj || typeof countsObj !== 'object' || Array.isArray(countsObj)) return null;
    const entries = Object.entries(countsObj as Record<string, unknown>);
    if (!entries.length || entries.length > EVENT_BATCH_MAX_KEYS) return null;
    const out: Record<string, number> = {};
    for (const [name, value] of entries) {
      if (!name.startsWith('insight.') || !CLIENT_EVENTS.has(name)) return null;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > EVENT_BATCH_MAX_COUNT) return null;
      out[name] = value;
    }
    return out;
  }
  if (!CLIENT_EVENTS.has(trimmed)) return null;
  return { [trimmed]: 1 };
}

app.post('/api/event', express.text({ type: () => true, limit: '2kb' }), (req, res) => {
  // The comment above always said "rate limited"; the code never was, so one
  // script could inflate every counter the metrics endpoint reports. 120/min
  // per IP is far above any real client (the app sends a handful per session).
  if (limited(clientIpFrom(req), eventAttempts, 120, 60 * 1000)) {
    return res.status(429).json({ error: 'Too many events. Try again shortly.' });
  }
  const counts = parseClientEventBody(typeof req.body === 'string' ? req.body : '');
  if (!counts) return res.status(400).json({ error: 'Bad request' });
  for (const [name, delta] of Object.entries(counts)) count(name, delta);
  res.status(204).end();
});

app.post('/api/push', express.json({ limit: '12mb', type: 'application/json' }), express.raw({ limit: '12mb', type: 'application/octet-stream' }), handlePush);

// CORS allowlist. Production must NOT accept `*` — only the intended
// frontend origins. Defaults: localhost dev origins + the Vercel frontend.
// Add your own via ALLOWED_ORIGINS (comma-separated) — render.yaml sets this
// to the Render service URL so same-origin deployments work too.
const allowedOrigins = new Set<string>([
  'http://localhost:3010',
  'http://localhost:3311',
  'http://127.0.0.1:3010',
  'http://127.0.0.1:3311',
  'https://sharetexts.online',
  'https://www.sharetexts.online',
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
]);
// 3010, not 3000: every verification suite, the Lighthouse script and the
// README all point at 3010. A dev server that quietly picks a different port
// looks like an app that does not run at all.
const PORT = process.env.PORT || 3010;
// Same-origin deployments: the frontend served by THIS server (any port,
// localhost or 127.0.0.1) is always a legitimate signaling client. Without
// this, running dev on a nonstandard port (e.g. 3001) made the app's own
// websocket/POST handshakes fail CORS — GETs work, the room never opens.
allowedOrigins.add(`http://localhost:${PORT}`);
allowedOrigins.add(`http://127.0.0.1:${PORT}`);

// Rooms are deliberately long-lived so a session can be rejoined for hours.
// These mirror the worker's canonical values (worker/src/room.ts) exactly:
// the dev server exists to reproduce production behavior, and the two had
// silently diverged (12h/4h here vs 5h/5h in production). If the worker
// values change, these must change with them — the duplication is the cost
// documented in the architect review until the backends unify.
const ROOM_TTL = 5 * 60 * 60 * 1000;      // rooms idle-expire after 5 hours
const ROOM_EMPTY_TTL = 5 * 60 * 60 * 1000; // rejoinable while within the idle window
const RECONNECT_GRACE = 5 * 60 * 1000;    // must match connectionStateRecovery window

function log(...parts: unknown[]) {
  console.log('[ShareTexts]', ...redactLogArgs(parts));
}

const httpServer = createServer(app);
const io = new Server(httpServer, {

  // Only the configured frontend origins may open signaling sockets. No
  // cookies or credentials are used, but a misconfigured `*` would let any
  // website burn rate-limit buckets and probe codes.
  cors: {
    origin(origin, cb) {
      if (!origin) return cb(null, true); // non-browser clients (curl, agents)
      if (allowedOrigins.has(origin)) return cb(null, true);
      return cb(new Error('Origin not allowed'));
    }
  },
  // Cap inbound socket payloads (SDP offers and relayed messages are small).
  maxHttpBufferSize: 1e6,
  // Patient liveness probes: a phone locking its screen or a brief network
  // blip must not read as a dead socket. 25s ping / 40s timeout means the
  // server waits up to ~40s of silence before declaring a peer gone — and
  // the client-side reconnect usually lands well inside that window.
  pingInterval: 25000,
  pingTimeout: 40000,
  // Allow a briefly-disconnected device to come back to the same room
  // without losing membership (the reconnection grace period).
  connectionStateRecovery: {
    maxDisconnectionDuration: RECONNECT_GRACE
  }
});

/**
 * Who is calling?
 *
 * The LEFT-most X-Forwarded-For entry is attacker-controlled: anyone can send
 * `X-Forwarded-For: 1.2.3.4` and get a fresh set of rate-limit buckets on every
 * request. That was the previous behaviour on both the HTTP and socket paths,
 * which quietly turned every limiter in this file into a suggestion.
 *
 * The only trustworthy entry is the one our own edge appended, so the chain is
 * read from the right and hops we actually deploy are skipped.
 * TRUSTED_PROXY_HOPS=1 covers the normal one-proxy deployment (Vercel/Render);
 * set it to 0 to run with no proxy in front, where the socket address is the
 * real peer.
 */
const TRUSTED_PROXY_HOPS = Math.max(0, Number(process.env.TRUSTED_PROXY_HOPS ?? 1));
function ipFromHeader(header: string | string[] | undefined, fallback: string): string {
  const chain = (Array.isArray(header) ? header.join(',') : header || '')
    .split(',').map((v) => v.trim()).filter(Boolean);
  const index = chain.length - 1 - TRUSTED_PROXY_HOPS;
  if (index >= 0 && chain[index]) return chain[index];
  return fallback || 'unknown';
}
function clientIpFrom(req: express.Request): string {
  return ipFromHeader(req.headers['x-forwarded-for'], req.socket.remoteAddress || 'unknown');
}

// Behind a proxy (Render/Vercel) every socket's handshake.address is the
// proxy IP — without this, all visitors share one rate-limit bucket. Same
// right-to-left rule as the HTTP path, so the two limiters agree on identity.
function clientIp(socket: import('socket.io').Socket): string {
  return ipFromHeader(socket.handshake.headers['x-forwarded-for'], socket.handshake.address || 'unknown');
}

/** One member of a multi-device room. Identity is a room-scoped stable id
 *  minted client-side (survives refresh/rejoin) — never the display name, and
 *  never reused across rooms. `socketId` is the participant's CURRENT live
 *  socket; it changes on every reconnect while `id` stays fixed. */
interface ParticipantInfo {
  id: string;          // stable room-scoped participant id (client UUID)
  socketId: string;    // current live socket (mirror; participants is authoritative)
  name: string;        // sanitized display name (cosmetic only)
  platform: string;    // 'phone' | 'tablet' | 'desktop' (display hint)
  joinedAt: number;    // membership start — also the WebRTC initiator tiebreak
}

interface Room {
  id: string;
  secret: string;
  /** Room creation time — also the pairing-code anchor until refreshed. */
  createdAt: number;
  /** The TOTP anchor. Re-anchored on refresh_code so the creator always sees
   *  a fresh 90s code window on the connect screen; the previous code stays
   *  valid for one more window (±1 validation) so a typing joiner isn't cut off. */
  codeAnchor: number;
  lastActive: number;
  /** Socket-level seat mirror (socket ids). Derived from `participants` and
   *  kept in sync by seatParticipant/removeParticipant; legacy paths (signal
   *  membership, relay, presence seated-check, sweeps) read this. */
  activePeers: Set<string>;
  /** AUTHORITATIVE room membership: participant id → info. A room may hold
   *  any number of participants — there is deliberately NO product cap. */
  participants: Map<string, ParticipantInfo>;
  /** Monotonic roster version — bumped on every membership mutation so
   *  clients can reject stale/out-of-order roster deltas. */
  rosterSeq: number;
  /** Stay Connected: both devices asked to keep the room alive until one
   *  explicitly closes it. Exempts the room from every TTL sweep — it only
   *  dies when a seated device emits close_room. */
  stayConnected?: boolean;
}

/** Internal abuse guard on room size — a resource policy, NOT a product cap:
 *  the UI never shows or enforces a limit. 64 seats is far beyond any real
 *  sharing room while bounding per-room fan-out for hostile clients. */
const MAX_PARTICIPANTS = 64;

/** Live (socket still connected) participants, in join order. */
function liveParticipants(room: Room): ParticipantInfo[] {
  const out: ParticipantInfo[] = [];
  for (const p of room.participants.values()) {
    if (io.sockets.sockets.has(p.socketId)) out.push(p);
  }
  return out;
}

/** The wire shape of a roster entry — nothing sensitive (no sockets, no ids
 *  beyond the room-scoped participant id). */
function rosterList(room: Room) {
  return [...room.participants.values()]
    // Keep remembered identities server-side, not in live presence after
    // disconnect grace. A new member must not revive an absent device.
    .filter(p => room.activePeers.has(p.socketId))
    .sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(p => ({ id: p.id, name: p.name, platform: p.platform, joinedAt: p.joinedAt }));
}

function participantBySocket(room: Room, socketId: string): ParticipantInfo | null {
  for (const p of room.participants.values()) {
    if (p.socketId === socketId) return p;
  }
  return null;
}

/** Resolve a "to" field to a LIVE socket in this room. Accepts a participant
 *  id (the modern wire form) or a raw socket id (legacy clients that echoed
 *  the old peerId=socketId payloads) — both stay routable. */
function resolveRoomTarget(room: Room, to: unknown): string | null {
  if (typeof to !== 'string' || !to) return null;
  const p = room.participants.get(to);
  if (p && io.sockets.sockets.has(p.socketId)) return p.socketId;
  if (room.activePeers.has(to) && io.sockets.sockets.has(to)) return to;
  return null;
}

/** Seat (or re-seat) a participant. Returns 'reclaimed' when a KNOWN
 *  participant id takes its seat back (refresh/reconnect — the room must
 *  learn it is the same logical device), 'seated' for a genuinely new
 *  member, 'full' only at the internal abuse guard. */
function seatParticipant(
  room: Room,
  socketId: string,
  info: { id: string; name: string; platform: string }
): 'seated' | 'reclaimed' | 'full' {
  const existing = room.participants.get(info.id);
  if (!existing && liveParticipants(room).length >= MAX_PARTICIPANTS) return 'full';
  const byRoom = socketParticipants.get(socketId) ?? new Map<string, string>();
  byRoom.set(room.id, info.id);
  socketParticipants.set(socketId, byRoom);
  // Every successful seat/reclaim announces authoritative presence. A return
  // must outrank snapshots in which the other devices remember it offline.
  room.rosterSeq++;
  if (existing) {
    cancelGrace(existing.socketId);
    if (existing.socketId !== socketId) {
      room.activePeers.delete(existing.socketId);
      socketParticipants.delete(existing.socketId);
      socketRooms.delete(existing.socketId);
    }
    existing.socketId = socketId;
    existing.name = info.name;
    existing.platform = info.platform;
    room.activePeers.add(socketId);
    return 'reclaimed';
  }
  room.participants.set(info.id, {
    id: info.id,
    socketId,
    name: info.name,
    platform: info.platform,
    joinedAt: Date.now(),
  });
  room.activePeers.add(socketId);
  return 'seated';
}

/** Remove a participant from the roster (its socketId may be stale). */
function removeParticipant(room: Room, participantId: string): boolean {
  const p = room.participants.get(participantId);
  if (!p) return false;
  room.participants.delete(participantId);
  // Only free the socket mirror if this participant still owns the socket —
  // a reclaimed seat may have moved the socket to a newer participant record.
  const owner = participantBySocket(room, p.socketId);
  if (!owner) room.activePeers.delete(p.socketId);
  room.rosterSeq++;
  return true;
}

const rooms = new Map<string, Room>();
// Short-lived idempotency table for lost create_room ack retries: maps a
// client invitation's opaque roomId to the server-minted room it created,
// gated by sha256(clientSecret). Server-minted room IDs are never chosen by
// the client, so closed /s/<code> short links cannot be reclaimed.
const CREATE_RETRY_TTL_MS = 60 * 1000;
const createRetryRooms = new Map<string, { roomId: string; secretHash: string; at: number }>();

// --- Stay Connected durability ---------------------------------------------
// A Stay Connected promise must survive a server restart/redeploy. The
// registry stores { roomId: sha256(secret) } — NEVER the secret itself. On
// resume, a device proves ownership by presenting the full secret, which is
// hashed and compared; the id alone reveals nothing usable.
const STAY_FILE = path.join(process.cwd(), '.stay-rooms.json');
const STAY_REGISTRY_MAX_AGE = 30 * 24 * 60 * 60 * 1000; // promises die after 30 idle days
const stayRooms = new Map<string, string>(); // roomId -> sha256(secret)

function secretHash(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

function loadStayRooms(): void {
  try {
    const raw = JSON.parse(readFileSync(STAY_FILE, 'utf8')) as { savedAt?: number; rooms?: Record<string, string> };
    if (!raw || typeof raw !== 'object' || !raw.rooms) return;
    // Prune the whole registry if it went untouched past the max age — a
    // month-old promise is noise, and this keeps the file from growing forever.
    if (typeof raw.savedAt === 'number' && Date.now() - raw.savedAt > STAY_REGISTRY_MAX_AGE) return;
    for (const [id, hash] of Object.entries(raw.rooms)) {
      if (typeof id === 'string' && id.length <= 64 && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)) {
        stayRooms.set(id, hash);
      }
    }
  } catch { /* no file yet or unreadable — start empty */ }
}

function persistStayRooms(): void {
  try {
    writeFileSync(STAY_FILE, JSON.stringify({ savedAt: Date.now(), rooms: Object.fromEntries(stayRooms) }));
  } catch { /* best-effort durability; the in-memory set still works */ }
}

function rememberStayRoom(roomId: string, secret: string): void {
  stayRooms.set(roomId, secretHash(secret));
  persistStayRooms();
}

function forgetStayRoom(roomId: string): void {
  if (stayRooms.delete(roomId)) persistStayRooms();
}

loadStayRooms();

// --- Nearby device discovery ------------------------------------------------
// An optional, ephemeral presence pool for the landing page: devices that are
// merely OPEN on ShareTexts (not seated in a room) can appear to each other so
// the user can tap a device and start the EXISTING create→link-join flow.
//
// Scope & privacy rules:
//   · Presence is EPHEMERAL — entries expire after PRESENCE_TTL without a
//     keepalive announce, and every withdrawal/expiry is broadcast.
//   · The frontend never receives IPs or permanent identifiers. Each announce
//     gets a rotating opaque token (sha256(deviceId + server secret)) — the
//     deviceId itself stays on the server, so a long-lived id can't be tracked
//     across sessions from the wire.
//   · Discovery ≠ connection: nothing here opens a WebRTC session. Selecting
//     a device sends an INVITE; the receiving user must ACCEPT; only then is
//     the inviter given a fresh roomId+secret through the normal join_with_link
//     path, reusing every existing room/security/transfer mechanism.
//   · Only roomless sockets may announce. A seated device is invisible here.
const PRESENCE_TTL = 90_000;          // an entry dies after 90s without keepalive
const PRESENCE_SWEEP_MS = 30_000;     // sweep cadence (also broadcasts removals)
const PRESENCE_BROADCAST_MIN_MS = 800;// coalesce list broadcasts (no per-announce spam)
const PRESENCE_MAX_DEVICES = 24;      // pool cap — this is a pairing lobby, not a directory
const PRESENCE_NAME_MAX = 32;
const PRESENCE_INVITE_TTL_MS = 30_000;      // an unanswered invitation dies after 30s
const PRESENCE_INVITE_RATE_PER_MIN = 10;    // per inviter — pairing is rare by nature
const PRESENCE_NONCE_RE = /^[0-9a-f]{32}$/; // crypto-random hex, binds invitation to result
const PRESENCE_TAG_RE = /^[A-Za-z0-9_-]{43}$/;
const PRESENCE_KEY_RE = /^[A-Za-z0-9_-]{80,160}$/;
const PRESENCE_SIGNATURE_RE = /^[A-Za-z0-9_-]{80,100}$/;

// Rotating-token salt: a random per-process value. Tokens are thus only
// meaningful within one server lifetime — another ephemeral layer.
const presenceSalt = crypto.randomBytes(16).toString('hex');
interface PresenceTrustAnnouncement { salt: string; tag: string }
interface PresenceTrustInvite { key: string; challenge: string; peerTag?: string; proof?: string; automatic?: boolean }
interface PresenceTrustResult { key: string; proof?: string; untrusted?: boolean }
interface PresenceEntry { socketId: string; name: string; token: string; announcedAt: number; kind: string; browser: string; model: string; trust?: PresenceTrustAnnouncement }
interface PresenceInvitation { nonce: string; inviterToken: string; inviteeToken: string; createdAt: number; expiresAt: number; }
const presenceByDevice = new Map<string, PresenceEntry>();
const presenceBySocket = new Map<string, string>(); // socketId → deviceId
// Outstanding invitations, keyed by invitee token then inviter token. The
// socket.io development transport keeps presence in memory, so these live in
// the same process-local scope as the entries they correlate.
const presenceInvitations = new Map<string, PresenceInvitation>();
const presenceInviteRates = new Map<string, { count: number; windowStart: number }>();

function presenceInvitationKey(inviteeToken: string, inviterToken: string): string {
  return inviteeToken + ':' + inviterToken;
}

function presenceSocketForToken(token: string) {
  for (const entry of presenceByDevice.values()) {
    if (entry.token !== token) continue;
    const socket = io.sockets.sockets.get(entry.socketId);
    if (socket) return socket;
  }
  return null;
}

function dropPresenceInvitationsForToken(token: string): void {
  for (const [key, invite] of presenceInvitations) {
    if (invite.inviterToken !== token && invite.inviteeToken !== token) continue;
    presenceInvitations.delete(key);
    // A disappearing invitee is a definite negative answer for the inviter;
    // a disappearing inviter closes the request card on the invitee. The
    // server owns this closeout because an abrupt disconnect cannot decline
    // or cancel for itself. Answering and cancellation still win if they
    // consumed the record first — this loop only sees the survivor.
    if (invite.inviteeToken === token) {
      presenceSocketForToken(invite.inviterToken)?.emit('presence_invite_result', { accepted: false, nonce: invite.nonce });
    }
    if (invite.inviterToken === token) {
      presenceSocketForToken(invite.inviteeToken)?.emit('presence_invite_cancelled', { from: invite.inviterToken, to: invite.inviteeToken, nonce: invite.nonce });
    }
  }
}

function presenceToken(deviceId: string): string {
  return crypto.createHash('sha256').update(deviceId + presenceSalt).digest('hex').slice(0, 32);
}

function sanitizePresenceName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  const clean = s
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
    .replace(/[<>]/g, '')            // angle brackets: names must never read as markup
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, PRESENCE_NAME_MAX);
  return clean || 'Unnamed device';
}

/** Display-hint validation: device kind + browser label ride the announce
 *  payload purely for the detection overlay. Everything else is stripped. */
const PRESENCE_KINDS = new Set(['phone', 'tablet', 'laptop', 'desktop', 'tv', 'projector']);
const PRESENCE_BROWSER_MAX = 20;
const PRESENCE_MODEL_MAX = 40;
function sanitizePresenceKind(raw: unknown): string {
  return typeof raw === 'string' && PRESENCE_KINDS.has(raw) ? raw : 'desktop';
}
function sanitizePresenceBrowser(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  return s.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, PRESENCE_BROWSER_MAX);
}
/** Model string (Android build UA) — sanitized/capped display hint. */
function sanitizePresenceModel(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  return s.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, PRESENCE_MODEL_MAX);
}

/** Presence trust metadata is opaque to the server, but forwarding only the
 *  exact validated shapes keeps malformed/oversized blobs out of browsers. */
function sanitizePresenceTrustAnnouncement(raw: unknown): PresenceTrustAnnouncement | undefined {
  const p = raw as PresenceTrustAnnouncement | null;
  if (!p || typeof p.salt !== 'string' || !PRESENCE_NONCE_RE.test(p.salt) ||
      typeof p.tag !== 'string' || !PRESENCE_TAG_RE.test(p.tag)) return undefined;
  return { salt: p.salt, tag: p.tag };
}
function sanitizePresenceTrustInvite(raw: unknown): PresenceTrustInvite | undefined {
  const p = raw as PresenceTrustInvite | null;
  if (!p || typeof p.key !== 'string' || !PRESENCE_KEY_RE.test(p.key) ||
      typeof p.challenge !== 'string' || !PRESENCE_NONCE_RE.test(p.challenge)) return undefined;
  if (p.peerTag !== undefined && (typeof p.peerTag !== 'string' || !PRESENCE_TAG_RE.test(p.peerTag))) return undefined;
  if (p.proof !== undefined && (typeof p.proof !== 'string' || !PRESENCE_SIGNATURE_RE.test(p.proof))) return undefined;
  if (p.automatic !== undefined && typeof p.automatic !== 'boolean') return undefined;
  return { key: p.key, challenge: p.challenge, ...(p.peerTag ? { peerTag: p.peerTag } : {}), ...(p.proof ? { proof: p.proof } : {}), ...(p.automatic !== undefined ? { automatic: p.automatic } : {}) };
}
function sanitizePresenceTrustResult(raw: unknown): PresenceTrustResult | undefined {
  const p = raw as PresenceTrustResult | null;
  if (!p || typeof p.key !== 'string' || !PRESENCE_KEY_RE.test(p.key)) return undefined;
  if (p.proof !== undefined && (typeof p.proof !== 'string' || !PRESENCE_SIGNATURE_RE.test(p.proof))) return undefined;
  if (p.untrusted !== undefined && typeof p.untrusted !== 'boolean') return undefined;
  return { key: p.key, ...(p.proof ? { proof: p.proof } : {}), ...(p.untrusted !== undefined ? { untrusted: p.untrusted } : {}) };
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Push the current device list to visible devices only. Hidden sockets stay
 *  connected for control frames, but reciprocal discovery means they neither
 *  appear nor receive the list. Coalesced: at most one broadcast per
 *  PRESENCE_BROADCAST_MIN_MS, always the latest state. */
let presenceBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
function broadcastPresenceList(): void {
  if (presenceBroadcastTimer) return;
  presenceBroadcastTimer = setTimeout(() => {
    presenceBroadcastTimer = null;
    const entries = [...presenceByDevice.values()]
      // Never advertise a device whose socket is gone: every entry here is a
      // thing somebody can tap, and a dead row is a tap that does nothing.
      .filter(e => io.sockets.sockets.has(e.socketId))
      .sort((a, b) => a.announcedAt - b.announcedAt);
    const devices = entries
      .map(e => ({ id: e.token, name: e.name, kind: e.kind, browser: e.browser, model: e.model, ...(e.trust ? { trust: e.trust } : {}) }));
    for (const entry of entries) {
      io.sockets.sockets.get(entry.socketId)?.emit('presence_list', { devices });
    }
  }, PRESENCE_BROADCAST_MIN_MS);
}

function withdrawPresence(socketId: string): void {
  const deviceId = presenceBySocket.get(socketId);
  if (!deviceId) return;
  const entry = presenceByDevice.get(deviceId);
  presenceBySocket.delete(socketId);
  if (entry && entry.socketId === socketId) {
    presenceByDevice.delete(deviceId);
    dropPresenceInvitationsForToken(entry.token);
    broadcastPresenceList();
  }
}

// Nearby-discovery sweep: expire stale announcements (device closed the tab /
// network blip) and broadcast removals on the coalesced cadence.
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [deviceId, entry] of presenceByDevice.entries()) {
    if (now - entry.announcedAt > PRESENCE_TTL || !io.sockets.sockets.has(entry.socketId)) {
      presenceByDevice.delete(deviceId);
      dropPresenceInvitationsForToken(entry.token);
      if (presenceBySocket.get(entry.socketId) === deviceId) presenceBySocket.delete(entry.socketId);
      changed = true;
    }
  }
  for (const [key, invite] of presenceInvitations) {
    if (invite.expiresAt <= now) presenceInvitations.delete(key);
  }
  for (const [token, rate] of presenceInviteRates) {
    if (now - rate.windowStart >= 60_000) presenceInviteRates.delete(token);
  }
  if (changed) broadcastPresenceList();
}, PRESENCE_SWEEP_MS);



// Track which rooms a just-disconnected socket belonged to so that when it
// reconnects via connectionStateRecovery we can notify the other peer.
const socketRooms = new Map<string, Set<string>>();

// Per-socket participant identity: socketId → (roomId → stable participant
// id). Join/resume handlers fill it; the connectionStateRecovery handler
// below reads it to give a returning socket its OLD participant seat back.
// Cleaned up when the recovery window closes (confirmed eviction or recovery).
const socketParticipants = new Map<string, Map<string, string>>();

// Disconnect grace: a device that briefly closes its tab (or blips off the
// network) must NOT tear the room down for the other device. We hold its
// seat and stay quiet for this window; only if it truly does not come back
// do we free the seat and tell the peer. Recovery/rejoin cancels the timer.
const DISCONNECT_GRACE_MS = 60_000;
const pendingGrace = new Map<string, ReturnType<typeof setTimeout>>();

function cancelGrace(socketId: string) {
  const t = pendingGrace.get(socketId);
  if (t) {
    clearTimeout(t);
    pendingGrace.delete(socketId);
  }
}

/**
 * Free any seat this socket still holds in rooms other than `keepRoomId`.
 * Covers the "reconnect with a code" flow: the returning device often comes
 * back on a FRESH socket (its old one was reaped), so `resume_room` alone
 * can't clean up. Without this sweep, the room's old seat blocks the rejoin
 * with "This session already has two devices" forever.
 */
function releaseStaleSeats(socketId: string, keepRoomId?: string) {
  for (const [rid, room] of rooms.entries()) {
    if (rid === keepRoomId) continue;
    if (!room.activePeers.has(socketId)) continue;
    room.activePeers.delete(socketId);
    // Free the roster seat too, and tell the survivors WHICH participant left
    // (participant id — stable across the room's life).
    const gone = participantBySocket(room, socketId);
    if (gone) removeParticipant(room, gone.id);
    io.to(rid).emit('peer_disconnected', { peerId: gone?.id || socketId, remaining: liveParticipants(room).length });
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, room] of rooms.entries()) {
    // Stay Connected rooms are exempt from idle/empty expiry — they live
    // until a device explicitly disconnects. (TTLs guard against abandoned
    // rooms piling up; an explicit user promise overrides that guard.)
    if (room.stayConnected) continue;
    if (now - room.lastActive > ROOM_TTL) {
      rooms.delete(id);
      io.to(id).emit('room_closed', { reason: 'idle_timeout' });
    } else if (room.activePeers.size === 0 && now - room.lastActive > ROOM_EMPTY_TTL) {
      rooms.delete(id);
    }
  }
}, 60000);

// --- Abuse protection ------------------------------------------------------

const createAttempts = new Map<string, { count: number, resetAt: number }>();
const codeAttempts = new Map<string, { count: number, resetAt: number }>();
const pushAttempts = new Map<string, { count: number, resetAt: number }>();
const eventAttempts = new Map<string, { count: number, resetAt: number }>();

function limited(ip: string, map: Map<string, { count: number, resetAt: number }>, max: number, windowMs: number): boolean {
  const now = Date.now();
  // Unbounded growth is a memory DoS of its own: one entry per address, kept
  // forever, and NAT means a busy day can be hundreds of thousands of them.
  // A cheap sweep once the map is big enough to matter keeps it bounded
  // without a timer running per bucket.
  if (map.size > 5000) {
    for (const [k, v] of map) if (now > v.resetAt) map.delete(k);
  }
  let entry = map.get(ip);
  if (entry && now > entry.resetAt) entry = undefined;
  if (!entry) {
    entry = { count: 1, resetAt: now + windowMs };
  } else {
    entry.count++;
  }
  map.set(ip, entry);
  return entry.count > max;
}

// --- Link previews (OG metadata for URLs shared in a room) ------------------
//
// The receiving browser cannot fetch a shared page's HTML itself: cross-origin
// reads are blocked by CORS, and most sites don't send permissive headers.
// This endpoint does the fetch server-side and returns ONLY the metadata a
// preview needs (og:title / og:image / og:description, with plain <title> as
// fallback) — never the page body.
//
// Safety model:
//   • http(s) only; hostnames resolve to public addresses (no localhost /
//     private ranges / link-local metadata endpoints — DNS-rebinding guard);
//   • response capped at 256 KB, content-type must be HTML, 6s timeout;
//   • no cookies/credentials forwarded; redirects re-validated;
//   • 30 requests/min per IP (shared limiter), plus a small URL cache.

const previewAttempts = new Map<string, { count: number, resetAt: number }>();
const previewCache = new Map<string, { data: PreviewData | null, expires: number }>();
const PREVIEW_CACHE_TTL = 10 * 60 * 1000;
// 1 MB read cap: some big sites (YouTube) put their og: tags ~700 KB deep,
// past the old 256 KB truncation. The parse still slices at </head> — the
// cap only bounds how much of a runaway page we'll download.
const PREVIEW_MAX_BYTES = 1024 * 1024;
const PREVIEW_TIMEOUT_MS = 6000;

interface PreviewData {
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

function previewRateLimited(ip: string): boolean {
  return limited(ip, previewAttempts, 30, 60 * 1000);
}

/** True when a hostname/IP must never be fetched from the server. */
/**
 * Is this ADDRESS one we must never fetch? Split out from the URL check so the
 * DNS path can reuse the exact same ranges: a hostname is only as public as
 * the addresses it resolves to.
 */
function isPrivateAddress(ip: string): boolean {
  const low = ip.toLowerCase();
  if (low.startsWith('::ffff:')) return isPrivateAddress(low.slice(7));
  if (low === '::1' || low === '::') return true;
  if (/^f[cd]/.test(low)) return true; // unique-local fc00::/7
  if (/^fe[89ab]/.test(low)) return true; // link-local fe80::/10
  const o = low.split('.').map(Number);
  if (o.length !== 4 || o.some((n) => Number.isNaN(n))) return false;
  if (o[0] === 10 || o[0] === 127 || o[0] === 0) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 169 && o[1] === 254) return true; // link-local incl. cloud metadata
  if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true; // carrier-grade NAT
  if (o[0] === 192 && o[1] === 0 && o[2] === 0) return true;
  if (o[0] === 198 && (o[1] === 18 || o[1] === 19)) return true; // benchmarking
  if (o[0] >= 224) return true; // multicast + reserved
  return false;
}

function isPrivateTarget(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.includes('[')) return isPrivateAddress(host.replace(/[[\]]/g, ''));
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return isPrivateAddress(host);
  return false;
}

/**
 * The half of SSRF protection that string checks cannot do.
 *
 * A hostname is not an address: `internal.example.com`, or any DNS-rebinding
 * domain, can resolve to 127.0.0.1 — and the literal check above waved those
 * through, because the string looked public. Every address the name resolves
 * to is checked, and ANY private answer rejects the fetch: a name that answers
 * both public and private is exactly what an attacker would arrange.
 *
 * The lookup/connect gap is narrowed, not closed. Node's fetch has no address
 * pinning hook, so a TTL-0 record can still flip between the two calls. What
 * remains is one request to a host the attacker already controls DNS for —
 * defence in depth, not the only line.
 */
async function resolvesToPrivate(hostname: string): Promise<boolean> {
  try {
    const addrs = await lookup(hostname, { all: true, verbatim: true });
    if (!addrs.length) return true;
    return addrs.some((a) => isPrivateAddress(a.address));
  } catch {
    return true; // unresolvable: nothing good to fetch
  }
}

function metaContent(html: string, names: string[]): string | null {
  for (const name of names) {
    // Property/name attribute, case-insensitive, both attribute orders.
    const re = new RegExp(
      `<meta[^>]*?(?:property|name)=["']${name}["'][^>]*?content=["']([^"']*)["']`, 'i');
    const re2 = new RegExp(
      `<meta[^>]*?content=["']([^"']*)["'][^>]*?(?:property|name)=["']${name}["']`, 'i');
    const m = html.match(re) || html.match(re2);
    if (m && m[1].trim()) return decodeEntities(m[1].trim());
  }
  return null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; } });
}

async function fetchPreview(target: string): Promise<PreviewData | null> {
  let url: URL;
  try { url = new URL(target); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (isPrivateTarget(url)) return null;

  // Follow up to 3 redirects, re-validating every hop against the private-
  // target blocklist (a public shortener must not bounce us at 169.254.x.x).
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (isPrivateTarget(current) || (await resolvesToPrivate(current.hostname))) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PREVIEW_TIMEOUT_MS);
    try {
      const res = await fetch(current.href, {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ShareTextsBot/1.0; +https://sharetexts.online)',
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': '*'
        }
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        try { current = new URL(loc, current); } catch { return null; }
        continue; // next hop, re-validated
      }
      if (!res.ok) return null;
      const type = res.headers.get('content-type') || '';
      if (!type.includes('text/html') && !type.includes('application/xhtml')) return null;
      const reader = res.body?.getReader();
      if (!reader) return null;
      // Read at most PREVIEW_MAX_BYTES — a huge page is truncated, not downloaded.
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < PREVIEW_MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value); total += value.byteLength;
      }
      try { await reader.cancel(); } catch { /* stream already closed */ }
      const html = new TextDecoder('utf-8', { fatal: false }).decode(
        concatChunks(chunks, total));
      const head = html.slice(0, html.indexOf('</head>') + 7 || html.length);
      const title = metaContent(head, ['og:title', 'twitter:title'])
        ?? (head.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)?.[1]?.trim() ?? null);
      const description = metaContent(head, ['og:description', 'twitter:description', 'description']);
      let image = metaContent(head, ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src']);
      if (image) { try { image = new URL(image, current).href; } catch { image = null; } }
      const siteName = metaContent(head, ['og:site_name']) ?? current.hostname.replace(/^www\./, '');
      const clean = (s: string | null) => (s ? s.replace(/\s+/g, ' ').slice(0, 300) : null);
      return { url: current.href, title: clean(title), description: clean(description), image, siteName: clean(siteName) };
    } catch {
      return null; // timeout, DNS failure, abort — no preview is honest
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

app.get('/api/preview', async (req, res) => {
  const ip = clientIpFrom(req);
  if (previewRateLimited(ip)) {
    return res.status(429).json({ error: 'Too many preview requests. Try again shortly.' });
  }
  const raw = req.query.url;
  if (typeof raw !== 'string' || raw.length > 2048) {
    return res.status(400).json({ error: 'Bad request. Pass ?url=https://…' });
  }
  let target: URL;
  try { target = new URL(raw); } catch {
    return res.status(400).json({ error: 'Invalid URL.' });
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return res.status(400).json({ error: 'Only http(s) URLs can be previewed.' });
  }

  const cacheKey = target.href;
  const cached = previewCache.get(cacheKey);
  if (cached && Date.now() < cached.expires) {
    return res.json(cached.data ?? { url: cacheKey, unavailable: true });
  }

  const data = await fetchPreview(target.href);
  previewCache.set(cacheKey, { data, expires: Date.now() + PREVIEW_CACHE_TTL });
  if (previewCache.size > 300) {
    // Trim oldest entries — the cache is a courtesy, not a store.
    const oldest = [...previewCache.entries()].sort((a, b) => a[1].expires - b[1].expires)[0];
    if (oldest) previewCache.delete(oldest[0]);
  }
  if (!data) {
    // Honest empty: the client falls back to the plain link card.
    return res.json({ url: cacheKey, unavailable: true });
  }
  res.json(data);
});

// --- Temporary Spaces (F14) — dev backend ----------------------------------

import { SpaceDev } from './src/lib/space/devSpaceBackend';

// Dev stand-in for the Worker's VAPID public key exposure: without real
// keys the client's subscribe() still succeeds locally (the browser accepts
// any applicationServerKey for a local subscription; no push is delivered).
// Production uses the Worker's /space-vapid with the real VAPID public key.
app.get('/space-vapid', (_req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY || 'BDevSpacePlaceholderKey_NotARealVapidKey0000000000000000000000000000000000000000' });
});

const spaceDev = new SpaceDev(io);
spaceDev.attachSocketNamespace();
spaceDev.start();
(function mountSpaces() {
  const j = express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    },
  });
  const jsonPaths = new Set([
    '/create', '/join', '/v2/join', '/v2/invite/rotate', '/v2/code/rotate', '/v2/members/remove',
    '/items/text', '/items/file/init',
    '/items/file/complete', '/items/file/abort',
    '/subscribe', '/unsubscribe', '/heartbeat', '/close',
  ]);
  const rawPaths = new Set(['/items/file/direct', '/items/file/part']);
  app.use('/space/:id', (req, res, next) => {
    // NOTE: inside a mounted middleware req.path is relative to the mount
    // ("/create" for "/space/<id>/create") — keep the leading slash here and
    // in the sets below; stripping it made every comparison fail silently.
    const tail = req.path;
    if (jsonPaths.has(tail)) return j(req, res, (err) => err ? next(err) : next());
    if (rawPaths.has(tail)) return next(); // body stays a stream for the backend
    next();
  });
  spaceDev.mount(app, j);
})();

// --- Socket handlers -------------------------------------------------------

/** Per-connection relay budgets, mirroring the Worker room model but making
 *  the byte cost explicit. They start only after a socket has joined a room;
 *  pairing attempts already have their own IP limits. 1200 binary frames per
 *  10s at the normal 128 KiB chunk size is ~15 MiB/s — comfortably above a
 *  realistic relay fallback — while 160 MiB catches padding with maximum-size
 *  frames. Text/control traffic is far smaller in real use; 8 MiB still lets
 *  legacy text-carried chunks proceed, only slowly. */
const SOCKET_FRAME_WINDOW_MS = 10_000;
const SOCKET_TEXT_FRAMES_MAX = 60;
const SOCKET_BINARY_FRAMES_MAX = 1200;
const SOCKET_TEXT_BYTES_MAX = 8 * 1024 * 1024;
const SOCKET_BINARY_BYTES_MAX = 160 * 1024 * 1024;
const SOCKET_VIOLATIONS_MAX = 3;

interface SocketAbuseBucket {
  windowStart: number;
  textFrames: number;
  binaryFrames: number;
  textBytes: number;
  binaryBytes: number;
  violations: number;
}

function frameByteCost(args: unknown[]): { binary: boolean; bytes: number } {
  let binary = false;
  let bytes = 0;
  // Walk iteratively rather than recursively: a hostile packet can be deeply
  // nested, but socket.io's own maxHttpBufferSize bounds the decoded input,
  // so exact accounting need not become unbounded recursion. Do not cap the
  // depth, property count, or string length here — every one of those caps
  // would let an attacker hide payload bytes behind the uncounted tail.
  const stack: unknown[] = [...args];
  const seenObjects = new Set<object>();
  while (stack.length) {
    const value = stack.pop();
    if (value == null) {
      bytes += 4; // null/undefined wire cost
      continue;
    }
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value);
      continue;
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      bytes += String(value).length;
      continue;
    }
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
      binary = true;
      bytes += value.byteLength;
      continue;
    }
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      binary = true;
      bytes += value.byteLength;
      continue;
    }
    if (typeof value !== 'object') continue;
    // Decoded socket.io packets are acyclic JSON/binary structures. The set
    // is only a guard against a custom client handing the runtime a cyclic
    // object; it is not a truncation mechanism for ordinary payloads.
    if (seenObjects.has(value)) continue;
    seenObjects.add(value);
    if (Array.isArray(value)) {
      bytes += 128 + value.length; // envelope plus one-byte positional overhead per slot
      for (const entry of value) stack.push(entry);
      continue;
    }
    // Object keys are payload bytes too: before they were counted, a very
    // long key could smuggle almost a whole max-size frame past the budget.
    bytes += 256;
    try {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        bytes += Buffer.byteLength(key);
        stack.push((value as Record<string, unknown>)[key]);
      }
    } catch {
      bytes += 1024;
    }
  }
  return { binary, bytes };
}

function allowJoinedSocketFrame(socket: import('socket.io').Socket, bucket: SocketAbuseBucket, args: unknown[]): boolean {
  const now = Date.now();
  if (now - bucket.windowStart >= SOCKET_FRAME_WINDOW_MS) {
    bucket.windowStart = now;
    bucket.textFrames = 0;
    bucket.binaryFrames = 0;
    bucket.textBytes = 0;
    bucket.binaryBytes = 0;
  }
  const cost = frameByteCost(args);
  if (cost.binary) {
    bucket.binaryFrames += 1;
    bucket.binaryBytes += cost.bytes;
  } else {
    bucket.textFrames += 1;
    bucket.textBytes += cost.bytes;
  }
  const exceeded = bucket.textFrames > SOCKET_TEXT_FRAMES_MAX
    || bucket.binaryFrames > SOCKET_BINARY_FRAMES_MAX
    || bucket.textBytes > SOCKET_TEXT_BYTES_MAX
    || bucket.binaryBytes > SOCKET_BINARY_BYTES_MAX;
  if (!exceeded) return true;

  bucket.violations += 1;
  if (bucket.violations >= SOCKET_VIOLATIONS_MAX) {
    log('socket terminated for repeated relay-budget violations', socket.id.slice(0, 8));
    try { socket.emit('error', { code: 'RELAY_BUDGET', message: 'This connection is sending too much data.' }); } catch { /* closing anyway */ }
    socket.disconnect(true);
    return false;
  }
  const ack = typeof args[args.length - 1] === 'function' ? args[args.length - 1] as (value: unknown) => void : null;
  ack?.({ success: false, error: 'This connection is sending too much data. Slow down and try again.' });
  return false;
}

io.on('connection', (socket) => {
  const ip = clientIp(socket);
  log('socket connected', socket.id.slice(0, 8), 'ip', ip, 'recovered', !!socket.recovered);

  // Per-connection participant bookkeeping: roomId → this device's stable
  // participant id in that room. Join handlers fill it; signal/relay read it
  // to attribute frames on the multi-device wire.
  const socketRoomsById = socketParticipants.get(socket.id) ?? new Map<string, string>();
  socketParticipants.set(socket.id, socketRoomsById);
  const abuseBucket: SocketAbuseBucket = {
    windowStart: Date.now(), textFrames: 0, binaryFrames: 0, textBytes: 0, binaryBytes: 0, violations: 0,
  };
  const platformLabel = ((): string => {
    try {
      const ua = String(socket.handshake.headers['user-agent'] || '');
      if (/iPhone|iPad|iPod|Android/i.test(ua)) return 'phone';
      return 'desktop';
    } catch { return 'desktop'; }
  })();

  // Malformed client emits (missing ack callback / wrong payload shape)
  // must NEVER crash the signaling process. safeOn wraps every handler:
  // the last argument is normalized to a callable ack when the handler
  // expects one, and any throw is logged instead of killing the process.
  const safeOn = (ev: string, fn: (...args: any[]) => void) => {
    socket.on(ev, (...args: any[]) => {
      try {
        // Once seated, every client emit spends this socket's own frame and
        // byte budget. Pairing/login frames are excluded because they happen
        // before membership and already have narrower endpoint limits.
        if (socketRoomsById.size > 0 && !allowJoinedSocketFrame(socket, abuseBucket, args)) return;
        // If the client emitted WITHOUT an ack callback, append a noop so
        // handlers can always call `cb(...)` — payloads are never touched.
        if (args.length === 0 || typeof args[args.length - 1] !== 'function') {
          args.push(() => {});
        }
        fn(...args);
      } catch (err) {
        log('handler error', (err as Error)?.message?.slice(0, 140));
      }
    });
  };

  safeOn('create_room', (payload: { pid?: unknown; roomId?: unknown; secret?: unknown } | undefined, cb?: (...args: any[]) => void) => {
    const cbFn = typeof payload === 'function' ? payload : cb;
    if (typeof cbFn !== 'function') return;
    if (limited(ip, createAttempts, 20, 60 * 1000)) {
      return cbFn({ success: false, error: 'Too many sessions. Try again shortly.' });
    }

    const req = typeof payload === 'object' && payload !== null ? payload : undefined;
    const reqRoomId = typeof req?.roomId === 'string' && /^[0-9a-f-]{36}$/i.test(req.roomId) ? req.roomId : null;
    const reqSecret = typeof req?.secret === 'string' && /^[A-Z2-7]{16,64}$/i.test(req.secret) ? req.secret : null;
    const pidRaw = req?.pid;
    const selfId = typeof pidRaw === 'string' && /^[0-9a-f-]{36}$/i.test(pidRaw)
      ? pidRaw
      : crypto.randomUUID();

    if (reqRoomId && reqSecret) {
      const now = Date.now();
      for (const [key, entry] of createRetryRooms) {
        if (now - entry.at > CREATE_RETRY_TTL_MS || !rooms.has(entry.roomId)) createRetryRooms.delete(key);
      }
      const entry = createRetryRooms.get(reqRoomId);
      if (entry && secretMatches(entry.secretHash, secretHash(reqSecret))) {
        const existing = rooms.get(entry.roomId);
        if (existing) {
          // Idempotent retry of a lost create_room ack — re-seat via
          // seatParticipant so any pending disconnect grace timer on the old
          // socket is canceled, without double-counting rooms.confirmed_created.
          const seatResult = seatParticipant(existing, socket.id, { id: selfId, name: 'Creator', platform: platformLabel });
          if (seatResult === 'full') {
            return cbFn({ success: false, error: 'This room is at its internal capacity. Please start a new session.' });
          }
          existing.lastActive = now;
          socketRoomsById.set(existing.id, selfId);
          socket.join(existing.id);
          return cbFn({ success: true, roomId: existing.id, secret: existing.secret, createdAt: existing.codeAnchor, stayConnected: false, participantId: selfId, myParticipantId: selfId, roster: { participants: rosterList(existing), seq: existing.rosterSeq } });
        }
      }
    }

    const roomId = crypto.randomUUID();
    const secret = new OTPAuth.Secret({ size: 16 }).base32;

    const room: Room = {
      id: roomId,
      secret,
      createdAt: Date.now(),
      codeAnchor: Date.now(),
      lastActive: Date.now(),
      activePeers: new Set([socket.id]),
      participants: new Map(),
      rosterSeq: 1,
    };
    room.participants.set(selfId, { id: selfId, socketId: socket.id, name: 'Creator', platform: platformLabel, joinedAt: room.createdAt });
    socketRoomsById.set(roomId, selfId);
    rooms.set(roomId, room);
    if (reqRoomId && reqSecret) {
      createRetryRooms.set(reqRoomId, { roomId, secretHash: secretHash(reqSecret), at: room.createdAt });
    }

    socket.join(roomId);
    log('room created', roomId.slice(0, 8), 'by participant', selfId.slice(0, 8));
    count('rooms.confirmed_created');
    // codeAnchor anchors the pairing-code window (90s from room creation,
    // re-anchored on refresh_code when the creator lands on the connect screen).
    cbFn({ success: true, roomId, secret, createdAt: room.codeAnchor, stayConnected: false, participantId: selfId, myParticipantId: selfId, roster: { participants: rosterList(room), seq: room.rosterSeq } });
  });

  safeOn('join_with_code', ({ code, pid: joinPid }, cb) => {
    if (limited(ip, codeAttempts, 10, 60 * 1000)) {
      count('joins.failed:rate_limited');
      return cb({ success: false, error: 'Too many attempts. Try again later.' });
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      // Keep the response shape identical to a miss so we don't leak whether
      // a code is close to being valid.
      count('joins.failed:invalid_code');
      return cb({ success: false, error: 'Invalid or expired code' });
    }

    // The joiner may still hold a stale seat elsewhere (reconnect flow, or
    // a room that closed without a clean leave). Free it before seating.
    releaseStaleSeats(socket.id);

    let matchedRoom: Room | null = null;

    for (const room of rooms.values()) {
      const totp = new OTPAuth.TOTP({
        issuer: "ShareTexts",
        label: "Session",
        algorithm: "SHA1",
        digits: 6,
        period: 90,
        secret: room.secret
      });

      // Room-anchored window: counter = (now - createdAt) / 90s, so the
      // first code is always a full 90s and both devices agree on it.
      const delta = totp.validate({ token: code, window: 1, timestamp: Date.now() - room.codeAnchor });
      if (delta !== null) {
        matchedRoom = room;
        break;
      }
    }

    if (matchedRoom) {
      // The client proves its stable identity with its room-scoped
      // participantId (payload, post-TOTP): a known id reclaims its seat so
      // a refresh rejoins AS THE SAME participant — never a duplicate row.
      const selfId = typeof joinPid === 'string' && /^[0-9a-f-]{36}$/i.test(joinPid) ? joinPid : crypto.randomUUID();
      const result = seatParticipant(matchedRoom, socket.id, { id: selfId, name: 'Device', platform: platformLabel });
      if (result === 'full') {
        count('joins.failed:room_full');
        return cb({ success: false, error: 'This room is at its internal capacity. Please start a new session.' });
      }
      matchedRoom.lastActive = Date.now();
      socket.join(matchedRoom.id);
      socketRoomsById.set(matchedRoom.id, selfId);

      log('peer joined room', matchedRoom.id.slice(0, 8));
      // Roster broadcast: the joiner needs the snapshot (join ack carries it),
      // existing members need the delta. Returning members (reclaimed) get a
      // snapshot-shaped delta so the initiator tiebreak (joinedAt) is
      // deterministic on every device.
      const rosterDelta = { type: 'event' as const, event: 'peer_joined', payload: { peerId: selfId, participant: { id: selfId, name: 'Device', platform: platformLabel, joinedAt: matchedRoom.participants.get(selfId)!.joinedAt }, roster: { participants: rosterList(matchedRoom), seq: matchedRoom.rosterSeq }, initiatorId: rosterList(matchedRoom)[0]?.id ?? null } };
      socket.to(matchedRoom.id).emit('peer_joined', rosterDelta.payload);
      count('joins.succeeded');
      cb({ success: true, roomId: matchedRoom.id, secret: matchedRoom.secret, createdAt: matchedRoom.codeAnchor, participantId: selfId, myParticipantId: selfId, roster: { participants: rosterList(matchedRoom), seq: matchedRoom.rosterSeq } });
    } else {
      count('joins.failed:invalid_code');
      cb({ success: false, error: 'Invalid or expired code' });
    }
  });

  safeOn('join_with_link', ({ roomId, secret, pid: linkPid }, cb) => {
    const room = rooms.get(roomId);
    if (!room) {
      count('joins.failed:session_expired');
      return cb({ success: false, error: 'Room not found' });
    }
    // The room UUID alone is not a credential: a link join must carry the
    // room secret (the /s/ resolver and Nearby invites both hand it out).
    // Constant-time: a room secret is the whole credential, and `!==` leaks
    // its length and prefix timing to anyone willing to measure.
    if (typeof secret !== 'string' || !secretMatches(secret, room.secret)) {
      count('joins.failed:invalid_session');
      return cb({ success: false, error: 'Invalid session' });
    }

    // Reconnect path: free this socket's stale seat in any OTHER room.
    releaseStaleSeats(socket.id, roomId);

    // The client proves its stable identity with its room-scoped
    // participantId (payload, post-secret): a known id reclaims its seat.
    const selfId = typeof linkPid === 'string' && /^[0-9a-f-]{36}$/i.test(linkPid) ? linkPid : crypto.randomUUID();
    const result = seatParticipant(room, socket.id, { id: selfId, name: 'Device', platform: platformLabel });
    if (result === 'full') {
      count('joins.failed:room_full');
      return cb({ success: false, error: 'This room is at its internal capacity. Please start a new session.' });
    }
    room.lastActive = Date.now();
    socket.join(roomId);
    socketRoomsById.set(roomId, selfId);

    // Existing members learn the new/returning member via a delta that also
    // carries the current roster + initiator pick so every device computes
    // the same WebRTC initiator without extra chatter.
    const joinedAt = room.participants.get(selfId)!.joinedAt;
    socket.to(roomId).emit('peer_joined', {
      peerId: selfId,
      participant: { id: selfId, name: 'Device', platform: platformLabel, joinedAt },
      roster: { participants: rosterList(room), seq: room.rosterSeq },
      initiatorId: rosterList(room)[0]?.id ?? null,
    });
    count('joins.succeeded');
    cb({ success: true, roomId, secret: room.secret, createdAt: room.codeAnchor, stayConnected: !!room.stayConnected, participantId: selfId, myParticipantId: selfId, roster: { participants: rosterList(room), seq: room.rosterSeq } });
  });

  // Resolve a stable /s/<code> share link to the room it points at. The
  // short code is the room's UUID (dashes removed, first 8 chars) — stable
  // for the room's life, unlike the rotating 6-digit pairing code.
  safeOn('resolve_short_code', ({ code }, cb) => {
    if (typeof code !== 'string' || !/^[0-9a-f]{8}$/i.test(code)) {
      return cb({ success: false, error: 'Invalid link' });
    }
    const key = code.toLowerCase();
    for (const room of rooms.values()) {
      if (room.id.replace(/-/g, '').slice(0, 8) === key) {
        count('links.resolved');
        return cb({ success: true, roomId: room.id, secret: room.secret, createdAt: room.codeAnchor, stayConnected: !!room.stayConnected });
      }
    }
    cb({ success: false, error: 'Invalid link' });
  });

  // Rejoin after a page refresh — or after a RESTART, for Stay Connected
  // rooms. Requires the session secret, which only a device that previously
  // joined the room can hold.
  safeOn('resume_room', ({ roomId, secret, pid: resumePid, reconnect }, cb) => {
    let room = rooms.get(roomId);
    if (!room || typeof secret !== 'string' || !secretMatches(secret, room.secret)) {
      // Restart resurrection: if this room carries a live Stay Connected
      // promise and the caller presents the right secret, rebuild it with a
      // fresh code window. The room was memory-only before; the registry
      // (roomId → secret hash) is what made it durable.
      if (typeof secret === 'string' && stayRooms.get(roomId) === secretHash(secret)) {
        room = {
          id: roomId,
          secret,
          createdAt: Date.now(),
          codeAnchor: Date.now(),
          lastActive: Date.now(),
          activePeers: new Set<string>(),
          participants: new Map(),
          rosterSeq: 1,
          stayConnected: true,
        };
        rooms.set(roomId, room);
        log('stay resurrect', roomId.slice(0, 8), 'peer', socket.id.slice(0, 8));
        count('stay.resurrected');
      } else {
        return cb({ success: false, error: 'Session expired' });
      }
    }

    // Drop stale participants whose sockets are gone AND whose disconnect
    // grace has NOT claimed them yet — a grace-held seat belongs to a device
    // that may return (refresh window); evicting it here would strand its
    // return. A participant whose socket is STILL live is a real device that
    // must never be silently evicted from a multi-device room.
    for (const p of [...room.participants.values()]) {
      if (p.id !== socket.id && !io.sockets.sockets.has(p.socketId) && !pendingGrace.has(p.socketId)) {
        removeParticipant(room, p.id);
      }
    }
    if (room.activePeers.size === 0) room.activePeers.clear();

    // Reconnect path: free this socket's stale seat in any OTHER room.
    releaseStaleSeats(socket.id, roomId);

    // Resume carries the stable participantId (post-secret proof): a known
    // id reclaims its seat (same logical device); an unknown id is a new
    // member of a room this device had not seated in before.
    const selfId = typeof resumePid === 'string' && /^[0-9a-f-]{36}$/i.test(resumePid) ? resumePid : crypto.randomUUID();
    const sameSeat = room.participants.get(selfId)?.socketId === socket.id && room.activePeers.has(socket.id);
    const result = seatParticipant(room, socket.id, { id: selfId, name: 'Device', platform: platformLabel });
    if (result === 'full') {
      return cb({ success: false, error: 'This room is at its internal capacity. Please start a new session.' });
    }
    room.lastActive = Date.now();
    socket.join(roomId);
    socketRoomsById.set(roomId, selfId);

    // Tell the other (live) members to re-establish WebRTC with us. A
    // RECLAIMED seat means the same logical device returned → survivors
    // re-offer to it (peer_recovered semantics). A genuinely NEW seat is a
    // roster join → the delta decides the initiator deterministically.
    if (result === 'reclaimed' && (!sameSeat || reconnect === true)) {
      room.rosterSeq++;
      socket.to(roomId).emit('peer_recovered', { peerId: selfId, roster: { participants: rosterList(room), seq: room.rosterSeq } });
    } else if (result === 'seated') {
      socket.to(roomId).emit('peer_joined', {
        peerId: selfId,
        participant: { id: selfId, name: 'Device', platform: platformLabel, joinedAt: room.participants.get(selfId)!.joinedAt },
        roster: { participants: rosterList(room), seq: room.rosterSeq },
        initiatorId: rosterList(room)[0]?.id ?? null,
      });
    }
    cb({ success: true, roomId, secret: room.secret, createdAt: room.codeAnchor, stayConnected: !!room.stayConnected, participantId: selfId, myParticipantId: selfId, roster: { participants: rosterList(room), seq: room.rosterSeq } });
  });

  // The creator reached the connect screen — re-anchor the code window so the
  // countdown always starts fresh at 90s. Safe: the ±1 validation window keeps
  // the previous code valid for one more period, so a joiner mid-typing still
  // connects. Only a seated peer holding the room secret can refresh.
  safeOn('refresh_code', ({ roomId, secret }, cb) => {
    // The secret is the room credential (128-bit random) — possession of it
    // means the device already joined this room. We deliberately do NOT check
    // activePeers here: right after a page reload this socket re-joins via
    // resume_room asynchronously, and the creator's code screen must be able
    // to re-anchor before that completes.
    const room = rooms.get(roomId);
    if (!room || typeof secret !== 'string' || !secretMatches(secret, room.secret)) {
      return cb?.({ success: false, error: 'Invalid session' });
    }
    room.codeAnchor = Date.now();
    room.lastActive = Date.now();
    cb?.({ success: true, createdAt: room.codeAnchor });
  });

  safeOn('signal', ({ roomId, to, signal }, cb) => {
    const room = rooms.get(roomId);
    if (!room) return cb?.({ success: false, error: 'Room not found' });
    if (!room.activePeers.has(socket.id)) return cb?.({ success: false, error: 'Not a member' });
    // SDP offers/answers are a few KB; anything larger is junk.
    if (signal && typeof signal === 'object' && JSON.stringify(signal).length > 64 * 1024) {
      return cb?.({ success: false, error: 'Signal too large' });
    }
    room.lastActive = Date.now();

    // Targeted delivery for point-to-point negotiation (multi-device: offers
    // go to ONE participant, never the whole room). `to` is a participant id
    // on the current wire; a raw socket id (legacy echo) still resolves.
    const fromId = participantBySocket(room, socket.id)?.id ?? socket.id;
    if (to) {
      const targetSocket = resolveRoomTarget(room, to);
      if (targetSocket) {
        socket.to(targetSocket).emit('signal', { from: fromId, signal });
      }
    } else {
      socket.to(roomId).emit('signal', { from: fromId, signal });
    }
    cb?.({ success: true });
  });
  safeOn('relay_message', ({ roomId, to, data }, cb) => {
    const room = rooms.get(roomId);
    if (!room) return cb?.({ success: false, error: 'Room not found' });
    if (!room.activePeers.has(socket.id)) return cb?.({ success: false, error: 'Not a member' });
    // Relay carries small signaling text AND encrypted file chunks when
    // the WebRTC data channel is unavailable or wedged. Chunk packets are
    // CHUNK_SIZE (128 KB) payload + a 20-byte header + AES-GCM overhead,
    // so the binary cap must clear that comfortably. Bulk transfer always
    // prefers the channel, so generous per-message caps are safe.
    const isString = typeof data === 'string';
    // socket.io delivers binary attachments to Node as Buffer, not
    // ArrayBuffer — checking only for ArrayBuffer rejected EVERY binary relay
    // chunk ("Message too large"), silently killing the file-relay fallback.
    const isChunk = data instanceof ArrayBuffer || (typeof Buffer !== 'undefined' && Buffer.isBuffer(data));
    if ((isString && data.length > 512 * 1024) || (isChunk && data.byteLength > 256 * 1024) || (!isString && !isChunk)) {
      return cb?.({ success: false, error: 'Message too large' });
    }
    room.lastActive = Date.now();

    count(isString ? 'relay.text_messages' : 'relay.binary_messages');
    // Multi-device relay: targeted when the sender addressed one participant,
    // broadcast to the other members otherwise (the 1-to-1 case is unchanged
    // — two participants, so "broadcast" still reaches exactly the peer).
    const fromId = participantBySocket(room, socket.id)?.id ?? socket.id;
    const toSocket = to != null ? resolveRoomTarget(room, to) : null;
    if (toSocket) {
      socket.to(toSocket).emit('relay_message', { from: fromId, data });
    } else {
      socket.to(roomId).emit('relay_message', { from: fromId, data });
    }
    cb?.({ success: true });
  });
  safeOn('close_room', ({ roomId }) => {
    const room = rooms.get(roomId);
    if (room && room.activePeers.has(socket.id)) {
      rooms.delete(roomId);
      socketRoomsById.delete(roomId);
      // An explicit close ends even a Stay Connected promise — drop it from
      // the durability registry so nothing revives a room the user ended.
      forgetStayRoom(roomId);
      io.to(roomId).emit('room_closed', { reason: 'manual_close' });
      count('rooms.closed:manual_close');
    }
  });

  // --- Stay Connected -------------------------------------------------------
  // Either seated device can flip the switch (both sides render a toggle in
  // the room UI); the server is the source of truth and echoes the state to
  // the WHOLE room so both badges always agree.
  safeOn('stay_connected_enable', ({ roomId }, cb) => {
    const room = rooms.get(roomId);
    if (!room || !room.activePeers.has(socket.id)) {
      return cb?.({ success: false, error: 'Not a member' });
    }
    room.stayConnected = true;
    // Survive-restart durability: store the room id + a hash of its secret
    // (never the secret) so a redeploy can still honor the promise.
    rememberStayRoom(roomId, room.secret);
    io.to(roomId).emit('stay_connected_state', { enabled: true });
    count('stay.enabled');
    cb?.({ success: true, enabled: true });
  });

  safeOn('stay_connected_disable', ({ roomId }, cb) => {
    const room = rooms.get(roomId);
    if (!room || !room.activePeers.has(socket.id)) {
      return cb?.({ success: false, error: 'Not a member' });
    }
    room.stayConnected = false;
    forgetStayRoom(roomId);
    io.to(roomId).emit('stay_connected_state', { enabled: false });
    count('stay.disabled');
    cb?.({ success: true, enabled: false });
  });

safeOn('presence_announce', (payload: { deviceId?: unknown; name?: unknown; kind?: unknown; browser?: unknown; model?: unknown; trust?: unknown }, cb) => {
  // Roomless devices only: a seated device already has a partner and must not
  // appear in the landing-page lobby.
  const seated = [...rooms.values()].some(r => r.activePeers.has(socket.id));
  if (seated) return cb?.({ success: false, error: 'In a room' });
  if (!payload || typeof payload.deviceId !== 'string' || !UUID_RE.test(payload.deviceId)) {
    return cb?.({ success: false, error: 'Invalid deviceId' });
  }
  const name = sanitizePresenceName(payload.name);
  const now = Date.now();
  const prev = presenceByDevice.get(payload.deviceId);
  if (prev && prev.socketId !== socket.id && presenceBySocket.get(prev.socketId) === payload.deviceId) {
    presenceBySocket.delete(prev.socketId); // same device re-announced from a fresh socket
  }
  // One socket = one entry. The client can mount its discovery twice and
  // announce under two ids from the SAME connection (two NearbyPresence
  // instances, a remount, a hot reload) — the older entry then looked like a
  // second real device. The landing strip invites the first row, so it
  // invited the viewer's own ghost: ack success, no human on the other end,
  // no popup, nothing happens. Evict every older id this socket owns.
  for (const [id, e] of presenceByDevice) {
    if (id !== payload.deviceId && e.socketId === socket.id) {
      presenceByDevice.delete(id);
      dropPresenceInvitationsForToken(e.token);
      count('presence.evicted_stale');
    }
  }
  presenceByDevice.set(payload.deviceId, {
    socketId: socket.id,
    name,
    token: presenceToken(payload.deviceId),
    announcedAt: now,
    kind: sanitizePresenceKind(payload.kind),
    browser: sanitizePresenceBrowser(payload.browser),
    model: sanitizePresenceModel(payload.model),
    trust: sanitizePresenceTrustAnnouncement(payload.trust),
  });
  presenceBySocket.set(socket.id, payload.deviceId);
  socket.join('presence'); // lobby room: invites target the pool without scanning every socket
  count('presence.announced');
  cb?.({ success: true, token: presenceToken(payload.deviceId) });
  broadcastPresenceList();
});

safeOn('presence_withdraw', (payload, cb) => {
  withdrawPresence(socket.id);
  // Hidden devices use this idempotent frame as their closeout.
  // Acknowledging it lets the client distinguish a written withdrawal from a
  // failed dial and retry instead of leaving a stale row. The socket.io
  // client may send either (callback) or (undefined, callback).
  const ack = typeof payload === 'function' ? payload : cb;
  ack?.({ success: true });
});

safeOn('presence_update', (payload: { name?: unknown }) => {
  const deviceId = presenceBySocket.get(socket.id);
  if (!deviceId) return;
  const entry = presenceByDevice.get(deviceId);
  if (!entry || entry.socketId !== socket.id) return;
  const name = sanitizePresenceName(payload?.name);
  if (name !== entry.name) {
    entry.name = name;
    broadcastPresenceList();
  }
});

// Selecting a nearby device. The inviter only says WHICH device; the server
// resolves its current socket and forwards the invitation. If the invitee
// accepts, THEIR client calls create_room and hands the inviter the fresh
// roomId+secret — the inviter joins via the normal link path, so the secret
// originates from the accepting device's own room creation.
safeOn('presence_invite', (payload: { deviceId?: unknown; trust?: unknown }, cb) => {
  const fromDeviceId = presenceBySocket.get(socket.id);
  if (!fromDeviceId) return cb?.({ success: false, error: 'Not present' });
  const deviceId = payload?.deviceId;
  if (typeof deviceId !== 'string' || deviceId.length !== 32 || !/^[0-9a-f]{32}$/.test(deviceId)) {
    return cb?.({ success: false, error: 'Invalid deviceId' });
  }
  const entry = presenceByDevice.get(fromDeviceId);
  if (!entry) return cb?.({ success: false, error: 'Not present' });
  const target = [...presenceByDevice.entries()].find(([, e]) => e.token === deviceId);
  if (!target) {
    count('presence.invite_failed:gone');
    return cb?.({ success: false, error: 'Device no longer available' });
  }
  const [targetDeviceId, targetEntry] = target;
  if (targetDeviceId === fromDeviceId) return cb?.({ success: false, error: 'Invalid deviceId' });
  const targetSocket = io.sockets.sockets.get(targetEntry.socketId);
  if (!targetSocket) {
    presenceByDevice.delete(targetDeviceId);
    dropPresenceInvitationsForToken(targetEntry.token);
    broadcastPresenceList();
    return cb?.({ success: false, error: 'Device no longer available' });
  }
  // Pairing is a rare human act. The cap mirrors the worker lobby and keeps
  // the invitation records themselves from becoming a write-amplification surface.
  const now = Date.now();
  const rate = presenceInviteRates.get(entry.token) ?? { count: 0, windowStart: now };
  const inWindow = now - rate.windowStart < 60_000;
  const countInWindow = inWindow ? rate.count : 0;
  if (countInWindow >= PRESENCE_INVITE_RATE_PER_MIN) {
    count('presence.invite_failed:rate_limited');
    return cb?.({ success: false, error: 'Too many invitations — wait a moment.' });
  }
  presenceInviteRates.set(entry.token, { count: countInWindow + 1, windowStart: inWindow ? rate.windowStart : now });
  // Persist the outstanding invitation BEFORE forwarding it: the result is
  // accepted only against this inviter/invitee/nonce/expiry record and is
  // consumed exactly once.
  const nonce = crypto.randomUUID().replace(/-/g, '');
  presenceInvitations.set(presenceInvitationKey(targetEntry.token, entry.token), {
    nonce,
    inviterToken: entry.token,
    inviteeToken: targetEntry.token,
    createdAt: now,
    expiresAt: now + PRESENCE_INVITE_TTL_MS,
  });
  const trust = sanitizePresenceTrustInvite(payload?.trust);
  targetSocket.emit('presence_invitation', { from: entry.token, name: entry.name, kind: entry.kind, browser: entry.browser, model: entry.model, nonce, expiresIn: PRESENCE_INVITE_TTL_MS, ...(trust ? { trust } : {}) });
  count('presence.invited');
  cb?.({ success: true, nonce, expiresIn: PRESENCE_INVITE_TTL_MS });
});

// The inviter can withdraw a still-pending offer. Cancellation and answering
// consume the same record, so whichever reaches the server first wins the
// race; the echo is what lets both browsers close the same exact request.
safeOn('presence_invite_cancel', (payload: { deviceId?: unknown; nonce?: unknown }, cb) => {
  const fromDeviceId = presenceBySocket.get(socket.id);
  if (!fromDeviceId) return cb?.({ success: false, error: 'Not present' });
  if (typeof payload?.deviceId !== 'string' || !PRESENCE_NONCE_RE.test(payload.deviceId)) {
    return cb?.({ success: false, error: 'Invalid deviceId' });
  }
  if (typeof payload?.nonce !== 'string' || !PRESENCE_NONCE_RE.test(payload.nonce)) {
    return cb?.({ success: false, error: 'Invalid invitation nonce' });
  }
  const entry = presenceByDevice.get(fromDeviceId);
  if (!entry) return cb?.({ success: false, error: 'Not present' });
  const key = presenceInvitationKey(payload.deviceId, entry.token);
  const invite = presenceInvitations.get(key);
  const now = Date.now();
  if (invite && invite.expiresAt <= now) presenceInvitations.delete(key);
  if (!invite || invite.expiresAt <= now || invite.nonce !== payload.nonce || invite.inviterToken !== entry.token || invite.inviteeToken !== payload.deviceId) {
    return cb?.({ success: false, error: 'Invitation expired or unknown.' });
  }
  presenceInvitations.delete(key);
  const cancelled = { from: invite.inviterToken, to: invite.inviteeToken, nonce: invite.nonce };
  const target = [...presenceByDevice.values()].find(e => e.token === invite.inviteeToken);
  const targetSocket = target ? io.sockets.sockets.get(target.socketId) : null;
  targetSocket?.emit('presence_invite_cancelled', cancelled);
  socket.emit('presence_invite_cancelled', cancelled);
  count('presence.cancelled');
  cb?.({ success: true });
});

// The invitee's answer. For accept, the invitee's client ALSO created a room
// and passes its fresh roomId+secret; the server relays those to the inviter
// only (never broadcast). The inviter then runs the ordinary join_with_link.
safeOn('presence_invite_result', (payload: { to?: unknown; accepted?: unknown; nonce?: unknown; roomId?: unknown; secret?: unknown; trust?: unknown }, cb) => {
  const fromDeviceId = presenceBySocket.get(socket.id);
  if (!fromDeviceId) return cb?.({ success: false, error: 'Not present' });
  const entry = presenceByDevice.get(fromDeviceId);
  if (!entry) return cb?.({ success: false, error: 'Not present' });
  if (typeof payload?.to !== 'string' || !/^[0-9a-f]{32}$/.test(payload.to)) {
    return cb?.({ success: false, error: 'Invalid target' });
  }
  const nonce = payload?.nonce;
  if (typeof nonce !== 'string' || !PRESENCE_NONCE_RE.test(nonce)) {
    return cb?.({ success: false, error: 'Invalid invitation nonce' });
  }
  const accepted = payload.accepted === true;
  let fwd: { accepted: boolean; nonce: string; roomId?: string; secret?: string; trust?: PresenceTrustResult } = { accepted, nonce };
  if (accepted) {
    if (typeof payload.roomId !== 'string' || !UUID_RE.test(payload.roomId) ||
        typeof payload.secret !== 'string' || payload.secret.length < 16 || payload.secret.length > 64) {
      return cb?.({ success: false, error: 'Invalid room' });
    }
    fwd = { accepted: true, roomId: payload.roomId, secret: payload.secret, nonce };
  }
  const target = [...presenceByDevice.entries()].find(([, e]) => e.token === payload.to);
  if (!target) return cb?.({ success: false, error: 'Device no longer available' });
  const targetSocket = io.sockets.sockets.get(target[1].socketId);
  if (!targetSocket) return cb?.({ success: false, error: 'Device no longer available' });
  const key = presenceInvitationKey(entry.token, payload.to);
  const invite = presenceInvitations.get(key);
  const now = Date.now();
  if (invite && invite.expiresAt <= now) presenceInvitations.delete(key);
  if (!invite || invite.expiresAt <= now || invite.nonce !== nonce || invite.inviterToken !== payload.to || invite.inviteeToken !== entry.token) {
    return cb?.({ success: false, error: 'Invitation expired or unknown.' });
  }
  // One invitation, one answer. The map is process-local and this handler is
  // synchronous, so deleting here is the socket.io transport's single-use burn.
  presenceInvitations.delete(key);
  const trust = sanitizePresenceTrustResult(payload.trust);
  if (trust) fwd.trust = trust;
  targetSocket.emit('presence_invite_result', fwd);
  count(accepted ? 'presence.accepted' : 'presence.declined');
  cb?.({ success: true });
});

  socket.on('disconnect', () => {
    // Leave the nearby-discovery lobby: the device must disappear for others
    // the moment its socket dies (before the TTL sweep would remove it).
    withdrawPresence(socket.id);
    // Remember membership so we can emit peer_recovered if this socket comes
    // back through connectionStateRecovery.
    const affected = new Set<string>();
    for (const [id, room] of rooms.entries()) {
      if (room.activePeers.has(socket.id)) {
        // Hold the seat through the grace window instead of evicting
        // immediately — the other devices keep their room without a scary
        // "disconnected" state for a tab refresh or a brief network blip.
        // The PARTICIPANT stays in the roster; the grace only freezes the
        // socket mirror. Recipients go stale for the room, transfers to it
        // are individually retryable — never a room-wide teardown.
        room.lastActive = Date.now();
        affected.add(id);
        cancelGrace(socket.id);
        const pid = socketRoomsById.get(id);
        const timer = setTimeout(() => {
          pendingGrace.delete(socket.id);
          const r = rooms.get(id);
          if (!r) return;
          // The socket came back within the window — keep the seat.
          if (io.sockets.sockets.has(socket.id)) return;
          if (r.activePeers.has(socket.id)) r.activePeers.delete(socket.id);
          socketParticipants.delete(socket.id); // recovery window is over
          log('peer disconnect confirmed', id.slice(0, 8), 'peer', (pid || socket.id).slice(0, 8));
          io.to(id).emit('peer_disconnected', { peerId: pid || socket.id, remaining: liveParticipants(r).length });
        }, DISCONNECT_GRACE_MS);
        pendingGrace.set(socket.id, timer);
      }
    }
    if (affected.size > 0) {
      socketRooms.set(socket.id, affected);
    }
    log('socket disconnected', socket.id.slice(0, 8), 'rooms affected', affected.size, 'grace', DISCONNECT_GRACE_MS);
  });
});

// Fired when a socket reconnects within the recovery window. Give the device
// its seat back and let the other peer know it's back so WebRTC can be
// re-established.
io.on('connection', (socket) => {
  if (socket.recovered) {
    // Same socket is back within the recovery window — cancel any pending
    // "really gone" eviction from its earlier disconnect.
    cancelGrace(socket.id);
    const roomsToNotify = socketRooms.get(socket.id);
    const byRoom = socketParticipants.get(socket.id);
    if (roomsToNotify) {
      socketRooms.delete(socket.id);
      for (const roomId of roomsToNotify) {
        const room = rooms.get(roomId);
        if (room) {
          // The recovered socket resumes its OLD participant seat when the
          // roster still knows it (same logical device — never a duplicate
          // "Device 2"); otherwise it re-seats as a fresh member.
          const pid = byRoom?.get(roomId);
          const seat = seatParticipant(room, socket.id, { id: pid || crypto.randomUUID(), name: 'Device', platform: 'desktop' });
          if (seat === 'full') continue;
          room.lastActive = Date.now();
          room.rosterSeq++;
          io.to(roomId).emit('peer_recovered', { peerId: pid || socket.id, roster: { participants: rosterList(room), seq: room.rosterSeq } });
        }
      }
    }
  } else {
    // A fresh socket identity that will never recover: its participant map
    // is dead weight — release it once the disconnect grace has resolved.
    // (Live maps for recovered sockets were re-registered on connect.)
    if (!socketParticipants.has(socket.id)) socketParticipants.set(socket.id, new Map());
  }
});

async function start() {
  app.get('/guides/about.html', (_req, res) => res.redirect(308, '/about'));
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server: httpServer } },
      appType: "spa",
    });
    // The guides hub at its canonical extensionless URL, before Vite's SPA
    // fallback (which would otherwise serve the app shell and the client
    // would render its 404 view on a 200 status).
    app.get('/guides', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'index.html'));
    });
    // Answer-first pages (P6 STEP 4): static guides at short URLs, so the
    // canonical never carries an .html suffix.
    app.get('/iphone-to-windows', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'iphone-to-windows.html'));
    });
    app.get('/android-to-iphone', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'android-to-iphone.html'));
    });
    app.get('/windows-to-iphone', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'windows-to-iphone.html'));
    });
    app.get('/android-to-mac', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'android-to-mac.html'));
    });
    app.get('/android-to-linux', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'android-to-linux.html'));
    });
    app.get('/phone-to-laptop-without-cable', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'phone-to-laptop-without-cable.html'));
    });
    app.get('/snapdrop-alternative', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'snapdrop-alternative.html'));
    });
    // Keep previously shared guide links working without old branding.
    app.get(['/airdrop-alternative', '/guides/airdrop-alternative.html'], (_req, res) => res.redirect(301, '/browser-sharing'));
    app.get('/guides/compare-airdrop.html', (_req, res) => res.redirect(301, '/guides/compare-device-sharing.html'));
    app.get('/browser-sharing', (_req, res) => {
      res.sendFile(path.join(process.cwd(), 'public', 'guides', 'browser-sharing.html'));
    });
    // Dev parity note: /docs, /privacy and /terms fall through to Vite and
    // render the React views, exactly like production after hydration. The
    // prerendered shells (scripts/seo-routes.mjs → dist/seo/) matter only
    // for crawlers, and crawlers hit production; verify-seo.mjs runs the
    // full raw-HTML audit against a production build instead.
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    // The guides hub at its canonical (extensionless) URL — served directly
    // so /guides never 301s into /guides/ (canonical mismatch) and never
    // falls through to the SPA shell.
    app.get('/guides', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'index.html'));
    });
    // Answer-first pages (P6 STEP 4) in production.
    app.get('/iphone-to-windows', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'iphone-to-windows.html'));
    });
    app.get('/android-to-iphone', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'android-to-iphone.html'));
    });
    app.get('/windows-to-iphone', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'windows-to-iphone.html'));
    });
    app.get('/android-to-mac', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'android-to-mac.html'));
    });
    app.get('/android-to-linux', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'android-to-linux.html'));
    });
    app.get('/phone-to-laptop-without-cable', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'phone-to-laptop-without-cable.html'));
    });
    app.get('/snapdrop-alternative', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'snapdrop-alternative.html'));
    });
    // Keep previously shared guide links working without old branding.
    app.get(['/airdrop-alternative', '/guides/airdrop-alternative.html'], (_req, res) => res.redirect(301, '/browser-sharing'));
    app.get('/guides/compare-airdrop.html', (_req, res) => res.redirect(301, '/guides/compare-device-sharing.html'));
    app.get('/browser-sharing', (_req, res) => {
      res.sendFile(path.join(distPath, 'guides', 'browser-sharing.html'));
    });
    // Hashed build assets are immutable — cache them hard; everything else
    // (html, manifest, icons, guides, og images) revalidates cheaply.
    app.use('/assets', express.static(path.join(distPath, 'assets'), { maxAge: '1y', immutable: true }));
    // The hero film and its poster change only when the film is re-cut, so a
    // week of cache turns a landing visit into zero media requests without
    // pinning a stale cut for months. Filenames are stable, so `immutable`
    // would be a lie the next time the film ships.
    app.use('/film', express.static(path.join(distPath, 'film'), { maxAge: '7d' }));
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (/\.[a-z0-9]+$/i.test(filePath) && !filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    }));
    // SPA fallback: only serve index.html for the root path and known SPA
    // routes. All other paths that don't match a static file get a proper
    // 404 — this prevents search engines from indexing nonexistent pages
    // as HTTP 200.
    app.get('*', (req, res) => {
      if (req.path === '/about') {
        return res.sendFile(path.join(distPath, 'seo', 'about.html'));
      }
      if (req.path === '/changelog') {
        return res.sendFile(path.join(distPath, 'seo', 'changelog.html'));
      }
      // Prerendered route shells (scripts/seo-routes.mjs): crawlers and
      // no-JS visitors get real content with per-route metadata; the same
      // files boot the React views on top of themselves.
      if (req.path === '/docs') {
        return res.sendFile(path.join(distPath, 'seo', 'docs.html'));
      }
      if (req.path === '/privacy') {
        return res.sendFile(path.join(distPath, 'seo', 'privacy.html'));
      }
      if (req.path === '/terms') {
        return res.sendFile(path.join(distPath, 'seo', 'terms.html'));
      }
      // Known SPA routes that should get the app shell (incl. the F21
      // code entry points — the code IS the invitation, so /space/join
      // and /space/create must land in the app, not a 404).
      if (req.path === '/' || /^\/s\/[0-9a-f]{8}$/i.test(req.path) || /^\/space\/[0-9a-f-]{36}$/i.test(req.path) || /^\/space\/(create|join)\/?$/i.test(req.path)) {
        return res.sendFile(path.join(distPath, 'index.html'));
      }
      // Everything else is a real 404: designed noindex page, correct status.
      res.status(404).sendFile(path.join(distPath, 'seo', '404.html'));
    });
  }

  httpServer.listen(Number(PORT), "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

start();
