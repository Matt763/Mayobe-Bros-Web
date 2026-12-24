// The Stats panels' shaping (pure, unit tested): the text of a card and its note, the "estimated from 1 in N views"
// note built from the server's `estimated` list, the range words, the source names, the Overview chart (one point per
// day of the range: a gap day is null, never 0), the Real time lists, the real-time call budget and when real time
// may refresh by itself.
// Rulings kept here: every number carries its source (sourceLabel names the server's source id); counted and
// estimated views are never added together (two lines, two columns, a separate sentence); "average daily visitors" is
// a mean of daily figures and always "at least" (a visitor is counted per day); a missing figure says "Not collected
// yet.", never 0 or a dash; days are Dar es Salaam days (UTC+3) except engaged reads (UTC days, named on screen).
import { xDays, longDay, weekDay, lineTable, type Series, type BarRow } from '../charts/scale';
import { formatNumber, countText, hourLabel, clock24 } from './format';
import type { StatsRange } from './statsView';
import { previousLine } from './statsCompare';
import { VITAL_THRESHOLDS, type VitalMetric } from './vitalLimits';

export type Estimated = { day: string; hours: number[]; rate: number }[];
export type CardKind = 'views' | 'visitors' | 'reads' | 'count';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d: unknown): d is string => typeof d === 'string' && DAY_RE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The day in Dar es Salaam (UTC+3, no daylight saving) of a moment. */
export const eatDay = (ms: number): string => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);

export const NOT_COLLECTED = 'Not collected yet.';
/** The tooltip of "Average daily visitors". */
export const LOWER_ESTIMATE =
  'A lower estimate: people sharing a mobile network address with the same kind of browser count as one, and a visitor is counted per day, so this is the mean of the daily figures, not a number of different people.';

// ---------- sources ----------

const SOURCES: Record<string, string> = {
  counter: 'our counter',
  engage: 'reads count',
  'search-console': 'Google Search Console',
  cloudflare: 'Cloudflare Web Analytics',
  adsense: 'AdSense',
};
/** The words for a source id of the server ("Source: our counter"); an unknown id is shown as it came. */
export function sourceLabel(id: string): string {
  return Object.hasOwn(SOURCES, id) ? SOURCES[id] : String(id);
}

// ---------- estimated hours ----------

/** [14, 15, 16, 17] -> '14:00 to 18:00'; neighbouring hours join, others are listed with commas. */
export function hourSpans(hours: number[]): string {
  const hs = [...new Set(hours.filter((h) => Number.isInteger(h) && h >= 0 && h <= 23))].sort((a, b) => a - b);
  const out: string[] = [];
  let i = 0;
  while (i < hs.length) {
    let j = i;
    while (j + 1 < hs.length && hs[j + 1] === hs[j] + 1) j++;
    out.push(`${hourLabel(hs[i])} to ${hourLabel(hs[j] + 1)}`);
    i = j + 1;
  }
  return out.join(', ');
}

const clean = (est: Estimated | null | undefined): Estimated =>
  (Array.isArray(est) ? est : []).filter((e) => e && isDay(e.day) && Array.isArray(e.hours) && e.hours.length > 0 && num(e.rate) > 1);

/** "estimated from 1 in 4 views, 14:00 to 18:00 on Thu 10 Dec" (the rate and the hours, from the server's list);
 * null when no hour of the range was sampled. Several days: "on 3 days" when they share the hours, else each day is
 * named (three at most, then "and N more days"). */
export function estimatedNote(est: Estimated | null | undefined): string | null {
  const list = clean(est);
  if (!list.length) return null;
  const rates = list.map((e) => e.rate);
  const lo = Math.min(...rates);
  const hi = Math.max(...rates);
  const rate = lo === hi ? `1 in ${hi} views` : `1 in ${lo} to 1 in ${hi} views`;
  const spans = list.map((e) => hourSpans(e.hours));
  if (list.length === 1) return `estimated from ${rate}, ${spans[0]} on ${weekDay(list[0].day)}`;
  if (spans.every((s) => s === spans[0])) return `estimated from ${rate}, ${spans[0]} on ${list.length} days`;
  const shown = list.slice(0, 3).map((e, i) => `${weekDay(e.day)} ${spans[i]}`);
  const more = list.length - 3;
  if (more > 0) shown.push(`and ${more} more ${more === 1 ? 'day' : 'days'}`);
  return `estimated from ${rate} on ${list.length} days: ${shown.join('; ')}`;
}

