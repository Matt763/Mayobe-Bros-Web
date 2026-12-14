// Google Search Console in the stats cron (Task C1): clicks, impressions and positions per page and per wording, saved
// one finished day at a time (so the history goes beyond what the screens could ask Google for later), and the last
// URL Inspection answer of each article (is it on Google?).
//
// Jobs (filled into the list by withGscJobs(), like withRollupJobs in rollup.js; cron.js names them):
//   gsc      Once a day: Search Console day (today in Pacific Time minus 3 days: Google's own delay). When that day is
//            done, one OLDER day per run (the day before the oldest stored one) until 16 months are stored. Each day is
//            written in ONE atomic batch (delete the day, insert it, the st_jobs 'gsc' row, prune days older than 16
//            months), so a killed run leaves nothing half and a rerun gives the same rows. Cost of a run: the plan read
//            (1), the token (1), two Search Console questions (2) and the batch (1).
//   inspect  URL Inspection of the live articles: the ones never checked, then the oldest checked, never a URL
//            checked in the last 7 days, at most 40 a run AND at most what the run's subrequest budget still allows
//            (one question per URL: the 40 of the plan only fits while the earlier jobs are idle; the next run goes on).
//            The day's st_jobs row says 'complete' when nothing is left to check, and the job sleeps until the next day.
// Search Console's days are Pacific Time (America/Los_Angeles); tz says so in every answer and the app labels it.
// A 403 (the service account or the signed-in person is not a user of the property) is recorded as 'failed' with a
// plain sentence and no rows; a failed day waits an hour before it is tried again.
// Never logged or stored: tokens, keys, the answers' raw text. No dependencies.

import { googleToken, googleKind, googleFetch, GSC_SCOPE, KIND_SA } from './google.js';
import { timedFetchText, spend } from './cf.js';
import { eatDay, failureText } from './cron.js';
import { catalog } from '../catalog.js';

export const GSC_TZ = 'America/Los_Angeles';
export const GSC_DELAY_DAYS = 3; // Search Console's own delay: the newest complete day is about 3 days old
export const KEEP_MONTHS = 16; // Search Console keeps 16 months; so do we
export const ROWS_PER_DAY = 1000; // top rows saved per dimension and day
export const INSPECT_MAX = 40; // URLs inspected per run
export const INSPECT_EVERY_MS = 7 * 86_400_000; // a URL is inspected at most once in 7 days
export const RETRY_MS = 3600e3; // a failed day or job waits this long
export const GSC_COST = 6;
export const INSPECT_COST = 10;
export const ARTICLE_PATH_RE = /^\/post\/[A-Za-z0-9._~/-]{1,199}$/;
const DAY_MS = 86_400_000;
const VERDICTS = new Set(['PASS', 'NEUTRAL', 'FAIL']);
const API = 'https://searchconsole.googleapis.com';

// ---------------- small helpers ----------------

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The Pacific Time date ('YYYY-MM-DD') of a moment in ms. */
export function pacDay(ms) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: GSC_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

/** The newest Search Console day the cron works on at `now`: Pacific today minus 3 days. */
export const latestDay = (now) => addDays(pacDay(now), -GSC_DELAY_DAYS);

