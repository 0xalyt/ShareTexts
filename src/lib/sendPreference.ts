/** Explicit entry actions and the Send tabs share one session preference. */
export type SendSegment = 'code' | 'qr' | 'link';
const KEY = 'sharetext.sendSegment';
let current: SendSegment | undefined;

export function readSendSegment(): SendSegment | undefined {
  if (current) return current;
  try {
    const saved = sessionStorage.getItem(KEY);
    if (saved === 'code' || saved === 'qr' || saved === 'link') return saved;
  } catch { /* unavailable storage keeps the normal device default */ }
  return undefined;
}

export function rememberSendSegment(segment: SendSegment) {
  current = segment; // an explicit action still works when storage is full
  try { sessionStorage.setItem(KEY, segment); } catch { /* private mode */ }
}
