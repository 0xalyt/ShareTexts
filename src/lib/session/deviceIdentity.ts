/**
 * Device naming and identity. Extracted verbatim from SessionContext
 * (Round 03); semantics unchanged.
 */

export const DEVICE_NAME_KEY = 'sharetext.deviceName';

/** The platform-based default name, ignoring anything the user set. Used to
 *  tell "still an unedited default" apart from a deliberate (even identical)
 *  rename — auto-disambiguation must never touch a user's choice. */
export function platformDefaultName(): string {
  if (typeof navigator === 'undefined') return 'Device';
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'MacBook';
  if (/Linux/i.test(ua)) return 'Linux PC';
  return 'Device';
}

/** Names the FIRST-EVER defaults used before the product dropped the
 *  "Guest" prefix. A device that stored one of these keeps an outdated
 *  label forever unless it is migrated — every device that still shows
 *  one gets the modern, recognizable default instead. A user's custom
 *  name never matches these patterns, so renames are respected. */
const LEGACY_DEFAULT_NAMES = /^(Guest Device|Guest iPhone|Guest iPad|Guest Android|Guest Windows PC|Guest MacBook|Guest Linux|Unnamed device)$/;

export function guessDeviceName(): string {
  const stored = localStorage.getItem(DEVICE_NAME_KEY);
  if (stored) return stored;
  return platformDefaultName();
}

/** When the platform exposes an exact model but the stored name is still the
 *  generic default ("Android Phone"), promote the model so Nearby peers read
 *  a recognizable label. Deliberate renames are never touched. */
export function promoteDeviceNameIfModelDetected(model: string): string | null {
  const trimmed = model.trim();
  if (!trimmed || typeof localStorage === 'undefined') return null;
  try {
    const current = localStorage.getItem(DEVICE_NAME_KEY) ?? guessDeviceName();
    if (!isAutoManagedDeviceName(current)) return null;
    if (current.toLowerCase() === trimmed.toLowerCase()) return null;
    localStorage.setItem(DEVICE_NAME_KEY, trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

/** One mount hook: seed legacy names, then promote an detected exact model
 *  when the stored label is still the generic platform default. */
export function bootstrapDeviceIdentityFromProfile(applyName: (name: string) => void): () => void {
  const migrated = ensureDeviceNameSeeded();
  if (migrated) applyName(migrated);
  let active = true;
  void import('../deviceProfile').then(({ detectLocalDeviceProfileAsync }) =>
    detectLocalDeviceProfileAsync().then(profile => {
      if (!active) return;
      const promoted = promoteDeviceNameIfModelDetected(profile.model);
      if (promoted) applyName(promoted);
    }),
  ).catch(() => {});
  return () => { active = false; };
}

/** One-time identity bootstrap: persist the platform-guessed name so every
 *  surface agrees, and migrate legacy "Guest …" defaults to the modern one.
 *  Returns the (possibly migrated) name to seed into session state. */
export function ensureDeviceNameSeeded(): string | null {
  try {
    if (!localStorage.getItem(DEVICE_NAME_KEY)) {
      const guess = guessDeviceName();
      localStorage.setItem(DEVICE_NAME_KEY, guess);
      return null; // state already carries the guess — nothing to sync
    }
    const current = localStorage.getItem(DEVICE_NAME_KEY);
    if (current && LEGACY_DEFAULT_NAMES.test(current)) {
      const modern = guessDeviceName();
      localStorage.setItem(DEVICE_NAME_KEY, modern);
      return modern; // caller syncs React state to the migration
    }
  } catch { /* private mode */ }
  return null;
}

/** Marker for names THIS PRODUCT assigned during auto-disambiguation
 *  ("Windows PC 2"). A bare default like "Windows PC" is auto-managed by
 *  definition, but a numbered variant is indistinguishable from a user's
 *  deliberate choice without a witness — this key is that witness. The user
 *  rename path clears it, so a deliberate name is never re-disambiguated. */
export const DEVICE_NAME_AUTO_KEY = 'sharetext.deviceNameAuto';

export function markDeviceNameAuto(): void {
  try { localStorage.setItem(DEVICE_NAME_AUTO_KEY, '1'); } catch { /* private mode */ }
}

export function clearDeviceNameAuto(): void {
  try { localStorage.removeItem(DEVICE_NAME_AUTO_KEY); } catch { /* private mode */ }
}

/** True when the name is one the product itself may adjust: either the
 *  unedited platform default, or a numbered variant the auto-disambiguator
 *  assigned (witnessed by DEVICE_NAME_AUTO_KEY) on this same platform.
 *  Anything else is a deliberate user rename and must be left alone. */
export function isAutoManagedDeviceName(name: string): boolean {
  const base = platformDefaultName();
  if (name === base) return true;
  try {
    if (!localStorage.getItem(DEVICE_NAME_AUTO_KEY)) return false;
  } catch { return false; }
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^' + escaped + ' \\d+$').test(name);
}
