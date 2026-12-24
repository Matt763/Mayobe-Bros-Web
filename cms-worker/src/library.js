// The pictures library of the first website: what is in the folders the site shows pictures from, and the removal of an
// article picture nothing uses.
//
//   GET    /v1/library[?folder=<id>]   -> { items: [{ name, path, url, folder, oid, canDelete }], folders: [{ id, label, dir, count, canDelete }], more, max }
//   DELETE /v1/library/<path>          -> { state: 'deleted', commit, path }
//
// Folders (WebP files only): "posts" assets/posts (covers and the pictures inside articles; the editor puts them there when a
// post is published), "heroes" assets/img/heroes (page and section pictures), "topics" assets/img/topics (category and label
// pictures) and "authors" assets/img/authors. The list is the repository's own trees at the head: assets/posts comes with the
// catalog, the three others are one more question, kept in memory until the head moves. At most LIBRARY_MAX items are sent
// (`more: true` when the folders hold more; each folder's `count` is always the whole folder).
//
// Delete: only a file of assets/posts, and only when NOTHING uses it: no post (cover, hero, email picture or a picture in its
// text: data/post-index.json "p", with every post changed since the last deploy read from GitHub), no page of content/pages,
// neither site.config.json nor content/categories.json, and no open draft. In use: 409 in_use with what uses it. When the site
// cannot say (the index is too far behind): 503 index_stale and nothing is deleted. ONE guarded commit that removes that one file.
// The other folders are changed from Page pictures and the profile (409 not_deletable here).
// There is NO upload: the site's rule is that a picture belongs to the one article or page that shows it, and a file nothing
// shows does not belong in assets/ (everything there is public). A picture arrives with its article, from the editor.
// Who: GET everyone who writes for the website (they already see assets/posts in the editor); DELETE owner and admin.
// Errors: 400 bad_request, 403 forbidden, 404 not_found, 409 in_use / not_deletable / try_again, 422 blocked,
// 503 catalog_unavailable / index_stale.
import { json, error } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog, postIndex } from './catalog.js';
import { graphql } from './github.js';
import { PAGE_SLUGS, pagePath } from './pages-schema.js';
import { guardedCommit, site, withRetry, message } from './publish.js';

export const LIBRARY_MAX = 2000;
export const LIBRARY_FOLDERS = Object.freeze([
  Object.freeze({ id: 'posts', dir: 'assets/posts', label: 'Article pictures', canDelete: true }),
  Object.freeze({ id: 'heroes', dir: 'assets/img/heroes', label: 'Page and section pictures', canDelete: false }),
  Object.freeze({ id: 'topics', dir: 'assets/img/topics', label: 'Category and label pictures', canDelete: false }),
  Object.freeze({ id: 'authors', dir: 'assets/img/authors', label: 'Author photos', canDelete: false }),
]);
const OTHERS = LIBRARY_FOLDERS.filter((f) => f.id !== 'posts');
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
const POST_PICTURE_RE = /^assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)$/;
const OTHER_PICTURE_RE = /^assets\/img\/(heroes|topics|authors)\/([^/]{1,120}\.webp)$/;
const IN_USE_LIST = 10; // post slugs named in a refusal (the count is always whole)

const Q_TREES = `query Trees($owner: String!, $name: String!${OTHERS.map((_f, i) => `, $e${i}: String!`).join('')}) {
  repository(owner: $owner, name: $name) { ${OTHERS.map((_f, i) => `f${i}: object(expression: $e${i}) { ... on Tree { entries { name oid type } } }`).join(' ')} }
}`;

let cache = null; // { key: "<owner>/<repo>@<head oid>", trees: { heroes: [{ name, oid }], topics, authors } }
export function resetLibraryCache() {
  cache = null;
}

const pictures = (entries) => (Array.isArray(entries) ? entries : []).filter((e) => e && e.type === 'blob' && typeof e.name === 'string' && e.name.endsWith('.webp')).map((e) => ({ name: e.name, oid: e.oid }));

