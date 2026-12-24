// The nightly rollup (Task A7): finished Dar es Salaam days from Analytics Engine (AE, the engage Worker's dataset) into
// the D1 tables of migration 0014, and one day's engagement figures from the engage Worker's admin route into
// st_engage_day. Run by the 15-minute cron (src/stats/cron.js); no dependencies.
//
// ---- rollupDay(env, day) ----
// AE is asked a fixed list of grouped questions (DAY_QUERIES, every one built by aeSelect, aggregated in SQL with a
// LIMIT, so JavaScript only reads small grouped answers), then ONE D1 batch deletes the day's rows of every rollup table,
// inserts the new ones (one INSERT ... SELECT FROM json_each(?) per table) and marks the day 'done' in st_jobs. The batch
// is atomic: a failure or a killed run leaves the old day untouched, never half a day. Running it again gives the same
// rows (idempotent); running it after late points arrived updates the day.
// - The day of a point is its blob1 (written by the engage Worker from the hit's time), never its AE timestamp; the
//   timestamp only narrows the scan to the day plus a margin (1 hour before, 2 hours after).
// - Counts: `views` / `n` are exact (rate-1 points, SUM(_sample_interval)); `views_est` / `n_est` are estimates from
//   sampled points (rate 2 or 4, SUM(_sample_interval * rate)). The two are never added together here.
// - `visitors` = distinct non-empty visitor hashes of rate-1 points that are not anonymous. Anonymous views (flags dnt or
//   nosalt: no visitor hash) count as views, never as visitors. Visitors cannot be summed over rows, so the grouped rows
//   ('(other pages) <section>', dimension key '(other)') carry visitors 0: the screens must not show a visitor figure
//   for them. Site-wide daily visitors: st_event_day kind 'site', key 'visitors' (n).
// - 404 views go only to st_event_day kind 'notfound' (key = path); every other table counts pages that exist.
// - Cap (ruling 3): views of one path from one network group (group hash) beyond CAP_PER_GROUP a day are taken off that
//   page's views and added to st_quality_day.capped. Anonymous views have no group and are outside the cap. The cap
//   changes st_page_day only; dimensions, sources and hours show what was received.
// - Paths: the top PATH_KEEP by views (exact + estimated, after the cap) keep their own row; the rest are summed per
//   section into the path '(other pages) <section>' (the table's key is (day, path), so each section's remainder needs
//   its own path). Points that did not fit an answer's LIMIT (only on a very large day) go to '(other pages) other'.
// - Search terms (event search, search_none) keep their own row only when 2 or more different (non-empty) visitor
//   hashes searched them that day; the rest are summed into '(rare terms)'. Terms are stored as the engage Worker wrote
//   them (already cleaned by its rules) and never logged.
// - A day with no point at all writes no row (st_quality_day included): the screens show a gap, never a zero. A day with
//   points always has its st_quality_day row.
// - Sources per page: rate-1 views only (top TOP_SOURCES channels of each kept page), hours: every non-404 view.
// - Entries (st_page_day.entries, dimension 'landing'): views flagged `land`; entries count rate-1 views only.
//
// ---- rollupPending(env, now) ----
// Rolls the days from the last final day back BACK_DAYS days that have no 'done' rollup row, oldest first, at most
// MAX_DAYS_PER_RUN per run, each only when the run's budget still holds DAY_COST + 1 calls (+1 = room to record a
// failure). A day is final GRACE_MS after its midnight (00:30 in Dar es Salaam), so late beacons are in. A failure is
// recorded 'failed' in st_jobs (message without secrets) and retried by the next run; a 'failed' day older than
// LOST_AFTER_DAYS (AE keeps raw points 3 months) becomes 'lost' (a gap on the screens, never zero).
//
// ---- engageDay(env, day), engageNight(env, now), engageCatchup(env, now) ----
// One call of GET ENGAGE_ORIGIN/v1/admin/stats-day?day=<day> (bearer ENGAGE_ADMIN_TOKEN) per day, through engageFetchText (cf.js: the service binding env.ENGAGE when there is one)
// (counted on the run's budget), then one atomic D1 batch for st_engage_day (+ the day's st_jobs row). Kinds stored:
//   comment                  approved reader comments WRITTEN that day (a comment approved later shows on a re-roll)
//   standing:reaction:<type> reactions set that day and still standing when asked (a snapshot: a changed or removed
//                            reaction leaves the day), type like | amazed | sad | angry
//   standing:signup          newsletter confirmations of that day still on record (a snapshot, slug '')
//   standing:unsubscribe     unsubscribes of that day still on record (a snapshot, slug '')
//   read                     engaged reads of the UTC day with the same date (post_reads keeps 60 days: an empty
//                            answer never deletes reads stored earlier)
// The 'standing:' prefix is the label the screens use to say "set that day and still standing".
// Every night from 01:00 (engageNight, the cron's 'engage' job, due while yesterday is not done) the last 3 finished
// days are rolled again: yesterday, and the two before it when not rolled since tonight's 01:00. engageCatchup (job
// 'engage_catchup') then fills missing days of the last BACK_DAYS, at most ENGAGE_MAX_CALLS per run and never in a run
// that already called the route. So the engage route is called at most 3 times per cron run.

import { aeSelect, aeQuery, FLAGS } from './ae.js';
import { engageFetchText } from './cf.js';
import { EAT_MS, eatDay, eatHour, engageDayOf, ENGAGE_FROM_HOUR, failureText, recordJob } from './cron.js';

