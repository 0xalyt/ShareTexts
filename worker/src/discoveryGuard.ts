/** Adaptive proof-of-work policy for the public low-entropy discovery
 *  capabilities. Attempts precharge as possible misses and a real hit refunds
 *  exactly that charge, so steady pressure measures misses — never successful
 *  pairing traffic, and never attacker-controlled self-lookups. */
export type DiscoveryScope = 'room-code' | 'short-link' | 'space-code';

export interface DiscoveryScopeConfig {
  ipCapacity: number;
  ipRefillPerMinute: number;
  globalCapacity: number;
  globalRefillPerMinute: number;
  missWeight: number;
  minDifficulty: number;
  maxDifficulty: number;
}

export const DISCOVERY_PROOF_HEADER = 'x-discovery-proof';
export const DISCOVERY_PROOF_TTL_MS = 120_000;
export const DISCOVERY_IP_ROWS_MAX = 4096;

export const DISCOVERY_SCOPES: Record<DiscoveryScope, DiscoveryScopeConfig> = {
  'room-code': {
    ipCapacity: 8,
    ipRefillPerMinute: 2,
    globalCapacity: 80,
    globalRefillPerMinute: 30,
    missWeight: 4,
    minDifficulty: 16,
    maxDifficulty: 23,
  },
  'short-link': {
    ipCapacity: 12,
    ipRefillPerMinute: 3,
    globalCapacity: 120,
    globalRefillPerMinute: 60,
    missWeight: 3,
    minDifficulty: 15,
    maxDifficulty: 22,
  },
  'space-code': {
    ipCapacity: 15,
    ipRefillPerMinute: 4,
    globalCapacity: 180,
    globalRefillPerMinute: 90,
    missWeight: 2,
    minDifficulty: 14,
    maxDifficulty: 21,
  },
};

export interface DiscoveryProofChallenge {
  v: 1;
  scope: DiscoveryScope;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  difficulty: number;
  payload: string;
  signature: string;
}

export function isDiscoveryScope(value: unknown): value is DiscoveryScope {
  return value === 'room-code' || value === 'short-link' || value === 'space-code';
}

export function decayedDiscoveryLevel(level: number, updatedAt: number, refillPerMinute: number, now: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  const elapsed = Math.max(0, now - updatedAt);
  return Math.max(0, level - elapsed * refillPerMinute / 60_000);
}

export function requiredDiscoveryDifficulty(projectedLevel: number, capacity: number, config: DiscoveryScopeConfig): number {
  if (projectedLevel <= capacity) return 0;
  const span = Math.max(1, capacity * 2);
  const ratio = Math.min(1, (projectedLevel - capacity) / span);
  return Math.min(
    config.maxDifficulty,
    config.minDifficulty + Math.floor((config.maxDifficulty - config.minDifficulty) * ratio),
  );
}
