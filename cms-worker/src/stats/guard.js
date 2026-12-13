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
// The LIVE file is the truth (review I4): every run reads content/stats-rate.json from the branch. "Never raise within
// a UTC day" compares against the live rate AND the strictest rate the log holds for the day; a live file that differs
// from what the log last saw (a hand edit, a revert, a push of a branch without the guard's commit) is logged once as a
// 'drift' row and the guard acts on the live value (lowering it again when the day's log says so).
//
// st_rate_log rows: the reason starts with the row's kind (no status column in 0014):
//   pending:   an intent, written BEFORE the commit (review I1); becomes committed: (commit_oid set), noop: (the file at
//              the commit's head already held the rate) or failed: (the commit did not land). A pending row whose update
//              failed after a landed commit stays pending: the live file then holds the rate, so nothing is committed
//              again, and the row still counts toward the day's cap.
//   limit:     a change wanted after the day's MAX_COMMITS_PER_DAY attempts (logged once per rate and day, not made)
//   drift:     the live file differs from the log (rate = the live rate)
//   note:      something worth knowing (the share fell back to the default)
// The cap counts ATTEMPTS (pending, committed, noop, failed rows), not successes.
//
// Fail safe: when the Analytics Engine count, the account read or the live-file read fails, the guard changes NOTHING
// (no st_budget, no log row, no commit) and throws Error('guard_failed'), recorded 'failed' in st_jobs. A commit that
// fails is marked failed: and thrown as Error('guard_commit_failed'); never retried in the run, the next run (15 minutes)
// tries again.
//
// Outside calls (review I2: no catalog, no search.json, no tree listing):
//   normal run   AE count 1 + Cloudflare GraphQL 1 + GitHub "Blobs" read of the rate file 1 = 3
//                (+ the installation token in a cold isolate; site.config.json rides in the same Blobs query when the
//                share cache is older than 24 h, so no extra call)                         -> 3, cold 4
//   D1           one batch (st_budget write + the state read)                             -> 1
//   a change     + intent row 1 + Head 1 + Blobs at that head 1 + commit 1 + final batch 1 -> + 5
// So 4 budget calls a normal run, 5 cold; 9 / 10 when it commits (+1 for a rare drift or note row).
import { aeSelect, aeQuery } from './ae.js';
import { accountRequestsToday } from './cf.js';
import { graphql, gh } from '../github.js';
import { commitStatsRate } from '../publish.js';
import { STATS_RATES, STATS_RATE_PATH } from '../guards.js';
import { failureText } from './cron.js';

export const DEFAULT_SHARE = 50_000;
export const ACCOUNT_OFF = 85_000; // account Worker requests of the UTC day at which the counter is switched off
export const STEPS = Object.freeze([
  { pct: 95, rate: 0 },
  { pct: 85, rate: 4 },
  { pct: 70, rate: 2 },
]);
export const MAX_COMMITS_PER_DAY = 4; // commit ATTEMPTS per UTC day
export const SHARE_TTL_MS = 24 * 3600e3; // the share read from site.config.json is kept this long per isolate
export const SHARE_RETRY_MS = 3600e3; // after a failed share read the default is kept this long, then read again
const SEVERITY = { 1: 0, 2: 1, 4: 2, 0: 3 }; // how much the rate holds back: a "raise" is a lower severity
const VIEW = new Set(['committed', 'noop', 'pending', 'drift']); // rows that say what the file held or was set to
const ATTEMPT = new Set(['pending', 'committed', 'noop', 'failed']);

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const isCount = (n) => Number.isFinite(n) && n >= 0;
const stricter = (a, b) => (SEVERITY[a] >= SEVERITY[b] ? a : b);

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
// current: the rate the day may not go above (runGuard: the stricter of the live file and the day's log).
// sameDay: whether `current` belongs to this UTC day. runGuard always passes it; without it, a run in hour 0 is taken as
// the first run of a new UTC day and any later hour as the same day.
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

// The share, per isolate: { share, at, ok }.
let shareCache = null;
export function resetGuardCache() {
  shareCache = null;
}
// stats.budget as the builder allows it (1 to 100,000), capped at ACCOUNT_OFF so the 95% step stays reachable (m2).
export function shareOf(config) {
  const b = config?.stats?.budget;
  return Number.isInteger(b) && b >= 1 && b <= 100_000 ? Math.min(b, ACCOUNT_OFF) : null;
}
const shareFresh = (now) => shareCache && now - shareCache.at < (shareCache.ok ? SHARE_TTL_MS : SHARE_RETRY_MS);

const failed = (id, e) => Object.assign(new Error(id), { reason: e?.reason || e?.message || 'error', detail: typeof e?.detail === 'string' ? e.detail : undefined });

