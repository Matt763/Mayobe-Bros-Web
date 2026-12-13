// The CMS Worker's 15-minute cron (wrangler.jsonc "*/15 * * * *"): the stats jobs, in a fixed order, each on its own.
//
//   1. guard   every run. Budget guard (Task A8): lowers the counter's send rate before the free plan runs out.
//   2. rollup  every run. Rolls finished Dar es Salaam days from Analytics Engine into D1 (Task A7); it works on the
//              days that are missing or failed, so a late or failed day is retried by every run until it is done.
//   3. engage  once a day, from 01:00 Dar es Salaam: yesterday's comments, reactions, reads and sign-ups from the engage
//              Worker (Task A7, engageDay); retried each run until done.
//   4. Part C jobs (Search Console, Cloudflare Web Analytics, AdSense) are appended to JOBS by their tasks.
//
// Rules:
// - A lease in st_lock ('cron', until = now + 10 minutes) stops two runs overlapping; a run that cannot take it does
//   nothing at all. The lease is given back at the end of the run.
// - Each job runs inside its own try/catch: one that throws never stops the next. A throw is recorded in st_jobs as
//   'failed' with its message (never silently swallowed), and logged by name and message only.
// - Outbound requests (Cloudflare SQL / GraphQL, the engage route, GitHub) are counted on one budget per run, at most
//   SUBREQUEST_MAX (45). A job declares `cost`, the fewest requests it needs to be worth starting: when fewer are
//   left it is skipped and waits for the next run. Whatever it spends is counted by spend() in cf.js (and ghFetch), which
//   throws 'subrequest_cap' instead of making a 46th request; a job that may use more than its `cost` (rollup) checks
//   env.STATS_SUBREQ.left() before each step. D1 statements are not counted here.
//
// A job is { name, cost, run(env, now, ctx) -> { rows?, day? } | undefined, due?(env, now) -> boolean,
//            dayOf?(now) -> 'YYYY-MM-DD', record?: boolean }.
// run === null means "not built yet" (the task that builds it sets it); such a job is skipped.
// record: false = the job writes its own st_jobs rows (rollup writes one per day); runCron then records only a throw.
// dayOf: the st_jobs day of the run (default: the Dar es Salaam day of `now`).

import { subrequestBudget, SUBREQUEST_MAX } from './cf.js';

export const EAT_MS = 3 * 3600e3; // Africa/Dar_es_Salaam = UTC+3 all year, no daylight saving
export const eatDay = (ms) => new Date(ms + EAT_MS).toISOString().slice(0, 10);
export const eatHour = (ms) => new Date(ms + EAT_MS).getUTCHours();
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
export const LOCK_NAME = 'cron';
export const LOCK_MS = 10 * 60e3;
export const ERROR_MAX = 300;
export const ENGAGE_FROM_HOUR = 1; // the engage job starts at 01:00 Dar es Salaam

const DAY_MS = 86_400_000;

// The day the engage job works on: yesterday in Dar es Salaam.
export const engageDayOf = (now) => eatDay(now - DAY_MS);

export async function jobDone(env, job, day) {
  const r = await env.DB.prepare("SELECT 1 AS ok FROM st_jobs WHERE job = ? AND day = ? AND status = 'done'").bind(job, day).first();
  return !!r;
}

// The jobs, in the order they run. Tasks A7, A8 and Part C fill in `run` (and may adjust `cost`).
export const JOBS = [
  { name: 'guard', cost: 2, dayOf: utcDay, run: null }, // Task A8: one AE count + one GraphQL request (+ a commit when the rate changes)
  { name: 'rollup', cost: 8, record: false, run: null }, // Task A7: rollupPending(env, now); about 8 AE queries per day
  {
    name: 'engage',
    cost: 1,
    dayOf: engageDayOf,
    due: async (env, now) => eatHour(now) >= ENGAGE_FROM_HOUR && !(await jobDone(env, 'engage', engageDayOf(now))),
    run: null, // Task A7: (env, now) => engageDay(env, engageDayOf(now))
  },
];

