// The addresses the GitHub job may use, under mayobebros.com/necta-run/<run>/ . Every request carries GitHub's pass (oidc.js) and the job's name,
// which only the run row and that one job know; when the run was paused, cancelled or given to another job, every answer is 409 and the job stops.
//   GET  info                 what to prepare, the two looks and the names of the files to fetch
//   GET  raw/<file>           the downloaded pages, in bundles
//   GET  packed/<exam>/<n>    the packed results of the exam's other years, in bundles
//   POST step {state}         "still alive", with the step it is at
//   PUT  out/<file>           a part of the result (at most 60 MB each)
//   POST end {ok, text, ask}  finished
import { checkPass } from './oidc.js';
import { relay } from './relay.js';
import { preview } from './preview.js';
import { runCheck } from './check.js';
import * as S from './state.js';

const PART_MAX = 60e6;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
const no = (status) => json({ error: status === 409 ? 'gone' : 'no' }, status);
async function names(env, prefix) {
  const out = [];
  let cursor;
  do { const r = await env.WORK.list({ prefix, cursor }); out.push(...r.objects.map((o) => o.key.slice(prefix.length))); cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
const file = async (env, key) => { const o = await env.WORK.get(key); return o ? new Response(o.body, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } }) : no(404); };

export async function runnerApi(request, env, deps) {
  const path = new URL(request.url).pathname;
  const p = /^\/necta-run\/p\/([A-Za-z0-9_-]{43})\/([A-Za-z0-9/._-]{1,200})$/.exec(path);
  if (p) return preview(request, env, deps, p[1], p[2]); // the owner's private preview
  const c = /^\/necta-run\/check\/([0-9a-f-]{36})$/.exec(path);
  if (c) return request.method === 'POST' && await runCheck(env, deps, c[1]) ? json({ ok: true }) : no(404);
  // the CMS asks over its service binding; the check itself must come in through mayobebros.com, so this one only sends it there
  const g = /^\/necta-run\/check\/([0-9a-f-]{36})\/go$/.exec(path);
  if (g) { if (request.method !== 'POST') return no(404); try { await deps.check(g[1]); return json({ ok: true }); } catch { return no(502); } }
  const m = /^\/necta-run\/(\d{1,9})\/([a-z]+)(?:\/([a-z0-9/.-]{1,80}))?$/.exec(path);
  if (!m) return no(404);
  if (m[2] === 'ask' && !m[3]) return relay(request, env, deps, Number(m[1])); // the download's own way to NECTA
  const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '')?.[1];
  if (!token || !await checkPass(token, env, { fetchImpl: deps.fetchImpl, now: deps.now() })) return no(404); // the same answer as for an address that is not there
  const id = Number(m[1]), what = `${request.method} ${m[2]}`, rest = m[3] || '', job = request.headers.get('x-job') || '';
  const run = await S.getRun(env, id);
  if (!run || !job || run.job !== job || !S.JOB.includes(run.state)) return no(409);
  const at = `runs/${id}`;
  if (what === 'GET info' && !rest) {
    const cat = run.exam.split('-')[0];
    return json({
      exam: run.exam, address: run.address, label: run.reads ? { ...await S.labelOf(env, cat), reads: run.reads } : null, accepted: run.accepted, cover: run.cover, looks: [{ at: run.look1_at, total: run.look1_total }, { at: run.look2_at, total: run.look2_total }],
      raw: await names(env, `${at}/raw/`), packed: await names(env, `packed/${cat}-`).then((l) => l.map((n) => `${cat}-${n}`).filter((n) => !n.startsWith(`${run.exam}/`))),
    });
  }
  if (what === 'GET raw' && /^(index|\d{1,5})\.bin$/.test(rest)) return file(env, `${at}/raw/${rest}`);
  if (what === 'GET packed' && /^[a-z]{2,8}-\d{4}\/\d{1,3}\.bin$/.test(rest)) return file(env, `packed/${rest}`);
  if (what === 'POST step' && !rest) return await S.jobStep(env, id, job, deps.now(), (await request.json().catch(() => ({}))).state) ? json({ ok: true }) : no(409);
  if (what === 'PUT out' && /^(result\.json|unknown-layout\.txt|(files|packed|pages|older|preview)-\d{1,3}\.bin)$/.test(rest)) {
    const size = Number(request.headers.get('content-length'));
    if (!(size > 0 && size <= PART_MAX)) return no(413);
    await env.WORK.put(`${at}/out/${job}/${rest}`, request.body); // under the job's name: what an earlier job left can never be mixed in
    const after = await S.getRun(env, id);
    if (after.job !== job) { await env.WORK.delete(`${at}/out/${job}/${rest}`); return no(409); } // cancelled meanwhile: the folder may be emptied already
    return json({ ok: true });
  }
  if (what === 'POST end' && !rest) {
    const b = await request.json().catch(() => ({}));
    if (b.ok === true) {
      if (!await env.WORK.head(`${at}/out/${job}/result.json`)) return no(400);
      return await S.jobReady(env, id, job, deps.now()) ? json({ ok: true }) : no(409);
    }
    if (typeof b.text !== 'string' || !b.text || b.text.length > 300 || !['', 'number', 'pages'].includes(b.ask ?? '')) return no(400);
    return await S.jobAttention(env, id, job, deps.now(), b.text, b.ask ?? '') ? json({ ok: true }) : no(409);
  }
  return no(404);
}
