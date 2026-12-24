// The Overview and Real time upgrades of Stats (pure, unit tested): comparison chips, the previous-period line, Monday
// weeks, the ticks on the time axis, the one-sentence summary, the weekly summary and the Real time columns.
// Rules kept here (B1b review, Amendment A):
// - a chip compares `complete` (the range's number of days ending YESTERDAY) with `previous` (as many days before it),
//   never the cards with previous and never the series with previous.series; today is in neither side;
// - a chip shows only when both windows exist, have no gap (not_counted days are gaps), no estimated hour and at least
//   50 views each; the first reason that fails is the tooltip's text; the percent comes from `views` only (viewsEst is
//   never added); a visitors chip uses visitorsAvg under the same rules; the reads chip uses engaged.reads (source
//   engage, UTC days) and needs both engaged.gaps empty and both numbers;
// - a gap is a gap: a week with one gap day is a gap week, never a smaller sum and never 0.
import { xDays, longDay, shortDay, weekDay, type Series, type BarRow } from '../charts/scale';
import { formatNumber, countText, plural, wholePercent } from './format';
import { minuteLabel, sourceLabel, estimatedNote, effectiveRangeLabel, type Estimated } from './stats';
import type { StatsRange } from './statsView';

export { countText };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d: unknown): d is string => typeof d === 'string' && DAY_RE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const MS = 86_400_000;
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * MS).toISOString().slice(0, 10);
const daysIn = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS) + 1;

// ---------- comparison chips ----------

export type ChipKind = 'views' | 'visitors' | 'reads';
export type Chip =
  | { show: true; direction: 'up' | 'down' | 'same'; percent: number; text: string; label: string; tooltip: string }
  | { show: false; reason: string; label: string };

/** The least views a window needs before a chip may compare it (a handful of views swings by whole percents). */
export const MIN_VIEWS = 50;

const rangeOf = (w: Record<string, unknown>): { from: string; to: string } | null => {
  const r = obj(w.range);
  return isDay(r.from) && isDay(r.to) && r.to >= r.from ? { from: r.from, to: r.to } : null;
};

/** "last 7 complete days vs the 7 days before"; today: "yesterday vs the day before". */
export function chipLabel(range: StatsRange, complete: unknown): string {
  const r = rangeOf(obj(complete));
  if (!r && range === 'all') return ''; // All time has no earlier period: no label to put on a reason
  const n = r ? daysIn(r.from, r.to) : range === 'week' ? 7 : range === 'month' ? 30 : range === 'year' ? 365 : 1;
  return n === 1 ? 'yesterday vs the day before' : `last ${n} complete days vs the ${n} days before`;
}

const spanText = (w: Record<string, unknown>): string => {
  const r = rangeOf(w);
  if (!r) return '';
  return r.from === r.to ? shortDay(r.from) : `${shortDay(r.from)} to ${shortDay(r.to)}`;
};

/** The days whose counts are too low because the counter was switched off for some hours (server state 'counter_off'). */
const offDays = (answer: unknown): string[] => list(obj(answer).states).map(obj).filter((s) => s.state === 'counter_off' && isDay(s.day)).map((s) => s.day as string);

