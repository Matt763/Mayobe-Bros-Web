// NECTA Results, the CMS Worker's side: the app's screen (/v1/necta…, the owner only, mayobebros.com only) and what the downloader
// (necta-worker/) asks of this Worker by service binding: start the preparation on GitHub, tell the owner. The run is changed only through
// necta-worker/src/state.js. Nothing here asks NECTA: the downloader does a check, through mayobebros.com (necta-worker/src/check.js).
import { json, error, readJson } from './http.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { limit } from './limits.js';
import { ghFetch, installationToken } from './github.js';
import { sendMail, nectaEmail } from './mail.js';
import { examDef, knownExam } from '../../scripts/lib/necta-exams.mjs';
import { CATEGORIES_FILE, heroOf, labelPage, okAbout, okLabel, okName, sectionOf, suggestLabel } from '../../scripts/lib/results-exams.mjs';
import * as S from '../../necta-worker/src/state.js';
import { askCheck, checkFailed } from '../../necta-worker/src/check.js';
import { fileOf, resultOf } from '../../necta-worker/src/result.js';
import { newToken, PREVIEW_MS } from '../../necta-worker/src/preview.js';

const OWNER = { roles: ['owner'] }, EXAM = /^[a-z]{2,8}-\d{4}$/;
const LOOK_MS = 10 * 60e3, MAKE_MS = 15 * 60e3;
const clock = (env) => (env.NECTA_NOW || Date.now)(); // the test copy's clock runs faster
const site = (env) => String(env.NECTA_SITE || 'https://mayobebros.com').replace(/\/$/, '');
const PUBLIC = 'https://mayobebros.com'; // where a published post is
const publishing = (env) => env.NECTA_PUBLISH === 'on';
/** Minutes from Publish to live: a cautious 100 files a second, then the website's own build and the checks. Not measured with a large exam yet. */
export const minutesToLive = (files) => 5 + Math.ceil((files || 0) / 6000);
/** How far publishing is: the step, and the files while they are copied. */
async function progress(env, run) {
  if (!run.step || run.state === 'live') return null;
  const c = run.step === 'files' ? await env.DB.prepare("SELECT coalesce(sum(last - first), 0) AS total, coalesce(sum(CASE WHEN done = 1 THEN last - first END), 0) AS done FROM necta_parts WHERE run_id = ? AND step = 'files'").bind(run.id).first() : { total: 0, done: 0 };
  return { step: { files: 'files', list: 'files', post: 'post', site: 'site', check: 'check' }[run.step] ?? 'files', done: c.done, total: c.total, trying: run.step_tries > 0 };
}
export const nameOf = (exam) => exam.toUpperCase().replace('-', ' ');
const supported = (exam, address, reads = '') => { try { examDef(exam, address, reads); return true; } catch { return false; } };
/**
 * May this exam be created? An exam the website does not know (scripts/lib/results-exams.mjs) needs its label first: `needs` = what the form begins
 * with. Once a post of the exam has been on the website its label is there, and the next year is like any other exam.
 */
async function standing(env, f) {
  const cat = f.exam.split('-')[0], can = supported(f.exam, f.address, f.reads);
  if (!can || knownExam(cat)) return { can, needs: null };
  const label = await S.labelOf(env, cat);
  if (label && await env.DB.prepare("SELECT 1 AS x FROM necta_runs WHERE exam LIKE ? AND commit_oid IS NOT NULL").bind(`${cat}-%`).first()) return { can, needs: null };
  const { name, about } = label ?? suggestLabel(cat, f.reads);
  return { can: false, needs: { name, about, title: sectionOf({ cat }).name } };
}
/** Minutes for a whole run: a second for a page, the ten minutes between the two looks, and making the post. */
export const minutesFor = (schools) => (schools ? Math.ceil(schools / 60) + 25 + Math.ceil(schools / 1500) : null);

// ---------- what the downloader asks ----------

