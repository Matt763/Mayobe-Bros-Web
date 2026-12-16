// Cloudflare Web Analytics in the stats cron (Task C3): visits, page views and the three Core Web Vitals (75th
// percentile of the day) of the real visitors' browsers, saved one finished UTC day at a time in st_cwa_day.
//
// This is a SEPARATE source from the counter (Analytics Engine) and from Search Console: Cloudflare's own sampled
// "Adaptive" datasets, counted by its own beacon, so its numbers differ from the counter's and are never added to them.
//
// Cloudflare GraphQL Analytics API, account level (the query is sent to https://api.cloudflare.com/client/v4/graphql):
//   rumPageloadEventsAdaptiveGroups(limit, filter: { siteTag, bot: 0, datetime_geq, datetime_lt })
//       { count  sum { visits }  avg { sampleInterval } }       count = page loads (page views), sum.visits = visits
//   rumWebVitalsEventsAdaptiveGroups(limit, filter: { same })
//       { quantiles { largestContentfulPaintP75  interactionToNextPaintP75  cumulativeLayoutShiftP75 } }
// Names and units were confirmed by the review of the first commit (Cloudflare's changelog 2026-10-13 and a public mirror
// of the introspected schema): LCP and INP in MICROSECONDS (negative = no data), CLS a score, `avg { sampleInterval }`
// on both datasets, and the filter `bot: uint8` (0 = not a likely bot). `bot: 0` is on purpose: the numbers are for real
// visitors. Whether the Cloudflare dashboard's own totals exclude bots is UNVERIFIED: compare one day after the first run.
// Units are converted in ONE place (US_PER_MS). No real answer has been seen.
//
// Sampling: the sample interval of the page-load answer is stored. sampled = 1 when it is above 1 (or the answer left it
// out: the dataset is Adaptive, so unknown is assumed sampled), 0 when it is 1 (every event counted).
//
// Job `cwa` (filled in by withCwaJobs(), like withGscJobs): one UTC day a run, the NEWEST day between the floor and the
// newest day that is not settled: yesterday in UTC (asked from 03:00 UTC, so late beacons have had time), then a forward
// gap from an outage, then older days back 60 days (BACKFILL_DAYS). Cloudflare keeps only about 31 days, so a day older than
// that is answered with HTTP 400 and recorded 'lost' (one run each, never retried); our copy in D1 is the permanent history,
// which is why the job copies every day it can while Cloudflare still has it. Settled = 'done', 'lost' (Cloudflare will not
// answer for a day that is old enough to be outside its window) or 'gave_up'. A day is written in ONE atomic batch (delete +
// insert + st_jobs row). Cost of a run: the plan read (1), two Cloudflare questions (2), the batch (1) = 4, whatever
// BACKFILL_DAYS is (one day a run; the plan read is one statement of at most BACKFILL_DAYS small rows). An EMPTY day costs up
// to 2 more (see below).
//
// What counts as a failure of the DAY (and so towards giving it up after 6 tries): only HTTP 400 that Cloudflare answers
// for a day inside the safe window (the last 28 days). Everything else is about the connection, not the day, and is
// recorded 'failed' with tries unchanged and retried every hour, so a rotated token or a wrong field name can never use
// up the older days: refusals (401/403, no account, GraphQL authorisation), schema and GraphQL errors, timeouts, network
// errors, 5xx and 429. HTTP 400 for a day older than the safe window is 'lost' at once (never retried, never zeros).
// The failure of a day is recorded by the job itself (the cron then reports it but does not write the row).
//
// Empty answers. An answer with no page loads is not stored as "0 visits" on its own: Cloudflare returns an empty list
// for a quiet day, for a site tag that matches nothing, and (seen live on 2026-11-15, 11-20, 12-06 and 12-08, between days
// of 20, 90, 490 and 554 visits) for a day it simply has no events for. So for an empty day the job first reads, in ONE
// statement, the saved days around it and whether any saved day has visits:
//   1. A GAP IN CLOUDFLARE'S DATA: the nearest saved day on EITHER side has GAP_NEIGHBOUR_VISITS (50) or more visits. Both
//      sides are looked at because days are worked newest first: in the daily run the older day is saved and the newer is
//      not yet, in a backfill the newer one is saved first. A real quiet day cannot go from 490 to 0 to 490, so the day is
//      saved with visits and pageviews NULL ("no events recorded", MSG_NO_EVENTS), never 0. A neighbour that is itself
//      "no events recorded" is looked through (up to GAP_REACH days away), so a gap of two or three days is not turned into
//      zeros in the middle; a neighbour that is not saved, or a real count below 50 (a 20, a real 0), says nothing.
//   2. A QUIET PERIOD (neighbours below 50, or not saved): the job looks for proof that the tag has events: a saved day
//      with visits, else ONE wider question (the 7 days ending that day). Proven: 0 is a real 0 (no vitals question is
//      asked). Not proven: failed with MSG_NO_TAG, nothing written.
// When the run's budget is too short for these checks, the day is saved with visits NULL, never 0.
//
// Vitals. The vitals question may fail on its own only in ways that mean "this dataset will not answer" (a schema or
// authorisation error of the dataset, or a 400): the vitals are then NULL and the day's row says so. A refusal of the
// token, a timeout, a network error, 429 or 5xx is NOT stored: nothing is written and the whole day is retried.
// Secrets: CF_API_TOKEN and CF_ACCOUNT_ID are read through credentials() (cf.js); neither, nor the site tag, is ever put
// into an error, a log line or a response: every failure is one of the fixed sentences below.

