// The budget guard (Task A8): every cron run (first in the run) it reads how much of the free plan's daily Worker
// requests the visitor counter and the whole account have used since 00:00 UTC, and lowers the counter's sample rate in
// content/stats-rate.json (through ONE guarded system commit: the site rebuilds and js/stats.js reads the new rate from
// /data/stats.json) before the allowance runs out.
//
// Ladder (plan "Budget arithmetic"; share = site.config.json stats.budget, default 50,000 of the account's 100,000):
//   account >= 85,000 (STATS_ACCOUNT_OFF raises it)     -> rate 0 (counter off) until 00:00 UTC
//   counter >= 85% of the share                          -> rate 4 (one view in 4), the least the counter's own use can ask for
//   counter >= 70% of the share                          -> rate 2 (one view in 2)
//   otherwise                                            -> rate 1 (every view)
// counter = the readers' points only (views and events). What was set aside (kind 'x': programs, floods) is left out: on
// 21 to 24 December 2026 robots' points used up the share by midday and the guard switched the readers' counter off for
// about 14 hours a day, so the app showed a small part of the real visits. For the same reason the share alone never
// switches the counter off any more: the busiest day is sampled (and said to be), not lost.
// Within a UTC day the guard only LOWERS the rate (1 -> 2 -> 4 -> 0); at its first run of a new UTC day it follows the
// usage again (so back to 1). Days here are UTC days: Cloudflare's daily allowance resets at 00:00 UTC (plan ruling 2).
//
// The LIVE file is the truth (review I4): every run reads content/stats-rate.json from the branch. "Never raise within
// a UTC day" compares against the live rate AND the strictest rate the log holds for the day; a live file that differs
// from what the log last saw (a hand edit, a revert, a push of a branch without the guard's commit) is logged once as a
// 'drift' row and the guard acts on the live value (lowering it again when the day's log says so).
// An INVALID live file (missing, not JSON, wrong shape, rate not 0/1/2/4: what makes build.mjs fail) is not rate 0: it
// is never the current rate, the floor or a noop. It is logged once a day ('invalid') and REPAIRED by a commit of the
// rate the ladder decides (never above the day's strictest logged rate), under the same intent-row and cap rules.
//
// st_rate_log rows: the reason starts with the row's kind (no status column in 0014):
//   pending:   an intent, written BEFORE the commit (review I1); becomes committed: (commit_oid set), noop: (the file at
//              the commit's head already held the rate) or failed: (the commit did not land). A pending row whose update
//              failed after a landed commit stays pending: the live file then holds the rate, so nothing is committed
//              again, and the row still counts toward the day's cap.
//   limit:     a change wanted after the day's MAX_COMMITS_PER_DAY attempts (logged once per rate and day, not made)
//   drift:     the live file differs from the log (rate = the live rate)
//   invalid:   the live file is invalid (a short fixed reason, never its content; rate = the last rate the log knows)
//   note:      something worth knowing (stats.budget not set, or not readable: the default share is used)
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
function ladder(counter, account, share, accountOff = ACCOUNT_OFF) {
  if (account >= accountOff) return { rate: 0, reason: `account ${fmt(account)} >= ${fmt(accountOff)} Worker requests today` };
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
export function decideRate({ counter, account, share = DEFAULT_SHARE, current = 1, utcHour, sameDay, accountOff = ACCOUNT_OFF } = {}) {
  if (!isCount(counter) || !isCount(account)) throw new Error('guard_bad_input');
  if (!Number.isInteger(accountOff) || accountOff < ACCOUNT_OFF) throw new Error('guard_bad_input');
  if (!Number.isInteger(share) || share < 1) throw new Error('guard_bad_input');
  if (!STATS_RATES.includes(current)) throw new Error('guard_bad_input');
  const same = typeof sameDay === 'boolean' ? sameDay : Number.isInteger(utcHour) && utcHour > 0;
  const want = ladder(counter, account, share, accountOff);
  if (!same) {
    if (want.rate === 1 && current !== 1) return { rate: 1, reason: `new UTC day: ${want.reason}` };
    return want;
  }
  if (SEVERITY[current] > SEVERITY[want.rate]) {
    return { rate: current, reason: `kept ${current}: the guard never raises the rate during a UTC day (${want.reason})` };
  }
  return want;
}

// The account level at which the counter is switched off. 85,000 is 85% of the Free plan's 100,000 Worker requests a day. An
// account on a paid Workers plan has no such daily limit (the owner's account logs 190,000 to 280,000 a day, which the Free plan
// cannot serve), so the CMS variable STATS_ACCOUNT_OFF may raise the level (a whole number from 85,000 to 100,000,000); anything
// else, or nothing, keeps 85,000, so a mistyped value can never lower the protection.
export function accountOffOf(env) {
  const raw = typeof env?.STATS_ACCOUNT_OFF === 'string' ? env.STATS_ACCOUNT_OFF.trim() : env?.STATS_ACCOUNT_OFF;
  const n = typeof raw === 'string' ? (/^[0-9]{1,9}$/.test(raw) ? Number(raw) : NaN) : raw;
  return Number.isInteger(n) && n >= ACCOUNT_OFF && n <= 100_000_000 ? n : ACCOUNT_OFF;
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

// The readers' Analytics Engine points of the UTC day so far: views and events, never what was set aside (kind 'x').
async function counterToday(env, since, now) {
  const sql = aeSelect(env, { select: [{ agg: 'n', as: 'n' }], where: [{ col: 'kind', op: 'IN', value: ['v', 'e'] }], since, until: now + 1 });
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

// The live rate file as the site builder judges it (statsSetting() in scripts/lib/render.mjs; build.mjs FAILS the build
// on any of its errors, so an invalid file is not "rate 0": every later deploy breaks until it is repaired).
// Valid: { rate, set } . Invalid: { invalid: true, why } with a short fixed reason (never the file's content).
export function liveRate(text) {
  if (typeof text !== 'string') return { invalid: true, why: 'the file is missing' };
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return { invalid: true, why: 'the file is not JSON' };
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { invalid: true, why: 'the file is not a JSON object' };
  if (!STATS_RATES.includes(v.rate)) return { invalid: true, why: '"rate" is not 0, 1, 2 or 4' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v.set)) || typeof v.reason !== 'string') return { invalid: true, why: '"set" or "reason" is missing or wrong' };
  return { rate: v.rate, set: v.set };
}

// The share from the site.config.json text: { share, state: 'ok' | 'not_set' | 'unreadable' }. A missing stats.budget
// is what the builder defaults to 50,000 too; an unreadable file or a bad value is a read failure.
function shareFromConfig(text) {
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch {
    return { share: DEFAULT_SHARE, state: 'unreadable' };
  }
  if (cfg?.stats?.budget === undefined) return { share: DEFAULT_SHARE, state: 'not_set' };
  const s = shareOf(cfg);
  return s === null ? { share: DEFAULT_SHARE, state: 'unreadable' } : { share: s, state: 'ok' };
}

const kindOf = (row) => (row.commit_oid ? 'committed' : /^([a-z]+):/.exec(row.reason || '')?.[1] || '');

// Today's rows plus the latest row (any day) that says what the file held.
const STATE_SQL = `SELECT rowid AS id, at, utc_day, rate, reason, commit_oid FROM st_rate_log
  WHERE utc_day = ? OR rowid = (SELECT rowid FROM st_rate_log
    WHERE commit_oid IS NOT NULL OR reason LIKE 'committed:%' OR reason LIKE 'noop:%' OR reason LIKE 'pending:%' OR reason LIKE 'drift:%'
    ORDER BY at DESC, rowid DESC LIMIT 1)
  ORDER BY at, rowid`;

const clip = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
// the file's reason (statsRateOk allows 200 characters, one line)
const clipFileReason = (s) => clip(s).slice(0, 200);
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
    const r = files.configText === null ? { share: DEFAULT_SHARE, state: 'unreadable' } : shareFromConfig(files.configText);
    shareCache = { share: r.share, at: now, ok: r.state !== 'unreadable', state: r.state };
    if (r.state === 'unreadable') console.warn(`stats guard: site.config.json stats.budget could not be read; the default share ${DEFAULT_SHARE} is used`);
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
  const out = { rate: live.invalid ? null : live.rate, counter, account, share };
  if (shareCache.state !== 'ok') out.shareDefault = true;
  // the rate column of note rows: the live rate, or (invalid file) the last rate the log knows, else 1
  const known = live.invalid ? (view?.rate ?? 1) : live.rate;

  // 3. Notes: drift (once per change of the live value), an invalid file (once a day), a defaulted share (once a day).
  const notes = [];
  if (live.invalid) {
    out.invalid = live.why;
    if (!todays.some((r) => r.kind === 'invalid')) {
      notes.push(logRow(env, now, today, known, `invalid: the live content/stats-rate.json is invalid (${live.why}); the site build fails until it is repaired`));
    }
  } else if (view && view.rate !== live.rate) {
    notes.push(logRow(env, now, today, live.rate, `drift: the live file says ${live.rate}, the log last said ${view.rate}; acting on the live value`));
    out.drift = true;
    todays.push({ utc_day: today, rate: live.rate, kind: 'drift' });
  }
  if (shareCache.state !== 'ok' && !todays.some((r) => r.kind === 'note')) {
    const text = shareCache.state === 'not_set'
      ? `note: site.config.json stats.budget not set, using default ${fmt(DEFAULT_SHARE)}`
      : `note: site.config.json stats.budget could not be read; default share ${fmt(DEFAULT_SHARE)} used`;
    notes.push(logRow(env, now, today, known, text));
  }
  if (notes.length) await env.DB.batch(notes);

  // 4. The decision: never above the live rate (when the file is valid) or the day's strictest logged rate, within the
  // UTC day. An invalid file is never the current rate nor the floor: only the day's log is.
  const dayView = todays.filter((r) => VIEW.has(r.kind));
  const sameDay = dayView.length > 0 || (!live.invalid && live.set === today);
  let floor = live.invalid ? null : live.rate;
  if (sameDay) for (const r of dayView) floor = floor === null ? r.rate : stricter(floor, r.rate);
  let decision = decideRate({ counter, account, share, current: floor ?? 1, utcHour, sameDay: sameDay && floor !== null, accountOff: accountOffOf(env) });
  if (live.invalid) decision = { rate: decision.rate, reason: clipFileReason(`repair (${live.why}): ${decision.reason}`) };
  out.reason = decision.reason;
  if (!live.invalid && decision.rate === live.rate) return out;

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
  if (!Number.isInteger(id) || id < 1) {
    // Fail safe: without the row's id its outcome could not be recorded, so no commit this run. The pending row (if
    // written) counts toward the cap; the cron records this failure in st_jobs.
    console.error('stats guard: the intent row gave no id; no commit this run');
    throw failed('guard_commit_failed', { reason: 'intent row id missing; no commit made' });
  }
  let landed = null;
  try {
    const head = await gh(env).headOid();
    const atHead = liveRate((await readFiles(env, head, false)).rateText);
    if (!atHead.invalid && atHead.rate === decision.rate) {
      await markRow(env, id, `noop: the file already holds ${decision.rate} (${decision.reason})`).run();
      return { ...out, rate: decision.rate, reason: decision.reason, noop: true };
    }
    landed = await commitStatsRate(env, { rate: decision.rate, set: today, reason: clipFileReason(decision.reason) }, head);
    await env.DB.batch([
      markRow(env, id, `committed: ${decision.reason}`, landed),
      env.DB.prepare('INSERT INTO audit (at, actor_id, action, target, detail_json) VALUES (?, NULL, ?, ?, ?)')
        .bind(now, 'stats.rate', STATS_RATE_PATH, JSON.stringify({ actor: 'system', rate: decision.rate, from: live.invalid ? 'invalid' : live.rate, reason: decision.reason, commit: landed })),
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