export async function startPreparation(env, { id, job }) {
  if (!Number.isInteger(id) || !/^[0-9a-f-]{36}$/.test(job)) throw new Error('bad request');
  const res = await ghFetch(env, `https://api.github.com/repos/${encodeURIComponent(env.GH_OWNER)}/${encodeURIComponent(env.GH_REPO)}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await installationToken(env)}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mayobe-cms', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: 'necta-prepare', client_payload: { run: id, job } }),
  });
  if (res.status !== 204) throw new Error(`GitHub answered ${res.status}.`);
}
export async function tellOwner(env, { kind, exam, note, at }) {
  if (!EXAM.test(exam)) throw new Error('bad request');
  const owners = (await env.DB.prepare("SELECT id, email FROM users WHERE role = 'owner' AND active = 1").all()).results;
  const f = kind === 'found' ? await env.DB.prepare('SELECT * FROM necta_found WHERE exam = ?').bind(exam).first() : null, { can, needs } = f ? await standing(env, f) : { can: true };
  const mail = nectaEmail({ kind: can ? kind : needs ? 'new label' : 'unsupported', name: nameOf(exam), note, at });
  for (const { id, email } of owners) { const r = await sendMail(env, { to: email, ...mail, once: `necta/${id}/${kind.replace(/ /g, '-')}/${exam}/${at}` }); if (!r.ok) throw new Error(r.code); }
}

// ---------- the state the screen shows ----------

const found = async (env, f) => { const { can, needs } = await standing(env, f); return { exam: f.exam, name: nameOf(f.exam), schools: f.schools, guess: !!f.guess, minutes: can || needs ? minutesFor(f.schools) : null, supported: can, label: needs }; };
const rank = (f) => (f.supported ? 2 : f.label ? 1 : 0);
function minutesLeft(run, now) {
  if (run.state !== 'downloading' || !run.total) return null;
  const look = run.look2_at ? 0 : Math.max(0, (run.look1_at || now) + LOOK_MS - now), pages = (run.total - run.done) * 1000;
  return Math.max(1, Math.ceil((Math.max(look, pages) + MAKE_MS) / 60e3));
}
async function runView(env, run, now) {
  if (!run) return null;
  const r = run.state === 'ready to preview' || run.state === 'publishing' ? await resultOf(env, run) : null;
  const label = r?.files?.includes(CATEGORIES_FILE) ? await S.labelOf(env, run.exam.split('-')[0]) : null; // this run adds the label, too
  return {
    id: run.id, exam: run.exam, name: nameOf(run.exam), state: run.state, note: run.note, ask: run.ask,
    total: run.total, done: run.done, missing: run.missing, minutesLeft: minutesLeft(run, now),
    waiting: run.state === 'downloading' && run.total > 0 && run.done >= run.total && !run.look2_at,
    startedAt: run.created_at, updatedAt: run.updated_at, steps: (await S.events(env, run.id)).map(({ state, at }) => ({ state, at })),
    report: run.state === 'needs attention' && !run.step && !!(await reportOf(env, run)), publish: await progress(env, run),
    result: r?.page ? {
      hash: r.hash, title: r.page.title, description: r.page.description, address: `${PUBLIC}${r.page.address}`, checks: r.checks, now: r.now, last: r.last, minutesToLive: r.size ? minutesToLive(r.size.now) : null, older: r.size?.older ?? 0,
      label: label && { title: sectionOf(label).name, name: label.name, about: label.about, address: `${PUBLIC}${labelPage(label.cat)}` },
      opened: !!run.opened, preview: run.preview && run.preview_until > now ? { until: run.preview_until } : null,
    } : null,
  };
}
async function state(env) {
  const now = clock(env), c = await env.DB.prepare('SELECT * FROM necta_check WHERE id = 1').first(), run = await S.activeRun(env);
  const all = (await env.DB.prepare('SELECT * FROM necta_found ORDER BY first_at DESC, exam LIMIT 20').all()).results.filter((f) => f.exam !== run?.exam);
  const past = (await env.DB.prepare('SELECT * FROM necta_runs WHERE active IS NULL ORDER BY id DESC LIMIT 50').all()).results;
  const live = new Set(past.filter((r) => ['live', 'taking off'].includes(r.state)).map((r) => r.exam)); // the next check takes them off the list
  return json({
    now, check: { at: c.at, ok: !!c.ok, running: c.lease > now, note: c.note, auto: !!c.auto },
    found: (await Promise.all(all.filter((f) => !f.ignored_at && !live.has(f.exam)).map((f) => found(env, f)))).sort((a, b) => rank(b) - rank(a)), ignored: await Promise.all(all.filter((f) => f.ignored_at).map((f) => found(env, f))),
    run: await runView(env, run, now), publishing: publishing(env),
    history: past.map((r) => ({
      id: r.id, exam: r.exam, name: nameOf(r.exam), state: r.state, at: r.ended_at ?? r.updated_at, minutes: Math.round(((r.ended_at ?? r.updated_at) - r.created_at) / 60e3), schools: r.total, note: ['taking off', 'taken off', 'cancelled'].includes(r.state) ? r.note : '',
      url: r.state === 'live' ? `${PUBLIC}/post/educational/results/necta-${r.exam.split('-')[0]}-results-${r.exam.split('-')[1]}/` : null,
    })),
  });
}
/** What "Copy report for Claude" copies: the page structure without pupil data, or the program's own fault. Null when there is neither. */
async function reportOf(env, run) {
  const at = `runs/${run.id}`, list = (await env.WORK.list({ prefix: `${at}/out/` })).objects.map((o) => o.key);
  for (const key of [`${at}/unknown-layout.txt`, ...list.filter((k) => k.endsWith('/unknown-layout.txt'))]) { const o = await env.WORK.get(key); if (o) return (await o.text()).slice(0, 60000); }
  for (const key of list.filter((k) => k.endsWith('/result.json'))) { const f = JSON.parse(await (await env.WORK.get(key)).text()).fault; if (f) return `NECTA Results, ${nameOf(run.exam)}, run ${run.id}\n${String(f).slice(0, 20000)}`; }
  return /fault in the program/.test(run.note) ? `NECTA Results, ${nameOf(run.exam)}, run ${run.id}\n${run.note}` : null;
}

// ---------- the app's routes ----------

const gate = async (request, env, bucket = 'necta') => { const { user } = await requireSession(env, request, OWNER); await limit(env, user, bucket); return user; };
/** The body, which may hold exactly these keys. */
async function body(request, keys) {
  const b = await readJson(request, 1024);
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).sort().join() !== Object.keys(keys).sort().join() || !Object.entries(keys).every(([k, ok]) => ok(b[k]))) throw error(400, 'bad_request');
  return b;
}
const isExam = (v) => typeof v === 'string' && EXAM.test(v);
const act = (action, change, bucket) => async (request, m, env) => {
  const user = await gate(request, env, bucket), id = m[1] ? Number(m[1]) : null;
  const about = await change({ request, env, user, id, run: id ? await S.getRun(env, id) : null, now: clock(env) });
  await audit(env, user.id, `necta.${action}`, about?.target ?? (id ? (await S.getRun(env, id))?.exam : null), about?.detail ?? (id ? { run: id } : {}));
  return about?.answer ? json(about.answer) : state(env);
};
const notNow = async (p) => { try { await p; } catch { throw error(409, 'not_now'); } };

/** The same answer for a caller that was already checked (notices.js, which hands on names and states only). */
export const nectaState = (env) => state(env);
export const nectaRoute = async (request, _m, env) => { await gate(request, env); return state(env); };
const check = act('checked', async ({ env, user, now }) => {
  const ticket = await askCheck(env, now, user.id);
  if (!ticket) throw error(409, await S.downloads(env, now) ? 'download_running' : 'check_running');
  try { const r = await env.NECTA.fetch(`${site(env)}/necta-run/check/${ticket}/go`, { method: 'POST', signal: AbortSignal.timeout(22e3) }); if (!r.ok) throw new Error(String(r.status)); await r.arrayBuffer(); } catch { await checkFailed(env, ticket, clock(env)); }
}, 'nectacheck');
const auto = act('quiet_check', async ({ request, env }) => {
  const { on } = await body(request, { on: (v) => typeof v === 'boolean' });
  await env.DB.prepare('UPDATE necta_check SET auto = ? WHERE id = 1').bind(on ? 1 : 0).run();
  return { detail: { on } };
});
const put = (action, sql) => act(action, async ({ request, env, now }) => {
  const { exam } = await body(request, { exam: isExam });
  if (!(await env.DB.prepare(sql).bind(...(sql.includes('?2') ? [exam, now] : [exam])).run()).meta.changes) throw error(404, 'not_found');
  return { target: exam };
});
const ignore = put('ignored', 'UPDATE necta_found SET ignored_at = ?2 WHERE exam = ?1');
const restore = put('restored', 'UPDATE necta_found SET ignored_at = NULL WHERE exam = ?1');
const start = act('started', async ({ request, env, user, now }) => {
  const { exam } = await body(request, { exam: isExam });
  const f = await env.DB.prepare('SELECT * FROM necta_found WHERE exam = ? AND ignored_at IS NULL').bind(exam).first();
  if (!f) throw error(404, 'not_found');
  if (!(await standing(env, f)).can) throw error(409, 'not_supported');
  await begin(env, f, user, now);
  return { target: exam };
});
async function begin(env, { exam, address, reads }, user, now) {
  if (await env.DB.prepare("SELECT 1 AS x FROM necta_runs WHERE exam = ? AND state = 'taking off'").bind(exam).first()) throw error(409, 'taking_off');
  try { await S.startRun(env, { exam, address, by: user.id, reads }, now); } catch (e) { if (/already active/.test(e.message)) throw error(409, 'run_active'); throw e; }
}
/** The label of an exam the website does not know, and with it the work on its post. Nothing is on the website before Publish. */
const addLabel = act('label_added', async ({ request, env, user, now }) => {
  const { exam, name, about } = await body(request, { exam: isExam, name: okName, about: okAbout });
  const f = await env.DB.prepare('SELECT * FROM necta_found WHERE exam = ? AND ignored_at IS NULL').bind(exam).first(), [cat] = exam.split('-');
  if (!f) throw error(404, 'not_found');
  if (!(await standing(env, f)).needs) throw error(409, 'not_supported');
  if (await S.activeRun(env)) throw error(409, 'run_active');
  okLabel({ cat, reads: f.reads, name, about });
  await env.DB.prepare('INSERT INTO necta_labels (exam, reads, name, about, created_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (exam) DO UPDATE SET reads = ?2, name = ?3, about = ?4, updated_at = ?6').bind(cat, f.reads, name, about, user.id, now).run();
  await begin(env, f, user, now);
  await audit(env, user.id, 'necta.started', exam, {});
  return { target: exam, detail: { label: sectionOf({ cat }).name } };
});
const pause = act('paused', ({ env, id, now }) => notNow(S.pauseRun(env, id, now)));
/** What an earlier stop left behind: a later stop must not show its report. */
const forget = async (env, id) => { const { objects } = await env.WORK.list({ prefix: `runs/${id}/out/` }); await env.WORK.delete([`runs/${id}/unknown-layout.txt`, ...objects.map((o) => o.key)]); };
const resume = act('resumed', async ({ env, id, run, now }) => { await notNow(S.resumeRun(env, id, now)); if (!run.step) await forget(env, id); }); // while publishing, that folder IS the result
const cancel = act('cancelled', ({ env, id, now }) => notNow(S.cancelRun(env, id, now)));
const accept = act('number_confirmed', async ({ request, env, id, now }) => {
  const { total } = await body(request, { total: (v) => Number.isInteger(v) && v > 0 });
  await notNow(S.acceptNumber(env, id, total, now));
  await forget(env, id);
  return { detail: { run: id, schools: total } };
});
const cover = act('another_cover', async ({ env, id, now }) => {
  const job = await S.nextCover(env, id, now);
  if (!job) throw error(409, 'not_now');
  try { await (env.NECTA_PREPARE || startPreparation)(env, { id, job }); } catch { /* the downloader asks again when the preparation stays silent */ }
});
const preview = act('preview_opened', async ({ env, id, run, now }) => {
  const r = run?.state === 'ready to preview' ? await resultOf(env, run) : null;
  if (!r) throw error(409, 'not_now');
  if (!run.preview || run.preview_until < now + 3600e3) await env.DB.prepare('UPDATE necta_runs SET preview = ?, preview_until = ? WHERE id = ? AND preview IS ?').bind(newToken(), now + PREVIEW_MS, id, run.preview).run();
  // read again: of two presses at once only one made the address, and both must hand out that one
  run = await env.DB.prepare("UPDATE necta_runs SET opened = 1 WHERE id = ? AND state = 'ready to preview' AND result = ? AND preview IS NOT NULL RETURNING *").bind(id, run.result).first();
  if (!run) throw error(409, 'not_now');
  const [cat, year] = run.exam.split('-'), at = `${site(env)}/necta-run/p/${run.preview}`;
  return { answer: { url: `${at}/post/`, school: `${at}/results/${cat}/${r.school}/${year}/`, until: run.preview_until } };
});
const publish = act('published', async ({ request, env, user, id, run, now }) => {
  const { hash } = await body(request, { hash: (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) });
  if (!publishing(env)) throw error(503, 'publish_off');
  if (run?.state !== 'ready to preview') throw error(409, 'not_now');
  if (!run.opened) throw error(409, 'not_opened');
  if ((await resultOf(env, run))?.hash !== hash) throw error(409, 'changed');
  if (!await S.publishRun(env, id, run.result, user.id, now)) throw error(409, 'not_now');
});
const takeOff = act('taken_off', async ({ env, user, id, now }) => {
  if (!publishing(env)) throw error(503, 'publish_off');
  if (!await S.takeOffRun(env, id, user.id, now)) throw error(409, 'not_now');
});
async function report(request, m, env) {
  await gate(request, env);
  const run = await S.getRun(env, Number(m[1])), text = run && await reportOf(env, run);
  return text ? json({ text }) : error(404, 'not_found');
}
async function picture(request, m, env) {
  await gate(request, env);
  const run = await S.getRun(env, Number(m[1])), slug = run && `necta-${run.exam.replace('-', '-results-')}`;
  const b = run?.result ? await fileOf(env, run, 'files', { cover: `assets/posts/${slug}.webp`, share: `assets/share/post-${slug}.jpg`, label: heroOf(run.exam.split('-')[0]) }[m[2]]) : null;
  if (!b) return error(404, 'not_found');
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return json({ type: m[2] === 'share' ? 'image/jpeg' : 'image/webp', data: btoa(s) });
}

const one = (rest) => new RegExp(`^/v1/necta/runs/([1-9][0-9]{0,8})/${rest}$`);
export const NECTA_ROUTES = [
  ['GET', /^\/v1\/necta$/, nectaRoute],
  ['POST', /^\/v1\/necta\/check$/, check],
  ['POST', /^\/v1\/necta\/auto$/, auto],
  ['POST', /^\/v1\/necta\/ignore$/, ignore],
  ['POST', /^\/v1\/necta\/restore$/, restore],
  ['POST', /^\/v1\/necta\/labels$/, addLabel],
  ['POST', /^\/v1\/necta\/runs$/, start],
  ['POST', one('pause'), pause],
  ['POST', one('resume'), resume],
  ['POST', one('cancel'), cancel],
  ['POST', one('accept'), accept],
  ['POST', one('cover'), cover],
  ['POST', one('preview'), preview],
  ['POST', one('publish'), publish],
  ['POST', one('take-off'), takeOff],
  ['GET', one('report'), report],
  ['GET', one('picture/(cover|share|label)'), picture],
];
