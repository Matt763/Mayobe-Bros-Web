// Cloudflare's saved breakdowns (pages, referrers, countries, devices, browsers) for the Pages, Traffic sources and Audience
// screens (pure, unit tested). Read from GET /v1/stats/cloudflare/dims (the "SERVER-CONTRACT" of
// docs/superpowers/specs/2026-12-16-stats-live-and-redesign.md, section 3). Rules kept here, the same as for the Overview's
// Cloudflare group (statsSpeed.ts):
// - this is Cloudflare's own SAMPLED count of real visitors, a separate source: it is never added to the counter's numbers,
//   never drawn on the counter's charts, and its rows are never merged with the counter's;
// - not connected, connected with nothing saved, failing (older days kept) and could-not-load are four different states;
// - a day with no saved breakdown is named as a gap in words, never 0;
// - a key the screen does not know (a country that is not a two-letter code, a device or browser name) is shown as it came;
// - text from the server passes plainText() (control and bidi characters removed).
import type { BarRow } from '../charts/scale';
import { xDays, shortDay } from '../charts/scale';
import { plainText, formatNumber } from './format';
import { countryName, browserName, otherLast, failedCard, loadedOf, clampedNote, type Loaded } from './stats';
import { createAnswerGuard } from './freshAnswer';
import { SPEED_SOURCE, SPEED_DAYS_FOOTER, SPEED_COULD_NOT_READ } from './statsSpeed';
import type { StatsRange } from './statsView';

export type CfDim = 'page' | 'referrer' | 'country' | 'device' | 'browser';
export const CF_DIMS: readonly CfDim[] = ['page', 'referrer', 'country', 'device', 'browser'];

export { SPEED_SOURCE as CF_SOURCE, SPEED_DAYS_FOOTER as CF_DAYS_FOOTER };

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));

export const CF_TITLES: Record<CfDim, string> = {
  page: 'Pages', referrer: 'Where visits came from', country: 'Countries', device: 'Devices', browser: 'Browsers',
};
const HEADS: Record<CfDim, string> = { page: 'Page', referrer: 'Referrer', country: 'Country', device: 'Device', browser: 'Browser' };

/** The words for one row. `(other)` is everything below the saved top N; an empty key is no value (for a referrer: direct). */
/** A referrer host as people say it: empty is a visit with no referrer, our own site and the old blog are named plainly. */
export function referrerName(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, '');
  if (!h) return 'Direct';
  if (h === 'mayobebros.com') return 'This site (mayobebros.com)';
  if (h === 'mbagamc.blogspot.com') return 'Old blog (mbagamc.blogspot.com)';
  return host;
}

export function cfName(dim: CfDim, key: string, title?: string | null): string {
  const k = plainText(key);
  if (k === '(other)') return '(everything else)';
  if (dim === 'page') return plainText(title ?? '') || (k === '/' ? 'Home page' : k) || '(not known)';
  if (dim === 'referrer') return referrerName(k);
  if (!k) return '(not known)';
  if (dim === 'country') return countryName(k);
  if (dim === 'device') return k.charAt(0).toUpperCase() + k.slice(1);
  return browserName(k);
}

const GAP_WORDS: Record<string, string> = {
  pending: 'not saved yet',
  failed: 'could not be read',
  gave_up: 'could not be read, and the server stopped trying',
  lost: 'older than Cloudflare keeps',
  no_events: 'with no events recorded by Cloudflare',
  unavailable: 'with no breakdown from Cloudflare',
};

/** "2 days not saved yet, 1 day older than Cloudflare keeps" ; null when every day has its breakdown. */
export function cfGapNote(gaps: unknown, states: unknown): string | null {
  const days = (Array.isArray(gaps) ? gaps : []).filter(isDay);
  if (!days.length) return null;
  const by = new Map<string, number>();
  for (const s of Array.isArray(states) ? states : []) {
    const o = obj(s);
    if (isDay(o.day) && days.includes(o.day) && typeof o.state === 'string') by.set(o.state, (by.get(o.state) ?? 0) + 1);
  }
  const named = [...by.entries()].map(([st, n]) => `${formatNumber(n)} ${n === 1 ? 'day' : 'days'} ${GAP_WORDS[st] ?? st.replace(/_/g, ' ')}`);
  const left = days.length - [...by.values()].reduce((a, b) => a + b, 0);
  if (left > 0) named.push(`${formatNumber(left)} ${left === 1 ? 'day' : 'days'} with no saved breakdown`);
  return `Left out: ${named.join(', ')}.`;
}

export type CfDimView =
  | { kind: 'fail'; value: string; retry: boolean }
  | { kind: 'off' }
  | { kind: 'empty' }
  | {
      kind: 'rows';
      /** Set when the last sync failed: the older days are still shown. */
      failure: string | null;
      /** 'Days: 10 Dec to 15 Dec (UTC), 5 of 6 saved' */
      daysLine: string;
      bars: BarRow[];
      table: { columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number | null>[] };
      /** Nothing was saved for the days asked for (no row at all). */
      none: boolean;
      /** The page loads of the items below each day's saved top N (the "(other)" row), in words. */
      otherNote: string | null;
      notes: string[];
      gapNote: string | null;
      clamp: string | null;
    };