/** A card's number and its note. `n` null (nothing collected for the range) says so in words. Views: the counted
 * number, and the estimated views of sampled hours in the note, apart ("Plus about 300 views estimated from ...").
 * Visitors: "at least", with the sampled hours named as left out (visitors count exact views only). */
export function cardText(n: number | null, est: Estimated | null | undefined, kind: CardKind = 'count', estViews = 0): { value: string; note: string | null } {
  if (n === null || n === undefined || !Number.isFinite(n)) return { value: NOT_COLLECTED, note: null };
  const value = kind === 'visitors' ? `at least ${formatNumber(n)}` : formatNumber(n);
  const e = estimatedNote(est);
  if (!e) return { value, note: null };
  if (kind === 'visitors') return { value, note: `Not in this figure: views ${e}.` };
  if (kind === 'views') return { value, note: num(estViews) > 0 ? `Plus about ${formatNumber(num(estViews))} views ${e}.` : `Some hours were ${e}.` };
  return { value, note: null };
}

// ---------- ranges ----------

const RANGE_WORDS: Record<StatsRange, string> = { today: 'Today', week: 'Last 7 days', month: 'Last 30 days', year: 'Last 365 days', all: 'All time' };
/** "Last 30 days"; All time with the first counted day: "All time, since 17 November 2025". */
export function rangeLabel(range: StatsRange, since: string | null | undefined): string {
  const w = RANGE_WORDS[range] ?? '';
  return range === 'all' && isDay(since) ? `${w}, since ${longDay(since)}` : w;
}
const ASKED_WORDS: Record<string, string> = { today: 'today', week: 'the last 7 days', month: 'the last 30 days', year: 'the last 365 days', all: 'all time' };
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
/** The days the server really answered when it shortened the range (`clamped`: the answer's own range); null when it did not. */
function clampedDays(answer: unknown): { n: number; asked: string } | null {
  const c = obj(obj(answer).clamped);
  if (!isDay(c.from) || !isDay(c.to) || c.to < c.from) return null;
  return { n: daysBetween(c.from, c.to), asked: typeof c.asked === 'string' ? c.asked : '' };
}
/** "Showing the last 30 days; the server shortened the last 365 days to stay within its read limit." Null when the
 * answer is for the range that was asked. */
export function clampedNote(answer: unknown): string | null {
  const c = clampedDays(answer);
  if (!c) return null;
  const shown = c.n === 1 ? 'today only' : `the last ${c.n} days`;
  const asked = ASKED_WORDS[c.asked];
  return `Showing ${shown}; the server shortened ${asked ?? 'the range you asked for'} to stay within its read limit.`;
}
/** The words for the range of an answer: the real one when the server shortened it, never the asked one. */
export function effectiveRangeLabel(range: StatsRange, since: string | null | undefined, answer: unknown): string {
  const c = clampedDays(answer);
  if (!c) return rangeLabel(range, since);
  return c.n === 1 ? 'Today' : `Last ${c.n} days`;
}

/** The small line of the All time pill: "since 17 Nov 2025" ('' until the server said). */
export function sinceLabel(since: string | null | undefined): string {
  if (!isDay(since)) return '';
  const [d, month, y] = longDay(since).split(' ');
  return `since ${d} ${month.slice(0, 3)} ${y}`;
}

// ---------- Overview ----------

type Point = { day: string; views: number; viewsEst: number };

/** The Overview line chart: every day of the range (from..to), counted views and, when any hour was sampled, the
 * estimated views as a second line (never added to the first: fold 'none'); a gap day is null in both. */
export interface SparkData {
  points: (number | null)[];
  /** Estimated (dashed) days. */
  est: boolean[];
  /** Today so far (dotted). */
  partial: boolean[];
}

