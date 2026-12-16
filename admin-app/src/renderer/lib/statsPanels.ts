// Stats > Pages, Traffic sources, Audience, Engagement, Site search and 404 pages (pure, unit tested): the names of
// channels, sections and devices, bars with whole-percent shares, the "vs previous" column, the Tanzania sentence, the
// two separate Engagement groups, search terms, 404 rows with a safe link, the request plan of each panel and the
// controller that loads it (no Svelte in here).
// Rulings kept here:
// - "vs previous" compares row.complete with row.previous only (the range's whole days ending yesterday against as many
//   days before), only when the window-level gaps and estimated lists of BOTH windows are empty and both sides are 50
//   views or more; the percent comes from `views` only (viewsEst is never added); otherwise nothing is shown and the
//   first failing reason is the tooltip (the bar's title) and, for a window-level reason, a line under the list;
// - shares are whole percents of the listed counted views; the note says "add up to 100" only when they really do;
// - estimated views are never in a bar, a share or a sum: their own column and a sentence; sources are never added
//   together (Engagement keeps counter events and engage figures in two groups with no total);
// - small counts say "fewer than 5"; a gap is a gap; an unknown channel is shown as given (the screens escape it);
// - regions and cities appear only when Tanzania has the most views, with the network-location note;
// - a 404 path opens on the site only through siteLink (https://mayobebros.com + a clean path).
import { longDay, type BarRow } from '../charts/scale';
import { formatNumber, countText, countCell, plural, wholePercent, plainText } from './format';
import {
  countryName, otherLast, sourceLabel, loadedOf, estimatedNote, gapNote, clampedNote, effectiveRangeLabel, engagedReads, NOT_COLLECTED,
  LOAD_FAILED, STATS_REFUSED, type Loaded,
} from './stats';
import { chipLabel } from './statsCompare';
import { createAnswerGuard } from './freshAnswer';
import type { StatsRange } from './statsView';

export type PanelId = 'pages' | 'sources' | 'audience' | 'engagement' | 'search' | 'notfound' | 'quality';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d: unknown): d is string => typeof d === 'string' && DAY_RE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The least views (or events) a period needs before a change may be said. */
export const MIN_COMPARE = 50;
export const NO_FINISHED_DAY = 'No finished day yet';
export const DAYS_FOOTER = 'Days: Dar es Salaam time (UTC+3)';
export const PLACES_NOTE = "From the network's location, often the operator's city.";

// ---------- names ----------

const CHANNELS: Record<string, string> = {
  search: 'Search engines', whatsapp: 'WhatsApp', facebook: 'Facebook', instagram: 'Instagram', x: 'X', youtube: 'YouTube', tiktok: 'TikTok',
  linkedin: 'LinkedIn', oldblog: 'Old blog', email: 'Email', referral: 'Other websites', internal: 'Inside the site', direct: 'Direct',
};
/** The words for a channel of the counter; an unknown channel is shown as it came (the screen escapes it). */
export function channelLabel(key: string): string {
  if (key === '(other)') return '(other channels)';
  return Object.hasOwn(CHANNELS, key) ? CHANNELS[key] : key;
}

/** The sections of the counter's pages: home, post/<category>, category/<c>, results/<exam>, past-papers/<exam>, pages. */
export function sectionLabel(key: string): string {
  if (key === 'home') return 'Home page';
  if (key === 'pages') return 'Other pages';
  const m = /^(post|category|results|past-papers)\/(.+)$/.exec(key);
  if (!m) return key;
  const head = { post: 'Posts', category: 'Category pages', results: 'Results', 'past-papers': 'Past papers' }[m[1] as 'post'];
  return `${head}: ${m[2]}`;
}

