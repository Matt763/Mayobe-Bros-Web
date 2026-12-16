// Cloudflare Web Analytics breakdowns in the stats cron: for every finished UTC day, the pages, referrers, countries, device
// types and browsers Cloudflare saw (visits and page loads each), saved in st_cwa_dim_day (migration 0022).
//
// Why: Cloudflare keeps only about 31 days of Web Analytics, and the counter (our own, Analytics Engine) is new. Until the
// counter has its own history the app shows what Cloudflare saw, and this copy in D1 is the permanent record. It is the same
// SEPARATE, sampled source as st_cwa_day (cwa.js): real visitors only (bot = 0), never added to the counter's numbers.
//
// The question is the one cwa.js already asks (same account, site tag, bot = 0 filter, one UTC day) with `dimensions { x }`
// added and `orderBy: [count_DESC]`, five groups in one request:
//   page      requestPath         referrer  refererHost        country  countryName
//   device    deviceType          browser   userAgentBrowser
// These field names come from Cloudflare's published schema as quoted by third parties and were NOT seen in a live answer
// from this account (the first real run is the test: see the owner checklist). When Cloudflare refuses the combined question
// with a schema ('dataset') error the job asks again one dimension at a time and saves the dimensions that answer; a
// dimension that will not answer has no rows that day and is named in the day's st_jobs note. It never touches st_cwa_day,
// so the daily totals cannot be broken by this job.
//
// Rows per day: the top N of each dimension (DIM_TOP: page 50, referrer 30, country 30, device 10, browser 15) and one
// '(other)' row = the day's page loads (st_cwa_day.pageviews) minus the kept ones (never negative), visits NULL (it cannot
// be worked out). visits of a page overlap (a visit that read three pages is in all three), so they do not add up to the
// day's visits; views do.
//
// Job `cwa_dims` (withCwaDimsJobs()): one day a run, the NEWEST finished UTC day whose `cwa` row is 'done' and that has no
// settled `cwa_dims` row, so it follows the day job and never asks Cloudflare for a day cwa already found outside its window
// ('lost' / 'gave_up' days are skipped). A day with no page loads (NULL or 0 in st_cwa_day) needs no question: it is marked
// done with the note MSG_NO_EVENTS. Cost: the plan read (1) + the question (1) + the batch (1) = 3; the one-dimension-at-a-time
// fallback adds up to 5 (it starts only when the run's budget has room for all of them and the batch, else the run ends
// with 'budget' and the day waits for the next run). A day is written in ONE atomic batch (delete + insert + st_jobs row).
// Failures: like cwa.js, only a 400 inside the safe window counts toward giving a day up (6 tries); anything else (refusals,
// timeouts, 5xx, 429, "no dimension answered") is recorded 'failed' with tries unchanged and retried every hour. Secrets are
// never in an error: every message is one of the fixed sentences of cwa.js or below.

import { cwaAsk, cwaError, cwaCount, CWA_FILTER, cwaConnected, latestDay, floorDay, safeDay, dayBounds, RETRY_MS, GIVE_UP_TRIES, MSG_LOST, MSG_400, MSG_NO_EVENTS, MSG_OTHER } from './cwa.js';
import { failureText } from './cron.js';

export const DIMS_JOB = 'cwa_dims';
export const DIMS_COST = 3;
export const OTHER_KEY = '(other)';
export const DIM_FIELDS = Object.freeze({ page: 'requestPath', referrer: 'refererHost', country: 'countryName', device: 'deviceType', browser: 'userAgentBrowser' });
export const DIM_NAMES = Object.freeze(Object.keys(DIM_FIELDS));
export const DIM_TOP = Object.freeze({ page: 50, referrer: 30, country: 30, device: 10, browser: 15 });
export const KEY_MAX = 300;
export const MSG_DIMS_NONE = 'Cloudflare would not give any of the breakdowns';
export const MSG_DIMS_PARTIAL = 'Not available from Cloudflare';
export const MSG_DIMS_EMPTY = 'Cloudflare gave no breakdown for this day';
const SETTLED = new Set(['done', 'lost', 'gave_up']);
// control characters, line and paragraph separators, zero-width and bidi controls, the byte order mark
const HIDDEN = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2069\\ufeff]', 'g');

// ---------------- the question ----------------

const group = (name) => `${name}: rumPageloadEventsAdaptiveGroups(limit: ${DIM_TOP[name]}, orderBy: [count_DESC], filter: ${CWA_FILTER}) {
        count
        sum { visits }
        dimensions { ${DIM_FIELDS[name]} }
      }`;

