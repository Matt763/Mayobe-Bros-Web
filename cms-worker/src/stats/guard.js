// The budget guard (Task A8): every cron run (first in the run) it reads how much of the free plan's daily Worker
// requests the visitor counter and the whole account have used since 00:00 UTC, and lowers the counter's sample rate in
// content/stats-rate.json (through ONE guarded system commit: the site rebuilds and js/stats.js reads the new rate from
// /data/stats.json) before the allowance runs out.
//
// Ladder (plan "Budget arithmetic"; share = site.config.json stats.budget, default 50,000 of the account's 100,000):
//   counter >= 95% of the share, or account >= 85,000   -> rate 0 (counter off) until 00:00 UTC
//   counter >= 85% of the share                          -> rate 4 (one view in 4)
//   counter >= 70% of the share                          -> rate 2 (one view in 2)
//   otherwise                                            -> rate 1 (every view)
// Within a UTC day the guard only LOWERS the rate (1 -> 2 -> 4 -> 0); at its first run of a new UTC day it follows the
// usage again (so back to 1). Days here are UTC days: Cloudflare's daily allowance resets at 00:00 UTC (plan ruling 2).
//
// Fail safe: when the Analytics Engine count or the account read fails, the guard changes NOTHING (no st_budget, no
// commit, no log row) and throws Error('guard_failed'), which the cron records as 'failed' in st_jobs. A rate commit
// that fails (GitHub error or a moved head) is written to st_rate_log as 'failed: ...' and thrown as
// Error('guard_commit_failed'); it is never retried in the same run, the next run (15 minutes) tries again.
// At most MAX_COMMITS_PER_DAY guard commits per UTC day; a further change is logged once ('limit: ...') and waits.
//
// Calls per run (all counted on the cron's budget): 1 AE query + 1 GraphQL read + 1 D1 batch (st_budget write + the
// state read). The share is read from GitHub (the catalog) only at the first run of a UTC day in an isolate and right
// before a commit; a commit run adds the catalog (1 to 3 calls), the commit (1) and one D1 batch (log + audit).
//
// "current" = the rate of the guard's last COMMITTED st_rate_log row (commit_oid set), or 1 (the file as A5 made it)
// when the guard has never committed. A hand edit of content/stats-rate.json by the owner is not seen by the guard.
import { aeSelect, aeQuery } from './ae.js';
import { accountRequestsToday } from './cf.js';
import { catalog } from '../catalog.js';
import { commitStatsRate } from '../publish.js';
import { STATS_RATES } from '../guards.js';

export const DEFAULT_SHARE = 50_000;
export const ACCOUNT_OFF = 85_000; // account Worker requests of the UTC day at which the counter is switched off
export const STEPS = Object.freeze([
  { pct: 95, rate: 0 },
  { pct: 85, rate: 4 },
  { pct: 70, rate: 2 },
]);
export const MAX_COMMITS_PER_DAY = 4;
const SEVERITY = { 1: 0, 2: 1, 4: 2, 0: 3 }; // how much the rate holds back: a "raise" is a lower severity

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const isCount = (n) => Number.isFinite(n) && n >= 0;

// The rate the usage asks for, with the reason naming the threshold.
function ladder(counter, account, share) {
  if (account >= ACCOUNT_OFF) return { rate: 0, reason: `account ${fmt(account)} >= ${fmt(ACCOUNT_OFF)} Worker requests today` };
  for (const s of STEPS) {
    if (counter * 100 >= share * s.pct) {
      return { rate: s.rate, reason: `counter ${fmt(counter)} >= ${s.pct}% of the share (${fmt(Math.ceil((share * s.pct) / 100))} of ${fmt(share)})` };
    }
  }
  return { rate: 1, reason: `counter ${fmt(counter)} under 70% of the share (${fmt(Math.ceil(share * 0.7))} of ${fmt(share)})` };
}

// decideRate({ counter, account, share, current, utcHour, sameDay? }) -> { rate, reason }
// sameDay: whether `current` was set during this UTC day. runGuard always passes it; without it, a run in hour 0 is
// taken as the first run of a new UTC day and any later hour as the same day.
export function decideRate({ counter, account, share = DEFAULT_SHARE, current = 1, utcHour, sameDay } = {}) {
  if (!isCount(counter) || !isCount(account)) throw new Error('guard_bad_input');
  if (!Number.isInteger(share) || share < 1) throw new Error('guard_bad_input');
  if (!STATS_RATES.includes(current)) throw new Error('guard_bad_input');
  const same = typeof sameDay === 'boolean' ? sameDay : Number.isInteger(utcHour) && utcHour > 0;
  const want = ladder(counter, account, share);
  if (!same) {
    if (want.rate === 1 && current !== 1) return { rate: 1, reason: `new UTC day: ${want.reason}` };
    return want;
  }
  if (SEVERITY[current] > SEVERITY[want.rate]) {
    return { rate: current, reason: `kept ${current}: the guard never raises the rate during a UTC day (${want.reason})` };
  }
  return want;
}

// The share known per isolate for one UTC day (null = read it).
let shareCache = null; // { day, share }
export function resetGuardCache() {
  shareCache = null;
}
const shareOf = (config) => {
  const b = config?.stats?.budget;
  return Number.isInteger(b) && b >= 1 && b <= 100_000 ? b : DEFAULT_SHARE;
};

