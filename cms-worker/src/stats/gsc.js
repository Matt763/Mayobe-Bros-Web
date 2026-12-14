// Google Search Console in the stats cron (Task C1): clicks, impressions and positions per page and per wording, saved
// one finished day at a time (so the history goes beyond what the screens could ask Google for later), and the last
// URL Inspection answer of each article (is it on Google?).
//
// Jobs (filled into the list by withGscJobs(), like withRollupJobs in rollup.js; cron.js names them):
//   gsc      One Search Console day a run, the NEWEST day that is not settled between the floor and the newest day:
//            the newest day is today in Pacific Time minus 3 days (Google's own delay); a day missed in an outage is
//            refilled newest first, then older days are backfilled until 16 months are stored. A day is settled when
//            it is 'done', 'lost' (Google refused it as out of its window: 400) or 'gave_up'. Each day is written in ONE
//            atomic batch (delete the day, insert it, the st_jobs 'gsc' row, prune days older than 16 months), so a
//            killed run leaves nothing half and a rerun gives the same rows. Cost of a run: the plan read (1), the token
//            (1), two Search Console questions (2) and the batch (1). dataState is 'final'.
//   inspect  URL Inspection of the live articles: the ones never checked, then the oldest checked, never a URL
//            checked in the last 7 days, at most 40 a run AND at most what the run's subrequest budget still allows
//            (one question per URL: the 40 of the plan only fits while the earlier jobs are idle; the next run goes on).
//            The day's st_jobs row says 'complete' when nothing is left to check, and the job sleeps until the next day.
// The 16-month floor (floorDay): 16 months back from TODAY in Pacific Time (not from the newest day, which is 3 days
// older) plus 2 days of margin, so no asked date is outside Google's window. If Google still answers 400 for a day, the
// day is recorded 'lost' (shown as a gap, never as zeros) and the older days go on. A day with no rows at all is stored
// as "no rows" only when it is older than the newest day: for the newest day an empty answer may mean "not final yet",
// so it is not stored (failed, asked again the next day, when it is no longer the newest).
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
export const FLOOR_MARGIN_DAYS = 2;
export const ROWS_PER_DAY = 1000; // top rows saved per dimension and day
export const INSPECT_MAX = 40; // URLs inspected per run
export const INSPECT_EVERY_MS = 7 * 86_400_000; // a URL is inspected at most once in 7 days
export const RETRY_MS = 3600e3; // a failed day or job waits this long
export const GIVE_UP_TRIES = 6; // an older day that failed this many times is given up
export const GSC_COST = 6;
export const INSPECT_COST = 10;
export const ARTICLE_PATH_RE = /^\/post\/[A-Za-z0-9._~/-]{1,199}$/;
export const NO_FINAL = 'Search Console has no final data for this day yet';
export const NO_LIST = 'The list of articles could not be read from the site';
export const API_OFF = 'The Search Console API is not turned on for the Google project';
const DAY_MS = 86_400_000;
const VERDICTS = new Set(['PASS', 'NEUTRAL', 'FAIL']);
const SETTLED = new Set(['done', 'lost', 'gave_up']);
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