const SCREENS: Record<string, string> = { phone: 'Phone', tablet: 'Tablet', laptop: 'Laptop', wide: 'Wide screen', desktop: 'Desktop', unknown: '(not known)' };
export type DimName = 'channel' | 'ref' | 'utm_source' | 'utm_medium' | 'utm_campaign' | 'country' | 'region' | 'city' | 'screen' | 'browser' | 'os' | 'landing' | 'section';
export function dimLabel(dim: DimName, key: string): string {
  if (key === '(other)') return dim === 'country' ? '(other countries)' : dim === 'channel' ? '(other channels)' : '(other)';
  if (dim === 'channel') return channelLabel(key);
  if (dim === 'country') return countryName(key);
  if (dim === 'section') return sectionLabel(key);
  if (dim === 'screen') return Object.hasOwn(SCREENS, key) ? SCREENS[key] : key || '(not known)';
  return key || '(not known)';
}

// ---------- vs previous ----------

export interface Vs { show: boolean; text: string; reason: string }
const noVs = (reason: string): Vs => ({ show: false, text: '', reason });

const isRange = (w: unknown): boolean => {
  const r = obj(obj(w).range);
  return isDay(r.from) && isDay(r.to) && r.to >= r.from;
};

/** A reason that holds for the whole answer (both windows exist, have no gap day and no sampled hour); null when clean.
 * `gapsOf` and `checkEstimated` let a source with its own days (engage: UTC days, no sampling) name its own lists. */
function windowReason(a: unknown, gapsOf: (w: Record<string, unknown>) => unknown[] = (w) => list(w.gaps), checkEstimated = true): string | null {
  const c = obj(obj(a).complete);
  const p = obj(obj(a).previous);
  if (!isRange(c) || !isRange(p)) return 'There is no earlier period to compare with.';
  if (gapsOf(c).length || gapsOf(p).length) return 'A day in one of the periods has no figures yet.';
  if (checkEstimated && (list(c.estimated).length || list(p.estimated).length)) return 'Some hours in one of the periods are estimated from a sample.';
  return null;
}

const SINGULAR: Record<string, string> = {
  views: 'view', opens: 'open', lookups: 'lookup', searches: 'search', reads: 'read', comments: 'comment', reactions: 'reaction',
  'sign-ups': 'sign-up', unsubscribes: 'unsubscribe',
};

/** The change between two counts, said in words with the absolute change first and the percent after it. */
function compareCounts(cur: number | null, before: number | null, unit: string): Vs {
  if (cur === null || before === null) return noVs(`One of the periods has no counted ${unit}.`);
  if (cur < MIN_COMPARE || before < MIN_COMPARE) return noVs(`Fewer than ${MIN_COMPARE} ${unit} in one of the periods.`);
  const d = cur - before;
  if (d === 0) return { show: true, text: `No change, ${formatNumber(cur)} ${unit} in both periods`, reason: '' };
  const n = Math.abs(d);
  const pct = wholePercent(n, before);
  const up = d > 0;
  return { show: true, text: `${up ? 'Up' : 'Down'} ${formatNumber(n)} ${n === 1 ? (SINGULAR[unit] ?? unit) : unit} (${up ? '+' : '-'}${pct}%), from ${formatNumber(before)} to ${formatNumber(cur)}`, reason: '' };
}

/** The change of a list row: its `complete` against its `previous` (views only). */
export function vsPrevious(row: unknown, answer: unknown, _range: StatsRange): Vs {
  const w = windowReason(answer);
  if (w) return noVs(w);
  const r = obj(row);
  return compareCounts(numOrNull(obj(r.complete).views), numOrNull(obj(r.previous).views), 'views');
}

/** The line under a list that names the two periods of the change column, or says why it is not shown. */
export function vsNote(answer: unknown, range: StatsRange): string {
  const a = obj(answer);
  const w = windowReason(a);
  const label = chipLabel(range, a.complete);
  if (w === 'There is no earlier period to compare with.') return 'There is no earlier period for this range, so the "vs previous" column is empty.';
  const floors = `Change vs previous (${label}) is shown only when both periods have ${MIN_COMPARE} or more views, no missing days and no estimated hours. Today is left out.`;
  return w ? `${floors} Not shown: ${w.charAt(0).toLowerCase()}${w.slice(1)}` : floors;
}

