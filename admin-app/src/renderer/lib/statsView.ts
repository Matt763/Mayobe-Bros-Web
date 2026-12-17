// The Stats screen's frame (pure, unit tested): which tabs exist, which ones this person may see, the date ranges,
// and the one remembered choice per person (localStorage key mb-admin-stats-view-<userId>: { range, tab }; nothing else
// is stored; the old shared key mb-admin-stats-view is not read or migrated).
// A tab shows only when its panel is built (PANELS, filled by the tasks that build the panels) AND the server gives
// this role that data: a publisher gets Posts only (cms-worker/src/stats/scope.js refuses every other stats route
// with 403 stats_forbidden). Hidden, not disabled; the server refuses the rest anyway.

export type StatsRange = 'today' | 'week' | 'month' | 'year' | 'all';
export type StatsTab = 'overview' | 'realtime' | 'posts' | 'pages' | 'sources' | 'audience' | 'engagement' | 'google' | 'speed' | 'search' | 'notfound' | 'quality';
export type StatsView = { range: StatsRange; tab: StatsTab | null };
export type TabDef = { id: StatsTab; label: string; roles: readonly string[] };

/** One key per signed-in person, so a second person on this computer starts from their own choice. */
export const STATS_VIEW_PREFIX = 'mb-admin-stats-view-';
export const viewKey = (userId: number | string) => `${STATS_VIEW_PREFIX}${userId}`;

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
  { id: 'google', label: 'Google Search', roles: STAFF },
  { id: 'speed', label: 'Page speed', roles: STAFF },
  { id: 'search', label: 'On-site search', roles: STAFF },
  { id: 'notfound', label: '404 pages', roles: STAFF },
  { id: 'quality', label: 'Data quality', roles: STAFF },
];

/** The panels that exist. Each panel task (B4 to B7; B6 built pages, sources, audience, engagement, search and notfound; B7 built quality; C2 built google; C3 built speed) adds its tab here when it builds the panel. */
export const PANELS: ReadonlySet<StatsTab> = new Set<StatsTab>(['overview', 'realtime', 'posts', 'pages', 'sources', 'audience', 'engagement', 'google', 'speed', 'search', 'notfound', 'quality']);

/** The tabs this role sees: built and allowed. */
export function tabsFor(role: string | null | undefined, built: ReadonlySet<StatsTab> = PANELS): TabDef[] {
  if (!role) return [];
  return STATS_TABS.filter((t) => built.has(t.id) && t.roles.includes(role));
}

type KeyStore = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const store = (s?: KeyStore): KeyStore | undefined => s ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
const isRange = (v: unknown): v is StatsRange => RANGE_CHOICES.some((r) => r.id === v);

const okId = (id: unknown): id is number | string => (typeof id === 'number' && Number.isInteger(id) && id > 0) || (typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id));

/** The remembered range and tab of this person; a tab they cannot see (or a broken value, or no person) falls back to
 * their first tab and Week. */
export function readView(s: KeyStore | undefined, tabs: readonly TabDef[], userId?: number | string | null): StatsView {
  let raw: unknown = null;
  try {
    raw = okId(userId) ? JSON.parse(store(s)?.getItem(viewKey(userId)) ?? 'null') : null;
  } catch {
    raw = null;
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const range = isRange(o.range) ? o.range : DEFAULT_RANGE;
  const tab = tabs.find((t) => t.id === o.tab)?.id ?? tabs[0]?.id ?? null;
  return { range, tab };
}

export function writeView(v: StatsView, s?: KeyStore, userId?: number | string | null): void {
  if (!okId(userId)) return; // nobody signed in: nothing is remembered
  try {
    store(s)?.setItem(viewKey(userId), JSON.stringify({ range: v.range, tab: v.tab }));
  } catch {
    /* storage off: the choice lasts until the screen closes */
  }
}
