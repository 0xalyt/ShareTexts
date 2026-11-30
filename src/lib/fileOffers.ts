/** Ephemeral file offers. No file bytes are kept here or persisted. */
export interface FileOffer {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  preview?: string;
}

export interface PendingFileOffer extends FileOffer {
  sender: string;
  respond(accepted: boolean): void;
}

let offers: PendingFileOffer[] = [];
// Metadata only: accommodate several full 20-file batches without allowing
// unbounded peer-supplied thumbnails to accumulate while a dialog is open.
export const MAX_PENDING_FILE_OFFERS = 128;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
export const pendingFileOffers = () => offers;
export const subscribeFileOffers = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function addFileOffer(offer: PendingFileOffer) {
  if (offers.some(item => item.transferId === offer.transferId)) return;
  if (offers.length >= MAX_PENDING_FILE_OFFERS) { offer.respond(false); return; }
  offers = [...offers, offer];
  notify();
}

export function removeFileOffer(transferId: string) {
  const next = offers.filter(offer => offer.transferId !== transferId);
  if (next.length === offers.length) return;
  offers = next;
  notify();
}

/** Only a small raster data URL is ever displayed, never a peer's URL/SVG. */
export function safeFilePreview(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 32_000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value) ? value : undefined;
}

export async function filePreview(file: File): Promise<string | undefined> {
  if (!file.type.startsWith('image/') || file.size > 20 * 1024 * 1024 || typeof createImageBitmap !== 'function') return;
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: 240, resizeQuality: 'low' });
    try {
      const ratio = Math.min(1, 240 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return safeFilePreview(canvas.toDataURL('image/jpeg', 0.65));
    } finally { bitmap.close(); }
  } catch { return; }
}
