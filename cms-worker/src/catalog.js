// The site catalog: what the CMS needs to know about the repository at its current head (categories, config, authors,
// post files, cover names) plus the live titles from search.json.
// Two caches in module memory:
//   - the repository part, keyed by "<owner>/<repo>@<head oid>" (it can only change with a new commit);
//   - the titles, for 5 minutes, on their own: search.json is the DEPLOYED site, which trails a new commit by a minute
//     or two, so tying it to the head would keep the pre-deploy titles for the whole life of that head.
// A failed search.json is never cached. Every call hands out its own copy, so a caller cannot change the cache.
// Cost per call: one GraphQL query (it carries the head oid, so a hit costs only that), plus search.json when the
// titles are older than 5 minutes, plus at most one token call: never more than 3 subrequests.
import { graphql, ghFetch, nowMs } from './github.js';
import { error } from './http.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { postRefs } from '../../scripts/lib/post-index.mjs';

const TITLES_TTL_MS = 5 * 60 * 1000;

const Q_CATALOG = `query Catalog($owner: String!, $name: String!, $ref: String!, $cat: String!, $cfg: String!, $posts: String!, $assets: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) { target { oid } }
    categories: object(expression: $cat) { ... on Blob { text } }
    config: object(expression: $cfg) { ... on Blob { text } }
    posts: object(expression: $posts) { ... on Tree { entries { name oid type } } }
    assets: object(expression: $assets) { ... on Tree { entries { name oid type } } }
  }
}`;

let repoCache = null; // { key, categories, config, configText, postFiles, assetOids }
let titlesCache = null; // { origin, at (ms), titles }
let indexCache = null; // { origin, at (ms), index }
export function resetCatalogCache() {
  repoCache = null;
  titlesCache = null;
  indexCache = null;
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} could not be read.`);
  }
}

// Map slug -> {t, u, e} plus c (category name), l (label name) and d (date) when search.json has them,
// or null when search.json could not be read.
async function fetchTitles(env) {
  try {
    const res = await ghFetch(env, `${env.SITE_ORIGIN}/data/search.json`, { headers: { 'User-Agent': 'mayobe-cms' } });
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    const titles = new Map();
    for (const p of list) {
      if (!p || typeof p.s !== 'string') continue;
      const v = { t: p.t, u: p.u, e: p.e };
      for (const k of ['c', 'l', 'd']) if (typeof p[k] === 'string') v[k] = p[k];
      titles.set(p.s, v);
    }
    return titles;
  } catch {
    return null;
  }
}

async function titlesFor(env) {
  const now = nowMs();
  if (titlesCache && titlesCache.origin === env.SITE_ORIGIN && now - titlesCache.at < TITLES_TTL_MS) return titlesCache.titles;
  const titles = await fetchTitles(env);
  if (!titles) return new Map();
  titlesCache = { origin: env.SITE_ORIGIN, at: now, titles };
  return titles;
}

// The live titles alone (slug -> { t, u, e, ... }, 5 minutes in memory; an empty map when search.json cannot be read): no repository call.
export const liveTitles = titlesFor;

function readRepo(repo, key) {
  if (typeof repo.categories?.text !== 'string') throw new Error('content/categories.json is missing.');
  if (typeof repo.config?.text !== 'string') throw new Error('site.config.json is missing.');
  const categories = parseJson(repo.categories.text, 'content/categories.json');
  const config = parseJson(repo.config.text, 'site.config.json');
  const postFiles = new Map();
  for (const e of repo.posts?.entries ?? []) {
    if (e.type === 'blob' && e.name.endsWith('.md')) postFiles.set(e.name.slice(0, -3), e.oid);
  }
  const assetOids = new Map(); // name -> git blob oid
  for (const e of repo.assets?.entries ?? []) {
    if (e.type === 'blob') assetOids.set(e.name, e.oid);
  }
  return { key, categories, categoriesText: repo.categories.text, config, configText: repo.config.text, postFiles, assetOids };
}

export async function catalog(env) {
  const b = env.GH_BRANCH;
  const d = await graphql(env, Q_CATALOG, {
    owner: env.GH_OWNER,
    name: env.GH_REPO,
    ref: `refs/heads/${b}`,
    cat: `${b}:content/categories.json`,
    cfg: `${b}:site.config.json`,
    posts: `${b}:content/posts`,
    assets: `${b}:assets/posts`,
  });
  const repo = d?.repository;
  const headOid = repo?.ref?.target?.oid;
  if (!headOid) throw new Error('The branch was not found.');
  const key = `${env.GH_OWNER}/${env.GH_REPO}@${headOid}`;
  if (!repoCache || repoCache.key !== key) repoCache = readRepo(repo, key);
  const titles = await titlesFor(env);

  // A fresh copy for the caller.
  const config = structuredClone(repoCache.config);
  return {
    headOid,
    categories: structuredClone(repoCache.categories),
    categoriesText: repoCache.categoriesText, // the file as written (a picture change is made in the text, byte for byte)
    config,
    configText: repoCache.configText, // the file as written (publish merges authors into it, byte for byte)
    authors: Array.isArray(config.authors) ? config.authors : [],
    postFiles: new Map(repoCache.postFiles),
    assetNames: new Set(repoCache.assetOids.keys()),
    assetOids: new Map(repoCache.assetOids),
    titles: new Map([...titles].map(([slug, v]) => [slug, { ...v }])),
  };
}

// ---------- data/post-index.json ----------

export const INDEX_STALE_MAX = 40; // post files a request may read itself when the deployed index trails the head

async function fetchIndex(env) {
  try {
    const res = await ghFetch(env, `${env.SITE_ORIGIN}/data/post-index.json`, { headers: { 'User-Agent': 'mayobe-cms' } });
    if (!res.ok) return null;
    const v = await res.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const blobsQuery = (n) => {
  const vars = Array.from({ length: n }, (_, i) => `, $e${i}: String!`).join('');
  const fields = Array.from({ length: n }, (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text } }`).join(' ');
  return `query Blobs($owner: String!, $name: String!${vars}) { repository(owner: $owner, name: $name) { ${fields} } }`;
};

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/** The deployed index, cached 5 minutes (a failed read is not cached). */
async function deployedIndex(env) {
  const now = nowMs();
  if (indexCache && indexCache.origin === env.SITE_ORIGIN && now - indexCache.at < TITLES_TTL_MS) return indexCache.index;
  const index = await fetchIndex(env);
  if (index) indexCache = { origin: env.SITE_ORIGIN, at: now, index };
  return index;
}

