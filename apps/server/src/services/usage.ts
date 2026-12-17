import type { UsageInventory, UsageInventoryItem, UsageMetric, UsagePeriod, UsageProduct, UsageReport, UsageUnit } from '@flarehub/shared';
import type { AuthPrincipal } from '../auth/rbac';
import { hasCapability } from '../auth/rbac';
import { cfFetch, cfFetchAll, cfGraphql, CloudflareApiError } from '../cloudflare/client';
import { RateLimitExceededError } from '../cloudflare/rate-limiter';
import { sqlite } from '../db';
import { ApiError } from '../lib/errors';
import { log } from '../lib/log';
import { accountPath, resolveAccountFor, type AccountContext } from './dev-platform';

/**
 * Free-plan usage of one account, read on demand (`GET /api/usage`): resource counts from the REST listings and
 * today's / this month's operations from the GraphQL Analytics API. Every metric is read on its own, so one dataset
 * the token may not read (or a Cloudflare failure) leaves that metric `used: null` with an `error` instead of
 * failing the page.
 *
 * The account is the first one reachable through the oldest active credential that the caller may read.
 */

const GIB = 1024 ** 3;

/** Free-plan allowances (Workers Free, Pages Free, D1/KV/R2 free tiers). GB means 2^30 bytes, as Cloudflare bills. */
export const FREE_QUOTAS = {
  'workers.scripts': 100,
  'workers.requests': 100_000,
  'pages.projects': 100,
  'pages.builds': 500,
  'd1.databases': 10,
  'd1.storage': 5 * GIB,
  'd1.rowsRead': 5_000_000,
  'd1.rowsWritten': 100_000,
  'kv.reads': 100_000,
  'kv.writes': 1_000,
  'kv.deletes': 1_000,
  'kv.lists': 1_000,
  'r2.storage': 10 * GIB,
  'r2.classA': 1_000_000,
  'r2.classB': 10_000_000,
} as const;

export type UsageKey = keyof typeof FREE_QUOTAS;

const DEFINITIONS: Record<UsageKey, { product: UsageProduct; label: string; unit: UsageUnit; period: UsagePeriod }> = {
  'workers.scripts': { product: 'workers', label: 'Worker scripts', unit: 'count', period: 'total' },
  'workers.requests': { product: 'workers', label: 'Worker requests', unit: 'requests', period: 'day' },
  'pages.projects': { product: 'pages', label: 'Pages projects', unit: 'count', period: 'total' },
  'pages.builds': { product: 'pages', label: 'Pages builds', unit: 'builds', period: 'month' },
  'd1.databases': { product: 'd1', label: 'D1 databases', unit: 'count', period: 'total' },
  'd1.storage': { product: 'd1', label: 'D1 storage', unit: 'bytes', period: 'total' },
  'd1.rowsRead': { product: 'd1', label: 'D1 rows read', unit: 'rows', period: 'day' },
  'd1.rowsWritten': { product: 'd1', label: 'D1 rows written', unit: 'rows', period: 'day' },
  'kv.reads': { product: 'kv', label: 'KV reads', unit: 'operations', period: 'day' },
  'kv.writes': { product: 'kv', label: 'KV writes', unit: 'operations', period: 'day' },
  'kv.deletes': { product: 'kv', label: 'KV deletes', unit: 'operations', period: 'day' },
  'kv.lists': { product: 'kv', label: 'KV lists', unit: 'operations', period: 'day' },
  'r2.storage': { product: 'r2', label: 'R2 storage', unit: 'bytes', period: 'total' },
  'r2.classA': { product: 'r2', label: 'R2 Class A operations', unit: 'operations', period: 'month' },
  'r2.classB': { product: 'r2', label: 'R2 Class B operations', unit: 'operations', period: 'month' },
};

/** Percentage of the quota used, one decimal; null when the usage is unknown. */
export function usagePct(used: number | null, quota: number): number | null {
  if (used === null || !(quota > 0)) return null;
  return Math.round((used / quota) * 1000) / 10;
}

/** One metric row: the usage (or the error that kept it unknown) against its free allowance. */
export function usageMetric(key: UsageKey, used: number | null, error?: string): UsageMetric {
  const quota = FREE_QUOTAS[key];
  return {
    key, ...DEFINITIONS[key], used, quota, pct: usagePct(used, quota),
    ...(used === null ? { error: error ?? 'Not available' } : {}),
  };
}