/** The chip of a card. `complete` and `previous` are the windows of the overview (or events) answer. */
export function comparisonChip(kind: ChipKind, completeIn: unknown, previousIn: unknown, range: StatsRange): Chip {
  const label = chipLabel(range, completeIn);
  const no = (reason: string): Chip => ({ show: false, reason, label });
  const c = obj(completeIn);
  const p = obj(previousIn);
  if (!rangeOf(c) || !rangeOf(p)) return no('There is no earlier period to compare with.');

  const noun = kind === 'reads' ? 'reads' : kind === 'visitors' ? 'average daily visitors' : 'views';
  let cur: number | null;
  let before: number | null;
  if (kind === 'reads') {
    const ce = obj(c.engaged);
    const pe = obj(p.engaged);
    if (list(ce.gaps).length || list(pe.gaps).length) return no('A day of reads is not counted yet in one of the periods.');
    cur = numOrNull(ce.reads);
    before = numOrNull(pe.reads);
    if (cur === null || before === null) return no('Reads are not collected for one of the periods.');
    if (cur < MIN_VIEWS || before < MIN_VIEWS) return no(`Fewer than ${MIN_VIEWS} reads in one of the periods.`);
  } else {
    if (list(c.gaps).length || list(p.gaps).length) return no('A day in one of the periods has no figures yet.');
    if (offDays(c).length || offDays(p).length) return no('The counter was off for some hours in one of the periods.');
    if (list(c.estimated).length || list(p.estimated).length) return no('Some hours in one of the periods are estimated from a sample.');
    const cv = numOrNull(c.views);
    const pv = numOrNull(p.views);
    if (cv === null || pv === null) return no('One of the periods has no counted views.');
    if (cv < MIN_VIEWS || pv < MIN_VIEWS) return no(`Fewer than ${MIN_VIEWS} views in one of the periods.`);
    cur = kind === 'visitors' ? numOrNull(c.visitorsAvg) : cv;
    before = kind === 'visitors' ? numOrNull(p.visitorsAvg) : pv;
    if (cur === null || before === null) return no('Visitors are not collected for one of the periods.');
  }
  if (before <= 0) return no('The earlier period has nothing to compare with.');

  const percent = wholePercent(Math.abs(cur - before), before);
  const direction = percent === 0 ? 'same' : cur > before ? 'up' : 'down';
  const text = direction === 'up' ? `▲ Up ${percent}%` : direction === 'down' ? `▼ Down ${percent}%` : '▬ No change';
  const src = kind === 'reads' ? 'reads count, UTC days' : kind === 'visitors' ? 'our counter, a lower estimate' : 'our counter, counted views only';
  const f = (n: number) => formatNumber(Math.round(n * 10) / 10);
  const tooltip = `${noun[0].toUpperCase()}${noun.slice(1)}, ${label}. ${spanText(c)}: ${f(cur)}. ${spanText(p)}: ${f(before)}. Source: ${src}.`;
  return { show: true, direction, percent, text, label, tooltip };
}

/** The chip the Overview shows for a card: none on Today (its card is a day still counting), none on All time (nothing
 * to compare with), none when the overview did not load. */
export function chipFor(kind: ChipKind, overview: unknown, range: StatsRange): Chip | null {
  if (!overview || range === 'today' || range === 'all') return null;
  const o = obj(overview);
  return comparisonChip(kind, o.complete, o.previous, range);
}

/** The tooltip of a chip: the numbers, or the reason there is no chip (with the periods named when there are any). */
export function chipTip(c: Chip): string {
  if (c.show) return c.tooltip;
  return c.label ? `${c.reason} (${c.label})` : c.reason;
}

/** Day / Week is offered on Month, Year and All time only. */
export const canGroupByWeek = (range: StatsRange): boolean => range === 'month' || range === 'year' || range === 'all';

/** The sentence about weeks left out of a weekly chart because a day in them has no figures. */
export function weekGapNote(w: { gapWeeks: number } | null): string | null {
  if (!w || !w.gapWeeks) return null;
  return `${w.gapWeeks === 1 ? '1 week is' : `${w.gapWeeks} weeks are`} left out because a day in ${w.gapWeeks === 1 ? 'it has' : 'them has'} no figures yet.`;
}

/** "Today so far, until 14:05: 3 views, already in this number." (today is inside the card; never compared). */
export function todaySoFarText(today: unknown): string | null {
  const t = obj(today);
  const v = numOrNull(t.views);
  if (v === null) return null;
  return `Today so far${typeof t.until === 'string' ? `, until ${t.until}` : ''}: ${formatNumber(v)} ${v === 1 ? 'view' : 'views'}, already in this number.`;
}

// ---------- the previous-period line ----------

/** The earlier period on the days of this one: each point is moved forward by the length of the period (7, 30, 365; 1
 * for today), points that land before the range starts or after it ends are dropped, and a gap day stays null (the line
 * breaks). Null when there is no earlier period or nothing of it lands inside the range. */
export function previousLine(previousIn: unknown, days: string[]): (number | null)[] | null {
  const p = obj(previousIn);
  const r = rangeOf(p);
  if (!r || days.length === 0) return null;
  const n = daysIn(r.from, r.to);
  const at = new Map<string, number | null>();
  for (const s of list(p.series)) {
    const o = obj(s);
    if (isDay(o.day)) at.set(addDays(o.day, n), numOrNull(o.views));
  }
  const out = days.map((d) => (at.has(d) ? at.get(d)! : null));
  return out.some((v) => v !== null) ? out : null;
}