/** The same line for the engage group: its own days (UTC) and its own gaps, no sampled hours. */
export function engageVsNote(answer: unknown, range: StatsRange): string {
  const a = obj(answer);
  const w = windowReason(a, (x) => list(obj(x.engage).gaps), false);
  if (w === 'There is no earlier period to compare with.') return 'There is no earlier period for this range, so there is no change to show.';
  const floors = `Change vs previous (${chipLabel(range, a.complete)}, UTC days) is shown only when both periods have ${MIN_COMPARE} or more and no day is missing. Today is left out.`;
  return w ? `${floors} Not shown: ${w.charAt(0).toLowerCase()}${w.slice(1)}` : floors;
}

// ---------- lists with bars (channels, sources, countries, devices, sections) ----------

const BAR_CAP = 12;
export interface DimTableRow { [k: string]: string | number | null; name: string; views: string | number; share: string; est: number; vs: string }
export interface DimViewData {
  bars: BarRow[];
  table: { columns: { key: string; label: string; numeric?: boolean }[]; rows: DimTableRow[] };
  shareNote: string | null;
  estNote: string | null;
  vsNote: string;
  moreNote: string | null;
  otherNote: string | null;
  total: number;
}

export function dimView(answer: unknown, dim: DimName, range: StatsRange): DimViewData {
  const a = obj(answer);
  const rows = otherLast(list(a.rows).map(obj).filter((r) => typeof r.key === 'string'), (r) => r.key);
  const total = rows.reduce((s, r) => s + num(r.views), 0);
  const sums = { shown: 0, anySmall: false };
  const bars: BarRow[] = [];
  const out: DimTableRow[] = [];
  let est = 0;
  rows.forEach((r, i) => {
    const key = String(r.key);
    const label = dimLabel(dim, key);
    const v = num(r.views);
    est += num(r.viewsEst);
    const small = v > 0 && v < 5;
    const pct = wholePercent(v, total);
    if (small) sums.anySmall = true;
    else sums.shown += pct;
    const vs = vsPrevious(r, a, range);
    const display = small ? countText(v) : total > 0 ? `${formatNumber(v)} (${pct}%)` : formatNumber(v);
    if (i < BAR_CAP) {
      bars.push({ key: `${dim}-${i}-${key}`, label, value: v, display, title: `${label}. ${vs.show ? `Change vs previous: ${vs.text}.` : `No change shown: ${vs.reason}`}` });
    }
    out.push({ name: label, views: small ? countText(v) : v, share: small || total === 0 ? '' : `${pct}%`, est: num(r.viewsEst), vs: vs.text });
  });
  const exact = !sums.anySmall && a.truncated !== true && rows.length <= BAR_CAP && rows.length > 0 && sums.shown === 100;
  const shareNote = rows.length === 0 ? null
    : exact ? 'Shares are rounded to whole percents and add up to 100.'
      : 'Shares are rounded to whole percents of the counted views listed here, so they may not add up to 100.';
  return {
    bars,
    table: {
      columns: [
        { key: 'name', label: 'Name' }, { key: 'views', label: 'Counted views', numeric: true }, { key: 'share', label: 'Share' },
        { key: 'est', label: 'Estimated views', numeric: true }, { key: 'vs', label: 'vs previous' },
      ],
      rows: out,
    },
    shareNote,
    estNote: est > 0 ? `Plus about ${formatNumber(est)} estimated views, not in the bars or the shares.` : null,
    vsNote: vsNote(a, range),
    moreNote: rows.length > BAR_CAP ? `The bars show the first ${BAR_CAP} of ${rows.length}; the table lists all of them.` : a.truncated === true ? 'Only the first rows are listed.' : null,
    otherNote: rows.some((r) => r.key === '(other)') ? '"(other)" groups the keys beyond the 100 most counted of each day.' : null,
    total,
  };
}

