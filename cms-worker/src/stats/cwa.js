// Cloudflare Web Analytics in the stats cron (Task C3): visits, page views and the three Core Web Vitals (75th
// percentile of the day) of the real visitors' browsers, saved one finished UTC day at a time in st_cwa_day.
//
// This is a SEPARATE source from the counter (Analytics Engine) and from Search Console: Cloudflare's own sampled
// "Adaptive" datasets, counted by its own beacon, so its numbers differ from the counter's and are never added to them.
//
// Cloudflare GraphQL Analytics API, account level (the query is sent to https://api.cloudflare.com/client/v4/graphql):
//   rumPageloadEventsAdaptiveGroups(limit, filter: { siteTag, datetime_geq, datetime_lt })  { count  sum { visits } }
//       count = page loads (page views), sum.visits = visits.
//   rumWebVitalsEventsAdaptiveGroups(limit, filter: { siteTag, datetime_geq, datetime_lt }) { quantiles {
//       largestContentfulPaintP75  interactionToNextPaintP75  cumulativeLayoutShiftP75 } }
// VERIFICATION STATUS (see the task report): the dataset names, the siteTag / datetime filters, `count`, and the
// "P75" quantile naming pattern with LCP/INP in MICROSECONDS and a NEGATIVE value meaning "no data" are confirmed by
// Cloudflare's changelog (2026-10-13 sub-parts post: datasets, percentiles P25..P999, microseconds, negative = n/a) and
// by two public implementations; `sum { visits }` and the exact quantile field names are NOT in any page I could read
// from Cloudflare itself, and no real answer was seen. If a name is wrong, Cloudflare answers with a GraphQL error: the
// page-load question's error fails the day (recorded, plain sentence, retried hourly); the vitals question's error
// leaves the day's three vitals NULL and says so in the day's st_jobs row. Nothing is ever stored as 0 for it.
// Units are converted in ONE place (US_PER_MS) so a wrong guess is one constant.
//
// The API's own sampling: the Adaptive datasets are sampled by design (Cloudflare's "Sampling" page: nodes with
// "Adaptive" in the name are sampled and scaled up), so every row is stored with sampled = 1.
//
// Job `cwa` (filled in by withCwaJobs(), like withGscJobs): one UTC day a run, the NEWEST day between the floor and the
// newest day that is not settled: yesterday in UTC (an hour after midnight, so the day is closed), then a forward gap
// from an outage, then older days back 30 days. Settled = 'done', 'lost' (Cloudflare refused the date: 400 or a
// "too old" answer) or 'gave_up' (failed 6 times). A day is written in ONE atomic batch (delete + insert + st_jobs row).
// Cost of a run: the plan read (1), two Cloudflare questions (2), the batch (1) = 4.
// Secrets: CF_API_TOKEN and CF_ACCOUNT_ID are read through credentials() (cf.js); neither, nor the site tag, is ever put
// into an error, a log line or a response: every failure is one of the fixed sentences below.

import { cfFetchText, credentials, GRAPHQL_URL } from './cf.js';
import { failureText, utcDay } from './cron.js';

export const CWA_TZ = 'UTC';
export const CWA_COST = 4;
export const BACKFILL_DAYS = 30; // the newest day and the 29 before it
export const DELAY_MS = 3600e3; // yesterday is asked for an hour after it ended
export const RETRY_MS = 3600e3;
export const GIVE_UP_TRIES = 6;
export const US_PER_MS = 1000; // Cloudflare's LCP and INP quantiles are in microseconds
export const MSG_REFUSED = 'Cloudflare refused the token for Web Analytics';
export const MSG_NO_TAG = 'The Web Analytics site tag was not found';
export const MSG_OTHER = 'Cloudflare could not answer the Web Analytics question';
export const MSG_LOST = "Cloudflare would not answer for this day (outside its window)";
export const MSG_NO_VITALS = 'Page speed numbers were not available for this day';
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

/** The newest UTC day the job works on: yesterday, once it has been over for an hour. */
export const latestDay = (now) => addDays(utcDay(now - DELAY_MS), -1);
/** The oldest day the job asks for. */
export const floorDay = (now) => addDays(latestDay(now), 1 - BACKFILL_DAYS);

/** [start, end) of a UTC day as Cloudflare's Time values. */
export function dayBounds(day) {
  return { start: `${day}T00:00:00Z`, end: `${addDays(day, 1)}T00:00:00Z` };
}

// ---------------- the questions ----------------