const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const BACK_DAYS = 85; // days looked at, counted back from the last final day
export const LOST_AFTER_DAYS = 90; // a failed day older than this is 'lost' (AE keeps raw points 3 months)
export const MAX_DAYS_PER_RUN = 3;
export const GRACE_MS = 30 * 60e3; // a day is final 30 minutes after its Dar es Salaam midnight
export const GIVE_UP_TRIES = 3; // failed or interrupted attempts before a day is 'gave_up'
export const RETRY_WAIT_MS = Object.freeze([0, 3600e3, 6 * 3600e3]); // wait before a retry, by attempts so far
export const ATTEMPT_MARK = 'started'; // st_jobs.error of an attempt that has not finished (or was killed)
export const NO_POINTS = 'no points received'; // st_jobs.error of a done day without any point (a gap, not a zero)
export const INPUT_MAX = 300 * 1024; // the most answer bytes read for one day; past it the day is stored 'trimmed'
export const PATH_KEEP = 500;
export const PAGE_LIMIT = 1500; // the pages answer: the kept 500 plus a tail for the per-section remainders (slim rows)
export const CAP_PER_GROUP = 200;
export const DIM_KEEP = 100; // keys kept per dimension and day; the rest are summed into '(other)'
export const NOTFOUND_KEEP = 200;
export const TOP_SOURCES = 5;
export const SRC_LIMIT = 1000; // sources of the most read pages (5 x 200)
export const EVENT_LIMIT = 500;
export const TERM_LIMIT = 300;
export const ANON_LIMIT = 300;
export const CAP_LIMIT = 100;
export const MIN_TERM_VISITORS = 2;
export const OTHER_PAGES = '(other pages)';
export const OTHER_KEY = '(other)';
export const OTHER_PATHS = '(other paths)';
export const RARE_TERMS = '(rare terms)';
export const DIMS = Object.freeze(['channel', 'ref', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'region', 'city', 'screen', 'browser', 'os']);
export const REASONS = Object.freeze(['bot_ua', 'flood', 'bad_body', 'unknown_event']);
// AE questions per day: quality+hours, site visitors, pages, page visitors, landings, cap groups, sources, events,
// search visitors, 404 pages, anonymous views by dimension, and one per dimension.
export const DAY_QUERIES = 11 + DIMS.length;
export const DAY_COST = DAY_QUERIES + 2; // + the attempt row + the D1 batch

export const ENGAGE_MAX_CALLS = 3;
export const ENGAGE_REROLL_DAYS = 3; // yesterday and the two days before it are rolled again every night
export const REACTION_TYPES = Object.freeze(['like', 'amazed', 'sad', 'angry']);
export const ENGAGE_KINDS = Object.freeze({
  comment: 'comment',
  read: 'read',
  signup: 'standing:signup',
  unsubscribe: 'standing:unsubscribe',
  reaction: (type) => `standing:reaction:${type}`,
});
const ENGAGE_ROWS_MAX = 20_000;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ENGAGE_CALL_COST = 3; // the route call, the batch, and room to record a failure

const fail = (id, reason, extra) => Object.assign(new Error(id), { reason }, extra);

// ---------------- time ----------------

export function checkDay(day) {
  if (typeof day !== 'string' || !DAY_RE.test(day)) throw fail('rollup_bad_day', 'format');
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) throw fail('rollup_bad_day', 'date');
  return ms;
}

// 00:00 of `day` in Dar es Salaam, as UTC milliseconds (21:00 UTC the day before).
export const dayStart = (day) => checkDay(day) - EAT_MS;
const addDays = (day, n) => new Date(checkDay(day) + n * DAY_MS).toISOString().slice(0, 10);

// The newest day that may be rolled up at `now`.
export const lastFinalDay = (now) => eatDay(now - GRACE_MS - DAY_MS);

// 01:00 of today in Dar es Salaam: a re-roll done after this counts as tonight's.
export const nightStart = (now) => dayStart(eatDay(now)) + ENGAGE_FROM_HOUR * 3600e3;

// ---------------- flags and sections ----------------

// Every value blob19 can hold: the flags in their fixed order, comma-joined (32 values, '' = none).
const COMBOS = Array.from({ length: 1 << FLAGS.length }, (_, m) => FLAGS.filter((_, i) => m & (1 << i)).join(','));
const has = (combo, flag) => combo !== '' && combo.split(',').includes(flag);
const anonCombo = (c) => has(c, 'dnt') || has(c, 'nosalt');
export const FLAG_SETS = Object.freeze({
  page: COMBOS.filter((c) => !has(c, '404')), // views of pages that exist
  named: COMBOS.filter((c) => !has(c, '404') && !anonCombo(c)), // ... with a visitor hash
  anon: COMBOS.filter((c) => !has(c, '404') && anonCombo(c)), // ... without one (Do Not Track / GPC, no salt)
  landNamed: COMBOS.filter((c) => !has(c, '404') && !anonCombo(c) && has(c, 'land')),
  notfound: COMBOS.filter((c) => has(c, '404')),
});

// The section of a cleaned path: home, post/<category>, category/<c>, results/<exam>, past-papers/<exam>, else pages.
export function sectionOf(path) {
  if (path === '/') return 'home';
  const m = /^\/(post|category|results|past-papers)\/([a-z0-9][a-z0-9-]*)\//.exec(path);
  if (!m || (m[1] === 'post' && m[2] === 'page')) return 'pages';
  return `${m[1]}/${m[2]}`;
}

// ---------------- small helpers ----------------

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const int = (v) => Math.round(num(v));
const str = (v) => (typeof v === 'string' && v.length <= 200 ? v : null);
const left = (env) => (env?.STATS_SUBREQ ? env.STATS_SUBREQ.left() : Infinity);