/** The GraphQL question for the named dimensions (all five by default), over one [start, end) day. */
export const dimsQuery = (names = DIM_NAMES) => `query CwaDims($accountTag: string!, $siteTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      ${names.map(group).join('\n      ')}
    }
  }
}`;

// ---------------- reading the answer ----------------

/** A key as it is stored: text without hidden or control characters, at most KEY_MAX; null/undefined = ''; other types = null (skip). */
export function cleanKey(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
  if (s === null) return null;
  return s.replace(HIDDEN, '').slice(0, KEY_MAX);
}

/**
 * One dimension of the answer -> [[key, visits, views]], most page loads first, at most DIM_TOP of them, plus an '(other)' row
 * (visits NULL) for the page loads below them when `total` (the day's page loads) is known. Throws a 'dataset' error when
 * the answer does not have the dimension or its groups are not in the shape this code reads.
 */
export function dimRows(acc, dim, total) {
  const list = acc?.[dim];
  if (!Array.isArray(list)) throw cwaError(MSG_OTHER, 'dataset');
  const field = DIM_FIELDS[dim];
  const map = new Map();
  for (const g of list) {
    if (!g || typeof g !== 'object' || !g.dimensions || typeof g.dimensions !== 'object' || !(field in g.dimensions)) throw cwaError(MSG_OTHER, 'dataset');
    const key = cleanKey(g.dimensions[field]);
    if (key === null) continue;
    const o = map.get(key) || { visits: 0, views: 0 };
    o.visits += cwaCount(g.sum?.visits ?? 0);
    o.views += cwaCount(g.count ?? 0);
    map.set(key, o);
  }
  const rows = [...map.entries()]
    .filter(([key]) => key !== OTHER_KEY) // a real key can never be the name of the remainder row
    .sort((a, b) => b[1].views - a[1].views || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, DIM_TOP[dim])
    .map(([key, o]) => [key, o.visits, o.views]);
  if (typeof total === 'number' && Number.isFinite(total)) {
    const rest = Math.max(0, total - rows.reduce((s, r) => s + r[2], 0));
    if (rest > 0) rows.push([OTHER_KEY, null, rest]);
  }
  return rows;
}

// ---------------- st_jobs ----------------

// The cwa_dims row of a day. bump = how much `tries` grows: 1 for a success and a failure of the day, 0 for a failure that is not about the day.
const upsertJob = (env, day, status, rows, at, error, bump = 1) => env.DB.prepare(
  `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('${DIMS_JOB}', ?, ?, ?, ?, ?, ?)
   ON CONFLICT (job, day) DO UPDATE SET status = excluded.status, tries = st_jobs.tries + excluded.tries,
     rows = CASE WHEN excluded.status = 'done' THEN excluded.rows ELSE st_jobs.rows END, at = excluded.at, error = excluded.error`,
).bind(day, status, bump, rows, at, error);

// ---------------- one day ----------------

// Asks the five dimensions (one question; if Cloudflare refuses it for its schema, one by one). Returns { got: Map(dim -> rows),
// failed: [dims that would not answer] }. Anything but a schema ('dataset') problem is thrown: the day is retried, nothing stored.
async function askDay(env, start, end, total) {
  const got = new Map();
  const failed = [];
  let acc = null;
  try {
    acc = await cwaAsk(env, dimsQuery(), start, end);
  } catch (e) {
    if (e?.kind !== 'dataset') throw e;
  }
  if (acc) {
    for (const d of DIM_NAMES) {
      try {
        got.set(d, dimRows(acc, d, total));
      } catch (e) {
        if (e?.kind !== 'dataset') throw e;
        failed.push(d);
      }
    }
    return { got, failed };
  }
  // the combined question was refused for the schema: ask for one dimension at a time, but only with room for all of them
  // and the batch (a half-asked day is not worth a partial budget: it waits for the next run)
  const room = env.STATS_SUBREQ ? env.STATS_SUBREQ.left() : Infinity;
  if (room < DIM_NAMES.length + 1) throw new Error('budget');
  for (const d of DIM_NAMES) {
    try {
      got.set(d, dimRows(await cwaAsk(env, dimsQuery([d]), start, end), d, total));
    } catch (e) {
      if (e?.kind !== 'dataset') throw e;
      failed.push(d);
    }
  }
  return { got, failed };
}

/**
 * Fetches one UTC day's breakdowns and writes them, idempotently, in one batch with the day's st_jobs row. `total` = the day's
 * page loads from st_cwa_day (NULL or 0: nothing to ask, the day is marked done with MSG_NO_EVENTS). Returns the rows written.
 */
