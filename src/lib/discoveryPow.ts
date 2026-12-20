import type { DiscoveryChallenge } from './discoveryPowSolver';

function isChallenge(value: unknown, scope: DiscoveryChallenge['scope']): value is DiscoveryChallenge {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<DiscoveryChallenge>;
  return c.v === 1 && c.scope === scope
    && typeof c.nonce === 'string' && c.nonce.length > 0 && c.nonce.length <= 256
    && typeof c.signature === 'string' && c.signature.length > 0 && c.signature.length <= 256
    && typeof c.payload === 'string' && c.payload.length > 0 && c.payload.length <= 2048
    && Number.isInteger(c.difficulty) && c.difficulty! >= 1 && c.difficulty! <= 23
    && Number.isFinite(c.issuedAt) && Number.isFinite(c.expiresAt)
    && c.expiresAt! > Date.now() && c.expiresAt! > c.issuedAt!
    && c.expiresAt! - c.issuedAt! <= 120_000;
}

/** The four public discovery requests share the existing service protocol.
 * Proofs belong to ONE request/round, never storage or a shared cache. */
export async function discoveryFetch(scope: DiscoveryChallenge['scope'], url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const cancel = () => controller.abort(init.signal?.reason);
  init.signal?.addEventListener('abort', cancel, { once: true });
  if (init.signal?.aborted) cancel();
  // Network stalls stay bounded to ten seconds. Valid work gets its published
  // lifetime, capped at two minutes overall; the caller can still cancel it.
  const deadline = Date.now() + 120_000;
  const timedOut = () => controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  let timer = setTimeout(timedOut, 10_000);
  const armTimeout = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(timedOut, Math.max(0, Math.min(ms, deadline - Date.now())));
  };
  try {
    let response = await fetch(url, { ...init, signal: controller.signal });
    for (let round = 0; response.status === 428 && round < 3; round++) {
      let challenge: unknown;
      try { challenge = (await response.clone().json())?.proofOfWork; }
      catch {
        if (controller.signal.aborted) throw controller.signal.reason;
        return response;
      }
      if (!isChallenge(challenge, scope)) return response;
      armTimeout(challenge.expiresAt - Date.now());
      const { solveDiscoveryProof } = await import('./discoveryPowSolver');
      const solution = await solveDiscoveryProof(challenge, controller.signal);
      const bytes = new TextEncoder().encode(JSON.stringify({ challenge, solution }));
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const headers = new Headers(init.headers);
      headers.set('x-discovery-proof', btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
      armTimeout(10_000);
      response = await fetch(url, { ...init, headers, signal: controller.signal });
    }
    return response;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', cancel);
  }
}