import { cfFetchText, credentials, GRAPHQL_URL } from './cf.js';
import { failureText, utcDay } from './cron.js';

export const CWA_TZ = 'UTC';
export const CWA_COST = 4;
export const BACKFILL_DAYS = 60; // the newest day and the 59 before it (Cloudflare answers only about the last 31: older ones are 'lost')
export const SAFE_DAYS = 28; // a 400 for a day inside the last 28 days is not "outside the window"
export const DELAY_MS = 3 * 3600e3; // yesterday is asked for from 03:00 UTC
export const RETRY_MS = 3600e3;
export const GIVE_UP_TRIES = 6;
export const PROBE_DAYS = 7;
export const GAP_NEIGHBOUR_VISITS = 50; // an empty day next to a day with this many visits is a gap in Cloudflare's data, not a quiet day
export const GAP_REACH = 3; // how many days away the job looks for such a neighbour (looking through days that are gaps themselves)
export const US_PER_MS = 1000; // Cloudflare's LCP and INP quantiles are in microseconds
export const MSG_REFUSED = 'Cloudflare refused the token for Web Analytics';
export const MSG_NO_TAG = 'The Web Analytics site tag was not found or has no data yet';
export const MSG_OTHER = 'Cloudflare could not answer the Web Analytics question';
export const MSG_UNREACHABLE = 'Cloudflare could not be reached for Web Analytics';
export const MSG_LOST = 'Cloudflare would not answer for this day (outside its window)';
export const MSG_400 = 'Cloudflare answered 400';
export const MSG_NO_VITALS = 'Page speed numbers were not available for this day';
export const MSG_NO_EVENTS = 'No page loads were recorded for this day';
const DAY_MS = 86_400_000;
const SETTLED = new Set(['done', 'lost', 'gave_up']);
const SITE_TAG_RE = /^[0-9a-f]{32}$/;

// ---------------- vitals words ----------------

// Google's Core Web Vitals thresholds: good up to and including the first number, poor above the second.
export const THRESHOLDS = Object.freeze({ lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] });

