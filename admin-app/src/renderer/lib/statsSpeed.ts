// The Page speed panel's shaping and the Overview's Cloudflare card (pure, unit tested; Task C3). The figures come from
// Cloudflare Web Analytics through the server (GET /v1/stats/speed), saved once a day.
// Rulings kept here: Cloudflare's visits and page views are their OWN sampled source ("Cloudflare Web Analytics
// (sampled)"): they are never added to, merged with or drawn on the counter's; they are summed only within this source,
// only over the days that have them, and the covered days are said in words; a day with no figures is null (a gap or a
// break), never 0; a status is a word AND an icon, worked out here from the value (never colour alone); the speed values
// are Cloudflare's 75th percentile of ONE DAY, so for a range the panel shows the newest day and the median of the daily
// values and says which is which; every sentence the server sends in `notes` is shown as it came; the days are UTC; the
// server's answer is drawn only when it has the documented shape (a connected answer with an unknown state is a failure).
import { plainText, formatNumber, formatVital } from './format';
import { longDay, lineTable, type Series } from '../charts/scale';
import {
  clampedNote, effectiveRangeLabel, gapNote, loadedOf, vitalStatus, VITAL_WORDS, type Loaded, type VitalMetric, type VitalStatus,
} from './stats';
import { createAnswerGuard } from './freshAnswer';
import type { StatsRange } from './statsView';

export const SPEED_SOURCE = 'Cloudflare Web Analytics (sampled)';
export const SPEED_DAYS_FOOTER = 'Days: UTC, as Cloudflare counts them';
export const SPEED_NOT_CONNECTED = {
  title: 'Page speed is not connected yet.',
  body: 'It shows how fast the pages load for readers and how many visits Cloudflare saw. The owner connects Cloudflare Web Analytics on the server by adding the account token and the site tag. Until then this page shows no figures.',
};
/** Connected, but the server has not saved a single day yet. That is not "0 visits": it is no figure at all. */
export const SPEED_EMPTY = 'Connected. No day has been saved yet; the first one arrives within a day or two.';
export const SPEED_COULD_NOT_READ = 'Cloudflare could not be read the last time it was asked.';
export const SPEED_TODAY_FALLBACK = 'Today is not available yet: Cloudflare\'s day (UTC) is saved after it has ended. This shows yesterday (UTC), the newest day saved.';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const METRICS: readonly VitalMetric[] = ['lcp', 'inp', 'cls'];

export type SpeedState = 'loading' | 'failed' | 'refused' | 'not-connected' | 'empty' | 'failing' | 'ok';

/** What the panel shows for a loaded answer. An answer that does not say whether it is connected, or that has a state we do not know, is a failure. */
export function speedState(l: Loaded | null): SpeedState {
  if (!l) return 'loading';
  if (l.state !== 'ok') return l.state;
  const a = l.data;
  if (a.connected === false) return 'not-connected';
  if (a.connected !== true) return 'failed';
  if (a.state === 'failing') return 'failing';
  if (a.state !== 'ok' && a.state !== 'empty') return 'failed';
  return a.state === 'empty' || a.since === null ? 'empty' : 'ok';
}

const daysOf = (answer: unknown): Record<string, unknown>[] => (Array.isArray(obj(answer).days) ? (obj(answer).days as unknown[]) : []).map(obj).filter((d) => isDay(d.day));

// ---------- the three vitals ----------

const VITAL_DEF: Record<VitalMetric, { label: string; full: string; what: string; rule: string }> = {
  lcp: { label: 'LCP', full: 'Largest Contentful Paint', what: 'How long the main content takes to show.', rule: 'Good: 2.5 s or less. Poor: over 4 s.' },
  inp: { label: 'INP', full: 'Interaction to Next Paint', what: 'How fast the page reacts to a tap or a click.', rule: 'Good: 200 ms or less. Poor: over 500 ms.' },
  cls: { label: 'CLS', full: 'Cumulative Layout Shift', what: 'How much the page jumps around while it loads.', rule: 'Good: 0.1 or less. Poor: over 0.25.' },
};
const ICON: Record<VitalStatus, 'circle-check' | 'circle-alert' | 'circle-x'> = { good: 'circle-check', 'needs-work': 'circle-alert', poor: 'circle-x' };

/** The one wording for a number Cloudflare gave no figure for (Overview card, panel, table and CSV). */
export const NO_DATA = 'No data';

/** 2400 ms as "2.40 s", 180 ms as "180 ms", a layout score as "0.080" (lib/format.ts formatVital). */
export const vitalValueText = formatVital;
// the value as a chart and table number: LCP in seconds on the chart, in ms in the table
const chartValue = (m: VitalMetric, v: number) => (m === 'lcp' ? Math.round(v) / 1000 : m === 'inp' ? Math.round(v) : Math.round(v * 10000) / 10000);
const tableValue = (m: VitalMetric, v: number) => (m === 'cls' ? Math.round(v * 10000) / 10000 : Math.round(v));

