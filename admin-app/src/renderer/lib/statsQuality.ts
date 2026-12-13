// Stats > Data quality (B7, pure, unit tested): is the counter whole, and why not. Sources with their state, per-day
// accepted and set-aside counts by reason, failed and lost days, the send rate and its log, the UTC budget, the time the
// daily allowance ran out, the fixed notes and the strip calendar of the range.
// Rulings kept here: counts only, by reason (no visitor identifier of any kind; Do Not Track and Global Privacy Control
// views are counted as views without being tied to anyone); small counts say "fewer than 5"; a day without figures is a
// gap with its reason, never data and never 0; estimated days and today so far are their own kinds; times of the guard
// and of the jobs are UTC and say so, days are Dar es Salaam days; errors are put in plain words and an unknown one is
// shown as reported; no commit id leaves this module.
import { countText, formatNumber, longDay, xDays } from '../charts/scale';
import { sourceLabel, hourSpans } from './stats';
import { outageWord } from './statsCompare';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d: unknown): d is string => typeof d === 'string' && DAY_RE.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`));
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** '2026-12-13T09:12:00.000Z' as '09:12', or null. */
const clock = (iso: unknown): string | null => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/.exec(iso)?.[1]) || null;
/** '13 December 2026, 09:12 UTC', or null. */
export function utcText(iso: unknown): string | null {
  const day = typeof iso === 'string' ? iso.slice(0, 10) : '';
  const t = clock(iso);
  return isDay(day) && t ? `${longDay(day)}, ${t} UTC` : null;
}
/** A small count says "fewer than 5" in a table cell; 0 and 5 up stay numbers (so a column still sorts). */
const cell = (n: number): number | string => (n > 0 && n < 5 ? countText(n) : n);

// ---------- errors in plain words ----------

const ERRORS: Record<string, string> = {
  ae_failed: 'The analytics query failed.',
  ae_bad_query: 'The analytics query was refused.',
  cf_failed: 'Cloudflare did not answer.',
  budget: 'The daily request budget was used up.',
  guard_commit_failed: 'The sampling-rate file could not be saved to the site.',
  guard_failed: 'The sampling-rate check failed.',
  guard_log_failed: 'The sampling-rate log could not be written.',
  guard_bad_input: 'The sampling-rate check got figures it could not use.',
  github_bad_answer: 'GitHub gave an answer that could not be read.',
  bad_json: 'An answer could not be read.',
  bad_number: 'A figure in an answer could not be read.',
};
/** The words for a job's error id ("ae_failed (bad_number)" keeps only its id); null for none; an id this app does not
 * know is shown as reported, never hidden. */
export function plainError(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const id = /^[a-z_]+/.exec(raw.trim())?.[0] ?? '';
  if (Object.hasOwn(ERRORS, id)) return ERRORS[id];
  return `Reported by the server: ${raw.trim().replace(/[.]+$/, '')}.`;
}

// ---------- sources ----------

export interface SourceRow { id: string; name: string; connected: 'Connected' | 'Not connected'; sync: string; error: string | null }
export function qualitySources(answer: unknown): SourceRow[] {
  return list(obj(answer).sources).map((s) => {
    const o = obj(s);
    const id = String(o.id ?? '');
    return {
      id,
      name: sourceLabel(id),
      connected: o.connected === true ? 'Connected' : 'Not connected',
      sync: utcText(o.lastSync) ?? 'Never',
      error: plainError(o.lastError),
    };
  });
}

// ---------- days: accepted and set aside ----------

/** The reasons a point was set aside, in the words of the table. */
export const SET_ASIDE_WORDS: Record<string, string> = {
  bot_ua: 'Known bots',
  flood: 'Too many from one network',
  bad_body: 'Unreadable requests',
  unknown_event: 'Unknown event kinds',
};
const DAY_COLUMNS = [
  { key: 'day', label: 'Day' },
  { key: 'accepted', label: 'Accepted', numeric: true },
  ...Object.entries(SET_ASIDE_WORDS).map(([key, label]) => ({ key, label, numeric: true })),
  { key: 'capped', label: 'Over the daily limit', numeric: true },
  { key: 'dnt', label: 'Do Not Track or Global Privacy Control', numeric: true },
];

export interface DayRow {
  day: string; accepted: number; acceptedText: string; bot_ua: number; flood: number; bad_body: number; unknown_event: number; capped: number; dnt: number;
}
/** The newest `cap` days (newest first). `leftOut` is how many older days the list does not show. */
export function qualityDays(answer: unknown, cap = 31) {
  const all = list(obj(answer).days).map(obj).filter((d) => isDay(d.day)).sort((a, b) => (a.day < b.day ? 1 : -1));
  const rows: DayRow[] = all.slice(0, cap).map((d) => {
    const s = obj(d.setAside);
    return {
      day: longDay(d.day), accepted: num(d.accepted), acceptedText: countText(num(d.accepted)),
      bot_ua: num(s.bot_ua), flood: num(s.flood), bad_body: num(s.bad_body), unknown_event: num(s.unknown_event), capped: num(d.capped), dnt: num(d.dnt),
    };
  });
  const table = {
    columns: DAY_COLUMNS,
    rows: rows.map((r) => ({
      day: r.day, accepted: cell(r.accepted), bot_ua: cell(r.bot_ua), flood: cell(r.flood), bad_body: cell(r.bad_body),
      unknown_event: cell(r.unknown_event), capped: cell(r.capped), dnt: cell(r.dnt),
    })),
  };
  return { rows, table, leftOut: Math.max(0, all.length - rows.length) };
}

// ---------- failed and lost days ----------

const JOB_WORDS: Record<string, string> = {
  rollup: 'Daily roll-up', guard: 'Sampling-rate check', engage: 'Reads count', engage_catchup: 'Reads count catch-up',
};
const JOB_STATES: Record<string, string> = { failed: 'Failed', lost: 'Lost', gave_up: 'Gave up' };

export function qualityJobs(answer: unknown) {
  const a = obj(answer);
  const rows = list(a.jobs).map(obj).filter((j) => isDay(j.day)).map((j) => ({
    job: JOB_WORDS[String(j.job)] ?? String(j.job ?? ''),
    day: longDay(j.day),
    state: JOB_STATES[String(j.status)] ?? String(j.status ?? ''),
    tries: num(j.tries),
    at: utcText(j.at) ?? '',
    error: plainError(j.error),
  }));
  const table = {
    columns: [
      { key: 'job', label: 'Job' }, { key: 'day', label: 'Day' }, { key: 'state', label: 'State' }, { key: 'tries', label: 'Tries', numeric: true },
      { key: 'at', label: 'Last tried' }, { key: 'error', label: 'What went wrong' },
    ],
    rows: rows.map((r) => ({ ...r, error: r.error ?? '' })),
  };
  return { rows, table, truncated: a.truncated === true };
}

// ---------- send rate and budget ----------

const rateWord = (n: number): string => (n <= 0 ? 'paused' : n === 1 ? 'every view' : `1 in ${n}`);

export function qualityRate(answer: unknown) {
  const r = obj(obj(answer).rate);
  const now = typeof r.now === 'number' && Number.isFinite(r.now) ? Math.max(0, Math.round(r.now)) : 1;
  const text = now === 0 ? 'Counting is paused: no view is counted.' : now === 1 ? 'Every view is counted.' : `1 view in ${now} is counted (estimated hours).`;
  const log = list(r.log).map(obj).map((x) => ({
    at: utcText(x.at) ?? '',
    rate: rateWord(typeof x.rate === 'number' ? x.rate : 1),
    reason: typeof x.reason === 'string' ? x.reason.slice(0, 240) : '',
  }));
  return { now: text, log };
}

export function qualityBudget(answer: unknown) {
  const b = obj(obj(answer).budget);
  const share = num(b.share);
  const lines: string[] = [];
  if (typeof b.utcDay !== 'string' || b.counter === null || b.counter === undefined) {
    lines.push('No budget figures yet.');
  } else {
    const used = num(b.counter);
    const pct = share > 0 ? ` (${Math.round((used / share) * 100)}%)` : '';
    lines.push(`UTC day ${b.utcDay}: the counter has used ${formatNumber(used)} of its share of ${formatNumber(share)} requests${pct}.`);
    lines.push(`All requests of the Cloudflare account that day: ${formatNumber(num(b.account))}.`);
    const at = utcText(b.at);
    if (at) lines.push(`Read at ${at}.`);
  }
  lines.push(b.shareDefault === false ? 'The share is set in the site settings.' : 'The share is the default; none is set in the site settings.');
  return { lines };
}

const dayBefore = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayAfter = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The UTC day the cap time belongs to, only when the chosen range reaches it (the server knows only the current UTC day's
 * cap; a Dar es Salaam range of "today" can start one UTC day later, so one day of tolerance), else null. */
export function capDay(answer: unknown): string | null {
  const a = obj(answer);
  const at = typeof a.capHitAt === 'string' ? a.capHitAt.slice(0, 10) : '';
  const from = obj(a.range).from;
  const to = obj(a.range).to;
  if (!isDay(at) || !clock(a.capHitAt)) return null;
  if (isDay(from) && at < dayBefore(from)) return null;
  if (isDay(to) && at > dayAfter(to)) return null;
  return at;
}

/** "From 09:12 (UTC) the daily allowance was used up; views after that were not counted." (the first time that UTC day the
 * sampling rate was set to 0), or null (none, or a range that does not include that day). */
export function capSentence(answer: unknown): string | null {
  const t = capDay(answer) ? clock(obj(answer).capHitAt) : null;
  return t ? `From ${t} (UTC) the daily allowance was used up; views after that were not counted.` : null;
}

/** The rate is above 0 now: counting went on again after the cap, so "views after that" ends there. */
export function capResumed(answer: unknown): boolean {
  const n = obj(obj(answer).rate).now;
  return typeof n === 'number' && n > 0;
}

// ---------- fixed notes ----------

export function qualityNotes(answer: unknown): string[] {
  const out = [
    'Days are Dar es Salaam days (time zone Africa/Dar_es_Salaam, UTC+3).',
    'Engaged reads are counted in UTC days, so a read near midnight can fall on another day than the views.',
    'Readers with ad blockers or privacy tools are not counted in any figure.',
    'Visitors are a lower estimate: people sharing a mobile network address with the same kind of browser count as one, and a visitor is counted per day.',
  ];
  if (obj(answer).partial === true) out.push('Some days counted only readers who accepted the cookie notice, so those days show fewer views.');
  return out;
}

// ---------- strip calendar ----------

export type StripKind = 'data' | 'estimated' | 'gap' | 'today' | 'none';
export interface StripCell { day: string; kind: StripKind; label: string }
export const STRIP_MAX_DAYS = 366;
const EXCEPTIONS_MAX = 40;

/** One cell per day of the range (the newest 366 at most): counted, estimated in part, without figures (and why), today so
 * far (not rolled up yet), or before counting began. Also a summary sentence and the list of days that are not plain
 * data, so the picture is never the only way to read it. */
export function stripCalendar(answer: unknown, today: string) {
  const a = obj(answer);
  const range = obj(a.range);
  const all = isDay(range.from) && isDay(range.to) ? xDays(range.from, range.to) : [];
  const days = all.slice(-STRIP_MAX_DAYS);
  const gaps = new Set(list(a.gaps).filter(isDay));
  const state = new Map<string, string>();
  for (const s of list(a.states).map(obj)) if (isDay(s.day) && typeof s.state === 'string' && !state.has(s.day)) state.set(s.day, s.state);
  const est = new Map<string, number[]>();
  for (const e of list(a.estimated).map(obj)) if (isDay(e.day) && Array.isArray(e.hours)) est.set(e.day, e.hours as number[]);
  const since = isDay(a.since) ? a.since : null;

  const cells: StripCell[] = [];
  const exceptions: { day: string; kind: StripKind; text: string }[] = [];
  const n = { data: 0, estimated: 0, gap: 0, today: 0, none: 0 };
  for (const d of days) {
    const name = longDay(d);
    let kind: StripKind;
    let label: string;
    let exc: string | null = null;
    if (d === today) {
      kind = 'today';
      label = `${name}: today so far, not rolled up yet`;
      exc = `${name}: today so far, not rolled up yet.`;
    } else if (gaps.has(d)) {
      kind = 'gap';
      const why = outageWord(state.get(d) ?? 'pending');
      label = `${name}: no figures, ${why}`;
      exc = `${name}: no figures, ${why}.`;
    } else if (since && d < since) {
      kind = 'none';
      label = `${name}: before counting began`;
      exc = `${name}: before counting began.`;
    } else if (est.has(d)) {
      kind = 'estimated';
      const spans = hourSpans(est.get(d)!);
      label = `${name}: estimated from sampled hours (${spans})`;
      exc = `${name}: estimated from sampled hours (${spans}).`;
    } else {
      kind = 'data';
      label = `${name}: counted`;
    }
    n[kind] += 1;
    cells.push({ day: d, kind, label });
    if (exc) exceptions.push({ day: d, kind, text: exc });
  }
  const parts = [`${n.data} with figures`];
  if (n.estimated) parts.push(`${n.estimated} estimated in part`);
  if (n.gap) parts.push(`${n.gap} without figures`);
  if (n.none) parts.push(`${n.none} before counting began`);
  if (n.today) parts.push('today so far');
  const summary = `${days.length} ${days.length === 1 ? 'day' : 'days'}: ${parts.join(', ')}.`;
  return {
    cells,
    summary,
    exceptions: exceptions.slice(0, EXCEPTIONS_MAX),
    moreExceptions: Math.max(0, exceptions.length - EXCEPTIONS_MAX),
    leftOut: Math.max(0, all.length - days.length),
  };
}
