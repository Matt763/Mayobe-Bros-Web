// Cloudflare API access for the stats cron: the per-run budget of subrequests (outbound fetches AND D1 calls), the
// shared outbound fetch, the GraphQL Analytics client and the account's Worker requests of one UTC day (budget guard,
// Task A8). No dependencies.
//
// Secrets: CF_API_TOKEN (Account Analytics Read) and the account id CF_ACCOUNT_ID come from env. Neither is ever logged
// or put into an error: every failure is a bare Error whose message is a fixed id ('cf_failed', 'ae_failed', ...) and
// whose `reason` is a short fixed word or an HTTP status; a non-200 also carries `detail`, the first 200 characters of
// Cloudflare's error text (it echoes the query, never a header), which failureText() masks again before storing.
//
// Tests and the dev server answer instead of Cloudflare by setting env.CLOUDFLARE = { fetch(url, init) } (see
// cms-worker/test/fake-ae.mjs), like env.GITHUB for GitHub.

export const CF_API = 'https://api.cloudflare.com/client/v4';
export const GRAPHQL_URL = `${CF_API}/graphql`;
export const TIMEOUT_MS = 10_000;
// Workers Free allows 50 subrequests per invocation, and Cloudflare's limits page counts "any request a Worker makes
// using the Fetch API or to Cloudflare services like R2, KV, or D1". The cron keeps 10 in hand: at most 40, counting
// every fetch and every D1 statement or batch (a batch is one call).
export const SUBREQUEST_MAX = 40;
// Kept back from the jobs for the cron's own bookkeeping after a job: its st_jobs row and giving the lease back.
export const BOOKKEEPING = 2;

const ACCOUNT_RE = /^[0-9a-f]{32}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const budgetError = (used, n, max) => Object.assign(new Error('budget'), { reason: `${used}+${n}>${max}` });

// A per-run counter of subrequests. runCron puts one on the env it hands to every job (env.STATS_SUBREQ) and wraps
// that env's DB so every D1 statement and batch is counted too. spend() THROWS Error('budget') once a job would use
// what is kept for bookkeeping, so no job can make the 41st call even by mistake; spendBookkeeping() may use the
// whole cap. left() is what a job may still spend.
export function subrequestBudget(max = SUBREQUEST_MAX, reserve = BOOKKEEPING) {
  return {
    max,
    reserve,
    used: 0,
    left() {
      return Math.max(0, this.max - this.reserve - this.used);
    },
    spend(n = 1) {
      if (this.used + n > this.max - this.reserve) throw budgetError(this.used, n, this.max - this.reserve);
      this.used += n;
    },
    spendBookkeeping(n = 1) {
      if (this.used + n > this.max) throw budgetError(this.used, n, this.max);
      this.used += n;
    },
  };
}

// Counts n subrequests on the run's budget (no budget on env: outside the cron, nothing to count).
export function spend(env, n = 1) {
  env?.STATS_SUBREQ?.spend(n);
}

// A D1 binding whose every call (first, all, run, raw, batch) is counted on the budget before it is made.
// countOn(n) is budget.spend for job code and budget.spendBookkeeping for the cron's own rows.
export function countedDb(db, countOn) {
  const wrap = (st) => ({
    _inner: st,
    bind: (...a) => wrap(st.bind(...a)),
    first: (...a) => { countOn(1); return st.first(...a); },
    all: (...a) => { countOn(1); return st.all(...a); },
    run: (...a) => { countOn(1); return st.run(...a); },
    raw: (...a) => { countOn(1); return st.raw(...a); },
  });
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: (list) => { countOn(1); return db.batch(list.map((s) => s?._inner ?? s)); },
  };
}

// 10 s; tests may set env.CF_TIMEOUT_MS to something shorter (never longer).
const timeoutMs = (env) => {
  const t = env?.CF_TIMEOUT_MS;
  return typeof t === 'number' && t > 0 && t < TIMEOUT_MS ? t : TIMEOUT_MS;
};

const fail = (id, reason, extra) => Object.assign(new Error(id), { reason }, extra);

// The first 200 characters of an error body, control characters made spaces (for the st_jobs error and the log).
export function errorDetail(text) {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) : '';
}

// One outbound request, counted on the budget BEFORE it is sent, with a 10 s timeout that covers the headers AND the
// body (a stalled body cannot hold the run). Returns { status, text }. A timeout or network error becomes Error(id)
// with reason 'timeout' / 'network'.
export async function cfFetchText(env, url, init, id) {
  spend(env);
  return timedFetchText(env, env.CLOUDFLARE?.fetch?.bind(env.CLOUDFLARE) ?? fetch, url, init, id);
}

