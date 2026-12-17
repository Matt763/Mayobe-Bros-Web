// The Google Search panel's shaping (pure, unit tested; Task C2). The figures come from Google Search Console through
// the server (GET /v1/stats/search and /v1/stats/indexing), saved once a day.
// Rulings kept here: every number carries its source "Google Search Console" and is never added to, or put in one
// total with, the counter's or the reads count's; a Search Console click is not a visit or a view; the days are Pacific
// Time (Google's days) and the newest is about 3 days old; a day with no figures is a gap (null), never 0; a figure
// Google did not give says "Not collected yet."; two measures with different units (clicks, impressions) are two charts,
// never one chart with two scales; the server's answer is drawn only when it has the documented shape.
import { formatNumber, formatRate, plainText } from './format';
import { longDay, lineTable, type Series } from '../charts/scale';
import { sourceLabel, clampedNote, gapNote, NOT_COLLECTED, LOAD_FAILED, loadedOf, type Loaded, type SearchRow } from './stats';
import { asIndexing } from './readiness';
import { createAnswerGuard } from './freshAnswer';
import type { StatsRange } from './statsView';

export const GOOGLE_SOURCE = sourceLabel('search-console');
export const GOOGLE_DAYS_FOOTER = "Days: Pacific Time (Google's days)";
export const GOOGLE_NOT_CONNECTED = {
  title: 'Google Search is not connected yet.',
  body: 'It shows how often the site appears in Google and how often people click. The owner connects it on the server by adding the Search Console property and a Google sign-in key. Until then this page shows no figures.',
};
/** Connected, but the server has not saved a single day yet (its answer says `since: null` and its totals are 0 only because
 * nothing was read). That is not "0 clicks": it is no figure at all. */
export const GOOGLE_EMPTY = 'Connected. No day has been saved yet; the first one arrives within a day or two.';
export type GoogleBy = 'query' | 'page';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));

export type GoogleState = 'loading' | 'failed' | 'refused' | 'not-connected' | 'empty' | 'ok';

/** An answer of a connected server with no saved day (`since: null`). */
export const isEmptyAnswer = (answer: unknown): boolean => obj(answer).connected === true && obj(answer).since === null;

/** What the panel shows for a loaded answer. An answer that does not say whether it is connected is a failure. */
export function googleState(l: Loaded | null): GoogleState {
  if (!l) return 'loading';
  if (l.state !== 'ok') return l.state;
  if (l.data.connected === false) return 'not-connected';
  if (l.data.connected !== true) return 'failed';
  return isEmptyAnswer(l.data) ? 'empty' : 'ok';
}

/** A click rate as a percent with one decimal ("0.4%"): small rates are the interesting ones here. */
export function ctrText(ctr: number | null | undefined): string {
  return fin(ctr) ? formatRate(ctr) : NOT_COLLECTED;
}
const pos1 = (p: number) => Math.round(p * 10) / 10;

export interface GoogleCard { id: 'clicks' | 'impressions' | 'ctr' | 'position'; label: string; value: string; note: string | null; source: string }

/** The four numbers of the answer's own totals (of what was saved: the top rows of each day). */
export function googleCards(answer: unknown): GoogleCard[] {
  if (isEmptyAnswer(answer)) return []; // nothing saved: the zero totals are not figures
  const t = obj(obj(answer).totals);
  const count = (v: unknown) => (fin(v) ? formatNumber(v) : NOT_COLLECTED);
  return [
    { id: 'clicks', label: 'Clicks from Google', value: count(t.clicks), note: 'People who clicked a Google result for this site.', source: GOOGLE_SOURCE },
    { id: 'impressions', label: 'Times shown in Google', value: count(t.impressions), note: 'Impressions: how often a page of the site appeared in results.', source: GOOGLE_SOURCE },
    { id: 'ctr', label: 'Click rate', value: ctrText(fin(t.ctr) ? t.ctr : null), note: 'Clicks divided by impressions.', source: GOOGLE_SOURCE },
    { id: 'position', label: 'Average position', value: fin(t.position) ? formatNumber(pos1(t.position)) : NOT_COLLECTED, note: '1 is the top of the results. Weighted by impressions.', source: GOOGLE_SOURCE },
  ];
}

type Table = { columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number | null>[] };
export interface GoogleChart { days: string[]; clicks: { series: Series[]; table: Table }; impressions: { series: Series[]; table: Table } }

/** The daily clicks and the daily impressions as TWO charts of one series each; a day with no figures is null. */
export function googleChart(answer: unknown): GoogleChart {
  const days = (Array.isArray(obj(answer).days) && !isEmptyAnswer(answer) ? (obj(answer).days as unknown[]) : []).map(obj).filter((d) => isDay(d.day));
  const names = days.map((d) => d.day as string);
  const one = (name: string, key: 'clicks' | 'impressions') => {
    const series: Series[] = [{ name, points: days.map((d) => (fin(d[key]) ? (d[key] as number) : null)), fold: 'none' }];
    return { series, table: lineTable(series, names) };
  };
  return { days: names, clicks: one('Clicks', 'clicks'), impressions: one('Impressions', 'impressions') };
}

/** The rows of the list, only well-formed ones; a position or click rate Google did not give stays null. */
export function googleRows(answer: unknown): SearchRow[] {
  const rows = Array.isArray(obj(answer).rows) && !isEmptyAnswer(answer) ? (obj(answer).rows as unknown[]) : [];
  const out: SearchRow[] = [];
  for (const r0 of rows) {
    const r = obj(r0);
    if (typeof r.key !== 'string' || !r.key || !fin(r.clicks) || !fin(r.impressions) || r.clicks < 0 || r.impressions < 0) continue;
    // direction marks and invisible characters are removed (a word or an address must read the way it is written)
    out.push({ key: plainText(r.key) || '(blank)', clicks: r.clicks, impressions: r.impressions, ctr: fin(r.ctr) && r.impressions > 0 ? r.ctr : null, position: fin(r.position) && r.position > 0 ? pos1(r.position) : null });
  }
  return out;
}