const failed = (id, e) => Object.assign(new Error(id), { reason: e?.reason || e?.message || 'error', detail: typeof e?.detail === 'string' ? e.detail : undefined });

// Analytics Engine points of the UTC day so far, every kind (each one was a request to /v1/hit).
async function counterToday(env, since, now) {
  const sql = aeSelect(env, { select: [{ agg: 'n', as: 'n' }], since, until: now + 1 });
  const rows = await aeQuery(env, sql);
  const n = Number(rows?.[0]?.n ?? 0);
  if (!isCount(n)) throw Object.assign(new Error('ae_failed'), { reason: 'bad_number' });
  return n;
}

const STATE_SQL = `SELECT
  (SELECT rate FROM st_rate_log WHERE commit_oid IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1) AS rate,
  (SELECT utc_day FROM st_rate_log WHERE commit_oid IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1) AS day,
  (SELECT COUNT(*) FROM st_rate_log WHERE utc_day = ? AND commit_oid IS NOT NULL) AS commits,
  (SELECT COUNT(*) FROM st_rate_log WHERE utc_day = ? AND commit_oid IS NULL AND rate = ? AND reason LIKE 'limit:%') AS limited`;

function logRow(env, at, day, rate, reason, oid = null) {
  return env.DB.prepare('INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, ?, ?, ?)')
    .bind(at, day, rate, String(reason).slice(0, 300), oid);
}

// One guard run. Returns { rate, reason, counter, account, share, committed?: oid, waiting?: 'limit' }.
export async function runGuard(env, now = Date.now()) {
  const today = utcDay(now);
  const since = Date.parse(`${today}T00:00:00Z`);
  const utcHour = new Date(now).getUTCHours();

  // 1. The two readings. Either fails: nothing changes.
  let counter;
  let account;
  try {
    counter = await counterToday(env, since, now);
    account = await accountRequestsToday(env, today);
  } catch (e) {
    throw failed('guard_failed', e);
  }

  // 2. The share (cached for the UTC day; a failed read falls back to the cached or default share).
  let c = null;
  let share = shareCache?.day === today ? shareCache.share : null;
  if (share === null) {
    try {
      c = await catalog(env);
      share = shareOf(c.config);
      shareCache = { day: today, share };
    } catch {
      share = shareCache?.share ?? DEFAULT_SHARE;
    }
  }

  // 3. The reading of the day and the guard's own state, in one D1 call.
  const [, stateRes] = await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO st_budget (utc_day, counter, account, at) VALUES (?, ?, ?, ?) ON CONFLICT (utc_day) DO UPDATE SET counter = excluded.counter, account = excluded.account, at = excluded.at',
    ).bind(today, Math.round(counter), Math.round(account), now),
    env.DB.prepare(STATE_SQL).bind(today, today, -1),
  ]);
  const st = stateRes?.results?.[0] ?? {};
  const current = STATS_RATES.includes(st.rate) ? st.rate : 1;
  const sameDay = st.day === today;
  let decision = decideRate({ counter, account, share, current, utcHour, sameDay });
  const out = { rate: current, reason: decision.reason, counter, account, share };
  if (decision.rate === current) return out;

  // 4. A change. At most MAX_COMMITS_PER_DAY a UTC day; the next is logged once and waits.
  if ((st.commits ?? 0) >= MAX_COMMITS_PER_DAY) {
    const seen = await env.DB.prepare(STATE_SQL).bind(today, today, decision.rate).first();
    if (!seen?.limited) {
      await logRow(env, now, today, decision.rate, `limit: ${MAX_COMMITS_PER_DAY} guard commits today; not committed (${decision.reason})`).run();
      console.warn(`stats guard: rate ${decision.rate} wanted but the ${MAX_COMMITS_PER_DAY} commits of ${today} are used`);
    }
    return { ...out, waiting: 'limit' };
  }

  // 5. Fresh head (and share) right before the commit; one attempt only.
  try {
    if (!c) {
      c = await catalog(env);
      share = shareOf(c.config);
      shareCache = { day: today, share };
      decision = decideRate({ counter, account, share, current, utcHour, sameDay });
      out.share = share;
      out.reason = decision.reason;
      if (decision.rate === current) return out;
    }
    const oid = await commitStatsRate(env, { rate: decision.rate, set: today, reason: decision.reason }, c.headOid);
    await env.DB.batch([
      logRow(env, now, today, decision.rate, decision.reason, oid),
      env.DB.prepare('INSERT INTO audit (at, actor_id, action, target, detail_json) VALUES (?, NULL, ?, ?, ?)')
        .bind(now, 'stats.rate', 'content/stats-rate.json', JSON.stringify({ actor: 'system', rate: decision.rate, from: current, reason: decision.reason, commit: oid })),
    ]);
    return { ...out, rate: decision.rate, reason: decision.reason, committed: oid };
  } catch (e) {
    const why = e?.name === 'HeadMoved' ? 'the site changed during the commit' : String(e?.message || 'error').slice(0, 120);
    try {
      await logRow(env, now, today, decision.rate, `failed: commit of rate ${decision.rate} (${why}); retried next run`).run();
    } catch (e2) {
      console.error(`stats guard: could not log the failed commit: ${e2?.message || e2}`);
    }
    throw failed('guard_commit_failed', { reason: why });
  }
}

