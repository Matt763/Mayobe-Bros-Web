// The site catalog: what the CMS needs to know about the repository at its current head (categories, config, authors,
// post files, cover names) plus the live titles from search.json. Cached in module memory per head commit.
// Cost per call: one GraphQL query (it carries the head oid, so a cache hit costs only that), plus search.json and
// at most one token call on a miss: never more than 3 subrequests.
import { graphql, ghFetch } from './github.js';

const Q_CATALOG = `query Catalog($owner: String!, $name: String!, $ref: String!, $cat: String!, $cfg: String!, $posts: String!, $assets: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) { target { oid } }
    categories: object(expression: $cat) { ... on Blob { text } }
    config: object(expression: $cfg) { ... on Blob { text } }
    posts: object(expression: $posts) { ... on Tree { entries { name oid type } } }
    assets: object(expression: $assets) { ... on Tree { entries { name oid type } } }
  }
}`;

let cache = null; // the last catalog built, for its headOid
export function resetCatalogCache() {
  cache = null;
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} could not be read.`);
  }
}

async function loadTitles(env) {
  const titles = new Map();
  try {
    const res = await ghFetch(env, `${env.SITE_ORIGIN}/data/search.json`, { headers: { 'User-Agent': 'mayobe-cms' } });
    if (!res.ok) return { titles, ok: false };
    const list = await res.json();
    if (!Array.isArray(list)) return { titles, ok: false };
    for (const p of list) {
      if (p && typeof p.s === 'string') titles.set(p.s, { t: p.t, u: p.u, e: p.e });
    }
    return { titles, ok: true };
  } catch {
    return { titles, ok: false };
  }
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
  if (cache && cache.headOid === headOid) return cache;

  if (typeof repo.categories?.text !== 'string') throw new Error('content/categories.json is missing.');
  if (typeof repo.config?.text !== 'string') throw new Error('site.config.json is missing.');
  const categories = parseJson(repo.categories.text, 'content/categories.json');
  const config = parseJson(repo.config.text, 'site.config.json');

  const postFiles = new Map();
  for (const e of repo.posts?.entries ?? []) {
    if (e.type === 'blob' && e.name.endsWith('.md')) postFiles.set(e.name.slice(0, -3), e.oid);
  }
  const assetNames = new Set();
  for (const e of repo.assets?.entries ?? []) {
    if (e.type === 'blob') assetNames.add(e.name);
  }

  const { titles, ok } = await loadTitles(env);
  const built = { headOid, categories, config, authors: Array.isArray(config.authors) ? config.authors : [], postFiles, assetNames, titles };
  if (ok) cache = built; // a failed search.json is retried on the next call instead of being kept for this head
  return built;
}