// Analytics Engine points of the UTC day so far, every kind (each one was a request to /v1/hit).
async function counterToday(env, since, now) {
  const sql = aeSelect(env, { select: [{ agg: 'n', as: 'n' }], since, until: now + 1 });
  const rows = await aeQuery(env, sql);
  const n = Number(rows?.[0]?.n ?? 0);
  if (!isCount(n)) throw Object.assign(new Error('ae_failed'), { reason: 'bad_number' });
  return n;
}

// One GitHub GraphQL call: the rate file (and site.config.json when asked) at `ref` (the branch, or a commit oid).
const blobsQuery = (n) => {
  const vars = Array.from({ length: n }, (_, i) => `, $e${i}: String!`).join('');
  const fields = Array.from({ length: n }, (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text } }`).join(' ');
  return `query Blobs($owner: String!, $name: String!${vars}) { repository(owner: $owner, name: $name) { ${fields} } }`;
};
async function readFiles(env, ref, withConfig) {
  const vars = { owner: env.GH_OWNER, name: env.GH_REPO, e0: `${ref}:${STATS_RATE_PATH}` };
  if (withConfig) vars.e1 = `${ref}:site.config.json`;
  const d = await graphql(env, blobsQuery(withConfig ? 2 : 1), vars);
  const repo = d?.repository;
  if (!repo || typeof repo !== 'object') throw new Error('github_bad_answer');
  const text = (o) => (o && typeof o.text === 'string' ? o.text : null);
  return { rateText: text(repo.f0), configText: withConfig ? text(repo.f1) : undefined };
}

// The rate the live file gives the site: what the builder would use (statsSetting(): an invalid file means 0).
export function liveRate(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && STATS_RATES.includes(v.rate) ? { rate: v.rate, set: typeof v.set === 'string' ? v.set : '' } : { rate: 0, set: '', invalid: true };
  } catch {
    return { rate: 0, set: '', invalid: true };
  }
}

const kindOf = (row) => (row.commit_oid ? 'committed' : /^([a-z]+):/.exec(row.reason || '')?.[1] || '');

// Today's rows plus the latest row (any day) that says what the file held.
const STATE_SQL = `SELECT rowid AS id, at, utc_day, rate, reason, commit_oid FROM st_rate_log
  WHERE utc_day = ? OR rowid = (SELECT rowid FROM st_rate_log
    WHERE commit_oid IS NOT NULL OR reason LIKE 'committed:%' OR reason LIKE 'noop:%' OR reason LIKE 'pending:%' OR reason LIKE 'drift:%'
    ORDER BY at DESC, rowid DESC LIMIT 1)
  ORDER BY at, rowid`;

const clip = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
function logRow(env, at, day, rate, reason) {
  return env.DB.prepare('INSERT INTO st_rate_log (at, utc_day, rate, reason, commit_oid) VALUES (?, ?, ?, ?, NULL)').bind(at, day, rate, clip(reason));
}
function markRow(env, id, reason, oid = null) {
  return env.DB.prepare('UPDATE st_rate_log SET reason = ?, commit_oid = ? WHERE rowid = ?').bind(clip(reason), oid, id);
}

// One guard run. Returns { rate (the live rate after the run), reason, counter, account, share, shareDefault?,
// committed?: oid, noop?: true, drift?: true, waiting?: 'limit' }.
export async function runGuard(env, now = Date.now()) {
  const today = utcDay(now);
  const since = Date.parse(`${today}T00:00:00Z`);
  const utcHour = new Date(now).getUTCHours();

  // 1. The readings. Any failure: nothing changes.
  const wantConfig = !shareFresh(now);
  let counter;
  let account;
  let files;
  try {
    counter = await counterToday(env, since, now);
    account = await accountRequestsToday(env, today);
    files = await readFiles(env, env.GH_BRANCH, wantConfig);
  } catch (e) {
    throw failed('guard_failed', e);
  }
  if (wantConfig) {
    let s = null;
    try {
      s = files.configText === null ? null : shareOf(JSON.parse(files.configText));
    } catch {
      s = null;
    }
    shareCache = s === null ? { share: DEFAULT_SHARE, at: now, ok: false } : { share: s, at: now, ok: true };
    if (s === null) console.warn(`stats guard: site.config.json stats.budget could not be read; the default share ${DEFAULT_SHARE} is used`);
  }
  const share = shareCache.share;
  const live = liveRate(files.rateText);

  // 2. The day's reading and the guard's own log, in one D1 call.
  const [, stateRes] = await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO st_budget (utc_day, counter, account, at) VALUES (?, ?, ?, ?) ON CONFLICT (utc_day) DO UPDATE SET counter = excluded.counter, account = excluded.account, at = excluded.at',
    ).bind(today, Math.round(counter), Math.round(account), now),
    env.DB.prepare(STATE_SQL).bind(today),
  ]);
  const rows = (stateRes?.results ?? []).map((r) => ({ ...r, kind: kindOf(r) }));
  const todays = rows.filter((r) => r.utc_day === today);
  const view = [...rows].reverse().find((r) => VIEW.has(r.kind));
  const out = { rate: live.rate, counter, account, share };
  if (!shareCache.ok) out.shareDefault = true;

  // 3. Notes: drift (once per change of the live value) and a defaulted share (once a day).
  const notes = [];
  if (view && view.rate !== live.rate) {
    notes.push(logRow(env, now, today, live.rate, `drift: the live file says ${live.rate}${live.invalid ? ' (unreadable, the site uses 0)' : ''}, the log last said ${view.rate}; acting on the live value`));
    out.drift = true;
    todays.push({ utc_day: today, rate: live.rate, kind: 'drift' });
  }
  if (!shareCache.ok && !todays.some((r) => r.kind === 'note')) {
    notes.push(logRow(env, now, today, live.rate, `note: site.config.json stats.budget could not be read; default share ${fmt(DEFAULT_SHARE)} used`));
  }
  if (notes.length) await env.DB.batch(notes);

  // 4. The decision: never above the live rate or the day's strictest logged rate, within the UTC day.
  const dayView = todays.filter((r) => VIEW.has(r.kind));
  const sameDay = dayView.length > 0 || live.set === today;
  let floor = live.rate;
  if (sameDay) for (const r of dayView) floor = stricter(floor, r.rate);
  const decision = decideRate({ counter, account, share, current: floor, utcHour, sameDay });
  out.reason = decision.reason;
  if (decision.rate === live.rate) return out;

  // 5. A change. At most MAX_COMMITS_PER_DAY attempts a UTC day; then logged once per rate and it waits.
  const attempts = todays.filter((r) => ATTEMPT.has(r.kind)).length;
  if (attempts >= MAX_COMMITS_PER_DAY) {
    if (!todays.some((r) => r.kind === 'limit' && r.rate === decision.rate)) {
      await logRow(env, now, today, decision.rate, `limit: ${MAX_COMMITS_PER_DAY} guard commit attempts today; not committed (${decision.reason})`).run();
      console.warn(`stats guard: rate ${decision.rate} wanted but the ${MAX_COMMITS_PER_DAY} commit attempts of ${today} are used`);
    }
    return { ...out, waiting: 'limit' };
  }

  // 6. The intent first, then the head, the file AT that head, and one commit on it.
  const intent = await logRow(env, now, today, decision.rate, `pending: ${decision.reason}`).run();
  const id = intent?.meta?.last_row_id;
  let landed = null;
  try {
    const head = await gh(env).headOid();
    const atHead = liveRate((await readFiles(env, head, false)).rateText);
    if (atHead.rate === decision.rate) {
      await markRow(env, id, `noop: the file already holds ${decision.rate} (${decision.reason})`).run();
      return { ...out, rate: decision.rate, reason: decision.reason, noop: true };
    }
    landed = await commitStatsRate(env, { rate: decision.rate, set: today, reason: decision.reason }, head);
    await env.DB.batch([
      markRow(env, id, `committed: ${decision.reason}`, landed),
      env.DB.prepare('INSERT INTO audit (at, actor_id, action, target, detail_json) VALUES (?, NULL, ?, ?, ?)')
        .bind(now, 'stats.rate', STATS_RATE_PATH, JSON.stringify({ actor: 'system', rate: decision.rate, from: live.rate, reason: decision.reason, commit: landed })),
    ]);
    return { ...out, rate: decision.rate, reason: decision.reason, committed: landed };
  } catch (e) {
    if (landed) {
      // The commit is on the branch; only the log could not be updated. The live file now holds the rate, so later
      // runs make no further commit; the pending row still counts toward the cap.
      console.error(`stats guard: commit ${landed} landed but the log was not updated: ${failureText(e, env)}`);
      throw failed('guard_log_failed', { reason: `commit ${landed} landed; log not updated` });
    }
    const why = e?.name === 'HeadMoved' ? 'the site changed during the commit' : failureText(e, env).slice(0, 120);
    try {
      await markRow(env, id, `failed: commit of rate ${decision.rate} did not land (${why}); the next run tries again`).run();
    } catch (e2) {
      console.error(`stats guard: could not log the failed commit: ${failureText(e2, env)}`);
    }
    throw failed('guard_commit_failed', { reason: why });
  }
}
