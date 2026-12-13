// Stats > Posts and the per-post view (pure, unit tested): the five rankings with their one-line rules, the rows
// (age, views, change, sparkline), the sentences of the per-post view and who may open it.
// Rulings kept here (Amendment A, B5):
// - every tab says its rule in one line, the same words the server uses (Best = most views in the range; Weakest =
//   fewest views among posts older than 30 days; Rising and Falling = the biggest change against the earlier period of
//   the same length, at least 20 views on one side; No readers = no views in the last 30 days);
// - Rising and Falling rows give the absolute change first ("+48 views, from 12 to 60") and the percent only when the
//   smaller side is 50 or more; a row whose comparison is estimated is marked "estimated";
// - under 20 views a row says "Not enough data yet" (no sparkline); 1 to 4 views say "fewer than 5";
// - counted and estimated views are never added; a gap is a gap, never 0; shares are whole percents;
// - the per-post view compares "first 7 days" with "last 7 complete days" in words, only when both are whole, exact
//   and apart; engagement (source engage, UTC days) and Search Console are separate cards.
import { countText, formatNumber, longDay, type BarRow } from '../charts/scale';
import { createAnswerGuard } from './freshAnswer';
import { overviewChart, sourceLabel, loadedOf, NOT_COLLECTED, LOAD_FAILED, type Loaded } from './stats';
import { tickMarks } from './statsCompare';
import type { StatsRange } from './statsView';

export type PostSort = 'best' | 'weakest' | 'rising' | 'falling' | 'none';

export const POST_TABS: readonly { id: PostSort; label: string; rule: string }[] = [
  { id: 'best', label: 'Best', rule: 'Best: the posts with the most views in the chosen range.' },
  { id: 'weakest', label: 'Weakest', rule: 'Weakest: the posts with the fewest views in the chosen range, only posts older than 30 days.' },
  { id: 'rising', label: 'Rising', rule: 'Rising: the biggest gain in views against the period before, whole days only, at least 20 views on one side.' },
  { id: 'falling', label: 'Falling', rule: 'Falling: the biggest loss in views against the period before, whole days only, at least 20 views on one side.' },
  { id: 'none', label: 'No readers in 30 days', rule: 'No readers: posts older than 30 days with no views in the last 30 days.' },
];

export const NOT_ENOUGH = 'Not enough data yet';
export const MIN_ENOUGH = 20;
export const PCT_FLOOR = 50;
export const POST_REFUSED = "This post's numbers are for its author and the editors.";
export const POST_NOT_FOUND = 'This post was not found.';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d: unknown): d is string => typeof d === 'string' && DAY_RE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const MS = 86_400_000;
const dayNo = (d: string): number => Math.round(Date.parse(`${d}T00:00:00Z`) / MS);
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * MS).toISOString().slice(0, 10);
const plural = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;
const isTrend = (s: PostSort) => s === 'rising' || s === 'falling';

/** Rising and Falling compare two equal periods: All time has no earlier period. */
export const needsRange = (sort: PostSort, range: StatsRange): boolean => isTrend(sort) && range === 'all';

// ---------- who may open it ----------

/** The "Stats" row action: a published post; owner and admin on any, a publisher only on their own (by author name,
 * as the Mine filter does). The server refuses the rest anyway. */
export function canSeeStats(role: string | null | undefined, row: { author: string | null; status: string; date?: string | null }, myName: string, today?: string): boolean {
  if (!role || row.status === 'draft') return false;
  if (today && isDay(row.date) && row.date > today) return false; // scheduled: nothing counted yet
  if (role === 'owner' || role === 'admin') return true;
  return role === 'publisher' && Boolean(myName) && row.author === myName;
}

// ---------- rows ----------

/** "published 12 days ago". */
export function ageText(date: string | null | undefined, today: string): string {
  if (!isDay(date) || !isDay(today)) return '';
  const n = dayNo(today) - dayNo(date);
  if (n < 0) return 'not published yet';
  if (n === 0) return 'published today';
  if (n === 1) return 'published yesterday';
  if (n < 60) return `published ${n} days ago`;
  if (n < 730) return `published ${Math.floor(n / 30)} months ago`;
  return `published ${Math.floor(n / 365)} years ago`;
}