// ---------- Audience ----------

/** "82% of views came from Tanzania." (the share of the counted views listed); null when nothing is listed. */
export function tanzaniaSentence(countryAnswer: unknown): string | null {
  const rows = list(obj(countryAnswer).rows).map(obj);
  const total = rows.reduce((s, r) => s + num(r.views), 0);
  if (!rows.length || total <= 0) return null;
  const tz = num(rows.find((r) => r.key === 'TZ')?.views);
  if (tz <= 0) return 'No views came from Tanzania in this range.';
  if (tz < 5) return 'Fewer than 5 views came from Tanzania.';
  const pct = wholePercent(tz, total);
  return pct < 1 ? 'Less than 1% of views came from Tanzania.' : `${pct}% of views came from Tanzania.`;
}

/** Regions and cities are listed only when at least half of the counted views listed came from Tanzania (the counter
 * stores no country with a place, so with fewer the lists would mostly be other countries); the share is said in words. */
export function placesState(countryAnswer: unknown): { show: boolean; line: string } {
  const rows = list(obj(countryAnswer).rows).map(obj);
  const total = rows.reduce((s, r) => s + num(r.views), 0);
  const tz = num(rows.find((r) => r.key === 'TZ')?.views);
  const pct = wholePercent(tz, total);
  if (total > 0 && tz * 2 >= total) {
    return { show: true, line: `${PLACES_NOTE} Tanzania is ${pct}% of views, so most places below are in Tanzania; the counter does not store a country with each place.` };
  }
  return { show: false, line: `Regions and cities are shown only when at least half of the views came from Tanzania (now ${pct}%).` };
}

// ---------- Engagement ----------

export interface EventCard { key: string; label: string; value: string; note: string | null; vs: Vs; est: number; n: number | null }
export interface EventGroup { title: string; source: string; note: string | null; footer: string; cards: EventCard[]; table: { columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number | null>[] } }

const COUNTER_CARDS: { key: string; label: string; unit: string }[] = [
  { key: 'pdf_open', label: 'PDF opens', unit: 'opens' },
  { key: 'results_centre', label: 'Results centre opens', unit: 'opens' },
  { key: 'results_cand', label: 'Candidate number lookups', unit: 'lookups' },
  { key: 'search', label: 'Site searches', unit: 'searches' },
  { key: 'search_none', label: 'Searches with no results', unit: 'searches' },
];
const ENGAGE_CARDS: { key: string; label: string; unit: string }[] = [
  { key: 'reads', label: 'Engaged reads', unit: 'reads' },
  { key: 'comments', label: 'Comments', unit: 'comments' },
  { key: 'reactions', label: 'Reactions still standing', unit: 'reactions' },
  { key: 'signups', label: 'Newsletter sign-ups on record', unit: 'sign-ups' },
  { key: 'unsubscribes', label: 'Newsletter unsubscribes on record', unit: 'unsubscribes' },
];