/** What a failed read tells the client: Cloudflare's (already sanitized) message, never an internal one. */
function failureText(err: unknown): string {
  if (err instanceof CloudflareApiError) return `Cloudflare API error: ${err.message}`;
  if (err instanceof RateLimitExceededError) return err.message;
  if (err instanceof ApiError) return err.message;
  log.warn('Usage read failed:', err);
  return 'Could not read from Cloudflare';
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: string };
const settle = <T>(promise: Promise<T>): Promise<Settled<T>> =>
  promise.then((value) => ({ ok: true as const, value }), (err) => ({ ok: false as const, error: failureText(err) }));

type Raw = Record<string, unknown>;
const obj = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {});
const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const item = (id: string | null, name: string | null): UsageInventoryItem | null => (name ? { id: id ?? name, name } : null);
const items = (list: Array<UsageInventoryItem | null>) =>
  list.filter((entry): entry is UsageInventoryItem => entry !== null).sort((a, b) => a.name.localeCompare(b.name));

// =======================================================================================
// Account
// =======================================================================================

interface CandidateRow { cf_account_id: string }

/** The first account of the oldest active credential the principal may read. */
export async function usageAccountFor(principal: AuthPrincipal): Promise<AccountContext> {
  const rows = sqlite
    .query<CandidateRow, []>(
      `SELECT a.cf_account_id
         FROM cf_credentials c JOIN cf_accounts a ON a.credential_id = c.id
        WHERE c.status = 'active' AND (c.auth_type != 'account_token' OR c.account_id_hint = a.cf_account_id)
        ORDER BY c.created_at, c.id, a.name, a.cf_account_id`
    )
    .all();
  const first = rows.find((row) => hasCapability(principal, 'asset:read', { cfAccountId: row.cf_account_id }));
  if (!first) throw new ApiError(404, 'No active Cloudflare credential with an account you can read');
  return resolveAccountFor(principal, first.cf_account_id, 'asset:read');
}

// =======================================================================================
// REST inventory
// =======================================================================================

async function listWorkers(ctx: AccountContext) {
  const res = await cfFetch<unknown[]>(ctx.auth, accountPath(ctx, '/workers/scripts'), { priority: ctx.priority });
  return items(arr(res.result).map((raw) => item(str(obj(raw).id), str(obj(raw).id))));
}

async function listPagesProjects(ctx: AccountContext) {
  // `per_page` maximum is 10; 100 projects is the free allowance.
  const raw = await cfFetchAll<Raw>(ctx.auth, accountPath(ctx, '/pages/projects'), { priority: ctx.priority, perPage: 10, maxPages: 50 });
  return items(raw.map((p) => item(str(p.id), str(p.name))));
}

async function listD1(ctx: AccountContext) {
  const raw = await cfFetchAll<Raw>(ctx.auth, accountPath(ctx, '/d1/database'), { priority: ctx.priority, perPage: 100, maxPages: 20 });
  return { databases: items(raw.map((d) => item(str(d.uuid), str(d.name)))), bytes: raw.reduce((sum, d) => sum + num(d.file_size), 0) };
}

async function listKv(ctx: AccountContext) {
  const raw = await cfFetchAll<Raw>(ctx.auth, accountPath(ctx, '/storage/kv/namespaces'), { priority: ctx.priority, perPage: 100, maxPages: 50 });
  return items(raw.map((n) => item(str(n.id), str(n.title))));
}

async function listR2(ctx: AccountContext) {
  const names: Array<UsageInventoryItem | null> = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await cfFetch<{ buckets?: unknown[] }>(ctx.auth, accountPath(ctx, '/r2/buckets'), {
      priority: ctx.priority, query: { per_page: 1000, cursor },
    });
    names.push(...arr(res.result?.buckets).map((b) => item(null, str(obj(b).name))));
    cursor = str((res.result_info as Raw | undefined)?.cursor) ?? undefined;
    if (!cursor) break;
  }
  return items(names);
}

