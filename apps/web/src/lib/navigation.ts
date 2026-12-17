import {
  ArchiveIcon, ArrowsSplitIcon, BellIcon, ChartLineUpIcon, BracketsCurlyIcon, BrowsersIcon, ChartLineIcon, ClockCounterClockwiseIcon, DatabaseIcon,
  EnvelopeSimpleIcon, FileCodeIcon, FingerprintIcon, GaugeIcon, GearSixIcon, GlobeHemisphereWestIcon, GlobeSimpleIcon, HardDrivesIcon, KeyIcon,
  IdentificationCardIcon, ListChecksIcon, ListMagnifyingGlassIcon, LockKeyIcon, PathIcon, PlugIcon, PulseIcon, PuzzlePieceIcon, QueueIcon, ReceiptIcon, ScrollIcon, ShieldCheckeredIcon, ShieldCheckIcon, ShieldStarIcon, SirenIcon, SlidersHorizontalIcon,
  StackIcon, TerminalWindowIcon, UserListIcon, UsersThreeIcon, type Icon,
} from '@phosphor-icons/react';
import type { Capability } from '@flarehub/shared';
import { formatSort, parseSort } from './table-sort';

export const WORKBENCH_TABS = ['dns', 'ssl', 'settings', 'rulesets', 'security', 'tweaks', 'analytics', 'snapshots', 'terraform'] as const;
export type WorkbenchTab = (typeof WORKBENCH_TABS)[number];

export function parseWorkbenchTab(value: unknown): WorkbenchTab | undefined {
  return WORKBENCH_TABS.find((tab) => tab === value);
}

export const WORKBENCH_TAB_ICONS: Record<WorkbenchTab, Icon> = {
  dns: GlobeHemisphereWestIcon,
  ssl: LockKeyIcon,
  settings: GearSixIcon,
  rulesets: ShieldCheckIcon,
  security: ShieldCheckeredIcon,
  tweaks: SlidersHorizontalIcon,
  analytics: ChartLineIcon,
  snapshots: ClockCounterClockwiseIcon,
  terraform: FileCodeIcon,
};

/**
 * One semantic icon per destination, shared by the sidebar, the command palette and page chrome.
 * Rendered at 17px in navigation, 15px inside buttons.
 */
export const NAV_ICONS = {
  zones: GlobeSimpleIcon,
  reverseSearch: ListMagnifyingGlassIcon,
  registrar: IdentificationCardIcon,
  blueprints: StackIcon,
  driftDetection: PulseIcon,
  jobs: QueueIcon,
  workers: BracketsCurlyIcon,
  pages: BrowsersIcon,
  kv: HardDrivesIcon,
  d1: DatabaseIcon,
  r2: ArchiveIcon,
  tunnels: PathIcon,
  emailRouting: EnvelopeSimpleIcon,
  lists: ListChecksIcon,
  bulkRedirects: ArrowsSplitIcon,
  accountWaf: ShieldStarIcon,
  turnstile: PuzzlePieceIcon,
  webAnalytics: ChartLineUpIcon,
  openapi: TerminalWindowIcon,
  mcp: PlugIcon,
  notifications: BellIcon,
  alerts: SirenIcon,
  credentials: KeyIcon,
  rbac: UsersThreeIcon,
  members: UserListIcon,
  audit: ScrollIcon,
  billing: ReceiptIcon,
  usage: GaugeIcon,
  security: FingerprintIcon,
} satisfies Record<string, Icon>;

export type NavKey = keyof typeof NAV_ICONS;

export interface NavItem {
  key: NavKey;
  to: string;
  /** i18n key of the label (`nav_<key>`). */
  label: string;
  capability?: Capability;
  /** Match child paths too (e.g. `/zones/…` keeps "Zones" active). */
  prefix?: string;
}

export interface NavGroup {
  id: string;
  /** i18n key of the group heading; the first group has none. */
  label?: string;
  items: NavItem[];
}

const item = (key: NavKey, to: string, extra: Partial<NavItem> = {}): NavItem => ({ key, to, label: 'nav_' + key, ...extra });

/** Sidebar structure. Account-level products get their own entries, like the Cloudflare dashboard. */
export const NAV_GROUPS: NavGroup[] = [
  { id: 'overview', items: [item('zones', '/', { prefix: '/zones/' }), item('registrar', '/registrar'), item('reverseSearch', '/dns/reverse-search')] },
  { id: 'automation', label: 'navg_automation', items: [item('blueprints', '/blueprints'), item('driftDetection', '/drift'), item('jobs', '/jobs')] },
  {
    id: 'developer', label: 'navg_developer', items: [
      item('workers', '/workers'), item('pages', '/pages'), item('kv', '/kv'), item('d1', '/d1'), item('r2', '/r2'),
    ],
  },
  { id: 'network', label: 'navg_network', items: [item('tunnels', '/tunnels'), item('emailRouting', '/email-routing')] },
  { id: 'rules', label: 'navg_rules', items: [item('lists', '/lists'), item('bulkRedirects', '/bulk-redirects'), item('accountWaf', '/account-waf'), item('turnstile', '/turnstile')] },
  { id: 'analytics', label: 'navg_analytics', items: [item('webAnalytics', '/web-analytics')] },
  {
    id: 'integrations', label: 'navg_integrations', items: [
      item('openapi', '/openapi', { capability: 'openapi:read' }), item('mcp', '/integrations/mcp'), item('notifications', '/notifications'), item('alerts', '/alerts'),
    ],
  },
  {
    id: 'admin', label: 'navg_admin', items: [
      item('credentials', '/credentials', { capability: 'credential:manage' }),
      item('rbac', '/rbac', { capability: 'system:admin' }),
      item('members', '/members'),
      item('audit', '/audit'),
      item('billing', '/billing'),
      item('usage', '/usage'),
      item('security', '/settings/security'),
    ],
  },
];

/** Finds the navigation entry (and its group) for a pathname, for breadcrumbs and active state. */
export function findNav(pathname: string): { group: NavGroup; item: NavItem } | undefined {
  for (const group of NAV_GROUPS) {
    for (const entry of group.items) {
      if (entry.to === pathname || (entry.prefix && pathname.startsWith(entry.prefix))) return { group, item: entry };
    }
  }
  return undefined;
}

/**
 * View-transition name shared by a zone's row in the list and the zone page title, so the name travels
 * between the two on navigation instead of the page being swapped.
 */
export const zoneTransitionName = (zoneId: string) => 'zone-' + zoneId.replace(/[^a-zA-Z0-9_-]/g, '');

/** Generic search params shared by resource pages: selected account, selected item, sub-view and a filter. */
export interface ResourceSearch {
  account?: string;
  item?: string;
  view?: string;
  q?: string;
  /** Order of the list (`name`, `-modified`), see lib/table-sort. */
  sort?: string;
}

export function parseResourceSearch(search: Record<string, unknown>): ResourceSearch {
  const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  return { account: str(search.account), item: str(search.item), view: str(search.view), q: str(search.q), sort: formatSort(parseSort(search.sort)) };
}

/** Legacy `/dev?tab=` and `/network?tab=` deep links. */
export const DEV_TABS = ['workers', 'pages', 'kv', 'd1', 'r2'] as const;
export type DevTab = (typeof DEV_TABS)[number];
export const NETWORK_TABS = ['tunnels', 'email'] as const;
export type NetworkTab = (typeof NETWORK_TABS)[number];