export function engagementGroups(answerIn: unknown, _range: StatsRange, today: string): { counter: EventGroup; engage: EventGroup } {
  const a = obj(answerIn);
  const sourceOf = obj(a.sourceOf);
  const counter = obj(a.counter);
  const counterEst = obj(a.counterEst);
  const cw = obj(a.complete);
  const pw = obj(a.previous);
  const counterReason = windowReason(a);
  const cc = obj(cw.counter);
  const pc = obj(pw.counter);
  const counterCards: EventCard[] = COUNTER_CARDS.map((k) => {
    const n = numOrNull(counter[k.key]);
    const est = num(counterEst[k.key]);
    const vs = counterReason ? noVs(counterReason) : compareCounts(numOrNull(cc[k.key]), numOrNull(pc[k.key]), k.unit);
    return {
      key: k.key, label: k.label, n, est, vs,
      value: n === null ? NOT_COLLECTED : countText(n),
      note: est > 0 ? `Plus about ${formatNumber(est)} estimated from a sample, not added.` : null,
    };
  });

  // engage figures: their own days (UTC) and their own gaps; reads need at least one finished day
  const reads = engagedReads(a, today);
  // no value at all: either no UTC day of the range has finished yet, or the finished days are not counted yet
  const noValue = reads.missing > 0 ? NOT_COLLECTED : NO_FINISHED_DAY;
  const eng = obj(a.engage);
  const ce = obj(cw.engage);
  const pe = obj(pw.engage);
  const engageReason = windowReason(a, (w) => list(obj(w.engage).gaps), false);
  const engageCards: EventCard[] = ENGAGE_CARDS.map((k) => {
    const n = reads.n === null ? null : numOrNull(eng[k.key]);
    const vs = engageReason ? noVs(engageReason) : compareCounts(numOrNull(ce[k.key]), numOrNull(pe[k.key]), k.unit);
    return { key: k.key, label: k.label, n, est: 0, vs, value: n === null ? noValue : countText(n), note: reads.n === null && reads.missing === 0 ? 'Reads are counted per finished UTC day.' : k.key === 'reads' ? 'Counted per UTC day, not Dar es Salaam day.' : null };
  });
  const gaps = gapNote(a.engageGaps);
  const tableOf = (cards: EventCard[], withEst: boolean) => ({
    columns: [
      { key: 'name', label: 'Figure' }, { key: 'value', label: 'Count', numeric: true },
      ...(withEst ? [{ key: 'est', label: 'Estimated' as string, numeric: true }] : []), { key: 'vs', label: 'vs previous' },
    ],
    rows: cards.map((c) => ({ name: c.label, value: c.n === null ? null : countCell(c.n), ...(withEst ? { est: c.est } : {}), vs: c.vs.text })),
  });
  return {
    counter: {
      title: 'Events counted on the site', source: sourceLabel(typeof sourceOf.counter === 'string' ? sourceOf.counter : 'counter'),
      note: estimatedNote(a.estimated as never) ? `Some hours were ${estimatedNote(a.estimated as never)}.` : null, footer: DAYS_FOOTER, cards: counterCards, table: tableOf(counterCards, true),
    },
    engage: {
      title: 'Reads and comments', source: sourceLabel(typeof sourceOf.engage === 'string' ? sourceOf.engage : 'engage'),
      note: gaps ? `${gaps.replace(/\.$/, '')} (reads count, UTC days).` : null, footer: 'Days: UTC days (reads count)', cards: engageCards, table: tableOf(engageCards, false),
    },
  };
}

// ---------- Site search ----------

export const TERM_NOTES = {
  rare: '"(rare terms)" groups the terms that fewer than 2 different readers searched on a day, so one person\'s search is never listed alone.',
  removed: '"(number or address removed)" stands for searches that held a number or an email address; they were cleaned before they were stored.',
};
export interface TermRow { key: string; term: string; label: string; none: boolean; mark: 'No results' | 'Results found'; count: string; n: number; est: number }

export function termRows(answer: unknown): TermRow[] {
  return list(obj(answer).rows).map(obj).filter((r) => typeof r.term === 'string').map((r, i) => {
    const term = String(r.term);
    const none = r.none === true;
    const n = num(r.n);
    return { key: `t-${i}-${term}-${none}`, term, label: none ? `${term} (no results)` : term, none, mark: none ? 'No results' : 'Results found', count: countText(n), n, est: num(r.nEst) };
  });
}

// ---------- 404 pages ----------