export function overviewChart(answer: unknown): {
  days: string[];
  series: Series[];
  estimatedDays: string[];
  /** Days drawn dotted: today, while the server says it is still counting. */
  partialDays: string[];
  /** "until 14:05" of today so far, or null. */
  todayUntil: string | null;
  viewsSpark: SparkData;
  visitorsSpark: SparkData;
  table: ReturnType<typeof lineTable>;
} {
  const a = obj(answer);
  const range = obj(a.range);
  const days = isDay(range.from) && isDay(range.to) ? xDays(range.from, range.to) : [];
  const gaps = new Set(Array.isArray(a.gaps) ? a.gaps.filter(isDay) : []);
  const byDay = new Map<string, Point>();
  for (const p of Array.isArray(a.series) ? a.series : []) {
    const o = obj(p);
    if (isDay(o.day)) byDay.set(o.day, { day: o.day, views: num(o.views), viewsEst: num(o.viewsEst) });
  }
  const estimatedDays = clean(a.estimated as Estimated).map((e) => e.day).filter((d) => days.includes(d));
  const at = (d: string, k: 'views' | 'viewsEst') => (gaps.has(d) || !byDay.has(d) ? null : byDay.get(d)![k]);
  const series: Series[] = [{ name: 'Counted views', points: days.map((d) => at(d, 'views')), fold: 'none' }];
  if (estimatedDays.length || [...byDay.values()].some((p) => p.viewsEst > 0)) {
    series.push({ name: 'Estimated views', points: days.map((d) => at(d, 'viewsEst')), fold: 'none' });
  }
  // the earlier period, moved onto these days (a faint dotted line; never added to anything)
  const prevPoints = previousLine(a.previous, days);
  if (prevPoints) {
    const pr = obj(obj(a.previous).range) as { from: string; to: string };
    const n = xDays(pr.from, pr.to).length;
    series.push({ name: n === 1 ? 'Previous day' : `Previous ${n} days`, points: prevPoints, fold: 'none', style: 'previous' });
  }
  const today = obj(a.today);
  const todayUntil = a.today && typeof today.until === 'string' ? today.until : null;
  const partialDays = a.today && typeof a.today === 'object' && days.length && days.includes(String(range.to)) ? [String(range.to)] : [];
  const partialAt = days.map((d) => partialDays.includes(d));
  const estAt = days.map((d) => estimatedDays.includes(d));
  const viewsSpark: SparkData = { points: series[0].points, est: estAt, partial: partialAt };
  const vis = new Map<string, { v: number | null; atLeast: boolean }>();
  for (const p of Array.isArray(a.visitorsSeries) ? a.visitorsSeries : []) {
    const o = obj(p);
    if (isDay(o.day)) vis.set(o.day, { v: typeof o.dailyVisitors === 'number' && Number.isFinite(o.dailyVisitors) ? o.dailyVisitors : null, atLeast: o.atLeast === true });
  }
  const visitorsSpark: SparkData = {
    points: days.map((d) => (gaps.has(d) ? null : vis.get(d)?.v ?? null)),
    est: days.map((d) => vis.get(d)?.atLeast === true),
    partial: partialAt,
  };
  return { days, series, estimatedDays, partialDays, todayUntil, viewsSpark, visitorsSpark, table: lineTable(series, days, estimatedDays) };
}

/**
 * Has the counter a day with views in these lines (the Overview chart's series)? False for a counter that is new, or a range
 * from before it started: every point is empty or 0. The faint "previous period" line is not the counter's own range and does
 * not count. The Overview uses it for one quiet sentence above the Cloudflare history.
 */
export function counterHasViews(series: Series[]): boolean {
  return series.some((s) => s.style !== 'previous' && s.points.some((v) => typeof v === 'number' && Number.isFinite(v) && v > 0));
}

/** Engaged reads of the range from the events answer (source engage, UTC days): the number when at least one day of
 * the range before today was counted, else null ("Not collected yet."); `missing` = days not counted yet. */
export function engagedReads(answer: unknown, today: string): { n: number | null; missing: number } {
  const a = obj(answer);
  const range = obj(a.range);
  if (!isDay(range.from) || !isDay(today)) return { n: null, missing: 0 };
  const before = xDays(range.from, today).filter((d) => d < today); // today is never finished
  const missing = (Array.isArray(a.engageGaps) ? a.engageGaps.filter(isDay) : []).filter((d) => d >= range.from! && d < today).length;
  if (before.length - missing <= 0) return { n: null, missing };
  return { n: num(obj(a.engage).reads), missing };
}