export interface VitalReading { text: string; status: VitalStatus; word: string; icon: 'circle-check' | 'circle-alert' | 'circle-x'; day?: string; days?: number }
export interface VitalCard {
  id: VitalMetric; label: string; full: string; what: string; rule: string;
  latestLabel: string; medianLabel: string;
  latest: VitalReading | null; median: VitalReading | null;
}

function reading(metric: VitalMetric, raw: unknown, extra: Partial<VitalReading> = {}): VitalReading | null {
  const o = obj(raw);
  const status = vitalStatus(metric, o.value);
  if (!status || !fin(o.value)) return null;
  return { text: vitalValueText(metric, o.value), status, word: VITAL_WORDS[status], icon: ICON[status], ...extra };
}

/** What the two readings on a card are, said once in the card's "i" (the card itself only says "Latest day" and "Typical day"). */
export const LATEST_DEFINITION = 'Latest day: the newest day with a value, as its daily 75th percentile.';
export const TYPICAL_DEFINITION = 'Typical day: the middle of the daily 75th percentiles in this range. It is not the 75th percentile of the whole range.';

/** The three cards: the newest day with a value, and the middle of the daily values in the range; the word and icon come from the value. */
export function vitalCards(answer: unknown): VitalCard[] {
  const a = obj(answer);
  return METRICS.map((id) => {
    const l = obj(obj(a.latest)[id]);
    const m = obj(obj(a.median)[id]);
    return {
      id, ...VITAL_DEF[id],
      latestLabel: 'Latest day',
      medianLabel: 'Typical day',
      latest: reading(id, l, isDay(l.day) ? { day: longDay(l.day) } : {}),
      median: reading(id, m, fin(m.days) ? { days: m.days } : {}),
    };
  });
}

type Table = { columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number | null>[] };
export interface VitalChart { days: string[]; series: Series[]; table: Table }

/** One chart per vital (different units, never one chart with two scales); a day without a value is null, which the chart draws as a break. */
export function vitalChart(answer: unknown, metric: VitalMetric): VitalChart {
  const days = daysOf(answer);
  const names = days.map((d) => d.day as string);
  const unit = metric === 'lcp' ? ' (s)' : metric === 'inp' ? ' (ms)' : '';
  const series: Series[] = [{ name: `${VITAL_DEF[metric].label}${unit}`, points: days.map((d) => (fin(d[metric]) && d[metric] >= 0 ? chartValue(metric, d[metric]) : null)), fold: 'none' }];
  return { days: names, series, table: lineTable(series, names) };
}

// ---------- Cloudflare's visits (their own block) ----------

export interface CfVisits { visits: number | null; pageviews: number | null; covered: number; total: number; coverage: string }

/** "6 of 7 days, one day has no data": how many days of the range have visits. */
export function coverageText(covered: number, total: number): string {
  const base = `${covered} of ${total} ${total === 1 ? 'day' : 'days'}`;
  const missing = total - covered;
  if (missing <= 0) return base;
  return `${base}, ${missing === 1 ? 'one day has' : `${missing} days have`} no data`;
}

/** Visits and page views of this source over the days of this answer that have them (a null day is left out, never added as 0). */
export function cfVisits(answer: unknown): CfVisits {
  const days = daysOf(answer);
  let visits = 0;
  let pageviews = 0;
  let covered = 0;
  let pvDays = 0;
  for (const d of days) {
    if (fin(d.visits) && d.visits >= 0) { visits += d.visits; covered++; }
    if (fin(d.pageviews) && d.pageviews >= 0) { pageviews += d.pageviews; pvDays++; }
  }
  return { visits: covered ? visits : null, pageviews: pvDays ? pageviews : null, covered, total: days.length, coverage: coverageText(covered, days.length) };
}

export interface VisitsChart { days: string[]; series: Series[]; table: Table }
/** The daily visits of Cloudflare as one series of its own chart; a day with none is a break. */
export function visitsChart(answer: unknown): VisitsChart {
  const days = daysOf(answer);
  const names = days.map((d) => d.day as string);
  const series: Series[] = [{ name: 'Visits (sampled)', points: days.map((d) => (fin(d.visits) && d.visits >= 0 ? d.visits : null)), fold: 'none' }];
  return { days: names, series, table: lineTable(series, names) };
}

// ---------- the history chart of the Overview's Cloudflare group ----------