// One INSERT of many rows: the rows travel as one JSON array of arrays bound to json_each (one statement per table).
function insertJson(env, table, cols, day, rows) {
  const pick = cols.map((_, i) => `json_extract(value, '$[${i}]')`).join(', ');
  return env.DB.prepare(`INSERT OR REPLACE INTO ${table} (day, ${cols.join(', ')}) SELECT ?, ${pick} FROM json_each(?)`).bind(day, JSON.stringify(rows));
}

// The st_jobs upsert of cron.js recordJob(), as a statement for a batch. addTry: false when the rollup's attempt row has
// already counted this try. note: st_jobs.error of a done day ('trimmed (...)', NO_POINTS) or null.
function jobStatement(env, job, day, rows, at, { addTry = true, note = null } = {}) {
  return env.DB.prepare(
    `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES (?, ?, 'done', 1, ?, ?, ?)
     ON CONFLICT (job, day) DO UPDATE SET status = 'done', tries = st_jobs.tries + ?, rows = excluded.rows, at = excluded.at, error = excluded.error`,
  ).bind(job, day, rows, at, note, addTry ? 1 : 0);
}

const ROLLUP_TABLES = ['st_page_day', 'st_dim_day', 'st_page_src_day', 'st_event_day', 'st_hour', 'st_quality_day'];

// The attempt row, written BEFORE any heavy work: a run killed by the CPU limit records nothing afterwards, so this row
// (status 'failed', error ATTEMPT_MARK, tries + 1) is what the next run finds and counts as a failed attempt.
function attemptStatement(env, day, at) {
  return env.DB.prepare(
    `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, 'failed', 1, 0, ?, ?)
     ON CONFLICT (job, day) DO UPDATE SET status = 'failed', tries = st_jobs.tries + 1, at = excluded.at, error = excluded.error`,
  ).bind(day, at, ATTEMPT_MARK);
}

// Rough size of an answer in bytes (one row's JSON times the row count): enough for the INPUT_MAX ceiling.
const answerBytes = (rows) => (rows.length ? JSON.stringify(rows[0]).length * rows.length : 2);

// ---------------- rollupDay ----------------

