/**
 * Self-contained defensive log redaction helper for the standalone Quick Share
 * bridge CLI. Kept inside bridge/src so bridge/ stays independent of product
 * layers (enforced by scripts/verify-import-boundaries.mjs).
 */

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_RE =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|cookies|password|passwd|pwd|passphrase|secret|roomsecret|token|accesstoken|access_token|refreshtoken|refresh_token|idtoken|id_token|apikey|api_key|x-api-key|x-auth-token|x-manage-key|x-space-token|x-circle-signature|x-device-key|managekey|manage_key|privatekey|private_key|sessionid|session_id|sessiontoken|session_token|email|e-mail|body|rawbody|raw_body|requestbody|request_body|reqbody|payload|ciphertext|plaintext|text|p256dh|auth|headers|subscription|invitecode|invite_code|joincode|join_code|pincode|pin_code|vapid.*)$/i;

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

export function redactText(input) {
  if (typeof input !== 'string' || !input) return input;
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
  return out;
}

export function redactEventValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return redactText(value.message || value.name || 'Error');
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (depth >= 4) return '[Object]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 24).map((item) => redactEventValue(item, depth + 1, seen));
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    // Keep Quick Share's local sessionId identifier for correlation while
    // scrubbing credentials, PIN codes, cookies, emails, tokens, and bodies.
    if (key !== 'sessionId' && SENSITIVE_KEY_RE.test(key)) {
      out[key] = REDACTED;
    } else {
      out[key] = redactEventValue(item, depth + 1, seen);
    }
  }
  return out;
}
