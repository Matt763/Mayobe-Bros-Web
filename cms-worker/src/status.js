// Publish status: GET /v1/status/:oid[?slug=] -> { stage, steps, etaSeconds, failedStep?, url? }.
// Stages: queued (no run yet, or the run waits), building (the build job runs), deploying (the build is done and the
// deploy job runs, or the run succeeded but the site does not serve that commit yet), live (the site's /build.json
// reports this commit; checked first, so live wins even when GitHub knows no run) and failed (a run or job failed or
// was cancelled; failedStep names the first failing step).
// At most 4 subrequests per call: build.json, then (when not live) the installation token, the commit's runs, and one
// of: the run's jobs (needed for building / deploying / failed) or the recent deploy durations (for the estimate).
// The durations are remembered for 10 minutes, so a run that is already going still gets an estimate.
import { json, error } from './http.js';
import { requireSession } from './session.js';
import { gh, ghFetch, nowMs } from './github.js';

const OID_RE = /^[0-9a-f]{40}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DURATIONS_TTL_MS = 10 * 60 * 1000;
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

const siteUrl = (env, file) => `${env.SITE_ORIGIN}/${file}?t=${nowMs()}`; // a fresh copy, never a cached one
const noStore = { headers: { 'User-Agent': 'mayobe-cms', 'Cache-Control': 'no-cache' }, cache: 'no-store' };

async function siteJson(env, file) {
  try {
    let res;
    try {
      res = await ghFetch(env, siteUrl(env, file), noStore);
    } catch (e) {
      // runtimes that do not know the cache option refuse it; the query string alone still skips caches
      if (!(e instanceof TypeError)) throw e;
      res = await ghFetch(env, siteUrl(env, file), { headers: noStore.headers });
    }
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

// Seconds since the commit was made by this CMS (its audit row), or 0 when unknown.
async function commitAge(env, oid) {
  const row = await env.DB.prepare(
    "SELECT at FROM audit WHERE action IN ('post.published', 'post.unpublished', 'post.deleted') AND instr(detail_json, ?) > 0 ORDER BY id DESC LIMIT 1",
  ).bind(oid).first();
  return row ? Math.max(0, (nowMs() - row.at) / 1000) : 0;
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

  const build = await siteJson(env, 'build.json');
  if (build && build.commit === oid) {
    const out = { stage: 'live', steps: [], etaSeconds: 0 };
    if (slug && slug.length <= 200 && SLUG_RE.test(slug)) {
      const list = await siteJson(env, 'data/search.json');
      const hit = Array.isArray(list) ? list.find((p) => p && p.s === slug) : null;
      if (hit && typeof hit.u === 'string' && hit.u.startsWith('/')) out.url = `${env.SITE_ORIGIN}${hit.u}`;
    }
    return json(out);
  }

  const api = gh(env);
  let runs;
  try {
    ({ runs } = await api.runsFor(oid));
  } catch {
    return error(502, 'github_unavailable');
  }
  const run = [...runs].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id)[0];

  if (!run) {
    return json({ stage: 'queued', steps: [], etaSeconds: etaSeconds(await durations(env, api, true), await commitAge(env, oid)) });
  }
  const elapsed = Math.max(0, (nowMs() - Date.parse(run.created_at)) / 1000) || 0;
  if (WAITING.has(run.status)) {
    return json({ stage: 'queued', steps: [], etaSeconds: etaSeconds(await durations(env, api, true), elapsed) });
  }
  if (run.status === 'completed' && run.conclusion === 'success') {
    // the deploy finished; the site has not caught up yet (or Pages serves the branch and builds it itself)
    return json({ stage: 'deploying', steps: [], etaSeconds: etaSeconds(await durations(env, api, true), elapsed) });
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
  return json({ stage, steps, etaSeconds: etaSeconds(await durations(env, api, false), elapsed) });
}
