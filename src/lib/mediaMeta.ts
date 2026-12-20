/**
 * Safe media MIME allowlists and display helpers for original-quality previews.
 * Active-content types (HTML, SVG, XML, JS) are never allowed inline.
 */

const IMAGE_MIME_RE = /^image\/(png|jpeg|gif|webp|avif|heic|heif|bmp)$/i;
const VIDEO_MIME_RE = /^video\/(mp4|webm|ogg|quicktime|x-m4v)$/i;
const AUDIO_MIME_RE = /^audio\/(mpeg|mp4|x-m4a|wav|x-wav|ogg|webm|flac|aac|opus)$/i;

function baseMime(mime?: string): string {
  return mime ? mime.split(';')[0].trim().toLowerCase() : '';
}

export function isPreviewableImageMime(mime?: string): boolean {
  return IMAGE_MIME_RE.test(baseMime(mime));
}

export function isPreviewableVideoMime(mime?: string): boolean {
  return VIDEO_MIME_RE.test(baseMime(mime));
}

export function isPreviewableAudioMime(mime?: string): boolean {
  return AUDIO_MIME_RE.test(baseMime(mime));
}

const FORMAT_MAP: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
  'image/heic': 'HEIC',
  'image/heif': 'HEIF',
  'image/avif': 'AVIF',
  'image/bmp': 'BMP',
  'image/svg+xml': 'SVG',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WebM',
  'video/ogg': 'OGV',
  'video/x-m4v': 'M4V',
  'audio/mpeg': 'MP3',
  'audio/mp4': 'M4A',
  'audio/x-m4a': 'M4A',
  'audio/wav': 'WAV',
  'audio/x-wav': 'WAV',
  'audio/ogg': 'OGG',
  'audio/webm': 'WebM',
  'audio/flac': 'FLAC',
  'audio/aac': 'AAC',
  'audio/opus': 'OPUS',
};

/** Human short format label from a MIME type, for original-file metadata readouts. */
export function shortMediaFormat(mime?: string): string {
  const base = baseMime(mime);
  if (!base) return '';
  if (FORMAT_MAP[base]) return FORMAT_MAP[base];
  const m = base.match(/^\w+\/(.+)$/);
  return m ? m[1].toUpperCase().slice(0, 8) : '';
}

/** Format media duration in seconds as m:ss or h:mm:ss. */
export function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/** Format decoded pixel dimensions as "W × H". */
export function formatMediaDimensions(w: number, h: number): string {
  return w > 0 && h > 0 ? `${w} × ${h}` : '';
}
