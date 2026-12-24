// The pictures library of a website of the "wildlife" kind: the files of static/media/inline in its repository, which its
// articles show as /media/inline/<name> (src/wildlife-html.js takes no other picture). Reached only as /v1/sites/<site>/media.
//
//   GET    /v1/media          -> { items: [{ name, path, url, oid }], max }      by name; kept 5 minutes per repository
//   PUT    /v1/media/:name    the picture's bytes (Content-Type: image/webp) -> 201 { commit, name, path, url }
//   DELETE /v1/media/:name    -> { commit }
//
// Owner and admin, enforced here. An upload is one clean, still WebP of at most MEDIA_MAX bytes (webpStrict: the same check
// as the first website's pictures; an animated one, or one with EXIF or XMP inside, is refused) under a free name: a name that
// is taken is never overwritten (409 name_taken), because articles already show that picture. One commit adds the bytes.
// A picture that an open draft of THIS website shows is not removed (409 in_use with the number of drafts). Whether a LIVE
// article shows it is NOT checked here: that would mean reading every article of the site; the app asks the person first.
// Errors: 422 bad_name / picture_not_allowed, 415 unsupported_type, 413 too_large, 409 name_taken / in_use / try_again,
// 404 not_found, 503 catalog_unavailable. Audit: media.added / media.removed, with the name, the size and the commit.
import { json, error, readBytes } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { gh, nowMs } from './github.js';
import { webpStrict } from './webp.js';
import { site as fromGit, withRetry, message, b64 } from './publish.js';

export const MEDIA_MAX = 1_500_000; // bytes of one picture
const DIR = 'static/media/inline';
const ROLES = ['owner', 'admin'];
const CACHE_MS = 5 * 60 * 1000;
const NAME_MAX = 100;
/** A picture's file name: the last part of what src/wildlife-html.js takes as a picture's address. */
const NAME_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*\.(?:webp|jpg|jpeg|png|avif)$/;

const cache = new Map(); // "<owner>/<repo>" -> { at, items }
export function resetMediaCache() {
  cache.clear();
}
const keyOf = (env) => `${env.GH_OWNER}/${env.GH_REPO}`;

/** The name in the address, or null when it is not a picture's name. */
function nameOf(raw) {
  let name;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return name.length <= NAME_MAX && NAME_RE.test(name) ? name : null;
}

const shown = (env, name) => ({ name, path: `/media/inline/${name}`, url: `${env.SITE_ORIGIN}/media/inline/${name}` });

async function fromSite(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Response) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// GET media
async function listRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ROLES });
  await limit(env, user, 'read');
  const hit = cache.get(keyOf(env));
  let items = hit && nowMs() - hit.at < CACHE_MS ? hit.items : null;
  if (!items) {
    const entries = (await fromSite(() => gh(env).tree(DIR))) ?? [];
    items = entries
      .filter((e) => e.type === 'blob' && e.name.length <= NAME_MAX && NAME_RE.test(e.name))
      .map((e) => ({ ...shown(env, e.name), oid: e.oid }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    cache.set(keyOf(env), { at: nowMs(), items });
  }
  return json({ items, max: MEDIA_MAX });
}

// PUT media/:name
async function putRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: ROLES });
  await limit(env, user, 'publish');
  const name = nameOf(m[1]);
  if (!name || !name.endsWith('.webp')) return error(422, 'bad_name');
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'image/webp') return error(415, 'unsupported_type');
  const bytes = await readBytes(request, MEDIA_MAX);
  // judged by its own bytes, never by its name or the type the sender claims
  const info = webpStrict(bytes);
  if (info.error === 'bad') return error(415, 'unsupported_type');
  if (info.error) return error(422, 'picture_not_allowed'); // animated, or EXIF, XMP or a large colour profile inside
  const path = `${DIR}/${name}`;
  const api = gh(env);
  const commit = await withRetry(async () => {
    const headOid = await fromGit(() => api.headOid());
    if (await fromGit(() => api.file(path, headOid))) throw error(409, 'name_taken');
    return fromGit(() => api.commit({ ...message('Add picture', name, user, ''), additions: [{ path, contents: b64(bytes) }], deletions: [], expectedHeadOid: headOid }));
  });
  resetMediaCache();
  const site = env.SITE_ID;
  await audit(env, user.id, 'media.added', `${site}:media:${name}`, { bytes: bytes.length, commit, site });
  return json({ commit, ...shown(env, name) }, 201);
}

// DELETE media/:name
async function deleteRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: ROLES });
  await limit(env, user, 'publish');
  const name = nameOf(m[1]);
  if (!name) return error(404, 'not_found');
  const path = `${DIR}/${name}`;
  const site = env.SITE_ID;
  const api = gh(env);
  const commit = await withRetry(async () => {
    const headOid = await fromGit(() => api.headOid());
    if (!(await fromGit(() => api.file(path, headOid)))) throw error(404, 'not_found');
    // an article's markup writes the address as src="/media/inline/<name>": the closing quote keeps a.webp apart from a.webp.png
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM site_drafts WHERE site = ?1 AND status IN ('draft', 'publishing') AND instr(body, ?2) > 0")
      .bind(site, `/media/inline/${name}"`).first();
    if (used?.n > 0) throw json({ error: 'in_use', drafts: used.n }, 409);
    return fromGit(() => api.commit({ ...message('Remove picture', name, user, ''), additions: [], deletions: [path], expectedHeadOid: headOid }));
  });
  resetMediaCache();
  await audit(env, user.id, 'media.removed', `${site}:media:${name}`, { commit, site });
  return json({ commit });
}

export const WILDLIFE_MEDIA_ROUTES = [
  ['GET', /^\/v1\/media$/, listRoute],
  ['PUT', /^\/v1\/media\/([^/]{1,300})$/, putRoute],
  ['DELETE', /^\/v1\/media\/([^/]{1,300})$/, deleteRoute],
];