/** The change of a Rising or Falling row: the absolute change first, the percent only when the smaller side is 50 or more. */
export function changeText(current: number, previous: number): { main: string; pct: string | null } {
  const d = current - previous;
  const sign = d >= 0 ? '+' : '-';
  const n = Math.abs(d);
  const main = `${sign}${formatNumber(n)} ${n === 1 ? 'view' : 'views'}, from ${formatNumber(previous)} to ${formatNumber(current)}`;
  const pct = Math.min(current, previous) >= PCT_FLOOR && previous > 0 ? `${sign}${Math.round((n / previous) * 100)}%` : null;
  return { main, pct };
}

export interface RankRow {
  slug: string;
  title: string;
  age: string;
  views: string;
  /** The estimated views of sampled hours, said apart; null when there are none. */
  estNote: string | null;
  notEnough: boolean;
  change: { main: string; pct: string | null } | null;
  estimatedMark: boolean;
  spark: { points: (number | null)[]; est: boolean[] } | null;
  sparkText: string;
}

export function rankRow(rowIn: unknown, sort: PostSort, today: string): RankRow {
  const r = obj(rowIn);
  const views = num(r.views);
  const viewsEst = num(r.viewsEst);
  // rising and falling rows already passed the 20-view floor on one side on the server: the floor is for the others
  const small = sort !== 'none' && !isTrend(sort) && views + viewsEst < MIN_ENOUGH;
  const points = list(r.spark).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
  const estPts = list(r.sparkEst);
  const est = points.map((_, i) => points[i] !== null && num(estPts[i]) > 0);
  const total = points.reduce<number>((s, v) => s + (v ?? 0), 0);
  const gaps = points.filter((v) => v === null).length;
  const sparkText = points.length
    ? `Last 30 complete days: ${plural(total, 'counted view', 'counted views')}.${gaps ? ` ${plural(gaps, 'day', 'days')} without figures.` : ''}`
    : '';
  let change: RankRow['change'] = null;
  if (isTrend(sort)) {
    const c = obj(r.complete);
    const p = obj(r.previous);
    if (typeof c.views === 'number' && typeof p.views === 'number') change = changeText(c.views, p.views);
  }
  return {
    slug: String(r.slug ?? ''),
    title: typeof r.title === 'string' && r.title ? r.title : String(r.slug ?? ''),
    age: ageText(isDay(r.date) ? r.date : null, today),
    views: sort === 'none' ? 'No views in the last 30 days' : `${countText(views)} counted ${views === 1 ? 'view' : 'views'}`,
    estNote: viewsEst > 0 ? `Plus about ${formatNumber(viewsEst)} estimated views from a sample, not added to the number.` : null,
    notEnough: small,
    change,
    estimatedMark: r.estimated === true,
    spark: points.some((v) => v !== null) ? { points, est } : null,
    sparkText: points.length ? sparkText : '',
  };
}

/** Why a list is empty, in words. `answer` is the server's answer (or null when nothing was asked). */
export function emptyText(sort: PostSort, answer: unknown, range: StatsRange): string {
  if (needsRange(sort, range)) return 'Rising and falling compare two periods of the same length, so All time has none. Choose Week, Month or Year.';
  if (isTrend(sort) && obj(answer).reason === 'no_complete_comparison') {
    return 'Today has no whole day to compare with. Choose Week, Month or Year.';
  }
  if (sort === 'best') return 'No post has views in this range.';
  if (sort === 'weakest') return 'No post is older than 30 days yet.';
  if (sort === 'none') return 'Every post older than 30 days has had readers in the last 30 days.';
  return `No post ${sort === 'rising' ? 'gained' : 'lost'} at least 20 views against the period before.`;
}

/** A line under a Rising or Falling list when a comparison window has a gap or sampled hours (the server then ranks
 * only posts with at least 50 exact views on each side). */
export function trendNote(answer: unknown): string | null {
  const w = obj(obj(answer).compareWindow);
  const bad = [w.complete, w.previous].some((x) => list(obj(x).gaps).length > 0 || list(obj(x).estimated).length > 0);
  return bad ? 'Some days in these periods have no figures or are partly estimated, so only posts with at least 50 exact views on each side are listed.' : null;
}