/**
 * Pages builds since `since`: deployments Cloudflare built from a connected Git repository. Direct Upload
 * deployments (`ad_hoc`) build nothing and do not count against the monthly build allowance. Deployments come
 * newest first, so reading a project stops at the first one older than `since`.
 */
async function countPagesBuilds(ctx: AccountContext, projects: UsageInventoryItem[], since: number): Promise<number> {
  const perPage = 25;
  const countProject = async (project: UsageInventoryItem) => {
    let count = 0;
    for (let page = 1; page <= 20; page++) {
      const res = await cfFetch<unknown[]>(ctx.auth, accountPath(ctx, `/pages/projects/${encodeURIComponent(project.name)}/deployments`), {
        priority: ctx.priority, query: { page, per_page: perPage },
      });
      const batch = arr(res.result).map(obj);
      let older = false;
      for (const deployment of batch) {
        const created = Date.parse(str(deployment.created_on) ?? '');
        if (!(created >= since)) { older = true; continue; }
        if (str(obj(deployment.deployment_trigger).type) !== 'ad_hoc') count++;
      }
      const totalPages = res.result_info?.total_pages;
      if (older || batch.length < perPage || (totalPages !== undefined && page >= totalPages)) break;
    }
    return count;
  };
  // A few projects at a time keeps a large account inside the rate limit.
  let total = 0;
  for (let at = 0; at < projects.length; at += 4) {
    total += (await Promise.all(projects.slice(at, at + 4).map(countProject))).reduce((a, b) => a + b, 0);
  }
  return total;
}

// =======================================================================================
// GraphQL analytics
// =======================================================================================

/** R2 operation classes (developers.cloudflare.com/r2/pricing/#class-a-operations); deletes and aborts are free. */
export const R2_CLASS_A = new Set([
  'ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject', 'CompleteMultipartUpload', 'CreateMultipartUpload',
  'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart', 'UploadPartCopy', 'ListParts',
  'PutBucketEncryption', 'PutBucketCors', 'PutBucketLifecycleConfiguration',
]);
export const R2_CLASS_B = new Set([
  'HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors',
  'GetBucketLifecycleConfiguration',
]);

const accountQuery = (name: string, args: string, body: string) => `query FlarehubUsage${name}($accountTag: string, ${args}) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      ${body}
    }
  }
}`;

const WORKERS_QUERY = accountQuery('Workers', '$since: Time, $until: Time',
  'rows: workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until }) { sum { requests } }');
const KV_QUERY = accountQuery('Kv', '$since: Time, $until: Time',
  'rows: kvOperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until }) { sum { requests } dimensions { actionType } }');
const D1_QUERY = accountQuery('D1', '$sinceDate: Date, $untilDate: Date',
  'rows: d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $sinceDate, date_leq: $untilDate }) { sum { rowsRead rowsWritten } }');
const R2_OPS_QUERY = accountQuery('R2Ops', '$since: Time, $until: Time',
  'rows: r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until }) { sum { requests } dimensions { actionType } }');
const R2_STORAGE_QUERY = accountQuery('R2Storage', '$since: Time, $until: Time',
  'rows: r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until }, orderBy: [datetime_DESC]) { max { payloadSize metadataSize } dimensions { bucketName datetime } }');

type Group = { sum?: Raw; max?: Raw; dimensions?: Raw };

/** The rows of one account dataset; an account without any data answers no rows. */
async function datasetRows(ctx: AccountContext, query: string, variables: Record<string, unknown>): Promise<Group[]> {
  const data = await cfGraphql<{ viewer?: { accounts?: Array<{ rows?: Group[] }> } }>(
    ctx.auth, query, { accountTag: ctx.cfAccountId, ...variables }, { priority: ctx.priority });
  return arr(data.viewer?.accounts?.[0]?.rows) as Group[];
}

const sumOf = (rows: Group[], field: string, match: (row: Group) => boolean = () => true) =>
  rows.filter(match).reduce((total, row) => total + num(obj(row.sum)[field]), 0);
const action = (row: Group) => str(obj(row.dimensions).actionType) ?? '';