export async function rollupDay(env, day, { at = Date.now() } = {}) {
  const start = dayStart(day);
  const since = start - 3600e3;
  const until = start + DAY_MS + 2 * 3600e3;
  await attemptStatement(env, day, at).run();

  // The questions, most important first. After each answer the bytes read so far are added up; past INPUT_MAX the rest
  // is not asked and the day is stored from what was read, marked 'trimmed (...)' in st_jobs.error.
  let bytes = 0;
  let trimmed = null;
  const skipped = new Set(); // questions not asked after the ceiling: their tables get no '(other)' guess
  const ask = async (name, q) => {
    if (trimmed) { skipped.add(name); return []; }
    const rows = await aeQuery(env, aeSelect(env, { ...q, since, until }));
    bytes += answerBytes(rows);
    if (bytes > INPUT_MAX) trimmed = `trimmed (answers over ${Math.round(INPUT_MAX / 1024)} KB after ${name})`;
    return rows;
  };
  const V = (more = []) => [{ col: 'kind', value: 'v' }, { col: 'day', value: day }, ...more];
  const n = { agg: 'n', as: 'n' };
  const w = { agg: 'weighted', as: 'w' };
  const dv = { agg: 'distinct', col: 'visitor', as: 'dv' };
  const byW = [{ by: 'w', dir: 'DESC' }];
  const byN = [{ by: 'n', dir: 'DESC' }];
  const page = { col: 'flags', op: 'IN', value: FLAG_SETS.page };
  const named = { col: 'flags', op: 'IN', value: FLAG_SETS.named };

  // 1. quality and hours: every point of the day by kind, event/reason, flags, hour and rate (a few hundred rows at most)
  const qh = await ask('quality', { select: [{ col: 'kind' }, { col: 'event' }, { col: 'flags' }, { col: 'hour' }, { col: 'rate' }, n, w], where: [{ col: 'day', value: day }], groupBy: true });
  // 2. site-wide visitors (one row)
  const site = await ask('site', { select: [dv], where: V([named, { col: 'rate', value: 1 }]) });
  // 3. views per page (slim rows: path, rate, n, w). The only answer longer than what is kept: the tail past PATH_KEEP
  //    is what sums each section's '(other pages)' row.
  const pv = await ask('pages', { select: [{ col: 'path' }, { col: 'rate' }, n, w], where: V([page]), groupBy: true, orderBy: byW, limit: PAGE_LIMIT });
  // 4. visitors per page (viewers with a hash, exact views), the most viewed first
  const pvis = await ask('page visitors', { select: [{ col: 'path' }, n, dv], where: V([named, { col: 'rate', value: 1 }]), groupBy: true, orderBy: byN, limit: PATH_KEEP + 100 });
  // 5. landings of viewers with a hash (entries and the 'landing' dimension)
  const land = await ask('landings', { select: [{ col: 'path' }, { col: 'rate' }, n, w, dv], where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.landNamed }]), groupBy: true, orderBy: byW, limit: PATH_KEEP + 100 });
  // 6. the network groups with the most views of one path (the cap)
  const cap = await ask('cap', { select: [{ col: 'path' }, { col: 'group', as: 'grp' }, n, w], where: V([named, { col: 'group', op: '!=', value: '' }]), groupBy: true, orderBy: byW, limit: CAP_LIMIT });
  // 7. sources per page (exact views)
  const src = await ask('sources', { select: [{ col: 'path' }, { col: 'channel' }, n], where: V([page, { col: 'rate', value: 1 }]), groupBy: true, orderBy: byN, limit: SRC_LIMIT });
  // 8. events
  const events = await ask('events', { select: [{ col: 'event' }, { col: 'event_key', as: 'ekey' }, { col: 'rate' }, n, w, dv], where: [{ col: 'kind', value: 'e' }, { col: 'day', value: day }], groupBy: true, orderBy: byW, limit: EVENT_LIMIT });
  // 9. visitors per search term
  const terms = await ask('terms', { select: [{ col: 'event' }, { col: 'event_key', as: 'ekey' }, dv], where: [{ col: 'kind', value: 'e' }, { col: 'day', value: day }, { col: 'event', op: 'IN', value: ['search', 'search_none'] }, { col: 'visitor', op: '!=', value: '' }], groupBy: true, orderBy: [{ by: 'dv', dir: 'DESC' }], limit: TERM_LIMIT });
  // 10. 404 views
  const nf = await ask('notfound', { select: [{ col: 'path' }, { col: 'rate' }, n, w], where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.notfound }]), groupBy: true, orderBy: byW, limit: NOTFOUND_KEEP * 2 });
  // 11. anonymous views by every dimension (no path; no visitor to count, so the dimensions may share one answer)
  const anon = await ask('anonymous', { select: [{ col: 'rate' }, ...DIMS.map((d) => ({ col: d })), n, w], where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.anon }]), groupBy: true, orderBy: byW, limit: ANON_LIMIT });
  // 12.. one per dimension (distinct visitors cannot be added up over dimensions)
  const dimRows = {};
  for (const d of DIMS) dimRows[d] = await ask(d, { select: [{ col: d, as: 'k' }, { col: 'rate' }, n, w, dv], where: V([named]), groupBy: true, orderBy: byW, limit: DIM_KEEP * 2 });

  // ---- totals, quality, hours (from 1) ----
  const quality = { accepted: 0, bot_ua: 0, flood: 0, bad_body: 0, unknown_event: 0, capped: 0, dnt: 0, consent_accept: 0 };
  const tot = { V: 0, E: 0, landV: 0, landE: 0, nfV: 0, nfE: 0 };
  const eventTot = new Map();
  const hours = new Map();
  let points = 0;
  for (const r of qh) {
    const pts = int(r.n);
    points += pts;
    if (r.kind === 'x') {
      if (REASONS.includes(r.event)) quality[r.event] += int(r.w) || pts; // weighted: automated hits are sampled
      continue;
    }
    if (r.kind !== 'v' && r.kind !== 'e') continue;
    quality.accepted += pts;
    const exact = r.rate === 1;
    const x = exact ? int(r.n) : 0;
    const e = exact ? 0 : int(r.w);
    if (r.kind === 'e') {
      const ev = str(r.event);
      if (!ev) continue;
      const t = eventTot.get(ev) || { n: 0, e: 0 };
      t.n += x; t.e += e;
      eventTot.set(ev, t);
      continue;
    }
    const flags = typeof r.flags === 'string' ? r.flags : '';
    if (has(flags, 'dnt')) quality.dnt += pts;
    if (has(flags, 'ca')) quality.consent_accept += pts;
    if (has(flags, '404')) { tot.nfV += x; tot.nfE += e; continue; }
    tot.V += x; tot.E += e;
    if (!anonCombo(flags) && has(flags, 'land')) { tot.landV += x; tot.landE += e; }
    if (Number.isInteger(r.hour) && r.hour >= 0 && r.hour <= 23) {
      const h = hours.get(r.hour) || { views: 0, est: 0, rateMax: 1 };
      h.views += x; h.est += e;
      if (num(r.rate) > h.rateMax) h.rateMax = Math.round(r.rate);
      hours.set(r.hour, h);
    }
  }

  const stmts = ROLLUP_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE day = ?`).bind(day));
  let rowCount = 0;
  const add = (table, cols, rows) => {
    if (!rows.length) return;
    stmts.push(insertJson(env, table, cols, day, rows));
    rowCount += rows.length;
  };

  if (points > 0) {
    // ---- pages ----
    const pages = new Map();
    let gotV = 0, gotE = 0;
    for (const r of pv) {
      const p = str(r.path);
      if (!p) continue;
      let o = pages.get(p);
      if (!o) pages.set(p, (o = { views: 0, est: 0, visitors: 0, entries: 0 }));
      if (r.rate === 1) { o.views += int(r.n); gotV += int(r.n); } else { o.est += int(r.w); gotE += int(r.w); }
    }
    for (const r of pvis) {
      const o = pages.get(str(r.path));
      if (o) o.visitors = int(r.dv); // a distinct count is set, never added
    }
    for (const r of land) {
      const o = pages.get(str(r.path));
      if (o && r.rate === 1) o.entries += int(r.n);
    }
    for (const r of cap) {
      const W = int(r.w);
      if (!r.grp || W <= CAP_PER_GROUP) continue;
      let excess = W - CAP_PER_GROUP;
      quality.capped += excess;
      const o = pages.get(str(r.path));
      if (!o) continue;
      if (int(r.n) === W) { // every point exact
        const t = Math.min(excess, o.views); o.views -= t; excess -= t;
        o.est = Math.max(0, o.est - excess);
      } else {
        const t = Math.min(excess, o.est); o.est -= t; excess -= t;
        o.views = Math.max(0, o.views - excess);
      }
    }
    if (cap.length >= CAP_LIMIT && int(cap[cap.length - 1].w) > CAP_PER_GROUP) {
      console.warn(`stats rollup ${day}: more than ${CAP_LIMIT} network groups over the cap; the capped count is a lower figure`);
    }

    const ranked = [...pages.entries()].sort((a, b) => (b[1].views + b[1].est) - (a[1].views + a[1].est) || (a[0] < b[0] ? -1 : 1));
    const kept = new Set();
    const pageRows = [];
    const rest = new Map();
    for (let i = 0; i < ranked.length; i++) {
      const [p, o] = ranked[i];
      const section = sectionOf(p);
      if (i < PATH_KEEP) {
        kept.add(p);
        pageRows.push([p, section, o.views, o.est, o.visitors, o.entries]);
      } else {
        const g = rest.get(section) || { views: 0, est: 0, entries: 0 };
        g.views += o.views; g.est += o.est; g.entries += o.entries;
        rest.set(section, g);
      }
    }
    const missV = Math.max(0, tot.V - gotV);
    const missE = Math.max(0, tot.E - gotE);
    if (missV || missE) { // views past the pages answer's LIMIT (a very large day)
      const g = rest.get('other') || { views: 0, est: 0, entries: 0 };
      g.views += missV; g.est += missE;
      rest.set('other', g);
    }
    for (const [section, g] of rest) pageRows.push([`${OTHER_PAGES} ${section}`, section, g.views, g.est, 0, g.entries]);
    add('st_page_day', ['path', 'section', 'views', 'views_est', 'visitors', 'entries'], pageRows);

    // ---- sources per kept page ----
    const srcCount = new Map();
    const srcRows = [];
    for (const r of src) {
      const p = str(r.path);
      const ch = str(r.channel);
      if (!p || ch === null || !kept.has(p)) continue;
      const c = srcCount.get(p) || 0;
      if (c >= TOP_SOURCES) continue;
      srcCount.set(p, c + 1);
      srcRows.push([p, ch, int(r.n)]);
    }
    add('st_page_src_day', ['path', 'channel', 'views'], srcRows);

    // ---- dimensions ----
    const dimOut = [];
    const keep = (dim, map, totV, totE) => {
      let sV = 0, sE = 0;
      for (const o of map.values()) { sV += o.views; sE += o.est; }
      const list = [...map.entries()].sort((a, b) => (b[1].views + b[1].est) - (a[1].views + a[1].est) || (a[0] < b[0] ? -1 : 1));
      const other = { views: Math.max(0, totV - sV), est: Math.max(0, totE - sE) };
      list.forEach(([k, o], i) => {
        if (i < DIM_KEEP && k !== OTHER_KEY) dimOut.push([dim, k, o.views, o.est, o.visitors]);
        else { other.views += o.views; other.est += o.est; }
      });
      if (other.views || other.est) dimOut.push([dim, OTHER_KEY, other.views, other.est, 0]);
    };
    for (const d of DIMS) {
      if (skipped.has(d)) continue;
      const map = new Map();
      for (const r of dimRows[d]) {
        const k = str(r.k);
        if (k === null) continue;
        const o = map.get(k) || { views: 0, est: 0, visitors: 0 };
        if (r.rate === 1) { o.views += int(r.n); o.visitors = int(r.dv); } else o.est += int(r.w);
        map.set(k, o);
      }
      for (const r of anon) {
        const k = str(r[d]);
        if (k === null) continue;
        const o = map.get(k) || { views: 0, est: 0, visitors: 0 };
        if (r.rate === 1) o.views += int(r.n); else o.est += int(r.w);
        map.set(k, o);
      }
      keep(d, map, tot.V, tot.E);
    }
    const landing = new Map();
    for (const r of land) {
      const p = str(r.path);
      if (!p) continue;
      const o = landing.get(p) || { views: 0, est: 0, visitors: 0 };
      if (r.rate === 1) { o.views += int(r.n); o.visitors = int(r.dv); } else o.est += int(r.w);
      landing.set(p, o);
    }
    if (!skipped.has('landings')) keep('landing', landing, tot.landV, tot.landE);
    add('st_dim_day', ['dim', 'key', 'views', 'views_est', 'visitors'], dimOut);

    // ---- events, search terms, 404 pages, site visitors ----
    const evMap = new Map();
    const evAdd = (kind, key, nn, ee) => {
      const id = `${kind}\n${key}`;
      const o = evMap.get(id) || [kind, key, 0, 0];
      o[2] += nn; o[3] += ee;
      evMap.set(id, o);
    };
    const popular = new Set();
    for (const r of terms) {
      const ev = str(r.event);
      const k = str(r.ekey);
      if (ev && k !== null && int(r.dv) >= MIN_TERM_VISITORS) popular.add(`${ev}\n${k}`);
    }
    const isTerm = (ev) => ev === 'search' || ev === 'search_none';
    const gotEv = new Map();
    for (const r of events) {
      const ev = str(r.event);
      const k0 = str(r.ekey);
      if (!ev || k0 === null) continue;
      const k = isTerm(ev) && !popular.has(`${ev}\n${k0}`) ? RARE_TERMS : k0;
      const nn = r.rate === 1 ? int(r.n) : 0;
      const ee = r.rate === 1 ? 0 : int(r.w);
      evAdd(ev, k, nn, ee);
      const g = gotEv.get(ev) || { n: 0, e: 0 };
      g.n += nn; g.e += ee;
      gotEv.set(ev, g);
    }
    for (const [ev, t] of eventTot) {
      const g = gotEv.get(ev) || { n: 0, e: 0 };
      const mn = Math.max(0, t.n - g.n);
      const me = Math.max(0, t.e - g.e);
      if (mn || me) evAdd(ev, isTerm(ev) ? RARE_TERMS : OTHER_KEY, mn, me);
    }
    const nfMap = new Map();
    for (const r of nf) {
      const p = str(r.path);
      if (!p) continue;
      const o = nfMap.get(p) || { n: 0, e: 0 };
      if (r.rate === 1) o.n += int(r.n); else o.e += int(r.w);
      nfMap.set(p, o);
    }
    const nfList = [...nfMap.entries()].sort((a, b) => (b[1].n + b[1].e) - (a[1].n + a[1].e) || (a[0] < b[0] ? -1 : 1));
    let nfN = 0, nfE = 0;
    nfList.forEach(([p, o], i) => {
      nfN += o.n; nfE += o.e;
      evAdd('notfound', i < NOTFOUND_KEEP ? p : OTHER_PATHS, o.n, o.e);
    });
    if (tot.nfV > nfN || tot.nfE > nfE) evAdd('notfound', OTHER_PATHS, Math.max(0, tot.nfV - nfN), Math.max(0, tot.nfE - nfE));
    if (site.length) evAdd('site', 'visitors', int(site[0].dv), 0);
    // real readers: the visitors behind the first person signal (js/stats.js: a touch, click, key, wheel or mouse movement)
    const people = events.filter((r) => str(r.event) === 'alive' && str(r.ekey) === '1' && r.rate === 1).reduce((a, r) => a + int(r.dv), 0);
    if (people > 0) evAdd('site', 'people', people, 0);
    add('st_event_day', ['kind', 'key', 'n', 'n_est'], [...evMap.values()]);

    // ---- hours, quality ----
    add('st_hour', ['hour', 'views', 'views_est', 'rate_max'], [...hours.entries()].sort((a, b) => a[0] - b[0]).map(([h, o]) => [h, o.views, o.est, o.rateMax]));
    add('st_quality_day', ['accepted', 'bot_ua', 'flood', 'bad_body', 'unknown_event', 'capped', 'dnt', 'consent_accept'],
      [[quality.accepted, quality.bot_ua, quality.flood, quality.bad_body, quality.unknown_event, quality.capped, quality.dnt, quality.consent_accept]]);
  }

  if (trimmed) console.warn(`stats rollup ${day}: ${trimmed}`);
  const note = trimmed || (points > 0 ? null : NO_POINTS);
  stmts.push(jobStatement(env, 'rollup', day, rowCount, at, { addTry: false, note }));
  await env.DB.batch(stmts); // one atomic write: the old day stays whole if anything fails
  return { rows: rowCount, trimmed: !!trimmed, bytes };
}

// ---------------- rollupPending ----------------

const giveUpReason = (error) => (!error || error === ATTEMPT_MARK
  ? `gave up after ${GIVE_UP_TRIES} tries: interrupted (no result recorded; CPU or time limit likely)`
  : `gave up after ${GIVE_UP_TRIES} tries: ${error}`).slice(0, 300);

export async function rollupPending(env, now = Date.now()) {
  const last = lastFinalDay(now);
  const first = addDays(last, -(BACK_DAYS - 1));
  const lostBefore = eatDay(now - LOST_AFTER_DAYS * DAY_MS); // days before this are more than 90 days old
  const { results = [] } = await env.DB.prepare(
    "SELECT day, status, tries, at, error FROM st_jobs WHERE job = 'rollup' AND (day >= ? OR status = 'failed')",
  ).bind(first).all();
  const rows = new Map(results.map((r) => [r.day, r]));
  const out = { days: [], rows: 0, lost: 0, gaveUp: [] };

  // Bookkeeping in one call: failed days past AE's retention become 'lost'; days with GIVE_UP_TRIES failed or
  // interrupted attempts become 'gave_up' (with the reason) and are skipped until reopenDay().
  const marks = [];
  const lost = results.filter((r) => r.status === 'failed' && r.day < lostBefore);
  if (lost.length) {
    marks.push(env.DB.prepare("UPDATE st_jobs SET status = 'lost', at = ? WHERE job = 'rollup' AND status = 'failed' AND day < ?").bind(now, lostBefore));
    out.lost = lost.length;
    for (const r of lost) r.status = 'lost';
  }
  for (const r of results) {
    if (r.status === 'failed' && r.tries >= GIVE_UP_TRIES) {
      marks.push(env.DB.prepare("UPDATE st_jobs SET status = 'gave_up', error = ? WHERE job = 'rollup' AND day = ? AND status = 'failed'").bind(giveUpReason(r.error), r.day));
      r.status = 'gave_up';
      out.gaveUp.push(r.day);
    }
  }
  if (marks.length) await env.DB.batch(marks);

  // Candidates, NEWEST first: no 'done', 'lost' or 'gave_up' row, and a failed day only after its wait.
  const pending = [];
  for (let d = last; d >= first && pending.length < MAX_DAYS_PER_RUN; d = addDays(d, -1)) {
    const r = rows.get(d);
    if (r && r.status !== 'failed') continue;
    if (r && now - r.at < (RETRY_WAIT_MS[r.tries] ?? RETRY_WAIT_MS[RETRY_WAIT_MS.length - 1])) continue;
    pending.push(d);
  }
  for (const day of pending) {
    if (left(env) < DAY_COST + 1) {
      out.waiting = 'budget'; // the rest waits for the next run (nothing was started)
      console.warn(`stats rollup: ${pending.length - out.days.length} day(s) wait for the next run (budget)`);
      break;
    }
    try {
      const r = await rollupDay(env, day, { at: now });
      out.days.push({ day, rows: r.rows });
      out.rows += r.rows;
    } catch (e) {
      const error = failureText(e, env);
      console.error(`stats rollup: ${day} failed: ${error}`);
      out.days.push({ day, error });
      const tries = (rows.get(day)?.tries ?? 0) + 1; // the attempt row counted this try
      const status = tries >= GIVE_UP_TRIES ? 'gave_up' : 'failed';
      if (status === 'gave_up') out.gaveUp.push(day);
      // record the cause without counting the try again (the attempt row did)
      await env.DB.prepare(
        `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('rollup', ?, ?, 1, 0, ?, ?)
         ON CONFLICT (job, day) DO UPDATE SET status = excluded.status, error = excluded.error`,
      ).bind(day, status, now, status === 'gave_up' ? giveUpReason(error) : error).run();
      // a failed day never blocks the days after it: go on while the budget lasts
    }
  }
  return out;
}

// The owner's way back for a day the rollup gave up on (or one marked lost): the next run tries it again, with a fresh
// count of attempts. True when a row was reopened. No route calls this yet (Task B).
export async function reopenDay(env, day) {
  checkDay(day);
  const r = await env.DB.prepare(
    "UPDATE st_jobs SET status = 'failed', tries = 0, at = 0, error = 'reopened' WHERE job = 'rollup' AND day = ? AND status IN ('gave_up', 'lost')",
  ).bind(day).run();
  return (r?.meta?.changes ?? 0) > 0;
}

// ---------------- engage ----------------

// Who sent a refusal, in fixed words only (never the body: it could echo anything). The engage Worker's own errors are JSON
// ({"error": "..."}); a refusal from Cloudflare's edge (error 1042 for a same-account workers.dev fetch, answered as a 404) or
// from a wrong address is not. Its last route answers 'Not found.' for a path it does not know: a Worker deployed before
// stats-day existed says exactly that to an authenticated call. The st_jobs line carries this, so the next look needs no guess.
export function engageWho(status, text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const own = body && typeof body === 'object' && !Array.isArray(body) && typeof body.error === 'string';
  if (!own) return 'the answer is not from the engage Worker';
  if (status === 404 && body.error === 'Not found.') return 'the engage Worker has no stats-day route: deploy worker/';
  return 'answered by the engage Worker';
}

function engageConfig(env) {
  const raw = typeof env.ENGAGE_ORIGIN === 'string' ? env.ENGAGE_ORIGIN.trim().replace(/\/+$/, '') : '';
  const token = typeof env.ENGAGE_ADMIN_TOKEN === 'string' ? env.ENGAGE_ADMIN_TOKEN.trim() : '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw fail('engage_failed', 'not_configured');
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.origin !== raw || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) throw fail('engage_failed', 'not_configured');
  if (!token || /\s/.test(token)) throw fail('engage_failed', 'not_configured');
  return { origin: url.origin, token };
}

const count = (v) => Number.isInteger(v) && v >= 0 && v <= 1e9;
const slugOk = (s) => typeof s === 'string' && s.length <= 200 && SLUG_RE.test(s);

// The engage route's answer, checked; anything unexpected fails the whole day (nothing is written).
export function engageRows(body, day) {
  const bad = () => fail('engage_failed', 'bad_answer');
  if (!body || typeof body !== 'object' || body.source !== 'engage' || body.day !== day) throw bad();
  const { comments, reactions, signups, reads } = body;
  if (!Array.isArray(comments) || !Array.isArray(reactions) || !signups || typeof signups !== 'object' || !reads || !Array.isArray(reads.rows)) throw bad();
  if (comments.length + reactions.length + reads.rows.length > ENGAGE_ROWS_MAX) throw bad();
  if (!count(signups.confirmed) || !count(signups.unsubscribed)) throw bad();
  const rows = [];
  for (const c of comments) {
    if (!c || !slugOk(c.slug) || !count(c.n)) throw bad();
    if (c.n > 0) rows.push([ENGAGE_KINDS.comment, c.slug, c.n]);
  }
  for (const r of reactions) {
    if (!r || !slugOk(r.slug) || !REACTION_TYPES.includes(r.type) || !count(r.n)) throw bad();
    if (r.n > 0) rows.push([ENGAGE_KINDS.reaction(r.type), r.slug, r.n]);
  }
  rows.push([ENGAGE_KINDS.signup, '', signups.confirmed], [ENGAGE_KINDS.unsubscribe, '', signups.unsubscribed]);
  let reads0 = 0;
  for (const r of reads.rows) {
    if (!r || !slugOk(r.slug) || !count(r.n)) throw bad();
    if (r.n > 0) { rows.push([ENGAGE_KINDS.read, r.slug, r.n]); reads0++; }
  }
  return { rows, hasReads: reads0 > 0 };
}

// One day: one call of the engage route, one batch. record: false leaves the st_jobs row to the caller (the cron).
export async function engageDay(env, day, { at = Date.now(), record = true } = {}) {
  checkDay(day);
  const { origin, token } = engageConfig(env);
  const { status, text } = await engageFetchText(env, `${origin}/v1/admin/stats-day?day=${day}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'mayobe-cms' },
  }, 'engage_failed');
  if (status !== 200) throw fail('engage_failed', `status ${status}`, { detail: engageWho(status, text) });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw fail('engage_failed', 'bad_json');
  }
  const { rows, hasReads } = engageRows(body, day);
  // Reads are kept 60 days by the engage Worker: an answer without reads never deletes reads stored earlier.
  const stmts = [
    env.DB.prepare("DELETE FROM st_engage_day WHERE day = ? AND (kind != 'read' OR ? = 1)").bind(day, hasReads ? 1 : 0),
    env.DB.prepare(
      "INSERT OR REPLACE INTO st_engage_day (day, kind, slug, n) SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?)",
    ).bind(day, JSON.stringify(rows)),
  ];
  if (record) stmts.push(jobStatement(env, 'engage', day, rows.length, at));
  await env.DB.batch(stmts);
  return { day, rows: rows.length };
}