/** The newest post that is live and dated today or earlier (the "Newest post" card). */
export function newestPublished<T extends { slug: string; status: string; date: string | null }>(rows: T[], today: string): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (!r.slug || (r.status !== 'live' && r.status !== 'live+draft') || !isDay(r.date) || r.date > today) continue;
    if (!best || r.date! > best.date!) best = r;
  }
  return best;
}

// ---------- Real time ----------

/** True when there is nothing honest to draw: the server said unavailable, or the answer is not a real-time answer. */
export function isRealtimeUnavailable(answer: unknown): boolean {
  const a = obj(answer);
  if (a.available !== true) return true;
  if (obj(a.realtime).unavailable !== false) return true;
  return !Array.isArray(a.minutes);
}

/** '2026-12-12T11:05:00.000Z' as '14:05' (Dar es Salaam time). */
export function minuteLabel(iso: string): string {
  return clock24(iso, 3);
}

/** One bar per minute the server listed: counted views only (the estimated part is said apart). */
export function minuteRows(minutes: unknown): BarRow[] {
  const out: BarRow[] = [];
  for (const m of Array.isArray(minutes) ? minutes : []) {
    const o = obj(m);
    const label = typeof o.at === 'string' ? minuteLabel(o.at) : '';
    if (!label) continue;
    out.push({ key: o.at as string, label, value: num(o.views) });
  }
  return out;
}

export function minuteTable(minutes: unknown) {
  const rows = (Array.isArray(minutes) ? minutes : []).map(obj).filter((o) => typeof o.at === 'string' && minuteLabel(o.at as string));
  return {
    columns: [{ key: 'name', label: 'Minute' }, { key: 'views', label: 'Counted views', numeric: true }, { key: 'est', label: 'Estimated views', numeric: true }],
    rows: rows.map((o) => ({ name: minuteLabel(o.at as string), views: num(o.views), est: num(o.viewsEst) })),
  };
}