const SITE = 'https://mayobebros.com';
/** The address that opens a 404 path on the site: only https://mayobebros.com plus a plain path; null for anything else. */
export function siteLink(path: unknown): string | null {
  if (typeof path !== 'string' || path.length < 1 || path.length > 500) return null;
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(path)) return null;
  try {
    const u = new URL(path, SITE);
    return u.origin === SITE && u.protocol === 'https:' ? `${SITE}${path}` : null;
  } catch {
    return null;
  }
}
/** A path as shown: direction-changing characters removed (they can make an address read backwards). */
export const displayPath = (p: string): string => plainText(p);
export interface NotFoundRow { key: string; path: string; count: string; n: number; est: number; first: string; last: string; href: string | null }
export function notFoundRows(answer: unknown): NotFoundRow[] {
  return list(obj(answer).rows).map(obj).filter((r) => typeof r.path === 'string').map((r, i) => ({
    key: `n-${i}-${String(r.path)}`, path: displayPath(String(r.path)), count: countText(num(r.n)), n: num(r.n), est: num(r.nEst),
    first: isDay(r.firstSeen) ? longDay(r.firstSeen) : '', last: isDay(r.lastSeen) ? longDay(r.lastSeen) : '', href: siteLink(r.path),
  }));
}

// ---------- notes of an answer ----------

/** The lines above a panel's lists: the real range, a shortened range in words, estimated hours, gap days, readers who
 * accepted the cookie notice. */
export function answerNotes(answer: unknown, range: StatsRange): { rangeLine: string; clamp: string | null; est: string | null; gap: string | null; partial: boolean } {
  const a = obj(answer);
  const est = estimatedNote(a.estimated as never);
  return {
    rangeLine: effectiveRangeLabel(range, typeof a.since === 'string' ? a.since : null, a),
    clamp: clampedNote(a),
    est: est ? `Some hours were ${est}.` : null,
    gap: gapNote(a.gaps),
    partial: a.partial === true,
  };
}

const PART_TITLES: Record<string, string> = {
  section: 'Sections of the site', posts: 'Most read posts', channel: 'Channels', ref: 'Referring sites', utm_campaign: 'Campaigns',
  utm_source: 'Campaign sources', utm_medium: 'Campaign mediums', landing: 'Landing pages', country: 'Countries', region: 'Regions',
  city: 'Cities', screen: 'Screen sizes', browser: 'Browsers', os: 'Systems', main: 'This list',
};
const clampKey = (a: unknown): string => {
  const c = obj(obj(a).clamped);
  return isDay(c.from) && isDay(c.to) ? `${c.from}..${c.to}` : '';
};

/** The lines above a panel. Every part is its own request and may be shortened on its own, so the lead is the first
 * part that was NOT shortened (else the first that answered); when the parts do not all cover the same days, `shorter`
 * names the shortened lists (each also says so inside its own card). Null while nothing has answered. */
export function panelNotes(state: PanelState | null, range: StatsRange): (ReturnType<typeof answerNotes> & { shorter: string | null }) | null {
  const ok = Object.entries(state?.parts ?? {}).filter((e): e is [string, { state: 'ok'; data: Record<string, any> }] => e[1]?.state === 'ok');
  if (!ok.length) return null;
  const lead = ok.find(([, l]) => !clampKey(l.data)) ?? ok[0];
  const notes = answerNotes(lead[1].data, range);
  const keys = new Set(ok.map(([, l]) => clampKey(l.data)));
  const cut = ok.filter(([, l]) => clampKey(l.data) !== clampKey(lead[1].data)).map(([n]) => PART_TITLES[n] ?? n);
  const shorter = keys.size > 1
    ? `These lists do not cover the same days: ${cut.join(', ')} ${cut.length === 1 ? 'covers' : 'cover'} a different range than the line above, as each says in its own card.`
    : null;
  return { ...notes, shorter };
}

// ---------- posts of the Pages panel ----------