async function engageJobRows(env, from) {
  const { results = [] } = await env.DB.prepare("SELECT day, status, at FROM st_jobs WHERE job = 'engage' AND day >= ?").bind(from).all();
  return new Map(results.map((r) => [r.day, r]));
}

// Rolls one day and records a failure instead of throwing (the other days still roll).
async function engageOne(env, day, now, out) {
  try {
    const r = await engageDay(env, day, { at: now });
    out.rows += r.rows;
    out.days.push({ day, rows: r.rows });
  } catch (e) {
    const error = failureText(e, env);
    console.error(`stats engage: ${day} failed: ${error}`);
    out.days.push({ day, error });
    await recordJob(env, 'engage', day, 'failed', { error, at: now });
  }
}

// The cron's 'engage' job (due from 01:00 while yesterday is not done; runCron records yesterday's st_jobs row):
// yesterday, then the two days before it when they were not rolled since tonight's 01:00. At most 3 route calls.
export async function engageNight(env, now = Date.now()) {
  const yesterday = engageDayOf(now);
  const out = { day: yesterday, rows: 0, days: [] };
  let yErr = null;
  try {
    const r = await engageDay(env, yesterday, { at: now, record: false });
    out.rows = r.rows;
  } catch (e) {
    yErr = e; // recorded by runCron after the other days had their turn
  }
  const older = Array.from({ length: ENGAGE_REROLL_DAYS - 1 }, (_, i) => addDays(yesterday, -(i + 1)));
  const rows = await engageJobRows(env, older[older.length - 1]);
  const tonight = nightStart(now);
  for (const d of older) {
    const r = rows.get(d);
    if (r && r.status === 'done' && r.at >= tonight) continue;
    if (left(env) < ENGAGE_CALL_COST) break;
    await engageOne(env, d, now, { rows: 0, days: out.days });
  }
  if (yErr) throw yErr;
  return out;
}

