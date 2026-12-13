/** In-memory device-name override used when persistent storage rejects a
 *  rename (private browsing/quota). Null means storage is authoritative. */
let deviceNameOverride: string | null = null;

export function setDeviceNameOverride(name: string | null): void {
  deviceNameOverride = name;
}

export function getDeviceNameOverride(): string | null {
  return deviceNameOverride;
}
