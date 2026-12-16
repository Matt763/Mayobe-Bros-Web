// The Dashboard's site figures (B7, pure, unit tested). Owner and admin: "Views today (so far)" and "Average daily
// visitors (7 days)", only once stats.quality says the counter is connected (cards only for sources that exist), each
// with a sparkline of the week and no percent (today is not a whole day, so nothing is compared with it). A publisher:
// "Views of my posts (7 days)" and nothing site-wide. Every card names its source ("our counter").
// Rulings kept here: a figure that could not be loaded says so (never 0), a refusal says so without Retry, a gap day is
// a gap in the sparkline and in its text, counted and estimated views are never added, a late answer or another person
// signing in is dropped.
import { xDays, weekDay } from '../charts/scale';
import { formatNumber } from './format';
import {
  cardText, failedCard, gapNote, loadedOf, overviewChart, sourceLabel, LOWER_ESTIMATE, NOT_COLLECTED, type Estimated, type Loaded, type SparkData,
} from './stats';
import { createAnswerGuard } from './freshAnswer';

export interface StatsSet { quality: Loaded | null; today: Loaded | null; week: Loaded | null; posts: Loaded | null }
export interface DashCard {
  id: 'views-today' | 'visitors-7' | 'own-views-7';
  label: string;
  value: string;
  notes: string[];
  /** The source in words ("our counter"). */
  source: string;
  /** A longer explanation for the tooltip (the lower-estimate sentence on visitors). */
  title?: string;
  /** What the figure counts, in one sentence, for the tooltip (kept off the card). */
  explain: string;
  spark: SparkData | null;
  sparkText: string;
  retry: boolean;
  loading: boolean;
}

const SOURCE = sourceLabel('counter');
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The counter is a source that exists: stats.quality answered and says so. Anything else (not asked yet, failed,
 * refused, not connected) is "no". */
export function counterConnected(q: Loaded | null | undefined): boolean {
  if (q?.state !== 'ok') return false;
  const list = Array.isArray(q.data.sources) ? q.data.sources : [];
  return list.some((s: unknown) => obj(s).id === 'counter' && obj(s).connected === true);
}

const hasPoints = (s: SparkData) => s.points.some((v) => v !== null);

/** The sparkline in words, so it is never colour or shape alone: every day with its figure, a gap day as "no figures
 * yet", today as "so far", a day with sampled hours as estimated. */
export function sparkSentence(name: string, days: string[], s: SparkData): string {
  const parts = days.map((d, i) => {
    const v = s.points[i];
    if (v === null || v === undefined) return `${weekDay(d)} no figures yet`;
    return `${weekDay(d)} ${formatNumber(v)}${s.partial[i] ? ' so far' : ''}${s.est[i] ? ' (estimated hours)' : ''}`;
  });
  return `${name}: ${parts.join(', ')}.`;
}

const base = (id: DashCard['id'], label: string): DashCard => ({ id, label, value: '', notes: [], source: SOURCE, explain: '', spark: null, sparkText: '', retry: false, loading: false });
const waiting = (id: DashCard['id'], label: string): DashCard => ({ ...base(id, label), loading: true });
const failure = (id: DashCard['id'], label: string, l: Loaded): DashCard => {
  const f = failedCard(l)!;
  return { ...base(id, label), value: f.value, retry: f.retry };
};

const hasDays = (a: Record<string, any>) => Array.isArray(a.series) && a.series.length > 0;

function viewsToday(today: Loaded | null, week: Loaded | null): DashCard {
  const label = 'Views today (so far)';
  if (!today) return waiting('views-today', label);
  if (today.state !== 'ok') return failure('views-today', label, today);
  const a = today.data;
  const est = (a.estimated ?? []) as Estimated;
  const v = hasDays(a) && typeof a.cards?.views === 'number' ? cardText(a.cards.views, est, 'views', num(a.cards.viewsEst)) : cardText(null, est, 'views');
  const c: DashCard = { ...base('views-today', label), value: v.value };
  const shown = v.value !== NOT_COLLECTED;
  if (shown) {
    const until = typeof a.today?.until === 'string' ? `, until ${a.today.until}` : '';
    c.notes.push(`Counted so far${until}`);
    c.explain = 'Dar es Salaam time. Today is not compared with a full day.';
    if (v.note) c.notes.push(v.note);
  }
  const g = gapNote(a.gaps);
  if (g) c.notes.push(g);
  if (week?.state === 'ok') {
    const chart = overviewChart(week.data);
    if (hasPoints(chart.viewsSpark)) {
      c.spark = chart.viewsSpark;
      c.sparkText = sparkSentence('Views per day, last 7 days', chart.days, chart.viewsSpark);
    }
  }
  return c;
}