// Map slug -> aliases for the post list (the app's link check accepts a post's old addresses). Best effort and cheap:
// only the deployed data/post-index.json (at most 1 subrequest, cached), only entries whose blob id equals the post
// file's at c.headOid (a file changed since the deploy is left out, nothing more is read), never throws.
export async function liveAliases(env, c) {
  const out = new Map();
  try {
    const index = await deployedIndex(env);
    if (!index) return out;
    for (const [slug, oid] of c.postFiles) {
      const e = Object.hasOwn(index, slug) ? index[slug] : null;
      if (e && e.b === oid) {
        const a = strings(e.a);
        if (a.length) out.set(slug, a);
      }
    }
  } catch { /* no aliases: the list still answers */ }
  return out;
}

// Map slug -> { a: aliases, p: picture paths } for every post file at c.headOid. Comes from the deployed
// data/post-index.json (cached 5 minutes; a failed read is not cached); a file whose blob id differs from the index's
// (new or edited since the last deploy) is read from GitHub in ONE query. More than INDEX_STALE_MAX such files, or an
// index that cannot be read on a site with more files than that: THROWS 503 index_stale (try again after the deploy).
// Cost: at most 2 subrequests (index, one query) plus the installation token.
export async function postIndex(env, c) {
  const index = await deployedIndex(env);
  const out = new Map();
  const stale = [];
  for (const [slug, oid] of c.postFiles) {
    const e = index && Object.hasOwn(index, slug) ? index[slug] : null;
    if (e && e.b === oid) out.set(slug, { a: strings(e.a), p: strings(e.p) });
    else stale.push(slug);
  }
  if (stale.length > INDEX_STALE_MAX) throw error(503, 'index_stale');
  if (stale.length) {
    const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
    stale.forEach((slug, i) => { vars[`e${i}`] = `${c.headOid}:content/posts/${slug}.md`; });
    const d = await graphql(env, blobsQuery(stale.length), vars);
    stale.forEach((slug, i) => {
      const o = d?.repository?.[`f${i}`];
      if (!o || o.oid !== c.postFiles.get(slug)) throw error(503, 'index_stale');
      const { data, body } = typeof o.text === 'string' ? parseFrontMatter(o.text) : { data: {}, body: '' };
      out.set(slug, postRefs(data, body));
    });
  }
  return out;
}

// Every post file's author as written in its front matter ('' when none): [name, ...], one per post file at c.headOid. From the
// deployed data/post-index.json (its "u" field); a file that is new or changed since that deploy, or an index written by an older
// build with no "u", is read from GitHub in ONE query. More than INDEX_STALE_MAX such files, or a file that cannot be read: THROWS
// 503 index_stale. Used by the delete of a team member: the answer must be complete, so it never guesses.
export async function postAuthors(env, c) {
  const index = await deployedIndex(env);
  const out = [];
  const stale = [];
  for (const [slug, oid] of c.postFiles) {
    const e = index && Object.hasOwn(index, slug) ? index[slug] : null;
    if (e && e.b === oid && typeof e.u === 'string') out.push(e.u);
    else stale.push(slug);
  }
  if (stale.length > INDEX_STALE_MAX) throw error(503, 'index_stale');
  if (stale.length) {
    const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
    stale.forEach((slug, i) => { vars[`e${i}`] = `${c.headOid}:content/posts/${slug}.md`; });
    const d = await graphql(env, blobsQuery(stale.length), vars);
    stale.forEach((slug, i) => {
      const o = d?.repository?.[`f${i}`];
      if (!o || o.oid !== c.postFiles.get(slug) || typeof o.text !== 'string') throw error(503, 'index_stale');
      const { data } = parseFrontMatter(o.text);
      out.push(typeof data.author === 'string' ? data.author.trim() : '');
    });
  }
  return out;
}
