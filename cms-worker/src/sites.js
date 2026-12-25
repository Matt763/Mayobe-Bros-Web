// Several websites behind one sign-in. Accounts, sessions, devices and passkeys belong to the Worker, not to a site; what a
// person writes and publishes belongs to ONE site. This file is the only place that says which sites exist.
//
//   - The first site is the one the Worker was made for: its values are the Worker's own variables (SITE_ORIGIN, GH_OWNER,
//     GH_REPO, GH_BRANCH), so nothing changes for it and its old addresses (/v1/posts, ...) keep working.
//   - More sites come from the plain variable SITES (wrangler.jsonc "vars"; a JSON list, never a secret):
//       [{ "id": "wildlife", "name": "Wildlife Universe", "origin": "https://www.wildlifeuniverse.org", "kind": "wildlife",
//          "ghOwner": "...", "ghRepo": "...", "ghBranch": "main" }]
//   - A content route is addressed to a site as /v1/sites/:site/... (the way Blogger, WordPress.com and Netlify do it:
//     blogs/{blogId}/posts, sites/$site/posts). The id in the address only SELECTS: the list is the Worker's, a site that is
//     not in it is refused, and the session is checked before anything is said about which sites exist
//     (OWASP API1:2023 and the Multi-Tenant cheat sheet: "treat client-supplied tenant identifiers as selectors only").
//
// "kind" says how a site keeps its posts, so which code reads and writes them:
//   mayobe    Markdown files with front matter in content/posts (this Worker's first format)
//   wildlife  one content/posts.json plus an HTML file per post
import { json, error, route } from './http.js';
import { requireSession } from './session.js';

export const DEFAULT_SITE = 'mayobe';
export const SITE_KINDS = ['mayobe', 'wildlife'];

// What the app may show for a site of each kind. A feature that is not listed is refused by the Worker (404
// not_for_this_site), so a menu entry the app hides is one the server would refuse anyway.
const FEATURES = {
  mayobe: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'library', 'subscribers', 'ai', 'ads'],
  wildlife: ['posts', 'audience', 'comments', 'subscribers', 'settings', 'media', 'ai', 'ads'],
};
// Who is offered a feature at all (the routes enforce the same): the audience and the comments are the owner's and the
// admins', the subscribers (readers' addresses) the owner's alone. A feature that is not named here is for everyone.
// The ads manager (the settings group "ads" of either kind of website) is the owner's alone too.
const FEATURE_ROLES = { audience: ['owner', 'admin'], subscribers: ['owner'], media: ['owner', 'admin'], ads: ['owner'] };
// the first website has always listed comments and settings for everyone (its routes refuse a publisher)
const WILDLIFE_ONLY_ROLES = { comments: ['owner', 'admin'], settings: ['owner', 'admin'] };
// What another website's readers' Workers serve, and the SITES field that holds each address. Without the address the feature
// is not offered (the menu never shows a screen that could only say "not connected"); its routes still answer 503.
const NEEDS_ADDRESS = { comments: 'engageOrigin', subscribers: 'newsOrigin' };
const connected = (site, f) => site.id === DEFAULT_SITE || !NEEDS_ADDRESS[f] || !!site[NEEDS_ADDRESS[f]];
const offered = (site, role) => featuresOf(site).filter((f) => connected(site, f) && (FEATURE_ROLES[f] ?? (site.kind === 'wildlife' ? WILDLIFE_ONLY_ROLES[f] : null) ?? [role]).includes(role));

const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const GH_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const BRANCH_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,98}[A-Za-z0-9])?$/;

// "https://host" with nothing after it, or null.
function originOf(value) {
  if (typeof value !== 'string' || value.length > 200) return null;
  let u;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  return u.origin === value ? u.origin : null;
}