/** 'good' | 'needs-work' | 'poor' for a metric ('lcp' and 'inp' in ms, 'cls' a score); null in, null out. */
export function vitalStatus(metric, value) {
  const t = THRESHOLDS[metric];
  if (!t || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value <= t[0] ? 'good' : value <= t[1] ? 'needs-work' : 'poor';
}

// ---------------- connection and days ----------------

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The site tag (32 hex characters), or null when it is missing or the placeholder. */
export function cwaSiteTag(env) {
  const v = typeof env?.CWA_SITE_TAG === 'string' ? env.CWA_SITE_TAG.trim().toLowerCase() : '';
  return SITE_TAG_RE.test(v) ? v : null;
}

/** Connected = a usable site tag AND the account id and token the counter already needs. */
export function cwaConnected(env) {
  if (!cwaSiteTag(env)) return false;
  try {
    credentials(env, 'cwa_failed');
    return true;
  } catch {
    return false;
  }
}

/** The newest UTC day the job works on: yesterday, once it has been over for 3 hours. */
export const latestDay = (now) => addDays(utcDay(now - DELAY_MS), -1);
/** The oldest day the job asks for. */
export const floorDay = (now) => addDays(latestDay(now), 1 - BACKFILL_DAYS);
/** Days older than this may be refused by Cloudflare as outside its window; newer ones may not. */
export const safeDay = (now) => addDays(latestDay(now), 1 - SAFE_DAYS);

/** [start, end) of a UTC day as Cloudflare's Time values. */
export function dayBounds(day) {
  return { start: `${day}T00:00:00Z`, end: `${addDays(day, 1)}T00:00:00Z` };
}

// ---------------- the questions ----------------

const FILTER = '{ siteTag: $siteTag, bot: 0, datetime_geq: $start, datetime_lt: $end }';
export const PAGELOAD_QUERY = `query CwaPageloads($accountTag: string!, $siteTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      pages: rumPageloadEventsAdaptiveGroups(limit: 1, filter: ${FILTER}) {
        count
        sum { visits }
        avg { sampleInterval }
      }
    }
  }
}`;
export const VITALS_QUERY = `query CwaVitals($accountTag: string!, $siteTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      vitals: rumWebVitalsEventsAdaptiveGroups(limit: 1, filter: ${FILTER}) {
        quantiles {
          largestContentfulPaintP75
          interactionToNextPaintP75
          cumulativeLayoutShiftP75
        }
      }
    }
  }
}`;

// An error from a Cloudflare question. `kind` says what it is about (see the header): 'refused' (HTTP 401/403, no account),
// 'refused_gql' (a GraphQL authorisation error), 'bad400' (HTTP 400, or a GraphQL error that says the range is too old),
// 'no_tag' (the site tag is unknown), 'dataset' (any other GraphQL error: a schema or dataset problem) and 'transient'
// (timeout, network, 429, 5xx, an answer that is not JSON).
const cwaError = (message, kind, extra = {}) => Object.assign(new Error(message), { kind }, extra);

const TOO_OLD_RE = /older than|too old|time range|exceeds? the (maximum|allowed)|retention|not allowed.*(days|period)|cannot query data/i;

function graphqlProblem(errors) {
  const text = errors.map((e) => `${e?.message || ''} ${e?.extensions?.code || ''}`).join(' ');
  if (/authz|not authorized|unauthorized|does not have access|permission/i.test(text)) return cwaError(MSG_REFUSED, 'refused_gql');
  if (/site ?tag|siteTag/i.test(text) && /not found|unknown|invalid|no such/i.test(text)) return cwaError(MSG_NO_TAG, 'no_tag');
  if (TOO_OLD_RE.test(text)) return cwaError(MSG_400, 'bad400');
  return cwaError(MSG_OTHER, 'dataset');
}

// One GraphQL question over [start, end). Returns the account's object. Fixed sentences only: never the answer's text.
async function ask(env, query, start, end) {
  let account;
  let token;
  try {
    ({ account, token } = credentials(env, 'cwa_failed'));
  } catch {
    throw cwaError(MSG_REFUSED, 'refused');
  }
  let res;
  try {
    res = await cfFetchText(env, GRAPHQL_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
      body: JSON.stringify({ query, variables: { accountTag: account, siteTag: cwaSiteTag(env), start, end } }),
    }, 'cwa_failed');
  } catch (e) {
    if (e?.message === 'budget') throw e;
    throw cwaError(MSG_UNREACHABLE, 'transient');
  }
  const { status, text } = res;
  if (status === 401 || status === 403) throw cwaError(MSG_REFUSED, 'refused');
  if (status === 400) {
    if (/site ?tag/i.test(text) && /not found|unknown|invalid/i.test(text)) throw cwaError(MSG_NO_TAG, 'no_tag');
    throw cwaError(MSG_400, 'bad400');
  }
  if (status !== 200) throw cwaError(`Cloudflare answered ${status}`, 'transient');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw cwaError(MSG_OTHER, 'transient');
  }
  if (Array.isArray(body?.errors) && body.errors.length) throw graphqlProblem(body.errors);
  const accounts = body?.data?.viewer?.accounts;
  // a token without access to the account (or a wrong account id) gets no account back
  if (!Array.isArray(accounts) || !accounts.length) throw cwaError(MSG_REFUSED, 'refused');
  return accounts[0];
}

const count = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw cwaError(MSG_OTHER, 'dataset');
  return Math.round(n);
};

/**
 * The page-load group of the answer -> { visits, pageviews, empty, interval }. `empty` = no group, or a group with no
 * page loads: Cloudflare recorded nothing (a quiet day or a tag that matches nothing; the caller tells them apart).
 * interval is Cloudflare's average sample interval, or null when the answer did not carry a usable one.
 */