// { posts, heroes, topics, authors }: the WebP files of each folder at c.headOid. One GitHub question when the head is new.
async function foldersAt(env, c) {
  const key = `${env.GH_OWNER}/${env.GH_REPO}@${c.headOid}`;
  if (!cache || cache.key !== key) {
    const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
    OTHERS.forEach((f, i) => { vars[`e${i}`] = `${c.headOid}:${f.dir}`; });
    const d = await graphql(env, Q_TREES, vars);
    if (!d?.repository) throw new Error('no repository');
    const trees = {};
    OTHERS.forEach((f, i) => { trees[f.id] = pictures(d.repository[`f${i}`]?.entries); });
    cache = { key, trees };
  }
  return { posts: [...c.assetOids].filter(([name]) => name.endsWith('.webp')).map(([name, oid]) => ({ name, oid })), ...cache.trees };
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The answer of GET: trees = { <folder id>: [{ name, oid }] }; `only` = one folder's id, or none for every folder. */
export function libraryItems(trees, origin, max = LIBRARY_MAX, only = null) {
  const items = [];
  let total = 0;
  const folders = LIBRARY_FOLDERS.map((f) => {
    const list = [...(trees[f.id] ?? [])].sort(byName);
    if (!only || only === f.id) {
      total += list.length;
      for (const e of list) {
        if (items.length >= max) break;
        const path = `${f.dir}/${e.name}`;
        items.push({ name: e.name, path, url: `${origin}/${path}`, folder: f.id, oid: e.oid, canDelete: f.canDelete && NAME_RE.test(e.name) });
      }
    }
    return { id: f.id, label: f.label, dir: f.dir, count: list.length, canDelete: f.canDelete };
  });
  return { items, folders, more: total > items.length, max };
}

export async function listLibraryRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const only = new URL(request.url).searchParams.get('folder');
  if (only !== null && !LIBRARY_FOLDERS.some((f) => f.id === only)) return error(400, 'bad_request');
  const c = await site(() => catalog(env));
  const trees = await site(() => foldersAt(env, c));
  return json(libraryItems(trees, env.SITE_ORIGIN, LIBRARY_MAX, only));
}

// The pages of content/pages whose text names the picture: one GitHub question for all of them. THROWS when a page cannot be read.
async function pagesUsing(env, c, path) {
  const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
  PAGE_SLUGS.forEach((slug, i) => { vars[`e${i}`] = `${c.headOid}:${pagePath(slug)}`; });
  const q = `query Blobs($owner: String!, $name: String!${PAGE_SLUGS.map((_s, i) => `, $e${i}: String!`).join('')}) { repository(owner: $owner, name: $name) { ${PAGE_SLUGS.map((_s, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text isBinary } }`).join(' ')} } }`;
  const d = await graphql(env, q, vars);
  if (!d?.repository) throw new Error('no repository');
  const out = [];
  PAGE_SLUGS.forEach((slug, i) => {
    const o = d.repository[`f${i}`];
    if (!o) return; // no such page in this repository
    if (typeof o.text !== 'string') throw new Error('page not readable');
    if (o.text.includes(path)) out.push(slug);
  });
  return out;
}

async function attempt(env, user, path) {
  const c = await site(() => catalog(env));
  const m = POST_PICTURE_RE.exec(path);
  if (!m) {
    const o = OTHER_PICTURE_RE.exec(path);
    if (o && (await site(() => foldersAt(env, c)))[o[1]].some((e) => e.name === o[2])) throw error(409, 'not_deletable');
    // an article picture whose name is not one the site's rules write (an old file): listed, never deleted from here
    const odd = /^assets\/posts\/([^/]{1,120}\.webp)$/.exec(path);
    if (odd && c.assetNames.has(odd[1])) throw error(409, 'not_deletable');
    throw error(404, 'not_found');
  }
  const name = m[1];
  if (!c.assetNames.has(name)) throw error(404, 'not_found');
  // every place a picture can be shown from; any one of them keeps the file
  const settings = c.configText.includes(path) || c.categoriesText.includes(path);
  const index = await site(() => postIndex(env, c)); // 503 index_stale when it cannot answer for every post
  const posts = [];
  for (const [slug, e] of index) if (e.p.includes(path)) posts.push(slug);
  const pages = await site(() => pagesUsing(env, c, path));
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM drafts WHERE status IN ('draft', 'publishing')
    AND (instr(data_json, ?1) > 0 OR instr(body, ?1) > 0)`).bind(`posts/${name}`).first();
  const drafts = Number(row?.n ?? 0);
  const count = posts.length + pages.length + (settings ? 1 : 0) + drafts;
  if (count) return { inUse: { count, posts: posts.sort().slice(0, IN_USE_LIST), pages, settings, drafts } };
  const commit = await guardedCommit(env, c, message('Delete picture', name, user, ''), [], [path]);
  return { commit };
}

export async function deleteLibraryRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'publish');
  const path = m[1];
  const out = await withRetry(() => attempt(env, user, path));
  if (out.inUse) return json({ error: 'in_use', ...out.inUse }, 409);
  await audit(env, user.id, 'library.deleted', `picture:${path}`, { path, commit: out.commit });
  return json({ state: 'deleted', commit: out.commit, path });
}