/** What a screen draws for one answer of the dims route. An answer that does not say whether it is connected, or that has a state
 * it does not know, is a failure. */
export function cfDimView(l: Loaded | null, dim: CfDim): CfDimView | null {
  if (!l) return null;
  const f = failedCard(l);
  if (f) return { kind: 'fail', ...f };
  if (l.state !== 'ok') return null;
  const a = l.data;
  if (a.connected === false) return { kind: 'off' };
  if (a.connected !== true) return { kind: 'fail', value: 'Could not load this.', retry: true };
  if (a.state === 'empty') return { kind: 'empty' };
  if (a.state !== 'ok' && a.state !== 'failing') return { kind: 'fail', value: 'Could not load this.', retry: true };
  const rowsIn = Array.isArray(a.rows) ? a.rows : null;
  if (!rowsIn) return { kind: 'fail', value: 'Could not load this.', retry: true };

  // The server orders the rows by page loads (views): they add up over the rows, while a visit can be counted under several
  // pages, referrers or browsers. So the bars are page loads, the visits are a column of the table, and the "(other)" row (the
  // items below the saved top N of each day: page loads only, no visits) is in the table and in one sentence, not a bar that
  // would dwarf the rows.
  const bars: BarRow[] = [];
  const table: Record<string, string | number | null>[] = [];
  let otherViews = 0;
  otherLast(rowsIn, (x) => obj(x).key).forEach((x, i) => {
    const o = obj(x);
    const key = typeof o.key === 'string' ? o.key : '';
    const title = typeof o.title === 'string' ? o.title : null;
    const name = cfName(dim, key, title);
    const views = fin(o.views) ? o.views : null;
    if (views === null) return;
    const visits = fin(o.visits) ? o.visits : null;
    table.push({ name, views, visits });
    if (key === '(other)') {
      otherViews += views;
      return;
    }
    bars.push({ key: `${i}-${key}`, label: name, value: views, ...(dim === 'page' && key ? { title: `${name} (${plainText(key)})` } : {}) });
  });

  const days = obj(a.days);
  const range = obj(a.range);
  const saved = fin(days.saved) ? days.saved : 0;
  const askedDays = isDay(range.from) && isDay(range.to) && range.to >= range.from ? xDays(range.from, range.to).length : 0;
  const first = isDay(days.from) ? days.from : null;
  const last = isDay(days.to) ? days.to : null;
  let daysLine = 'Days: UTC, as Cloudflare counts them';
  if (first && last) {
    const span = first === last ? shortDay(first) : `${shortDay(first)} to ${shortDay(last)}`;
    daysLine = `${span} (UTC)${askedDays > 0 ? `, ${formatNumber(saved)} of ${formatNumber(askedDays)} days saved` : ''}`;
  }
  const notes = (Array.isArray(a.notes) ? a.notes : []).map(obj).map((n) => plainText(typeof n.text === 'string' ? n.text : '')).filter(Boolean);
  const failing = a.state === 'failing';
  const lastError = typeof a.lastError === 'string' && a.lastError ? plainText(a.lastError) : null;
  return {
    kind: 'rows',
    failure: failing ? lastError ?? SPEED_COULD_NOT_READ : null,
    daysLine,
    bars,
    table: {
      columns: [
        { key: 'name', label: HEADS[dim] },
        { key: 'views', label: 'Page views (sampled)', numeric: true },
        { key: 'visits', label: 'Visits (sampled)', numeric: true },
      ],
      rows: table,
    },
    none: bars.length === 0,
    otherNote: otherViews > 0 ? `Plus ${formatNumber(otherViews)} page views from smaller items, not listed one by one.` : null,
    notes,
    gapNote: cfGapNote(a.gaps, a.states),
    clamp: clampedNote(a),
  };
}

export interface CfLoad { loading: boolean; loaded: Loaded | null }
type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** Loads one list for a range; an answer that comes late (another range was asked for since, or another person signed in) is dropped. */
export function createCfDimController(deps: {
  call: (route: 'stats.cloudflareDims', args: { dim: CfDim; range: StatsRange }) => Promise<Answered>;
  user: () => number | string | null | undefined;
}) {
  // one guard per list: the Audience screen asks for three lists at once, and a newer request for one list must not drop
  // the answer of another (it only drops an older answer of the SAME list)
  const guards = new Map<CfDim, ReturnType<typeof createAnswerGuard>>();
  const guardOf = (dim: CfDim) => {
    let g = guards.get(dim);
    if (!g) guards.set(dim, (g = createAnswerGuard(deps.user)));
    return g;
  };
  return {
    async load(dim: CfDim, range: StatsRange, set: (s: CfLoad) => void): Promise<void> {
      const fresh = guardOf(dim).begin();
      set({ loading: true, loaded: null });
      const r = await deps.call('stats.cloudflareDims', { dim, range });
      if (!fresh()) return;
      set({ loading: false, loaded: loadedOf(r) });
    },
  };
}

/** The lines of the group's "i": the source, that it is Cloudflare's own count, and the server's notes as they came. */
export function cfGroupTip(notes: string[]): string[] {
  return [
    `Source: ${SPEED_SOURCE}. Days are UTC. This is Cloudflare's own count of visits, separate from the counter's views, and it is never added to them.`,
    ...notes,
  ];
}