let regions: Intl.DisplayNames | null = null;
/** Cloudflare's two special country codes: XX is "no country known", T1 is the Tor network. */
const SPECIAL_COUNTRIES: Record<string, string> = { XX: '(not known)', T1: 'Tor network' };
export function countryName(code: string): string {
  if (SPECIAL_COUNTRIES[code]) return SPECIAL_COUNTRIES[code];
  if (!/^[A-Z]{2}$/.test(code)) return code || '(not known)';
  try {
    regions ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
}

/** A list's rows with the "(other)" row (everything below the kept top rows) last, whatever its count; the rest keep their order. */
export function otherLast<T>(rows: readonly T[], keyOf: (row: T) => unknown): T[] {
  const isOther = (r: T) => keyOf(r) === '(other)';
  return [...rows.filter((r) => !isOther(r)), ...rows.filter(isOther)];
}

/** A browser name the way Cloudflare sends it ("ChromeMobile", "MobileSafari", "Samsung Browser") as people say it. */
const BROWSER_NAMES: Record<string, string> = {
  ChromeMobile: 'Chrome (mobile)', ChromeMobileiOS: 'Chrome (iPhone)', ChromeWebView: 'Chrome (in an app)', MobileSafari: 'Safari (mobile)',
  'Mobile Safari': 'Safari (mobile)', 'Mobile Safari UI/WKWebView': 'Safari (in an app)', FirefoxMobile: 'Firefox (mobile)', EdgeMobile: 'Edge (mobile)',
  OperaMobile: 'Opera (mobile)', OperaMini: 'Opera Mini', 'Opera Mini': 'Opera Mini', SamsungBrowser: 'Samsung Internet', 'Samsung Browser': 'Samsung Internet',
  UCBrowser: 'UC Browser', 'UC Browser': 'UC Browser', 'Android Browser': 'Android browser', AndroidBrowser: 'Android browser',
  'Microsoft Edge': 'Edge', MSIE: 'Internet Explorer', IE: 'Internet Explorer',
};
export function browserName(key: string): string {
  const k = key.trim();
  if (!k) return '(not known)';
  if (k === '(other)') return '(everything else)';
  if (BROWSER_NAMES[k]) return BROWSER_NAMES[k];
  const spaced = k.replace(/([a-z])([A-Z])/g, '$1 $2');
  const m = /^(.*?)\s*Mobile$/.exec(spaced);
  return m && m[1] ? `${m[1]} (mobile)` : spaced;
}

export type ListKind = 'page' | 'channel' | 'country';
const LIST_HEAD: Record<ListKind, string> = { page: 'Page', channel: 'Channel', country: 'Country' };

/** A real-time list (pages, channels, countries): bars of counted views, the estimated views in their own column
 * and in one total said apart (never added to the bars). */
export function listRows(list: unknown, kind: ListKind) {
  const bars: BarRow[] = [];
  const rows: { name: string; views: number | string; est: number }[] = [];
  let estimated = 0;
  (Array.isArray(list) ? list : []).forEach((x, i) => {
    const o = obj(x);
    let name: string;
    if (kind === 'page') name = typeof o.title === 'string' && o.title ? o.title : typeof o.path === 'string' ? o.path : '';
    else if (kind === 'country') name = countryName(typeof o.country === 'string' ? o.country : '');
    else name = typeof o.channel === 'string' && o.channel ? o.channel : '(direct or not known)';
    if (!name) return;
    const key = kind === 'page' ? String(o.path ?? i) : `${kind}-${i}-${name}`;
    // a country with a handful of views says "fewer than 5" (the bar still has its length)
    const small = kind === 'country' && num(o.views) > 0 && num(o.views) < 5;
    bars.push({ key, label: name, value: num(o.views), ...(small ? { display: countText(num(o.views)) } : {}) });
    rows.push({ name, views: (small ? countText(num(o.views)) : num(o.views)) as number, est: num(o.viewsEst) });
    estimated += num(o.viewsEst);
  });
  return {
    bars,
    estimated,
    table: {
      columns: [{ key: 'name', label: LIST_HEAD[kind] }, { key: 'views', label: 'Counted views', numeric: true }, { key: 'est', label: 'Estimated views', numeric: true }],
      rows,
    },
  };
}

// ---------- refreshing ----------

/** How often a live screen asks again while its window has the focus: Real time every 5 s, the Overview's "today so far" every 30 s. */
export const REFRESH_MS = 5_000;
/** Real time after FAST_CALLS live asks in a day: the server may read only so many figures a day for everybody. */
export const SAVING_REFRESH_MS = 15_000;
/** 5 s for 1 hour 40 minutes a day, then 15 s for the rest. */
export const FAST_CALLS = 1_200;
export const liveEvery = (used: number): number => (used < FAST_CALLS ? REFRESH_MS : SAVING_REFRESH_MS);
export const OVERVIEW_REFRESH_MS = 30_000;
/** A visible window that does not have the focus (a second screen) asks this slowly. A hidden window asks nothing. */
export const UNFOCUSED_REFRESH_MS = 120_000;
/** Used only while the window has the focus: no input for this long stops the updates (the Refresh button starts them again). */
export const IDLE_STOP_MS = 30 * 60_000;
/** The app's own limit on live asks per person per Dar es Salaam day (1 h 40 min at 5 s, then ten hours at 15 s): one panel is open at a time. */
export const DAILY_CALLS = 3_600;
/** localStorage: { "<userId>": { day: 'YYYY-MM-DD' (Dar es Salaam), n } }, today's counts only. */
export const CALLS_KEY = 'mb-admin-stats-calls';

/** A live screen refreshes by itself only while the page is visible; with the focus, only while someone used the app
 * in the last 30 minutes (a window without the focus asks slowly and has no idle stop: nobody could give input). */
export function mayAutoRefresh(s: { visible: boolean; focused: boolean; lastInput: number; now: number }): boolean {
  return s.visible && (!s.focused || s.now - s.lastInput < IDLE_STOP_MS);
}

type KeyStore = { getItem(k: string): string | null; setItem(k: string, v: string): void };
type Count = { day: string; n: number };

/** The app's own limit on real-time calls: DAILY_CALLS per person per Dar es Salaam day, counted in memory (shared by
 * every budget made with the same `memory`) and in one localStorage key, so a reload or a second window does not
 * start the count again. `take(id)` counts one call and says whether it may be made. */
export function createCallBudget(opts: { storage?: KeyStore; now?: () => number; memory?: Map<string, Count>; limit?: number } = {}) {
  const now = opts.now ?? (() => Date.now());
  const memory = opts.memory ?? SHARED;
  const limit = opts.limit ?? DAILY_CALLS;
  const storage = () => opts.storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
  const okId = (id: unknown) => (typeof id === 'number' && Number.isInteger(id) && id > 0) || (typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id));

  function stored(): Record<string, Count> {
    try {
      const raw = JSON.parse(storage()?.getItem(CALLS_KEY) ?? 'null');
      const o = obj(raw);
      const out: Record<string, Count> = {};
      for (const [k, v] of Object.entries(o)) {
        const c = obj(v);
        if (isDay(c.day) && typeof c.n === 'number' && Number.isInteger(c.n) && c.n >= 0) out[k] = { day: c.day, n: Math.min(c.n, 100_000) };
      }
      return out;
    } catch {
      return {};
    }
  }
  function used(id: number | string | null | undefined): number {
    if (!okId(id)) return 0;
    const day = eatDay(now());
    const m = memory.get(String(id));
    const s = stored()[String(id)];
    return Math.max(m && m.day === day ? m.n : 0, s && s.day === day ? s.n : 0);
  }
  function take(id: number | string | null | undefined): boolean {
    if (!okId(id)) return false;
    const day = eatDay(now());
    const n = used(id);
    if (n >= limit) return false;
    memory.set(String(id), { day, n: n + 1 });
    const keep: Record<string, Count> = {};
    for (const [k, v] of Object.entries(stored())) if (v.day === day) keep[k] = v; // other days are dropped
    keep[String(id)] = { day, n: n + 1 };
    try {
      storage()?.setItem(CALLS_KEY, JSON.stringify(keep));
    } catch {
      /* storage off: the memory count still holds for this run */
    }
    return true;
  }
  return { take, used };
}
const SHARED = new Map<string, Count>();

