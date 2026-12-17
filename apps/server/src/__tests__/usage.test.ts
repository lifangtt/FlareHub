import { afterAll, describe, expect, test } from 'bun:test';
import { demoHarness } from './harness';

// Free-plan usage against the demo's fake Cloudflare: the REST listings come from the fake, the GraphQL datasets
// (which the fake does not answer for accounts) from overrides.
const h = await demoHarness('usage');
const { accountByKey, catalogFor } = await import('../demo/data');
const { usageMetric, usagePct, FREE_QUOTAS } = await import('../services/usage');
const northwind = accountByKey('northwind');
const catalog = catalogFor(northwind);

const owner = await h.owner('northwind');
const viewer = await h.user('viewer', { account: northwind.id });
afterAll(() => h.cleanup());

const graphql = (data: unknown, errors: unknown = null) =>
  new Response(JSON.stringify({ data, errors }), { headers: { 'Content-Type': 'application/json' } });
const account = (rows: unknown[]) => graphql({ viewer: { accounts: [{ rows }] } });

/** Answers every usage dataset; `fail` names datasets that answer a GraphQL error instead. */
function analytics(fail: string[] = []) {
  return h.override('POST', /^\/graphql$/, (call) => {
    const query: string = call.body?.query ?? '';
    const dataset = ['workersInvocationsAdaptive', 'kvOperationsAdaptiveGroups', 'd1AnalyticsAdaptiveGroups', 'r2OperationsAdaptiveGroups', 'r2StorageAdaptiveGroups']
      .find((name) => query.includes(name + '('));
    if (!dataset) return undefined;
    expect(call.body.variables.accountTag).toBe(northwind.id);
    if (fail.includes(dataset)) return graphql(null, [{ message: `not authorized for ${dataset}` }]);
    switch (dataset) {
      case 'workersInvocationsAdaptive': return account([{ sum: { requests: 60_000 } }, { sum: { requests: 25_000 } }]);
      case 'kvOperationsAdaptiveGroups': return account([
        { sum: { requests: 50_000 }, dimensions: { actionType: 'read' } },
        { sum: { requests: 900 }, dimensions: { actionType: 'write' } },
        { sum: { requests: 10 }, dimensions: { actionType: 'delete' } },
        { sum: { requests: 1_500 }, dimensions: { actionType: 'list' } },
      ]);
      case 'd1AnalyticsAdaptiveGroups': return account([{ sum: { rowsRead: 1_000_000, rowsWritten: 2_000 } }]);
      case 'r2OperationsAdaptiveGroups': return account([
        { sum: { requests: 400_000 }, dimensions: { actionType: 'PutObject' } },
        { sum: { requests: 100_000 }, dimensions: { actionType: 'ListObjects' } },
        { sum: { requests: 2_000_000 }, dimensions: { actionType: 'GetObject' } },
        { sum: { requests: 50 }, dimensions: { actionType: 'DeleteObject' } },
      ]);
      default: return account([
        // Newest first: only the first row of each bucket counts.
        { max: { payloadSize: 3 * 1024 ** 3, metadataSize: 0 }, dimensions: { bucketName: 'a', datetime: '2025-01-02T00:00:00Z' } },
        { max: { payloadSize: 1 * 1024 ** 3, metadataSize: 0 }, dimensions: { bucketName: 'a', datetime: '2025-01-01T00:00:00Z' } },
        { max: { payloadSize: 2 * 1024 ** 3, metadataSize: 0 }, dimensions: { bucketName: 'b', datetime: '2025-01-02T00:00:00Z' } },
      ]);
    }
  });
}

const byKey = (body: any) => new Map((body.metrics as any[]).map((m) => [m.key, m]));

describe('quota percentages', () => {
  test('used / quota in percent with one decimal, null when unknown', () => {
    expect(usagePct(50_000, 100_000)).toBe(50);
    expect(usagePct(1, 3)).toBe(33.3);
    expect(usagePct(1_500, 1_000)).toBe(150);
    expect(usagePct(0, 10)).toBe(0);
    expect(usagePct(null, 10)).toBeNull();
    expect(usageMetric('kv.writes', 800)).toEqual({
      key: 'kv.writes', product: 'kv', label: 'KV writes', used: 800, quota: 1_000, unit: 'operations', period: 'day', pct: 80,
    });
    expect(usageMetric('r2.storage', null, 'boom')).toMatchObject({ used: null, pct: null, error: 'boom', quota: 10 * 1024 ** 3 });
  });

  test('free allowances', () => {
    expect(FREE_QUOTAS).toMatchObject({
      'workers.scripts': 100, 'workers.requests': 100_000, 'pages.projects': 100, 'pages.builds': 500,
      'd1.databases': 10, 'd1.storage': 5 * 1024 ** 3, 'd1.rowsRead': 5_000_000, 'd1.rowsWritten': 100_000,
      'kv.reads': 100_000, 'kv.writes': 1_000, 'kv.deletes': 1_000, 'kv.lists': 1_000,
      'r2.storage': 10 * 1024 ** 3, 'r2.classA': 1_000_000, 'r2.classB': 10_000_000,
    });
  });
});

