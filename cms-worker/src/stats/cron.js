// The CMS Worker's 15-minute cron (wrangler.jsonc "*/15 * * * *"): the stats jobs, in a fixed order, each on its own.
//
//   1. guard   every run. Budget guard (Task A8): lowers the counter's send rate before the free plan runs out.
//   2. rollup  every run. Rolls finished Dar es Salaam days from Analytics Engine into D1 (Task A7); it works on the
//              days that are missing or failed, so a late or failed day is retried by every run until it is done.
//   3. engage  once a day, from 01:00 Dar es Salaam: yesterday's comments, reactions, reads and sign-ups from the engage
//              Worker (Task A7, engageDay); retried each run until done.
//   4. Part C jobs: gsc and inspect (Search Console, Task C1), cwa (Cloudflare Web Analytics, Task C3); AdSense is appended by its task.
//
// Rules:
// - A lease in st_lock ('cron', until = now + 10 minutes) stops two runs overlapping; a run that cannot take it does
//   nothing at all. The lease is given back at the end of the run.
// - Each job runs inside its own try/catch: one that throws never stops the next. A throw is recorded in st_jobs as
//   'failed' with its message (never silently swallowed), and logged by name and message only.
// - ONE budget per run counts every subrequest: outbound fetches (Cloudflare SQL / GraphQL through cfFetchText, the
//   engage route (A7 must call it through cfFetchText or spend()), GitHub through ghFetch) AND every D1 statement or
//   batch (a batch is one call), the cron's own included. Cap SUBREQUEST_MAX (40) of the Free plan's 50; BOOKKEEPING
//   (2) of them are kept for the job's st_jobs row and giving the lease back, so jobs get at most 37 (the lease took 1).
//   A job declares `cost`, the fewest calls it needs to be worth starting: when fewer are left it is skipped (logged,
//   in the summary) and waits for the next run. A job that reaches the cap mid-run is stopped by Error('budget') and
//   recorded 'failed' with error 'budget (...)': never a silent truncation. A job that may use more than its `cost`
//   (rollup) checks env.STATS_SUBREQ.left() before each step (each day).
// - CPU (Workers Free: 10 ms of CPU per Cron Trigger invocation; time spent waiting on fetch or D1 does not count, JS
//   work does, and a run over the limit is killed, `finally` included). Design rule for every job (A7 above all):
//   aggregate in AE SQL (GROUP BY, LIMIT), never in JS over raw points; parse only the small grouped answers; build the
//   D1 rows of a day with plain loops (no sorting of thousands of rows in JS when SQL can ORDER BY); write each day in
//   ONE atomic env.DB.batch (delete the day's rows + insert the new ones + its 'done' st_jobs row), so a killed run
//   never leaves a half day or a day marked done without its rows; on a big day do one day per run. A killed run's
//   lease runs out by itself after 10 minutes.
//
// A job is { name, cost, run(env, now, ctx) -> { rows?, day? } | undefined, due?(env, now) -> boolean,
//            dayOf?(now) -> 'YYYY-MM-DD', record?: boolean }.
// run === null means "not built yet" (the task that builds it sets it); such a job is skipped.
// record: false = the job writes its own st_jobs rows (rollup writes one per day); runCron then records only a throw.
// dayOf: the st_jobs day of the run (default: the Dar es Salaam day of `now`).

