import type { ChatMessage } from '../types';
import { sanitizeFilename } from './utils';
import { pureLinkUrl } from './linkUrl';
import { SavedStoreError, savedOriginKey, type SavedItemDraft } from './savedStore';

export async function draftFromMessage(msg: ChatMessage): Promise<SavedItemDraft> {
  const originKey = savedOriginKey(msg);
  const createdAt = Number.isFinite(msg.timestamp) ? msg.timestamp : Date.now();
  const sender = msg.sender;

  const a = msg.attachment;
  if (a) {
    // Bytes only exist once the transfer is complete AND an object URL is
    // still around (a restored-but-lost file has none — nothing to save).
    if (a.status !== 'complete' || !a.url) {
      throw new SavedStoreError('failed', 'attachment bytes are not available');
    }
    let blob: Blob;
    try {
      const res = await fetch(a.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blob = await res.blob();
    } catch {
      throw new SavedStoreError('failed', 'could not copy attachment bytes');
    }
    if (blob.size === 0) {
      throw new SavedStoreError('failed', 'attachment is empty');
    }
    const caption = (msg.text || '').trim();
    return {
      originKey,
      kind: a.type === 'image' ? 'image' : 'file',
      createdAt,
      sender,
      text: caption || undefined,
      filename: a.name ? sanitizeFilename(a.name) : undefined,
      mimeType: a.mimeType || blob.type || undefined,
      size: typeof a.size === 'number' && a.size > 0 ? a.size : blob.size,
      blob,
    };
  }

  const text = msg.text ?? '';
  const url = pureLinkUrl(text);
  if (url) {
    let host = '';
    try { host = new URL(url).hostname; } catch { /* sanitizeUrl already vetted it */ }
    return { originKey, kind: 'link', createdAt, sender, text: text.trim(), url, host };
  }
  if (!text.trim()) {
    throw new SavedStoreError('failed', 'nothing to save');
  }
  return { originKey, kind: 'text', createdAt, sender, text };
}
