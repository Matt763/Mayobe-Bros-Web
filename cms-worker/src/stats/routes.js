// Stats routes for the admin app (Task B1). All GET, all JSON, every answer in one envelope:
//   { source, tz: 'Africa/Dar_es_Salaam', range: { from, to }, estimated: [{ day, hours: [h...], rate }], gaps: [day...],
//     states: [{ day, state }], partial, ...the route's own fields }
// - source: the one source of the route's numbers ('counter', 'engage', ...). Routes that carry two sources keep them in
//   separate objects and say which is which in `sourceOf`; numbers of two sources are never added together.
// - Days are Dar es Salaam days. Finished days come from the rollup tables in D1 (migration 0014); today comes live from
//   Analytics Engine (AE) on the overview, posts and post routes only (two AE questions at most per request). The other
//   routes read D1 only, so today is listed in `gaps` with state 'not_rolled' there.
// - A day with no finished rollup is a GAP: listed in `gaps` (and in `states` with why: pending, failed, gave_up, lost,
//   no_points, not_rolled, live_unavailable) and left out of every series, never shown as 0. A day that was rolled but
//   cut short is a data day with state 'trimmed'. Days before the first rolled day with points (`since`) are not gaps:
//   the counter did not exist yet.
// - estimated: the days with hours counted from 1 in N views (st_hour.rate_max > 1), with those hours and the highest N.
//   `views` are exact counts and `viewsEst` estimates from those hours; the two are never added on screen.
// - Visitors over more than one day are `avgDailyVisitors`: the MEAN of the daily visitor figures of the data days
//   (a visitor hash lasts one day, so a multi-day unique count does not exist). A lower estimate (see `visitorsAtLeast`).
// - partial: true when any day in the range had views from readers who accepted the cookie notice (consent mode
//   accept: the counter then saw a different mix of readers that day).
// - No answer carries a visitor or network hash, an IP address or a raw error text: only the sanitized reasons already
//   stored by the cron, masked again (failureText).
// - Lists hold at most LIST_CAP rows; `truncated: true` says there were more.
// - Every request value is checked against a fixed list or pattern before use (400 otherwise); values reach D1 only as
//   bound parameters and AE only through aeSelect's whitelist. Who may read what: scope.js (403 stats_forbidden).
// - Comparisons (B1b): overview, dim and events also carry `complete` (the range's number of days ending YESTERDAY) and
//   `previous` (as many days before that), each with its own estimated, gaps and states, so the app can refuse a
//   comparison honestly. Complete days only: today is never in either (overview gives it apart as `today`). Days before
//   the counter existed are gaps there with state 'not_counted' (a comparison needs both sides). Range 'all' has no
//   previous range: both are null. Every new day series holds null on a gap day, never 0.
// Cost per request: the session check (2 or 3 D1 calls), ONE D1 batch (TWO on the routes with heavy statements: the
// light statements and the rows estimate first, the heavy ones only when the estimate fits), at most 2 AE questions, and
// the site catalog (at most 3 GitHub/site subrequests) on posts, post, realtime (titles) and quality (the share). No
// per-post loops. Statements in all: overview 9, posts 10, post 8, dim 7 (6 for 'all'), events 10 (8 for 'all'),
// search-terms and notfound 6, quality 10. Over the rows-read budget (MAX_ROWS_READ) a route makes one more light batch
// for a smaller range (never a heavy one for the range that is over).
import { json, error } from '../http.js';
import { requireSession } from '../session.js';
import { catalog } from '../catalog.js';
import { aeSelect, aeQuery } from './ae.js';
import { credentials } from './cf.js';
import { eatDay, failureText } from './cron.js';
import { FLAG_SETS, NO_POINTS, DIMS, OTHER_KEY, PAGE_LIMIT, DIM_KEEP, EVENT_LIMIT, TERM_LIMIT, NOTFOUND_KEEP, sectionOf } from './rollup.js';
import { DEFAULT_SHARE, shareOf } from './guard.js';
import { statsScope, assertStats } from './scope.js';
import { cwaConnected, latestDay as cwaLatestDay, vitalStatus, CWA_TZ } from './cwa.js';
import { DIM_TOP } from './cwa-dims.js';
import { gscConnected, latestDay, articleUrls, GSC_TZ, GSC_DELAY_DAYS, ROWS_PER_DAY, addDays as gscAddDays } from './gsc.js';

export const TZ = 'Africa/Dar_es_Salaam';
export const LIST_CAP = 200;
export const RANGES = Object.freeze(['today', 'week', 'month', 'year', 'all']);
export const SORTS = Object.freeze(['best', 'weakest', 'rising', 'falling', 'none']);
export const STAT_DIMS = Object.freeze([...DIMS, 'landing', 'section']);
export const COUNTER_EVENTS = Object.freeze(['pdf_open', 'results_centre', 'results_cand', 'search', 'search_none']);
export const MIN_TREND_VIEWS = 20; // rising / falling: at least this many views in one of the two ranges
export const OLD_POST_DAYS = 30; // weakest / none: published at least this long ago
const RANGE_DAYS = { today: 1, week: 7, month: 30, year: 365 };
const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const POST_PATH_RE = /^\/post\/[A-Za-z0-9._~/-]{1,199}$/;
const MAX_DAYS = 4000; // the most days one answer walks (range 'all' over many years)
const LIVE_LIMIT = 3000;

// ---------------- small helpers ----------------

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const dayStartMs = (day) => Date.parse(`${day}T00:00:00Z`) - 3 * 3600e3;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const round1 = (x) => Math.round(x * 10) / 10;
const mean = (sum, n) => (n > 0 ? round1(sum / n) : null);
const hasFlag = (flags, f) => typeof flags === 'string' && flags !== '' && flags.split(',').includes(f);
const capList = (rows) => ({ rows: rows.slice(0, LIST_CAP), truncated: rows.length > LIST_CAP });

// The query string: only the named parameters, each at most once, each one of its allowed values. 400 otherwise.
function params(request, allowed) {
  const out = {};
  for (const [k, v] of new URL(request.url).searchParams) {
    if (!Object.hasOwn(allowed, k) || Object.hasOwn(out, k)) throw error(400, 'bad_query');
    if (!allowed[k].includes(v)) throw error(400, `bad_${k === 'range' ? 'range' : k === 'sort' ? 'sort' : 'query'}`);
    out[k] = v;
  }
  return out;
}

// Session and role first: a publisher is refused every route but posts/post before anything is read.
async function begin(request, env, route) {
  const { user } = await requireSession(env, request);
  if (user.role !== 'owner' && user.role !== 'admin') assertStats(statsScope(user, null), route === 'post' ? 'posts' : route);
  return user;
}

