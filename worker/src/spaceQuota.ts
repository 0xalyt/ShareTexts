import type { Env } from './types';

/** Aggregate Temporary Spaces quotas. Per-space caps bound one object; these
 *  bound what one source IP and the whole deployment can keep across spaces.
 *  DO and R2 bytes are separate lanes because their cost/scarcity models are
 *  different, while logical item rows share one object-count budget. */
export interface SpaceQuotaLimits {
  ipDoBytes: number;
  globalDoBytes: number;
  ipR2Bytes: number;
  globalR2Bytes: number;
  ipItems: number;
  globalItems: number;
}

const SPACE_QUOTA_DEFAULTS: SpaceQuotaLimits = {
  ipDoBytes: 512 * 1024 * 1024,
  globalDoBytes: 4 * 1024 * 1024 * 1024,
  ipR2Bytes: 64 * 1024 * 1024 * 1024,
  globalR2Bytes: 256 * 1024 * 1024 * 1024,
  ipItems: 1000,
  globalItems: 50_000,
};

/** Central leases outlive the space boundary briefly. That backstop releases
 *  quota even when a space object is evicted or a best-effort cleanup callback
 *  is lost, without pretending bytes vanish exactly at expiry. */
export const SPACE_QUOTA_LEASE_GRACE_MS = 60 * 60 * 1000;
export const SPACE_QUOTA_CHARGE_MAX = 512 * 1024 * 1024;
export const SPACE_QUOTA_EXPIRY_PAGE = 100;
export const SPACE_QUOTA_VERSION = 1;

export type SpaceQuotaStorage = 'do' | 'r2';

export interface SpaceQuotaTotals {
  doBytes: number;
  r2Bytes: number;
  items: number;
  updatedAt: number;
}

export interface SpaceQuotaLease {
  spaceId: string;
  itemId: string;
  ownerKey: string;
  storage: SpaceQuotaStorage;
  bytes: number;
  items: 1;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

function positiveInteger(raw: unknown, fallback: number): number {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** Deployment overrides are integers represented as strings by the Worker
 *  environment. Invalid or absent values fall back rather than weakening the
 *  breaker silently to zero or NaN. */
export function spaceQuotaLimits(env: Env): SpaceQuotaLimits {
  return {
    ipDoBytes: positiveInteger(env.SPACE_QUOTA_IP_DO_BYTES, SPACE_QUOTA_DEFAULTS.ipDoBytes),
    globalDoBytes: positiveInteger(env.SPACE_QUOTA_GLOBAL_DO_BYTES, SPACE_QUOTA_DEFAULTS.globalDoBytes),
    ipR2Bytes: positiveInteger(env.SPACE_QUOTA_IP_R2_BYTES, SPACE_QUOTA_DEFAULTS.ipR2Bytes),
    globalR2Bytes: positiveInteger(env.SPACE_QUOTA_GLOBAL_R2_BYTES, SPACE_QUOTA_DEFAULTS.globalR2Bytes),
    ipItems: positiveInteger(env.SPACE_QUOTA_IP_ITEMS, SPACE_QUOTA_DEFAULTS.ipItems),
    globalItems: positiveInteger(env.SPACE_QUOTA_GLOBAL_ITEMS, SPACE_QUOTA_DEFAULTS.globalItems),
  };
}

export function spaceQuotaLeaseKey(spaceId: string, itemId: string): string {
  return `sq:lease:${spaceId}:${itemId}`;
}

export function spaceQuotaExpiryKey(spaceId: string, itemId: string, expiresAt: number): string {
  return `sq:exp:${String(expiresAt).padStart(15, '0')}:${spaceId}:${itemId}`;
}