/** The group's heading: Cloudflare's count is the history from before the site's own counter, and it is sampled. */
export const CF_GROUP_TITLE = 'Earlier visits (Cloudflare, sampled)';
export const CF_HISTORY_TITLE = 'Visits per day, counted by Cloudflare';
/** Why Cloudflare's total is far above the counter's (found 2026-12-24: 61,473 of 61,832 page views in one day were desktop Chrome, one page each). */
export const CF_PROGRAMS = 'Cloudflare also counts programs that load pages in a desktop browser. On some days they are most of its total. Few of them pose as a phone, so the figure for phones and tablets is closer to real readers. It leaves out readers on a computer.';
/** One quiet sentence above the group while the site's own counter has no day with views in the range. */
export const CF_COUNTER_NEW = 'The site\'s own counter started recently. Its numbers fill in above as visitors arrive; this is Cloudflare\'s count of the days before.';
export const CF_NOTE_SAMPLED = 'Sampled: Cloudflare counts a share of the page loads and scales it up.';
export const CF_NOTE_BREAKS = 'A break in the line is a day Cloudflare recorded no events for. It is not zero.';
/** A line needs two days; one day (Today shows yesterday) is left to the two cards. */
export const CF_HISTORY_MIN_DAYS = 2;

export interface CfHistory {
  title: string; source: string; footer: string; note: string | null;
  days: string[]; series: Series[]; table: Table;
  /** Days of the range with a figure, and days without one (drawn as breaks, "No data" in the table). */
  withVisits: number; withoutVisits: number;
}

/**
 * The daily visits of Cloudflare as a chart of its own, from the saved days of the answer: a day with no figure (a gap, a day
 * Cloudflare recorded no events for, or a day not saved) is a break (null), never 0; the series, the title, the note and the
 * source all say "sampled"/"Cloudflare". null when there is no line to draw (fewer than two days, or no day with visits).
 */
export function cloudflareHistory(answer: unknown): CfHistory | null {
  const v = visitsChart(answer);
  const points = v.series[0].points;
  const withVisits = points.filter((p) => p !== null).length;
  if (v.days.length < CF_HISTORY_MIN_DAYS || withVisits === 0) return null;
  const withoutVisits = points.length - withVisits;
  const sampled = daysOf(answer).some((d) => d.sampled === true);
  const note = [sampled ? CF_NOTE_SAMPLED : '', withoutVisits ? CF_NOTE_BREAKS : ''].filter(Boolean).join(' ');
  return { title: CF_HISTORY_TITLE, source: SPEED_SOURCE, footer: SPEED_DAYS_FOOTER, note: note || null, days: v.days, series: v.series, table: v.table, withVisits, withoutVisits };
}

/** The daily rows (sortable, with a CSV): the vitals in ms (LCP, INP) and as a score (CLS), the visits and page views; a gap is null ("No data"). */
export function speedTable(answer: unknown): Table {
  const val = (m: VitalMetric, v: unknown) => (fin(v) && v >= 0 ? tableValue(m, v) : null);
  const count = (v: unknown) => (fin(v) && v >= 0 ? v : null);
  return {
    columns: [
      { key: 'day', label: 'Day' },
      { key: 'lcp', label: 'LCP (ms)', numeric: true },
      { key: 'inp', label: 'INP (ms)', numeric: true },
      { key: 'cls', label: 'CLS', numeric: true },
      { key: 'visits', label: 'Visits', numeric: true },
      { key: 'pageviews', label: 'Page views', numeric: true },
    ],
    rows: daysOf(answer).map((d) => ({ day: d.day as string, lcp: val('lcp', d.lcp), inp: val('inp', d.inp), cls: val('cls', d.cls), visits: count(d.visits), pageviews: count(d.pageviews) })),
  };
}

// ---------- notes ----------

export interface SpeedNote { id: string; text: string }
export interface SpeedNotes {
  range: string | null; rangeLabel: string; clamp: string | null; gap: string | null; notes: SpeedNote[]; lastSaved: string | null;
}

/** The server's notes, as they came (control and direction characters taken out); only well-formed ones. */
function serverNotes(answer: unknown): SpeedNote[] {
  const list = Array.isArray(obj(answer).notes) ? (obj(answer).notes as unknown[]) : [];
  const out: SpeedNote[] = [];
  for (const n of list) {
    const o = obj(n);
    if (typeof o.id !== 'string' || typeof o.text !== 'string') continue;
    const text = plainText(o.text);
    if (text) out.push({ id: o.id, text });
  }
  return out;
}

/** The newest day that has any figure (a visit count or a speed value), in words; null when none. */
function lastSavedDay(answer: unknown): string | null {
  const has = (d: Record<string, unknown>) => fin(d.visits) || fin(d.pageviews) || METRICS.some((m) => fin(d[m]));
  const days = daysOf(answer).filter(has).map((d) => d.day as string).sort();
  return days.length ? longDay(days[days.length - 1]) : null;
}