// The days the catch-up job would roll now ([] while yesterday is not done, or when this run already called the route).
export async function engageCatchupList(env, now = Date.now()) {
  const yesterday = engageDayOf(now);
  const oldest = addDays(yesterday, -(BACK_DAYS - 1));
  const rows = await engageJobRows(env, oldest);
  const y = rows.get(yesterday);
  if (!y || y.status !== 'done') return [];
  for (const r of rows.values()) if (r.at === now) return []; // the route was called in this run already
  const tonight = nightStart(now);
  const list = [];
  const recentFailure = (r) => r && r.status === 'failed' && r.at > now - 3600e3; // waits an hour before another try
  for (let i = 1; i < BACK_DAYS && list.length < ENGAGE_MAX_CALLS; i++) {
    const d = addDays(yesterday, -i);
    const r = rows.get(d);
    if (recentFailure(r)) continue;
    if (i < ENGAGE_REROLL_DAYS) { // re-roll tonight
      if (!r || r.status !== 'done' || r.at < tonight) list.push(d);
    } else if (!r || r.status !== 'done') list.push(d);
  }
  return list;
}

// The cron's 'engage_catchup' job: missing (or not yet re-rolled) days, newest first, at most 3 route calls per run.
export async function engageCatchup(env, now = Date.now()) {
  const list = await engageCatchupList(env, now);
  const out = { rows: 0, days: [] };
  for (const d of list) {
    if (left(env) < ENGAGE_CALL_COST) {
      out.waiting = 'budget';
      break;
    }
    await engageOne(env, d, now, out);
  }
  return out;
}