function visitors7(week: Loaded | null): DashCard {
  const label = 'Average daily visitors (7 days)';
  if (!week) return waiting('visitors-7', label);
  if (week.state !== 'ok') return failure('visitors-7', label, week);
  const a = week.data;
  const est = (a.estimated ?? []) as Estimated;
  const v = hasDays(a) && typeof a.cards?.avgDailyVisitors === 'number' ? cardText(a.cards.avgDailyVisitors, est, 'visitors') : cardText(null, est, 'visitors');
  const c: DashCard = { ...base('visitors-7', label), value: v.value, title: LOWER_ESTIMATE };
  if (v.value !== NOT_COLLECTED) {
    c.explain = 'The mean of the daily figures; today so far is included.';
    if (v.note) c.notes.push(v.note);
  }
  const g = gapNote(a.gaps);
  if (g) c.notes.push(g);
  const chart = overviewChart(a);
  if (hasPoints(chart.visitorsSpark)) {
    c.spark = chart.visitorsSpark;
    c.sparkText = sparkSentence('Visitors per day, last 7 days (at least)', chart.days, chart.visitorsSpark);
  }
  return c;
}

function ownViews(posts: Loaded | null): DashCard {
  const label = 'Views of my posts (7 days)';
  if (!posts) return waiting('own-views-7', label);
  if (posts.state !== 'ok') return failure('own-views-7', label, posts);
  const a = posts.data;
  const rows: unknown[] = Array.isArray(a.rows) ? a.rows : [];
  const range = obj(a.range);
  const total = typeof range.from === 'string' && typeof range.to === 'string' ? xDays(range.from, range.to).length : 0;
  const gaps = Array.isArray(a.gaps) ? a.gaps.length : 0;
  const views = rows.reduce<number>((s, r) => s + num(obj(r).views), 0);
  const estViews = rows.reduce<number>((s, r) => s + num(obj(r).viewsEst), 0);
  if (total > 0 && gaps >= total && rows.length === 0) return { ...base('own-views-7', label), value: NOT_COLLECTED };
  const est = (a.estimated ?? []) as Estimated;
  const t = cardText(views, est, 'views', estViews);
  const c: DashCard = { ...base('own-views-7', label), value: a.truncated === true ? `at least ${t.value}` : t.value };
  c.explain = 'The last 7 days, today so far included.';
  if (a.truncated === true) c.notes.push('The list is cut at 200 posts, so only those are counted.');
  if (t.note) c.notes.push(t.note);
  const g = gapNote(a.gaps);
  if (g) c.notes.push(g);
  return c;
}

/** The cards this role may see, from what the server has answered so far. Owner and admin get none until the counter
 * is known to be connected. `qualityFailed` lets the screen say the figures could not be loaded (and offer Try again). */
export function dashboardCards(role: string | null | undefined, s: StatsSet): { cards: DashCard[]; qualityFailed: boolean } {
  if (role === 'publisher') return { cards: [ownViews(s.posts)], qualityFailed: false };
  if (role !== 'owner' && role !== 'admin') return { cards: [], qualityFailed: false };
  if (s.quality?.state === 'failed') return { cards: [], qualityFailed: true };
  if (!counterConnected(s.quality)) return { cards: [], qualityFailed: false };
  return { cards: [viewsToday(s.today, s.week), visitors7(s.week)], qualityFailed: false };
}

type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** Loads the figures: owner and admin ask stats.quality first and the overview (today, week) only when the counter is
 * connected; a publisher asks their posts. An answer that comes late (another load began, or another person signed in)
 * is dropped and never shown. */
export function createDashboardStats(deps: { call: (route: string, args: unknown) => Promise<Answered>; user: () => number | string | null | undefined }) {
  const guard = createAnswerGuard(deps.user);
  return {
    async load(role: string | null | undefined, set: (s: StatsSet) => void): Promise<void> {
      const fresh = guard.begin();
      let state: StatsSet = { quality: null, today: null, week: null, posts: null };
      const put = (patch: Partial<StatsSet>) => {
        state = { ...state, ...patch };
        set(state);
      };
      if (role === 'publisher') {
        const r = loadedOf(await deps.call('stats.posts', { range: 'week', sort: 'best' }));
        if (fresh()) put({ posts: r });
        return;
      }
      if (role !== 'owner' && role !== 'admin') return;
      const q = loadedOf(await deps.call('stats.quality', { range: 'week' }));
      if (!fresh()) return;
      put({ quality: q });
      if (!counterConnected(q)) return;
      await Promise.all([
        deps.call('stats.overview', { range: 'today' }).then((r) => fresh() && put({ today: loadedOf(r) })),
        deps.call('stats.overview', { range: 'week' }).then((r) => fresh() && put({ week: loadedOf(r) })),
      ]);
    },
  };
}