export function pageloadsOf(acc) {
  const g = Array.isArray(acc?.pages) ? acc.pages[0] : null;
  if (!g) return { visits: 0, pageviews: 0, empty: true, interval: null };
  const visits = count(g.sum?.visits ?? 0);
  const pageviews = count(g.count ?? 0);
  const i = g.avg?.sampleInterval;
  return { visits, pageviews, empty: visits === 0 && pageviews === 0, interval: typeof i === 'number' && Number.isFinite(i) && i > 0 ? i : null };
}

/** The vitals group -> { lcp, inp, cls }: ms, ms, score; a missing or negative ("no data") value is null, never 0. */
export function vitalsOf(acc) {
  const q = (Array.isArray(acc?.vitals) ? acc.vitals[0] : null)?.quantiles;
  const time = (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
    return Math.round((v / US_PER_MS) * 10) / 10;
  };
  const score = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 10000) / 10000 : null);
  return { lcp: time(q?.largestContentfulPaintP75), inp: time(q?.interactionToNextPaintP75), cls: score(q?.cumulativeLayoutShiftP75) };
}

// bump = how much `tries` grows: 1 for a success, a lost day and a failure of the day; 0 for a failure that is not about the day.
const upsertJob = (env, day, status, rows, at, error, bump = 1) => env.DB.prepare(
  `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, ?, ?, ?, ?, ?)
   ON CONFLICT (job, day) DO UPDATE SET status = excluded.status, tries = st_jobs.tries + excluded.tries,
     rows = CASE WHEN excluded.status = 'done' THEN excluded.rows ELSE st_jobs.rows END, at = excluded.at, error = excluded.error`,
).bind(day, status, bump, rows, at, error);

// The saved days within GAP_REACH of `day` and whether ANY saved day has visits, in ONE D1 statement (the second part of the
// union is the marker row 'seen', present only when some saved day has visits). Returns { rows: [{ day, visits }], proven }.
const AROUND_SQL = `SELECT day, visits FROM st_cwa_day WHERE day >= ? AND day <= ? AND day <> ?
  UNION ALL SELECT 'seen', 1 WHERE EXISTS (SELECT 1 FROM st_cwa_day WHERE visits > 0)`;

async function savedAround(env, day) {
  const { results } = await env.DB.prepare(AROUND_SQL).bind(addDays(day, -GAP_REACH), addDays(day, GAP_REACH), day).all();
  const all = results ?? [];
  const rows = all.filter((r) => r.day !== 'seen');
  return { rows, proven: rows.length !== all.length };
}

/**
 * Is an empty `day` a gap in Cloudflare's data? True when the nearest SAVED day on either side has GAP_NEIGHBOUR_VISITS or
 * more visits. A saved neighbour whose visits are NULL ("no events recorded") is looked through, up to GAP_REACH days away;
 * a neighbour that is not saved, or has a real count below the threshold (a quiet period, a real 0), says nothing for that side.
 */
export function gapNextTo(rows, day) {
  const by = new Map(rows.map((r) => [r.day, r.visits]));
  for (const dir of [-1, 1]) {
    for (let i = 1; i <= GAP_REACH; i++) {
      const v = by.get(addDays(day, dir * i));
      if (v === undefined) break; // not saved: nothing to learn from this side
      if (typeof v !== 'number') continue; // itself "no events recorded" (NULL): look one day further
      if (v >= GAP_NEIGHBOUR_VISITS) return true;
      break; // a real count below the threshold: a quiet period
    }
  }
  return false;
}

const SWALLOW = new Set(['dataset', 'refused_gql', 'bad400', 'no_tag']); // the vitals dataset will not answer: NULL, with a note

/**
 * Fetches one UTC day and writes it, idempotently, in one batch with its st_jobs row (see the header for the rules on
 * empty days and on the vitals question). Returns 1.
 */