// ---------- Monday weeks ----------

/** The Monday on or before a day (a Sunday belongs to the week before it). */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

export interface Weekly {
  days: string[];
  series: Series[];
  estimatedDays: string[];
  partialDays: string[];
  /** Weeks left as gaps because one of their days has no figures. */
  gapWeeks: number;
}

/** Days into Monday weeks. A week is the sum of its days; a week with any gap day is a gap; a week cut by the range's
 * ends, or holding today so far, is partial (drawn dotted); a week holding an estimated day is estimated (dashed). */
export function groupWeeks(
  days: string[],
  series: Series[],
  flags: { estimatedDays: string[]; partialDays: string[] },
): Weekly {
  const mondays: string[] = [];
  const idx: number[] = [];
  days.forEach((d) => {
    const m = mondayOf(d);
    if (mondays[mondays.length - 1] !== m) mondays.push(m);
    idx.push(mondays.length - 1);
  });
  const count = mondays.map(() => 0);
  idx.forEach((k) => count[k]++);
  const out = series.map((s) => {
    const sums: (number | null)[] = mondays.map(() => 0);
    s.points.forEach((v, i) => {
      const k = idx[i];
      if (k === undefined) return;
      if (v === null || v === undefined || !Number.isFinite(v)) sums[k] = null;
      else if (sums[k] !== null) sums[k] = (sums[k] as number) + v;
    });
    return { ...s, points: sums };
  });
  const keep = (set: string[]) => {
    const s = new Set<string>();
    days.forEach((d, i) => {
      if (set.includes(d)) s.add(mondays[idx[i]]);
    });
    return mondays.filter((m) => s.has(m));
  };
  const partial = new Set(keep(flags.partialDays));
  mondays.forEach((m, k) => {
    if (count[k] < 7) partial.add(m);
  });
  const first = out[0];
  const gapWeeks = first ? first.points.filter((v) => v === null).length : 0;
  return {
    days: mondays,
    series: out,
    estimatedDays: keep(flags.estimatedDays),
    partialDays: mondays.filter((m) => partial.has(m)),
    gapWeeks,
  };
}

/** The table rows of a weekly chart say "Week of ..." (the first column is a Monday). */
export function weekLabel(monday: string): string {
  return `Week of ${longDay(monday)}`;
}

// ---------- ticks on the time axis ----------

const OUTAGE_WORDS: Record<string, string> = {
  failed: 'counting failed',
  gave_up: 'counting stopped',
  lost: 'figures lost',
  pending: 'not counted yet',
  not_rolled: 'not counted yet',
  live_unavailable: 'live count unavailable',
  no_points: 'no figures were found',
  trimmed: 'figures trimmed',
  not_counted: 'the counter did not exist',
  counter_off: 'the counter was off for some hours, so this day is too low',
};
export const outageWord = (state: string): string => OUTAGE_WORDS[state] ?? state.replace(/_/g, ' ');

export interface PublishTick { i: number; day: string; titles: string[] }
export interface OutageTick { i: number; day: string; reason: string; /** The day has figures, but they are too low. */ low?: boolean }

/** The place of a day on an axis of days (exact) or of Mondays (the week it falls in); -1 when it is off the axis. */
function indexOnAxis(days: string[], day: string, unit: 'day' | 'week'): number {
  if (!days.length) return -1;
  if (unit === 'day') return days.indexOf(day);
  for (let i = days.length - 1; i >= 0; i--) if (days[i] <= day) return day < addDays(days[i], 7) ? i : -1;
  return -1;
}

/** Publishing ticks (live posts dated inside the range, several on one day share one tick) and outage ticks (days the
 * server could not give figures for, with the reason in words). Both from data already in the app. */
