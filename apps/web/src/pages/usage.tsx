import { Banner } from '@cloudflare/kumo/components/banner';
import { Button } from '@cloudflare/kumo/components/button';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react';
import { USAGE_PRODUCTS } from '@flarehub/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PageHeader, Panel, SkeletonBlock } from '../components/layout';
import { ErrorNotice } from '../components/ui';
import { formatBytes } from '../components/workbench-ui';
import { usageApi, usageKeys, type UsageInventory, type UsageMetric, type UsageProduct } from '../lib/api-usage';

/** Above this share of the allowance a bar turns to the warning colour. */
const WARN_PCT = 80;

const PRODUCT_LABELS: Record<UsageProduct, string> = { workers: 'nav_workers', pages: 'nav_pages', d1: 'nav_d1', kv: 'nav_kv', r2: 'nav_r2' };

const INVENTORY: Array<{ key: keyof UsageInventory; label: string }> = [
  { key: 'workers', label: 'nav_workers' },
  { key: 'pagesProjects', label: 'nav_pages' },
  { key: 'd1Databases', label: 'nav_d1' },
  { key: 'kvNamespaces', label: 'nav_kv' },
  { key: 'r2Buckets', label: 'nav_r2' },
];

function MetricBar({ metric }: { metric: UsageMetric }) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const amount = (value: number) => (metric.unit === 'bytes' ? formatBytes(value, i18n.resolvedLanguage) : number.format(value));
  const label = t('usg_metric_' + metric.key.replace('.', '_'), { defaultValue: metric.label });
  const warn = metric.pct !== null && metric.pct > WARN_PCT;
  return <div className="grid min-w-0 gap-1.5">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
      <span className="font-medium">{label} <span className="text-xs font-normal text-kumo-subtle">{t('usg_period_' + metric.period)}</span></span>
      {metric.used === null
        ? <span className="text-kumo-subtle">— / {amount(metric.quota)}</span>
        : <span className={'tabular-nums ' + (warn ? 'text-kumo-warning' : '')}>
          {amount(metric.used)} / {amount(metric.quota)} · {number.format(metric.pct ?? 0)}%
        </span>}
    </div>
    <div className="flex h-1.5 overflow-hidden rounded-full bg-kumo-recessed" role="progressbar" aria-label={label}
      aria-valuemin={0} aria-valuemax={metric.quota} aria-valuenow={metric.used ?? undefined}>
      {metric.used !== null && <span className={'h-full ' + (warn ? 'bg-kumo-warning' : 'bg-kumo-brand')}
        style={{ width: Math.min(100, metric.pct ?? 0) + '%' }} />}
    </div>
    {metric.error && <span className="text-xs text-kumo-danger break-words">{t('usg_unavailable')}: {metric.error}</span>}
  </div>;
}

function Inventory({ inventory, errors }: { inventory: UsageInventory; errors: Partial<Record<keyof UsageInventory, string>> }) {
  const { t } = useTranslation();
  return <Panel title={t('usg_inventory')} description={t('usg_inventoryHint')}>
    <div className="grid gap-4 p-4">
      {INVENTORY.map(({ key, label }) => <div key={key} className="grid gap-2">
        <h3 className="text-sm font-medium">{t(label)} <span className="text-kumo-subtle tabular-nums">({inventory[key].length})</span></h3>
        {errors[key] ? <span className="text-xs text-kumo-danger break-words">{t('usg_unavailable')}: {errors[key]}</span>
          : !inventory[key].length ? <span className="text-sm text-kumo-subtle">{t('usg_none')}</span>
            : <div className="flex flex-wrap gap-1.5">
              {inventory[key].map((entry) => <span key={entry.id} className="fh-chip" title={entry.name}>{entry.name}</span>)}
            </div>}
      </div>)}
    </div>
  </Panel>;
}

export function UsagePage() {
  const { t, i18n } = useTranslation();
  // Manual refresh only: every read costs several Cloudflare API and GraphQL calls.
  const report = useQuery({
    queryKey: usageKeys.all,
    queryFn: ({ signal }) => usageApi.report(signal),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const synced = report.data && new Date(report.data.syncedAt);
  return <>
    <PageHeader title={t('nav_usage')} description={t('usg_pageDescription')}
      meta={synced && <span className="text-sm text-kumo-subtle">
        {t('lastSynced')}: <time dateTime={synced.toISOString()}>{synced.toLocaleString(i18n.resolvedLanguage)}</time>
        {report.data && ` · ${report.data.account.name}`}
      </span>}
      actions={<Button icon={ArrowsClockwiseIcon} loading={report.isFetching} disabled={report.isFetching} onClick={() => void report.refetch()}>
        {t('refresh')}
      </Button>} />
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      {report.isPending ? <>
        <div className="grid gap-4 lg:grid-cols-2">{USAGE_PRODUCTS.map((product) => <SkeletonBlock key={product} className="h-40 rounded-xl" />)}</div>
        <SkeletonBlock className="h-56 rounded-xl" />
      </> : report.isError ? <ErrorNotice error={report.error} retry={() => void report.refetch()} />
        : <>
          {report.data.metrics.some((metric) => metric.pct !== null && metric.pct > WARN_PCT)
            && <Banner variant="alert" title={t('usg_nearLimit')} description={t('usg_nearLimitHint', { pct: WARN_PCT })} />}
          <div className="grid gap-4 lg:grid-cols-2">
            {USAGE_PRODUCTS.map((product) => {
              const metrics = report.data.metrics.filter((metric) => metric.product === product);
              if (!metrics.length) return null;
              return <Panel key={product} title={t(PRODUCT_LABELS[product])}>
                <div className="grid gap-4 p-4">{metrics.map((metric) => <MetricBar key={metric.key} metric={metric} />)}</div>
              </Panel>;
            })}
          </div>
          <Inventory inventory={report.data.inventory} errors={report.data.inventoryErrors} />
        </>}
    </div>
  </>;
}
