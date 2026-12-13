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
// One call of GET ENGAGE_ORIGIN/v1/admin/stats-day?day=<day> (bearer ENGAGE_ADMIN_TOKEN) per day, through cfFetchText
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
import { cfFetchText } from './cf.js';
import { EAT_MS, eatDay, eatHour, engageDayOf, ENGAGE_FROM_HOUR, failureText, recordJob } from './cron.js';

const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const BACK_DAYS = 85; // days looked at, counted back from the last final day
export const LOST_AFTER_DAYS = 90; // a day older than this that never rolled up is 'lost'
export const MAX_DAYS_PER_RUN = 3;
export const GRACE_MS = 30 * 60e3; // a day is final 30 minutes after its Dar es Salaam midnight
export const PATH_KEEP = 500;
export const CAP_PER_GROUP = 200;
export const DIM_KEEP = 200; // keys kept per dimension and day; the rest are summed into '(other)'
export const NOTFOUND_KEEP = 500;
export const TOP_SOURCES = 5;
export const ROW_LIMIT = 3000; // LIMIT of the grouped page, event and dimension answers
export const SRC_LIMIT = 5000;
export const CAP_LIMIT = 100;
export const MIN_TERM_VISITORS = 2;
export const OTHER_PAGES = '(other pages)';
export const OTHER_KEY = '(other)';
export const OTHER_PATHS = '(other paths)';
export const RARE_TERMS = '(rare terms)';
export const DIMS = Object.freeze(['channel', 'ref', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'region', 'city', 'screen', 'browser', 'os']);
export const REASONS = Object.freeze(['bot_ua', 'flood', 'bad_body', 'unknown_event']);
// AE questions per day: pages, landings, cap groups, sources, anonymous views, events, search visitors, 404 pages,
// quality and hours, site visitors, and one per dimension (distinct visitors cannot be added up over dimensions).
export const DAY_QUERIES = 10 + DIMS.length;
export const DAY_COST = DAY_QUERIES + 1; // + the D1 batch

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

const fail = (id, reason) => Object.assign(new Error(id), { reason });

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

// The st_jobs upsert of cron.js recordJob(), as a statement for a batch.
function jobStatement(env, job, day, rows, at) {
  return env.DB.prepare(
    `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES (?, ?, 'done', 1, ?, ?, NULL)
     ON CONFLICT (job, day) DO UPDATE SET status = 'done', tries = st_jobs.tries + 1, rows = excluded.rows, at = excluded.at, error = NULL`,
  ).bind(job, day, rows, at);
}

const ROLLUP_TABLES = ['st_page_day', 'st_dim_day', 'st_page_src_day', 'st_event_day', 'st_hour', 'st_quality_day'];

// ---------------- rollupDay ----------------