/** The words above the figures: the real days, the range label (the real one when the server shortened it; yesterday for "Today"),
 * the shortened-range sentence, gap days, every note of the server, and the last day with figures (for a failing sync). */
export function speedNotes(answer: unknown, range: StatsRange): SpeedNotes {
  const a = obj(answer);
  const r = obj(a.range);
  const notes = serverNotes(answer);
  const today = a.asked === 'today';
  if (today && !notes.some((n) => n.id === 'today')) notes.push({ id: 'today', text: SPEED_TODAY_FALLBACK });
  const empty = a.since === null;
  const clamp = clampedNote(answer);
  return {
    range: !empty && isDay(r.from) && isDay(r.to) ? `${longDay(r.from)} to ${longDay(r.to)}` : null,
    rangeLabel: today && !clamp ? 'Yesterday (the newest day saved)' : effectiveRangeLabel(range, typeof a.since === 'string' ? a.since : null, answer),
    clamp,
    gap: gapNote(a.gaps),
    notes,
    lastSaved: lastSavedDay(answer),
  };
}

/** The server's fixed sentence about the last failed sync, cleaned; a plain sentence when it gave none. */
export function speedFailure(answer: unknown): string {
  const t = typeof obj(answer).lastError === 'string' ? plainText(obj(answer).lastError as string).slice(0, 200) : '';
  return t || SPEED_COULD_NOT_READ;
}

// ---------- the Overview card ----------

export type CloudflareCard =
  | { kind: 'loading' }
  | { kind: 'fail'; value: string; retry: boolean }
  | { kind: 'quiet'; text: string }
  | {
      kind: 'figures'; visits: string; pageviews: string; coverage: string; source: string; rangeLabel: string; clamp: string | null;
      notes: SpeedNote[]; failure: string | null; lastSaved: string | null; chart: CfHistory | null;
      /** Page views from phones and tablets, on the days Cloudflare gave the split; null without one (and with an older server). */
      phones: { value: string; coverage: string } | null;
    };

/** What the Overview's "Cloudflare visits (sampled)" group shows. Not connected, empty or no day with visits: one quiet line, no figure. */
export function cloudflareCard(l: Loaded | null, range: StatsRange): CloudflareCard {
  const st = speedState(l);
  if (st === 'loading') return { kind: 'loading' };
  if (st === 'failed') return { kind: 'fail', value: 'Could not load this.', retry: true };
  if (st === 'refused') return { kind: 'fail', value: 'Your role cannot see these figures.', retry: false };
  if (st === 'not-connected') return { kind: 'quiet', text: 'Cloudflare Web Analytics is not connected yet. The owner sets it up on the server.' };
  const a = l?.state === 'ok' ? l.data : {};
  if (st === 'empty') return { kind: 'quiet', text: SPEED_EMPTY };
  const failure = st === 'failing' ? speedFailure(a) : null;
  const v = cfVisits(a);
  if (v.visits === null) return { kind: 'quiet', text: failure ? `${failure}. No day with visits has been saved.` : 'No day in this range has visits to show.' };
  const n = speedNotes(a, range);
  const p = obj(a.phones);
  return {
    kind: 'figures',
    phones: fin(p.pageviews) && fin(p.days) && p.days > 0 ? { value: formatNumber(p.pageviews), coverage: coverageText(p.days, daysOf(a).length) } : null,
    visits: formatNumber(v.visits),
    pageviews: v.pageviews === null ? NO_DATA : formatNumber(v.pageviews),
    coverage: v.coverage,
    source: SPEED_SOURCE,
    rangeLabel: n.rangeLabel,
    clamp: n.clamp,
    notes: n.notes.filter((x) => x.id === 'sampled' || x.id === 'today' || x.id === 'no-events'),
    failure,
    lastSaved: failure ? n.lastSaved : null,
    chart: cloudflareHistory(a),
  };
}

// ---------- loading ----------

export interface SpeedLoad { loading: boolean; speed: Loaded | null }
type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** Loads the speed answer for a range; an answer that comes late (another range was asked for since, or another person signed in) is dropped. */
export function createSpeedController(deps: { call: (route: 'stats.speed', args: { range: StatsRange }) => Promise<Answered>; user: () => number | string | null | undefined }) {
  const guard = createAnswerGuard(deps.user);
  return {
    async load(range: StatsRange, set: (s: SpeedLoad) => void): Promise<void> {
      const fresh = guard.begin();
      set({ loading: true, speed: null });
      const r = await deps.call('stats.speed', { range });
      if (!fresh()) return;
      set({ loading: false, speed: loadedOf(r) });
    },
  };
}

