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
  mayobe: ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures'],
  wildlife: ['posts'],
};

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
  if (typeof ghOwner !== 'string' || !GH_NAME_RE.test(ghOwner) || ghOwner.includes('..')) return null;
  if (typeof ghRepo !== 'string' || !GH_NAME_RE.test(ghRepo) || ghRepo.includes('..')) return null;
  if (typeof ghBranch !== 'string' || !BRANCH_RE.test(ghBranch) || ghBranch.includes('..')) return null;
  return { id, name: name.trim(), origin, kind, ghOwner, ghRepo, ghBranch };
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
  return { ...env, SITE_ID: site.id, SITE_KIND: site.kind, SITE_ORIGIN: site.origin, GH_OWNER: site.ghOwner, GH_REPO: site.ghRepo, GH_BRANCH: site.ghBranch };
}

export const featuresOf = (site) => FEATURES[site.kind] ?? [];

// The feature a content path belongs to ("posts/x" -> posts), or null when the path is not a site's (accounts, team, settings
// of the app itself): those are never under /v1/sites/:site/.
export function featureOfPath(rest) {
  const [a, b] = rest.split('/');
  if (a === 'site') return b === 'settings' ? 'settings' : b === 'pictures' ? 'pictures' : b === undefined ? 'posts' : null;
  if (a === 'posts' || a === 'drafts' || a === 'status') return 'posts';
  if (a === 'pages' || a === 'comments' || a === 'stats' || a === 'readiness') return a;
  return null;
}

// GET /v1/sites -> { default, sites: [{ id, name, origin, kind, role, features }] }. The role is the person's one role today;
// it is given per site so that the app never has to assume it is the same everywhere.
export async function sitesRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  return json({
    default: DEFAULT_SITE,
    sites: sitesOf(env).map((s) => ({ id: s.id, name: s.name, origin: s.origin, kind: s.kind, role: user.role, features: featuresOf(s) })),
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
  try {
    await requireSession(env, request); // before anything is said about which sites exist
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
  const site = ID_RE.test(m[1]) ? siteById(env, m[1]) : null;
  if (!site) return error(404, 'site_not_found');
  if (!featuresOf(site).includes(feature)) return error(404, 'not_for_this_site');
  url.pathname = `/v1/${m[2]}`;
  const table = tables[site.kind];
  if (!table) return error(404, 'not_for_this_site');
  return route(table, new Request(url, request), siteEnv(env, site), ctx);
}