/** `n` calendar months before a day; a month end stays in its month (2027-03-31 minus 16 months = 2025-11-30). */
export function monthsBack(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/** Days older than this are deleted (16 months back from today in Pacific Time): what Google's window holds, no more. */
export const pruneBefore = (now) => monthsBack(pacDay(now), KEEP_MONTHS);

/** The oldest day the job asks for: the prune line plus a margin, so every asked day is inside Google's window. */
export const floorDay = (now) => addDays(pruneBefore(now), FLOOR_MARGIN_DAYS);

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

// An error from a Search Console question: `status` is the HTTP status, `apiOff` says the Google project has the API
// switched off (a 403 whose text says so), `fatal` that the run must stop.
function gscError(message, status, extra = {}) {
  return Object.assign(new Error(message), { status }, extra);
}

// A Search Console question. Returns the parsed answer. A 401 is the refusal sentence (a token Google refused is turned
// into it by token()); a 403 is the refusal sentence unless the text says the API is switched off; anything else is a
// fixed sentence with the status. Never the answer's text.
async function ask(env, token, path, body) {
  spend(env);
  const { status, text } = await timedFetchText(env, googleFetch(env), `${API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
    body: JSON.stringify(body),
  }, 'gsc_failed');
  if (status === 401) throw gscError(refusal(env), status);
  if (status === 403) {
    if (/has not been used|accessNotConfigured|SERVICE_DISABLED|API has not been enabled|is disabled/i.test(text)) throw gscError(API_OFF, status, { apiOff: true });
    throw gscError(refusal(env), status);
  }
  if (status !== 200) throw gscError(`Search Console answered ${status}`, status);
  try {
    return JSON.parse(text);
  } catch {
    throw gscError('Search Console sent an answer that could not be read', status);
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

// Rows of one answer -> [[key, clicks, impressions, position | null], ...] (plain loop, bad rows skipped; a position that
// is missing or not a positive number is null, never 0: it is left out of every average).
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
    const position = typeof r.position === 'number' && Number.isFinite(r.position) && r.position > 0 ? Math.round(r.position * 100) / 100 : null;
    if (!Number.isFinite(clicks) || !Number.isFinite(impressions) || clicks < 0 || impressions < 0) continue;
    out.push([k.slice(0, 2000), Math.round(clicks), Math.round(impressions), position]);
  }
  return out;
}

const INSERT_PAGE = `INSERT OR REPLACE INTO st_gsc_page_day (day, page, clicks, impressions, position)
  SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?)`;
const INSERT_QUERY = INSERT_PAGE.replace('st_gsc_page_day', 'st_gsc_query_day').replace('page,', 'query,');

/**
 * Fetches one Search Console day (page and query rows) and writes it, idempotently, in one batch with its st_jobs row.
 * Days older than 16 months before today (Pacific) are pruned in the same batch. The newest day with no rows at all is
 * not stored (throws NO_FINAL): it may just not be final yet. Returns the rows written.
 */
export async function storeDay(env, day, now) {
  const tok = await token(env);
  if (!tok) throw new Error('Search Console is not connected');
  const prop = gscProperty(env);
  const path = `/webmasters/v3/sites/${encodeURIComponent(prop)}/searchAnalytics/query`;
  const ask1 = (dimension) => ask(env, tok, path, { startDate: day, endDate: day, dimensions: [dimension], rowLimit: ROWS_PER_DAY, type: 'web', dataState: 'final' });
  const pages = rowsOf(env, await ask1('page'));
  const queries = rowsOf(env, await ask1('query'));
  if (!pages.length && !queries.length && day >= latestDay(now)) throw new Error(NO_FINAL);
  const cut = pruneBefore(now);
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
 * What the day job should do now: { day, kind: 'target' | 'backfill', tries } or null (nothing left, or waiting after a
 * failure). The day is the NEWEST one between the floor and the newest day that is not settled, so a day missed in an
 * outage is refilled before older days are backfilled. A day that failed within the last hour pauses the job (nothing is
 * asked), except the newest day when its answer was "no final data yet", which is left alone until the next day.
 * One D1 read (at most about 490 small rows).
 */
export async function planDay(env, now) {
  const target = latestDay(now);
  const floor = floorDay(now);
  const { results } = await env.DB.prepare("SELECT day, status, at, tries, error FROM st_jobs WHERE job = 'gsc' AND day BETWEEN ? AND ?").bind(floor, target).all();
  const byDay = new Map(results.map((r) => [r.day, r]));
  for (let d = target; d >= floor; d = addDays(d, -1)) {
    const r = byDay.get(d);
    if (r && SETTLED.has(r.status)) continue;
    if (r && d === target && r.error === NO_FINAL) continue;
    if (r && now - r.at < RETRY_MS) return null;
    return { day: d, kind: d === target ? 'target' : 'backfill', tries: r?.tries ?? 0 };
  }
  return null;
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
  if (plan.kind === 'target') return { rows: await storeDay(env, plan.day, now), day: plan.day }; // a failure is recorded by the cron
  try {
    return { rows: await storeDay(env, plan.day, now), day: plan.day };
  } catch (e) {
    // an older day failed: say so on ITS day and let the newest day's row stand (the cron would overwrite it).
    // 400 = Google will not answer for this date (outside its window): lost, never retried; too many tries: given up.
    const error = failureText(e, env);
    console.error(`stats gsc: day ${plan.day} failed: ${error}`);
    const status = e?.status === 400 ? 'lost' : plan.tries + 1 >= GIVE_UP_TRIES ? 'gave_up' : 'failed';
    await upsertJob(env, 'gsc', plan.day, status, 0, now, status === 'lost' ? "Search Console would not answer for this day (outside Google's window)" : error).run();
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
const PRUNE_INSPECT = 'DELETE FROM st_gsc_inspect WHERE url NOT IN (SELECT value FROM json_each(?))';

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
  // the site's search.json could not be read (the catalog then holds no titles): that is not "nothing to check"
  if (!c.titles.size || !urls.length) throw new Error(NO_LIST);
  const { results } = await env.DB.prepare('SELECT url, checked_at FROM st_gsc_inspect').all();
  const seen = new Map(results.map((r) => [r.url, r.checked_at]));
  const todo = urls.filter((u) => !(seen.get(u) > now - INSPECT_EVERY_MS)).sort((a, b) => (seen.get(a) ?? 0) - (seen.get(b) ?? 0));
  const today = eatDay(now);
  const prune = () => env.DB.prepare(PRUNE_INSPECT).bind(JSON.stringify(urls)); // rows of articles no longer live
  if (!todo.length) {
    await env.DB.batch([prune(), upsertJob(env, 'inspect', today, 'done', 0, now, 'complete')]);
    return { rows: 0 };
  }
  const tok = await token(env);
  if (!tok) return { rows: 0 };
  const room = Math.min(INSPECT_MAX, env.STATS_SUBREQ ? env.STATS_SUBREQ.left() - 1 : INSPECT_MAX); // 1 kept for the batch
  const prop = gscProperty(env);
  const done = [];
  let pending = []; // URLs Google refused (403): per-URL if a later one is accepted, else the credential is refused
  let stopped = null;
  for (let i = 0; i < todo.length && done.length + pending.length < room; i++) {
    try {
      done.push(await inspectOne(env, tok, todo[i], prop));
      for (const u of pending) done.push([u, 'UNKNOWN', 'Search Console answered 403']);
      pending = [];
    } catch (e) {
      if (e.status === 403 && !e.apiOff) {
        pending.push(todo[i]);
        if (pending.length >= 3 && !done.length) { stopped = e; break; }
        continue;
      }
      if (e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 429 && !e.apiOff) {
        done.push([todo[i], 'UNKNOWN', clip(e.message, 200)]); // this URL only: skipped, the others go on
        continue;
      }
      stopped = e;
      break;
    }
  }
  if (!stopped && pending.length) {
    if (!done.length) stopped = gscError(refusal(env), 403); // every URL refused: the credential is refused
    else for (const u of pending) done.push([u, 'UNKNOWN', 'Search Console answered 403']); // the odd URLs at the end
  }
  const complete = !stopped && done.length === todo.length;
  const statements = [];
  if (done.length) statements.push(env.DB.prepare(INSERT_INSPECT).bind(now, JSON.stringify(done)));
  if (!stopped) statements.push(prune(), upsertJob(env, 'inspect', today, 'done', done.length, now, complete ? 'complete' : null));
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
