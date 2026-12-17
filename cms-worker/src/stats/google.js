// Google sign-in for the stats jobs (Task C1): one access token for a scope, from ONE of two kinds of credential,
// chosen by which secret exists:
//   service account  GOOGLE_SA_KEY = the key file's JSON (client_email, private_key). A signed JWT (RS256) is exchanged
//                    for a token (JWT bearer grant). `iss` = client_email.
//   OAuth refresh    GOOGLE_GSC_CLIENT, GOOGLE_GSC_SECRET, GOOGLE_GSC_REFRESH. The refresh token is exchanged for a token
//                    (refresh_token grant).
// A service account wins when both exist. Neither: googleToken answers null ("not connected"), without any request.
//
// Secrets, JWTs and tokens are never logged, never put in an error message and never returned to a caller other than as
// the access token itself. Errors are fixed words: 'google_failed' (reason: a status, 'bad_json', 'timeout', 'network',
// 'bad_key') or 'google_refused' (Google said no to the credential: 400, 401 or 403 from the token address).
//
// The token is cached in memory (per isolate) until 5 minutes before it expires, keyed by credential kind, who it is
// (client_email or client id) and scope. Every request is counted on the cron's subrequest budget and goes through
// env.GOOGLE.fetch when a test or the dev server sets it, else the real fetch. No dependencies.

import { signRs256 } from '../github.js';
import { timedFetchText, errorDetail, spend } from './cf.js';

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
export const KIND_SA = 'service-account';
export const KIND_OAUTH = 'oauth';
const REFRESH_MS = 5 * 60 * 1000;
const JWT_LIFE_S = 3600;

const cache = new Map(); // `${kind}|${who}|${scope}` -> { token, expiresAt (ms) }
export function resetGoogleTokenCache() {
  cache.clear();
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** Which credential the env holds: 'service-account', 'oauth' or null (not connected). Reads names only, no request. */
export function googleKind(env) {
  if (str(env?.GOOGLE_SA_KEY)) return KIND_SA;
  if (str(env?.GOOGLE_GSC_CLIENT) && str(env?.GOOGLE_GSC_SECRET) && str(env?.GOOGLE_GSC_REFRESH)) return KIND_OAUTH;
  return null;
}

export const googleFetch = (env) => env?.GOOGLE?.fetch?.bind(env.GOOGLE) ?? fetch;

const fail = (id, reason, extra) => Object.assign(new Error(id), { reason }, extra);

// The service account key file, checked. Throws google_failed 'bad_key' (never says what the file held).
function serviceAccount(env) {
  let k;
  try {
    k = JSON.parse(str(env.GOOGLE_SA_KEY));
  } catch {
    throw fail('google_failed', 'bad_key');
  }
  const email = str(k?.client_email);
  const pem = typeof k?.private_key === 'string' ? k.private_key : '';
  if (!email || !pem.includes('BEGIN PRIVATE KEY')) throw fail('google_failed', 'bad_key');
  return { email, pem };
}

async function exchange(env, form) {
  spend(env);
  const { status, text } = await timedFetchText(env, googleFetch(env), GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'mayobe-cms' },
    body: new URLSearchParams(form).toString(),
  }, 'google_failed');
  if (status === 400 || status === 401 || status === 403) throw fail('google_refused', `status ${status}`);
  if (status !== 200) throw fail('google_failed', `status ${status}`, { detail: errorDetail(text).replace(/[A-Za-z0-9._~+/=-]{24,}/g, '[x]') });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw fail('google_failed', 'bad_json');
  }
  const seconds = Number(body?.expires_in);
  if (typeof body?.access_token !== 'string' || !body.access_token || !Number.isFinite(seconds) || seconds <= 0) throw fail('google_failed', 'bad_json');
  return { token: body.access_token, seconds };
}

/**
 * An access token for `scope`, or null when no Google credential is set (not connected: nothing is requested).
 * Throws google_failed / google_refused (see the top of the file) and, for a key file that cannot be read, google_failed
 * 'bad_key'. `now` (ms) is for tests.
 */
export async function googleToken(env, scope = GSC_SCOPE, now = Date.now()) {
  const kind = googleKind(env);
  if (!kind) return null;
  const sa = kind === KIND_SA ? serviceAccount(env) : null;
  const who = sa ? sa.email : str(env.GOOGLE_GSC_CLIENT);
  const key = `${kind}|${who}|${scope}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt - REFRESH_MS > now) return hit.token;
  let got;
  if (sa) {
    const iat = Math.floor(now / 1000);
    let jwt;
    try {
      jwt = await signRs256(sa.pem, { iss: sa.email, scope, aud: GOOGLE_TOKEN_URL, iat, exp: iat + JWT_LIFE_S }, 'GOOGLE_SA_KEY');
    } catch {
      throw fail('google_failed', 'bad_key'); // the library's text may quote the key: say nothing of it
    }
    got = await exchange(env, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt });
  } else {
    got = await exchange(env, {
      grant_type: 'refresh_token',
      client_id: str(env.GOOGLE_GSC_CLIENT),
      client_secret: str(env.GOOGLE_GSC_SECRET),
      refresh_token: str(env.GOOGLE_GSC_REFRESH),
    });
  }
  cache.set(key, { token: got.token, expiresAt: now + got.seconds * 1000 });
  return got.token;
}
