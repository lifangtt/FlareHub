import { parseListSearch } from './lib/search-state';
import { formatSort, parseSort } from './lib/table-sort';
import { Banner } from '@cloudflare/kumo/components/banner';
import { Button } from '@cloudflare/kumo/components/button';
import { Link, Navigate, Outlet, createRootRoute, createRoute, createRouter, lazyRouteComponent, redirect, useRouterState } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ErrorNotice, Loading } from './components/ui';
import { AuthPage, useAuth, usePrincipal } from './pages/auth';
import { can } from './lib/permissions';
import { NoAccess } from './components/access';
import { DEV_TABS, parseResourceSearch, parseWorkbenchTab, type ResourceSearch, type WorkbenchTab } from './lib/navigation';
import type { Capability } from '@flarehub/shared';
import { Suspense, lazy, type ReactNode } from 'react';
import { safeReturnPath, setStorageUser } from './lib/user-storage';
import { preloadTab } from './pages/workbench/tabs';

function NotFound() {
  const { t } = useTranslation();
  return <main className="grid gap-3 p-6">
    <h1 className="text-xl font-semibold">{t('notFound')}</h1>
    <Link to="/" search={{}} className="text-kumo-link underline">{t('backToZones')}</Link>
  </main>;
}

function RouteError({ reset }: { reset: () => void }) {
  const { t } = useTranslation();
  return <main className="mx-auto max-w-lg p-6">
    <Banner role="alert" variant="error" description={t('serverError')}
      action={<Button size="sm" onClick={reset}>{t('retry')}</Button>} />
  </main>;
}

const root = createRootRoute({ component: Outlet, notFoundComponent: NotFound });
const Shell = lazy(() => import('./components/shell').then((module) => ({ default: module.Shell })));

function ProtectedShell() {
  const auth = useAuth();
  const href = useRouterState({ select: (state) => state.location.href });
  if (auth.isPending) return <Loading />;
  if (auth.isError) return <main className="mx-auto max-w-lg p-6">
    <ErrorNotice error={auth.error} retry={() => void auth.refetch()} />
  </main>;
  if (auth.data.needsBootstrap) return <Navigate to="/setup" replace />;
  // Signed out, or the session ran out mid-work: remember the page so signing in leads back to it.
  if (!auth.data.authenticated || !auth.data.user) {
    // This component is still mounted while the router moves to the sign-in page; navigating again from there
    // would drop the remembered page.
    if (href.split('?')[0] === '/login') return null;
    return <Navigate to="/login" search={{ next: auth.data.signedOut ? undefined : safeReturnPath(href) }} replace />;
  }
  setStorageUser(auth.data.user.userId);
  return <Suspense fallback={<Loading />}>
    <Shell user={auth.data.user} key={auth.data.user.userId} />
  </Suspense>;
}

/** A page that needs a permission: without it the user is told which one and who has it. */
function Require({ capability, children }: { capability: Capability; children: ReactNode }) {
  if (!can(usePrincipal(), capability)) return <NoAccess needs={capability} />;
  return children;
}