import { subrequestBudget, countedDb, SUBREQUEST_MAX, BOOKKEEPING } from './cf.js';
import { runGuard } from './guard.js';
import { withVault, loadStatement, absorbRows } from '../vault.js';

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
  // Task A8 (src/stats/guard.js), first and cheapest: AE count 1 + Cloudflare GraphQL 1 + GitHub Blobs read of the live
  // rate file 1 + one D1 batch = 4 (5 in a cold isolate: the installation token); a run that commits adds 5
  // (intent row, head, file at the head, commit, final batch). Later jobs that no longer fit are skipped as 'budget'.
  { name: 'guard', cost: 4, dayOf: utcDay, run: (env, now) => runGuard(env, now) },
  // rollup and engage: filled in by withRollupJobs() (src/stats/rollup.js, Task A7); index.js runs withRollupJobs(JOBS).
  { name: 'rollup', cost: 10, record: false, run: null },
  {
    name: 'engage',
    cost: 4, // the due() D1 read + the engage route + its D1 batch (+1); engageNight may use up to 8 while the budget lasts
    dayOf: engageDayOf,
    due: async (env, now) => eatHour(now) >= ENGAGE_FROM_HOUR && !(await jobDone(env, 'engage', engageDayOf(now))),
    run: null, // Task A7: (env, now) => engageDay(env, engageDayOf(now))
  },
  // Part C (Task C1, src/stats/gsc.js withGscJobs): Search Console. `gsc` = one Search Console day a run (the day 3 days
  // back, Pacific Time, then older days until 16 months are stored); `inspect` = URL Inspection of the live articles
  // (at most 40 a run, each at most once in 7 days, fewer when the run's budget is short). Both write their own st_jobs rows.
  { name: 'gsc', cost: 6, record: false, run: null },
  // Part C (Task C3, src/stats/cwa.js withCwaJobs): Cloudflare Web Analytics, one UTC day a run (visits, page views, Core Web
  // Vitals p75). Before `inspect` on purpose: inspect spends whatever budget is left, so it must come last.
  { name: 'cwa', cost: 4, record: false, run: null },
  // src/stats/cwa-dims.js withCwaDimsJobs: the same Cloudflare source's breakdowns (pages, referrers, countries, devices, browsers)
  // of a day the `cwa` job has saved, one day a run: the plan read, one question, one batch (a schema refusal asks one dimension
  // at a time, up to 5 more). After `cwa` (it needs the day's row) and before `inspect`, which spends whatever is left.
  { name: 'cwa_dims', cost: 3, record: false, run: null },
  { name: 'inspect', cost: 10, record: false, run: null },
];

