// Publish status: GET /v1/status/:oid[?slug=] -> { stage, steps, etaSeconds, failedStep?, url? }.
// Stages: queued (no run yet, or the run waits), building (the build job runs), deploying (the build is done and the
// deploy job runs, or the run succeeded but the site does not serve that commit yet), live (the site's /build.json
// reports this commit, or a commit that holds it) and failed (a job failed, or the run failed; failedStep names the
// first failing step).
// deploy.yml runs in the concurrency group `pages` without cancel-in-progress: a PENDING run is cancelled when a newer
// one queues, and the newer deploy carries the older commit. So a commit whose run was cancelled, or that has no run
// while a build made after it is live, is live when GitHub's compare says the live commit holds it ('ahead' or
// 'identical'); a cancelled run not yet carried by a live deploy is deploying (the newer run will carry it).
// At most 4 outbound requests per call, counted (the installation token included): build.json first, then the token
// and the commit's runs, then compare, the run's jobs, the recent deploy durations (for the estimate) or search.json
// (for the url) as room allows. The durations are remembered for 10 minutes, so later calls get an estimate for free.
import { json, error } from './http.js';
import { requireSession } from './session.js';
import { gh, ghFetch, nowMs } from './github.js';

const OID_RE = /^[0-9a-f]{40}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DURATIONS_TTL_MS = 10 * 60 * 1000;
const MAX_SUB = 4; // outbound requests per call, the token included
const BAD = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required', 'stale']);
const WAITING = new Set(['queued', 'waiting', 'pending', 'requested']);

let durationsCache = null; // { key, at (ms), list }
export function resetStatusCache() {
  durationsCache = null;
}