export async function storeDay(env, day, now) {
  const { start, end } = dayBounds(day);
  const pages = pageloadsOf(await ask(env, PAGELOAD_QUERY, start, end));
  let { visits, pageviews } = pages;
  let vitals = { lcp: null, inp: null, cls: null };
  let note = null;
  if (pages.empty) {
    // evidence + probe + batch: enough budget left? else the day is "no events recorded" (NULL), never a guessed 0
    const room = env.STATS_SUBREQ ? env.STATS_SUBREQ.left() : Infinity;
    if (room >= 3) {
      const around = await savedAround(env, day);
      if (gapNextTo(around.rows, day)) {
        // a gap in Cloudflare's data between two busy days (see the header): no events recorded, never 0
        visits = null;
        pageviews = null;
        note = MSG_NO_EVENTS;
      } else {
        let proven = around.proven;
        if (!proven) {
          const wide = await ask(env, PAGELOAD_QUERY, `${addDays(day, 1 - PROBE_DAYS)}T00:00:00Z`, end);
          proven = !pageloadsOf(wide).empty;
        }
        if (!proven) throw cwaError(MSG_NO_TAG, 'no_tag');
      }
    } else {
      visits = null;
      pageviews = null;
      note = MSG_NO_EVENTS;
    }
  } else {
    try {
      vitals = vitalsOf(await ask(env, VITALS_QUERY, start, end));
    } catch (e) {
      if (!SWALLOW.has(e?.kind)) throw e; // a refusal of the token, a timeout, 429, 5xx: the day is retried, nothing is stored
      note = MSG_NO_VITALS;
    }
  }
  const sampled = pages.interval === null || pages.interval > 1 ? 1 : 0;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM st_cwa_day WHERE day = ?').bind(day),
    env.DB.prepare('INSERT INTO st_cwa_day (day, visits, pageviews, lcp_p75, inp_p75, cls_p75, sampled, sample_interval) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(day, visits, pageviews, vitals.lcp, vitals.inp, vitals.cls, sampled, pages.interval),
    upsertJob(env, day, 'done', 1, now, note),
  ]);
  return 1;
}

// ---------------- the day job ----------------

const plans = new WeakMap(); // the run's env -> the plan due() made, so run() does not ask again

/**
 * What to do now: { day, kind: 'target' | 'backfill', tries } or null (nothing left, or waiting an hour after a
 * failure). The day is the NEWEST one between the floor and the newest day that is not settled, so a day missed in an
 * outage is refilled before older days. One D1 read (at most BACKFILL_DAYS small rows).
 */
export async function planDay(env, now) {
  const target = latestDay(now);
  const floor = floorDay(now);
  const { results } = await env.DB.prepare("SELECT day, status, at, tries FROM st_jobs WHERE job = 'cwa' AND day BETWEEN ? AND ?").bind(floor, target).all();
  const byDay = new Map(results.map((r) => [r.day, r]));
  for (let d = target; d >= floor; d = addDays(d, -1)) {
    const r = byDay.get(d);
    if (r && SETTLED.has(r.status)) continue;
    if (r && now - r.at < RETRY_MS) return null;
    return { day: d, kind: d === target ? 'target' : 'backfill', tries: r?.tries ?? 0 };
  }
  return null;
}

const cwaDue = async (env, now) => {
  if (!cwaConnected(env)) return false;
  const plan = await planDay(env, now);
  if (plan) plans.set(env, plan);
  return plan !== null;
};

/** What a failure of a day becomes: { status, text, bump } (see the header: only a 400 inside the window counts). */
export function classify(e, day, now, tries, env) {
  if (e?.kind === 'bad400') {
    if (day < safeDay(now)) return { status: 'lost', text: MSG_LOST, bump: 1 };
    return { status: tries + 1 >= GIVE_UP_TRIES ? 'gave_up' : 'failed', text: MSG_400, bump: 1 };
  }
  return { status: 'failed', text: failureText(e, env), bump: 0 };
}

async function cwaRun(env, now) {
  const plan = plans.get(env) ?? (await planDay(env, now));
  if (!plan) return { rows: 0 };
  try {
    return { rows: await storeDay(env, plan.day, now), day: plan.day };
  } catch (e) {
    if (e?.message === 'budget') throw e;
    // the failure is written on ITS day (the newest day's row is never overwritten by an older day's failure)
    const c = classify(e, plan.day, now, plan.tries, env);
    if (c.status !== 'lost') console.error(`stats cwa: day ${plan.day} failed: ${c.text}`);
    await upsertJob(env, plan.day, c.status, 0, now, c.text, c.bump).run();
    return c.status === 'lost' ? { rows: 0, day: plan.day } : { rows: 0, day: plan.day, failed: c.text };
  }
}

/** The cron's job list with the Cloudflare Web Analytics job filled in (for index.js and tests): base = cron.js JOBS. */
export function withCwaJobs(base) {
  return base.map((j) => (j.name === 'cwa' ? { ...j, cost: CWA_COST, record: false, dayOf: (now) => latestDay(now), due: cwaDue, run: cwaRun } : j));
}

// For the breakdown job (cwa-dims.js), which asks the same account and site tag with the same filter.
export { ask as cwaAsk, cwaError, count as cwaCount, FILTER as CWA_FILTER };
