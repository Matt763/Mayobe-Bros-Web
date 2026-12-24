// GitHub App client for the CMS Worker: the app's JWT, the installation token, GraphQL reads, ONE commit per publish
// (createCommitOnBranch with expectedHeadOid) and the Actions runs of the deploy workflow. No dependencies.
// Every outbound request goes through ghFetch(), so tests and the dev server can answer with FakeGitHub (env.GITHUB).
// Tokens are never logged and never put into an error message.

const API = 'https://api.github.com';
const GRAPHQL = `${API}/graphql`;
const REFRESH_MS = 5 * 60 * 1000; // a cached installation token is replaced 5 minutes before it expires

let clock = () => Date.now();
// Tests replace the clock (milliseconds); with no argument the real clock comes back.
export function setClock(fn) {
  clock = typeof fn === 'function' ? fn : () => Date.now();
}
// The current time in milliseconds, from the same (replaceable) clock. Used by catalog.js for its titles cache.
export const nowMs = () => clock();

const tokens = new Map(); // installation id -> { token, expiresAt (ms) }
export function resetTokenCache() {
  tokens.clear();
}

// GitHub reports that the branch is no longer at expectedHeadOid (someone else pushed). Publish again from the new head.
export class HeadMoved extends Error {
  constructor() {
    super('The site changed since this was prepared.');
    this.name = 'HeadMoved';
  }
}

export function ghFetch(env, url, init) {
  env?.STATS_SUBREQ?.spend(1); // inside a stats cron run: counted on the run's subrequest budget (src/stats/cf.js)
  const f = env.GITHUB?.fetch?.bind(env.GITHUB) ?? fetch;
  return f(url, init);
}

