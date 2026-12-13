// Scales of the chart kit: round y ticks, the list of days on the x axis, and the SVG path of one series (a gap day,
// `null`, breaks the line: a gap is never drawn as zero). Pure; days are 'YYYY-MM-DD' strings (Dar es Salaam days
// come already named by the server, so no time zone is involved here).

const round = (v: number) => Math.round(v * 1e9) / 1e9;

function niceStep(raw: number): number {
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
}

/** Round ticks that cover min..max in about `count` steps (both ends included). A flat range still gets an axis. */
export function niceTicks(min: number, max: number, count: number, opts: { integer?: boolean } = {}): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (max < min) [min, max] = [max, min];
  if (max === min) {
    if (min === 0) return [0, 1];
    return min > 0 ? niceTicks(0, min * 1.2, count, opts) : niceTicks(min * 1.2, 0, count, opts);
  }
  const raw = niceStep((max - min) / Math.max(1, count));
  const step = opts.integer ? Math.max(1, raw) : raw; // counts (views) have no half views
  const lo = Math.floor(round(min / step)) * step;
  const hi = Math.ceil(round(max / step)) * step;
  const out: number[] = [];
  for (let v = lo, i = 0; v <= hi + step / 2 && i < 1000; v += step, i++) out.push(round(lo + i * step));
  return out;
}

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** Every day from `from` to `to`, both included (empty when `to` is before `from`). */
export function xDays(from: string, to: string): string[] {
  const a = ms(from);
  const b = ms(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return [];
  const out: string[] = [];
  for (let t = a; t <= b && out.length < 5000; t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** The `d` of one series: `x(i)` places point i, `y(v)` its value. Each run of numbers starts with M; a `null` ends
 * the run, so a gap day shows as a gap. */
export function pathFor(points: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let d = '';
  let open = false;
  points.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${fmt(x(i))},${fmt(y(v))}`;
    open = true;
  });
  return d;
}

export interface Dot {
  i: number;
  x: number;
  y: number;
  est: boolean;
}

/** One series split for drawing: segments touching an estimated day go into `dashed`, the rest into `solid`; a day
 * with a value but no neighbour on either side (gaps around it) becomes a dot, so it is still seen. */
export function splitPath(
  points: (number | null)[],
  est: boolean[],
  x: (i: number) => number,
  y: (v: number) => number,
  partial: boolean[] = [],
): { solid: string; dashed: string; dotted: string; dots: Dot[] } {
  const has = (i: number) => i >= 0 && i < points.length && points[i] !== null && Number.isFinite(points[i] as number);
  const at = (i: number) => `${fmt(x(i))},${fmt(y(points[i] as number))}`;
  let solid = '';
  let dashed = '';
  let dotted = '';
  let lastSolid = -2;
  let lastDashed = -2;
  let lastDotted = -2;
  const dots: Dot[] = [];
  for (let i = 0; i < points.length; i++) {
    if (!has(i)) continue;
    if (!has(i - 1) && !has(i + 1)) dots.push({ i, x: Number(fmt(x(i))), y: Number(fmt(y(points[i] as number))), est: !!est[i] });
    if (!has(i + 1)) continue;
    if (partial[i] || partial[i + 1]) {
      // "so far" (today, a part-week): dotted, its own style, and it wins over estimated
      dotted += lastDotted === i ? `L${at(i + 1)}` : `M${at(i)}L${at(i + 1)}`;
      lastDotted = i + 1;
    } else if (est[i] || est[i + 1]) {
      dashed += lastDashed === i ? `L${at(i + 1)}` : `M${at(i)}L${at(i + 1)}`;
      lastDashed = i + 1;
    } else {
      solid += lastSolid === i ? `L${at(i + 1)}` : `M${at(i)}L${at(i + 1)}`;
      lastSolid = i + 1;
    }
  }
  return { solid, dashed, dotted, dots };
}

/** Index runs of consecutive days that are in `marked` (estimated-day bands). */
export function runs(days: string[], marked: Set<string>): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  days.forEach((d, i) => {
    if (!marked.has(d)) return;
    const last = out[out.length - 1];
    if (last && last.to === i - 1) last.to = i;
    else out.push({ from: i, to: i });
  });
  return out;
}

export interface Series {
  name: string;
  points: (number | null)[];
  /** How the series may be merged when there are more than 4: 'sum' (counts: views, clicks; the default) may be added
   * into "Other"; 'none' (average position, a rate, average daily visitors) is never added to anything. */
  fold?: 'sum' | 'none';
  other?: boolean;
  /** 'previous': the earlier period, drawn faint and dotted in the hue of the first line (never added to anything). */
  style?: 'previous';
}

export interface Folded {
  /** What the chart draws: at most `max` lines. */
  shown: Series[];
  /** Series not drawn (only when one of them may not be added): the table lists them, a note under the legend says so. */
  hidden: Series[];
}

/** At most 4 lines (never a fifth hue). When every series from the 4th on is a count ('sum'), they are added into one
 * "Other" line that takes the 4th colour slot (drawn in the muted text colour); a day on which any of them has no data is
 * a gap in Other (its total is not known). When any of them is a measure that may not be added ('none'), nothing is
 * added: the first 4 are drawn and the rest are listed in the table only. */
export function foldSeries(series: Series[], max = 4): Folded {
  if (series.length <= max) return { shown: series, hidden: [] };
  const rest = series.slice(max - 1);
  if (rest.some((s) => s.fold === 'none')) return { shown: series.slice(0, max), hidden: series.slice(max) };
  const len = Math.max(...rest.map((s) => s.points.length));
  const points: (number | null)[] = [];
  for (let i = 0; i < len; i++) {
    let sum = 0;
    let gap = false;
    for (const s of rest) {
      const v = s.points[i];
      if (v === null || v === undefined || !Number.isFinite(v)) gap = true;
      else sum += v;
    }
    points.push(gap ? null : sum);
  }
  return { shown: [...series.slice(0, max - 1), { name: 'Other', points, other: true }], hidden: [] };
}

/** True when at least one series has at least one number (otherwise the chart says "No data for this range."). */
export function hasData(series: Series[]): boolean {
  return series.some((s) => s.points.some((v) => v !== null && v !== undefined && Number.isFinite(v)));
}

/** The table behind a line chart: one row per day (the day in words), one column per series (every series, also the
 * ones the chart could not draw), and "Estimated" (Yes / No) so an estimate is never read as a count. A gap is null
 * (the table says "No data"). */
export function lineTable(series: Series[], days: string[], estimatedDays: string[] = []): { columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number | null>[] } {
  const est = new Set(estimatedDays);
  const columns: { key: string; label: string; numeric?: boolean }[] = [{ key: 'day', label: 'Day' }, ...series.map((s, i) => ({ key: `s${i}`, label: s.name, numeric: true }))];
  if (est.size) columns.push({ key: 'est', label: 'Estimated' });
  const rows = days.map((d, j) => {
    const row: Record<string, string | number | null> = { day: longDay(d) };
    series.forEach((s, i) => {
      const v = s.points[j];
      row[`s${i}`] = v === null || v === undefined || !Number.isFinite(v) ? null : v;
    });
    if (est.size) row.est = est.has(d) ? 'Yes' : 'No';
    return row;
  });
  return { columns, rows };
}

const NF0 = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
/** 1,234 for counts; small fractions (axis ticks like 0.2) keep up to 2 digits. */
export function formatNumber(v: number): string {
  return Math.abs(v) >= 100 ? NF0.format(v) : NF2.format(v);
}

const NFC = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** Axis ticks: 9,500 in full, 12K and 1.5M from 10,000 up (they must fit the 42 px left of the plot). */
export function formatTick(v: number): string {
  return Math.abs(v) >= 10_000 ? NFC.format(v) : formatNumber(v);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** '2027-01-03' as '3 January 2027'. */
export function longDay(d: string): string {
  const [y, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[m - 1] ?? ''} ${y}`;
}
/** '2027-01-03' as '3 Jan' (axis labels). */
export function shortDay(d: string): string {
  const [, m, day] = d.split('-').map(Number);
  return `${day} ${(MONTHS[m - 1] ?? '').slice(0, 3)}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The chart in one paragraph for screen readers (the `aria-label` of the plot): range, each series' latest and
 * highest day, how many days have no data and how many are estimated. */
export function lineSummary(series: Series[], days: string[], estimatedDays: string[]): string {
  const est = new Set(estimatedDays);
  const range = days.length === 0 ? 'no days' : days.length === 1 ? longDay(days[0]) : `${longDay(days[0])} to ${longDay(days[days.length - 1])}`;
  const parts = [`Line chart, ${range}.`];
  for (const s of series) {
    let last = -1;
    let top = -1;
    s.points.forEach((v, i) => {
      if (v === null || !Number.isFinite(v) || i >= days.length) return;
      last = i;
      if (top < 0 || v > (s.points[top] as number)) top = i;
    });
    if (last < 0) {
      parts.push(`${s.name}: no data.`);
      continue;
    }
    const mark = (i: number) => `${formatNumber(s.points[i] as number)} on ${longDay(days[i])}${est.has(days[i]) ? ' (estimated)' : ''}`;
    parts.push(`${s.name}: latest ${mark(last)}, highest ${mark(top)}.`);
  }
  const gaps = days.filter((_, i) => series.every((s) => s.points[i] === null || s.points[i] === undefined)).length;
  if (gaps) parts.push(`${plural(gaps, 'day', 'days')} with no data.`);
  const e = days.filter((d) => est.has(d)).length;
  if (e) parts.push(`${plural(e, 'day', 'days')} estimated.`);
  return parts.join(' ');
}

export interface BarRow {
  key: string;
  label: string;
  value: number;
  /** The part of `value` that is estimated (from sampled hours): drawn hatched and named in words. */
  est?: number;
  /** The words shown in place of the number (for example "fewer than 5"); the bar still uses `value`. */
  display?: string;
  /** The tooltip of the row (default: its label): the full text of a long label, or why a change is not shown. */
  title?: string;
}

/** A small count says "fewer than 5" (1 to 4: a handful of people is not a figure to publish); 0 and 5 up are numbers. */
export function countText(n: number): string {
  return n > 0 && n < 5 ? 'fewer than 5' : formatNumber(n);
}

/** No rows: the list says "No data for this range." (a row whose value is 0 is a real 0 and is drawn). */
export function isEmptyBars(rows: BarRow[]): boolean {
  return rows.length === 0;
}

/** Widths in percent of `max` (the largest value when not given): the whole bar and its estimated end. */
export function barWidths(rows: BarRow[], max?: number): { whole: number; est: number }[] {
  const top = max && max > 0 ? max : Math.max(0, ...rows.map((r) => r.value));
  return rows.map((r) => {
    if (top <= 0 || !(r.value > 0)) return { whole: 0, est: 0 };
    const whole = Math.min(100, (r.value / top) * 100);
    const est = Math.min(whole, (Math.max(0, Math.min(r.est ?? 0, r.value)) / top) * 100);
    return { whole, est };
  });
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** '2027-02-14' as 'Sun 14 Feb' (the live-region sentence). */
export function weekDay(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  return `${WEEKDAYS[t.getUTCDay()]} ${shortDay(d)}`;
}

/** The short sentence a screen reader hears for one day: 'Tue 14 Feb: 120 Views, estimated' (one series) or
 * 'Tue 14 Feb: Search 120, Direct no data' (several). */
export function daySentence(series: Series[], days: string[], i: number, estimated: boolean): string {
  const vals = series.map((s) => {
    const v = s.points[i];
    const n = v === null || v === undefined || !Number.isFinite(v) ? null : formatNumber(v);
    if (series.length === 1) return n === null ? `${s.name}: no data` : `${n} ${s.name}`;
    return `${s.name} ${n ?? 'no data'}`;
  });
  return `${weekDay(days[i])}: ${vals.join(', ')}${estimated ? ', estimated' : ''}`;
}

export interface Announcer {
  /** The day moved by keyboard: said at once (a waiting pointer sentence is dropped). */
  key(text: string): void;
  /** The pointer is over a day: said only after it rests there `delay` ms (a later move restarts the wait). */
  pointer(text: string): void;
  /** The pointer left the plot (or focus went): a waiting sentence is dropped, nothing is said. */
  leave(): void;
  dispose(): void;
}

/** Writes the polite live region so a pointer sweep over 90 days is not 90 sentences: keyboard moves at once, pointer
 * moves only once the pointer settles (600 ms), never the same sentence twice in a row. Timers are injected for the
 * tests. */
export function createAnnouncer(
  say: (text: string) => void,
  delay = 600,
  timers: { set: (f: () => void, ms: number) => unknown; clear: (h: unknown) => void } = {
    set: (f, ms) => setTimeout(f, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): Announcer {
  let pending: unknown = null;
  let last = '';
  const cancel = () => {
    if (pending !== null) timers.clear(pending);
    pending = null;
  };
  const emit = (text: string) => {
    if (text === last) return;
    last = text;
    say(text);
  };
  return {
    key(text) {
      cancel();
      emit(text);
    },
    pointer(text) {
      cancel();
      pending = timers.set(() => {
        pending = null;
        emit(text);
      }, delay);
    },
    leave() {
      cancel();
      last = '';
    },
    dispose: cancel,
  };
}

export interface EndLabel {
  i: number;
  text: string;
  full: string;
  y: number;
}

/** Direct labels at the line ends, kept inside the plot's height (so never on the x-axis labels under it) and inside
 * `maxWidth` (names cut with an ellipsis; the full name is in the legend). `width(text)` measures a label. When the
 * labels cannot all sit `gap` apart inside the plot, or a name would be cut to under 4 letters, there are none (the
 * legend names the lines). */
export function endLabels(
  items: { i: number; name: string; y: number }[],
  opts: { top: number; bottom: number; gap: number; maxWidth: number; width: (t: string) => number },
): EndLabel[] {
  const { top, bottom, gap, maxWidth, width } = opts;
  if (items.length === 0 || (items.length - 1) * gap > bottom - top) return [];
  const out: EndLabel[] = [];
  for (const it of [...items].sort((a, b) => a.y - b.y)) {
    let text = it.name;
    if (width(text) > maxWidth) {
      let n = text.length;
      while (n > 0 && width(text.slice(0, n).trimEnd() + '…') > maxWidth) n--;
      if (n < 4) return [];
      text = text.slice(0, n).trimEnd() + '…';
    }
    out.push({ i: it.i, text, full: it.name, y: Math.min(Math.max(it.y, top), bottom) });
  }
  for (let k = 1; k < out.length; k++) if (out[k].y - out[k - 1].y < gap) out[k].y = out[k - 1].y + gap;
  if (out[out.length - 1].y > bottom) {
    out[out.length - 1].y = bottom;
    for (let k = out.length - 2; k >= 0; k--) if (out[k + 1].y - out[k].y < gap) out[k].y = out[k + 1].y - gap;
  }
  return out;
}

/** About how wide a label is at `px` (system UI font): wide letters count more, narrow ones less. Errs on the wide side,
 * so the right margin reserved before the browser lays the text out is never too small. */
export function guessWidth(text: string, px = 12): number {
  let w = 0;
  for (const ch of text) w += /[MW@%]/.test(ch) ? 0.95 : /[A-Z0-9mw]/.test(ch) ? 0.7 : /[iljtfr.,:;' ]/.test(ch) ? 0.34 : 0.58;
  return w * px;
}