// ---------- the per-post view ----------

/** The chart of a post since it was published: counted views per day, estimated days dashed, today so far dotted. */
export function postChart(answer: unknown, today: string) {
  const a = obj(answer);
  const to = obj(a.range).to;
  return overviewChart({ ...a, today: to === today ? { until: null } : undefined, previous: undefined });
}

/** The published day as day 0 (a diamond titled "Published"), plus the days the server could not give figures for. */
export function postMarks(answer: unknown, days: string[]) {
  const a = obj(answer);
  const date = obj(a.post).date;
  const pubs = isDay(date) ? [{ slug: 'published', title: 'Published', status: 'live', date }] : [];
  return tickMarks(days, pubs, a.states, 'day');
}

/** "In its first 7 days this post had 140 counted views. In the last 7 complete days it had 35." Only when the post is
 * at least 14 days old and all 14 days have figures; sampled days are named. */
export function firstLastSentence(answer: unknown, today: string): string {
  const a = obj(answer);
  const date = obj(a.post).date;
  if (!isDay(date)) return 'This post has no publishing date, so its first days cannot be shown.';
  if (dayNo(today) - dayNo(date) < 14) return 'This post is under 14 days old, so its first 7 days and its last 7 days overlap. They are compared once it is 14 days old.';
  const late = sinceNote(a);
  if (late) return `${late.replace(/\.$/, '')}, after this post was published, so its first 7 days cannot be compared.`;
  const first = Array.from({ length: 7 }, (_, i) => addDays(date, i));
  const last = Array.from({ length: 7 }, (_, i) => addDays(today, -7 + i));
  const byDay = new Map<string, { views: number; est: number }>();
  for (const s of list(a.series)) {
    const o = obj(s);
    if (isDay(o.day)) byDay.set(o.day, { views: num(o.views), est: num(o.viewsEst) });
  }
  const gaps = new Set(list(a.gaps).filter(isDay));
  const need = [...first, ...last];
  if (need.some((d) => gaps.has(d) || !byDay.has(d))) return 'Some of these days have no figures yet, so the two periods are not compared.';
  const sum = (ds: string[]) => ds.reduce((s, d) => s + byDay.get(d)!.views, 0);
  const sampled = new Set(list(a.estimated).map((e) => obj(e).day).filter(isDay));
  const nSampled = need.filter((d) => sampled.has(d)).length;
  const f = sum(first);
  const l = sum(last);
  const base = `In its first 7 days this post had ${countText(f)} counted ${f === 1 ? 'view' : 'views'}. In the last 7 complete days it had ${countText(l)}.`;
  return nSampled ? `${base} Hours on ${formatNumber(nSampled)} of these days were sampled; their estimated views are kept apart.` : base;
}

/** The top 5 sources as bars: the number and its whole-percent share of the counted views (exact views only). */
export function postSourceRows(answer: unknown): BarRow[] {
  const a = obj(answer);
  const total = num(obj(a.cards).views);
  const rows: BarRow[] = [];
  list(a.sources).slice(0, 5).forEach((s, i) => {
    const o = obj(s);
    const v = num(o.views);
    const name = typeof o.channel === 'string' && o.channel ? o.channel : '(direct or not known)';
    const display = v < 5 && v > 0 ? countText(v) : total > 0 ? `${formatNumber(v)} (${Math.round((v / total) * 100)}%)` : formatNumber(v);
    rows.push({ key: `src-${i}-${name}`, label: name, value: v, display });
  });
  return rows;
}

export interface EngageCard { label: string; value: string; note: string | null; source: string }

/** Engagement: its own cards, source "reads count" (UTC days). */
export function engageCards(answer: unknown): EngageCard[] {
  const a = obj(answer);
  const e = a.engage && typeof a.engage === 'object' ? obj(a.engage) : null;
  const src = sourceLabel(typeof obj(a.sourceOf).engage === 'string' ? (obj(a.sourceOf).engage as string) : 'engage');
  const val = (k: string) => (e && typeof e[k] === 'number' && Number.isFinite(e[k]) ? formatNumber(e[k] as number) : NOT_COLLECTED);
  return [
    { label: 'Engaged reads', value: val('reads'), note: 'Counted per UTC day, not Dar es Salaam day.', source: src },
    { label: 'Comments', value: val('comments'), note: null, source: src },
  ];
}

