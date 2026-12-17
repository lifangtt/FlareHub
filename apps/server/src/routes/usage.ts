import { Hono } from 'hono';
import { requireAuth, requireCapability } from '../auth/session';
import type { AppEnv } from '../lib/http';
import { usageAccountFor, usageReport } from '../services/usage';

// ---------------------------------------------------------------------------------------
// Free-plan usage — `/api/usage` (read-only)
//
//   GET          { syncedAt, account, metrics, inventory, inventoryErrors }
//
// Read on demand: the web app refreshes it only when asked. Needs `asset:read` on the account it reports, the first
// account of the oldest active credential that the caller may read.
// ---------------------------------------------------------------------------------------

export const usageRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .use(requireCapability('asset:read'))
  .get('/', async (c) => c.json(await usageReport(await usageAccountFor(c.get('principal')))));
