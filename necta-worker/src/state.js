// The run's state: one row in D1 (necta_runs) and one event for every change. Every change names the states it may start from in its own WHERE,
// so two people, two workers or a late answer can never undo each other.
import { examDef } from '../../scripts/lib/necta-exams.mjs';

export const STALE_MS = 5 * 60e3; // longer than any one request with its redirects: after this the holder is gone
export const OPEN_MS = 65e3; // one request with its redirects is over by then
/** For a WHERE: no download runs, and none that was just stopped can still have a request open. One value: now - OPEN_MS. */
export const NOBODY_ASKS = "NOT EXISTS (SELECT 1 FROM necta_runs WHERE state = 'downloading' OR (holder IS NOT NULL AND beat > ?))";
export const downloads = async (env, now) => !(await env.DB.prepare(`SELECT 1 AS free WHERE ${NOBODY_ASKS}`).bind(now - OPEN_MS).first());
// and the other way round: a download waits for a check to end. One value: now.
const NO_CHECK = 'NOT EXISTS (SELECT 1 FROM necta_check WHERE lease > ?)';
export const JOB = ['checking', 'preparing', 'making the post']; // the states of the preparation on GitHub, in order
export const WORKING = ['downloading', ...JOB];
export const FAULTS_MAX = 8;
export const RESUMABLE = ['paused', 'needs attention'];
const inList = (list) => `(${list.map((s) => `'${s}'`).join(', ')})`;

export const getRun = (env, id) => env.DB.prepare('SELECT * FROM necta_runs WHERE id = ?').bind(id).first();
/** The label the owner gave an exam the website did not know, as scripts/lib/results-exams.mjs wants it, or null. */
export const labelOf = async (env, cat) => { const l = await env.DB.prepare('SELECT * FROM necta_labels WHERE exam = ?').bind(cat).first(); return l && { cat, reads: l.reads, name: l.name, about: l.about }; };
export const activeRun = (env) => env.DB.prepare('SELECT * FROM necta_runs WHERE active = 1').first();
export const events = async (env, id) => (await env.DB.prepare('SELECT at, state, note FROM necta_events WHERE run_id = ? ORDER BY id').bind(id).all()).results;
const note = (env, id, at, state, text = '') => env.DB.prepare('INSERT INTO necta_events (run_id, at, state, note) VALUES (?, ?, ?, ?)').bind(id, at, state, text).run();

/** Moves the run to `to` when it is in one of `from`. `set` = more columns. False when it was not. */
export async function move(env, id, from, to, now, text = '', set = {}) {
  const keys = Object.keys(set);
  const r = await env.DB.prepare(`UPDATE necta_runs SET state = ?, note = ?, updated_at = ?${keys.map((k) => `, ${k} = ?`).join('')} WHERE id = ? AND state IN ${inList(from)}`)
    .bind(to, text, now, ...Object.values(set), id).run();
  if (!r.meta.changes) return false;
  await note(env, id, now, to, text);
  return true;
}
const must = async (ok, what) => { if (!(await ok)) throw new Error(`This run cannot be ${what} now`); };