export function postBars(answer: unknown, cap = 10): { bars: BarRow[]; table: { columns: { key: string; label: string; numeric?: boolean }[]; rows: Record<string, string | number | null>[] }; estNote: string | null } {
  // ordered by the number SHOWN (counted views; estimates are never in a bar), the server's order breaks ties
  const rows = list(obj(answer).rows).map(obj).filter((r) => typeof r.slug === 'string')
    .map((r, i) => ({ r, i })).sort((a, b) => num(b.r.views) - num(a.r.views) || a.i - b.i).map((x) => x.r);
  let est = 0;
  const bars: BarRow[] = rows.slice(0, cap).map((r, i) => {
    const v = num(r.views);
    est += num(r.viewsEst);
    const title = typeof r.title === 'string' && r.title ? r.title : String(r.slug);
    return { key: `p-${i}-${String(r.slug)}`, label: title, value: v, display: countText(v), title };
  });
  return {
    bars,
    table: {
      columns: [{ key: 'name', label: 'Post' }, { key: 'views', label: 'Counted views', numeric: true }, { key: 'est', label: 'Estimated views', numeric: true }],
      rows: rows.slice(0, cap).map((r) => ({ name: typeof r.title === 'string' && r.title ? r.title : String(r.slug), views: countCell(num(r.views)), est: num(r.viewsEst) })),
    },
    estNote: est > 0 ? `Plus about ${formatNumber(est)} estimated views, not in the bars.` : null,
  };
}

// ---------- the request plan and the loading ----------

export interface PlanPart { name: string; route: 'stats.dim' | 'stats.posts' | 'stats.events' | 'stats.searchTerms' | 'stats.notfound' | 'stats.quality'; args: (range: StatsRange) => Record<string, unknown> }
const dimPart = (dim: DimName): PlanPart => ({ name: dim, route: 'stats.dim', args: (range) => ({ dim, range }) });
const rangePart = (route: PlanPart['route']): PlanPart => ({ name: 'main', route, args: (range) => ({ range }) });

export const PANEL_PLAN: Record<PanelId, PlanPart[]> = {
  pages: [dimPart('section'), { name: 'posts', route: 'stats.posts', args: (range) => ({ range, sort: 'best' }) }],
  sources: (['channel', 'ref', 'utm_campaign', 'utm_source', 'utm_medium', 'landing'] as DimName[]).map(dimPart),
  audience: (['country', 'region', 'city', 'screen', 'browser', 'os'] as DimName[]).map(dimPart),
  engagement: [rangePart('stats.events')],
  search: [rangePart('stats.searchTerms')],
  notfound: [rangePart('stats.notfound')],
  quality: [rangePart('stats.quality')],
};

export interface PanelState { loading: boolean; parts: Record<string, Loaded | null> }
type Answered = { ok: true; data: unknown } | { ok: false; status: number; error: string };

/** The panel's own failure: the refusal (no retry) when every part was refused, "could not load" (retry) when none gave
 * figures; null while loading and whenever at least one part has figures (the failed part says so itself). */
export function panelFailure(s: PanelState | null): { text: string; retry: boolean } | null {
  if (!s || s.loading) return null;
  const parts = Object.values(s.parts);
  if (!parts.length || parts.some((p) => p?.state === 'ok')) return null;
  return parts.every((p) => p?.state === 'refused') ? { text: STATS_REFUSED, retry: false } : { text: LOAD_FAILED, retry: true };
}

/** Loads a panel: every part is asked at once, each answer lands in its own slot, and an answer that comes late (another
 * panel or range was asked for since, or another person signed in) is dropped and never shown. */
export function createPanelController(deps: { call: (route: string, args: unknown) => Promise<Answered>; user: () => number | string | null | undefined }) {
  const guard = createAnswerGuard(deps.user);
  return {
    async load(panel: PanelId, range: StatsRange, set: (s: PanelState) => void): Promise<void> {
      const fresh = guard.begin();
      const plan = PANEL_PLAN[panel];
      const parts: Record<string, Loaded | null> = Object.fromEntries(plan.map((p) => [p.name, null]));
      set({ loading: true, parts: { ...parts } });
      let left = plan.length;
      await Promise.all(plan.map(async (p) => {
        const r = await deps.call(p.route, p.args(range));
        if (!fresh()) return;
        parts[p.name] = loadedOf(r);
        left -= 1;
        set({ loading: left > 0, parts: { ...parts } });
      }));
    },
  };
}
