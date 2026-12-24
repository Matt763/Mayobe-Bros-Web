// The readers' Workers of each website (comments, newsletter), as this Worker reaches them. ONE rule lives here: a website's
// request goes to that website's own Worker with that website's own token, or nowhere.
//
//   - The first website: the Worker's own names. One Worker serves both its comments and its newsletter:
//       ENGAGE (service binding, optional) · ENGAGE_ORIGIN (plain variable) · ENGAGE_ADMIN_TOKEN (the key vault's value, else the secret)
//   - Every other website: names made from its id (upper case, "-" as "_"), and the addresses in its SITES entry:
//       comments      SITES[].engageOrigin · SITE_<ID>_ENGAGE (binding, optional) · SITE_<ID>_ENGAGE_TOKEN (secret)
//       subscribers   SITES[].newsOrigin   · SITE_<ID>_NEWS   (binding, optional) · SITE_<ID>_NEWS_TOKEN   (secret)
//     These are read from the Worker's own environment only: never from the key vault (its list of names is closed and its
//     ENGAGE_ADMIN_TOKEN is the first website's), and never from the first website's names. A website with nothing set up is
//     "not connected" (503), which is what its screens then say.
//
// siteEnv() (sites.js) also blanks ENGAGE, ENGAGE_ORIGIN and ENGAGE_ADMIN_TOKEN in the environment of every other website, so a
// handler that forgot this file still could not reach the first website's Worker.
import { getSecret } from './vault.js';
import { timedFetchText } from './stats/cf.js';

export const DEFAULT_SITE_ID = 'mayobe';
const NAMES = { comments: 'ENGAGE', subscribers: 'NEWS' };

const isFirst = (env) => !env.SITE_ID || env.SITE_ID === DEFAULT_SITE_ID;
const envName = (siteId, part) => `SITE_${siteId.toUpperCase().replace(/-/g, '_')}_${part}`;

/** "comment:7" for the first website, "wildlife:comment:7" for another: what an audit row is about. */
export const auditTarget = (env, what) => (isFirst(env) ? what : `${env.SITE_ID}:${what}`);

/** The cache key part that keeps one website's answers apart from another's. */
export const siteKeyOf = (env) => env.SITE_ID || DEFAULT_SITE_ID;

// "https://host" (or http on this computer, for the dev server), nothing after it; else ''.
function cleanOrigin(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.origin !== raw || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) return '';
  return url.origin;
}

/** Where `which` ('comments' | 'subscribers') of the website in `env` is served: { origin, token, binding }, or null when it is
 * not set up (no address, no token, or one that is malformed). */
export async function upstreamOf(env, which) {
  const part = NAMES[which];
  if (!part) return null;
  let origin;
  let token;
  let binding;
  if (isFirst(env)) {
    origin = cleanOrigin(env.ENGAGE_ORIGIN);
    token = await getSecret(env, 'ENGAGE_ADMIN_TOKEN');
    binding = env.ENGAGE;
  } else {
    origin = cleanOrigin(env.SITE_UPSTREAMS?.[which]);
    token = env[envName(env.SITE_ID, `${part}_TOKEN`)];
    binding = env[envName(env.SITE_ID, part)];
  }
  token = typeof token === 'string' ? token.trim() : '';
  if (!origin || !token || /\s/.test(token)) return null;
  return { origin, token, binding };
}

/** One call of a readers' Worker. Answers { status, body } with the body parsed (null when it is not JSON). THROWS `off()` when
 * the website has none set up and `unavailable()` when it did not answer. `label` names the failure for the logs. */
export async function askUpstream(env, which, path, { method = 'GET', body } = {}, { off, unavailable, label }) {
  const up = await upstreamOf(env, which);
  if (!up) throw off();
  const f = up.binding?.fetch ? up.binding.fetch.bind(up.binding) : fetch;
  let res;
  try {
    res = await timedFetchText(env, f, `${up.origin}${path}`, {
      method,
      headers: { Authorization: `Bearer ${up.token}`, Accept: 'application/json', 'User-Agent': 'mayobe-cms', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, label);
  } catch {
    throw unavailable();
  }
  let parsed = null;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}