export async function startRun(env, { exam, address, by, reads = '' }, now) {
  const def = examDef(exam, String(address || '-'), reads); // refuses anything but NECTA's own results address of this exam and year
  let r;
  try {
    r = await env.DB.prepare('INSERT INTO necta_runs (exam, address, home, reads, state, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)')
      .bind(exam, def.indexUrl, def.host, def.as === def.cat ? '' : def.as, 'downloading', by ?? null, now, now).run();
  } catch (e) { if (/UNIQUE/i.test(String(e.message))) throw new Error('Another run is already active'); throw e; }
  const id = Number(r.meta.last_row_id);
  await note(env, id, now, 'downloading');
  return id;
}
export const pauseRun = (env, id, now) => must(move(env, id, WORKING, 'paused', now, '', { job: null }), 'paused');
const FRESH = { strange: 0, silent: 0, faults: 0, job: null, job_tries: 0, wake: 0, ask: '' };
/** Goes on, or tries again after a stop. When too many pages were blank or missing, exactly those are asked for again and the list is read again. */
export async function resumeRun(env, id, now) {
  const run = await getRun(env, id);
  if (run?.step) { // it stopped while publishing: the same step again
    await must(move(env, id, ['needs attention'], 'publishing', now, '', { step_tries: 0, step_next: 0, step_at: now }), 'started again');
    await env.DB.prepare('UPDATE necta_parts SET tries = 0 WHERE run_id = ?').bind(id).run();
    return;
  }
  await must(move(env, id, RESUMABLE, 'downloading', now, '', run?.ask === 'pages' ? { ...FRESH, again: 1, look2_at: null, look2_total: null } : FRESH), 'started again');
}
/** "The number is right, go on": only after a stop for that reason, and only for the number that was shown. */
export async function acceptNumber(env, id, total, now) {
  const run = await getRun(env, id);
  if (run?.state !== 'needs attention' || run.ask !== 'number' || run.total !== total) throw new Error('This number cannot be confirmed now');
  await must(move(env, id, ['needs attention'], 'downloading', now, `The number of schools was confirmed: ${total}`, { ...FRESH, accepted: total }), 'started again');
}
export async function cancelRun(env, id, now) {
  const run = await getRun(env, id);
  if (run?.step && !run.sent && !run.commit_oid) return must(move(env, id, ['needs attention'], 'cancelled', now, '', { active: null, job: null, step: '', ended_at: now }), 'cancelled'); // nothing was sent: nothing to take back
  if (run?.step) return must(move(env, id, ['needs attention'], 'taking off', now, '', { ...OFF, step_at: now, ended_at: now }), 'cancelled'); // something may be public already: it is taken back
  await must(move(env, id, [...WORKING, ...RESUMABLE, 'ready to preview'], 'cancelled', now, '', { active: null, job: null, ended_at: now }), 'cancelled');
}
const OFF = { active: null, step: 'off-post', step_tries: 0, step_next: 0, ask: '' };
/** Publish: exactly this prepared result, once. False when the run is not waiting for it any more. */
export const publishRun = async (env, id, result, by, now) => {
  await env.DB.prepare("DELETE FROM necta_parts WHERE run_id = ?1 AND EXISTS (SELECT 1 FROM necta_runs WHERE id = ?1 AND state = 'ready to preview')").bind(id).run(); // of an earlier attempt
  const r = await env.DB.prepare("UPDATE necta_runs SET sent = 0, listed = 0, commit_oid = NULL, state = 'publishing', note = '', updated_at = ?1, step = 'files', step_at = ?1, step_tries = 0, step_next = 0, acted_by = ?2 WHERE id = ?3 AND state = 'ready to preview' AND opened = 1 AND result = ?4").bind(now, by, id, result).run();
  if (r.meta.changes) await note(env, id, now, 'publishing');
  return !!r.meta.changes;
};
export const takeOffRun = (env, id, by, now) => move(env, id, ['live'], 'taking off', now, '', { ...OFF, step_at: now, acted_by: by });
/** The post again with the next cover, from the pages that are here already. The new job's name, or null when the run is not waiting for the owner. */
export async function nextCover(env, id, now) {
  const run = await getRun(env, id), job = crypto.randomUUID();
  if (!run || !await move(env, id, ['ready to preview'], 'checking', now, '', { job, job_tries: 1, beat: now, cover: run.cover + 1, result: null, opened: 0, preview: null, preview_until: null })) return null;
  return job;
}
export const attention = (env, id, now, text, ask = '') => move(env, id, WORKING, 'needs attention', now, text, { job: null, ask });
export const setCounts = (env, id, set) => env.DB.prepare(`UPDATE necta_runs SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(set), id).run();
export const toChecking = (env, id, now, job) => move(env, id, ['downloading'], 'checking', now, '', { job, job_tries: 1, beat: now });
/** A new job for a preparation that went silent. False when the run is no longer the one that was looked at. */
export const newJob = async (env, run, now, job) => !!(await env.DB.prepare(`UPDATE necta_runs SET job = ?, job_tries = job_tries + 1, beat = ?, state = 'checking' WHERE id = ? AND job = ? AND state IN ${inList(JOB)}`).bind(job, now, run.id, run.job).run()).meta.changes;

/** What the preparation says about itself. Everything is refused (false) when `job` is not the run's job any more. */
async function fromJob(env, id, job, now, to, text, set = {}) {
  const run = await getRun(env, id);
  if (!run || !job || run.job !== job || !JOB.includes(run.state)) return false;
  if (run.state === to || (JOB.includes(to) && JOB.indexOf(to) < JOB.indexOf(run.state))) return !!(await env.DB.prepare('UPDATE necta_runs SET beat = ? WHERE id = ? AND job = ?').bind(now, id, job).run()).meta.changes;
  const r = await env.DB.prepare(`UPDATE necta_runs SET state = ?, note = ?, beat = ?, updated_at = ?${Object.keys(set).map((k) => `, ${k} = ?`).join('')} WHERE id = ? AND job = ? AND state = ?`).bind(to, text, now, now, ...Object.values(set), id, job, run.state).run();
  if (!r.meta.changes) return fromJob(env, id, job, now, to, text, set); // the row changed since it was read: look again
  await note(env, id, now, to, text);
  return true;
}
export const jobStep = async (env, id, job, now, state) => JOB.includes(state) && fromJob(env, id, job, now, state, '');
export const jobReady = (env, id, job, now) => fromJob(env, id, job, now, 'ready to preview', '', { job: null, result: job, opened: 0, preview: null, preview_until: null });
export const jobAttention = (env, id, job, now, text, ask = '') => fromJob(env, id, job, now, 'needs attention', text, { job: null, ask });

/** This worker becomes the only one that may ask NECTA, one second from now (whoever asked last did so before this moment). Null while another one is alive. */
export async function claim(env, id, holder, now) {
  const r = await env.DB.prepare(`UPDATE necta_runs SET holder = ?, wake = 0, beat = ? WHERE id = ? AND state = 'downloading' AND (holder IS NULL OR holder = ? OR beat < ?) AND ${NO_CHECK}`).bind(holder, now, id, holder, now - STALE_MS, now).run();
  return r.meta.changes ? getRun(env, id) : null;
}
/** Leave for ONE request. False when the run was paused, cancelled or taken over: then nothing may be asked or written any more. */
export const beat = async (env, id, holder, now) => !!(await env.DB.prepare("UPDATE necta_runs SET beat = ? WHERE id = ? AND holder = ? AND state = 'downloading'").bind(now, id, holder).run()).meta.changes;
/** May the page that just arrived still be kept? Yes after a pause (it is paid for), no after a cancel or when another worker took over. */
export const mine = async (env, id, holder) => !!(await env.DB.prepare("SELECT 1 AS ok FROM necta_runs WHERE id = ? AND holder = ? AND state IN ('downloading', 'paused')").bind(id, holder).first());
export const release = (env, id, holder, wake = 0) => env.DB.prepare('UPDATE necta_runs SET holder = NULL, wake = ? WHERE id = ? AND holder = ?').bind(wake, id, holder).run();

/** Runs whose download must be started now: new ones, waited ones, and ones whose worker is gone. At most one row exists. */
export const due = async (env, now) => (await env.DB.prepare(`SELECT * FROM necta_runs WHERE active = 1 AND state = 'downloading' AND ((holder IS NULL AND wake <= ?) OR (holder IS NOT NULL AND beat < ?)) AND ${NO_CHECK}`).bind(now, now - STALE_MS, now).all()).results;
/** Cancelled runs whose folder is still there and in which nobody writes any more. */
export const toEmpty = async (env, now) => (await env.DB.prepare("SELECT id FROM necta_runs WHERE state = 'cancelled' AND cleaned = 0 AND (holder IS NULL OR beat < ?) LIMIT 3").bind(now - STALE_MS).all()).results;