export async function rollupDay(env, day, { at = Date.now() } = {}) {
  const start = dayStart(day);
  const since = start - 3600e3;
  const until = start + DAY_MS + 2 * 3600e3;
  const ask = (q) => aeQuery(env, aeSelect(env, { ...q, since, until }));
  const V = (more = []) => [{ col: 'kind', value: 'v' }, { col: 'day', value: day }, ...more];
  const n = { agg: 'n', as: 'n' };
  const w = { agg: 'weighted', as: 'w' };
  const dv = { agg: 'distinct', col: 'visitor', as: 'dv' };
  const byW = [{ by: 'w', dir: 'DESC' }];

  // 1. quality and hours: every point of the day, grouped by kind, event/reason, flags, hour and rate (small).
  const qh = await ask({
    select: [{ col: 'kind' }, { col: 'event' }, { col: 'flags' }, { col: 'hour' }, { col: 'rate' }, n, w],
    where: [{ col: 'day', value: day }],
    groupBy: true,
  });
  // 2. pages, viewers with a hash
  const named = await ask({
    select: [{ col: 'path' }, { col: 'rate' }, n, w, dv],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.named }]),
    groupBy: true, orderBy: byW, limit: ROW_LIMIT,
  });
  // 3. landings of viewers with a hash
  const land = await ask({
    select: [{ col: 'path' }, { col: 'rate' }, n, w, dv],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.landNamed }]),
    groupBy: true, orderBy: byW, limit: ROW_LIMIT,
  });
  // 4. anonymous views with every dimension (no visitor to count, so they can be grouped together)
  const anon = await ask({
    select: [{ col: 'path' }, { col: 'flags' }, { col: 'rate' }, ...DIMS.map((d) => ({ col: d })), n, w],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.anon }]),
    groupBy: true, orderBy: byW, limit: ROW_LIMIT,
  });
  // 5. the network groups with the most views of one path (the cap)
  const cap = await ask({
    select: [{ col: 'path' }, { col: 'group', as: 'grp' }, n, w],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.named }, { col: 'group', op: '!=', value: '' }]),
    groupBy: true, orderBy: byW, limit: CAP_LIMIT,
  });
  // 6. sources per page (exact views)
  const src = await ask({
    select: [{ col: 'path' }, { col: 'channel' }, n],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.page }, { col: 'rate', value: 1 }]),
    groupBy: true, orderBy: [{ by: 'n', dir: 'DESC' }], limit: SRC_LIMIT,
  });
  // 7. events
  const events = await ask({
    select: [{ col: 'event' }, { col: 'event_key', as: 'ekey' }, { col: 'rate' }, n, w],
    where: [{ col: 'kind', value: 'e' }, { col: 'day', value: day }],
    groupBy: true, orderBy: byW, limit: ROW_LIMIT,
  });
  // 8. visitors per search term
  const terms = await ask({
    select: [{ col: 'event' }, { col: 'event_key', as: 'ekey' }, dv],
    where: [{ col: 'kind', value: 'e' }, { col: 'day', value: day }, { col: 'event', op: 'IN', value: ['search', 'search_none'] }, { col: 'visitor', op: '!=', value: '' }],
    groupBy: true, orderBy: [{ by: 'dv', dir: 'DESC' }], limit: ROW_LIMIT,
  });
  // 9. 404 views
  const nf = await ask({
    select: [{ col: 'path' }, { col: 'rate' }, n, w],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.notfound }]),
    groupBy: true, orderBy: byW, limit: NOTFOUND_KEEP * 2,
  });
  // 10. site-wide visitors
  const site = await ask({
    select: [dv],
    where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.named }, { col: 'rate', value: 1 }]),
  });
  // 11.. one per dimension
  const dimRows = {};
  for (const d of DIMS) {
    dimRows[d] = await ask({
      select: [{ col: d, as: 'k' }, { col: 'rate' }, n, w, dv],
      where: V([{ col: 'flags', op: 'IN', value: FLAG_SETS.named }]),
      groupBy: true, orderBy: byW, limit: ROW_LIMIT,
    });
  }

  // ---- totals, quality, hours (from 1) ----
  const quality = { accepted: 0, bot_ua: 0, flood: 0, bad_body: 0, unknown_event: 0, capped: 0, dnt: 0, consent_accept: 0 };
  const tot = { namedV: 0, namedE: 0, anonV: 0, anonE: 0, landV: 0, landE: 0, nfV: 0, nfE: 0 };
  const eventTot = new Map();
  const hours = new Map();
  let points = 0;
  for (const r of qh) {
    const pts = int(r.n);
    points += pts;
    if (r.kind === 'x') {
      if (REASONS.includes(r.event)) quality[r.event] += pts;
      continue;
    }
    if (r.kind !== 'v' && r.kind !== 'e') continue;
    quality.accepted += pts;
    const exact = r.rate === 1;
    if (r.kind === 'e') {
      const ev = str(r.event);
      if (!ev) continue;
      const t = eventTot.get(ev) || { n: 0, e: 0 };
      if (exact) t.n += int(r.n); else t.e += int(r.w);
      eventTot.set(ev, t);
      continue;
    }
    const flags = typeof r.flags === 'string' ? r.flags : '';
    if (has(flags, 'dnt')) quality.dnt += pts;
    if (has(flags, 'ca')) quality.consent_accept += pts;
    if (has(flags, '404')) {
      if (exact) tot.nfV += int(r.n); else tot.nfE += int(r.w);
      continue;
    }
    const a = anonCombo(flags) ? 'anon' : 'named';
    if (exact) tot[`${a}V`] += int(r.n); else tot[`${a}E`] += int(r.w);
    if (has(flags, 'land')) { if (exact) tot.landV += int(r.n); else tot.landE += int(r.w); }
    if (Number.isInteger(r.hour) && r.hour >= 0 && r.hour <= 23) {
      const h = hours.get(r.hour) || { views: 0, est: 0, rateMax: 1 };
      if (exact) h.views += int(r.n); else h.est += int(r.w);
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
    const page = (p) => {
      let o = pages.get(p);
      if (!o) pages.set(p, (o = { views: 0, est: 0, visitors: 0, entries: 0 }));
      return o;
    };
    let gotNamedV = 0, gotNamedE = 0, gotAnonV = 0, gotAnonE = 0;
    for (const r of named) {
      const p = str(r.path);
      if (!p) continue;
      const o = page(p);
      if (r.rate === 1) { o.views += int(r.n); o.visitors = int(r.dv); gotNamedV += int(r.n); } else { o.est += int(r.w); gotNamedE += int(r.w); }
    }
    for (const r of anon) {
      const p = str(r.path);
      if (!p) continue;
      const o = page(p);
      if (r.rate === 1) {
        o.views += int(r.n);
        gotAnonV += int(r.n);
        if (has(r.flags, 'land')) o.entries += int(r.n);
      } else { o.est += int(r.w); gotAnonE += int(r.w); }
    }
    for (const r of land) {
      const p = str(r.path);
      if (p && r.rate === 1) page(p).entries += int(r.n);
    }
    // the cap
    let capCut = false;
    for (const r of cap) {
      const p = str(r.path);
      const W = int(r.w);
      if (!p || !r.grp || W <= CAP_PER_GROUP) continue;
      let excess = W - CAP_PER_GROUP;
      quality.capped += excess;
      const o = pages.get(p);
      if (!o) continue;
      if (int(r.n) === W) { // every point exact
        const t = Math.min(excess, o.views); o.views -= t; excess -= t;
        o.est = Math.max(0, o.est - excess);
      } else {
        const t = Math.min(excess, o.est); o.est -= t; excess -= t;
        o.views = Math.max(0, o.views - excess);
      }
    }
    if (cap.length >= CAP_LIMIT && int(cap[cap.length - 1].w) > CAP_PER_GROUP) capCut = true;
    if (capCut) console.warn(`stats rollup ${day}: more than ${CAP_LIMIT} network groups over the cap; the capped count is a lower figure`);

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
    // views that did not fit an answer's LIMIT
    const missV = Math.max(0, tot.namedV - gotNamedV) + Math.max(0, tot.anonV - gotAnonV);
    const missE = Math.max(0, tot.namedE - gotNamedE) + Math.max(0, tot.anonE - gotAnonE);
    if (missV || missE) {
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
      let gotV = 0, gotE = 0;
      for (const o of map.values()) { gotV += o.views; gotE += o.est; }
      const list = [...map.entries()].sort((a, b) => (b[1].views + b[1].est) - (a[1].views + a[1].est) || (a[0] < b[0] ? -1 : 1));
      const other = { views: Math.max(0, totV - gotV), est: Math.max(0, totE - gotE) };
      list.forEach(([k, o], i) => {
        if (i < DIM_KEEP && k !== OTHER_KEY) dimOut.push([dim, k, o.views, o.est, o.visitors]);
        else { other.views += o.views; other.est += o.est; }
      });
      if (other.views || other.est) dimOut.push([dim, OTHER_KEY, other.views, other.est, 0]);
    };
    const anonByDim = Object.fromEntries(DIMS.map((d) => [d, new Map()]));
    for (const r of anon) {
      const exact = r.rate === 1;
      for (const d of DIMS) {
        const k = str(r[d]);
        if (k === null) continue;
        const m = anonByDim[d];
        const o = m.get(k) || { views: 0, est: 0 };
        if (exact) o.views += int(r.n); else o.est += int(r.w);
        m.set(k, o);
      }
    }
    for (const d of DIMS) {
      const map = new Map();
      for (const r of dimRows[d]) {
        const k = str(r.k);
        if (k === null) continue;
        const o = map.get(k) || { views: 0, est: 0, visitors: 0 };
        if (r.rate === 1) { o.views += int(r.n); o.visitors = int(r.dv); } else o.est += int(r.w);
        map.set(k, o);
      }
      for (const [k, a] of anonByDim[d]) {
        const o = map.get(k) || { views: 0, est: 0, visitors: 0 };
        o.views += a.views; o.est += a.est;
        map.set(k, o);
      }
      keep(d, map, tot.namedV + tot.anonV, tot.namedE + tot.anonE);
    }
    const landing = new Map();
    for (const r of land) {
      const p = str(r.path);
      if (!p) continue;
      const o = landing.get(p) || { views: 0, est: 0, visitors: 0 };
      if (r.rate === 1) { o.views += int(r.n); o.visitors = int(r.dv); } else o.est += int(r.w);
      landing.set(p, o);
    }
    for (const r of anon) {
      const p = str(r.path);
      if (!p || !has(r.flags, 'land')) continue;
      const o = landing.get(p) || { views: 0, est: 0, visitors: 0 };
      if (r.rate === 1) o.views += int(r.n); else o.est += int(r.w);
      landing.set(p, o);
    }
    keep('landing', landing, tot.landV, tot.landE);
    add('st_dim_day', ['dim', 'key', 'views', 'views_est', 'visitors'], dimOut);

    // ---- events, search terms, 404 pages, site visitors ----
    const evMap = new Map(); // `${kind}\n${key}` -> [kind, key, n, n_est]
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
    const gotEv = new Map();
    for (const r of events) {
      const ev = str(r.event);
      const k0 = str(r.ekey);
      if (!ev || k0 === null) continue;
      const isTerm = ev === 'search' || ev === 'search_none';
      const k = isTerm && !popular.has(`${ev}\n${k0}`) ? RARE_TERMS : k0;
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
      if (mn || me) evAdd(ev, ev === 'search' || ev === 'search_none' ? RARE_TERMS : OTHER_KEY, mn, me);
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
    let nfGotN = 0, nfGotE = 0;
    nfList.forEach(([p, o], i) => {
      nfGotN += o.n; nfGotE += o.e;
      if (i < NOTFOUND_KEEP) evAdd('notfound', p, o.n, o.e);
      else evAdd('notfound', OTHER_PATHS, o.n, o.e);
    });
    if (tot.nfV > nfGotN || tot.nfE > nfGotE) evAdd('notfound', OTHER_PATHS, Math.max(0, tot.nfV - nfGotN), Math.max(0, tot.nfE - nfGotE));
    evAdd('site', 'visitors', int(site[0]?.dv), 0);
    add('st_event_day', ['kind', 'key', 'n', 'n_est'], [...evMap.values()]);

    // ---- hours, quality ----
    add('st_hour', ['hour', 'views', 'views_est', 'rate_max'], [...hours.entries()].sort((a, b) => a[0] - b[0]).map(([h, o]) => [h, o.views, o.est, o.rateMax]));
    add('st_quality_day', ['accepted', 'bot_ua', 'flood', 'bad_body', 'unknown_event', 'capped', 'dnt', 'consent_accept'],
      [[quality.accepted, quality.bot_ua, quality.flood, quality.bad_body, quality.unknown_event, quality.capped, quality.dnt, quality.consent_accept]]);
  }

  stmts.push(jobStatement(env, 'rollup', day, rowCount, at));
  await env.DB.batch(stmts); // one atomic write: the old day stays whole if anything fails
  return { rows: rowCount };
}

// ---------------- rollupPending ----------------

export async function rollupPending(env, now = Date.now()) {
  const last = lastFinalDay(now);
  const first = addDays(last, -(BACK_DAYS - 1));
  const lostBefore = eatDay(now - LOST_AFTER_DAYS * DAY_MS); // days before this are more than 90 days old
  const { results = [] } = await env.DB.prepare(
    "SELECT day, status FROM st_jobs WHERE job = 'rollup' AND (day >= ? OR status = 'failed')",
  ).bind(first).all();
  const done = new Set();
  let lostDue = false;
  for (const r of results) {
    if (r.status === 'done' || r.status === 'lost') done.add(r.day);
    else if (r.status === 'failed' && r.day < lostBefore) lostDue = true;
  }
  const out = { days: [], rows: 0, lost: 0 };
  if (lostDue) {
    const r = await env.DB.prepare(
      "UPDATE st_jobs SET status = 'lost', at = ? WHERE job = 'rollup' AND status = 'failed' AND day < ?",
    ).bind(now, lostBefore).run();
    out.lost = r?.meta?.changes ?? 0;
  }
  const pending = [];
  for (let d = first; d <= last && pending.length < MAX_DAYS_PER_RUN; d = addDays(d, 1)) if (!done.has(d)) pending.push(d);
  for (const day of pending) {
    if (left(env) < DAY_COST + 1) {
      out.waiting = 'budget'; // the rest waits for the next run (not a failure: nothing was started)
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
      await recordJob(env, 'rollup', day, 'failed', { error, at: now });
      break; // the same cause would most likely fail the next day too; the next run tries again
    }
  }
  return out;
}

// ---------------- engage ----------------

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
  const { status, text } = await cfFetchText(env, `${origin}/v1/admin/stats-day?day=${day}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'mayobe-cms' },
  }, 'engage_failed');
  if (status !== 200) throw fail('engage_failed', `status ${status}`);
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
    else if (j.name === 'engage') out.push({ ...j, run: ENGAGE_RUN }, ENGAGE_CATCHUP_JOB);
    else out.push(j);
  }
  return out;
}