/** Latest stored bytes per bucket (rows come newest first), summed. */
function r2StoredBytes(rows: Group[]): number {
  const seen = new Set<string>();
  let total = 0;
  for (const row of rows) {
    const bucket = str(obj(row.dimensions).bucketName) ?? '';
    if (seen.has(bucket)) continue;
    seen.add(bucket);
    total += num(obj(row.max).payloadSize) + num(obj(row.max).metadataSize);
  }
  return total;
}

// =======================================================================================
// Report
// =======================================================================================

export async function usageReport(ctx: AccountContext, now = new Date()): Promise<UsageReport> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const until = now.toISOString();
  const today = { since: dayStart.toISOString(), until };
  const month = { since: monthStart.toISOString(), until };
  const date = (value: Date) => value.toISOString().slice(0, 10);

  const pagesList = settle(listPagesProjects(ctx));
  const [workers, pages, d1, kv, r2, builds, workerRows, kvRows, d1Rows, r2OpsRows, r2StorageRows] = await Promise.all([
    settle(listWorkers(ctx)),
    pagesList,
    settle(listD1(ctx)),
    settle(listKv(ctx)),
    settle(listR2(ctx)),
    pagesList.then((list) => (list.ok ? settle(countPagesBuilds(ctx, list.value, monthStart.getTime())) : list)),
    settle(datasetRows(ctx, WORKERS_QUERY, today)),
    settle(datasetRows(ctx, KV_QUERY, today)),
    settle(datasetRows(ctx, D1_QUERY, { sinceDate: date(dayStart), untilDate: date(now) })),
    settle(datasetRows(ctx, R2_OPS_QUERY, month)),
    // Storage is sampled; the last two days always hold the latest sample of every bucket that has data.
    settle(datasetRows(ctx, R2_STORAGE_QUERY, { since: new Date(now.getTime() - 2 * 86_400_000).toISOString(), until })),
  ]);

  const metric = <T>(key: UsageKey, source: Settled<T>, read: (value: T) => number) =>
    source.ok ? usageMetric(key, read(source.value)) : usageMetric(key, null, source.error);

  const metrics: UsageMetric[] = [
    metric('workers.scripts', workers, (list) => list.length),
    metric('workers.requests', workerRows, (rows) => sumOf(rows, 'requests')),
    metric('pages.projects', pages, (list) => list.length),
    metric('pages.builds', builds, (count) => count),
    metric('d1.databases', d1, (value) => value.databases.length),
    metric('d1.storage', d1, (value) => value.bytes),
    metric('d1.rowsRead', d1Rows, (rows) => sumOf(rows, 'rowsRead')),
    metric('d1.rowsWritten', d1Rows, (rows) => sumOf(rows, 'rowsWritten')),
    metric('kv.reads', kvRows, (rows) => sumOf(rows, 'requests', (row) => action(row) === 'read')),
    metric('kv.writes', kvRows, (rows) => sumOf(rows, 'requests', (row) => action(row) === 'write')),
    metric('kv.deletes', kvRows, (rows) => sumOf(rows, 'requests', (row) => action(row) === 'delete')),
    metric('kv.lists', kvRows, (rows) => sumOf(rows, 'requests', (row) => action(row) === 'list')),
    metric('r2.storage', r2StorageRows, r2StoredBytes),
    metric('r2.classA', r2OpsRows, (rows) => sumOf(rows, 'requests', (row) => R2_CLASS_A.has(action(row)))),
    metric('r2.classB', r2OpsRows, (rows) => sumOf(rows, 'requests', (row) => R2_CLASS_B.has(action(row)))),
  ];

  const inventoryErrors: UsageReport['inventoryErrors'] = {};
  const list = <T>(name: keyof UsageInventory, source: Settled<T>, read: (value: T) => UsageInventoryItem[]) => {
    if (source.ok) return read(source.value);
    inventoryErrors[name] = source.error;
    return [];
  };
  const inventory: UsageInventory = {
    workers: list('workers', workers, (value) => value),
    pagesProjects: list('pagesProjects', pages, (value) => value),
    d1Databases: list('d1Databases', d1, (value) => value.databases),
    kvNamespaces: list('kvNamespaces', kv, (value) => value),
    r2Buckets: list('r2Buckets', r2, (value) => value),
  };

  return { syncedAt: now.toISOString(), account: { id: ctx.cfAccountId, name: ctx.name }, metrics, inventory, inventoryErrors };
}
