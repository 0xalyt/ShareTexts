import { SPACE_CREDS_KEY } from './constants';
import type { SpaceCreds } from './types';

/** Recently opened spaces (newest first), for the landing-page re-entry.
 *  Kept separate from the Space API client: reading three localStorage rows
 *  must not pull upload, credential and signing machinery into first load. */
export function recentSpaces(): Array<{ spaceId: string; name: string; expiresAt: number; isCreator: boolean }> {
  let map: Record<string, SpaceCreds> = {};
  try {
    const raw = localStorage.getItem(SPACE_CREDS_KEY);
    map = raw ? JSON.parse(raw) as Record<string, SpaceCreds> : {};
  } catch {
    return [];
  }
  return Object.entries(map)
    .filter(([, r]) => Date.now() < r.expiresAt)
    .sort((a, b) => b[1].lastOpen - a[1].lastOpen)
    .slice(0, 3)
    .map(([spaceId, r]) => ({
      spaceId,
      name: r.name,
      expiresAt: r.expiresAt,
      isCreator: r.v === 2 ? !!r.isCreator : !!r.manageKey,
    }));
}