// A failure message fit for st_jobs and the log: the Error's message plus its short reason, cut to ERROR_MAX, with
// every secret of env blanked out in case one ever reached a message.
export function failureText(e, env) {
  let s = e instanceof Error ? e.message : String(e);
  if (e && typeof e === 'object' && typeof e.reason === 'string' && e.reason) s += ` (${e.reason})`;
  for (const k of ['CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'PEPPER', 'TOTP_KEY', 'GH_APP_KEY', 'GSC_KEY', 'ADSENSE_REFRESH_TOKEN', 'ADSENSE_CLIENT_SECRET']) {
    const v = env?.[k];
    if (typeof v === 'string' && v.length >= 8) s = s.split(v).join('[secret]');
  }
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'error';
  return s.length > ERROR_MAX ? s.slice(0, ERROR_MAX) : s;
}

// Writes or updates one st_jobs row: tries + 1, the new status and time; rows kept from the last success when this one
// failed; error cleared on success. Exported for the jobs that record per day (rollup).
export async function recordJob(env, job, day, status, { rows = 0, error = null, at } = {}) {
  await env.DB.prepare(
    `INSERT INTO st_jobs (job, day, status, tries, rows, at, error) VALUES (?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT (job, day) DO UPDATE SET
       status = excluded.status,
       tries = st_jobs.tries + 1,
       rows = CASE WHEN excluded.status = 'done' THEN excluded.rows ELSE st_jobs.rows END,
       at = excluded.at,
       error = excluded.error`,
  ).bind(job, day, status, Number.isInteger(rows) && rows >= 0 ? rows : 0, at, status === 'done' ? null : error).run();
}

// Takes the lease. True when this run now holds it.
async function takeLock(env, now, until) {
  const r = await env.DB.prepare(
    'INSERT INTO st_lock (name, until) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET until = excluded.until WHERE st_lock.until <= ?',
  ).bind(LOCK_NAME, until, now).run();
  return (r?.meta?.changes ?? 0) === 1;
}

async function giveLock(env, until) {
  await env.DB.prepare('DELETE FROM st_lock WHERE name = ? AND until = ?').bind(LOCK_NAME, until).run();
}

// One cron run. Returns a summary (also handy in tests):
//   { locked: true } when another run holds the lease (nothing else happened), otherwise
//   { ran: [names], failed: [{ name, error }], skipped: [{ name, why: 'not_built' | 'not_due' | 'budget' }], subrequests }
export async function runCron(env, ctx, now = Date.now(), jobs = JOBS) {
  const until = now + LOCK_MS;
  if (!(await takeLock(env, now, until))) return { locked: true };
  const budget = subrequestBudget(SUBREQUEST_MAX);
  const jenv = { ...env, STATS_SUBREQ: budget };
  const out = { ran: [], failed: [], skipped: [], subrequests: 0 };
  try {
    for (const job of jobs) {
      if (typeof job.run !== 'function') {
        out.skipped.push({ name: job.name, why: 'not_built' });
        continue;
      }
      let day = null;
      try {
        day = (job.dayOf || eatDay)(now);
        if (job.due && !(await job.due(jenv, now))) {
          out.skipped.push({ name: job.name, why: 'not_due' });
          continue;
        }
        const cost = Number.isInteger(job.cost) && job.cost > 0 ? job.cost : 1;
        if (cost > budget.left()) {
          out.skipped.push({ name: job.name, why: 'budget' }); // waits for the next run
          continue;
        }
        const res = await job.run(jenv, now, ctx);
        if (job.record !== false) {
          await recordJob(env, job.name, res?.day || day, 'done', { rows: res?.rows ?? 0, at: now });
        }
        out.ran.push(job.name);
      } catch (e) {
        const error = failureText(e, env);
        console.error(`stats cron: job ${job.name} failed: ${error}`);
        out.failed.push({ name: job.name, error });
        try {
          await recordJob(env, job.name, day || eatDay(now), 'failed', { error, at: now });
        } catch (e2) {
          console.error(`stats cron: could not record the failure of ${job.name}: ${failureText(e2, env)}`);
        }
      }
    }
  } finally {
    out.subrequests = budget.used;
    try {
      await giveLock(env, until);
    } catch {
      // the lease runs out by itself after 10 minutes
    }
  }
  return out;
}
