export function canSystemShare(data: ShareData): boolean {
  const platform = globalThis.navigator;
  if (typeof platform?.share !== 'function' || typeof platform.canShare !== 'function') return false;
  try {
    return platform.canShare(data.files ? { files: data.files } : data);
  } catch {
    return false;
  }
}

export async function trySystemShare(data: ShareData): Promise<boolean> {
  if (!canSystemShare(data)) return false;
  try {
    await navigator.share(data);
    return true;
  } catch (error) {
    // A dismissed share is handled; don't copy or download behind the user's back.
    return (error as { name?: string } | null)?.name === 'AbortError';
  }
}