/** The table of the Words or Pages tab (sortable, with a CSV): the click rate in percent, a gap null ("No data"). */
export function googleTable(answer: unknown, by: GoogleBy): Table {
  return {
    columns: [
      { key: 'name', label: by === 'page' ? 'Page' : 'Word' },
      { key: 'clicks', label: 'Clicks', numeric: true },
      { key: 'impressions', label: 'Impressions', numeric: true },
      { key: 'ctr', label: 'Click rate (%)', numeric: true },
      { key: 'position', label: 'Average position', numeric: true },
    ],
    rows: googleRows(answer).map((r) => ({ name: r.key, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr === null ? null : Math.round(r.ctr * 10000) / 100, position: r.position })),
  };
}

/** The sentences above the lists: the real days (Pacific), the delay, what is saved, a shortened range, gap days, a capped list. */
export function googleNotes(answer: unknown): { range: string | null; days: string; top: string; clamp: string | null; gap: string | null; capped: string | null } {
  const a = obj(answer);
  const r = obj(a.range);
  const delay = fin(a.delayDays) ? a.delayDays : 3;
  const top = fin(a.topPerDay) ? a.topPerDay : 1000;
  const what = a.by === 'page' ? 'pages' : 'words';
  return {
    range: !isEmptyAnswer(answer) && isDay(r.from) && isDay(r.to) ? `${longDay(r.from)} to ${longDay(r.to)}` : null,
    days: `Days are Pacific Time, as Google counts them. Google's figures are about ${delay} days behind, so the newest day is ${delay} days old.`,
    top: `Only the top ${formatNumber(top)} ${what} of each day are saved, so these totals are lower than Search Console shows.${a.by === 'page' ? '' : ' Words Google keeps hidden because few people typed them are left out too.'}`,
    clamp: clampedNote(a),
    gap: gapNote(a.gaps),
    capped: a.truncated === true ? `Only the 200 ${what} with the most clicks are listed. The ones left out have the fewest clicks, and a few clicks is what the list "Good position, few clicks" looks for, so some may be missing from it.` : null,
  };
}

/** The ten words with the most clicks (the server's order), for the Overview. */
export function googleTop(answer: unknown, n = 10): { key: string; clicks: number }[] {
  return googleRows(answer).slice(0, n).map((r) => ({ key: r.key, clicks: r.clicks }));
}

/** The "Indexed articles" figure for the Overview: Google's own verdicts on the articles it was asked about. */
export function googleIndexed(answer: unknown): { value: string; note: string | null; source: string; failed: boolean } {
  const source = GOOGLE_SOURCE;
  const ix = asIndexing(answer);
  if (!ix) return { value: LOAD_FAILED, note: null, source, failed: true };
  if (!ix.connected) return { value: 'Not connected.', note: null, source, failed: false };
  if (ix.indexed === null || ix.inspected === null || ix.inspected === 0) return { value: 'Not checked yet.', note: 'Google is asked about a few articles a day.', source, failed: false };
  const day = (t: string | null) => (t && Number.isFinite(Date.parse(t)) ? longDay(new Date(t).toISOString().slice(0, 10)) : null);
  const [a, b] = [day(ix.checkedFrom), day(ix.checkedTo)];
  const when = a && b ? ` Checked between ${a} and ${b}.` : '';
  const of = ix.articles !== null ? ` The site has ${formatNumber(ix.articles)} indexable articles (articles marked noindex are not counted).` : '';
  return { value: `${formatNumber(ix.indexed)} of ${formatNumber(ix.inspected)}`, note: `Articles Google says are indexed, out of those it was asked about.${of}${when}`, source, failed: false };
}

/** The line above the Overview's Google cards: the source, the real days when something is saved, the caveat that the totals are
 * lower than Search Console shows, and that none of it is the counter's. Always has its spaces (one string, no markup). */
export function googleOverviewIntro(answer: unknown): string {
  const n = googleNotes(answer);
  const days = n.range ? ` Days shown: ${n.range} (Pacific Time).` : '';
  const caveat = isEmptyAnswer(answer) ? '' : ` ${n.top}`;
  return `Source: ${GOOGLE_SOURCE}.${days}${caveat} These are separate from the counter's views above and are never added to them.`;
}

// ---------- loading ----------

export interface GoogleLoad { loading: boolean; words: Loaded | null; pages: Loaded | null }
type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** Loads both lists at once; an answer that comes late (another range was asked for since, or another person signed in) is dropped. */
export function createGoogleController(deps: { call: (route: 'stats.search', args: { range: StatsRange; by: GoogleBy }) => Promise<Answered>; user: () => number | string | null | undefined }) {
  const guard = createAnswerGuard(deps.user);
  return {
    async load(range: StatsRange, set: (s: GoogleLoad) => void): Promise<void> {
      const fresh = guard.begin();
      const state: GoogleLoad = { loading: true, words: null, pages: null };
      set({ ...state });
      let left = 2;
      await Promise.all((['query', 'page'] as const).map(async (by) => {
        const r = await deps.call('stats.search', { range, by });
        if (!fresh()) return;
        state[by === 'query' ? 'words' : 'pages'] = loadedOf(r);
        left -= 1;
        set({ ...state, loading: left > 0 });
      }));
    },
  };
}
