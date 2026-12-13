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
export function niceTicks(min: number, max: number, count: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (max < min) [min, max] = [max, min];
  if (max === min) {
    if (min === 0) return [0, 1];
    return min > 0 ? niceTicks(0, min * 1.2, count) : niceTicks(min * 1.2, 0, count);
  }
  const step = niceStep((max - min) / Math.max(1, count));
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
export function splitPath(points: (number | null)[], est: boolean[], x: (i: number) => number, y: (v: number) => number): { solid: string; dashed: string; dots: Dot[] } {
  const has = (i: number) => i >= 0 && i < points.length && points[i] !== null && Number.isFinite(points[i] as number);
  const at = (i: number) => `${fmt(x(i))},${fmt(y(points[i] as number))}`;
  let solid = '';
  let dashed = '';
  let lastSolid = -2;
  let lastDashed = -2;
  const dots: Dot[] = [];
  for (let i = 0; i < points.length; i++) {
    if (!has(i)) continue;
    if (!has(i - 1) && !has(i + 1)) dots.push({ i, x: Number(fmt(x(i))), y: Number(fmt(y(points[i] as number))), est: !!est[i] });
    if (!has(i + 1)) continue;
    if (est[i] || est[i + 1]) {
      dashed += lastDashed === i ? `L${at(i + 1)}` : `M${at(i)}L${at(i + 1)}`;
      lastDashed = i + 1;
    } else {
      solid += lastSolid === i ? `L${at(i + 1)}` : `M${at(i)}L${at(i + 1)}`;
      lastSolid = i + 1;
    }
  }
  return { solid, dashed, dots };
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
  other?: boolean;
}

/** At most 4 series keep their own colour; from the 4th on they are added into one "Other" line (never a new hue).
 * A day on which any folded series has no data is a gap in Other (its total is not known). */
export function foldSeries(series: Series[], max = 4): Series[] {
  if (series.length <= max) return series;
  const keep = series.slice(0, max - 1);
  const rest = series.slice(max - 1);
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
  return [...keep, { name: 'Other', points, other: true }];
}

const NF0 = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
/** 1,234 for counts; small fractions (axis ticks like 0.2) keep up to 2 digits. */
export function formatNumber(v: number): string {
  return Math.abs(v) >= 100 ? NF0.format(v) : NF2.format(v);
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
