// Cloudflare API access for the stats cron: the shared outbound fetch (with the per-run subrequest budget), the GraphQL
// Analytics client and the account's Worker requests of one UTC day (budget guard, Task A8). No dependencies.
//
// Secrets: CF_API_TOKEN (Account Analytics Read) and the account id CF_ACCOUNT_ID come from env. Neither is ever logged
// or put into an error: every failure is a bare Error whose message is a fixed id ('cf_failed', 'ae_failed', ...) and
// whose `reason` is a short fixed word or an HTTP status, never a response body or a header.
//
// Tests and the dev server answer instead of Cloudflare by setting env.CLOUDFLARE = { fetch(url, init) } (see
// cms-worker/test/fake-ae.mjs), like env.GITHUB for GitHub.

export const CF_API = 'https://api.cloudflare.com/client/v4';
export const GRAPHQL_URL = `${CF_API}/graphql`;
export const TIMEOUT_MS = 10_000;
export const SUBREQUEST_MAX = 45; // CMS rule: at most 45 outbound requests per invocation (Workers Free allows 50)

const ACCOUNT_RE = /^[0-9a-f]{32}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// A per-run counter of outbound requests. runCron puts one on the env it hands to every job (env.STATS_SUBREQ); every
// outbound fetch of a job calls spend() first. spend() THROWS once the cap would be passed, so no job can make a 46th
// request even by mistake; the cron also skips a job whose declared cost does not fit what is left.
export function subrequestBudget(max = SUBREQUEST_MAX) {
  return {
    max,
    used: 0,
    left() {
      return this.max - this.used;
    },
    spend(n = 1) {
      if (this.used + n > this.max) {
        const e = new Error('subrequest_cap');
        e.reason = `${this.used}+${n}>${this.max}`;
        throw e;
      }
      this.used += n;
    },
  };
}

// Counts one outbound request on the run's budget (no budget on env: outside the cron, nothing to count).
export function spend(env, n = 1) {
  env?.STATS_SUBREQ?.spend(n);
}

// 10 s; tests may set env.CF_TIMEOUT_MS to something shorter (never longer).
const timeoutMs = (env) => {
  const t = env?.CF_TIMEOUT_MS;
  return typeof t === 'number' && t > 0 && t < TIMEOUT_MS ? t : TIMEOUT_MS;
};

const fail = (id, reason) => Object.assign(new Error(id), { reason });

// One outbound request with a timeout. Counted on the budget BEFORE it is sent. A timeout or network error becomes
// Error(id) with reason 'timeout' / 'network'. Returns the Response (the caller checks the status).
export async function cfFetch(env, url, init, id) {
  spend(env);
  const f = env.CLOUDFLARE?.fetch?.bind(env.CLOUDFLARE) ?? fetch;
  const ac = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(fail(id, 'timeout'));
    }, timeoutMs(env));
  });
  try {
    return await Promise.race([f(url, { ...init, signal: ac.signal }), timeout]);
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
  const res = await cfFetch(env, GRAPHQL_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mayobe-cms' },
    body: JSON.stringify({ query, variables }),
  }, 'cf_failed');
  if (res.status !== 200) throw fail('cf_failed', `status ${res.status}`);
  let body;
  try {
    body = await res.json();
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