// ---------- failures and the day ----------

/** A request that failed (network, timeout, server error): its own line with Retry, never "Not collected yet.". */
export const LOAD_FAILED = 'Could not load this.';
/** The server's refusal (403): retrying does not help, so no Retry. */
export const STATS_REFUSED = 'Your role cannot see these figures.';

type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };
export type Loaded = { state: 'ok'; data: Record<string, any> } | { state: 'failed' } | { state: 'refused' };

/** What a stats call came back as: data, the server's refusal (403) or a failure (anything else, network included). */
export function loadedOf(r: Answered): Loaded {
  if (r.ok) return { state: 'ok', data: obj(r.data) as Record<string, any> };
  return r.status === 403 ? { state: 'refused' } : { state: 'failed' };
}

/** A card's words when its call gave no data: { value, retry }; null when there is data (or nothing yet). */
export function failedCard(l: Loaded | null): { value: string; retry: boolean } | null {
  if (!l || l.state === 'ok') return null;
  return l.state === 'refused' ? { value: STATS_REFUSED, retry: false } : { value: LOAD_FAILED, retry: true };
}

/** The Engaged reads card: the number, "Not collected yet." (the server has no finished day), a failure or a refusal. */
export function readsCard(l: Loaded | null, today: string): { value: string; retry: boolean; missing: number } {
  const f = failedCard(l);
  if (f) return { ...f, missing: 0 };
  const r = engagedReads(l?.state === 'ok' ? l.data : null, today);
  return { value: cardText(r.n, [], 'reads').value, retry: false, missing: r.missing };
}

/** The sentence for gap days (no figures yet), the same under the Views card and under the chart. */
export function gapNote(gaps: unknown): string | null {
  const n = Array.isArray(gaps) ? gaps.filter(isDay).length : 0;
  if (!n) return null;
  return `${n === 1 ? '1 day has' : `${n} days have`} no figures yet and ${n === 1 ? 'is' : 'are'} left out.`;
}

// ---------- page speed words (C3) ----------