async function siteCatalog(env) {
  try {
    return await catalog(env);
  } catch (e) {
    if (e instanceof Response) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// The live posts with their address, title, date, category, author (display) and author id (scope).
// Both come from the post's NEWEST published draft (drafts.status 'published', migration 0015): published_author_id is
// the user the author resolved to at publish time (scope.js uses only this), published_author the name written into the
// file (display only). A post never published through the app since 0015 has author and authorId null: shown to owner
// and admin with no author, in no publisher's scope (fails closed). Reading every post file instead would cost one
// file per post per request.
export function statsCatalog(c, authorRows) {
  const owners = new Map(); // slug -> { authorId, author } of the newest published draft (rows come oldest first)
  for (const r of authorRows || []) {
    if (typeof r.slug !== 'string') continue;
    owners.set(r.slug, {
      authorId: Number.isInteger(r.uid) && r.uid > 0 ? r.uid : null,
      author: typeof r.author === 'string' && r.author.trim() ? r.author : null,
    });
  }
  const posts = new Map();
  const byPath = new Map();
  for (const slug of c.postFiles.keys()) {
    const t = c.titles.get(slug);
    const path = typeof t?.u === 'string' && POST_PATH_RE.test(t.u) ? t.u : null;
    const o = owners.get(slug);
    const p = {
      slug,
      title: typeof t?.t === 'string' ? t.t : slug,
      path,
      date: typeof t?.d === 'string' && DAY_RE.test(t.d) ? t.d : null,
      category: typeof t?.c === 'string' ? t.c : null,
      author: o?.author ?? null,
      authorId: o?.authorId ?? null,
    };
    posts.set(slug, p);
    if (path) byPath.set(path, p);
  }
  return { posts, byPath };
}
const AUTHORS_SQL = `SELECT slug, published_author_id AS uid, published_author AS author FROM drafts WHERE status = 'published'
  ORDER BY updated_at, rowid`;

// ---------------- days ----------------

const JOBS_SQL = "SELECT day, status, error FROM st_jobs WHERE job = 'rollup' AND day BETWEEN ? AND ?";
const SINCE_SQL = "SELECT MIN(day) AS since FROM st_jobs WHERE job = 'rollup' AND status = 'done' AND (error IS NULL OR error <> ?)";
const HOURS_SQL = 'SELECT day, hour, rate_max FROM st_hour WHERE day BETWEEN ? AND ? AND rate_max > 1 ORDER BY day, hour';
const CONSENT_SQL = 'SELECT COUNT(*) AS n FROM st_quality_day WHERE day BETWEEN ? AND ? AND consent_accept > 0';
const CONSENT_DAYS_SQL = 'SELECT day FROM st_quality_day WHERE day BETWEEN ? AND ? AND consent_accept > 0';
const ENGAGE_DONE_SQL = "SELECT day FROM st_jobs WHERE job = 'engage' AND status = 'done' AND day BETWEEN ? AND ?";
// Every change of the counter's rate that took effect (a wanted change that was not made has no commit), from two days before
// the first day read: the guard sets the rate again at each new UTC day, so an earlier change cannot reach into the range.
const RATE_SQL = "SELECT at, rate FROM st_rate_log WHERE utc_day >= ? AND (commit_oid IS NOT NULL OR reason LIKE 'noop:%' OR reason LIKE 'drift:%') ORDER BY at, rowid";
const NEVER = '9999-12-31'; // binds a statement that must return nothing (keeps the batch's positions fixed)

// The asked range as days. 'all' starts at `since` (known only after the batch): from null until then.
function rangeOf(key, today) {
  if (key === 'all') return { from: null, to: today, sqlFrom: '0000-01-01' };
  const from = addDays(today, 1 - RANGE_DAYS[key]);
  return { from, to: today, sqlFrom: from };
}

// Which days of [from, to] hold data. live: 'ok' (today read from AE), 'failed', or 'none' (a D1-only route).
// -> { data: [day] (rolled data days, plus today when live is ok), rolled: [day], gaps: [day], states: [{ day, state }] }
function frame({ from, to, today, jobs, since, live }) {
  const byDay = new Map(jobs.map((j) => [j.day, j]));
  const out = { data: [], rolled: [], gaps: [], states: [] };
  let start = since ? (from && from > since ? from : since) : today;
  if (from && start < from) start = from;
  if (daysBetween(start, to) > MAX_DAYS) start = addDays(to, -MAX_DAYS);
  for (let d = start; d <= to; d = addDays(d, 1)) {
    if (d === today) {
      if (live === 'ok') out.data.push(d);
      else {
        out.gaps.push(d);
        out.states.push({ day: d, state: live === 'failed' ? 'live_unavailable' : 'not_rolled' });
      }
      continue;
    }
    const j = byDay.get(d);
    if (j && j.status === 'done' && j.error !== NO_POINTS) {
      out.data.push(d);
      out.rolled.push(d);
      if (typeof j.error === 'string' && j.error.startsWith('trimmed')) out.states.push({ day: d, state: 'trimmed' });
      continue;
    }
    out.gaps.push(d);
    out.states.push({ day: d, state: !j ? 'pending' : j.status === 'done' ? 'no_points' : j.status });
  }
  return out;
}

// The hours of each Dar es Salaam day the counter was switched off (rate 0) -> Map day -> whole hours, 1 at least.
function offHours(rateRows, now) {
  const ms = new Map();
  rateRows.forEach((r, i) => {
    if (r.rate !== 0) return;
    const end = Math.min(rateRows[i + 1]?.at ?? now, now);
    for (let t = r.at; t < end;) {
      const d = eatDay(t);
      const next = Math.min(end, Date.parse(`${addDays(d, 1)}T00:00:00Z`) - 3 * 3600e3);
      ms.set(d, (ms.get(d) || 0) + next - t);
      t = next;
    }
  });
  return new Map([...ms].map(([d, v]) => [d, Math.max(1, Math.round(v / 3600e3))]));
}
// Marks the days that have figures but were counted only in part: their counts are too low, and the screens say so.
function markOff(f, off) {
  for (const d of f.data) if (off.has(d)) f.states.push({ day: d, state: 'counter_off', hours: off.get(d) });
  f.states.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

// st_hour rows (rate_max > 1) of the data days, plus today's live sampled hours -> [{ day, hours, rate }].
function estimatedOf(hourRows, dataDays, liveHours, today) {
  const keep = new Set(dataDays);
  const by = new Map();
  for (const r of hourRows) {
    if (!keep.has(r.day)) continue;
    const e = by.get(r.day) || { day: r.day, hours: [], rate: 1 };
    e.hours.push(r.hour);
    e.rate = Math.max(e.rate, r.rate_max);
    by.set(r.day, e);
  }
  if (liveHours && liveHours.size) {
    const e = { day: today, hours: [...liveHours.keys()].sort((a, b) => a - b), rate: Math.max(...liveHours.values()) };
    by.set(today, e);
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

// ---------------- comparison windows (B1b) ----------------

// The two windows a comparison uses, or null for 'all'. Complete days only: both end before today.
function compareWindows(key, today) {
  if (!Object.hasOwn(RANGE_DAYS, key)) return null;
  const len = RANGE_DAYS[key];
  return {
    complete: { from: addDays(today, -len), to: addDays(today, -1) },
    previous: { from: addDays(today, -2 * len), to: addDays(today, -len - 1) },
  };
}

// Which days of a window of complete days hold data. Like frame(), except that days before `since` are gaps with state
// 'not_counted' (the counter did not exist: nothing to compare with). -> { days, data, gaps, states }
function windowFrame(w, jobsByDay, since) {
  const out = { days: [], data: [], gaps: [], states: [] };
  for (let d = w.from; d <= w.to && out.days.length <= MAX_DAYS; d = addDays(d, 1)) {
    out.days.push(d);
    if (!since || d < since) {
      out.gaps.push(d);
      out.states.push({ day: d, state: 'not_counted' });
      continue;
    }
    const j = jobsByDay.get(d);
    if (j && j.status === 'done' && j.error !== NO_POINTS) {
      out.data.push(d);
      if (typeof j.error === 'string' && j.error.startsWith('trimmed')) out.states.push({ day: d, state: 'trimmed' });
      continue;
    }
    out.gaps.push(d);
    out.states.push({ day: d, state: !j ? 'pending' : j.status === 'done' ? 'no_points' : j.status });
  }
  return out;
}

// The days of a window (UTC days for engage) the engage job has not finished.
const engageGapsOf = (wf, engDone) => wf.days.filter((d) => !engDone.has(d));

// Engage rows (kind, n) -> the five engage totals.
function engageTotals(rows, field = 'n') {
  const out = { reads: 0, comments: 0, reactions: 0, signups: 0, unsubscribes: 0 };
  for (const x of rows) {
    const n = num(x[field]);
    if (x.kind === 'read') out.reads += n;
    else if (x.kind === 'comment') out.comments += n;
    else if (x.kind === 'standing:signup') out.signups += n;
    else if (x.kind === 'standing:unsubscribe') out.unsubscribes += n;
    else if (typeof x.kind === 'string' && x.kind.startsWith('standing:reaction:')) out.reactions += n;
  }
  return out;
}
const nullAll = (o) => Object.fromEntries(Object.keys(o).map((k) => [k, null]));

// The time of day (Dar es Salaam, HH:MM) the live figures run to.
const eatClock = (now) => new Date(now + 3 * 3600e3).toISOString().slice(11, 16);

// The two comparison windows of a route: { range, estimated, gaps, states, partial } each, or null for 'all'.
function windowsOf(cw, jobRows, sinceDay, hourRows, consentDays, today) {
  if (!cw) return { complete: null, previous: null, frames: null };
  const byDay = new Map(jobRows.map((j) => [j.day, j]));
  const frames = {};
  const one = (name) => {
    const wf = windowFrame(cw[name], byDay, sinceDay);
    frames[name] = wf;
    return { range: cw[name], estimated: estimatedOf(hourRows, wf.data, null, today), gaps: wf.gaps, states: wf.states, partial: wf.days.some((d) => consentDays.has(d)) };
  };
  return { complete: one('complete'), previous: one('previous'), frames };
}

// ---------------- rows-read budget (B1b fix round 1) ----------------
// The Workers Free plan allows 5,000,000 D1 rows read a day for the whole account. The rollup cron, the guard, sign-in
// and publishing need a few thousand a day; the stats screens get the rest. MAX_ROWS_READ is the most one stats request
// may read by the estimate below: 150,000 is 3% of the day, so even if every request hit the ceiling the team could
// open about 30 of them a day and the site's other work would keep more than 10% of the allowance. Real requests stay
// far below it (the estimate is an upper bound).
// The estimate: for every day of every statement's range, min(rows the cron wrote that day, the most rows that
// statement can read for one day). Rows written per day come from st_jobs.rows (rollup: every row of the day's
// rollup; engage: every engage row of the day). A day with no job row has no rows. It counts ROWS of the day tables,
// not index entries: D1's own rows_read also counts the index entries a statement visits, so the estimate is a guide
// for the budget, not the exact figure D1 bills (not verified on a live D1).
// TWO STEPS (rows guard fix, 2026-12-14). SQLite scans every row of the range even when a constant WHERE term is
// false (the term is compared on each row inside the loop; measured: 1,000,000 rows, term false, still scanned), so
// the old term inside the heavy statements saved nothing. Now guardedBatch() first reads only st_jobs and the small
// per-day tables, works the estimate out in JS, and prepares and runs the heavy statements (marked with heavy()) in a
// second batch ONLY when it fits. Over the budget no heavy statement is ever sent to D1; the route then answers the
// largest smaller range that fits, named in `clamped`, or 503 rows_budget when none fits. Never different data
// without saying so.
export const MAX_ROWS_READ = 150_000;
const PAGE_CAP = PAGE_LIMIT; // st_page_day rows of one day (the kept paths plus the per-section remainders)
const DIM_CAP = DIM_KEEP + 1; // st_dim_day rows of one dimension and day (kept keys plus '(other)')
const EVENT_CAP = EVENT_LIMIT + TERM_LIMIT + NOTFOUND_KEEP + 3; // st_event_day rows of one day, every kind
const ENGAGE_CAP = 20_000; // rollup.js ENGAGE_ROWS_MAX: st_engage_day rows of one day
const SMALL = [24, 1, 1, 3]; // st_hour, visitors, consent and st_jobs rows of one day (read unguarded: few per day)
const ROWS_SQL = "SELECT job, day, rows FROM st_jobs WHERE job IN ('rollup', 'engage') AND day BETWEEN ? AND ?";
const CLAMP_ORDER = Object.freeze(['all', 'year', 'month', 'week', 'today']);

// A route's plan: one entry per statement and source, { job, from, cap }, plus the small tables from `lo`.
const planEntry = (job, from, cap) => ({ job, from, cap });
const smallPlan = (lo) => SMALL.map((cap) => planEntry('rollup', lo, cap));

// The lowest day any statement of the plan starts from (the days of st_jobs the estimate reads).
const planLo = (plan, today) => plan.reduce((m, x) => (x.from < m ? x.from : m), today);

// The same estimate in JS, over the ROWS_SQL rows.
function estimateRows(plan, rows) {
  let n = 0;
  for (const r of rows) {
    for (const x of plan) if (x.job === r.job && r.day >= x.from) n += Math.min(num(r.rows), x.cap);
  }
  return n;
}

// A heavy statement: one that reads the big day tables. guardedBatch() sends it only when the estimate fits.
const HEAVY = Symbol('heavy statement');
// Not even prepared until step 2: the statement is a thunk.
export const heavy = (env, sql, binds) => ({ [HEAVY]: () => env.DB.prepare(sql).bind(...binds) });

// Step 1: every light statement (st_jobs, the small tables, catalog helpers) and the rows statement in one batch.
// Step 2, only when estimateRows(plan, rows) fits MAX_ROWS_READ: every heavy statement in a second batch. Returns
// { over, rows, res } with res in the order of `stmts`; when over, the heavy entries are undefined and were never sent.
export async function guardedBatch(env, plan, stmts, rowsStmt) {
  const light = stmts.filter((x) => !x[HEAVY]);
  const first = await env.DB.batch([...light, rowsStmt]);
  const rows = first[light.length].results;
  const over = estimateRows(plan, rows) > MAX_ROWS_READ;
  const heavies = stmts.filter((x) => x[HEAVY]);
  const second = over || !heavies.length ? [] : await env.DB.batch(heavies.map((x) => x[HEAVY]()));
  let l = 0;
  let h = 0;
  return { over, rows, res: stmts.map((x) => (x[HEAVY] ? second[h++] : first[l++])) };
}

// Runs a route for the asked range; over the budget, for the largest smaller range that fits (one more batch), else
// 503. run(key, clamped) -> { over: true, rows, planOf } | { res }.
export async function withRowsBudget(asked, allowed, run) {
  const first = await run(asked, null);
  if (!first.over) return first.res;
  for (const k of CLAMP_ORDER.slice(CLAMP_ORDER.indexOf(asked) + 1)) {
    if (!allowed.includes(k) || estimateRows(first.planOf(k), first.rows) > MAX_ROWS_READ) continue;
    const second = await run(k, { reason: 'rows_budget', asked });
    if (!second.over) return second.res;
    break;
  }
  throw error(503, 'rows_budget');
}
const clampedOf = (clamp, range) => (clamp ? { from: range.from, to: range.to, reason: clamp.reason, asked: clamp.asked } : null);

// Sums over the complete window (cv, ce) and the previous window (pv, pe) in one statement. Binds: complete from/to
// twice, then previous from/to twice.
const CMP_COLS = `SUM(CASE WHEN day BETWEEN ? AND ? THEN views ELSE 0 END) AS cv, SUM(CASE WHEN day BETWEEN ? AND ? THEN views_est ELSE 0 END) AS ce,
  SUM(CASE WHEN day BETWEEN ? AND ? THEN views ELSE 0 END) AS pv, SUM(CASE WHEN day BETWEEN ? AND ? THEN views_est ELSE 0 END) AS pe`;
const cmpBinds = (cw) => [cw.complete.from, cw.complete.to, cw.complete.from, cw.complete.to, cw.previous.from, cw.previous.to, cw.previous.from, cw.previous.to];

function envelope(source, range, f, estimated, partial, extra) {
  return { source, tz: TZ, range, estimated, gaps: f.gaps, states: f.states, partial, ...extra };
}

// ---------------- live (today, AE) ----------------

const liveWindow = (today, now) => ({ since: dayStartMs(today) - 3600e3, until: Math.floor(now) + 60e3 });

// The live answers are shared: AE is limited to 10,000 read questions a day for everything, and several screens (and several
// people) ask the same thing. Per server instance, whoever asks: the reader count (and the whole real-time answer) at most once in
// LIVE_CACHE_MS (4 s, for a screen that asks every 5 s), the views of the last 30 minutes once in LIVE_VIEWS_MS (9 s), and once in
// LIVE_SLOW_MS (60 s) the questions that change slowly (today so far, the 30-minute visitors): about 23 questions a minute, whichever
// route needs it (overview, posts, the dim routes and the real-time screen share today's questions). The promise is kept, so
// two requests at the same moment share one question; a failed question is never kept, and neither is an answer the caller
// says is not worth keeping. env.LIVE_CACHE_MS may only shorten them (tests set 0).
export const LIVE_CACHE_MS = 4_000;
export const LIVE_VIEWS_MS = 9_000;
export const LIVE_SLOW_MS = 60_000;
const liveCache = new Map();
export function resetLiveCache() {
  liveCache.clear();
}
const liveTtl = (env, base) => {
  const t = env?.LIVE_CACHE_MS;
  return typeof t === 'number' && t >= 0 && t < base ? t : base;
};
function shared(env, key, fn, { keep = () => true, slow = false, ms = slow ? LIVE_SLOW_MS : LIVE_CACHE_MS } = {}) {
  const ttl = liveTtl(env, ms);
  if (ttl <= 0) return fn();
  const t = Date.now();
  const hit = liveCache.get(key);
  if (hit && t - hit.at < ttl) return hit.p;
  const p = fn();
  liveCache.set(key, { at: t, p });
  p.then((v) => { if (!keep(v) && liveCache.get(key)?.p === p) liveCache.delete(key); }, () => { if (liveCache.get(key)?.p === p) liveCache.delete(key); });
  if (liveCache.size > 64) for (const [k, v] of liveCache) if (t - v.at >= LIVE_SLOW_MS) liveCache.delete(k);
  return p;
}

// Today's views of the whole site (or of one post path) by hour, rate and flags: views, views_est, the sampled hours
// and whether any came from consent-accept readers. Throws on any AE problem (the caller turns it into a gap).
const liveHours = (env, today, now, path) => shared(env, `hours|${today}|${path || ''}`, () => liveHoursNow(env, today, now, path), { slow: true });
async function liveHoursNow(env, today, now, path) {
  const where = [{ col: 'kind', value: 'v' }, { col: 'day', value: today }, { col: 'flags', op: 'IN', value: FLAG_SETS.page }];
  if (path) where.push({ col: 'path', value: path });
  const rows = await aeQuery(env, aeSelect(env, {
    select: [{ col: 'hour' }, { col: 'rate' }, { col: 'flags' }, { agg: 'n', as: 'n' }, { agg: 'weighted', as: 'w' }],
    where, ...liveWindow(today, now), groupBy: true, limit: LIVE_LIMIT,
  }));
  const out = { views: 0, viewsEst: 0, hours: new Map(), partial: false, byHour: new Map() };
  for (const r of rows) {
    const rate = num(r.rate) || 1;
    if (rate === 1) out.views += num(r.n);
    else {
      out.viewsEst += num(r.w);
      const h = Math.round(num(r.hour));
      out.hours.set(h, Math.max(out.hours.get(h) || 1, rate));
    }
    if (hasFlag(r.flags, 'ca')) out.partial = true;
  }
  return out;
}

// Today's distinct visitors (exact views with a visitor hash) of the site or of one path. Only the count leaves AE.
const liveVisitors = (env, today, now, path) => shared(env, `visitors|${today}|${path || ''}`, () => liveVisitorsNow(env, today, now, path), { slow: true });
async function liveVisitorsNow(env, today, now, path) {
  const where = [{ col: 'kind', value: 'v' }, { col: 'day', value: today }, { col: 'flags', op: 'IN', value: FLAG_SETS.named }, { col: 'rate', value: 1 }];
  if (path) where.push({ col: 'path', value: path });
  const rows = await aeQuery(env, aeSelect(env, { select: [{ agg: 'distinct', col: 'visitor', as: 'dv' }], where, ...liveWindow(today, now) }));
  return num(rows?.[0]?.dv);
}

// Today's views per path (exact and estimated). Throws on any AE problem.
const livePaths = (env, today, now) => shared(env, `paths|${today}`, () => livePathsNow(env, today, now), { slow: true });
async function livePathsNow(env, today, now) {
  const rows = await aeQuery(env, aeSelect(env, {
    select: [{ col: 'path' }, { col: 'rate' }, { agg: 'n', as: 'n' }, { agg: 'weighted', as: 'w' }],
    where: [{ col: 'kind', value: 'v' }, { col: 'day', value: today }, { col: 'flags', op: 'IN', value: FLAG_SETS.page }],
    ...liveWindow(today, now), groupBy: true, orderBy: [{ by: 'w', dir: 'DESC' }], limit: LIVE_LIMIT,
  }));
  const out = new Map();
  for (const r of rows) {
    if (typeof r.path !== 'string') continue;
    const o = out.get(r.path) || { v: 0, e: 0 };
    if ((num(r.rate) || 1) === 1) o.v += num(r.n); else o.e += num(r.w);
    out.set(r.path, o);
  }
  return out;
}

// Today's views of one dimension (the dim routes' keys): Map key -> { v: exact views, e: estimated }. Every counted page view,
// with or without a visitor hash (the rollup adds its anonymous views to every dimension too). 'section' is worked out from
// the paths, 'landing' is the landing page of readers with a hash. Throws on any AE problem.
const liveDim = (env, dim, today, now) => shared(env, `dim|${dim}|${today}`, () => liveDimNow(env, dim, today, now), { slow: true });
async function liveDimNow(env, dim, today, now) {
  const out = new Map();
  const put = (key, rate, n, w) => {
    const o = out.get(key) || { v: 0, e: 0 };
    if (rate === 1) o.v += num(n); else o.e += num(w);
    out.set(key, o);
  };
  if (dim === 'section') {
    for (const [path, o] of await livePaths(env, today, now)) {
      const k = sectionOf(path);
      const a = out.get(k) || { v: 0, e: 0 };
      a.v += o.v; a.e += o.e;
      out.set(k, a);
    }
    return out;
  }
  const col = dim === 'landing' ? 'path' : dim;
  const rows = await aeQuery(env, aeSelect(env, {
    select: [{ col, as: 'k' }, { col: 'rate' }, { agg: 'n', as: 'n' }, { agg: 'weighted', as: 'w' }],
    where: [{ col: 'kind', value: 'v' }, { col: 'day', value: today }, { col: 'flags', op: 'IN', value: dim === 'landing' ? FLAG_SETS.landNamed : FLAG_SETS.page }],
    ...liveWindow(today, now), groupBy: true, orderBy: [{ by: 'w', dir: 'DESC' }], limit: LIVE_LIMIT,
  }));
  for (const r of rows) if (typeof r.k === 'string') put(r.k, num(r.rate) || 1, r.n, r.w);
  return out;
}

// Runs the live part; any failure (AE down, not configured, a refused value) -> null. The error text never leaves.
async function tryLive(fn) {
  try {
    return await fn();
  } catch {
    return null;
  }
}

// ---------------- GET /v1/stats/overview ----------------

// The statements of one overview answer and where each starts (the rows-read plan).
function overviewPlan(key, today) {
  const r = rangeOf(key, today);
  const cw = compareWindows(key, today);
  const lo = cw ? cw.previous.from : r.sqlFrom; // the range and both comparison windows, read by the same statements
  const plan = [planEntry('rollup', lo, PAGE_CAP), ...smallPlan(lo), ...(cw ? [planEntry('engage', cw.previous.from, ENGAGE_CAP)] : [])];
  return { r, cw, lo, plan };
}

export async function overviewRoute(request, _m, env) {
  await begin(request, env, 'overview');
  const p = params(request, { range: RANGES });
  const now = Date.now();
  const today = eatDay(now);
  return withRowsBudget(p.range || 'week', RANGES, (key, clamp) => overviewAnswer(env, key, clamp, now, today));
}

async function overviewAnswer(env, key, clamp, now, today) {
  const { r, cw, lo, plan } = overviewPlan(key, today);
  const { over, rows, res: [jobs, since, pages, visitors, hours, consent, engReads, engJobs, rates] } = await guardedBatch(env, plan, [
    env.DB.prepare(JOBS_SQL).bind(lo, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    heavy(env, 'SELECT day, SUM(views) AS v, SUM(views_est) AS e FROM st_page_day WHERE day BETWEEN ? AND ? GROUP BY day', [lo, today]),
    env.DB.prepare("SELECT day, key, n FROM st_event_day WHERE kind = 'site' AND key IN ('visitors', 'people') AND day BETWEEN ? AND ?").bind(lo, today),
    env.DB.prepare(HOURS_SQL).bind(lo, today),
    env.DB.prepare(CONSENT_DAYS_SQL).bind(lo, today),
    heavy(env, "SELECT day, SUM(n) AS n FROM st_engage_day WHERE kind = 'read' AND day BETWEEN ? AND ? GROUP BY day",
      [cw ? cw.previous.from : NEVER, cw ? cw.complete.to : NEVER]),
    env.DB.prepare(ENGAGE_DONE_SQL).bind(cw ? cw.previous.from : NEVER, cw ? cw.complete.to : NEVER),
    env.DB.prepare(RATE_SQL).bind(lo > '2000' ? addDays(lo, -2) : lo),
  ], env.DB.prepare(ROWS_SQL).bind(planLo(plan, today), today));
  if (over) return { over, rows, planOf: (k) => overviewPlan(k, today).plan };
  const off = offHours(rates.results, now);
  const sinceDay = since.results[0]?.since ?? null;
  const consentDays = new Set(consent.results.map((x) => x.day));
  const live = await tryLive(async () => ({ ...(await liveHours(env, today, now)), visitors: await liveVisitors(env, today, now) }));
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: live ? 'ok' : 'failed' });
  markOff(f, off);
  const pv = new Map(pages.results.map((x) => [x.day, x]));
  const vis = new Map(visitors.results.filter((x) => x.key === 'visitors').map((x) => [x.day, num(x.n)]));
  // real readers per finished day (today is on Real time); a day before the signal existed is null, never 0
  const ppl = new Map(visitors.results.filter((x) => x.key === 'people').map((x) => [x.day, num(x.n)]));
  const peopleSeries = [...f.data, ...f.gaps].filter((d) => d !== today).sort().map((d) => ({ day: d, people: ppl.get(d) ?? null }));
  const peopleDays = peopleSeries.filter((x) => x.people !== null);
  const series = [];
  let views = 0, viewsEst = 0, visSum = 0;
  for (const d of f.data) {
    const o = d === today ? { v: live.views, e: live.viewsEst } : pv.get(d) || { v: 0, e: 0 };
    series.push({ day: d, views: num(o.v), viewsEst: num(o.e) });
    views += num(o.v);
    viewsEst += num(o.e);
    visSum += d === today ? live.visitors : vis.get(d) || 0;
  }
  const estimated = estimatedOf(hours.results, f.data, live?.hours, today);
  const rangeFrom = r.from ?? sinceDay ?? today;
  const partial = [...consentDays].some((d) => d >= r.sqlFrom && d <= today) || Boolean(live?.partial);
  // visitors per day of the range: every day of the frame, null on a gap, atLeast on a day with sampled hours
  const estDays = new Set(estimated.map((e) => e.day));
  const dataDays = new Set(f.data);
  const visitorsSeries = [...f.data, ...f.gaps].sort().map((d) => ({
    day: d,
    dailyVisitors: !dataDays.has(d) ? null : d === today ? live.visitors : vis.get(d) || 0,
    atLeast: dataDays.has(d) && estDays.has(d),
  }));
  // the comparison windows, from the same rows
  const w = windowsOf(cw, jobs.results, sinceDay, hours.results, consentDays, today);
  for (const name of cw ? ['complete', 'previous'] : []) markOff(w.frames[name], off);
  const engDone = new Set(engJobs.results.map((x) => x.day));
  const readsByDay = new Map(engReads.results.map((x) => [x.day, num(x.n)]));
  const win = (name) => {
    const wf = w.frames[name];
    const keep = new Set(wf.data);
    const wEst = new Set(w[name].estimated.map((e) => e.day));
    const wSeries = [];
    const wVisitors = [];
    let v = 0, e = 0, vs = 0;
    for (const d of wf.days) {
      if (!keep.has(d)) {
        wSeries.push({ day: d, views: null, viewsEst: null });
        wVisitors.push({ day: d, dailyVisitors: null, atLeast: false });
        continue;
      }
      const o = pv.get(d) || { v: 0, e: 0 };
      wSeries.push({ day: d, views: num(o.v), viewsEst: num(o.e) });
      wVisitors.push({ day: d, dailyVisitors: vis.get(d) || 0, atLeast: wEst.has(d) });
      v += num(o.v);
      e += num(o.e);
      vs += vis.get(d) || 0;
    }
    const any = wf.data.length > 0;
    const engGaps = engageGapsOf(wf, engDone);
    return {
      ...w[name],
      views: any ? v : null,
      viewsEst: any ? e : null,
      visitorsAvg: mean(vs, wf.data.length),
      // engaged reads: their own source and their own (UTC) days, never added to views
      engaged: {
        source: 'engage', readsDay: 'utc',
        reads: engGaps.length === wf.days.length ? null : wf.days.reduce((s, d) => s + (engDone.has(d) ? readsByDay.get(d) || 0 : 0), 0),
        gaps: engGaps,
      },
      series: wSeries,
      visitorsSeries: wVisitors,
    };
  };
  const range = { from: rangeFrom, to: today };
  return { res: json(envelope('counter', range, f, estimated, partial, {
    since: sinceDay,
    clamped: clampedOf(clamp, range),
    cards: { views, viewsEst, avgDailyVisitors: mean(visSum, f.data.length), visitorsAtLeast: estimated.length > 0 },
    series,
    visitorsSeries,
    people: peopleDays.length
      ? { since: peopleDays[0].day, days: peopleDays.length, avg: mean(peopleDays.reduce((a, x) => a + x.people, 0), peopleDays.length), series: peopleSeries }
      : null,
    complete: cw ? win('complete') : null,
    previous: cw ? win('previous') : null,
    // today so far: never part of a comparison; null when the live figures could not be read
    today: live ? { views: live.views, viewsEst: live.viewsEst, until: eatClock(now) } : null,
  })) };
}

// ---------------- GET /v1/stats/realtime ----------------

export const ARRIVALS_MAX = 15;
const DEVICE_WORDS = new Set(['phone', 'tablet', 'laptop', 'wide', 'unknown']);
const TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const secondTime = (t) => (typeof t === 'string' && TS_RE.test(t) ? Date.parse(`${t.replace(' ', 'T')}Z`) : NaN);

export async function realtimeRoute(request, _m, env) {
  await begin(request, env, 'realtime');
  params(request, {});
  // one answer for everybody for a few seconds (see `shared`); an answer that says "unavailable" is never kept
  return json(await shared(env, 'realtime', () => realtimeBody(env), { keep: (b) => b.available === true }));
}

// The last 30 minutes and today so far, from AE, in 7 questions at most (each is kept for its own time):
//   1 every counted view of the window, grouped by its second, page, rate, flags, channel, referrer host, country, screen and
//     browser: the per-minute series, the pages, sources, channels, countries, devices, browsers, the consent-accept flag
//     and the latest arrivals are all worked out from this ONE answer (a group is one view or a few identical ones)    shared 9 s
//   2 the 30-minute visitors (distinct hashes of exact views)                     shared 60 s
//   3, 4 today's views by hour and today's distinct visitors (liveHours, liveVisitors; shared with overview and posts) 60 s
//   5, 6 people (distinct visitors with the person signal) in the last 5 (shared 4 s) and 30 minutes (60 s)
//   7 automated requests set aside in the last 30 minutes (sampled and weighted)               shared 60 s
// 1 is the core: if it fails, or any row is in a shape this code does not read, the whole answer is "unavailable" (never
// zeros). 2 to 4 fail alone: their part is null and named in sectionsUnavailable. No identifier of a reader is ever read
// (the distinct counts are COUNTs); an arrival row holds time, page, country, channel and device class only.
async function realtimeBody(env) {
  const now = Date.now();
  const today = eatDay(now);
  const since = Math.floor(now / 60e3) * 60e3 - 29 * 60e3; // the last 30 whole minutes, this one included
  const until = since + 30 * 60e3; // the end of the current minute: every point asked for falls in one of the 30
  const range = { from: eatDay(since), to: today };
  const base = { source: 'counter', tz: TZ, range, estimated: [], asOf: new Date(now).toISOString() };
  // Not available: AE down or not configured, or an answer whose shape is not the one this code reads (not checked
  // against live AE yet). Never silent zeros: the screen says the real-time figures are unavailable and why.
  // what the counter is doing: 1 every view, 2 or 4 one view in that many, 0 off (the last rate the guard committed)
  let rate = null;
  try {
    const row = await env.DB.prepare('SELECT rate FROM st_rate_log WHERE commit_oid IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1').first();
    rate = row ? num(row.rate) : null;
  } catch (e) { console.error('stats rate read failed', e && e.message ? e.message : e); }
  const unavailable = (reason) => ({
    counting: { rate }, ...base, gaps: [today], states: [{ day: today, state: 'live_unavailable' }], partial: false,
    available: false, realtime: { unavailable: true, reason }, minutes: [], pages: [], channels: [], countries: [], truncated: false,
  });
  const where = [{ col: 'kind', value: 'v' }, { col: 'flags', op: 'IN', value: FLAG_SETS.page }];
  // a person signal from a visitor (js/stats.js): counted by distinct visitor, over 5 and 30 minutes
  const peopleSince = (from) => aeQuery(env, aeSelect(env, {
    select: [{ agg: 'distinct', col: 'visitor', as: 'dv' }],
    where: [{ col: 'kind', value: 'e' }, { col: 'event', value: 'alive' }, { col: 'visitor', op: '!=', value: '' }], since: from, until,
  }));
  const [a, d, th, tv, p5, p30, au] = await Promise.allSettled([
    // kept per window: when the minute turns, rows kept from the window before could lie outside this one
    shared(env, `rt-views|${since}`, () => aeQuery(env, aeSelect(env, {
      select: [
        { timestamp: true, as: 't' }, { col: 'path' }, { col: 'rate' }, { col: 'flags' }, { col: 'channel' }, { col: 'ref' },
        { col: 'country' }, { col: 'screen' }, { col: 'browser' }, { agg: 'n', as: 'n' }, { agg: 'weighted', as: 'w' },
      ],
      where, since, until, groupBy: true, orderBy: [{ by: 't', dir: 'DESC' }], limit: LIVE_LIMIT,
    })), { ms: LIVE_VIEWS_MS }),
    shared(env, 'rt-visitors', () => aeQuery(env, aeSelect(env, {
      select: [{ agg: 'distinct', col: 'visitor', as: 'dv' }],
      where: [{ col: 'kind', value: 'v' }, { col: 'flags', op: 'IN', value: FLAG_SETS.named }, { col: 'rate', value: 1 }], since, until,
    })), { slow: true }),
    liveHours(env, today, now),
    liveVisitors(env, today, now),
    shared(env, 'rt-people5', () => peopleSince(Math.floor(now / 60e3) * 60e3 - 4 * 60e3)),
    shared(env, 'rt-people30', () => peopleSince(since), { slow: true }),
    shared(env, 'rt-automated', () => aeQuery(env, aeSelect(env, {
      select: [{ agg: 'weighted', as: 'w' }], where: [{ col: 'kind', value: 'x' }, { col: 'event', value: 'bot_ua' }], since, until,
    })), { slow: true }),
  ]);
  if (a.status !== 'fulfilled') return unavailable('ae_unavailable');

  // the minutes of the window, zero-filled; every row's second must lie inside it
  const minutes = new Map();
  for (let t = since; t < until; t += 60e3) minutes.set(t, { at: new Date(t).toISOString(), views: 0, viewsEst: 0 });
  const rows = [];
  for (const r of a.value) {
    const at = secondTime(r.t);
    if (!Number.isFinite(at) || at < since || at >= until || typeof r.path !== 'string') return unavailable('unexpected_ae_format');
    rows.push({ ...r, at });
  }
  let partial = false;
  const last = { views: 0, viewsEst: 0 };
  for (const r of rows) {
    const exact = (num(r.rate) || 1) === 1 ? num(r.n) : 0;
    const est = exact ? 0 : num(r.w);
    const mo = minutes.get(Math.floor(r.at / 60e3) * 60e3);
    mo.views += exact; mo.viewsEst += est;
    last.views += exact; last.viewsEst += est;
    if (hasFlag(r.flags, 'ca')) partial = true;
  }

  let titles = null;
  try {
    titles = statsCatalog(await catalog(env), []).byPath;
  } catch { /* titles are a nicety: the lists still answer */ }
  const titleOf = (path) => titles?.get(path)?.title ?? null;

  // Sums the rows per key (exact and estimated apart, never added), most viewed first, capped.
  const str = (v) => (typeof v === 'string' ? v : '');
  const device = (r) => (DEVICE_WORDS.has(r.screen) ? r.screen : 'unknown');
  const tally = (keyOf) => {
    const map = new Map();
    for (const r of rows) {
      const k = keyOf(r);
      const o = map.get(k.id) || { ...k.row, views: 0, viewsEst: 0 };
      if ((num(r.rate) || 1) === 1) o.views += num(r.n); else o.viewsEst += num(r.w);
      map.set(k.id, o);
    }
    return capList([...map.entries()].sort((x, y) => (y[1].views + y[1].viewsEst) - (x[1].views + x[1].viewsEst) || (x[0] < y[0] ? -1 : 1)).map((x) => x[1]));
  };
  const pages = tally((r) => ({ id: r.path, row: { path: r.path, title: titleOf(r.path) } }));
  const channels = tally((r) => ({ id: str(r.channel), row: { channel: str(r.channel) } }));
  const sources = tally((r) => ({ id: `${str(r.channel)}\n${str(r.ref)}`, row: { channel: str(r.channel), host: str(r.ref) } }));
  const countries = tally((r) => ({ id: str(r.country), row: { country: str(r.country) } }));
  const devices = tally((r) => ({ id: device(r), row: { device: device(r) } }));
  const browsers = tally((r) => ({ id: str(r.browser), row: { browser: str(r.browser) } }));

  // the latest arrivals: newest first, a group of several identical views counts as that many (at most ARRIVALS_MAX)
  const arrivals = [];
  for (const r of rows.slice().sort((x, y) => y.at - x.at)) {
    for (let i = 0, n = Math.max(1, Math.min(ARRIVALS_MAX, num(r.n))); i < n && arrivals.length < ARRIVALS_MAX; i++) {
      arrivals.push({ t: new Date(r.at).toISOString(), path: r.path, title: titleOf(r.path), country: str(r.country), channel: str(r.channel), device: device(r) });
    }
    if (arrivals.length >= ARRIVALS_MAX) break;
  }

  const sectionsUnavailable = [];
  // the 30-minute visitors: a count only (a lower figure: readers with an exact view and a hash)
  const visitors30 = d.status === 'fulfilled' && Number.isFinite(d.value?.[0]?.dv) ? num(d.value[0].dv) : null;
  if (visitors30 === null) sectionsUnavailable.push('visitors');
  // today so far (the Dar es Salaam day): the same questions as the overview, shared with it
  let todayOut = null;
  if (th.status === 'fulfilled') {
    todayOut = {
      day: today, since: new Date(dayStartMs(today)).toISOString(), until: eatClock(now),
      views: th.value.views, viewsEst: th.value.viewsEst, visitors: tv.status === 'fulfilled' ? tv.value : null,
    };
    if (th.value.partial) partial = true;
  }
  if (todayOut === null) sectionsUnavailable.push('today');
  else if (todayOut.visitors === null && !sectionsUnavailable.includes('visitors')) sectionsUnavailable.push('visitors');

  const count = (s, key) => (s.status === 'fulfilled' ? num(s.value?.[0]?.[key]) : null);
  const people5 = count(p5, 'dv');
  const people30 = count(p30, 'dv');
  const automated30 = count(au, 'w');
  if (people5 === null || people30 === null) sectionsUnavailable.push('people');
  if (automated30 === null) sectionsUnavailable.push('automated');

  return {
    ...base, gaps: [], states: [], partial, available: true, realtime: { unavailable: false },
    counting: { rate },
    now: { minutes: 5, people: people5 },
    automated30,
    window: { from: new Date(since).toISOString(), to: new Date(until).toISOString(), minutes: 30 },
    last30: { views: last.views, viewsEst: last.viewsEst, visitors: visitors30, people: people30 },
    today: todayOut,
    minutes: [...minutes.values()],
    pages: pages.rows,
    sources: sources.rows,
    channels: channels.rows,
    countries: countries.rows,
    devices: devices.rows,
    browsers: browsers.rows,
    arrivals,
    sectionsUnavailable,
    truncated: [pages, sources, channels, countries, devices, browsers].some((x) => x.truncated) || a.value.length >= LIVE_LIMIT,
  };
}

// ---------------- GET /v1/stats/posts ----------------

const PAGE_SUMS_SQL = `SELECT path, SUM(views) AS v, SUM(views_est) AS e, SUM(visitors) AS vis FROM st_page_day
  WHERE day BETWEEN ? AND ? AND path LIKE '/post/%' GROUP BY path`;
// Rising / falling: per post path, the sums over the complete window (cv, ce) and the previous window (pv, pe).
const PAGE_CMP_SQL = `SELECT path, %C% FROM st_page_day WHERE day BETWEEN ? AND ? AND path LIKE '/post/%' GROUP BY path`;
const SPARK_DAYS = 30;
// One row per post path: 'day:views:views_est,...' over the spark window (parsed only for the rows returned). Never
// LIMITed: a cut row would show 0 where it had views.
const SPARK_SQL = `SELECT path, group_concat(day || ':' || views || ':' || views_est) AS d FROM st_page_day
  WHERE day BETWEEN ? AND ? AND path LIKE '/post/%' GROUP BY path`;
const POST_ENGAGE_SQL = `SELECT slug, kind, SUM(n) AS n FROM st_engage_day WHERE day BETWEEN ? AND ? AND slug <> ''
  AND kind IN ('read', 'comment') GROUP BY slug, kind`;
export const TREND_EXACT_MIN = 50; // a comparison with a gap or estimate is ranked only when both sides are this large

function postsPlan(key, sort, today) {
  const r = rangeOf(key, today);
  const trend = sort === 'rising' || sort === 'falling';
  // rising / falling compare complete days only (both windows end yesterday); range 'today' has no complete range
  const cw = trend && key !== 'today' ? compareWindows(key, today) : null;
  const sparkW = { from: addDays(today, -SPARK_DAYS), to: addDays(today, -1) }; // the last 30 complete days
  let lo = r.sqlFrom < sparkW.from ? r.sqlFrom : sparkW.from;
  if (cw && cw.previous.from < lo) lo = cw.previous.from;
  const plan = [planEntry('rollup', r.sqlFrom, PAGE_CAP), planEntry('rollup', sparkW.from, PAGE_CAP), ...smallPlan(lo),
    ...(cw ? [planEntry('rollup', cw.previous.from, PAGE_CAP)] : []), planEntry('engage', r.sqlFrom, ENGAGE_CAP)];
  return { r, trend, cw, sparkW, lo, plan };
}

export async function postsRoute(request, _m, env) {
  const user = await begin(request, env, 'posts');
  const p = params(request, { range: RANGES, sort: SORTS });
  const sort = p.sort || 'best';
  let key = p.range || 'week';
  if ((sort === 'rising' || sort === 'falling') && key === 'all') throw error(400, 'bad_range');
  if (sort === 'none') key = 'month'; // "no views in the last 30 days", whatever range was asked
  const now = Date.now();
  const today = eatDay(now);
  const c = await siteCatalog(env);
  const trend = sort === 'rising' || sort === 'falling';
  const allowed = trend ? ['year', 'month', 'week'] : RANGES;
  return withRowsBudget(key, allowed, (k, clamp) => postsAnswer(env, user, c, k, sort, clamp, now, today));
}

async function postsAnswer(env, user, c, key, sort, clamp, now, today) {
  const { r, trend, cw, sparkW, lo, plan } = postsPlan(key, sort, today);
  const cmpBind = cw ? [...cmpBinds(cw), cw.previous.from, cw.complete.to] : [NEVER, NEVER, NEVER, NEVER, NEVER, NEVER, NEVER, NEVER, NEVER, NEVER];
  const { over, rows, res: [jobs, since, sums, cmpSums, engage, hours, consent, authors, sparks] } = await guardedBatch(env, plan, [
    env.DB.prepare(JOBS_SQL).bind(lo, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    heavy(env, PAGE_SUMS_SQL, [r.sqlFrom, today]),
    heavy(env, PAGE_CMP_SQL.replace('%C%', CMP_COLS), cmpBind),
    heavy(env, POST_ENGAGE_SQL, [r.sqlFrom, today]),
    env.DB.prepare(HOURS_SQL).bind(lo, today),
    env.DB.prepare(CONSENT_DAYS_SQL).bind(lo, today),
    env.DB.prepare(AUTHORS_SQL),
    heavy(env, SPARK_SQL, [sparkW.from, sparkW.to]),
  ], env.DB.prepare(ROWS_SQL).bind(planLo(plan, today), today));
  const cat = statsCatalog(c, authors.results);
  const scope = statsScope(user, cat);
  assertStats(scope, 'posts');
  if (over) return { over, rows, planOf: (k) => postsPlan(k, sort, today).plan };
  const sinceDay = since.results[0]?.since ?? null;
  const live = await tryLive(async () => ({ paths: await livePaths(env, today, now), site: await liveHours(env, today, now) }));
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: live ? 'ok' : 'failed' });
  const consentDays = new Set(consent.results.map((x) => x.day));
  const w = windowsOf(cw, jobs.results, sinceDay, hours.results, consentDays, today);
  // a comparison that has a gap or sampled hours in either window is not an exact change
  const windowsInexact = Boolean(cw) && [w.complete, w.previous].some((x) => x.gaps.length > 0 || x.estimated.length > 0);
  const cur = new Map(sums.results.map((x) => [x.path, x]));
  const cmp = new Map(cmpSums.results.map((x) => [x.path, x]));
  const eng = new Map();
  for (const x of engage.results) {
    const o = eng.get(x.slug) || { reads: 0, comments: 0 };
    if (x.kind === 'read') o.reads += num(x.n); else o.comments += num(x.n);
    eng.set(x.slug, o);
  }
  const old = addDays(today, -OLD_POST_DAYS);
  const all = [];
  for (const post of cat.posts.values()) {
    if (!post.path) continue;
    if (!scope.all && !scope.slugs.has(post.slug)) continue; // a publisher's list holds only their own posts
    const s = cur.get(post.path);
    const lv = live?.paths.get(post.path);
    const views = num(s?.v) + num(lv?.v);
    const viewsEst = num(s?.e) + num(lv?.e);
    const e = eng.get(post.slug) || { reads: 0, comments: 0 };
    const row = {
      slug: post.slug, title: post.title, path: post.path, date: post.date, author: post.author,
      views, viewsEst, avgDailyVisitors: mean(num(s?.vis), f.rolled.length), reads: e.reads, comments: e.comments,
    };
    const total = views + viewsEst; // only to order the list: never shown as one number
    if (trend) {
      if (!cw) continue; // range 'today': no complete range to compare
      const x = cmp.get(post.path);
      const cv = num(x?.cv), ce = num(x?.ce), pv = num(x?.pv), pe = num(x?.pe);
      if (Math.max(cv, pv) < MIN_TREND_VIEWS) continue; // B1: at least 20 views on one side to appear
      const inexact = windowsInexact || ce > 0 || pe > 0;
      // an inexact comparison is ranked only with no sampled views of its own and both sides large enough
      if (inexact && (ce > 0 || pe > 0 || Math.min(cv, pv) < TREND_EXACT_MIN)) continue;
      row.complete = { views: cv, viewsEst: ce };
      row.previous = { views: pv, viewsEst: pe };
      row.estimated = inexact;
      all.push({ row, total, change: cv - pv }); // exact views only
    } else {
      all.push({ row, total });
    }
  }
  const bySlug = (a, b) => (a.row.slug < b.row.slug ? -1 : 1);
  let chosen;
  if (sort === 'best') chosen = all.filter((x) => x.total > 0).sort((a, b) => b.total - a.total || bySlug(a, b));
  else if (sort === 'weakest') chosen = all.filter((x) => x.row.date && x.row.date <= old).sort((a, b) => a.total - b.total || bySlug(a, b));
  else if (sort === 'rising') chosen = all.filter((x) => x.change > 0).sort((a, b) => b.change - a.change || bySlug(a, b));
  else if (sort === 'falling') chosen = all.filter((x) => x.change < 0).sort((a, b) => a.change - b.change || bySlug(a, b));
  else chosen = all.filter((x) => x.row.date && x.row.date <= old && x.total === 0).sort((a, b) => (a.row.date < b.row.date ? -1 : 1) || bySlug(a, b));
  const list = capList(chosen.map((x) => x.row));
  // sparklines: only for the rows returned (already in the reader's scope); null on a gap day, 0 on a rolled day the
  // post had no views
  const sw = windowFrame(sparkW, new Map(jobs.results.map((j) => [j.day, j])), sinceDay);
  const swData = new Set(sw.data);
  const sparkOf = new Map(sparks.results.map((x) => [x.path, x.d]));
  for (const row of list.rows) {
    const vals = new Map();
    const text = sparkOf.get(row.path);
    if (typeof text === 'string') {
      for (const part of text.split(',')) {
        const [d, v, e] = part.split(':');
        vals.set(d, [Number(v), Number(e)]);
      }
    }
    row.spark = sw.days.map((d) => (swData.has(d) ? num(vals.get(d)?.[0]) : null));
    row.sparkEst = sw.days.map((d) => (swData.has(d) ? num(vals.get(d)?.[1]) : null));
  }
  const estimated = estimatedOf(hours.results, f.data, live?.site.hours, today);
  const partial = [...consentDays].some((d) => d >= r.sqlFrom && d <= today) || Boolean(live?.site.partial);
  const range = { from: r.from ?? sinceDay ?? today, to: today };
  return { res: json(envelope('counter', range, f, estimated, partial, {
    since: sinceDay,
    clamped: clampedOf(clamp, range),
    sort,
    // rising / falling: `compare` is the previous window; both windows (complete days only) with their own estimated,
    // gaps and states are in `compareWindow`
    ...(trend ? {
      compare: cw ? cw.previous : null,
      compareWindow: cw ? { complete: w.complete, previous: w.previous } : null,
      ...(cw ? {} : { reason: 'no_complete_comparison' }),
    } : {}),
    sourceOf: { views: 'counter', viewsEst: 'counter', avgDailyVisitors: 'counter', reads: 'engage', comments: 'engage' },
    readsDay: 'utc', // engaged reads are counted per UTC day
    visitorsThrough: 'rolled', // per-post visitors are counted once a day is rolled up: today's are not in avgDailyVisitors
    sparkWindow: { range: sparkW, estimated: estimatedOf(hours.results, sw.data, null, today), gaps: sw.gaps, states: sw.states },
    ...list,
  })) };
}

// ---------------- GET /v1/stats/post/:slug ----------------

export async function postRoute(request, m, env) {
  const user = await begin(request, env, 'post');
  const slug = m[1];
  if (!SLUG_RE.test(slug) || slug.length > 200) throw error(400, 'bad_slug');
  const p = params(request, { range: [...RANGES, 'since-publish'] });
  const key = p.range || 'week';
  const now = Date.now();
  const today = eatDay(now);
  const c = await siteCatalog(env);
  const info = c.titles.get(slug);
  const path = c.postFiles.has(slug) && typeof info?.u === 'string' && POST_PATH_RE.test(info.u) ? info.u : '/post/-/-/';
  const published = typeof info?.d === 'string' && DAY_RE.test(info.d) && info.d <= today ? info.d : null;
  const r = key === 'since-publish' ? { from: published, to: today, sqlFrom: published || '0000-01-01' } : rangeOf(key, today);
  const [jobs, since, days, sources, engage, hours, consent, authors] = await env.DB.batch([
    env.DB.prepare(JOBS_SQL).bind(r.sqlFrom, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    env.DB.prepare('SELECT day, views, views_est, visitors FROM st_page_day WHERE path = ? AND day BETWEEN ? AND ?').bind(path, r.sqlFrom, today),
    env.DB.prepare(`SELECT channel, SUM(views) AS v FROM st_page_src_day WHERE path = ? AND day BETWEEN ? AND ?
      GROUP BY channel ORDER BY v DESC, channel LIMIT 5`).bind(path, r.sqlFrom, today),
    env.DB.prepare('SELECT kind, SUM(n) AS n FROM st_engage_day WHERE slug = ? AND day BETWEEN ? AND ? GROUP BY kind').bind(slug, r.sqlFrom, today),
    env.DB.prepare(HOURS_SQL).bind(r.sqlFrom, today),
    env.DB.prepare(CONSENT_SQL).bind(r.sqlFrom, today),
    env.DB.prepare(AUTHORS_SQL),
  ]);
  const cat = statsCatalog(c, authors.results);
  assertStats(statsScope(user, cat), 'post', slug); // before any 404: a publisher learns nothing about other slugs
  const post = cat.posts.get(slug);
  if (!post || !post.path) throw error(404, 'not_found');
  const sinceDay = since.results[0]?.since ?? null;
  const live = await tryLive(async () => ({ ...(await liveHours(env, today, now, post.path)), visitors: await liveVisitors(env, today, now, post.path) }));
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: live ? 'ok' : 'failed' });
  const byDay = new Map(days.results.map((x) => [x.day, x]));
  const series = [];
  let views = 0, viewsEst = 0, visSum = 0;
  for (const d of f.data) {
    const o = d === today ? { views: live.views, views_est: live.viewsEst, visitors: live.visitors } : byDay.get(d) || {};
    series.push({ day: d, views: num(o.views), viewsEst: num(o.views_est) });
    views += num(o.views);
    viewsEst += num(o.views_est);
    visSum += num(o.visitors);
  }
  const eng = { reads: 0, comments: 0, reactions: 0 };
  for (const x of engage.results) {
    if (x.kind === 'read') eng.reads += num(x.n);
    else if (x.kind === 'comment') eng.comments += num(x.n);
    else if (typeof x.kind === 'string' && x.kind.startsWith('standing:reaction:')) eng.reactions += num(x.n);
  }
  const estimated = estimatedOf(hours.results, f.data, live?.hours, today);
  const partial = num(consent.results[0]?.n) > 0 || Boolean(live?.partial);
  return json(envelope('counter', { from: r.from ?? sinceDay ?? today, to: today }, f, estimated, partial, {
    since: sinceDay,
    post: { slug: post.slug, title: post.title, path: post.path, date: post.date },
    cards: { views, viewsEst, avgDailyVisitors: mean(visSum, f.data.length), visitorsAtLeast: estimated.length > 0 },
    series,
    sources: sources.results.map((x) => ({ channel: typeof x.channel === 'string' ? x.channel : '', views: num(x.v) })),
    engage: eng,
    search: null, // Search Console figures arrive with Part C; null = not connected, never 0
    sourceOf: { series: 'counter', cards: 'counter', sources: 'counter', engage: 'engage', search: 'search-console' },
    sourcesExactOnly: true, // channels count exact (rate-1) views only
    readsDay: 'utc',
  }));
}

// ---------------- GET /v1/stats/dim/:dim ----------------

function dimPlan(key, dim, today) {
  const r = rangeOf(key, today);
  const cw = compareWindows(key, today);
  const lo = cw ? cw.previous.from : r.sqlFrom;
  const cap = dim === 'section' ? PAGE_CAP : DIM_CAP;
  const plan = [planEntry('rollup', r.sqlFrom, cap), ...smallPlan(lo),
    ...(cw ? [planEntry('rollup', cw.previous.from, cap), planEntry('rollup', r.sqlFrom, cap)] : [])]; // cmp: outer + inner select
  return { r, cw, lo, plan };
}

export async function dimRoute(request, m, env) {
  await begin(request, env, 'dim');
  const dim = m[1];
  if (!STAT_DIMS.includes(dim)) throw error(400, 'bad_dim');
  const p = params(request, { range: RANGES });
  const now = Date.now();
  const today = eatDay(now);
  return withRowsBudget(p.range || 'week', RANGES, (key, clamp) => dimAnswer(env, dim, key, clamp, today, now));
}

async function dimAnswer(env, dim, key, clamp, today, now) {
  const { r, cw, lo, plan } = dimPlan(key, dim, today);
  const rowsSql = dim === 'section'
    ? heavy(env, `SELECT section AS key, SUM(views) AS v, SUM(views_est) AS e, 0 AS vis FROM st_page_day
        WHERE day BETWEEN ? AND ? GROUP BY section ORDER BY SUM(views) + SUM(views_est) DESC, section LIMIT ${LIST_CAP + 1}`, [r.sqlFrom, today])
    : heavy(env, `SELECT key, SUM(views) AS v, SUM(views_est) AS e, SUM(visitors) AS vis FROM st_dim_day
        WHERE dim = ? AND day BETWEEN ? AND ? GROUP BY key ORDER BY SUM(views) + SUM(views_est) DESC, key LIMIT ${LIST_CAP + 1}`, [dim, r.sqlFrom, today]);
  // the complete and previous totals of the same keys as the list (same order and cap in the inner select)
  const cmpSql = !cw ? null : dim === 'section'
    ? heavy(env, `SELECT section AS key, ${CMP_COLS} FROM st_page_day WHERE day BETWEEN ? AND ? AND section IN (SELECT section FROM st_page_day
        WHERE day BETWEEN ? AND ? GROUP BY section ORDER BY SUM(views) + SUM(views_est) DESC, section LIMIT ${LIST_CAP + 1}) GROUP BY section`,
    [...cmpBinds(cw), cw.previous.from, cw.complete.to, r.sqlFrom, today])
    : heavy(env, `SELECT key, ${CMP_COLS} FROM st_dim_day WHERE dim = ? AND day BETWEEN ? AND ? AND key IN (SELECT key FROM st_dim_day
        WHERE dim = ? AND day BETWEEN ? AND ? GROUP BY key ORDER BY SUM(views) + SUM(views_est) DESC, key LIMIT ${LIST_CAP + 1}) GROUP BY key`,
    [...cmpBinds(cw), dim, cw.previous.from, cw.complete.to, dim, r.sqlFrom, today]);
  const { over, rows: jobRows, res: [jobs, since, rows, hours, consent, cmp] } = await guardedBatch(env, plan, [
    env.DB.prepare(JOBS_SQL).bind(lo, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    rowsSql,
    env.DB.prepare(HOURS_SQL).bind(lo, today),
    env.DB.prepare(CONSENT_DAYS_SQL).bind(lo, today),
    ...(cmpSql ? [cmpSql] : []),
  ], env.DB.prepare(ROWS_SQL).bind(planLo(plan, today), today));
  if (over) return { over, rows: jobRows, planOf: (k) => dimPlan(k, dim, today).plan };
  const sinceDay = since.results[0]?.since ?? null;
  // today so far, read live from AE (never rolled yet: the rollup takes finished days only, so nothing is counted twice)
  const live = await tryLive(async () => {
    const [map, h] = await Promise.all([liveDim(env, dim, today, now), liveHours(env, today, now)]);
    return { map, hours: h.hours, partial: h.partial };
  });
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: live ? 'ok' : 'failed' });
  const consentDays = new Set(consent.results.map((x) => x.day));
  const w = windowsOf(cw, jobs.results, sinceDay, hours.results, consentDays, today);
  // a window with no data day has no figure: null, never 0
  const side = (name, c, v, e) => (!cw ? null : w.frames[name].data.length === 0 ? { views: null, viewsEst: null } : { views: num(c?.[v]), viewsEst: num(c?.[e]) });
  const byKey = new Map((cmp?.results || []).map((x) => [x.key, x]));
  // the rolled rows plus today's live part; a key that only today has is a row of its own. The comparison windows stay complete days.
  const merged = rows.results.map((x) => ({ key: typeof x.key === 'string' ? x.key : '', views: num(x.v), viewsEst: num(x.e), vis: num(x.vis) }));
  if (live) {
    const have = new Map(merged.map((m) => [m.key, m]));
    for (const [k, o] of live.map) {
      const m = have.get(k);
      // a key only today has: its visitors are not known from finished days (null, never 0)
      if (m) { m.views += o.v; m.viewsEst += o.e; } else merged.push({ key: k, views: o.v, viewsEst: o.e, vis: null });
    }
    merged.sort((a, b) => (b.views + b.viewsEst) - (a.views + a.viewsEst) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  const list = capList(merged.map((x) => {
    const c = byKey.get(x.key);
    return {
      key: x.key,
      views: x.views,
      viewsEst: x.viewsEst,
      // visitors cannot be summed over grouped rows ('(other)') or over the pages of a section
      avgDailyVisitors: dim === 'section' || x.key === OTHER_KEY || x.vis === null ? null : mean(x.vis, f.rolled.length),
      complete: side('complete', c, 'cv', 'ce'),
      previous: side('previous', c, 'pv', 'pe'),
    };
  }));
  const estimated = estimatedOf(hours.results, f.data, live?.hours, today);
  const range = { from: r.from ?? sinceDay ?? today, to: today };
  const partial = [...consentDays].some((d) => d >= r.sqlFrom && d <= today) || Boolean(live?.partial);
  let tv = 0, te = 0;
  if (live) for (const o of live.map.values()) { tv += o.v; te += o.e; }
  return { res: json(envelope('counter', range, f, estimated, partial, {
    since: sinceDay, clamped: clampedOf(clamp, range), dim, complete: w.complete, previous: w.previous,
    // today so far is inside every row's views; null when the live figures could not be read (today is then a gap)
    today: live ? { views: tv, viewsEst: te, until: eatClock(now) } : null,
    visitorsThrough: 'rolled', // avgDailyVisitors counts finished days only
    ...list,
  })) };
}

// ---------------- GET /v1/stats/events ----------------

function eventsPlan(key, today) {
  const r = rangeOf(key, today);
  const cw = compareWindows(key, today);
  const lo = cw ? cw.previous.from : r.sqlFrom;
  const plan = [planEntry('rollup', r.sqlFrom, EVENT_CAP), planEntry('engage', r.sqlFrom, ENGAGE_CAP), ...smallPlan(lo),
    ...(cw ? [planEntry('rollup', cw.previous.from, EVENT_CAP), planEntry('engage', cw.previous.from, ENGAGE_CAP)] : [])];
  return { r, cw, lo, plan };
}

export async function eventsRoute(request, _m, env) {
  await begin(request, env, 'events');
  const p = params(request, { range: RANGES });
  const today = eatDay(Date.now());
  return withRowsBudget(p.range || 'week', RANGES, (key, clamp) => eventsAnswer(env, key, clamp, today));
}

async function eventsAnswer(env, key, clamp, today) {
  const { r, cw, lo, plan } = eventsPlan(key, today);
  const kindsIn = COUNTER_EVENTS.map(() => '?').join(', ');
  const { over, rows: jobRows, res: [jobs, since, ev, eng, engJobs, hours, consent, evCmp, engCmp] } = await guardedBatch(env, plan, [
    env.DB.prepare(JOBS_SQL).bind(lo, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    heavy(env, `SELECT kind, SUM(n) AS n, SUM(n_est) AS e FROM st_event_day WHERE day BETWEEN ? AND ?
      AND kind IN (${kindsIn}) GROUP BY kind`, [r.sqlFrom, today, ...COUNTER_EVENTS]),
    heavy(env, 'SELECT kind, SUM(n) AS n FROM st_engage_day WHERE day BETWEEN ? AND ? GROUP BY kind', [r.sqlFrom, today]),
    env.DB.prepare(ENGAGE_DONE_SQL).bind(lo, today),
    env.DB.prepare(HOURS_SQL).bind(lo, today),
    env.DB.prepare(CONSENT_DAYS_SQL).bind(lo, today),
    ...(cw ? [
      heavy(env, `SELECT kind, SUM(CASE WHEN day BETWEEN ? AND ? THEN n ELSE 0 END) AS cv, SUM(CASE WHEN day BETWEEN ? AND ? THEN n_est ELSE 0 END) AS ce,
        SUM(CASE WHEN day BETWEEN ? AND ? THEN n ELSE 0 END) AS pv, SUM(CASE WHEN day BETWEEN ? AND ? THEN n_est ELSE 0 END) AS pe
        FROM st_event_day WHERE day BETWEEN ? AND ? AND kind IN (${kindsIn}) GROUP BY kind`,
      [...cmpBinds(cw), cw.previous.from, cw.complete.to, ...COUNTER_EVENTS]),
      // engage totals of the windows count only the days the engage job finished (as overview does)
      heavy(env, `SELECT kind, SUM(CASE WHEN day BETWEEN ? AND ? THEN n ELSE 0 END) AS cv, SUM(CASE WHEN day BETWEEN ? AND ? THEN n ELSE 0 END) AS pv
        FROM st_engage_day WHERE day BETWEEN ? AND ? AND day IN (SELECT day FROM st_jobs WHERE job = 'engage' AND status = 'done'
        AND day BETWEEN ? AND ?) GROUP BY kind`,
      [cw.complete.from, cw.complete.to, cw.previous.from, cw.previous.to, cw.previous.from, cw.complete.to, cw.previous.from, cw.complete.to]),
    ] : []),
  ], env.DB.prepare(ROWS_SQL).bind(planLo(plan, today), today));
  if (over) return { over, rows: jobRows, planOf: (k) => eventsPlan(k, today).plan };
  const sinceDay = since.results[0]?.since ?? null;
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: 'none' });
  const counter = Object.fromEntries(COUNTER_EVENTS.map((k) => [k, 0]));
  const counterEst = Object.fromEntries(COUNTER_EVENTS.map((k) => [k, 0]));
  for (const x of ev.results) { counter[x.kind] = num(x.n); counterEst[x.kind] = num(x.e); }
  const engage = engageTotals(eng.results);
  // engage days are rolled by their own job: the days of the range (before today) it has not finished
  const engDone = new Set(engJobs.results.map((x) => x.day));
  const engageGaps = [];
  const from = r.from ?? sinceDay ?? today;
  for (let d = from; d < today && engageGaps.length <= MAX_DAYS; d = addDays(d, 1)) if (!engDone.has(d)) engageGaps.push(d);
  const estimated = estimatedOf(hours.results, f.data, null, today);
  const consentDays = new Set(consent.results.map((x) => x.day));
  // the comparison windows: counter totals per event, and engage in its own object with its own (UTC) gaps
  const w = windowsOf(cw, jobs.results, sinceDay, hours.results, consentDays, today);
  const side = (name, v, e) => {
    if (!cw) return null;
    const wf = w.frames[name];
    const keep = wf.data.length > 0;
    const c = Object.fromEntries(COUNTER_EVENTS.map((k) => [k, keep ? 0 : null]));
    const ce = Object.fromEntries(COUNTER_EVENTS.map((k) => [k, keep ? 0 : null]));
    if (keep) for (const x of evCmp.results) { c[x.kind] = num(x[v]); ce[x.kind] = num(x[e]); }
    const engGaps = engageGapsOf(wf, engDone);
    const totals = engageTotals(engCmp.results, v);
    return {
      ...w[name], counter: c, counterEst: ce,
      engage: { source: 'engage', readsDay: 'utc', ...(engGaps.length === wf.days.length ? nullAll(totals) : totals), gaps: engGaps },
    };
  };
  const range = { from, to: today };
  return { res: json(envelope('counter', range, f, estimated, [...consentDays].some((d) => d >= r.sqlFrom && d <= today), {
    since: sinceDay,
    clamped: clampedOf(clamp, range),
    counter, counterEst, engage, engageGaps,
    complete: side('complete', 'cv', 'ce'),
    previous: side('previous', 'pv', 'pe'),
    sourceOf: { counter: 'counter', counterEst: 'counter', engage: 'engage' },
    readsDay: 'utc',
  })) };
}

// ---------------- GET /v1/stats/search-terms and /v1/stats/notfound ----------------

function listPlan(key, today) {
  const r = rangeOf(key, today);
  return { r, plan: [planEntry('rollup', r.sqlFrom, EVENT_CAP), ...smallPlan(r.sqlFrom)] };
}

async function eventList(request, env, route, kinds, shape, extra = {}) {
  await begin(request, env, route);
  const p = params(request, { range: RANGES });
  const today = eatDay(Date.now());
  return withRowsBudget(p.range || 'week', RANGES, (key, clamp) => eventListAnswer(env, key, clamp, today, kinds, shape, extra));
}

async function eventListAnswer(env, key, clamp, today, kinds, shape, extra) {
  const { r, plan } = listPlan(key, today);
  const { over, rows: jobRows, res: [jobs, since, rows, hours, consent] } = await guardedBatch(env, plan, [
    env.DB.prepare(JOBS_SQL).bind(r.sqlFrom, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    heavy(env, `SELECT kind, key, SUM(n) AS n, SUM(n_est) AS e, MIN(day) AS first, MAX(day) AS last FROM st_event_day WHERE day BETWEEN ? AND ?
      AND kind IN (${kinds.map(() => '?').join(', ')}) GROUP BY kind, key ORDER BY SUM(n) + SUM(n_est) DESC, key LIMIT ${LIST_CAP + 1}`,
    [r.sqlFrom, today, ...kinds]),
    env.DB.prepare(HOURS_SQL).bind(r.sqlFrom, today),
    env.DB.prepare(CONSENT_SQL).bind(r.sqlFrom, today),
  ], env.DB.prepare(ROWS_SQL).bind(planLo(plan, today), today));
  if (over) return { over, rows: jobRows, planOf: (k) => listPlan(k, today).plan };
  const sinceDay = since.results[0]?.since ?? null;
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: 'none' });
  const list = capList(rows.results.map(shape));
  const estimated = estimatedOf(hours.results, f.data, null, today);
  const range = { from: r.from ?? sinceDay ?? today, to: today };
  return { res: json(envelope('counter', range, f, estimated, num(consent.results[0]?.n) > 0, { since: sinceDay, clamped: clampedOf(clamp, range), ...extra, ...list })) };
}

export const searchTermsRoute = (request, _m, env) => eventList(request, env, 'search-terms', ['search', 'search_none'],
  (x) => ({ term: String(x.key ?? ''), n: num(x.n), nEst: num(x.e), none: x.kind === 'search_none' }));

export const notFoundRoute = (request, _m, env) => eventList(request, env, 'notfound', ['notfound'],
  // firstSeen / lastSeen: the first and last day of the RANGE the path was asked for (seenWithin says so)
  (x) => ({ path: String(x.key ?? ''), n: num(x.n), nEst: num(x.e), firstSeen: DAY_RE.test(x.first) ? x.first : null, lastSeen: DAY_RE.test(x.last) ? x.last : null }),
  { seenWithin: 'range' });

// ---------------- GET /v1/stats/quality ----------------

const SOURCE_JOBS = { counter: ['rollup', 'guard'], engage: ['engage', 'engage_catchup'], 'search-console': ['gsc', 'inspect'], cloudflare: ['cwa', 'cwa_dims'] };
const RATE_VIEW = new Set(['committed', 'noop', 'pending', 'drift']); // guard.js: rows that say what the file held
const rateKind = (row) => (row.commit_oid ? 'committed' : /^([a-z]+):/.exec(row.reason || '')?.[1] || '');
const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

export async function qualityRoute(request, _m, env) {
  await begin(request, env, 'quality');
  const p = params(request, { range: RANGES });
  const now = Date.now();
  const today = eatDay(now);
  const utcToday = new Date(now).toISOString().slice(0, 10);
  const r = rangeOf(p.range || 'month', today);
  const [jobs, since, qdays, failures, last, lastErr, log, current, budget, zero] = await env.DB.batch([
    env.DB.prepare(JOBS_SQL).bind(r.sqlFrom, today),
    env.DB.prepare(SINCE_SQL).bind(NO_POINTS),
    env.DB.prepare('SELECT * FROM st_quality_day WHERE day BETWEEN ? AND ? ORDER BY day').bind(r.sqlFrom, today),
    env.DB.prepare(`SELECT job, day, status, tries, at, error FROM st_jobs WHERE status IN ('failed', 'lost', 'gave_up')
      ORDER BY at DESC, job, day LIMIT ${LIST_CAP + 1}`),
    env.DB.prepare("SELECT job, MAX(CASE WHEN status = 'done' THEN at END) AS done_at FROM st_jobs GROUP BY job"),
    env.DB.prepare(`SELECT j.job, j.at, j.error FROM st_jobs j WHERE j.status <> 'done'
      AND j.at = (SELECT MAX(k.at) FROM st_jobs k WHERE k.job = j.job AND k.status <> 'done')`),
    env.DB.prepare('SELECT at, utc_day, rate, reason, commit_oid FROM st_rate_log ORDER BY at DESC, rowid DESC LIMIT 50'),
    env.DB.prepare(`SELECT rate FROM st_rate_log WHERE commit_oid IS NOT NULL OR reason LIKE 'committed:%' OR reason LIKE 'noop:%'
      OR reason LIKE 'pending:%' OR reason LIKE 'drift:%' ORDER BY at DESC, rowid DESC LIMIT 1`),
    env.DB.prepare('SELECT utc_day, counter, account, at FROM st_budget ORDER BY utc_day DESC LIMIT 1'),
    env.DB.prepare('SELECT at, reason, commit_oid FROM st_rate_log WHERE utc_day = ? AND rate = 0 ORDER BY at, rowid').bind(utcToday),
  ]);
  const sinceDay = since.results[0]?.since ?? null;
  const f = frame({ from: r.from, to: today, today, jobs: jobs.results, since: sinceDay, live: 'none' });
  const mask = (s) => (typeof s === 'string' && s ? failureText(s, env) : null);

  const doneAt = new Map(last.results.map((x) => [x.job, num(x.done_at)]));
  const errAt = new Map(lastErr.results.map((x) => [x.job, x]));
  const sourceRow = (id, connected) => {
    const names = SOURCE_JOBS[id] || [];
    const sync = Math.max(0, ...names.map((n) => doneAt.get(n) || 0));
    let err = null;
    for (const n of names) {
      const e = errAt.get(n);
      if (e && num(e.at) > sync && (!err || num(e.at) > num(err.at))) err = e;
    }
    return { id, connected, lastSync: iso(sync), lastError: err ? mask(err.error) : null };
  };
  let counterOk = true;
  try { credentials(env, 'x'); } catch { counterOk = false; }
  const engageOk = typeof env.ENGAGE_ORIGIN === 'string' && env.ENGAGE_ORIGIN !== '' && typeof env.ENGAGE_ADMIN_TOKEN === 'string' && env.ENGAGE_ADMIN_TOKEN !== '';
  const sources = [
    sourceRow('counter', counterOk),
    sourceRow('engage', engageOk),
    sourceRow('search-console', gscConnected(env)),
    sourceRow('cloudflare', cwaConnected(env)),
    // Part C: not built yet, never connected
    { id: 'adsense', connected: false, lastSync: null, lastError: null },
  ];

  const days = qdays.results.map((x) => ({
    day: x.day,
    accepted: num(x.accepted),
    setAside: { bot_ua: num(x.bot_ua), flood: num(x.flood), bad_body: num(x.bad_body), unknown_event: num(x.unknown_event) },
    capped: num(x.capped),
    dnt: num(x.dnt),
    consentAccept: num(x.consent_accept),
  }));
  const jl = capList(failures.results.map((x) => ({ job: x.job, day: x.day, status: x.status, tries: num(x.tries), at: iso(num(x.at)), error: mask(x.error) })));

  // the share: site.config.json stats.budget (as the guard reads it), else the default
  let share = DEFAULT_SHARE;
  let shareDefault = true;
  try {
    const s = shareOf((await catalog(env)).config);
    if (s !== null) { share = s; shareDefault = false; }
  } catch { /* the default stands, and says so */ }
  const b = budget.results[0];
  const hit = zero.results.find((x) => RATE_VIEW.has(rateKind(x)));
  return json(envelope('counter', { from: r.from ?? sinceDay ?? today, to: today }, f, [], days.some((d) => d.consentAccept > 0), {
    since: sinceDay,
    sources,
    days,
    jobs: jl.rows,
    truncated: jl.truncated,
    rate: {
      now: current.results[0] ? num(current.results[0].rate) : 1,
      log: log.results.map((x) => ({ at: iso(num(x.at)), utcDay: x.utc_day, rate: num(x.rate), reason: mask(x.reason), commit: x.commit_oid ?? null })),
    },
    budget: b
      ? { utcDay: b.utc_day, counter: num(b.counter), account: num(b.account), share, shareDefault, at: iso(num(b.at)) }
      : { utcDay: null, counter: null, account: null, share, shareDefault, at: null },
    capHitAt: hit ? iso(num(hit.at)) : null,
  }));
}

// ---------------- GET /v1/stats/search and /v1/stats/indexing (Part C, Task C1) ----------------
// Google Search Console, saved by the cron (gsc.js). Source 'search-console': its numbers are never added to the
// counter's or to anything else's. Search Console days are PACIFIC TIME days (tz says so) and the newest one is 3 days
// old (delayDays). Only the top 1,000 pages and the top 1,000 wordings of each day are saved (topPerDay): the sums are
// of what was saved, and Google hides rare wordings, so they are lower than Google's own total. CTR is computed here
// per row from clicks and impressions of this source; position is the impressions-weighted average of Google's daily
// averages. A day with no saved figures is a gap, listed in `gaps` and `null` in `days`, never 0. Not connected
// (no secret, or a property that cannot be used): { connected: false } and nothing else is claimed.

const SEARCH_BY = Object.freeze(['page', 'query']);
const round4 = (x) => Math.round(x * 10000) / 10000;
const SEARCH_ROWS_SQL = "SELECT job, day, rows FROM st_jobs WHERE job = 'gsc' AND status = 'done' AND day BETWEEN ? AND ?";

function notConnected(extra = {}) {
  return json({ source: 'search-console', connected: false, tz: GSC_TZ, ...extra });
}

// The rows-read plan of a search request: the list and the daily series each read up to ROWS_PER_DAY rows of one day.
function searchPlan(key, latest) {
  const r = key === 'all' ? { from: null, to: latest } : { from: gscAddDays(latest, 1 - RANGE_DAYS[key]), to: latest };
  const sqlFrom = r.from ?? '0000-01-01';
  return { r, sqlFrom, plan: [planEntry('gsc', sqlFrom, ROWS_PER_DAY), planEntry('gsc', sqlFrom, ROWS_PER_DAY)] };
}

export async function searchRoute(request, _m, env) {
  await begin(request, env, 'search');
  const p = params(request, { range: RANGES, by: SEARCH_BY });
  if (!gscConnected(env)) return notConnected({ by: p.by || 'page' });
  const latest = latestDay(Date.now());
  return withRowsBudget(p.range || 'week', RANGES, (key, clamp) => searchAnswer(env, p.by || 'page', key, clamp, latest));
}

async function searchAnswer(env, by, key, clamp, latest) {
  const { r, sqlFrom, plan } = searchPlan(key, latest);
  const table = by === 'page' ? 'st_gsc_page_day' : 'st_gsc_query_day';
  const col = by === 'page' ? 'page' : 'query';
  const { over, rows: jobRows, res: [jobs, since, list, series] } = await guardedBatch(env, plan, [
    env.DB.prepare("SELECT day, status FROM st_jobs WHERE job = 'gsc' AND day BETWEEN ? AND ?").bind(sqlFrom, latest),
    env.DB.prepare("SELECT MIN(day) AS since FROM st_jobs WHERE job = 'gsc' AND status = 'done'"),
    heavy(env, `SELECT ${col} AS k, SUM(clicks) AS c, SUM(impressions) AS i, SUM(CASE WHEN position IS NOT NULL THEN position * impressions END) AS pw, SUM(CASE WHEN position IS NOT NULL THEN impressions END) AS pi FROM ${table} WHERE day BETWEEN ? AND ?
      GROUP BY ${col} ORDER BY SUM(clicks) DESC, SUM(impressions) DESC, ${col} LIMIT ${LIST_CAP + 1}`, [sqlFrom, latest]),
    heavy(env, `SELECT day, SUM(clicks) AS c, SUM(impressions) AS i, SUM(CASE WHEN position IS NOT NULL THEN position * impressions END) AS pw, SUM(CASE WHEN position IS NOT NULL THEN impressions END) AS pi FROM ${table} WHERE day BETWEEN ? AND ?
      GROUP BY day ORDER BY day`, [sqlFrom, latest]),
  ], env.DB.prepare(SEARCH_ROWS_SQL).bind(planLo(plan, latest), latest));
  if (over) return { over, rows: jobRows, planOf: (k) => searchPlan(k, latest).plan };
  const sinceDay = since.results[0]?.since ?? null;
  const status = new Map(jobs.results.map((j) => [j.day, j.status]));
  const have = new Map(series.results.map((x) => [x.day, x]));
  const from = r.from ?? sinceDay ?? latest;
  const start = sinceDay && sinceDay > from ? sinceDay : from;
  const days = [];
  const gaps = [];
  const states = [];
  let tc = 0;
  let ti = 0;
  let tw = 0;
  let tp = 0;
  for (let d = start; sinceDay && d <= latest && days.length <= MAX_DAYS; d = gscAddDays(d, 1)) {
    const x = have.get(d);
    if (status.get(d) === 'done') {
      const i = num(x?.i);
      tc += num(x?.c);
      ti += i;
      tw += num(x?.pw);
      tp += num(x?.pi);
      // a done day with no rows: Google had none that day (0), unlike a gap
      days.push({ day: d, clicks: num(x?.c), impressions: i, ctr: i > 0 ? round4(num(x.c) / i) : null, position: num(x?.pi) > 0 ? round1(num(x.pw) / num(x.pi)) : null });
    } else {
      days.push({ day: d, clicks: null, impressions: null, ctr: null, position: null });
      gaps.push(d);
      states.push({ day: d, state: status.has(d) ? status.get(d) : 'pending' });
    }
  }
  const rows = list.results.map((x) => {
    const i = num(x.i);
    return { key: String(x.k ?? ''), clicks: num(x.c), impressions: i, ctr: i > 0 ? round4(num(x.c) / i) : null, position: num(x.pi) > 0 ? round1(num(x.pw) / num(x.pi)) : null };
  });
  const range = { from: sinceDay ? start : from, to: latest };
  return {
    res: json({
      source: 'search-console', connected: true, tz: GSC_TZ, delayDays: GSC_DELAY_DAYS, topPerDay: ROWS_PER_DAY, by,
      range, since: sinceDay, estimated: [], gaps, states, partial: false, clamped: clampedOf(clamp, range),
      days,
      totals: { clicks: tc, impressions: ti, ctr: ti > 0 ? round4(tc / ti) : null, position: tp > 0 ? round1(tw / tp) : null },
      ...capList(rows),
    }),
  };
}

export async function indexingRoute(request, _m, env) {
  await begin(request, env, 'indexing');
  params(request, {});
  const empty = { articles: null, inspected: null, indexed: null, checkedFrom: null, checkedTo: null };
  if (!gscConnected(env)) return notConnected(empty);
  const c = await siteCatalog(env);
  const urls = new Set(articleUrls(env, c));
  // the site's list of articles could not be read (no titles): say "not known", never "0 articles"
  if (!c.titles.size || !urls.size) return json({ source: 'search-console', connected: true, tz: GSC_TZ, ...empty, noindex: null });
  const { results } = await env.DB.prepare('SELECT url, verdict, coverage, checked_at FROM st_gsc_inspect LIMIT 5000').all();
  let inspected = 0;
  let indexed = 0;
  let noindex = 0;
  let lo = 0;
  let hi = 0;
  for (const x of results) {
    if (!urls.has(x.url)) continue; // an article that is no longer live is not counted
    if (/noindex/i.test(x.coverage || '')) { noindex += 1; continue; } // kept out of the search on purpose: not an article to index
    inspected += 1;
    if (x.verdict === 'PASS') indexed += 1;
    const t = num(x.checked_at);
    if (t && (!lo || t < lo)) lo = t;
    if (t > hi) hi = t;
  }
  const iso1 = (t) => (t ? new Date(t).toISOString() : null);
  // before the first check: null, not 0. "indexed" means Google's verdict PASS (on Google).
  return json({
    source: 'search-console', connected: true, tz: GSC_TZ,
    articles: urls.size - noindex, noindex: inspected || noindex ? noindex : null, inspected: inspected || null, indexed: inspected ? indexed : null,
    checkedFrom: iso1(lo), checkedTo: iso1(hi),
  });
}

// ---------------- GET /v1/stats/speed (Part C, Task C3) ----------------
// Cloudflare Web Analytics, saved by the cron (cwa.js). Source 'cloudflare-web-analytics': a SEPARATE, sampled source
// (Cloudflare's own beacon). Its visits and page views are never added to the counter's, and the app shows them in their
// own card. Days are UTC days (tz says so) and the newest is yesterday. A day with nothing saved is a gap: null in
// `days`, listed in `gaps`, never 0. The vitals are Cloudflare's 75th percentile OF EACH DAY (lcp and inp in ms, cls a
// score). A p75 of several days cannot be rebuilt from daily p75s (that would need every page load), so none is
// claimed: `latest` is the newest day in the range that has a value, `median` is the middle of the daily p75s in the
// range (honestly "the typical day", not a 75th percentile of the range). Status words come from vitalStatus().
// One row per day is saved, so a request reads at most one row per day (days <= MAX_DAYS): no rows-read clamp can
// trigger, but the answer still goes through withRowsBudget so a future bigger table cannot skip the guard.

const SPEED_METRICS = ['lcp', 'inp', 'cls'];
const SPEED_COL = { lcp: 'lcp_p75', inp: 'inp_p75', cls: 'cls_p75' };
// The notes are a stable list of { id, text } the screen can show beside the numbers: 'p75' (always), 'today' (range=today),
// 'sampled' (some day is an estimate) and 'no-events' (a day with no events recorded).
export const SPEED_NOTES = Object.freeze({
  p75: 'Each speed value is the 75th percentile of one day, as Cloudflare reports it. A value for several days cannot be worked out from daily values, so "latest" is the newest day with data and "median" is the middle of the daily values in the range, not a 75th percentile of the range.',
  today: 'Today is not available yet: Cloudflare\'s day (UTC) is saved after it has ended. This shows yesterday (UTC), the newest day saved.',
  sampled: 'Visits and page views are estimates: Cloudflare counts a sample of page loads and scales it up, so a day can be off by a few events.',
  'no-events': 'A day marked "no events recorded" has no visits or page views to show: Cloudflare sent none for it, while the days next to it have visits (or the site could not be checked further). It is treated as missing data, not counted as 0.',
});

function medianOf(values) {
  const v = values.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export async function speedRoute(request, _m, env) {
  await begin(request, env, 'speed');
  const p = params(request, { range: RANGES });
  if (!cwaConnected(env)) return json({ source: 'cloudflare-web-analytics', connected: false, tz: CWA_TZ });
  const latest = cwaLatestDay(Date.now());
  return withRowsBudget(p.range || 'week', RANGES, (key, clamp) => speedAnswer(env, key, clamp, latest));
}

async function speedAnswer(env, key, clamp, latest) {
  const from = key === 'all' ? null : addDays(latest, 1 - RANGE_DAYS[key]);
  const sqlFrom = from ?? '0000-01-01';
  const [jobs, since, series, note, failure, doneAt, devices] = await env.DB.batch([
    env.DB.prepare("SELECT day, status FROM st_jobs WHERE job = 'cwa' AND day BETWEEN ? AND ?").bind(sqlFrom, latest),
    env.DB.prepare("SELECT MIN(day) AS since FROM st_jobs WHERE job = 'cwa' AND status = 'done'"),
    env.DB.prepare(`SELECT day, visits, pageviews, lcp_p75, inp_p75, cls_p75, sampled, sample_interval FROM st_cwa_day WHERE day BETWEEN ? AND ? ORDER BY day LIMIT ${MAX_DAYS + 1}`).bind(sqlFrom, latest),
    env.DB.prepare("SELECT error FROM st_jobs WHERE job = 'cwa' AND status = 'done' AND error IS NOT NULL AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1").bind(sqlFrom, latest),
    env.DB.prepare("SELECT error, at FROM st_jobs WHERE job = 'cwa' AND status IN ('failed', 'gave_up') ORDER BY at DESC LIMIT 1"),
    env.DB.prepare("SELECT MAX(at) AS at FROM st_jobs WHERE job = 'cwa' AND status = 'done'"),
    // the split by device, for the days Cloudflare gave one ('(other)' alone is no split)
    env.DB.prepare("SELECT day, SUM(CASE WHEN key IN ('mobile', 'tablet') THEN views ELSE 0 END) AS n FROM st_cwa_dim_day WHERE dim = 'device' AND day BETWEEN ? AND ? GROUP BY day HAVING SUM(key IN ('mobile', 'tablet', 'desktop')) > 0").bind(sqlFrom, latest),
  ]);
  const sinceDay = since.results[0]?.since ?? null;
  const status = new Map(jobs.results.map((j) => [j.day, j.status]));
  const have = new Map(series.results.map((x) => [x.day, x]));
  const start0 = from ?? sinceDay ?? latest;
  const start = sinceDay && sinceDay > start0 ? sinceDay : start0;
  const days = [];
  const gaps = [];
  const states = [];
  const vals = { lcp: [], inp: [], cls: [] };
  const newest = { lcp: null, inp: null, cls: null };
  let visits = 0;
  let pageviews = 0;
  for (let d = start; sinceDay && d <= latest && days.length <= MAX_DAYS; d = addDays(d, 1)) {
    const x = have.get(d);
    if (status.get(d) === 'done' && x) {
      // NULL visits = no events recorded: stays null, is not added, never 0
      const v = typeof x.visits === 'number' ? x.visits : null;
      const pv = typeof x.pageviews === 'number' ? x.pageviews : null;
      if (v !== null) visits += v;
      if (pv !== null) pageviews += pv;
      const row = { day: d, visits: v, pageviews: pv, sampled: x.sampled === 1, sampleInterval: typeof x.sample_interval === 'number' ? x.sample_interval : null };
      for (const m of SPEED_METRICS) {
        const raw = x[SPEED_COL[m]];
        const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : null; // NULL stays null, never 0
        row[m] = v;
        if (v !== null) { vals[m].push(v); newest[m] = { value: v, day: d }; }
      }
      days.push(row);
    } else {
      days.push({ day: d, visits: null, pageviews: null, sampled: null, sampleInterval: null, lcp: null, inp: null, cls: null });
      gaps.push(d);
      states.push({ day: d, state: status.has(d) ? status.get(d) : 'pending' });
    }
  }
  const range = { from: sinceDay ? start : start0, to: latest };
  // Phones and tablets: the part of Cloudflare's count that programs hardly touch (they run a desktop browser)
  const byPhone = new Map(devices.results.map((x) => [x.day, num(x.n)]));
  const phoneSeries = days.map((d) => ({ day: d.day, pageviews: d.pageviews !== null && byPhone.has(d.day) ? byPhone.get(d.day) : null }));
  const phoneDays = phoneSeries.filter((x) => x.pageviews !== null);
  const phones = phoneDays.length ? { pageviews: phoneDays.reduce((a, x) => a + x.pageviews, 0), days: phoneDays.length, series: phoneSeries } : null;
  const word = (m, value) => ({ value, status: vitalStatus(m, value) });
  const latestOut = {};
  const medianOut = {};
  for (const m of SPEED_METRICS) {
    latestOut[m] = newest[m] ? { ...word(m, newest[m].value), day: newest[m].day } : null;
    medianOut[m] = vals[m].length ? { ...word(m, round4(medianOf(vals[m]))), days: vals[m].length } : null;
  }
  // the newest failure that is newer than the last success: said in a fixed sentence (it is already one; masked anyway)
  const f = failure.results[0];
  const lastError = f && typeof f.error === 'string' && num(f.at) > num(doneAt.results[0]?.at) ? failureText(f.error, env) : null;
  const notes = [{ id: 'p75', text: SPEED_NOTES.p75 }];
  if (key === 'today') notes.push({ id: 'today', text: SPEED_NOTES.today });
  if (days.some((d) => d.sampled === true)) notes.push({ id: 'sampled', text: SPEED_NOTES.sampled });
  if (days.some((d) => d.sampled !== null && d.visits === null)) notes.push({ id: 'no-events', text: SPEED_NOTES['no-events'] });
  return {
    res: json({
      source: 'cloudflare-web-analytics', connected: true, tz: CWA_TZ, sampled: true, asked: clamp?.asked ?? key,
      state: lastError ? 'failing' : sinceDay ? 'ok' : 'empty', lastError,
      range, since: sinceDay, estimated: [], gaps, states, partial: false, clamped: clampedOf(clamp, range),
      days,
      totals: days.some((d) => d.visits !== null) ? { visits, pageviews } : null,
      phones,
      latest: latestOut,
      median: medianOut,
      vitalsNote: note.results[0]?.error ?? null,
      notes,
    }),
  };
}

// ---------------- GET /v1/stats/cloudflare/dims ----------------
// The breakdowns Cloudflare Web Analytics saw (pages, referrers, countries, device types, browsers), saved by the cron
// (cwa-dims.js, st_cwa_dim_day, migration 0022). Source 'cloudflare': the same SEPARATE, sampled, UTC-day source as /speed;
// its numbers are never added to the counter's. Query: dim (required) and EITHER range (today, week, month, year, all; counted
// back from the newest day Cloudflare data can exist: yesterday in UTC) OR from and to (YYYY-MM-DD, UTC, at most 400 days).
// Rows are summed over the days that were saved. A day with nothing saved for the dimension is a gap (never zeros) and says why.
// Rows read: one dimension of at most 400 days is at most 400 x 5 x 52 = 104,000 index entries even though the primary key
// is (day, dim, key) and the statement cannot skip the other four dimensions; the common ranges (a week, a month) read 1,000
// to 8,000. The range is therefore capped at 400 days on purpose, which keeps every answer under MAX_ROWS_READ (150,000)
// without a clamp; `clamped` is always null.

const CF_RANGE_MAX = 400;
const CF_KEYS = new Set(['dim', 'range', 'from', 'to']);
export const CF_DIM_NOTES = Object.freeze({
  sampled: 'Cloudflare counts a sample of page loads and scales it up, so a number can be off by a few events. It also counts only real visitors (no bots) in its own way, so it never matches the counter.',
  utc: "Days are UTC days (the day Cloudflare reports), not Dar es Salaam days. The newest day is yesterday: Cloudflare's day is saved once it has ended.",
  top: 'Only the busiest items of each day were kept; the rest of that day is the "(other)" row, which has page loads but no visits.',
  overlap: 'Visits of the rows do not add up to the total visits: one visit can be counted under several pages, referrers or browsers. Page loads (views) do add up.',
  today: "Today is not available yet: Cloudflare's day (UTC) is saved after it has ended. This shows yesterday (UTC), the newest day saved.",
});
const realDay = (s) => DAY_RE.test(s) && addDays(s, 0) === s;

// The query string of this route: only dim, range, from and to, each at most once.
function cloudflareQuery(request) {
  const out = {};
  for (const [k, v] of new URL(request.url).searchParams) {
    if (!CF_KEYS.has(k) || Object.hasOwn(out, k)) throw error(400, 'bad_query');
    out[k] = v;
  }
  if (!Object.hasOwn(DIM_TOP, out.dim ?? '')) throw error(400, 'bad_query');
  if (out.range !== undefined && (out.from !== undefined || out.to !== undefined)) throw error(400, 'bad_query');
  if (out.range !== undefined && !RANGES.includes(out.range)) throw error(400, 'bad_range');
  if ((out.from === undefined) !== (out.to === undefined)) throw error(400, 'bad_query');
  if (out.from !== undefined && (!realDay(out.from) || !realDay(out.to) || out.from > out.to || daysBetween(out.from, out.to) >= CF_RANGE_MAX)) throw error(400, 'bad_query');
  return out;
}

export async function cloudflareDimsRoute(request, _m, env) {
  await begin(request, env, 'cloudflare-dims');
  const q = cloudflareQuery(request);
  if (!cwaConnected(env)) return json({ source: 'cloudflare', connected: false, tz: CWA_TZ, dim: q.dim });
  const latest = cwaLatestDay(Date.now());
  let from;
  let to = latest;
  let asked = q.range ?? 'week';
  if (q.from !== undefined) {
    if (q.from > latest) throw error(400, 'bad_query'); // the whole range lies after the newest day Cloudflare data can exist
    from = q.from;
    to = q.to < latest ? q.to : latest;
    asked = 'custom';
  } else if (asked !== 'all') {
    from = addDays(latest, 1 - RANGE_DAYS[asked]);
  } else {
    from = addDays(latest, 1 - CF_RANGE_MAX); // 'all' = every saved day of the newest 400
  }
  const dim = q.dim;
  const [rows, perDay, jobs, totals, failure, doneAt, since] = await env.DB.batch([
    env.DB.prepare(
      `SELECT key, SUM(visits) AS visits, SUM(views) AS views FROM st_cwa_dim_day WHERE dim = ? AND day BETWEEN ? AND ? AND key <> '${OTHER_KEY}'
       GROUP BY key ORDER BY views DESC, key LIMIT ${LIST_CAP + 1}`,
    ).bind(dim, from, to),
    env.DB.prepare(
      `SELECT day, SUM(CASE WHEN key = '${OTHER_KEY}' THEN views ELSE 0 END) AS other FROM st_cwa_dim_day WHERE dim = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day`,
    ).bind(dim, from, to),
    env.DB.prepare("SELECT job, day, status, error FROM st_jobs WHERE job IN ('cwa', 'cwa_dims') AND day BETWEEN ? AND ?").bind(from, to),
    env.DB.prepare('SELECT day, visits, pageviews FROM st_cwa_day WHERE day BETWEEN ? AND ?').bind(from, to),
    env.DB.prepare("SELECT error, at FROM st_jobs WHERE job = 'cwa_dims' AND status IN ('failed', 'gave_up') ORDER BY at DESC LIMIT 1"),
    env.DB.prepare("SELECT MAX(at) AS at FROM st_jobs WHERE job = 'cwa_dims' AND status = 'done'"),
    env.DB.prepare('SELECT MIN(day) AS since FROM st_cwa_dim_day WHERE dim = ?').bind(dim),
  ]);
  const sinceDay = since.results[0]?.since ?? null;
  const saved = new Map(perDay.results.map((x) => [x.day, num(x.other)]));
  const dayTotal = new Map(totals.results.map((x) => [x.day, x]));
  const cwaStatus = new Map();
  const dimStatus = new Map();
  for (const j of jobs.results) (j.job === 'cwa' ? cwaStatus : dimStatus).set(j.day, j);
  // days before the oldest saved day are not reached yet (the job works newest first): not listed, as /speed does
  const start = sinceDay && sinceDay > from ? sinceDay : from;
  const gaps = [];
  const states = [];
  if (sinceDay) {
    for (let d = start; d <= to; d = addDays(d, 1)) {
      if (saved.has(d)) continue;
      gaps.push(d);
      const k = dimStatus.get(d);
      const c = cwaStatus.get(d);
      const pv = dayTotal.get(d)?.pageviews;
      let state = 'pending';
      if (k?.status === 'failed' || k?.status === 'gave_up') state = k.status;
      else if (c?.status === 'lost' || c?.status === 'gave_up') state = c.status;
      else if (k?.status === 'done') state = typeof pv === 'number' && pv > 0 ? 'unavailable' : 'no_events';
      states.push({ day: d, state });
    }
  }
  let visits = 0;
  let views = 0;
  let any = false;
  for (const d of saved.keys()) {
    const t = dayTotal.get(d);
    if (!t) continue;
    if (typeof t.visits === 'number') { visits += t.visits; any = true; }
    if (typeof t.pageviews === 'number') { views += t.pageviews; any = true; }
  }
  let titles = null;
  if (dim === 'page') {
    try {
      titles = statsCatalog(await catalog(env), []).byPath;
    } catch { /* titles are a nicety */ }
  }
  const list = rows.results.slice(0, LIST_CAP).map((x) => {
    const key = typeof x.key === 'string' ? x.key : '';
    const row = { key, visits: typeof x.visits === 'number' ? x.visits : null, views: num(x.views) };
    return dim === 'page' ? { key, title: titles?.get(key)?.title ?? null, visits: row.visits, views: row.views } : row;
  });
  let other = 0;
  for (const v of saved.values()) other += v;
  if (other > 0) list.push(dim === 'page' ? { key: OTHER_KEY, title: null, visits: null, views: other } : { key: OTHER_KEY, visits: null, views: other });
  const f = failure.results[0];
  const lastError = f && typeof f.error === 'string' && num(f.at) > num(doneAt.results[0]?.at) ? failureText(f.error, env) : null;
  const notes = [{ id: 'sampled', text: CF_DIM_NOTES.sampled }, { id: 'utc', text: CF_DIM_NOTES.utc }];
  if (saved.size) notes.push({ id: 'top', text: CF_DIM_NOTES.top }, { id: 'overlap', text: CF_DIM_NOTES.overlap });
  if (asked === 'today') notes.push({ id: 'today', text: CF_DIM_NOTES.today });
  const days = [...saved.keys()];
  return json({
    source: 'cloudflare', connected: true, sampled: true, tz: CWA_TZ, dim,
    state: lastError ? 'failing' : sinceDay ? 'ok' : 'empty', lastError,
    asked, range: { from: sinceDay ? start : from, to },
    days: { from: days[0] ?? null, to: days[days.length - 1] ?? null, saved: days.length },
    gaps, states,
    rows: list, total: any ? { visits, views } : null, truncated: rows.results.length > LIST_CAP,
    clamped: null, notes,
  });
}