function checked(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const { id, name, kind, ghOwner, ghRepo } = entry;
  const ghBranch = entry.ghBranch ?? 'main';
  const origin = originOf(entry.origin);
  if (typeof id !== 'string' || !ID_RE.test(id) || id === DEFAULT_SITE) return null;
  if (typeof name !== 'string' || !name.trim() || name.length > 60) return null;
  if (!origin || !SITE_KINDS.includes(kind)) return null;
  // the first kind keeps its drafts, pictures and figures without a site of their own: a second website of that kind would
  // share them with the first, so only the first website is of that kind
  if (kind === 'mayobe') return null;
  if (typeof ghOwner !== 'string' || !GH_NAME_RE.test(ghOwner) || ghOwner.includes('..')) return null;
  if (typeof ghRepo !== 'string' || !GH_NAME_RE.test(ghRepo) || ghRepo.includes('..')) return null;
  if (typeof ghBranch !== 'string' || !BRANCH_RE.test(ghBranch) || ghBranch.includes('..')) return null;
  // optional: the website's Cloudflare Web Analytics site tag (32 hex characters), for its audience figures
  const cwaSiteTag = typeof entry.cwaSiteTag === 'string' && /^[0-9a-f]{32}$/.test(entry.cwaSiteTag) ? entry.cwaSiteTag : '';
  // optional: where this website's own readers' Workers answer (upstream.js): comments, and the newsletter's subscribers
  const engageOrigin = originOf(entry.engageOrigin) ?? '';
  const newsOrigin = originOf(entry.newsOrigin) ?? '';
  return { id, name: name.trim(), origin, kind, ghOwner, ghRepo, ghBranch, cwaSiteTag, engageOrigin, newsOrigin };
}

