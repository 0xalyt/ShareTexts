/**
 * objectUrlBlobs — the backing Blob for object URLs this app creates.
 *
 * A blob: URL is opaque to synchronous DOM APIs. Web Share, however, must be
 * called inside the tap's transient-activation window, so "fetch the blob back
 * first" is the wrong default for bytes we already handed to the browser.
 * Remembering the backing Blob here lets the share path build its File object
 * synchronously. The registry is not a cache of bytes: the object URL already
 * keeps the same Blob alive, and revoking the URL forgets it here too.
 */

const blobsByObjectUrl = new Map<string, Blob>();

export function createTrackedObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  blobsByObjectUrl.set(url, blob);
  return url;
}

export function revokeTrackedObjectUrl(url: string): void {
  blobsByObjectUrl.delete(url);
  URL.revokeObjectURL(url);
}

export function blobForTrackedObjectUrl(url: string | undefined): Blob | undefined {
  return url ? blobsByObjectUrl.get(url) : undefined;
}
