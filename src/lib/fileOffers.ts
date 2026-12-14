import type { TransferCancelReason } from './transferShared';

/** Ephemeral file offers. No file bytes are kept here or persisted. */
export interface FileOffer {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  preview?: string;
}

/** @public — consumed by the relay-protocol test harness via dynamic module load. */
export interface PendingFileOffer extends FileOffer {
  sender: string;
  respond(accepted: boolean, reason?: TransferCancelReason): void;
}

let offers: PendingFileOffer[] = [];
// Metadata only: accommodate several full 20-file batches without allowing
// unbounded peer-supplied thumbnails to accumulate while a dialog is open.
export const MAX_PENDING_FILE_OFFERS = 128;
/** Time a receiver has to answer once the consent sheet is visible. */
export const FILE_OFFER_VISIBLE_MS = 120_000;
const listeners = new Set<() => void>();
let visibleLease: ReturnType<typeof setTimeout> | undefined;
const notify = () => listeners.forEach(listener => listener());
export const pendingFileOffers = () => offers;
export const subscribeFileOffers = (listener: () => void) => {
  listeners.add(listener);
  if (listeners.size === 1) armVisibleLease();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && visibleLease) {
      clearTimeout(visibleLease);
      visibleLease = undefined;
    }
  };
};

function armVisibleLease() {
  if (visibleLease) clearTimeout(visibleLease);
  visibleLease = undefined;
  const visible = offers[0];
  if (!visible || listeners.size === 0) return;
  // Only the presented sheet owns a lease. Offers queued behind it are not a
  // human choice yet, so wall-clock expiry must not silently consume them.
  visibleLease = setTimeout(() => {
    if (offers[0]?.transferId === visible.transferId) visible.respond(false, 'expired');
  }, FILE_OFFER_VISIBLE_MS);
}

/** @public — consumed by the relay-protocol test harness via dynamic module load. */
export function addFileOffer(offer: PendingFileOffer) {
  if (offers.some(item => item.transferId === offer.transferId)) return;
  if (offers.length >= MAX_PENDING_FILE_OFFERS) { offer.respond(false); return; }
  const wasEmpty = offers.length === 0;
  offers = [...offers, offer];
  if (wasEmpty) armVisibleLease();
  notify();
}

export function removeFileOffer(transferId: string) {
  const wasVisible = offers[0]?.transferId === transferId;
  const next = offers.filter(offer => offer.transferId !== transferId);
  if (next.length === offers.length) return;
  offers = next;
  if (wasVisible) armVisibleLease();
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