const FILTER = '{ siteTag: $siteTag, datetime_geq: $start, datetime_lt: $end }';
export const PAGELOAD_QUERY = `query CwaPageloads($accountTag: string!, $siteTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      pages: rumPageloadEventsAdaptiveGroups(limit: 1, filter: ${FILTER}) {
        count
        sum { visits }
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

// An error from a Cloudflare question. status = the HTTP status (0 for a GraphQL error inside a 200); status 400 means
// "Cloudflare will not answer for this date"; fatal = the credential or the site tag is wrong: stop, never "no vitals".
const cwaError = (message, status, extra = {}) => Object.assign(new Error(message), { status }, extra);

const TOO_OLD_RE = /older than|too old|time range|exceeds? the (maximum|allowed)|retention|not allowed.*(days|period)|cannot query data/i;

function graphqlProblem(errors) {
  const text = errors.map((e) => `${e?.message || ''} ${e?.extensions?.code || ''}`).join(' ');
  if (/authz|not authorized|unauthorized|does not have access|permission/i.test(text)) return cwaError(MSG_REFUSED, 403, { fatal: true });
  if (/site ?tag|siteTag/i.test(text) && /not found|unknown|invalid|no such/i.test(text)) return cwaError(MSG_NO_TAG, 404, { fatal: true });
  if (TOO_OLD_RE.test(text)) return cwaError(MSG_LOST, 400);
  return cwaError(MSG_OTHER, 200);
}

// One GraphQL question for one day. Returns the account's object. Fixed sentences only: never the answer's text.
async function ask(env, query, day) {
  const { account, token } = credentials(env, 'cwa_failed');
  const { start, end } = dayBounds(day);
  const { status, text } = await cfFetchText(env, GRAPHQL_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
    body: JSON.stringify({ query, variables: { accountTag: account, siteTag: cwaSiteTag(env), start, end } }),
  }, 'cwa_failed');
  if (status === 401 || status === 403) throw cwaError(MSG_REFUSED, status, { fatal: true });
  if (status === 400) {
    if (/site ?tag/i.test(text) && /not found|unknown|invalid/i.test(text)) throw cwaError(MSG_NO_TAG, 400, { fatal: true });
    throw cwaError(MSG_LOST, 400);
  }
  if (status !== 200) throw cwaError(`Cloudflare answered ${status}`, status);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw cwaError(MSG_OTHER, 200);
  }
  if (Array.isArray(body?.errors) && body.errors.length) throw graphqlProblem(body.errors);
  const accounts = body?.data?.viewer?.accounts;
  // a token without access to the account (or a wrong account id) gets no account back
  if (!Array.isArray(accounts) || !accounts.length) throw cwaError(MSG_REFUSED, 403, { fatal: true });
  return accounts[0];
}

const count = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw cwaError(MSG_OTHER, 200);
  return Math.round(n);
};

/** The page-load group of the answer -> { visits, pageviews }. No group = Cloudflare saw no page loads that day (0). */
export function pageloadsOf(acc) {
  const g = Array.isArray(acc?.pages) ? acc.pages[0] : null;
  if (!g) return { visits: 0, pageviews: 0 };
  return { visits: count(g.sum?.visits ?? 0), pageviews: count(g.count ?? 0) };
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

const upsertJob = (env, day, status, rows, at, error) => env.DB.prepare(
  `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES ('cwa', ?, ?, 1, ?, ?, ?)
   ON CONFLICT (job, day) DO UPDATE SET status = excluded.status, tries = st_jobs.tries + 1,
     rows = CASE WHEN excluded.status = 'done' THEN excluded.rows ELSE st_jobs.rows END, at = excluded.at, error = excluded.error`,
).bind(day, status, rows, at, error);

/**
 * Fetches one UTC day and writes it, idempotently, in one batch with its st_jobs row. The page-load question must
 * succeed; the vitals question may fail on its own (then the vitals are NULL and the row says so). Returns 1.
 */
export async function storeDay(env, day, now) {
  const pages = pageloadsOf(await ask(env, PAGELOAD_QUERY, day));
  let vitals = { lcp: null, inp: null, cls: null };
  let note = null;
  try {
    vitals = vitalsOf(await ask(env, VITALS_QUERY, day));
  } catch (e) {
    if (e?.fatal || e?.message === 'budget') throw e;
    note = MSG_NO_VITALS;
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM st_cwa_day WHERE day = ?').bind(day),
    env.DB.prepare('INSERT INTO st_cwa_day (day, visits, pageviews, lcp_p75, inp_p75, cls_p75, sampled) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .bind(day, pages.visits, pages.pageviews, vitals.lcp, vitals.inp, vitals.cls),
    upsertJob(env, day, 'done', 1, now, note),
  ]);
  return 1;
}

// ---------------- the day job ----------------

const plans = new WeakMap(); // the run's env -> the plan due() made, so run() does not ask again

/**
 * What to do now: { day, kind: 'target' | 'backfill', tries } or null (nothing left, or waiting an hour after a
 * failure). The day is the NEWEST one between the floor and the newest day that is not settled, so a day missed in an
 * outage is refilled before older days. One D1 read (at most 30 small rows).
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

async function cwaRun(env, now) {
  const plan = plans.get(env) ?? (await planDay(env, now));
  if (!plan) return { rows: 0 };
  if (plan.kind === 'target') return { rows: await storeDay(env, plan.day, now), day: plan.day }; // a failure is recorded by the cron
  try {
    return { rows: await storeDay(env, plan.day, now), day: plan.day };
  } catch (e) {
    if (e?.message === 'budget') throw e;
    // an older day failed: say so on ITS day and let the newest day's row stand (the cron would overwrite it)
    const error = failureText(e, env);
    console.error(`stats cwa: day ${plan.day} failed: ${error}`);
    const status = e?.status === 400 ? 'lost' : plan.tries + 1 >= GIVE_UP_TRIES ? 'gave_up' : 'failed';
    await upsertJob(env, plan.day, status, 0, now, status === 'lost' ? MSG_LOST : error).run();
    return { rows: 0, day: plan.day };
  }
}

/** The cron's job list with the Cloudflare Web Analytics job filled in (for index.js and tests): base = cron.js JOBS. */
export function withCwaJobs(base) {
  return base.map((j) => (j.name === 'cwa' ? { ...j, cost: CWA_COST, record: false, dayOf: (now) => latestDay(now), due: cwaDue, run: cwaRun } : j));
}