/** Search Console clicks and impressions: only when the server sends them (Part C). Null until then; never invented. */
export function searchCard(answer: unknown): { clicks: string; impressions: string; source: string } | null {
  const s = obj(answer).search;
  if (!s || typeof s !== 'object') return null;
  const o = obj(s);
  if (typeof o.clicks !== 'number' || typeof o.impressions !== 'number' || !Number.isFinite(o.clicks) || !Number.isFinite(o.impressions)) return null;
  return { clicks: formatNumber(o.clicks), impressions: formatNumber(o.impressions), source: sourceLabel('search-console') };
}

// ---------- what a request came back as ----------

export type PostLoad = Loaded | { state: 'missing' };
type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** A per-post call's result: data, the server's refusal (403: the post is another author's), "not found" (404) or a
 * failure (anything else). */
export function postLoadOf(r: Answered): PostLoad {
  if (!r.ok && r.status === 404) return { state: 'missing' };
  return loadedOf(r);
}

/** The words under a per-post call that gave no figures: the refusal sentence (no retry), "not found" (no retry) or
 * the failure with Retry. Null when there is data. */
export function postFailure(l: PostLoad | null): { text: string; retry: boolean } | null {
  if (!l || l.state === 'ok') return null;
  if (l.state === 'refused') return { text: POST_REFUSED, retry: false };
  if (l.state === 'missing') return { text: POST_NOT_FOUND, retry: false };
  return { text: LOAD_FAILED, retry: true };
}

/** The request of the Posts tab: null when nothing is asked (Rising and Falling on All time). */
export function postsRequest(sort: PostSort, range: StatsRange): { range: StatsRange; sort: PostSort } | null {
  return needsRange(sort, range) ? null : { range, sort };
}

/** When the counter started after the post was published, the figures are "since counting began", and this says so. */
export function sinceNote(answer: unknown): string | null {
  const a = obj(answer);
  const date = obj(a.post).date;
  if (!isDay(a.since) || !isDay(date) || a.since <= date) return null;
  return `Counting began on ${longDay(a.since)}; views before that day were not counted.`;
}

/** The periods a Rising or Falling change compares (whole days, today left out). Null when the answer has none. */
export function compareLine(answer: unknown): string | null {
  const a = obj(answer);
  const cur = obj(obj(obj(a.compareWindow).complete).range);
  const prev = obj(a.compare);
  if (!isDay(cur.from) || !isDay(cur.to) || !isDay(prev.from) || !isDay(prev.to)) return null;
  return `Change is for whole days: ${longDay(cur.from)} to ${longDay(cur.to)}, against ${longDay(prev.from)} to ${longDay(prev.to)}. Today is left out.`;
}

// ---------- the panels' loading (no Svelte here: unit tested with a stubbed bridge) ----------

export interface PostsLoadState { loading: boolean; loaded: Loaded | null }
export interface PostLoadState { loading: boolean; loaded: PostLoad | null }

/** What the Posts panel and the post view do with answers: one guard per kind, so an answer that comes late (another
 * tab, range or post was asked for since, or another person signed in) is dropped and never shown. */
export function createPostsController(deps: { call: (route: string, args: unknown) => Promise<Answered>; user: () => number | string | null | undefined }) {
  const listGuard = createAnswerGuard(deps.user);
  const postGuard = createAnswerGuard(deps.user);
  return {
    async list(sort: PostSort, range: StatsRange, set: (s: PostsLoadState) => void): Promise<void> {
      const fresh = listGuard.begin();
      const q = postsRequest(sort, range);
      if (!q) return set({ loading: false, loaded: null });
      set({ loading: true, loaded: null });
      const a = await deps.call('stats.posts', q);
      if (!fresh()) return;
      set({ loading: false, loaded: loadedOf(a) });
    },
    async post(slug: string, set: (s: PostLoadState) => void): Promise<void> {
      const fresh = postGuard.begin();
      set({ loading: true, loaded: null });
      const a = await deps.call('stats.post', { slug, range: 'since-publish' });
      if (!fresh()) return;
      set({ loading: false, loaded: postLoadOf(a) });
    },
  };
}