// A failure message fit for st_jobs and the log: the Error's message plus its short reason, cut to ERROR_MAX, with
// every secret of env blanked out in case one ever reached a message.
export function failureText(e, env) {
  let s = e instanceof Error ? e.message : String(e);
  if (e && typeof e === 'object' && typeof e.reason === 'string' && e.reason) s += ` (${e.reason})`;
  if (e && typeof e === 'object' && typeof e.detail === 'string' && e.detail) s += `: ${e.detail}`;
  for (const k of ['RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'PEPPER', 'TOTP_KEY', 'GH_APP_KEY', 'GSC_KEY', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH', 'CWA_SITE_TAG', 'ADSENSE_REFRESH_TOKEN', 'ADSENSE_CLIENT_SECRET', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN']) {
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

const LOCK_SQL = 'INSERT INTO st_lock (name, until) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET until = excluded.until WHERE st_lock.until <= ?';

// Takes the lease. True when this run now holds it.
// On a cold isolate the keys the owner changed in Settings > Connections (src/vault.js) are read in the SAME D1 call as the lease
// (one batch: the lease statement, then the vault's SELECT), so the read is counted on the budget as that one call and the
// run costs the calls it always cost. A warm isolate (read within 30 seconds) sends the lease alone, as before. If the batch
// fails (the vault tables are not there yet) the lease is taken alone and the Worker's own keys are used.
async function takeLock(env, now, until) {
  const load = loadStatement(env);
  if (load) {
    try {
      const [lock, vault] = await env.DB.batch([env.DB.prepare(`${LOCK_SQL} RETURNING name`).bind(LOCK_NAME, until, now), load]);
      const got = (lock?.results?.length ?? 0) === 1;
      if (got) await absorbRows(env, vault?.results);
      return got;
    } catch (e) {
      if (e?.message === 'budget') throw e;
      await absorbRows(env, null);
    }
  }
  const r = await env.DB.prepare(LOCK_SQL).bind(LOCK_NAME, until, now).run();
  return (r?.meta?.changes ?? 0) === 1;
}

async function giveLock(env, until) {
  await env.DB.prepare('DELETE FROM st_lock WHERE name = ? AND until = ?').bind(LOCK_NAME, until).run();
}

// One cron run. Returns a summary (also handy in tests):
//   { locked: true } when another run holds the lease (nothing else happened), otherwise
//   { ran: [names], failed: [{ name, error }], skipped: [{ name, why: 'not_built' | 'not_due' | 'budget' }], subrequests }
// subrequests = every fetch and D1 call of the run, the lease and the st_jobs rows included (at most SUBREQUEST_MAX).
export async function runCron(env, ctx, now = Date.now(), jobs = JOBS) {
  const until = now + LOCK_MS;
  const budget = subrequestBudget(SUBREQUEST_MAX, BOOKKEEPING);
  const book = { ...env, DB: countedDb(env.DB, (n) => budget.spendBookkeeping(n)) }; // the cron's own D1 calls
  if (!(await takeLock(book, now, until))) return { locked: true };
  let jenv = { ...env, DB: countedDb(env.DB, (n) => budget.spend(n)), STATS_SUBREQ: budget };
  const out = { ran: [], failed: [], skipped: [], subrequests: 0 };
  try {
    // The keys the owner changed in Settings > Connections (src/vault.js) replace the Worker's own for this whole run. They were
    // read together with the lease (takeLock above: one counted D1 call), so this finds them in the isolate's cache; if that
    // read failed (no vault tables yet) the Worker's own values are used until the cache expires.
    jenv = await withVault(jenv);
    for (const job of jobs) {
      if (typeof job.run !== 'function') {
        out.skipped.push({ name: job.name, why: 'not_built' });
        continue;
      }
      let day = null;
      try {
        day = (job.dayOf || eatDay)(now);
        const cost = Number.isInteger(job.cost) && job.cost > 0 ? job.cost : 1;
        if (cost > budget.left()) {
          out.skipped.push({ name: job.name, why: 'budget' }); // waits for the next run
          console.warn(`stats cron: job ${job.name} waits for the next run (needs ${cost}, ${budget.left()} left)`);
          continue;
        }
        if (job.due && !(await job.due(jenv, now))) {
          out.skipped.push({ name: job.name, why: 'not_due' });
          continue;
        }
        const res = await job.run(jenv, now, ctx);
        // a job that recorded its own failure (cwa: it decides whether a failure counts toward giving a day up) says so
        // with { failed: 'fixed sentence' }: reported like a throw, but its st_jobs row is left as the job wrote it
        if (job.record === false && typeof res?.failed === 'string') {
          const error = failureText(res.failed, jenv);
          console.error(`stats cron: job ${job.name} failed: ${error}`);
          out.failed.push({ name: job.name, error });
          continue;
        }
        if (job.record !== false) {
          await recordJob(book, job.name, res?.day || day, 'done', { rows: res?.rows ?? 0, at: now });
        }
        out.ran.push(job.name);
      } catch (e) {
        const error = failureText(e, jenv);
        console.error(`stats cron: job ${job.name} failed: ${error}`);
        out.failed.push({ name: job.name, error });
        try {
          await recordJob(book, job.name, day || eatDay(now), 'failed', { error, at: now });
        } catch (e2) {
          console.error(`stats cron: could not record the failure of ${job.name}: ${failureText(e2, jenv)}`);
        }
      }
    }
  } finally {
    try {
      await giveLock(book, until);
    } catch (e) {
      console.error(`stats cron: could not give the lease back (it runs out in 10 minutes): ${failureText(e, jenv)}`);
    }
    out.subrequests = budget.used;
  }
  return out;
}