export function tickMarks(
  days: string[],
  posts: { slug: string; title: string; status: string; date: string | null }[],
  states: unknown,
  unit: 'day' | 'week',
): { publish: PublishTick[]; outage: OutageTick[] } {
  const publish = new Map<number, PublishTick>();
  for (const p of posts) {
    if (!p || (p.status !== 'live' && p.status !== 'live+draft') || !isDay(p.date)) continue;
    const i = indexOnAxis(days, p.date, unit);
    if (i < 0) continue;
    const t = publish.get(i) ?? { i, day: p.date, titles: [] };
    t.titles.push(p.title || p.slug);
    publish.set(i, t);
  }
  const outage = new Map<number, OutageTick>();
  for (const s of list(states)) {
    const o = obj(s);
    if (!isDay(o.day) || typeof o.state !== 'string') continue;
    const i = indexOnAxis(days, o.day, unit);
    if (i < 0) continue;
    if (outage.has(i)) continue;
    const low = o.state === 'counter_off';
    const h = low ? numOrNull(o.hours) : null;
    outage.set(i, { i, day: o.day, reason: h ? `the counter was off for ${plural(h, 'hour', 'hours')}, so this day is too low` : outageWord(o.state), ...(low ? { low } : {}) });
  }
  const byI = <T extends { i: number }>(m: Map<number, T>) => [...m.values()].sort((a, b) => a.i - b.i);
  return { publish: byI(publish), outage: byI(outage) };
}

// ---------- sentences ----------

const clean = (est: unknown): Estimated =>
  list(est).filter((e): e is Estimated[number] => {
    const o = obj(e);
    return isDay(o.day) && Array.isArray(o.hours) && o.hours.length > 0;
  });

/** The one visible sentence above the chart: the counted total, the busiest day, days without figures, sampled days. */
export function overviewSentence(answer: unknown, range: StatsRange): string {
  const a = obj(answer);
  const total = numOrNull(obj(a.cards).views);
  const where = effectiveRangeLabel(range, null, a);
  let peak: { day: string; views: number } | null = null;
  for (const s of list(a.series)) {
    const o = obj(s);
    const v = numOrNull(o.views);
    if (isDay(o.day) && v !== null && v > 0 && (!peak || v > peak.views)) peak = { day: o.day, views: v };
  }
  if (total === null || list(a.series).length === 0) return `No views have been counted for ${where.toLowerCase()} yet.`;
  const gaps = list(a.gaps).filter(isDay).length;
  const est = clean(a.estimated).length;
  const parts = [`${where}: ${formatNumber(total)} counted ${total === 1 ? 'view' : 'views'}`];
  if (peak) parts.push(`busiest on ${weekDay(peak.day)} with ${formatNumber(peak.views)}`);
  if (gaps) parts.push(`${plural(gaps, 'day', 'days')} with no figures yet`);
  if (est) parts.push(`${plural(est, 'day', 'days')} partly estimated from a sample`);
  const off = offDays(a).length;
  if (off) parts.push(`${plural(off, 'day', 'days')} too low because the counter was off for some hours`);
  return `${parts.join(', ')}.`;
}

const verb = (c: Chip): string =>
  c.show
    ? c.direction === 'same' ? `no change on the ${c.label.replace(/^.* vs the /, '')}` : `${c.direction} ${c.percent}% (${c.label})`
    : `no comparison with the period before: ${c.reason[0].toLowerCase()}${c.reason.slice(1).replace(/\.$/, '')}`;

/** "Last 7 complete days": five sentences from the `complete` and `previous` windows (today is in neither). Null when
 * the range has no complete window (All time). */
