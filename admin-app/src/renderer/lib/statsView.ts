// The Stats screen's frame (pure, unit tested): which tabs exist, which ones this person may see, the date ranges,
// and the one remembered choice (localStorage key mb-admin-stats-view: { range, tab }; nothing else is stored).
// A tab shows only when its panel is built (PANELS, filled by the tasks that build the panels) AND the server gives
// this role that data: a publisher gets Posts only (cms-worker/src/stats/scope.js refuses every other stats route
// with 403 stats_forbidden). Hidden, not disabled; the server refuses the rest anyway.

export type StatsRange = 'today' | 'week' | 'month' | 'year' | 'all';
export type StatsTab = 'overview' | 'realtime' | 'posts' | 'pages' | 'sources' | 'audience' | 'engagement' | 'search' | 'notfound' | 'quality';
export type StatsView = { range: StatsRange; tab: StatsTab | null };
export type TabDef = { id: StatsTab; label: string; roles: readonly string[] };

export const STATS_VIEW_KEY = 'mb-admin-stats-view';

/** The server's ranges (src/main/routes.ts STATS_RANGES; a test keeps them equal), in the order shown. */
export const RANGE_CHOICES: readonly { id: StatsRange; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'all', label: 'All time' },
];
const DEFAULT_RANGE: StatsRange = 'week';

const STAFF = ['owner', 'admin'] as const;
const EVERYONE = ['owner', 'admin', 'publisher'] as const;

/** Every planned tab, in order. Earnings (owner only) comes with Part C and is not listed until then. */
export const STATS_TABS: readonly TabDef[] = [
  { id: 'overview', label: 'Overview', roles: STAFF },
  { id: 'realtime', label: 'Real time', roles: STAFF },
  { id: 'posts', label: 'Posts', roles: EVERYONE },
  { id: 'pages', label: 'Pages', roles: STAFF },
  { id: 'sources', label: 'Traffic sources', roles: STAFF },
  { id: 'audience', label: 'Audience', roles: STAFF },
  { id: 'engagement', label: 'Engagement', roles: STAFF },
  { id: 'search', label: 'Site search', roles: STAFF },
  { id: 'notfound', label: '404 pages', roles: STAFF },
  { id: 'quality', label: 'Data quality', roles: STAFF },
];

/** The panels that exist. Each panel task (B4 to B7) adds its tab here when it builds the panel. */
export const PANELS: ReadonlySet<StatsTab> = new Set<StatsTab>([]);

/** The tabs this role sees: built and allowed. */
export function tabsFor(role: string | null | undefined, built: ReadonlySet<StatsTab> = PANELS): TabDef[] {
  if (!role) return [];
  return STATS_TABS.filter((t) => built.has(t.id) && t.roles.includes(role));
}

type KeyStore = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const store = (s?: KeyStore): KeyStore | undefined => s ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
const isRange = (v: unknown): v is StatsRange => RANGE_CHOICES.some((r) => r.id === v);

/** The remembered range and tab; a tab this person cannot see (or a broken value) falls back to their first tab. */
export function readView(s: KeyStore | undefined, tabs: readonly TabDef[]): StatsView {
  let raw: unknown = null;
  try {
    raw = JSON.parse(store(s)?.getItem(STATS_VIEW_KEY) ?? 'null');
  } catch {
    raw = null;
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const range = isRange(o.range) ? o.range : DEFAULT_RANGE;
  const tab = tabs.find((t) => t.id === o.tab)?.id ?? tabs[0]?.id ?? null;
  return { range, tab };
}

export function writeView(v: StatsView, s?: KeyStore): void {
  try {
    store(s)?.setItem(STATS_VIEW_KEY, JSON.stringify({ range: v.range, tab: v.tab }));
  } catch {
    /* storage off: the choice lasts until the screen closes */
  }
}