// ---------------- the cron jobs ----------------
// To wire them, cron.js JOBS takes: rollup.run = rollupPending, rollup.cost = ROLLUP_JOB.cost, engage.run = engageNight,
// and ENGAGE_CATCHUP_JOB appended after 'engage'. See the Task A7 report.
export const ROLLUP_JOB = Object.freeze({
  name: 'rollup',
  cost: DAY_COST + 2, // the pending read, one day, room to record a failure
  record: false,
  run: (env, now) => rollupPending(env, now),
});
// The engage job's declared cost: the due() read, yesterday's route call and batch, and the rows read. The two re-rolls
// (2 calls each) run only while the budget lasts.
export const ENGAGE_COST = 4;
export const ENGAGE_RUN = (env, now) => engageNight(env, now);
export const ENGAGE_CATCHUP_JOB = Object.freeze({
  name: 'engage_catchup',
  cost: 1 + ENGAGE_CALL_COST, // the list read + one day
  record: false,
  due: async (env, now) => eatHour(now) >= ENGAGE_FROM_HOUR && (await engageCatchupList(env, now)).length > 0,
  run: (env, now) => engageCatchup(env, now),
});

// The cron's job list with the rollup jobs filled in (for index.js / tests): base = cron.js JOBS.
export function withRollupJobs(base) {
  const out = [];
  for (const j of base) {
    if (j.name === 'rollup') out.push({ ...j, ...ROLLUP_JOB });
    else if (j.name === 'engage') out.push({ ...j, cost: Math.max(j.cost ?? 0, ENGAGE_COST), run: ENGAGE_RUN }, ENGAGE_CATCHUP_JOB);
    else out.push(j);
  }
  return out;
}
