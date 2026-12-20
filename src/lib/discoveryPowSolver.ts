import { Sha256Stream } from './sha256';

export interface DiscoveryChallenge {
  v: 1;
  scope: 'room-code' | 'short-link' | 'space-code';
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  difficulty: number;
  payload: string;
  signature: string;
}

export function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0;
  for (const byte of digest) {
    if (byte !== 0) return bits + Math.clz32(byte) - 24;
    bits += 8;
  }
  return bits;
}

/** Short slices keep the existing checking state responsive, including on
 * phones. This module is loaded only after the service asks for a proof. */
export async function solveDiscoveryProof(challenge: DiscoveryChallenge, signal?: AbortSignal): Promise<string> {
  const encoder = new TextEncoder();
  const prefix = encoder.encode(`${challenge.payload}|`);
  let sliceEnds = performance.now() + 8;
  for (let candidate = 0; ; candidate++) {
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    const solution = String(candidate);
    const hash = new Sha256Stream();
    hash.update(prefix);
    hash.update(encoder.encode(solution));
    if (leadingZeroBits(hash.final()) >= challenge.difficulty) return solution;
    if (performance.now() >= sliceEnds) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      sliceEnds = performance.now() + 8;
    }
  }
}
