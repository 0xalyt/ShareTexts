import { spaceApiBase } from './api';

/**
 * What this deployment can honestly promise a Space.
 *
 * OD-2 originally hid file affordances because R2 was off on the owner's
 * Cloudflare account (error 10042) and every upload would have ended in 503.
 * That is no longer the product truth: direct uploads now have DO-native
 * chunked storage. The Worker streams bytes into bounded Durable Object keys,
 * keeps exact per-space byte accounting, and enforces a 90 MiB per-file direct
 * cap plus a 256 MiB per-space budget for text and DO-backed file bytes; spaces still expire within 7 days.
 * DO storage is slower and costlier than R2, so multipart / larger files stay
 * unavailable until a bucket is bound — they are not quietly downgraded.
 *
 * The flag is still a build constant so the default copy is static: no request,
 * no layout that waits for one, and no flicker from "files" to "no files". The
 * Worker still answers `GET /space/capabilities`; that is the second lock, so a
 * stale or deliberately altered client cannot invent storage the server does
 * not actually have.
 */
export const FEATURE_SPACE_FILES = true;

export type SpaceCapabilities = { files: boolean };

export const NO_FILES: SpaceCapabilities = { files: false };

/** Server truth, for when the flag is on. Any failure is "no files": the
 *  honest default is the one that cannot disappoint. */
export async function readSpaceCapabilities(signal?: AbortSignal): Promise<SpaceCapabilities> {
  if (!FEATURE_SPACE_FILES) return NO_FILES;
  const base = spaceApiBase();
  if (!base) return NO_FILES;
  try {
    const res = await fetch(`${base}/space/capabilities`, { method: 'GET', signal });
    if (!res.ok) return NO_FILES;
    const data = (await res.json()) as Partial<SpaceCapabilities>;
    return { files: data.files === true };
  } catch {
    return NO_FILES;
  }
}