export type { VitalMetric } from './vitalLimits';
export type VitalStatus = 'good' | 'needs-work' | 'poor';
export { VITAL_THRESHOLDS } from './vitalLimits';
export const VITAL_WORDS: Readonly<Record<VitalStatus, string>> = Object.freeze({ good: 'Good', 'needs-work': 'Needs work', poor: 'Poor' });

/** The word of a value (the same rule as the server's vitalStatus in cms-worker/src/stats/cwa.js); no value gives null, never "good". */
export function vitalStatus(metric: string, value: unknown): VitalStatus | null {
  const t = Object.hasOwn(VITAL_THRESHOLDS, metric) ? VITAL_THRESHOLDS[metric as VitalMetric] : null;
  if (!t || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value <= t[0] ? 'good' : value <= t[1] ? 'needs-work' : 'poor';
}

/** Milliseconds from `ms` to the next Dar es Salaam midnight (at least 1). */
export function msToNextDay(ms: number): number {
  const into = (((ms + 3 * 3600e3) % 86_400_000) + 86_400_000) % 86_400_000;
  return Math.max(1, 86_400_000 - into);
}

/** Calls `onDay` with the new Dar es Salaam day just after each midnight (one timer at a time; stop() ends it). */
export function createDayClock(opts: {
  onDay: (day: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}) {
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let day = eatDay(now());
  let timer: unknown = null;
  let stopped = false;
  function arm() {
    if (stopped) return;
    timer = setTimer(() => {
      timer = null;
      const d = eatDay(now());
      if (d !== day) {
        day = d;
        opts.onDay(d);
      }
      arm();
    }, msToNextDay(now()) + 50);
  }
  arm();
  return {
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}

// ---------- Google Search: "Good position, few clicks" (Task C2) ----------

/** One word or page of the Search Console answer (stats/routes.js searchAnswer rows). A figure Google did not give is null. */
export interface SearchRow { key: string; clicks: number; impressions: number; ctr: number | null; position: number | null }

export const REWRITE_HINT = 'Rewrite the title and description.';
export const REWRITE_RULE =
  'Shown when a word or page ranks at position 10 or better, was shown at least 100 times in the range, and its click rate is under half the median click rate of the other rows within one place of its position (at least 3 of them).';
const REWRITE = { maxPosition: 10, minImpressions: 100, ctrFactor: 0.5, near: 1, minOthers: 3 } as const;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const rateOf = (r: SearchRow): number | null => (fin(r.impressions) && r.impressions > 0 && fin(r.clicks) ? r.clicks / r.impressions : null);
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Rows that rank well but earn few clicks: position <= 10, impressions >= 100, and a click rate UNDER half the median
 * click rate of the other rows whose position is within 1 place of this one (rows with no position or no impressions
 * are left out of the comparison, never counted as 0%; with fewer than 3 such rows there is nothing to compare with
 * and the row is not listed). The biggest chance (most impressions) comes first. Pure: the rows are not changed.
 */
export function rewriteCandidates(rows: SearchRow[]): SearchRow[] {
  return judge(rows).picks;
}

/** How many rows had a good position and enough impressions but fewer than 3 others near them to compare with: they
 * could not be judged, which is not the same as "fine". */
export function rewriteUnchecked(rows: SearchRow[]): number {
  return judge(rows).unchecked;
}

function judge(rows: SearchRow[]): { picks: SearchRow[]; unchecked: number } {
  const usable = (rows ?? []).filter((r) => r && fin(r.position) && rateOf(r) !== null);
  let unchecked = 0;
  const picks = usable
    .filter((r) => {
      const p = r.position as number;
      if (p > REWRITE.maxPosition || r.impressions < REWRITE.minImpressions) return false;
      const others = usable.filter((o) => o !== r && Math.abs((o.position as number) - p) <= REWRITE.near).map((o) => rateOf(o) as number);
      if (others.length < REWRITE.minOthers) {
        unchecked += 1;
        return false;
      }
      return (rateOf(r) as number) < median(others) * REWRITE.ctrFactor;
    })
    .sort((a, b) => b.impressions - a.impressions || String(a.key).localeCompare(String(b.key)));
  return { picks, unchecked };
}