export async function storeDims(env, day, total, now) {
  if (typeof total !== 'number' || total <= 0) {
    await env.DB.batch([env.DB.prepare('DELETE FROM st_cwa_dim_day WHERE day = ?').bind(day), upsertJob(env, day, 'done', 0, now, MSG_NO_EVENTS)]);
    return 0;
  }
  const { start, end } = dayBounds(day);
  const { got, failed } = await askDay(env, start, end, total);
  if (got.size === 0) throw cwaError(MSG_DIMS_NONE, 'dataset'); // nothing answered: retried every hour, never recorded as done
  const rows = [];
  for (const [dim, list] of got) for (const [key, visits, views] of list) rows.push([dim, key, visits, views]);
  const note = failed.length ? `${MSG_DIMS_PARTIAL}: ${failed.join(', ')}` : rows.length === 0 ? MSG_DIMS_EMPTY : null;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM st_cwa_dim_day WHERE day = ?').bind(day),
    env.DB.prepare(
      "INSERT INTO st_cwa_dim_day (day, dim, key, visits, views) SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?)",
    ).bind(day, JSON.stringify(rows)),
    upsertJob(env, day, 'done', rows.length, now, note),
  ]);
  return rows.length;
}

// ---------------- the day job ----------------

const plans = new WeakMap(); // the run's env -> the plan due() made, so run() does not ask again

// The days the day job has finished (or not), the breakdown's own row and the day's page loads, in ONE statement of at most
// BACKFILL_DAYS small rows.
const PLAN_SQL = `SELECT j.day AS day, j.status AS cs, d.pageviews AS pv, k.status AS ks, k.at AS kat, k.tries AS ktries
  FROM st_jobs j LEFT JOIN st_cwa_day d ON d.day = j.day LEFT JOIN st_jobs k ON k.job = '${DIMS_JOB}' AND k.day = j.day
  WHERE j.job = 'cwa' AND j.day BETWEEN ? AND ? ORDER BY j.day DESC`;

/**
 * What to do now: { day, total, tries } or null (nothing left, or waiting an hour after a failure). The day is the NEWEST one
 * whose day job is 'done' and whose breakdown is not settled.
 */
export async function planDims(env, now) {
  const { results } = await env.DB.prepare(PLAN_SQL).bind(floorDay(now), latestDay(now)).all();
  for (const r of results ?? []) {
    if (r.cs !== 'done') continue; // not saved yet (cwa will come to it) or outside Cloudflare's window: nothing to break down
    if (SETTLED.has(r.ks)) continue;
    if (r.ks && now - r.kat < RETRY_MS) return null;
    return { day: r.day, total: typeof r.pv === 'number' ? r.pv : null, tries: r.ktries ?? 0 };
  }
  return null;
}

const dimsDue = async (env, now) => {
  if (!cwaConnected(env)) return false;
  const plan = await planDims(env, now);
  if (plan) plans.set(env, plan);
  return plan !== null;
};

/** What a failure of a day becomes: { status, text, bump } (only a 400 inside the safe window counts toward giving the day up). */
export function classifyDims(e, day, now, tries, env) {
  if (e?.kind === 'bad400') {
    if (day < safeDay(now)) return { status: 'lost', text: MSG_LOST, bump: 1 };
    return { status: tries + 1 >= GIVE_UP_TRIES ? 'gave_up' : 'failed', text: MSG_400, bump: 1 };
  }
  return { status: 'failed', text: failureText(e, env), bump: 0 };
}

async function dimsRun(env, now) {
  const plan = plans.get(env) ?? (await planDims(env, now));
  if (!plan) return { rows: 0 };
  try {
    return { rows: await storeDims(env, plan.day, plan.total, now), day: plan.day };
  } catch (e) {
    if (e?.message === 'budget') throw e;
    const c = classifyDims(e, plan.day, now, plan.tries, env);
    if (c.status !== 'lost') console.error(`stats cwa_dims: day ${plan.day} failed: ${c.text}`);
    await upsertJob(env, plan.day, c.status, 0, now, c.text, c.bump).run();
    return c.status === 'lost' ? { rows: 0, day: plan.day } : { rows: 0, day: plan.day, failed: c.text };
  }
}

/** The cron's job list with the Cloudflare breakdown job filled in (for index.js and tests): base = cron.js JOBS. */
export function withCwaDimsJobs(base) {
  return base.map((j) => (j.name === DIMS_JOB ? { ...j, cost: DIMS_COST, record: false, dayOf: (now) => latestDay(now), due: dimsDue, run: dimsRun } : j));
}
