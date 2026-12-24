// The live parts of the Real time screen (pure, unit tested): the three figures (views in the last 30 minutes, readers in
// them, today so far), the latest arrivals and the plain names of the lists. Read from GET /v1/stats/realtime (the server's
// "SERVER-CONTRACT" in docs/superpowers/specs/2026-12-16-stats-live-and-redesign.md, section 1). Rules kept here:
// - a figure the server could not read is null and says so; it is never 0;
// - visitors are a lower figure ("at least N"), as everywhere;
// - an estimated view (sampled hours) is said apart and never added to a counted one;
// - an arrival carries only what the server sends (time, page, country, channel, device): no visitor, address, hash.
import type { BarRow } from '../charts/scale';
import { formatNumber } from './format';
import { countryName } from './stats';
import { channelLabel } from './statsPanels';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const num = (v: unknown): number => numOrNull(v) ?? 0;

export interface LiveFigures {
  /** Counted views in the last 30 whole minutes (the minutes of the answer when the server sent no total); null when unknown. */
  views30: number | null;
  /** Views estimated from sampled hours in the same window (never in views30). */
  est30: number;
  /** Distinct readers with a counted view in the window; null when that one question failed. */
  readers30: number | null;
  today: { views: number; est: number; readers: number | null; until: string } | null;
}

/** Real readers right now: visitors whose browser sent the person signal. */
export interface People {
  /** In the last 5 minutes; null when that question failed. */
  now: number | null;
  last30: number | null;
  /** Automated requests set aside in the last 30 minutes (counted from a sample, so an approximation). */
  automated: number | null;
}

/** null when the server does not count people yet (an older server). */
export function livePeople(answer: unknown): People | null {
  const a = obj(answer);
  if (!a.now || typeof a.now !== 'object') return null;
  return { now: numOrNull(obj(a.now).people), last30: numOrNull(obj(a.last30).people), automated: numOrNull(a.automated30) };
}

/** The words beside the big number (which already shows how many). */
export function peopleNowText(n: number | null): string {
  if (n === null) return 'Could not count the readers this time.';
  if (n === 0) return 'No one was reading in the last 5 minutes.';
  return n === 1 ? 'person reading in the last 5 minutes.' : 'people reading in the last 5 minutes.';
}

/** What the counter is doing when it is not counting every visit; '' when it is. */
export function countingText(answer: unknown): string {
  const rate = obj(obj(answer).counting).rate;
  if (rate === 0) return 'Counting is off until 03:00 Dar es Salaam time: the day’s allowance is used up. These figures are not the full traffic.';
  if (rate === 2 || rate === 4) return `The counter is recording 1 visit in ${rate} for the rest of the day, so figures are estimates.`;
  return '';
}

export function liveFigures(answer: unknown): LiveFigures | null {
  const a = obj(answer);
  const l = obj(a.last30);
  const minutes = Array.isArray(a.minutes) ? a.minutes : [];
  const fromMinutes = minutes.length ? minutes.reduce<number>((s, m) => s + num(obj(m).views), 0) : null;
  const views30 = numOrNull(l.views) ?? fromMinutes;
  const t = obj(a.today);
  const todayViews = numOrNull(t.views);
  const until = typeof t.until === 'string' && /^\d{2}:\d{2}$/.test(t.until) ? t.until : '';
  const today = todayViews !== null && until ? { views: todayViews, est: num(t.viewsEst), readers: numOrNull(t.visitors), until } : null;
  if (views30 === null && !today) return null;
  return { views30, est30: num(l.viewsEst), readers30: numOrNull(l.visitors), today };
}

/** "at least 7": a count of distinct readers is a lower figure. */
export const readersText = (n: number | null): string => (n === null ? 'Not available' : `at least ${formatNumber(n)}`);

export interface Arrival {
  key: string;
  /** 'HH:MM:SS' in Dar es Salaam time. */
  time: string;
  title: string;
  path: string;
  country: string;
  channel: string;
  device: string;
}

