/**
 * Defensive log redaction filter shared by client diagnostics, dev loggers,
 * and the Node signaling server.
 *
 * Strips credentials, tokens, passwords, API keys, cookies, emails, URL
 * credentials/secret query-or-fragment parameters, and raw request bodies
 * before anything reaches console output or diagnostic ring buffers, while
 * keeping non-sensitive debug context (stage names, short IDs, counts, status
 * codes, error types) intact.
 */

export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_RE =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|cookies|password|passwd|pwd|passphrase|secret|roomsecret|token|accesstoken|access_token|refreshtoken|refresh_token|idtoken|id_token|apikey|api_key|x-api-key|x-auth-token|x-manage-key|x-space-token|x-circle-signature|x-device-key|managekey|manage_key|privatekey|private_key|sessionid|session_id|sessiontoken|session_token|email|e-mail|body|rawbody|raw_body|requestbody|request_body|reqbody|payload|ciphertext|plaintext|p256dh|auth|headers|subscription|invitecode|invite_code|joincode|join_code|pincode|pin_code|vapid.*)$/i;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const KNOWN_KEY_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9_-]{10,}|rk_(?:live|test)_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

const AUTH_SCHEME_RE = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi;

const COOKIE_HEADER_RE = /\b((?:set-)?cookie)\s*[:=]\s*([^\r\n;]+(?:;\s*[^\r\n;]+)*)/gi;

const KV_SECRET_RE =
  /((?:^|[\s,{([;&?])["']?(?:authorization|cookie|set-cookie|password|passwd|pwd|passphrase|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|session[_-]?id|token|secret|room[_-]?secret|manage[_-]?key|private[_-]?key|x-api-key|x-auth-token|x-manage-key|x-space-token|x-circle-signature|invite[_-]?code|join[_-]?code|pin[_-]?code|request[_-]?body|raw[_-]?body|body)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,}&;)\]]+)/gi;

const URL_USERINFO_RE = /(https?:\/\/)([^/\s@:]+(?::[^/\s@]*)?)@/gi;

const URL_SECRET_QUERY_RE =
  /([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|key|secret|password|passwd|pwd|auth|code|email|cookie|session|sig|signature|manage|manage_key|k|s)=)([^&#\s]+)/gi;

const URL_SECRET_FRAGMENT_RE =
  /(#(?:(?:[a-zA-Z0-9_-]+=)?[A-Za-z0-9._~+/=-]{12,}|(?:k|s|token|secret|key|code|auth)=[^&\s]+(?:&[^\s]*)?))/gi;

const MAX_DEPTH = 4;
const MAX_KEYS = 24;
const MAX_STRING_LEN = 512;

export function redactText(input: string): string {
  if (!input) return input;
  let out = input;
  out = out.replace(URL_USERINFO_RE, `$1${REDACTED}@`);
  out = out.replace(URL_SECRET_QUERY_RE, `$1${REDACTED}`);
  out = out.replace(URL_SECRET_FRAGMENT_RE, `#${REDACTED}`);
  out = out.replace(JWT_RE, REDACTED);
  out = out.replace(KNOWN_KEY_PREFIX_RE, REDACTED);
  out = out.replace(AUTH_SCHEME_RE, `$1 ${REDACTED}`);
  out = out.replace(COOKIE_HEADER_RE, `$1=${REDACTED}`);
  out = out.replace(KV_SECRET_RE, `$1${REDACTED}`);
  out = out.replace(EMAIL_RE, REDACTED);
  if (out.length > MAX_STRING_LEN) {
    out = out.slice(0, MAX_STRING_LEN) + '…';
  }
  return out;
}

export function redactUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const hasUserinfo = Boolean(parsed.username || parsed.password);
    parsed.username = '';
    parsed.password = '';
    const origin = hasUserinfo ? `${parsed.protocol}//${REDACTED}@${parsed.host}` : parsed.origin;
    const pathname = redactText(parsed.pathname);
    return `${origin}${pathname}`;
  } catch {
    return redactText(rawUrl);
  }
}

function isRequestLike(value: object): boolean {
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.method === 'string' &&
    (typeof rec.url === 'string' || typeof rec.path === 'string') &&
    typeof rec.headers === 'object' &&
    rec.headers !== null
  );
}

export function redactValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return '[Function]';

  if (value instanceof Error) {
    const name = value.name || 'Error';
    const message = redactText(value.message || '');
    return message ? `${name}: ${message}` : name;
  }

  if (value instanceof Date) return value.toISOString();
  if (value instanceof RegExp) return value.toString();
  if (value instanceof URL) return redactUrl(value.toString());
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return `[Binary ${value.byteLength}B]`;
  }

  if (typeof value !== 'object') return REDACTED;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Object]';
  seen.add(value);

  if (isRequestLike(value)) {
    const rec = value as Record<string, unknown>;
    const method = String(rec.method || 'REQ').toUpperCase();
    const rawTarget = typeof rec.path === 'string' ? rec.path : String(rec.url || '/');
    return `[Request ${method} ${redactUrl(rawTarget)}]`;
  }

  if (Array.isArray(value)) {
    const capped = value.slice(0, MAX_KEYS).map((item) => redactValue(item, depth + 1, seen));
    if (value.length > MAX_KEYS) capped.push(`…(+${value.length - MAX_KEYS})`);
    return capped;
  }

  const out: Record<string, unknown> = {};
  const keys = Object.keys(value as Record<string, unknown>);
  for (let i = 0; i < Math.min(keys.length, MAX_KEYS); i++) {
    const key = keys[i];
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = REDACTED;
    } else {
      out[key] = redactValue((value as Record<string, unknown>)[key], depth + 1, seen);
    }
  }
  if (keys.length > MAX_KEYS) {
    out._truncated = `+${keys.length - MAX_KEYS} keys`;
  }
  return out;
}

export function redactLogArgs(parts: unknown[]): unknown[] {
  return parts.map((part) => redactValue(part));
}

export function logError(prefix: string, ...parts: unknown[]): void {
  // eslint-disable-next-line no-console
  console.error(prefix, ...redactLogArgs(parts));
}

export function logWarn(prefix: string, ...parts: unknown[]): void {
  // eslint-disable-next-line no-console
  console.warn(prefix, ...redactLogArgs(parts));
}

export function logInfo(prefix: string, ...parts: unknown[]): void {
  // eslint-disable-next-line no-console
  console.info(prefix, ...redactLogArgs(parts));
}

export function logDebug(prefix: string, ...parts: unknown[]): void {
  // eslint-disable-next-line no-console
  console.debug(prefix, ...redactLogArgs(parts));
}