const authLayout = createRoute({ getParentRoute: () => root, id: '_app', component: ProtectedShell });
const CredentialsPage = lazyRouteComponent(() => import('./pages/credentials'), 'CredentialsPage');
const RbacPage = lazyRouteComponent(() => import('./pages/rbac'), 'RbacPage');
const zones = createRoute({
  getParentRoute: () => authLayout,
  path: '/',
  validateSearch: (search: Record<string, unknown>): { zone?: string; account?: string; sort?: string; q?: string; status?: string } => ({
    sort: formatSort(parseSort(search.sort)),
    zone: typeof search.zone === 'string' ? search.zone : undefined,
    account: typeof search.account === 'string' ? search.account : undefined,
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
    status: typeof search.status === 'string' && search.status ? search.status : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/zones'), 'ZonesPage'),
});
const credentials = createRoute({
  getParentRoute: () => authLayout,
  path: '/credentials',
  validateSearch: parseListSearch,
  component: () => <Require capability="credential:manage"><CredentialsPage /></Require>,
});
const rbac = createRoute({
  getParentRoute: () => authLayout,
  path: '/rbac',
  validateSearch: parseListSearch,
  component: () => <Require capability="system:admin"><RbacPage /></Require>,
});
const audit = createRoute({
  getParentRoute: () => authLayout,
  path: '/audit',
  validateSearch: parseListSearch,
  component: lazyRouteComponent(() => import('./pages/audit'), 'AuditPage'),
});
const security = createRoute({
  getParentRoute: () => authLayout,
  path: '/settings/security',
  component: lazyRouteComponent(() => import('./pages/security'), 'SecurityPage'),
});
const setup = createRoute({ getParentRoute: () => root, path: '/setup', component: () => <AuthPage setup /> });
const login = createRoute({
  getParentRoute: () => root, path: '/login', component: AuthPage,
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({ next: typeof search.next === 'string' && search.next ? search.next : undefined }),
});

const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

const zoneWorkbench = createRoute({
  getParentRoute: () => authLayout,
  path: '/zones/$zoneId',
  /**
   * `q` filters the DNS table and security events; `add` carries a record typed into the command palette (see
   * lib/intents); `status` filters lists by state; `range` is the time range of security events; `tool` picks a
   * security tool (IP access rules, user agent blocking, Zone Lockdown) or the list a security section shows.
   */
  validateSearch: (search: Record<string, unknown>): {
    tab?: WorkbenchTab; view?: string; item?: string; q?: string; add?: string; sort?: string; status?: string; range?: string; tool?: string;
  } => ({
    sort: formatSort(parseSort(search.sort)),
    tab: parseWorkbenchTab(search.tab), view: str(search.view), item: str(search.item), q: str(search.q), add: str(search.add), status: str(search.status),
    range: str(search.range), tool: str(search.tool),
  }),
  // Fetch the tab's code alongside the page's instead of after it renders (also on hover, see defaultPreload).
  loaderDeps: ({ search }) => ({ tab: search.tab ?? 'dns' }),
  loader: ({ deps }) => preloadTab(deps.tab),
  component: lazyRouteComponent(() => import('./pages/zone-workbench'), 'ZoneWorkbenchPage'),
});
const reverseSearch = createRoute({
  getParentRoute: () => authLayout,
  path: '/dns/reverse-search',
  validateSearch: (search: Record<string, unknown>): { q?: string; mode?: 'exact' | 'contains'; sort?: string } => ({
    sort: formatSort(parseSort(search.sort)),
    q: str(search.q),
    mode: search.mode === 'exact' || search.mode === 'contains' ? search.mode : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/dns-reverse-search'), 'DnsReverseSearchPage'),
});
const blueprints = createRoute({
  getParentRoute: () => authLayout,
  path: '/blueprints',
  validateSearch: (search: Record<string, unknown>): { id?: string; job?: string; q?: string; sort?: string } => ({
    id: str(search.id), job: str(search.job), q: str(search.q), sort: formatSort(parseSort(search.sort)),
  }),
  component: lazyRouteComponent(() => import('./pages/blueprints'), 'BlueprintsPage'),
});
const OpenApiPage = lazyRouteComponent(() => import('./pages/openapi'), 'OpenApiPage');
const openapi = createRoute({
  getParentRoute: () => authLayout,
  path: '/openapi',
  validateSearch: (search: Record<string, unknown>): { q?: string; op?: string } => ({ q: str(search.q), op: str(search.op) }),
  component: () => <Require capability="openapi:read"><OpenApiPage /></Require>,
});
/** Not `/mcp`: the server reserves `/mcp` and `/mcp/*` for the MCP gateway itself. */
const mcp = createRoute({
  getParentRoute: () => authLayout,
  path: '/integrations/mcp',
  validateSearch: (search: Record<string, unknown>): { tab?: 'tokens' | 'approvals'; approval?: string; status?: string; sort?: string } => ({
    tab: search.tab === 'approvals' || search.tab === 'tokens' ? search.tab : undefined,
    approval: str(search.approval), status: str(search.status), sort: formatSort(parseSort(search.sort)),
  }),
  component: lazyRouteComponent(() => import('./pages/mcp'), 'McpPage'),
});
/** Deep link used by approval notifications (`/approvals/:id`). */
const approvalLink = createRoute({
  getParentRoute: () => authLayout,
  path: '/approvals/$approvalId',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/integrations/mcp', search: { tab: 'approvals', approval: params.approvalId }, replace: true });
  },
});
const notifications = createRoute({
  getParentRoute: () => authLayout,
  path: '/notifications',
  validateSearch: parseListSearch,
  component: lazyRouteComponent(() => import('./pages/notifications'), 'NotificationsPage'),
});
// Account-level products: one page each (search: account, item, view, q).
const resourceSearch = (search: Record<string, unknown>): ResourceSearch => parseResourceSearch(search);
const workers = createRoute({
  getParentRoute: () => authLayout,
  path: '/workers',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/workers'), 'WorkersPage'),
});
const pagesProjects = createRoute({
  getParentRoute: () => authLayout,
  path: '/pages',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/pages-projects'), 'PagesPage'),
});
const kv = createRoute({
  getParentRoute: () => authLayout,
  path: '/kv',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/kv'), 'KvPage'),
});
const d1 = createRoute({
  getParentRoute: () => authLayout,
  path: '/d1',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/d1'), 'D1Page'),
});
const r2 = createRoute({
  getParentRoute: () => authLayout,
  path: '/r2',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/r2'), 'R2Page'),
});
const lists = createRoute({
  getParentRoute: () => authLayout,
  path: '/lists',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/lists'), 'ListsPage'),
});
const bulkRedirects = createRoute({
  getParentRoute: () => authLayout,
  path: '/bulk-redirects',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/bulk-redirects'), 'BulkRedirectsPage'),
});
const accountWaf = createRoute({
  getParentRoute: () => authLayout,
  path: '/account-waf',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/account-waf'), 'AccountWafPage'),
});
const jobs = createRoute({
  getParentRoute: () => authLayout,
  path: '/jobs',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/jobs'), 'JobsPage'),
});
const webAnalytics = createRoute({
  getParentRoute: () => authLayout,
  path: '/web-analytics',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/web-analytics'), 'WebAnalyticsPage'),
});
const turnstile = createRoute({
  getParentRoute: () => authLayout,
  path: '/turnstile',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/turnstile'), 'TurnstilePage'),
});
const registrar = createRoute({
  getParentRoute: () => authLayout,
  path: '/registrar',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/registrar'), 'RegistrarPage'),
});
const alerts = createRoute({
  getParentRoute: () => authLayout,
  path: '/alerts',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/alerts'), 'AlertsPage'),
});
const billing = createRoute({
  getParentRoute: () => authLayout,
  path: '/billing',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/billing'), 'BillingPage'),
});
const usage = createRoute({
  getParentRoute: () => authLayout,
  path: '/usage',
  component: lazyRouteComponent(() => import('./pages/usage'), 'UsagePage'),
});
const members = createRoute({
  getParentRoute: () => authLayout,
  path: '/members',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/members'), 'MembersPage'),
});
const tunnels = createRoute({
  getParentRoute: () => authLayout,
  path: '/tunnels',
  validateSearch: resourceSearch,
  component: lazyRouteComponent(() => import('./pages/tunnels'), 'TunnelsPage'),
});
const emailRouting = createRoute({
  getParentRoute: () => authLayout,
  path: '/email-routing',
  validateSearch: (search: Record<string, unknown>): { zone?: string; view?: string; item?: string; q?: string; sort?: string } => ({
    zone: str(search.zone), view: str(search.view), item: str(search.item), q: str(search.q), sort: formatSort(parseSort(search.sort)),
  }),
  component: lazyRouteComponent(() => import('./pages/email-routing'), 'EmailRoutingPage'),
});
/** Pre-0.4 deep links: `/dev?tab=kv&account=…` and `/network?tab=email&zone=…`. */
const legacyDev = createRoute({
  getParentRoute: () => authLayout,
  path: '/dev',
  beforeLoad: ({ search }) => {
    const query = search as Record<string, unknown>;
    const tab = DEV_TABS.find((value) => value === query.tab) ?? 'workers';
    throw redirect({ to: '/' + tab, search: { account: str(query.account) } as never, replace: true });
  },
});
const legacyNetwork = createRoute({
  getParentRoute: () => authLayout,
  path: '/network',
  beforeLoad: ({ search }) => {
    const query = search as Record<string, unknown>;
    if (query.tab === 'email') throw redirect({ to: '/email-routing', search: { zone: str(query.zone) }, replace: true });
    throw redirect({ to: '/tunnels', search: { account: str(query.account) }, replace: true });
  },
});
const drift = createRoute({
  getParentRoute: () => authLayout,
  path: '/drift',
  validateSearch: parseListSearch,
  component: lazyRouteComponent(() => import('./pages/drift'), 'DriftPage'),
});
/** V0 placeholder paths now live elsewhere. */
const legacy = ([
  ['/dns', '/dns/reverse-search'], ['/rulesets', '/'], ['/power-tweaks', '/blueprints'], ['/zones', '/'],
] as const).map(([from, to]) => createRoute({
  getParentRoute: () => authLayout,
  path: from,
  beforeLoad: () => {
    throw redirect({ to, replace: true });
  },
}));

const routeTree = root.addChildren([
  setup, login, authLayout.addChildren([
    zones, credentials, rbac, audit, security, zoneWorkbench, reverseSearch, blueprints, openapi, mcp, approvalLink,
    notifications, workers, pagesProjects, kv, d1, r2, tunnels, emailRouting, lists, bulkRedirects, accountWaf, webAnalytics, members, billing, usage, turnstile, registrar, alerts, jobs, legacyDev, legacyNetwork, drift, ...legacy,
  ]),
]);

/** `/` is the parent of `/zones/…`; any other path is the parent of what lies below it. */
function isParent(parent: string, child: string) {
  return parent === '/' ? child.startsWith('/zones/') : child.startsWith(parent + '/');
}

export const router = createRouter({
  routeTree,
  defaultPendingComponent: Loading,
  defaultErrorComponent: RouteError,
  // Show the pending UI only for slow transitions, and keep it long enough not to flash.
  defaultPendingMs: 400,
  defaultPendingMinMs: 300,
  // Hovering or focusing a link loads the code of the page behind it, so the click opens it without a wait.
  defaultPreload: 'intent',
  // Coming back to a list lands where the user left it.
  scrollRestoration: true,
  /*
   * Spatial continuity (see "view transitions" in index.css): opening an item moves forward, going back
   * moves back, switching sections cross-fades. Filters and tabs change in place without a transition.
   */
  defaultViewTransition: {
    types: ({ fromLocation, toLocation, pathChanged }) => {
      if (!fromLocation) return false;
      const from = fromLocation.pathname;
      const to = toLocation.pathname;
      if (pathChanged) return [isParent(from, to) ? 'forward' : isParent(to, from) ? 'back' : 'switch'];
      const had = Boolean((fromLocation.search as { item?: string }).item);
      const has = Boolean((toLocation.search as { item?: string }).item);
      return had === has ? false : [has ? 'forward' : 'back'];
    },
  },
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
