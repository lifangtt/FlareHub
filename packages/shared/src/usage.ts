/**
 * Free-plan usage of an account (`GET /api/usage`, read-only): what the account uses of the Workers Free, Pages, D1,
 * KV and R2 allowances, from the REST listings and the GraphQL Analytics API. Day quotas reset at 00:00 UTC, month
 * quotas on the 1st (UTC).
 */

export const USAGE_PRODUCTS = ['workers', 'pages', 'd1', 'kv', 'r2'] as const;
export type UsageProduct = (typeof USAGE_PRODUCTS)[number];

export type UsageUnit = 'count' | 'requests' | 'rows' | 'operations' | 'builds' | 'bytes';
/** `day` / `month`: since 00:00 UTC today / the 1st of the month; `total`: what exists now. */
export type UsagePeriod = 'day' | 'month' | 'total';

export interface UsageMetric {
  key: string;
  product: UsageProduct;
  /** English label; the web app shows its own translation of `key`. */
  label: string;
  /** Null when Cloudflare could not be read for this metric (see `error`). */
  used: number | null;
  quota: number;
  unit: UsageUnit;
  period: UsagePeriod;
  /** used / quota in percent, one decimal; null with `used`. */
  pct: number | null;
  error?: string;
}

export interface UsageInventoryItem {
  id: string;
  name: string;
}

export interface UsageInventory {
  workers: UsageInventoryItem[];
  pagesProjects: UsageInventoryItem[];
  d1Databases: UsageInventoryItem[];
  kvNamespaces: UsageInventoryItem[];
  r2Buckets: UsageInventoryItem[];
}

export interface UsageReport {
  /** ISO time the numbers were read. */
  syncedAt: string;
  account: { id: string; name: string };
  metrics: UsageMetric[];
  inventory: UsageInventory;
  /** Lists that could not be read, keyed like `inventory`; such a list is empty. */
  inventoryErrors: Partial<Record<keyof UsageInventory, string>>;
}
