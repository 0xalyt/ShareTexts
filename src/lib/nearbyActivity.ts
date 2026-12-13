/** Lightweight landing-discovery activity signal for the connection machine.
 *  The full presence engine is lazy; this tiny mirror keeps the critical
 *  session runtime from importing invitations, parsing and retry logic merely
 *  to answer whether discovery is attached. */
let active = false;

export function setNearbyPresenceActive(value: boolean): void {
  active = value;
}

export function isNearbyPresenceActive(): boolean {
  return active;
}
