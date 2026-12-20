import type { IncomingMessage, ServerResponse } from 'node:http';
import { fetchPreview, fetchPreviewImage } from './server-link-preview.js';
import { previewTarget } from './src/lib/previewTarget.js';

const attempts = new Map<string, { count: number; until: number }>();
let active = 0;

async function readJson(req: IncomingMessage & { body?: unknown }): Promise<unknown> {
  if (Number(req.headers['content-length']) > 8192) throw new Error('Body too large');
  // Vercel may have already parsed the body; bare Node/Express use the same cap.
  if (req.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(req.body)) > 8192) throw new Error('Body too large');
    return req.body;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > 8192) throw new Error('Body too large');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** One opt-in POST endpoint on Express and Vercel. No URL logs, caches or redirects. */
export async function handleLinkPreview(req: IncomingMessage & { body?: unknown }, res: ServerResponse, trustedClientIp?: string) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.writeHead(405).end(); return; }
  if (new URL(req.url || '/', 'http://localhost').search || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    res.writeHead(400).end(); return;
  }
  const now = Date.now();
  const ip = trustedClientIp ?? (process.env.VERCEL ? String(req.headers['x-forwarded-for'] || '').split(',')[0] : req.socket.remoteAddress || '');
  let limit = attempts.get(ip);
  if (!limit || now >= limit.until) { limit = { count: 0, until: now + 60_000 }; attempts.delete(ip); attempts.set(ip, limit); }
  if (attempts.size > 1000) attempts.delete(attempts.keys().next().value!);
  if (++limit.count > 30) { res.setHeader('Retry-After', '60'); res.writeHead(429).end(); return; }
  let body: unknown;
  try { body = await readJson(req); } catch { res.writeHead(400).end(); return; }
  if (!body || typeof body !== 'object') { res.writeHead(400).end(); return; }
  const { url: raw, image } = body as { url?: unknown; image?: unknown };
  let hostname: string;
  try { hostname = new URL('http://' + (req.headers.host || 'localhost')).hostname; }
  catch { res.writeHead(400).end(); return; }
  const target = typeof raw === 'string' && !raw.includes('#') ? previewTarget(raw, hostname) : null;
  if (!target || (image !== undefined && typeof image !== 'boolean')) { res.writeHead(400).end(); return; }
  if (active >= 8) { res.setHeader('Retry-After', '60'); res.writeHead(429).end(); return; }
  active++;
  try {
    if (image) {
      const raster = await fetchPreviewImage(target);
      if (!raster) { res.writeHead(204).end(); return; }
      res.setHeader('Content-Type', raster.type);
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.end(raster.body);
      return;
    }
    const data = await fetchPreview(target);
    if (!data?.title && !data?.description && !data?.image) { res.writeHead(204).end(); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(data));
  } finally { active--; }
}