export function median(list) {
  const xs = list.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = xs.length >> 1;
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

// Median of the recent durations minus the seconds already elapsed, never below 0; null with no durations.
export function etaSeconds(durations, elapsed) {
  const m = median(durations ?? []);
  if (m == null) return null;
  return Math.max(0, Math.round(m - Math.max(0, elapsed)));
}

// A fresh copy of a file of the live site, never a cached one (query string + no-store); null on any problem.
async function siteJson(env, file) {
  try {
    const res = await ghFetch(env, `${env.SITE_ORIGIN}/${file}?t=${nowMs()}`, {
      headers: { 'User-Agent': 'mayobe-cms', 'Cache-Control': 'no-cache' },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function stepStatus(s) {
  if (s.status !== 'completed') return s.status === 'in_progress' ? 'running' : 'waiting';
  if (s.conclusion === 'success') return 'done';
  if (s.conclusion === 'skipped') return 'skipped';
  return BAD.has(s.conclusion) ? 'failed' : 'done';
}

const isJob = (j, name) => String(j.name ?? '').toLowerCase().startsWith(name);

// When this CMS made the commit (its audit row), in ms, or null when unknown.
async function commitTime(env, oid) {
  // another website's rows carry its id ("site":"<id>"); the first website's carry none. Each website sees its own only.
  const other = env.SITE_ID && env.SITE_ID !== 'mayobe' ? `"site":"${env.SITE_ID}"` : null;
  const row = await env.DB.prepare(
    `SELECT at FROM audit WHERE action IN ('post.published', 'post.unpublished', 'post.deleted', 'profile.published', 'site.settings', 'page.updated') AND instr(detail_json, ?1) > 0
      AND ${other ? 'instr(detail_json, ?2) > 0' : "instr(detail_json, '\"site\":') = 0 AND ?2 = ''"} ORDER BY id DESC LIMIT 1`,
  ).bind(oid, other ?? '').first();
  return row ? row.at : null;
}

// An env whose outbound requests are counted, so every path can stay within MAX_SUB.
function counted(env) {
  const budget = { n: 0 };
  const counter = { fetch: (url, init) => { budget.n += 1; return ghFetch(env, url, init); } };
  return [{ ...env, GITHUB: counter }, budget];
}

async function durations(env, api, fetchNow) {
  const key = `${env.GH_OWNER}/${env.GH_REPO}`;
  const now = nowMs();
  if (durationsCache && durationsCache.key === key && now - durationsCache.at < DURATIONS_TTL_MS) return durationsCache.list;
  if (!fetchNow) return [];
  try {
    const list = await api.recentDurations(10);
    durationsCache = { key, at: now, list };
    return list;
  } catch {
    return [];
  }
}

// GET /v1/status/:oid
export async function statusRoute(request, m, env) {
  await requireSession(env, request);
  const oid = m[1];
  if (!OID_RE.test(oid)) return error(400, 'bad_request');
  const slug = new URL(request.url).searchParams.get('slug');
  const [cenv, budget] = counted(env);
  const room = () => budget.n < MAX_SUB;

  const live = async () => {
    const out = { stage: 'live', steps: [], etaSeconds: 0 };
    if (slug && slug.length <= 200 && SLUG_RE.test(slug) && room()) {
      const list = await siteJson(cenv, 'data/search.json');
      const hit = Array.isArray(list) ? list.find((p) => p && p.s === slug) : null;
      if (hit && typeof hit.u === 'string' && hit.u.startsWith('/')) out.url = `${env.SITE_ORIGIN}${hit.u}`;
    }
    return json(out);
  };

  const build = await siteJson(cenv, 'build.json');
  const liveCommit = build && typeof build.commit === 'string' && OID_RE.test(build.commit) ? build.commit : null;
  if (liveCommit === oid) return live();

  const api = gh(cenv);
  // True when the live build already holds this commit (a later deploy carried it). One request; false on any doubt.
  const carried = async () => {
    if (!liveCommit || !room()) return false;
    try {
      const { status } = await api.compare(oid, liveCommit);
      return status === 'ahead' || status === 'identical';
    } catch {
      return false;
    }
  };

  let runs;
  try {
    ({ runs } = await api.runsFor(oid));
  } catch (e) {
    // GitHub has no workflow file .github/workflows/deploy.yml on this repository: nothing will ever build this commit, so
    // "building" would never end (found 2026-12-15: the profile commit sat on main while Pages still served the old files).
    // Say so once, plainly, instead of asking again for 15 minutes. `noBuild` lets the app word it for a person.
    if (e && e.status === 404) return json({ stage: 'failed', steps: [], etaSeconds: null, failedStep: 'No website build is set up yet', noBuild: true });
    return error(502, 'github_unavailable');
  }
  const run = [...runs].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)[0];

  if (!run) {
    const at = await commitTime(env, oid);
    const builtAt = Date.parse(build?.builtAt);
    // only a live build made after the commit can hold it
    if (at != null && Number.isFinite(builtAt) && builtAt > at && (await carried())) return live();
    const elapsed = at == null ? 0 : Math.max(0, (nowMs() - at) / 1000);
    return json({ stage: 'queued', steps: [], etaSeconds: etaSeconds(await durations(env, api, room()), elapsed) });
  }
  const elapsed = Math.max(0, (nowMs() - Date.parse(run.created_at)) / 1000) || 0;
  if (WAITING.has(run.status)) {
    return json({ stage: 'queued', steps: [], etaSeconds: etaSeconds(await durations(env, api, room()), elapsed) });
  }
  if (run.status === 'completed' && run.conclusion === 'success') {
    // the deploy finished; the site has not caught up yet (or Pages serves the branch and builds it itself)
    return json({ stage: 'deploying', steps: [], etaSeconds: etaSeconds(await durations(env, api, room()), elapsed) });
  }
  if (run.status === 'completed' && run.conclusion === 'cancelled') {
    // cancelled by the concurrency group: a newer run carries this commit (a failed step makes the run 'failure')
    if (await carried()) return live();
    return json({ stage: 'deploying', steps: [], etaSeconds: etaSeconds(await durations(env, api, room()), elapsed) });
  }
  // A finished run that failed: if a live build made after it holds this commit (a later publish carried it), the
  // site has the change, so it is live, not failed. Only a build newer than the run is worth the compare request.
  const builtAt = Date.parse(build?.builtAt);
  const runAt = Date.parse(run.created_at);
  if (run.status === 'completed' && liveCommit && Number.isFinite(builtAt) && Number.isFinite(runAt) && builtAt > runAt) {
    if (await carried()) return live();
    // the compare may have used the last request: failed, without the step names
    if (!room()) return json({ stage: 'failed', steps: [], etaSeconds: null, failedStep: 'Build and deploy' });
  }

  let jobs;
  try {
    jobs = await api.jobs(run.id);
  } catch {
    return error(502, 'github_unavailable');
  }
  const steps = [];
  let failedStep = null;
  for (const j of jobs) {
    for (const s of j.steps) {
      const st = stepStatus(s);
      steps.push({ name: String(s.name ?? ''), status: st });
      if (st === 'failed' && failedStep == null) failedStep = String(s.name ?? '');
    }
    if (failedStep == null && BAD.has(j.conclusion)) failedStep = String(j.name ?? '');
  }
  if (failedStep != null || (run.status === 'completed' && run.conclusion !== 'success')) {
    return json({ stage: 'failed', steps, etaSeconds: null, failedStep: failedStep ?? 'Build and deploy' });
  }
  const buildJob = jobs.find((j) => isJob(j, 'build'));
  const buildDone = buildJob && buildJob.status === 'completed' && buildJob.conclusion === 'success';
  const stage = buildDone ? 'deploying' : 'building';
  return json({ stage, steps, etaSeconds: etaSeconds(await durations(env, api, room()), elapsed) });
}