describe('GET /api/usage', () => {
  test('needs a session', async () => {
    expect((await h.anonymous().get('/api/usage')).status).toBe(401);
  });

  test('counts resources and today\'s / this month\'s operations of the first active account', async () => {
    const restore = analytics();
    const res = await viewer.get('/api/usage');
    restore();
    expect(res.status).toBe(200);
    expect(res.body.account.id).toBe(northwind.id);
    expect(Date.parse(res.body.syncedAt)).toBeGreaterThan(0);
    expect(res.body.inventoryErrors).toEqual({});
    const m = byKey(res.body);
    expect(m.size).toBe(15);

    expect(m.get('workers.requests')).toMatchObject({ used: 85_000, quota: 100_000, pct: 85, period: 'day' });
    expect(m.get('kv.reads')).toMatchObject({ used: 50_000, pct: 50 });
    expect(m.get('kv.writes')).toMatchObject({ used: 900, pct: 90 });
    expect(m.get('kv.deletes')).toMatchObject({ used: 10, pct: 1 });
    expect(m.get('kv.lists')).toMatchObject({ used: 1_500, pct: 150 });
    expect(m.get('d1.rowsRead')).toMatchObject({ used: 1_000_000, pct: 20 });
    expect(m.get('d1.rowsWritten')).toMatchObject({ used: 2_000, pct: 2 });
    // PutObject + ListObjects are Class A, GetObject Class B, DeleteObject is free.
    expect(m.get('r2.classA')).toMatchObject({ used: 500_000, pct: 50, period: 'month' });
    expect(m.get('r2.classB')).toMatchObject({ used: 2_000_000, pct: 20 });
    expect(m.get('r2.storage')).toMatchObject({ used: 5 * 1024 ** 3, pct: 50, unit: 'bytes' });

    const inv = res.body.inventory;
    expect(inv.kvNamespaces.length).toBe(catalog.kv.length);
    expect(inv.d1Databases.length).toBe(catalog.d1.length);
    expect(inv.workers.length).toBeGreaterThan(0);
    expect(inv.pagesProjects.length).toBeGreaterThan(0);
    expect(inv.r2Buckets.map((b: any) => b.name)).toContain('northwind-assets');
    expect(m.get('workers.scripts')).toMatchObject({ used: inv.workers.length, pct: inv.workers.length });
    expect(m.get('d1.databases')!.used).toBe(inv.d1Databases.length);
    expect(m.get('d1.storage')!.used).toBeGreaterThan(0);
    expect(m.get('pages.projects')!.used).toBe(inv.pagesProjects.length);
    expect(typeof m.get('pages.builds')!.used).toBe('number');
    for (const metric of m.values()) expect(metric.error).toBeUndefined();
  });

  test('a metric Cloudflare refuses is reported without failing the rest', async () => {
    const restoreGraphql = analytics(['kvOperationsAdaptiveGroups']);
    const restoreR2 = h.override('GET', /\/r2\/buckets$/, () => h.cfError(403, 10042, 'Please enable R2 through the Cloudflare Dashboard.'));
    const res = await owner.get('/api/usage');
    restoreGraphql();
    restoreR2();
    expect(res.status).toBe(200);
    const m = byKey(res.body);
    for (const key of ['kv.reads', 'kv.writes', 'kv.deletes', 'kv.lists']) {
      expect(m.get(key)).toMatchObject({ used: null, pct: null });
      expect(m.get(key)!.error).toContain('not authorized for kvOperationsAdaptiveGroups');
    }
    expect(m.get('workers.requests')).toMatchObject({ used: 85_000, pct: 85 });
    expect(m.get('r2.classA')!.used).toBe(500_000);
    expect(res.body.inventory.r2Buckets).toEqual([]);
    expect(res.body.inventoryErrors.r2Buckets).toContain('enable R2');
    expect(res.body.inventory.kvNamespaces.length).toBe(catalog.kv.length);
  });

  test('every dataset failing still answers 200', async () => {
    const restore = h.override('POST', /^\/graphql$/, () => h.cfError(500, 10000, 'Internal error'));
    const res = await owner.get('/api/usage');
    restore();
    expect(res.status).toBe(200);
    const m = byKey(res.body);
    for (const key of ['workers.requests', 'kv.reads', 'd1.rowsRead', 'r2.classA', 'r2.storage']) expect(m.get(key)!.used).toBeNull();
    expect(m.get('workers.scripts')!.used).toBeGreaterThan(0);
  });

  test('without an active credential there is nothing to report', async () => {
    h.database.sqlite.run("UPDATE cf_credentials SET status = 'invalid'");
    const res = await owner.get('/api/usage');
    h.database.sqlite.run("UPDATE cf_credentials SET status = 'active'");
    expect(res.status).toBe(404);
  });
});
