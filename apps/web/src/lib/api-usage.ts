/** Free-plan usage API client (/api/usage, read-only), refreshed only on request. */
import type { UsageInventory, UsageMetric, UsageProduct, UsageReport } from '@flarehub/shared';
import { api } from './api';

export type { UsageInventory, UsageMetric, UsageProduct, UsageReport };

export const usageKeys = {
  all: ['usage'] as const,
};

export const usageApi = {
  report: (signal?: AbortSignal) => api<UsageReport>('/usage', { signal }),
};