/** Dar es Salaam clock with seconds ('' when the time is not one). */
export function clockWithSeconds(iso: unknown): string {
  if (typeof iso !== 'string' || !/T/.test(iso)) return '';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + 3 * 3600e3).toISOString().slice(11, 19) : '';
}

const DEVICES: Record<string, string> = { phone: 'Phone', tablet: 'Tablet', laptop: 'Laptop', wide: 'Wide screen', unknown: 'Not known' };
export function deviceName(key: string): string {
  return Object.hasOwn(DEVICES, key) ? DEVICES[key] : key || 'Not known';
}

/** The latest arrivals, newest first, with a key that is unique in the list and stays the same for the same view on the next
 * answer (so a row that is still listed does not animate again and a new one does). */
export function arrivalRows(list: unknown): Arrival[] {
  const seen = new Map<string, number>();
  const out: Arrival[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const time = clockWithSeconds(o.t);
    const path = typeof o.path === 'string' ? o.path : '';
    if (!time || !path) continue;
    const base = `${String(o.t)}|${path}|${String(o.country ?? '')}|${String(o.channel ?? '')}|${String(o.device ?? '')}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({
      key: n === 1 ? base : `${base}#${n}`,
      time,
      title: typeof o.title === 'string' && o.title ? o.title : path,
      path,
      country: countryName(typeof o.country === 'string' ? o.country : ''),
      channel: channelLabel(typeof o.channel === 'string' ? o.channel : ''),
      device: deviceName(typeof o.device === 'string' ? o.device : ''),
    });
  }
  return out;
}

/** The keys of `next` that `prev` did not have: the arrivals that slide in. Nothing is new on the first answer. */
export function newKeys(prev: ReadonlySet<string> | null, next: Arrival[]): Set<string> {
  const out = new Set<string>();
  if (!prev) return out;
  for (const a of next) if (!prev.has(a.key)) out.add(a.key);
  return out;
}

export interface NamedList {
  bars: BarRow[];
  estimated: number;
  table: { columns: { key: string; label: string; numeric?: boolean }[]; rows: { name: string; views: number; est: number }[] };
}

/** A short list of the live answer (channels, devices, browsers) drawn as bars: the counted views in the bars, the estimated ones
 * in their own column and in one total, never added. `name` makes the words from a row; rows with no name get `fallback`. */
export function namedRows(list: unknown, head: string, name: (row: Record<string, unknown>) => string, fallback = '(not known)'): NamedList {
  const bars: BarRow[] = [];
  const rows: { name: string; views: number; est: number }[] = [];
  let estimated = 0;
  (Array.isArray(list) ? list : []).forEach((x, i) => {
    const o = obj(x);
    const label = name(o) || fallback;
    bars.push({ key: `${i}-${label}`, label, value: num(o.views) });
    rows.push({ name: label, views: num(o.views), est: num(o.viewsEst) });
    estimated += num(o.viewsEst);
  });
  return {
    bars,
    estimated,
    table: { columns: [{ key: 'name', label: head }, { key: 'views', label: 'Counted views', numeric: true }, { key: 'est', label: 'Estimated views', numeric: true }], rows },
  };
}

export const channelRows = (list: unknown): NamedList => namedRows(list, 'Channel', (o) => (typeof o.channel === 'string' && o.channel ? channelLabel(o.channel) : ''), '(direct or not known)');
export const deviceRows = (list: unknown): NamedList => namedRows(list, 'Device', (o) => (typeof o.device === 'string' ? deviceName(o.device) : ''));
export const browserRows = (list: unknown): NamedList => namedRows(list, 'Browser', (o) => (typeof o.browser === 'string' ? o.browser : ''));

/** Which lists the server could not read this time (null in the answer, named in sectionsUnavailable). */
export function unavailableSections(answer: unknown): Set<string> {
  const a = obj(answer);
  const out = new Set<string>(Array.isArray(a.sectionsUnavailable) ? a.sectionsUnavailable.filter((x): x is string => typeof x === 'string') : []);
  for (const k of ['arrivals', 'devices', 'browsers']) if (k in a && a[k] === null) out.add(k);
  return out;
}