function headers(bearer, extra = {}) {
  return {
    'User-Agent': 'mayobe-cms',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${bearer}`,
    ...extra,
  };
}

const enc = new TextEncoder();
function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const b64urlJson = (o) => b64url(enc.encode(JSON.stringify(o)));

// `label` names the secret in the error messages (they say what to fix, never what the key holds).
async function importKey(pem, label = 'GH_APP_KEY') {
  if (typeof pem !== 'string' || !pem.trim()) throw new Error(`${label} is not set.`);
  if (pem.includes('BEGIN RSA PRIVATE KEY')) {
    throw new Error(`${label} is a PKCS#1 key. Convert it with: openssl pkcs8 -topk8 -nocrypt -in app.pem -out app-pkcs8.pem`);
  }
  const m = pem.match(/-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/);
  if (!m) throw new Error(`${label} must be a PKCS#8 PEM key (BEGIN PRIVATE KEY).`);
  let der;
  try {
    der = Uint8Array.from(atob(m[1].replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  } catch {
    throw new Error(`${label} is not valid base64.`);
  }
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

// A compact RS256 JWT of `payload` signed with a PKCS#8 PEM key. Used by the GitHub App (appJwt below) and by the
// Google service account (stats/google.js). `label` only names the secret in an error message.
export async function signRs256(pem, payload, label = 'GH_APP_KEY') {
  const key = await importKey(pem, label);
  const unsigned = `${b64urlJson({ alg: 'RS256', typ: 'JWT' })}.${b64urlJson(payload)}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(sig))}`;
}

// The GitHub App's JWT (RS256), valid from a minute ago (clock drift) for 9 more minutes (GitHub allows 10).
export async function appJwt(env, nowSeconds) {
  if (!env.GH_APP_ID) throw new Error('GH_APP_ID is not set.');
  if (typeof env.GH_APP_KEY !== 'string' || !env.GH_APP_KEY.trim()) throw new Error('GH_APP_KEY is not set.');
  const now = Math.floor(nowSeconds);
  return signRs256(env.GH_APP_KEY, { iat: now - 60, exp: now + 540, iss: String(env.GH_APP_ID) });
}

// The installation access token, cached in module memory per installation until 5 minutes before it expires.
const installationId = (env) => String(env.GH_INSTALLATION_ID ?? '');

// GitHub refused the token (revoked, app reinstalled): forget it, so the next call asks for a new one.
function dropTokenOn401(env, res) {
  if (res.status === 401) tokens.delete(installationId(env));
}

export async function installationToken(env) {
  const id = installationId(env);
  if (!/^[0-9]+$/.test(id)) throw new Error('GH_INSTALLATION_ID is not set.');
  const now = clock();
  const cached = tokens.get(id);
  if (cached && cached.expiresAt - REFRESH_MS > now) return cached.token;
  const jwt = await appJwt(env, now / 1000);
  const res = await ghFetch(env, `${API}/app/installations/${id}/access_tokens`, { method: 'POST', headers: headers(jwt) });
  if (!res.ok) throw new Error(`GitHub refused the installation token (${res.status}).`);
  const data = await res.json();
  const expiresAt = Date.parse(data?.expires_at);
  if (typeof data?.token !== 'string' || !Number.isFinite(expiresAt)) throw new Error('GitHub sent an unexpected installation token answer.');
  tokens.set(id, { token: data.token, expiresAt });
  return data.token;
}

const scrub = (text, token) => String(text ?? '').split(token).join('[token]');

function isStale(err) {
  const msg = String(err?.message ?? '');
  return err?.type === 'STALE_DATA' || msg.includes('Expected branch to point to') || /is at .+ but expected/.test(msg);
}

// One GraphQL call. Returns data; a stale head becomes HeadMoved; other errors a generic Error without the token.
export async function graphql(env, query, variables) {
  const token = await installationToken(env);
  const res = await ghFetch(env, GRAPHQL, {
    method: 'POST',
    headers: headers(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    dropTokenOn401(env, res);
    throw new Error(`GitHub GraphQL answered ${res.status}.`);
  }
  const body = await res.json();
  if (Array.isArray(body?.errors) && body.errors.length) {
    if (body.errors.some(isStale)) throw new HeadMoved();
    throw new Error(`GitHub GraphQL error: ${scrub(body.errors.map((e) => e?.message).join('; '), token).slice(0, 300)}`);
  }
  return body?.data;
}

async function rest(env, path) {
  const token = await installationToken(env);
  const res = await ghFetch(env, `${API}${path}`, { method: 'GET', headers: headers(token) });
  if (!res.ok) {
    dropTokenOn401(env, res);
    const err = new Error(`GitHub answered ${res.status}.`);
    err.status = res.status; // a caller can tell "not there" (404) from "GitHub is down"
    throw err;
  }
  return res.json();
}

const repoVars = (env) => ({ owner: env.GH_OWNER, name: env.GH_REPO });
const qualified = (env) => `refs/heads/${env.GH_BRANCH}`;

const Q_HEAD = `query Head($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) { ref(qualifiedName: $ref) { target { oid } } }
}`;
const Q_TREE = `query Tree($owner: String!, $name: String!, $expr: String!) {
  repository(owner: $owner, name: $name) { object(expression: $expr) { ... on Tree { entries { name oid type } } } }
}`;
const Q_FILE = `query File($owner: String!, $name: String!, $expr: String!) {
  repository(owner: $owner, name: $name) { object(expression: $expr) { ... on Blob { oid text isBinary } } }
}`;
const M_COMMIT = `mutation Commit($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`;

const pickRun = (r) => ({ id: r.id, status: r.status, conclusion: r.conclusion, created_at: r.created_at, updated_at: r.updated_at });

export function gh(env) {
  const repoPath = `/repos/${encodeURIComponent(env.GH_OWNER)}/${encodeURIComponent(env.GH_REPO)}`;
  return {
    async headOid() {
      const d = await graphql(env, Q_HEAD, { ...repoVars(env), ref: qualified(env) });
      const oid = d?.repository?.ref?.target?.oid;
      if (!oid) throw new Error('The branch was not found.');
      return oid;
    },
    async tree(path) {
      const d = await graphql(env, Q_TREE, { ...repoVars(env), expr: `${env.GH_BRANCH}:${path}` });
      const entries = d?.repository?.object?.entries;
      return Array.isArray(entries) ? entries.map((e) => ({ name: e.name, oid: e.oid, type: e.type })) : null;
    },
    async file(path, ref = env.GH_BRANCH) {
      const d = await graphql(env, Q_FILE, { ...repoVars(env), expr: `${ref}:${path}` });
      const o = d?.repository?.object;
      if (!o?.oid) return null;
      return { text: o.isBinary ? null : (o.text ?? null), oid: o.oid };
    },
    // A file's text read whole over REST (the raw media type): for a file too large for GraphQL, whose Blob.text stops at 512,000
    // bytes. null when the file is not there. One request (plus the token); the text is not parsed here.
    async raw(path, ref = env.GH_BRANCH) {
      const token = await installationToken(env);
      const where = path.split('/').map(encodeURIComponent).join('/');
      const res = await ghFetch(env, `${API}${repoPath}/contents/${where}?ref=${encodeURIComponent(ref)}`, {
        method: 'GET',
        headers: headers(token, { Accept: 'application/vnd.github.raw+json' }),
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        dropTokenOn401(env, res);
        throw new Error(`GitHub answered ${res.status}.`);
      }
      return res.text();
    },
    async commit({ headline, body = '', additions = [], deletions = [], expectedHeadOid }) {
      if (!expectedHeadOid) throw new Error('expectedHeadOid is required.');
      const input = {
        branch: { repositoryNameWithOwner: `${env.GH_OWNER}/${env.GH_REPO}`, branchName: env.GH_BRANCH },
        message: { headline, body },
        fileChanges: {
          additions: additions.map((a) => ({ path: a.path, contents: a.contents })),
          deletions: deletions.map((path) => ({ path })),
        },
        expectedHeadOid,
      };
      const d = await graphql(env, M_COMMIT, { input });
      const oid = d?.createCommitOnBranch?.commit?.oid;
      if (!oid) throw new Error('GitHub did not return the new commit.');
      return oid;
    },
    async runsFor(sha) {
      const d = await rest(env, `${repoPath}/actions/workflows/deploy.yml/runs?head_sha=${encodeURIComponent(sha)}`);
      return { runs: (d?.workflow_runs ?? []).map(pickRun) };
    },
    async jobs(runId) {
      const d = await rest(env, `${repoPath}/actions/runs/${encodeURIComponent(runId)}/jobs`);
      return (d?.jobs ?? []).map((j) => ({ name: j.name, status: j.status, conclusion: j.conclusion, steps: j.steps ?? [] }));
    },
    // How head relates to base: 'ahead' (base is in head's history), 'identical', 'behind' or 'diverged'.
    async compare(base, head) {
      const d = await rest(env, `${repoPath}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`);
      return { status: d?.status };
    },
    // Seconds each of the last n successful deploys took (newest first), for the app's progress estimate.
    async recentDurations(n = 10) {
      const per = Math.max(1, Math.min(100, Math.floor(n) || 10));
      const d = await rest(env, `${repoPath}/actions/workflows/deploy.yml/runs?status=success&per_page=${per}`);
      const out = [];
      for (const r of d?.workflow_runs ?? []) {
        if (r.status !== 'completed' || r.conclusion !== 'success') continue;
        const start = Date.parse(r.run_started_at || r.created_at);
        const end = Date.parse(r.updated_at);
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start) out.push(Math.round((end - start) / 1000));
      }
      return out;
    },
  };
}