// One call of the engage Worker (the comments server). Production goes through the SERVICE BINDING env.ENGAGE (wrangler.jsonc
// "services"): the address of another Worker's workers.dev name is a public fetch of a Worker on the same account, which
// Cloudflare may refuse at its edge (error 1042; the status it shows was not seen) without the engage Worker ever seeing it. With no
// binding (tests, a set-up without one) the address is used like every other outside call. Counted on the budget first.
export async function engageFetchText(env, url, init, id) {
  spend(env);
  const f = env.ENGAGE?.fetch ? env.ENGAGE.fetch.bind(env.ENGAGE) : env.CLOUDFLARE?.fetch?.bind(env.CLOUDFLARE) ?? fetch;
  return timedFetchText(env, f, url, init, id);
}

// The timed request itself, for any outside service (Cloudflare above, Google in google.js): `f` is the fetch to use
// (a test double or the real one). Not counted on the budget: the caller counts it first.
export async function timedFetchText(env, f, url, init, id) {
  const ac = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(fail(id, 'timeout'));
    }, timeoutMs(env));
  });
  const work = (async () => {
    // A redirect is never followed (the Authorization header must not travel to another host): it is a failed request.
    const res = await f(url, { redirect: 'manual', ...init, signal: ac.signal });
    if (res.status >= 300 && res.status < 400) throw fail(id, 'redirect');
    const text = await res.text();
    return { status: res.status, text };
  })();
  work.catch(() => {}); // a late rejection after the timeout won is not unhandled
  try {
    return await Promise.race([work, timeout]);
  } catch (e) {
    if (e?.message === id) throw e;
    throw fail(id, ac.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

// The account id and token, checked. Throws Error(id) reason 'not_configured' when either is missing or malformed.
export function credentials(env, id) {
  const account = typeof env.CF_ACCOUNT_ID === 'string' ? env.CF_ACCOUNT_ID.trim() : '';
  const token = typeof env.CF_API_TOKEN === 'string' ? env.CF_API_TOKEN.trim() : '';
  if (!ACCOUNT_RE.test(account) || !token || /[\s\r\n]/.test(token)) throw fail(id, 'not_configured');
  return { account, token };
}

// POST a GraphQL query to Cloudflare's GraphQL Analytics API. Returns `data`. Throws Error('cf_failed') on a non-200,
// a body that is not JSON, or any entry in `errors` (reason 'status <n>', 'bad_json', 'graphql').
export async function cfGraphql(env, query, variables = {}) {
  if (typeof query !== 'string' || !query.trim()) throw fail('cf_failed', 'bad_query');
  const { token } = credentials(env, 'cf_failed');
  const { status, text } = await cfFetchText(env, GRAPHQL_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
    body: JSON.stringify({ query, variables }),
  }, 'cf_failed');
  if (status !== 200) throw fail('cf_failed', `status ${status}`, { detail: errorDetail(text) });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw fail('cf_failed', 'bad_json');
  }
  if (!body || typeof body !== 'object') throw fail('cf_failed', 'bad_json');
  if (Array.isArray(body.errors) && body.errors.length) throw fail('cf_failed', 'graphql');
  if (!body.data || typeof body.data !== 'object') throw fail('cf_failed', 'bad_json');
  return body.data;
}


// Worker requests of the whole account (every Worker, every route) between 00:00 and 24:00 UTC of utcDay.
// One GraphQL request. No dimensions are asked for, so Cloudflare answers with one group (the sum); any number of
// groups is still added up. Missing account or no groups = 0 requests.
export const ACCOUNT_REQUESTS_QUERY = `query AccountRequests($accountTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $start, datetime_lt: $end }) {
        sum { requests }
      }
    }
  }
}`;

export async function accountRequestsToday(env, utcDay) {
  if (typeof utcDay !== 'string' || !DAY_RE.test(utcDay) || Number.isNaN(Date.parse(`${utcDay}T00:00:00Z`))) {
    throw fail('cf_failed', 'bad_day');
  }
  const { account } = credentials(env, 'cf_failed');
  const start = `${utcDay}T00:00:00Z`;
  const end = new Date(Date.parse(start) + 86_400_000).toISOString().replace('.000Z', 'Z');
  const data = await cfGraphql(env, ACCOUNT_REQUESTS_QUERY, { accountTag: account, start, end });
  let total = 0;
  for (const acc of data?.viewer?.accounts || []) {
    for (const g of acc?.workersInvocationsAdaptive || []) {
      const n = Number(g?.sum?.requests);
      if (!Number.isFinite(n) || n < 0) throw fail('cf_failed', 'bad_number');
      total += n;
    }
  }
  return total;
}