// Every site of this Worker, the first one first. A SITES value that cannot be read adds nothing (the first site still works).
export function sitesOf(env) {
  const first = {
    id: DEFAULT_SITE,
    name: typeof env.SITE_NAME === 'string' && env.SITE_NAME.trim() ? env.SITE_NAME.trim() : 'Mayobe Bros',
    origin: env.SITE_ORIGIN,
    kind: 'mayobe',
    ghOwner: env.GH_OWNER,
    ghRepo: env.GH_REPO,
    ghBranch: env.GH_BRANCH,
  };
  const sites = [first];
  let list = [];
  try {
    const parsed = typeof env.SITES === 'string' && env.SITES ? JSON.parse(env.SITES) : [];
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  for (const entry of list.slice(0, 20)) {
    const site = checked(entry);
    if (site && !sites.some((s) => s.id === site.id)) sites.push(site);
  }
  return sites;
}

export function siteById(env, id) {
  return sitesOf(env).find((s) => s.id === id) ?? null;
}

// The environment a handler gets for one site: the Worker's own, with the site's address and repository in place of the
// first site's. A copy, so the Worker's environment is never changed.
export function siteEnv(env, site) {
  const own = { ...env, SITE_ID: site.id, SITE_KIND: site.kind, SITE_ORIGIN: site.origin, GH_OWNER: site.ghOwner, GH_REPO: site.ghRepo, GH_BRANCH: site.ghBranch, SITE_CWA_TAG: site.cwaSiteTag ?? '' };
  if (site.id === DEFAULT_SITE) return own;
  // Another website never inherits the first website's readers' Worker: its binding, address and token are taken out, and
  // its own addresses are put in (upstream.js reads them, with the secrets named after the website).
  return { ...own, ENGAGE: undefined, ENGAGE_ORIGIN: '', ENGAGE_ADMIN_TOKEN: '', SITE_UPSTREAMS: { comments: site.engageOrigin ?? '', subscribers: site.newsOrigin ?? '' } };
}

export const featuresOf = (site) => FEATURES[site.kind] ?? [];

// ---------- which websites a person works on ----------
// users.sites (migration 0024): NULL = every website; else a JSON list of site ids. The owner always has every website,
// whatever the row says. A list that cannot be read gives NO website (closed, never open).

/** The ids a users row names: null for "every website", else a list (maybe empty). */
export function siteIdsOf(user) {
  if (!user || user.role === 'owner' || user.sites == null) return null;
  try {
    const list = JSON.parse(user.sites);
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** May this person work on this website? */
export function maySite(user, siteId) {
  const ids = siteIdsOf(user);
  return ids === null || ids.includes(siteId);
}

/** The websites of this Worker the person works on, in the Worker's order. */
export const sitesFor = (env, user) => sitesOf(env).filter((s) => maySite(user, s.id));

/** What the owner chose, for the app: 'all' or the list of ids that still exist. */
export function sitesChoiceOf(env, user) {
  const ids = siteIdsOf(user);
  if (ids === null) return 'all';
  const known = sitesOf(env).map((s) => s.id);
  return known.filter((id) => ids.includes(id));
}

/** A choice sent by the app ('all' or a list of 1 to 20 known ids, no repeats) as the stored value: null, a JSON list, or
 * undefined when it is not a choice. */
export function storedSites(env, choice) {
  if (choice === 'all') return null;
  if (!Array.isArray(choice) || choice.length < 1 || choice.length > 20) return undefined;
  const known = sitesOf(env).map((s) => s.id);
  if (!choice.every((id) => typeof id === 'string' && known.includes(id)) || new Set(choice).size !== choice.length) return undefined;
  return JSON.stringify(known.filter((id) => choice.includes(id)));
}

// The feature a content path belongs to ("posts/x" -> posts), or null when the path is not a site's (accounts, team, settings
// of the app itself): those are never under /v1/sites/:site/.
export function featureOfPath(rest) {
  const [a, b, c] = rest.split('/');
  // the ads manager is one group of the settings with a feature of its own (only the owner is offered it)
  if (a === 'site' && b === 'settings' && c === 'ads') return 'ads';
  if (a === 'site') return b === 'settings' ? 'settings' : b === 'pictures' ? 'pictures' : b === undefined ? 'posts' : null;
  // iucn: the Red List check of the editor (src/iucn.js)
  if (a === 'posts' || a === 'drafts' || a === 'status' || a === 'iucn') return 'posts';
  // ai: the AI tools of the editor (src/ai.js); who may use them is the setting AI_ACCESS, which those routes check
  if (a === 'ai') return 'ai';
  if (a === 'pages' || a === 'comments' || a === 'stats' || a === 'readiness' || a === 'audience' || a === 'subscribers' || a === 'media' || a === 'library') return a;
  return null;
}

// GET /v1/sites -> { default, sites: [{ id, name, origin, kind, role, features }] }. The role is the person's one role today;
// it is given per site so that the app never has to assume it is the same everywhere.
export async function sitesRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  // only the websites this person works on: nothing is said about the others, not even that there are any
  const mine = sitesFor(env, user);
  if (!mine.length) return error(403, 'no_site');
  return json({
    default: mine.some((s) => s.id === DEFAULT_SITE) ? DEFAULT_SITE : mine[0].id,
    sites: mine.map((s) => ({ id: s.id, name: s.name, origin: s.origin, kind: s.kind, role: user.role, features: offered(s, user.role) })),
  });
}

const SCOPED_RE = /^\/v1\/sites\/([^/]{1,60})\/(.+)$/;

// /v1/sites/:site/<rest> -> the handler of /v1/<rest> with that site's environment; null when the address is not a scoped one.
// `tables`: the route table of each kind of website ({ mayobe: [...], wildlife: [...] }); a kind without one has no routes.
export async function routeSite(tables, request, env, ctx) {
  const url = new URL(request.url);
  const m = url.pathname.match(SCOPED_RE);
  if (!m) return null;
  const feature = featureOfPath(m[2]);
  if (!feature) return error(404, 'not_found');
  let user;
  try {
    ({ user } = await requireSession(env, request)); // before anything is said about which sites exist
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
  const site = ID_RE.test(m[1]) ? siteById(env, m[1]) : null;
  // a website the person does not work on answers exactly as one that does not exist
  if (!site || !maySite(user, site.id)) return error(404, 'site_not_found');
  if (!featuresOf(site).includes(feature)) return error(404, 'not_for_this_site');
  url.pathname = `/v1/${m[2]}`;
  const table = tables[site.kind];
  if (!table) return error(404, 'not_for_this_site');
  return route(table, new Request(url, request), siteEnv(env, site), ctx);
}

const PLAIN_RE = /^\/v1\/(.+)$/;
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]{20,200})$/;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The first website's own addresses (/v1/posts, /v1/stats/..., with no site in them) for a person who does not work on the
 * first website: 404 not_found, as for an address that does not exist. Null lets the request go on: the route then checks
 * the session in full (this only reads whose token it is, with one statement, and changes nothing). */
export async function guardFirstSite(request, env) {
  const m = new URL(request.url).pathname.match(PLAIN_RE);
  if (!m || !featureOfPath(m[1])) return null;
  const token = (request.headers.get('authorization') || '').match(BEARER_RE)?.[1];
  if (!token) return null;
  const hash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  const user = await env.DB.prepare('SELECT u.role, u.sites FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(hash).first();
  if (!user) return null;
  return maySite(user, DEFAULT_SITE) ? null : error(404, 'not_found');
}
