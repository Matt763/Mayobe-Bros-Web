// The audience of a website that has no counter of its own (Wildlife Universe): Cloudflare Web Analytics, asked by the
// server when the screen opens (site/cms-worker/src/audience.js). This file reads the answer and makes what the screen draws.
import type { Series, BarRow } from '../charts/scale';
type Column = { key: string; label: string; numeric?: boolean };
type Row = Record<string, string | number | null>;
import { formatNumber } from './format';

export type AudienceRange = 'week' | 'month';
export type AudienceRow = { key: string; visits: number; views: number };
export type AudienceDay = { day: string; visits: number; views: number };
export type AudienceList = 'pages' | 'referrers' | 'countries' | 'devices' | 'browsers';
export type Audience =
  | { connected: false; why: string }
  | ({ connected: true; range: AudienceRange; days: AudienceDay[]; totals: { visits: number; views: number }; asOf: number } & Record<AudienceList, AudienceRow[]>);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const LISTS: AudienceList[] = ['pages', 'referrers', 'countries', 'devices', 'browsers'];

/** The server's answer, or null when it is not one (the screen then says the figures could not be read). */
export function asAudience(v: unknown): Audience | null {
  if (!isObj(v)) return null;
  if (v.connected === false) return { connected: false, why: typeof v.why === 'string' ? v.why : '' };
  if (v.connected !== true || !Array.isArray(v.days)) return null;
  const days: AudienceDay[] = [];
  for (const d of v.days) {
    if (!isObj(d) || typeof d.day !== 'string' || !DAY_RE.test(d.day)) return null;
    days.push({ day: d.day, visits: count(d.visits), views: count(d.views) });
  }
  const rows = (list: unknown): AudienceRow[] => (Array.isArray(list) ? list : [])
    .filter(isObj).map((r) => ({ key: typeof r.key === 'string' ? r.key : '', visits: count(r.visits), views: count(r.views) }));
  const out = {
    connected: true as const, range: v.range === 'month' ? 'month' as const : 'week' as const, days,
    totals: { visits: days.reduce((a, d) => a + d.visits, 0), views: days.reduce((a, d) => a + d.views, 0) },
    asOf: count(v.asOf),
  } as Extract<Audience, { connected: true }>;
  for (const l of LISTS) out[l] = rows(v[l]);
  return out;
}

export const AUDIENCE_TEXT = {
  title: 'Audience',
  subtitle: (site: string) => `Visits to ${site}, counted by Cloudflare`,
  source: 'Cloudflare Web Analytics (sampled)',
  about: 'Cloudflare counts a page view when a page loads in a browser, and a visit when someone arrives from another site or opens the site directly. Robots it recognises are left out. Days are UTC.',
  ranges: { week: 'Last 7 days', month: 'Last 30 days' } as Record<AudienceRange, string>,
  visits: 'Visits',
  views: 'Page views',
  perVisit: 'Page views per visit',
  chart: 'Visits and page views per day',
  todayNote: 'Dotted: today, so far',
  none: 'No visits recorded in this range.',
  failed: 'The figures could not be read. Try again.',
  lists: { pages: 'Most viewed pages', referrers: 'Where visitors came from', countries: 'Countries', devices: 'Devices', browsers: 'Browsers' } as Record<AudienceList, string>,
  byCloudflare: 'Counted by Cloudflare',
  why: {
    no_key: 'The Cloudflare key is not set. The owner adds it in Settings, under Connections.',
    no_tag: 'Cloudflare Web Analytics has no site with this website’s address in the account.',
    refused: 'Cloudflare refused the key. It needs the Account Analytics read permission.',
    unreachable: 'Cloudflare could not be reached. Try again in a moment.',
  } as Record<string, string>,
} as const;

export const whyText = (why: string): string => AUDIENCE_TEXT.why[why] ?? AUDIENCE_TEXT.why.unreachable;
/** Only a network trouble is worth a second try from the screen; the others need a setting changed. */
export const canRetry = (why: string): boolean => !(why in AUDIENCE_TEXT.why) || why === 'unreachable';

const DIRECT = 'Direct (typed, bookmark or app)';
const UNKNOWN = 'Unknown';
const LABELS: Partial<Record<AudienceList, (k: string) => string>> = {
  referrers: (k) => k || DIRECT,
  devices: (k) => (k ? k[0].toUpperCase() + k.slice(1) : UNKNOWN),
};

/** One list as bars, by page views. An empty key has a name; two rows never share a key. */
export function barsOf(a: Extract<Audience, { connected: true }>, list: AudienceList): BarRow[] {
  const label = LABELS[list] ?? ((k: string) => k || UNKNOWN);
  const seen = new Set<string>();
  const out: BarRow[] = [];
  for (const r of a[list]) {
    const key = `${list}:${r.key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: label(r.key), value: r.views });
  }
  return out;
}

export type AudienceView = {
  empty: boolean;
  figures: { visits: string; views: string; perVisit: string };
  chart: { series: Series[]; days: string[]; partialDays: string[]; table: { columns: Column[]; rows: Row[] } };
};

export function audienceView(a: Extract<Audience, { connected: true }>, today: string): AudienceView {
  const { visits, views } = a.totals;
  return {
    empty: visits === 0 && views === 0,
    figures: { visits: formatNumber(visits), views: formatNumber(views), perVisit: visits > 0 ? (views / visits).toFixed(1) : 'No data' },
    chart: {
      series: [{ name: AUDIENCE_TEXT.visits, points: a.days.map((d) => d.visits) }, { name: AUDIENCE_TEXT.views, points: a.days.map((d) => d.views) }],
      days: a.days.map((d) => d.day),
      partialDays: a.days.some((d) => d.day === today) ? [today] : [],
      table: {
        columns: [{ key: 'day', label: 'Day' }, { key: 'visits', label: AUDIENCE_TEXT.visits, numeric: true }, { key: 'views', label: AUDIENCE_TEXT.views, numeric: true }],
        rows: a.days.map((d) => ({ day: d.day, visits: d.visits, views: d.views })),
      },
    },
  };
}