/** The oldest day kept when `latest` is the newest: 16 months before it. */
export function oldestDay(latest) {
  const d = new Date(`${latest}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - KEEP_MONTHS);
  return d.toISOString().slice(0, 10);
}

/**
 * The property as Search Console's API wants it, or null when it is missing or not an address it can use.
 * Accepts 'sc-domain:example.com' or 'https://example.com/' (a trailing slash is added).
 */
export function gscProperty(env) {
  const v = typeof env?.GSC_PROPERTY === 'string' ? env.GSC_PROPERTY.trim() : '';
  if (/^sc-domain:[A-Za-z0-9][A-Za-z0-9.-]{0,251}\.[A-Za-z]{2,}$/.test(v)) return v;
  const m = /^(https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,251}\.[A-Za-z]{2,}(?::\d{1,5})?)\/?$/.exec(v);
  return m ? `${m[1]}/` : null;
}

/** 'service-account' | 'oauth' | null: connected = a credential AND a usable property. */
export const gscKind = (env) => (gscProperty(env) ? googleKind(env) : null);
export const gscConnected = (env) => gscKind(env) !== null;

// The sentence for a refusal, named by the kind of credential.
const refusal = (env) => (googleKind(env) === KIND_SA ? 'Search Console refused the service account' : 'Search Console refused the sign-in');

// A Search Console question. Returns the parsed answer. 401/403 = the refusal sentence (a token Google refused is turned into it by token());
// anything else = a fixed sentence with the status. Never the answer's text.
async function ask(env, token, path, body) {
  spend(env);
  const { status, text } = await timedFetchText(env, googleFetch(env), `${API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
    body: JSON.stringify(body),
  }, 'gsc_failed');
  if (status === 401 || status === 403) throw new Error(refusal(env));
  if (status !== 200) throw new Error(`Search Console answered ${status}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Search Console sent an answer that could not be read');
  }
}

// A google.js failure turned into the job's sentence.
function asJobError(env, e) {
  if (e?.message === 'google_refused') return new Error(refusal(env));
  if (e?.message === 'google_failed' && e.reason === 'bad_key') return new Error('The Google key is not usable: check GOOGLE_SA_KEY');
  return e;
}

async function token(env) {
  try {
    return await googleToken(env, GSC_SCOPE);
  } catch (e) {
    throw asJobError(env, e);
  }
}

const upsertJob = (env, job, day, status, rows, at, error) => env.DB.prepare(
  `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES (?, ?, ?, 1, ?, ?, ?)
   ON CONFLICT (job, day) DO UPDATE SET status = excluded.status, tries = st_jobs.tries + 1,
     rows = CASE WHEN excluded.status = 'done' THEN excluded.rows ELSE st_jobs.rows END, at = excluded.at, error = excluded.error`,
).bind(job, day, status, rows, at, error);

// ---------------- the day job ----------------

// Rows of one answer -> [[key, clicks, impressions, position], ...] (plain loop, bad rows skipped).
function rowsOf(env, answer) {
  const origin = typeof env.SITE_ORIGIN === 'string' ? env.SITE_ORIGIN.replace(/\/+$/, '') : '';
  const out = [];
  const list = Array.isArray(answer?.rows) ? answer.rows : [];
  for (let i = 0; i < list.length && out.length < ROWS_PER_DAY; i++) {
    const r = list[i];
    let k = Array.isArray(r?.keys) && typeof r.keys[0] === 'string' ? r.keys[0] : '';
    if (!k) continue;
    if (origin && k.startsWith(`${origin}/`)) k = k.slice(origin.length);
    const clicks = Number(r.clicks);
    const impressions = Number(r.impressions);
    const position = Number(r.position);
    if (!Number.isFinite(clicks) || !Number.isFinite(impressions) || clicks < 0 || impressions < 0) continue;
    out.push([k.slice(0, 2000), Math.round(clicks), Math.round(impressions), Number.isFinite(position) && position > 0 ? Math.round(position * 100) / 100 : 0]);
  }
  return out;
}

const INSERT_PAGE = `INSERT OR REPLACE INTO st_gsc_page_day (day, page, clicks, impressions, position)
  SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?)`;
const INSERT_QUERY = INSERT_PAGE.replace('st_gsc_page_day', 'st_gsc_query_day').replace('page,', 'query,');

/**
 * Fetches one Search Console day (page and query rows) and writes it, idempotently, in one batch with its st_jobs row.
 * `latest` = the newest day of this run (days older than 16 months before it are pruned). Returns the rows written.
 */
export async function storeDay(env, day, latest, now) {
  const tok = await token(env);
  if (!tok) throw new Error('Search Console is not connected');
  const prop = gscProperty(env);
  const path = `/webmasters/v3/sites/${encodeURIComponent(prop)}/searchAnalytics/query`;
  const ask1 = (dimension) => ask(env, tok, path, { startDate: day, endDate: day, dimensions: [dimension], rowLimit: ROWS_PER_DAY, type: 'web' });
  const pages = rowsOf(env, await ask1('page'));
  const queries = rowsOf(env, await ask1('query'));
  const cut = oldestDay(latest);
  const n = pages.length + queries.length;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM st_gsc_page_day WHERE day = ?').bind(day),
    env.DB.prepare('DELETE FROM st_gsc_query_day WHERE day = ?').bind(day),
    env.DB.prepare(INSERT_PAGE).bind(day, JSON.stringify(pages)),
    env.DB.prepare(INSERT_QUERY).bind(day, JSON.stringify(queries)),
    env.DB.prepare('DELETE FROM st_gsc_page_day WHERE day < ?').bind(cut),
    env.DB.prepare('DELETE FROM st_gsc_query_day WHERE day < ?').bind(cut),
    upsertJob(env, 'gsc', day, 'done', n, now, null),
  ]);
  return n;
}

const plans = new WeakMap(); // the run's env -> the plan due() made, so run() does not ask again

/**
 * What the day job should do now: { day, kind: 'target' | 'backfill' } or null (nothing, or waiting after a failure).
 * One D1 read.
 */
export async function planDay(env, now) {
  const target = latestDay(now);
  const { results } = await env.DB.prepare(
    `SELECT day, status, at FROM st_jobs WHERE job = 'gsc' AND (day = ?1
       OR day = (SELECT MIN(day) FROM st_jobs WHERE job = 'gsc' AND status = 'done')
       OR day = (SELECT date(MIN(day), '-1 day') FROM st_jobs WHERE job = 'gsc' AND status = 'done'))`,
  ).bind(target).all();
  const byDay = new Map(results.map((r) => [r.day, r]));
  const waiting = (r) => r && r.status !== 'done' && now - r.at < RETRY_MS;
  const t = byDay.get(target);
  if (!t || t.status !== 'done') return waiting(t) ? null : { day: target, kind: 'target', latest: target };
  let oldestDone = null;
  for (const r of results) if (r.status === 'done' && (oldestDone === null || r.day < oldestDone)) oldestDone = r.day;
  const next = addDays(oldestDone, -1);
  if (next < oldestDay(target)) return null; // 16 months are stored
  return waiting(byDay.get(next)) ? null : { day: next, kind: 'backfill', latest: target };
}

const gscDue = async (env, now) => {
  if (!gscConnected(env)) return false;
  const plan = await planDay(env, now);
  if (plan) plans.set(env, plan);
  return plan !== null;
};

async function gscRun(env, now) {
  const plan = plans.get(env) ?? (await planDay(env, now));
  if (!plan) return { rows: 0 };
  if (plan.kind === 'target') return { rows: await storeDay(env, plan.day, plan.latest, now), day: plan.day }; // a failure is recorded by the cron
  try {
    return { rows: await storeDay(env, plan.day, plan.latest, now), day: plan.day };
  } catch (e) {
    // an older day failed: say so on ITS day and let the newest day's row stand (the cron would overwrite it)
    const error = failureText(e, env);
    console.error(`stats gsc: day ${plan.day} failed: ${error}`);
    await upsertJob(env, 'gsc', plan.day, 'failed', 0, now, error).run();
    return { rows: 0, day: plan.day };
  }
}

// ---------------- URL Inspection ----------------

/** The live articles' full addresses (from the catalog's own titles: the site's search index). */
export function articleUrls(env, c) {
  const origin = String(env.SITE_ORIGIN || '').replace(/\/+$/, '');
  const out = [];
  for (const slug of c.postFiles.keys()) {
    const u = c.titles.get(slug)?.u;
    if (typeof u === 'string' && ARTICLE_PATH_RE.test(u)) out.push(`${origin}${u}`);
  }
  return out;
}

const clip = (s, n) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');

async function inspectOne(env, tok, url, prop) {
  const answer = await ask(env, tok, '/v1/urlInspection/index:inspect', { inspectionUrl: url, siteUrl: prop, languageCode: 'en' });
  const s = answer?.inspectionResult?.indexStatusResult;
  const v = typeof s?.verdict === 'string' ? s.verdict : '';
  return [url, VERDICTS.has(v) ? v : 'UNKNOWN', clip(s?.coverageState, 200)];
}

const INSERT_INSPECT = `INSERT OR REPLACE INTO st_gsc_inspect (url, verdict, coverage, checked_at)
  SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), ? FROM json_each(?)`;

const inspectDue = async (env, now) => {
  if (!gscConnected(env)) return false;
  const r = await env.DB.prepare("SELECT status, at, error FROM st_jobs WHERE job = 'inspect' AND day = ?").bind(eatDay(now)).first();
  if (!r) return true;
  if (r.status === 'done' && r.error === 'complete') return false;
  return !(r.status !== 'done' && now - r.at < RETRY_MS);
};

async function inspectRun(env, now) {
  const c = await catalog(env);
  const urls = articleUrls(env, c);
  const { results } = await env.DB.prepare('SELECT url, checked_at FROM st_gsc_inspect').all();
  const seen = new Map(results.map((r) => [r.url, r.checked_at]));
  const todo = urls.filter((u) => !(seen.get(u) > now - INSPECT_EVERY_MS)).sort((a, b) => (seen.get(a) ?? 0) - (seen.get(b) ?? 0));
  const today = eatDay(now);
  if (!todo.length) {
    await upsertJob(env, 'inspect', today, 'done', 0, now, 'complete').run();
    return { rows: 0 };
  }
  const tok = await token(env);
  if (!tok) return { rows: 0 };
  const room = Math.min(INSPECT_MAX, env.STATS_SUBREQ ? env.STATS_SUBREQ.left() - 1 : INSPECT_MAX); // 1 kept for the batch
  const prop = gscProperty(env);
  const done = [];
  let stopped = null;
  for (let i = 0; i < todo.length && done.length < room; i++) {
    try {
      done.push(await inspectOne(env, tok, todo[i], prop));
    } catch (e) {
      stopped = e;
      break;
    }
  }
  const complete = !stopped && done.length === todo.length;
  const statements = [];
  if (done.length) statements.push(env.DB.prepare(INSERT_INSPECT).bind(now, JSON.stringify(done)));
  if (!stopped) statements.push(upsertJob(env, 'inspect', today, 'done', done.length, now, complete ? 'complete' : null));
  if (statements.length) await env.DB.batch(statements);
  if (stopped) throw stopped; // the cron records it as failed; the URLs inspected before it are kept
  return { rows: done.length };
}

// ---------------- wiring ----------------

/** The cron's job list with the Search Console jobs filled in (for index.js and tests): base = cron.js JOBS. */
export function withGscJobs(base) {
  return base.map((j) => {
    if (j.name === 'gsc') return { ...j, cost: GSC_COST, record: false, dayOf: (now) => latestDay(now), due: gscDue, run: gscRun };
    if (j.name === 'inspect') return { ...j, cost: INSPECT_COST, record: false, due: inspectDue, run: inspectRun };
    return j;
  });
}