export function weeklySummary(answer: unknown): string[] | null {
  const a = obj(answer);
  const c = obj(a.complete);
  if (!rangeOf(c)) return null;
  const n = daysIn(rangeOf(c)!.from, rangeOf(c)!.to);
  const span = n === 7 ? 'the last 7 complete days' : `the last ${n} complete days`;
  const out: string[] = [];

  // 1: views
  const views = numOrNull(c.views);
  const vChip = comparisonChip('views', a.complete, a.previous, 'week');
  out.push(
    views === null
      ? `Counted views for ${span}: not collected yet (source: ${sourceLabel('counter')}).`
      : `Counted views for ${span}: ${formatNumber(views)}, ${verb(vChip)} (source: ${sourceLabel('counter')}).`,
  );

  // 2: busiest day
  let peak: { day: string; views: number } | null = null;
  for (const s of list(c.series)) {
    const o = obj(s);
    const v = numOrNull(o.views);
    if (isDay(o.day) && v !== null && v > 0 && (!peak || v > peak.views)) peak = { day: o.day, views: v };
  }
  out.push(peak ? `Busiest day: ${weekDay(peak.day)} with ${formatNumber(peak.views)} views (source: ${sourceLabel('counter')}).` : `No day of ${span} had counted views (source: ${sourceLabel('counter')}).`);

  // 3: visitors
  const vis = numOrNull(c.visitorsAvg);
  const visChip = comparisonChip('visitors', a.complete, a.previous, 'week');
  out.push(
    vis === null
      ? `Average daily visitors: not collected yet (source: ${sourceLabel('counter')}).`
      : `Average daily visitors: at least ${formatNumber(Math.round(vis * 10) / 10)}, ${verb(visChip)} (source: ${sourceLabel('counter')}).`,
  );

  // 4: engaged reads
  const reads = numOrNull(obj(c.engaged).reads);
  const rChip = comparisonChip('reads', a.complete, a.previous, 'week');
  out.push(
    reads === null
      ? `Engaged reads: not collected yet (source: ${sourceLabel('engage')}, UTC days).`
      : `Engaged reads: ${formatNumber(reads)}, ${verb(rChip)} (source: ${sourceLabel('engage')}, UTC days).`,
  );

  // 5: what could not be counted
  const gaps = list(c.gaps).filter(isDay).length;
  const est = estimatedNote(clean(c.estimated));
  const bits: string[] = [];
  bits.push(gaps ? `${plural(gaps, 'day', 'days')} ${gaps === 1 ? 'has' : 'have'} no figures yet` : `Every day has figures`);
  if (est) bits.push(`views ${est}`);
  out.push(`${bits.join('; ')}. `.trimEnd());
  return out.map((s) => (s.endsWith('.') ? s : `${s}.`));
}

// ---------- Real time ----------

export interface Column {
  key: string;
  label: string;
  value: number;
  /** The current minute: still counting, drawn dotted. */
  partial?: boolean;
}

/** One column per minute the server listed, in time order; the last one is the current minute (dotted). Counted views
 * only: the estimated part is said apart and never added. */
export function minuteColumns(minutes: unknown): Column[] {
  const out: Column[] = [];
  for (const m of list(minutes)) {
    const o = obj(m);
    const label = typeof o.at === 'string' ? minuteLabel(o.at) : '';
    if (!label) continue;
    out.push({ key: o.at as string, label, value: Math.max(0, numOrNull(o.views) ?? 0) });
  }
  if (out.length) out[out.length - 1].partial = true;
  return out;
}

/** "Views in the last 30 minutes: 31" (counted views; the estimated ones are a separate sentence). */
export function realtimeHeadline(minutes: unknown): string {
  const total = list(minutes).reduce<number>((s, m) => s + Math.max(0, numOrNull(obj(m).views) ?? 0), 0);
  return `Views in the last 30 minutes: ${formatNumber(total)}`;
}

/** The x labels of the minute columns: "30 min ago" at the first, "15" in the middle, "now" at the last; null elsewhere. */
export function minuteAxisLabel(i: number, n: number): string | null {
  const ago = n - 1 - i; // the last column is this minute; the first is n - 1 minutes back
  if (ago === 0) return 'now';
  if (ago === n - 1) return `${ago} min ago`;
  return n >= 20 && ago === 15 ? '15 min ago' : null;
}

/** The column chart in a paragraph for a screen reader. */
export function columnSummary(cols: Column[]): string {
  if (!cols.length) return 'Column chart: no minutes.';
  const total = cols.reduce((s, c) => s + c.value, 0);
  let top = cols[0];
  for (const c of cols) if (c.value > top.value) top = c;
  const now = cols[cols.length - 1];
  return `Column chart of counted views per minute, ${cols[0].label} to ${now.label}. ${plural(total, 'view', 'views')} in all${top.value > 0 ? `, busiest minute ${top.label} with ${formatNumber(top.value)}` : ''}. The current minute (${now.label}) is still counting and is drawn dotted.`;
}

/** The column rows as bar rows (kept for the table builders that already take them). */
export const columnRows = (cols: Column[]): BarRow[] => cols.map((c) => ({ key: c.key, label: c.label, value: c.value }));
