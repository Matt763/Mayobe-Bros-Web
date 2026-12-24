// The "wildlife" kind of website (src/sites.js): the routes of its posts, reached only as /v1/sites/<site>/... with that site's
// repository and address in `env` (siteEnv). The same addresses and answers as the first website's routes (src/drafts.js,
// src/publish.js), so the app's screens work on either; what differs is how the site keeps an article:
//
//   content/posts/<slug>.html   the body, an HTML fragment (checked by src/wildlife-html.js, never rewritten)
//   content/posts.json          the facts of EVERY article, one large line (2.8 MB). The Worker never writes it and never reads it
//                               as JSON: GraphQL stops a file's text at 512,000 bytes, a Worker on the free plan has 10 ms of CPU,
//                               and git cannot merge a one-line file with the owner's own edits. One entry is cut out of the raw
//                               text when an article is opened (entryOf).
//   content/cms/<slug>.json     the facts of ONE article, written by a publish. The site's build lays these over posts.json.
//
// A publish is one commit with the body and that article's own facts file. Drafts are in site_drafts (migration 0023); every
// statement names the site, so nothing of one website is ever read, saved or published under another.
// Who sees what is as on the first website: owner and admin see every draft, a publisher only their own (another's answers 404),
// and only an owner or admin publishes.
import { json, error, readJson, safeText } from './http.js';
import { requireSession } from './session.js';
import { randomToken } from './crypto.js';
import { audit } from './audit.js';
import { limit } from './limits.js';
import { gh, ghFetch, graphql, nowMs } from './github.js';
import { textAddition, withRetry, message, site as fromGit } from './publish.js';
import { statusRoute } from './status.js';
import { checkHtml } from './wildlife-html.js';
import { audienceRoute } from './audience.js';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX = 100;
const JSON_LIMIT = 1024 * 1024;
const FACTS_MAX = 64 * 1024; // UTF-8 bytes of the facts as JSON
const DRAFTS_MAX = 200; // open drafts a person may hold on one website
const KEEP_VERSIONS = 50;
const CACHE_MS = 5 * 60 * 1000;
const STALE_CLAIM_MS = 2 * 60 * 1000;
const PRIVILEGED = ['owner', 'admin'];
const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const OID_RE = /^[0-9a-f]{40}$/;
const HIDDEN_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/;

/** IUCN Red List categories as the site writes them ('' = not said). */
export const IUCN = ['', 'NE', 'DD', 'LC', 'NT', 'VU', 'EN', 'CR', 'EW', 'EX'];
/** The facts the app edits: one line of text each, at most this many characters. */
const TEXT = { title: 200, category: 60, label: 80, excerpt: 400, description: 400, metaTitle: 200, keywords: 500, cover: 500, coverCaption: 600, coverAlt: 300, coverShows: 200, iucn: 2, scientific: 200 };
const LISTS = ['tags', 'palette', 'faq', 'related'];
const EDIT_KEYS = new Set([...Object.keys(TEXT), ...LISTS]);
/** The order of an entry's keys, as in the site's posts.json. */
const ENTRY_ORDER = ['slug', 'title', 'category', 'label', 'excerpt', 'description', 'metaTitle', 'keywords', 'tags', 'cover', 'coverCaption', 'palette', 'iucn', 'scientific', 'published', 'updated', 'minutes', 'faq', 'related', 'faqOk'];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const utf8Bytes = (s) => new TextEncoder().encode(s).length;
const invalid = (fields) => json({ error: 'invalid', errors: Object.values(fields).map((e) => safeText(e)), fields }, 422);
const isUnique = (e) => /UNIQUE constraint failed/i.test(String(e?.message ?? e));
const slugUsed = () => invalid({ slug: 'That slug is already used.' });
const isPrivileged = (user) => PRIVILEGED.includes(user.role);
const canSee = (user, row) => isPrivileged(user) || row.author_id === user.id;

// ---------- reading the site ----------

let indexCache = null; // { origin, at, titles }
const catCache = new Map(); // "<owner>/<repo>" -> { at, list }
export function resetWildlifeCache() {
  indexCache = null;
  catCache.clear();
}

/** The label's slug as the site's build makes it (src/lib/data.mjs there: labelSlug). */
export const labelSlugOf = (name) => String(name).toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
const labelsOf = (categories, cat) => {
  const c = categories.find((x) => x && x.slug === cat);
  return c && Array.isArray(c.labels) ? c.labels.filter((l) => l && typeof l.name === 'string') : [];
};
/** The label of a category an article names. The site matches by the slug made from the name, so "IUCN Redlist" is the label
 * "IUCN Red List" (11 live articles are written that way): the same rule here, or articles the site shows would be refused. */
const findLabel = (categories, cat, name) => labelsOf(categories, cat).find((x) => x.name === name || x.slug === labelSlugOf(name)) ?? null;
function labelSlug(categories, cat, name) {
  if (!name) return null;
  return findLabel(categories, cat, name)?.slug ?? labelSlugOf(name);
}
const pathOf = (categories, facts, slug) => {
  const l = labelSlug(categories, facts.category, facts.label);
  return l ? `/${facts.category}/${l}/${slug}/` : `/${facts.category}/${slug}/`;
};

function asCategories(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    v = null;
  }
  if (!Array.isArray(v)) throw new Error('content/categories.json could not be read.');
  return v
    .filter((c) => c && typeof c.slug === 'string' && typeof c.name === 'string')
    .map((c) => ({ slug: c.slug, name: c.name, labels: (Array.isArray(c.labels) ? c.labels : []).filter((l) => l && typeof l.name === 'string' && typeof l.slug === 'string').map((l) => ({ name: l.name, slug: l.slug })) }));
}

/** The categories with their labels (5 minutes in memory per repository). */
async function categories(env) {
  const key = `${env.GH_OWNER}/${env.GH_REPO}`;
  const hit = catCache.get(key);
  if (hit && nowMs() - hit.at < CACHE_MS) return hit.list;
  const f = await gh(env).file('content/categories.json');
  if (!f || typeof f.text !== 'string') throw new Error('content/categories.json is missing.');
  const list = asCategories(f.text);
  catCache.set(key, { at: nowMs(), list });
  return list;
}

/** slug -> { t: title, u: path, c: category slug, l: label slug or null } from the deployed search index (5 minutes in memory;
 * an empty map when it cannot be read, and that is not kept). */
export const wildlifeTitles = (env) => liveTitles(env);
async function liveTitles(env) {
  if (indexCache && indexCache.origin === env.SITE_ORIGIN && nowMs() - indexCache.at < CACHE_MS) return indexCache.titles;
  const titles = new Map();
  try {
    const res = await ghFetch(env, `${env.SITE_ORIGIN}/search-index.json`, { headers: { 'User-Agent': 'mayobe-cms' } });
    if (!res.ok) return titles;
    const list = await res.json();
    if (!Array.isArray(list)) return titles;
    for (const row of list) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[3] !== 'string') continue;
      const seg = row[3].split('/').filter(Boolean);
      if (seg.length < 2 || seg.length > 3 || !seg.every((s) => SLUG_RE.test(s))) continue;
      titles.set(seg[seg.length - 1], { t: row[0], u: `/${seg.join('/')}/`, c: seg[0], l: seg.length === 3 ? seg[1] : null });
    }
  } catch {
    return new Map();
  }
  indexCache = { origin: env.SITE_ORIGIN, at: nowMs(), titles };
  return titles;
}

/** slug -> the blob id of its body, for every article file in the repository. */
export async function bodyFiles(env) {
  const entries = (await gh(env).tree('content/posts')) ?? [];
  const out = new Map();
  for (const e of entries) if (e.type === 'blob' && e.name.endsWith('.html') && SLUG_RE.test(e.name.slice(0, -5))) out.set(e.name.slice(0, -5), e.oid);
  return out;
}

/** One article's entry cut out of the raw text of posts.json (a JSON list of objects whose first key is "slug"), or null.
 * The text is searched, never parsed whole: only the one entry is read as JSON. */
export function entryOf(raw, slug) {
  if (typeof raw !== 'string' || typeof slug !== 'string') return null;
  const open = `{"slug":${JSON.stringify(slug)},`;
  for (let from = 0; ; ) {
    const at = raw.indexOf(open, from);
    if (at < 0) return null;
    from = at + open.length;
    // an entry starts the list or follows another entry; the same text inside a string has its quotes escaped, so it is not found
    const before = raw[at - 1];
    if (before !== '[' && before !== ',') continue;
    let depth = 0;
    let inString = false;
    for (let i = at; i < raw.length; i++) {
      const ch = raw.charCodeAt(i);
      if (inString) {
        if (ch === 92) i++; // a backslash: the next character is part of the text
        else if (ch === 34) inString = false;
      } else if (ch === 34) inString = true;
      else if (ch === 123) depth++;
      else if (ch === 125 && --depth === 0) {
        try {
          const v = JSON.parse(raw.slice(at, i + 1));
          // an entry has a title; an object inside another entry that happens to start with the same slug is not one
          if (isPlainObject(v) && v.slug === slug && typeof v.title === 'string') return v;
        } catch { /* not this one */ }
        break;
      }
    }
  }
}

const Q_BLOBS = (n) => {
  const vars = Array.from({ length: n }, (_, i) => `, $e${i}: String!`).join('');
  const fields = Array.from({ length: n }, (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text } }`).join(' ');
  return `query Blobs($owner: String!, $name: String!${vars}) { repository(owner: $owner, name: $name) { ${fields} } }`;
};
/** Several small files of one commit (or the branch) in one request: [{ oid, text } | null, ...]. */
export async function blobs(env, ref, paths) {
  const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
  paths.forEach((p, i) => { vars[`e${i}`] = `${ref}:${p}`; });
  const d = await graphql(env, Q_BLOBS(paths.length), vars);
  return paths.map((_, i) => {
    const o = d?.repository?.[`f${i}`];
    return o?.oid && typeof o.text === 'string' ? { oid: o.oid, text: o.text } : null;
  });
}

const parseEntry = (text, slug) => {
  try {
    const v = JSON.parse(text);
    return isPlainObject(v) && v.slug === slug ? v : null;
  } catch {
    return null;
  }
};
/** A facts file that says the post was taken off the site ({slug, removed: true}): the site's build leaves the post out. */
const isRemoved = (entry) => entry?.removed === true;
/** posts.json names this slug (slugs are a-z, 0-9 and hyphens: nothing to escape). */
const namedIn = (raw, slug) => typeof raw === 'string' && new RegExp(`"slug"\\s*:\\s*"${slug}"`).test(raw);

/** The live article at `ref`: { body, oid, entry } (entry: the CMS's own file when there is one, else its entry of posts.json,
 * else null), or null when it has no body file. At most 2 requests. */
async function liveArticle(env, slug, ref = env.GH_BRANCH) {
  const [body, own] = await blobs(env, ref, [`content/posts/${slug}.html`, `content/cms/${slug}.json`]);
  if (!body) return null;
  let entry = own ? parseEntry(own.text, slug) : null;
  if (isRemoved(entry)) entry = null;
  if (!entry) entry = entryOf(await gh(env).raw('content/posts.json', ref), slug);
  return { body: body.text, oid: body.oid, entry };
}

/** The facts the app edits, out of an entry. */
function editable(entry) {
  const out = {};
  if (!isPlainObject(entry)) return out;
  for (const k of EDIT_KEYS) if (entry[k] !== undefined) out[k] = entry[k];
  return out;
}

// GitHub or the site could not be reached: 503 catalog_unavailable, never a stack or a token.
async function fromSite(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Response) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// ---------- checks ----------

function linkOk(v) {
  if (/\s/.test(v) || !v.startsWith('https://')) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname !== '' && !u.username && !u.password;
  } catch {
    return false;
  }
}
const oneLine = (s, max) => (/[\r\n]/.test(s) ? 'One line only.' : HIDDEN_RE.test(s) ? 'Has hidden characters.' : [...s].length > max ? `Use at most ${max} characters.` : null);

/** The facts from the app, field by field: {} when all is well, else { field: message }. A draft may leave anything out (publish
 * asks for what is required). THROWS 400 bad_data for a wrong shape or a key that is not the app's to set, 413 too_large.
 * complete: false (a save) lets a question wait for its answer: a draft is saved while it is being written. */
export function checkFacts(data, cats, { complete = true } = {}) {
  if (!isPlainObject(data)) throw error(400, 'bad_data');
  const fields = {};
  for (const [key, v] of Object.entries(data)) {
    if (!EDIT_KEYS.has(key)) throw error(400, 'bad_data');
    if (key in TEXT) {
      if (typeof v !== 'string') throw error(400, 'bad_data');
      const bad = oneLine(v, TEXT[key]);
      if (bad) fields[key] = bad;
      continue;
    }
    if (!Array.isArray(v)) throw error(400, 'bad_data');
    if (key === 'faq') {
      for (const item of v) {
        if (!isPlainObject(item) || typeof item.q !== 'string' || typeof item.a !== 'string' || Object.keys(item).length !== 2) throw error(400, 'bad_data');
        if (complete && (!item.q.trim() || !item.a.trim())) fields.faq = 'Every question needs a question and an answer.';
        else if (oneLine(item.q, 300) || oneLine(item.a, 2000)) fields.faq = 'A question has at most 300 characters and an answer 2000, each on one line.';
      }
      if (v.length > 30) fields.faq = 'Use at most 30 questions.';
      continue;
    }
    if (v.some((s) => typeof s !== 'string')) throw error(400, 'bad_data');
    if (key === 'tags') {
      if (v.length > 30) fields.tags = 'Use at most 30 tags.';
      else if (v.some((s) => !s.trim() || oneLine(s, 60))) fields.tags = 'A tag is one line of at most 60 characters.';
    } else if (key === 'palette') {
      if (v.length > 6 || v.some((s) => !/^#[0-9a-fA-F]{6}$/.test(s))) fields.palette = 'Use at most 6 colours, each written like #0c4a1a.';
    } else if (v.length > 12 || v.some((s) => s.length > SLUG_MAX || !SLUG_RE.test(s))) fields.related = 'Related posts are at most 12 slugs.';
  }
  if (utf8Bytes(JSON.stringify(data)) > FACTS_MAX) throw error(413, 'too_large');
  if (data.iucn !== undefined && !fields.iucn && !IUCN.includes(data.iucn)) fields.iucn = 'Choose a Red List status from the list.';
  if (data.cover && !fields.cover && !linkOk(data.cover)) fields.cover = 'The cover must be a web address starting with https://';
  if (data.category && !fields.category && !cats.some((c) => c.slug === data.category)) fields.category = 'Choose a category of this website.';
  if (data.label && !fields.label && !findLabel(cats, data.category ?? '', data.label)) fields.label = 'Choose a label of that category.';
  return fields;
}

/** The body with every line ending as \n. THROWS 400 bad_data when it is not text. */
function bodyText(body) {
  if (typeof body !== 'string') throw error(400, 'bad_data');
  return body.replace(/\r\n?/g, '\n');
}

/** Everything a save checks: THROWS a ready 422 with the fields, or returns the body to keep. */
async function checkDraft(env, data, body) {
  const text = bodyText(body);
  const fields = checkFacts(data, await fromSite(() => categories(env)), { complete: false });
  const reasons = checkHtml(text);
  if (reasons.length) fields.body = reasons.join(' ');
  if (Object.keys(fields).length) throw invalid(fields);
  return text;
}

function checkSlug(slug) {
  if (typeof slug !== 'string') throw error(400, 'bad_data');
  if (slug !== '' && (slug.length > SLUG_MAX || !SLUG_RE.test(slug))) throw invalid({ slug: 'Slug must be lowercase letters, numbers and hyphens.' });
}

/** THROWS 422 when the slug is a live article's (other than ownLive) or another open or publishing draft's of this website. */
async function checkSlugFree(env, slug, { draftId = null, ownLive = null } = {}) {
  if (!slug) return;
  const other = await env.DB.prepare("SELECT 1 FROM site_drafts WHERE site = ?1 AND status IN ('draft', 'publishing') AND slug = ?2 AND (?3 IS NULL OR id != ?3) LIMIT 1")
    .bind(env.SITE_ID, slug, draftId).first();
  if (other) throw slugUsed();
  if (slug === ownLive) return;
  if ((await fromSite(() => bodyFiles(env))).has(slug)) throw slugUsed();
}

// ---------- drafts ----------

// The draft row of THIS website, or THROWS 404 not_found when there is none or the caller may not see it.
async function visibleDraft(env, user, id) {
  const row = await env.DB.prepare('SELECT * FROM site_drafts WHERE id = ? AND site = ?').bind(id, env.SITE_ID).first();
  if (!row || !canSee(user, row)) throw error(404, 'not_found');
  return row;
}

const draftOut = (row) => ({
  id: row.id,
  slug: row.slug,
  data: JSON.parse(row.data_json),
  body: row.body,
  rev: row.rev,
  baseBlob: row.base_blob ?? null,
  liveSlug: row.live_slug ?? null,
  authorId: row.author_id,
  updatedAt: row.updated_at,
  media: [], // pictures of this kind of website are files of the site itself (/media/inline/), not uploads to a draft
  clientKey: row.client_key ?? null,
});

const OPEN_FOR_LIVE = "SELECT * FROM site_drafts WHERE site = ? AND live_slug = ? AND status = 'draft'";
const BY_CLIENT_KEY = 'SELECT * FROM site_drafts WHERE site = ? AND author_id = ? AND client_key = ?';
const draftExists = (user, row) => json(canSee(user, row) ? { error: 'draft_exists', draftId: row.id } : { error: 'draft_exists' }, 409);

// GET site -> { headOid, kind, categories, iucn, authors, tags, assetNames } (the last three are the first website's; empty here).
async function siteRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const [headOid, cats] = await fromSite(() => Promise.all([gh(env).headOid(), categories(env)]));
  return json({ headOid, kind: 'wildlife', categories: cats, iucn: IUCN, authors: [], tags: [], assetNames: [] });
}

const nameOf = (row) => {
  try {
    const p = JSON.parse(row.profile_json || '{}');
    if (typeof p.name === 'string' && p.name) return p.name;
  } catch { /* the invite name */ }
  return row.user_name ?? null;
};

// GET posts -> the same rows as the first website's list. Live articles are the body files of the repository, named by the
// deployed search index (a new article shows under its slug until the site is rebuilt). At most 3 requests; posts.json is not read.
async function postsRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const [files, titles, cats] = await fromSite(() => Promise.all([bodyFiles(env), liveTitles(env), categories(env)]));
  const own = isPrivileged(user) ? '' : ' AND d.author_id = ?2';
  let stmt = env.DB.prepare(`SELECT d.id, d.slug, d.live_slug, d.data_json, d.updated_at, d.rev, u.name AS user_name, u.profile_json
    FROM site_drafts d LEFT JOIN users u ON u.id = d.author_id WHERE d.site = ?1 AND d.status = 'draft'${own} ORDER BY d.updated_at DESC`);
  stmt = own ? stmt.bind(env.SITE_ID, user.id) : stmt.bind(env.SITE_ID);
  const { results: drafts } = await stmt.all();

  const out = [];
  const draftOfLive = new Map();
  for (const d of drafts) {
    if (d.live_slug && files.has(d.live_slug)) {
      draftOfLive.set(d.live_slug, d);
      continue;
    }
    const data = JSON.parse(d.data_json);
    const str = (k) => (typeof data[k] === 'string' && data[k] ? safeText(data[k]) : null);
    out.push({
      slug: d.slug,
      title: str('title') ?? '',
      url: null,
      status: 'draft',
      category: str('category'),
      label: labelSlug(cats, data.category, data.label),
      date: null,
      author: nameOf(d) === null ? null : safeText(nameOf(d)),
      draftId: d.id,
      updatedAt: d.updated_at,
      rev: d.rev,
      readOnly: false,
    });
  }
  for (const [slug, oid] of files) {
    const t = titles.get(slug);
    const draft = draftOfLive.get(slug);
    const entry = {
      slug,
      title: t ? safeText(t.t) : slug,
      url: t ? `${env.SITE_ORIGIN}${t.u}` : null,
      status: draft ? 'live+draft' : 'live',
      category: t?.c ?? null,
      label: t?.l ?? null,
      date: null,
      author: null,
      readOnly: false,
      blob: oid,
    };
    if (draft) Object.assign(entry, { draftId: draft.id, updatedAt: draft.updated_at, rev: draft.rev });
    out.push(entry);
  }
  return json(out);
}

// GET posts/:slug -> { live: { data, body, oid } | null, draft: Draft | null, readOnly: false }; 404 when neither exists for the caller.
async function postRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const slug = m[1];
  if (slug.length > SLUG_MAX || !SLUG_RE.test(slug)) return error(404, 'not_found');
  const live = await fromSite(() => liveArticle(env, slug));
  const own = !isPrivileged(user);
  const match = live ? 'live_slug = ?2' : '(live_slug = ?2 OR (live_slug IS NULL AND slug = ?2))';
  let stmt = env.DB.prepare(`SELECT * FROM site_drafts WHERE site = ?1 AND status = 'draft' AND ${match}${own ? ' AND author_id = ?3' : ''}
    ORDER BY live_slug IS NULL, updated_at DESC LIMIT 1`);
  stmt = own ? stmt.bind(env.SITE_ID, slug, user.id) : stmt.bind(env.SITE_ID, slug);
  const row = await stmt.first();
  if (!live && !row) return error(404, 'not_found');
  return json({
    live: live ? { data: editable(live.entry), body: live.body, oid: live.oid } : null,
    draft: row ? draftOut(row) : null,
    readOnly: false,
  });
}

// POST drafts { fromLive: slug } or { slug?, data?, body?, clientKey? } -> 201 Draft (200: the draft that clientKey already made).
async function createDraftRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'draft');
  const input = await readJson(request, JSON_LIMIT);
  const site = env.SITE_ID;
  const id = randomToken(16);
  const now = Date.now();
  let slug;
  let dataJson;
  let body;
  let baseBlob = null;
  let liveSlug = null;
  let clientKey = null;

  if (input.fromLive !== undefined) {
    slug = input.fromLive;
    if (typeof slug !== 'string' || slug.length > SLUG_MAX || !SLUG_RE.test(slug)) return error(404, 'not_found');
    const existing = await env.DB.prepare(OPEN_FOR_LIVE).bind(site, slug).first();
    if (existing) return draftExists(user, existing);
    const live = await fromSite(() => liveArticle(env, slug));
    if (!live) return error(404, 'not_found');
    dataJson = JSON.stringify(editable(live.entry));
    body = live.body;
    baseBlob = live.oid;
    liveSlug = slug;
  } else {
    if (input.clientKey !== undefined) {
      if (typeof input.clientKey !== 'string' || !CLIENT_KEY_RE.test(input.clientKey)) throw invalid({ clientKey: 'Request key is not valid.' });
      clientKey = input.clientKey;
      const seen = await env.DB.prepare(BY_CLIENT_KEY).bind(site, user.id, clientKey).first();
      if (seen) return json(draftOut(seen));
    }
    slug = input.slug ?? '';
    const data = input.data ?? {};
    checkSlug(slug);
    body = await checkDraft(env, data, input.body ?? '');
    await checkSlugFree(env, slug);
    dataJson = JSON.stringify(data);
  }

  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO site_drafts (id, site, slug, author_id, data_json, body, base_blob, live_slug, status, rev, updated_at, client_key)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'draft', 1, ?9, ?10
        WHERE (SELECT COUNT(*) FROM site_drafts WHERE site = ?2 AND author_id = ?4 AND status = 'draft') < ?11`)
        .bind(id, site, slug, user.id, dataJson, body, baseBlob, liveSlug, now, clientKey, DRAFTS_MAX),
      env.DB.prepare('INSERT INTO site_draft_versions (draft_id, n, data_json, body, saved_at, saved_by) SELECT id, 1, data_json, body, updated_at, ?1 FROM site_drafts WHERE id = ?2')
        .bind(user.id, id),
    ]);
  } catch (e) {
    if (!isUnique(e)) throw e;
    if (clientKey) {
      const seen = await env.DB.prepare(BY_CLIENT_KEY).bind(site, user.id, clientKey).first();
      if (seen) return json(draftOut(seen)); // the same request arrived twice at once
    }
    if (!liveSlug) throw slugUsed(); // another open draft took the slug a moment ago
    const existing = await env.DB.prepare(OPEN_FOR_LIVE).bind(site, liveSlug).first();
    return existing ? draftExists(user, existing) : error(409, 'draft_exists');
  }
  const row = await env.DB.prepare('SELECT * FROM site_drafts WHERE id = ? AND site = ?').bind(id, site).first();
  if (!row) return error(429, 'too_many_drafts');
  await audit(env, user.id, 'draft.create', `${site}:draft:${id}`, { slug, fromLive: liveSlug });
  return json(draftOut(row), 201);
}

async function getDraftRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  return json(draftOut(await visibleDraft(env, user, m[1])));
}

// One save, atomic: from expectedRev to expectedRev + 1 only if nobody saved in between; the version is written and versions older
// than the last 50 are dropped. Returns the new rev, or null when the rev moved or the draft is no longer open.
async function commitSave(env, id, expectedRev, dataJson, body, slug, userId) {
  const now = Date.now();
  const out = await env.DB.batch([
    env.DB.prepare("UPDATE site_drafts SET data_json = ?1, body = ?2, slug = COALESCE(?3, slug), rev = rev + 1, updated_at = ?4 WHERE id = ?5 AND site = ?6 AND rev = ?7 AND status = 'draft' RETURNING rev")
      .bind(dataJson, body, slug ?? null, now, id, env.SITE_ID, expectedRev),
    env.DB.prepare('INSERT OR IGNORE INTO site_draft_versions (draft_id, n, data_json, body, saved_at, saved_by) SELECT id, rev, data_json, body, updated_at, ?1 FROM site_drafts WHERE id = ?2 AND rev = ?3')
      .bind(userId, id, expectedRev + 1),
    env.DB.prepare('DELETE FROM site_draft_versions WHERE draft_id = ?1 AND n <= (SELECT rev FROM site_drafts WHERE id = ?1) - ?2').bind(id, KEEP_VERSIONS),
  ]).catch((e) => {
    if (isUnique(e)) throw slugUsed();
    throw e;
  });
  return out[0]?.results?.length === 1 ? out[0].results[0].rev : null;
}

async function saveRefused(env, id) {
  const now = await env.DB.prepare('SELECT rev, status FROM site_drafts WHERE id = ? AND site = ?').bind(id, env.SITE_ID).first();
  if (!now) return error(404, 'not_found');
  if (now.status !== 'draft') return error(409, 'not_open');
  return json({ error: 'newer_version', rev: now.rev }, 409);
}

// PUT drafts/:id { data, body, rev, slug? } -> { rev }; 409 newer_version / not_open; 422 with the fields that are not right.
async function saveDraftRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const input = await readJson(request, JSON_LIMIT);
  if (!Number.isSafeInteger(input.rev) || input.rev < 1) return error(400, 'bad_data');
  if (row.status !== 'draft') return error(409, 'not_open');
  if (input.slug !== undefined) {
    checkSlug(input.slug);
    // the address of a published article is part of its links everywhere: it is not changed from the editor
    if (row.live_slug && input.slug !== row.live_slug) throw invalid({ slug: 'The slug of a published article cannot be changed.' });
  }
  const body = await checkDraft(env, input.data, input.body);
  if (input.slug !== undefined && input.slug !== row.slug) await checkSlugFree(env, input.slug, { draftId: row.id, ownLive: row.live_slug });
  const rev = await commitSave(env, row.id, input.rev, JSON.stringify(input.data), body, input.slug, user.id);
  if (rev === null) return saveRefused(env, row.id);
  return json({ rev });
}

// GET drafts/:id/versions -> [{ n, savedAt, savedBy, title }], newest first.
async function versionsRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const { results } = await env.DB.prepare('SELECT n, data_json, saved_at, saved_by FROM site_draft_versions WHERE draft_id = ? ORDER BY n DESC').bind(row.id).all();
  return json(results.map((v) => {
    const data = JSON.parse(v.data_json);
    return { n: v.n, savedAt: v.saved_at, savedBy: v.saved_by, title: typeof data.title === 'string' ? data.title : '' };
  }));
}

// POST drafts/:id/restore/:n -> { rev }: version n becomes the draft again as a new save.
async function restoreRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const n = Number(m[2]);
  const v = await env.DB.prepare('SELECT data_json, body FROM site_draft_versions WHERE draft_id = ? AND n = ?').bind(row.id, n).first();
  if (!v) return error(404, 'not_found');
  const rev = await commitSave(env, row.id, row.rev, v.data_json, v.body, null, user.id);
  if (rev === null) return saveRefused(env, row.id);
  await audit(env, user.id, 'draft.restore', `${env.SITE_ID}:draft:${row.id}`, { n, rev });
  return json({ rev });
}

// ---------- publish ----------

/** Reading time as the site's build counts it: about 230 words a minute, tables, figures and the sources list left out. */
function minutesOf(body) {
  const text = body.split(/<h2[^>]*>[^<]*(?:Sources|References)\b/i)[0].replace(/<(table|figure)[\s\S]*?<\/\1>/g, ' ');
  const words = text.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}

/** The entry a publish writes: the edited facts over what the article had (its first date and anything the CMS does not edit stay). */
function entryFor(slug, facts, base, body, nowIso) {
  const made = {
    slug,
    title: facts.title,
    category: facts.category,
    label: facts.label ?? '',
    excerpt: facts.excerpt,
    description: facts.description,
    metaTitle: facts.metaTitle || facts.title,
    keywords: facts.keywords ?? '',
    tags: facts.tags ?? [],
    cover: facts.cover,
    coverCaption: facts.coverCaption,
    palette: facts.palette ?? [],
    iucn: facts.iucn ?? '',
    scientific: facts.scientific ?? '',
    published: typeof base?.published === 'string' ? base.published : nowIso,
    updated: nowIso,
    minutes: minutesOf(body),
    faq: facts.faq ?? [],
    related: facts.related ?? [],
    faqOk: typeof base?.faqOk === 'boolean' ? base.faqOk : true,
  };
  for (const k of ['coverAlt', 'coverShows']) if (facts[k]) made[k] = facts[k];
  const out = {};
  for (const k of ENTRY_ORDER) out[k] = made[k];
  for (const [k, v] of Object.entries(made)) if (!(k in out)) out[k] = v;
  // what the article had and the CMS does not edit stays as it was
  for (const [k, v] of Object.entries(base ?? {})) if (!(k in out) && !EDIT_KEYS.has(k)) out[k] = v;
  return out;
}

const REQUIRED = { title: 'Title is required.', category: 'Category is required.', excerpt: 'Excerpt is required.', description: 'Description is required.', cover: 'Cover is required.', coverCaption: 'The cover needs its credit and licence.' };

// One publish try against the current head. Returns { commit, url, slug } or THROWS a ready Response or HeadMoved.
async function publishOnce(env, user, row, ack, asNew) {
  const site = env.SITE_ID;
  const api = gh(env);
  const slug = row.slug;
  const facts = JSON.parse(row.data_json);
  if (!slug || slug.length > SLUG_MAX || !SLUG_RE.test(slug)) throw invalid({ slug: 'Slug is required.' });

  const headOid = await fromGit(() => api.headOid());
  const [bodyNow, ownFile, catFile] = await fromGit(() => blobs(env, headOid, [`content/posts/${slug}.html`, `content/cms/${slug}.json`, 'content/categories.json']));
  if (!catFile) throw error(503, 'catalog_unavailable');
  const cats = asCategories(catFile.text);
  let base = null; // the article's entry as the site has it now
  const baseEntry = async () => {
    const own = ownFile ? parseEntry(ownFile.text, slug) : null;
    if (own && !isRemoved(own)) return own;
    const raw = await fromGit(() => api.raw('content/posts.json', headOid));
    const found = entryOf(raw, slug);
    // a post that was taken off and is not in the site's own list: its first date and FAQ flag are in the facts file
    if (!found && own && isRemoved(own) && typeof own.published === 'string') return { published: own.published, ...(typeof own.faqOk === 'boolean' ? { faqOk: own.faqOk } : {}) };
    // the file names this post but its entry could not be cut out (the file is written another way now): refuse, or the
    // post's first date and flags would be lost without a word
    if (!found && typeof raw === 'string' && new RegExp(`"slug"\\s*:\\s*${JSON.stringify(slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(raw)) throw error(503, 'catalog_unavailable');
    return found;
  };

  // 1. the live article is still the one the draft started from (or the one the person accepted)
  const liveOid = bodyNow?.oid ?? null;
  if (row.live_slug && asNew && liveOid === null) {
    await env.DB.prepare('UPDATE site_drafts SET live_slug = NULL, base_blob = NULL WHERE id = ? AND site = ?').bind(row.id, site).run();
    row.live_slug = null;
    row.base_blob = null;
  }
  if (row.live_slug) {
    if (ack && liveOid === ack && row.base_blob !== ack) {
      await env.DB.prepare('UPDATE site_drafts SET base_blob = ? WHERE id = ? AND site = ?').bind(ack, row.id, site).run();
      row.base_blob = ack;
    }
    if (liveOid) base = await baseEntry();
    if (liveOid !== row.base_blob) {
      throw json({ error: 'live_changed', live: bodyNow ? { data: editable(base), body: bodyNow.text, oid: bodyNow.oid } : null, draft: { data: facts, body: row.body } }, 409);
    }
  } else if (bodyNow || (ownFile && !isRemoved(parseEntry(ownFile.text, slug)))) throw slugUsed(); // a new article: its slug is free on the site as it is now
  // a post that was taken off the site and comes back keeps what the site's list has for it (its first date among them)
  else if (ownFile) base = await baseEntry();

  // 2. the facts and the body, as every save checked them, and what a published article must have
  const fields = checkFacts(facts, cats);
  for (const [k, msg] of Object.entries(REQUIRED)) if (!fields[k] && !(typeof facts[k] === 'string' && facts[k].trim())) fields[k] = msg;
  if (!fields.label && !facts.label && labelsOf(cats, facts.category).length) fields.label = 'Label is required.';
  const reasons = checkHtml(row.body);
  if (reasons.length) fields.body = reasons.join(' ');
  else if (!row.body.trim()) fields.body = 'The post has no text yet.';
  if (Object.keys(fields).length) throw invalid(fields);

  // 3. one commit: the body and this article's own facts file (posts.json is never written)
  const entry = entryFor(slug, facts, base, row.body, new Date().toISOString());
  const additions = [
    textAddition(`content/posts/${slug}.html`, `${row.body.replace(/\n+$/, '')}\n`),
    textAddition(`content/cms/${slug}.json`, `${JSON.stringify(entry, null, 2)}\n`),
  ];
  const msg = message(row.live_slug ? 'Update' : 'Publish', facts.title, user, '');
  const commit = await fromGit(() => api.commit({ ...msg, additions, deletions: [], expectedHeadOid: headOid }));
  return { commit, slug, url: `${env.SITE_ORIGIN}${pathOf(cats, facts, slug)}` };
}

// { commit, url, slug, recovered } when the head already holds this draft as published (its text, and its facts in the post's own
// file), else null. Only asked for a draft whose earlier publish was cut off after its commit.
async function alreadyCommitted(env, row) {
  const slug = row.slug;
  if (!slug || !SLUG_RE.test(slug)) return null;
  const headOid = await fromGit(() => gh(env).headOid());
  const [bodyNow, ownFile, catFile] = await fromGit(() => blobs(env, headOid, [`content/posts/${slug}.html`, `content/cms/${slug}.json`, 'content/categories.json']));
  const entry = ownFile ? parseEntry(ownFile.text, slug) : null;
  if (!bodyNow || !entry || !catFile || bodyNow.text !== `${row.body.replace(/\n+$/, '')}\n`) return null;
  const facts = JSON.parse(row.data_json);
  const want = entryFor(slug, facts, entry, row.body, entry.updated);
  if (JSON.stringify(want) !== JSON.stringify(entry)) return null;
  return { commit: headOid, slug, url: `${env.SITE_ORIGIN}${pathOf(asCategories(catFile.text), facts, slug)}`, recovered: true };
}

// POST drafts/:id/publish { rev, baseBlob?, asNew? } -> { commit, url }. Owner and admin. 409 draft_changed / already_published /
// busy / not_open / live_changed / try_again, 422 invalid with the fields.
async function publishRoute(request, m, env) {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  await limit(env, user, 'publish');
  const input = await readJson(request, 64 * 1024);
  if (!Number.isSafeInteger(input.rev) || input.rev < 1) throw error(400, 'bad_data');
  if (input.baseBlob != null && (typeof input.baseBlob !== 'string' || !OID_RE.test(input.baseBlob))) throw error(400, 'bad_data');
  if (input.asNew != null && input.asNew !== true) throw error(400, 'bad_data');
  const id = m[1];
  const site = env.SITE_ID;
  const now = Date.now();
  const before = await env.DB.prepare('SELECT status, updated_at FROM site_drafts WHERE id = ? AND site = ?').bind(id, site).first();
  if (!before) return error(404, 'not_found');
  // the claim checks the rev itself: a save between the reviewer's read and this statement cannot slip through
  const claim = await env.DB.prepare(`UPDATE site_drafts SET status = 'publishing', updated_at = ?1
    WHERE id = ?2 AND site = ?3 AND rev = ?4 AND (status = 'draft' OR (status = 'publishing' AND updated_at < ?5))`).bind(now, id, site, input.rev, now - STALE_CLAIM_MS).run();
  if (!claim.meta?.changes) {
    const row = await env.DB.prepare('SELECT status, rev FROM site_drafts WHERE id = ? AND site = ?').bind(id, site).first();
    if (row?.status === 'published') return error(409, 'already_published');
    if (row?.status === 'publishing') return error(409, 'busy');
    if (row?.status === 'draft' && row.rev !== input.rev) return json({ error: 'draft_changed', rev: row.rev }, 409);
    return error(409, 'not_open');
  }
  const row = await env.DB.prepare('SELECT * FROM site_drafts WHERE id = ? AND site = ?').bind(id, site).first();
  let done = null;
  try {
    // a stale claim taken over: when the site already holds exactly what that publish was writing, the commit went through and
    // only the bookkeeping was lost; the draft is marked published and no second commit is made
    if (before.status === 'publishing') done = await alreadyCommitted(env, row);
    if (!done) done = await withRetry(() => publishOnce(env, user, row, input.baseBlob ?? undefined, input.asNew === true));
  } finally {
    if (!done) {
      await env.DB.prepare("UPDATE site_drafts SET status = 'draft', updated_at = ? WHERE id = ? AND site = ? AND status = 'publishing'").bind(before.updated_at, id, site).run();
    }
  }
  await env.DB.prepare("UPDATE site_drafts SET status = 'published', commit_oid = ?, updated_at = ? WHERE id = ? AND site = ?").bind(done.commit, Date.now(), id, site).run();
  await audit(env, user.id, 'post.published', `${site}:post:${done.slug}`, { commit: done.commit, slug: done.slug, site, ...(done.recovered ? { recovered: true } : {}) });
  return json({ commit: done.commit, url: done.url });
}

// ---------- taking a post off the site ----------
// The site's build reads content/posts.json (never written here) and lays content/cms/<slug>.json over it. A post that is in
// posts.json is taken off with a facts file that says so ({slug, removed: true}); a post the CMS made loses its facts file.
// The text file goes in the same commit. Unpublish keeps the text as a draft first; delete does not.

async function removeOnce(env, user, slug, keep) {
  const site = env.SITE_ID;
  const api = gh(env);
  const headOid = await fromGit(() => api.headOid());
  const [bodyNow, ownFile] = await fromGit(() => blobs(env, headOid, [`content/posts/${slug}.html`, `content/cms/${slug}.json`]));
  if (!bodyNow) throw error(404, 'not_found');
  const raw = await fromGit(() => api.raw('content/posts.json', headOid));
  if (typeof raw !== 'string') throw error(503, 'catalog_unavailable');
  const listed = entryOf(raw, slug);
  const named = Boolean(listed) || namedIn(raw, slug);
  const own = ownFile ? parseEntry(ownFile.text, slug) : null;
  const entry = (own && !isRemoved(own) ? own : null) ?? listed;
  const title = typeof entry?.title === 'string' && entry.title ? entry.title : slug;

  // Unpublish keeps the text here: as a new draft, or in the draft that is already open on the post when that one still
  // holds the site's text. An open draft with other text would be the only copy left, and not of what the site shows:
  // refused, so nothing is lost without a word (publish or discard that draft first, or delete the post).
  let madeId = null;
  if (keep) {
    const open = await env.DB.prepare(OPEN_FOR_LIVE).bind(site, slug).first();
    if (open && open.body !== bodyNow.text) throw error(409, 'draft_differs');
    if (!open) {
      madeId = randomToken(16);
      try {
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO site_drafts (id, site, slug, author_id, data_json, body, base_blob, live_slug, status, rev, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?)`)
            .bind(madeId, site, slug, user.id, JSON.stringify(editable(entry)), bodyNow.text, bodyNow.oid, slug, Date.now()),
          env.DB.prepare('INSERT INTO site_draft_versions (draft_id, n, data_json, body, saved_at, saved_by) SELECT id, 1, data_json, body, updated_at, ?1 FROM site_drafts WHERE id = ?2').bind(user.id, madeId),
        ]);
      } catch (e) {
        if (!isUnique(e)) throw e;
        throw error(409, 'try_again'); // someone opened the post at this very moment: asked again, their draft is looked at
      }
    }
  }

  // The post leaves the site in one commit: its text file goes, and a facts file says it was taken off. An unpublished post
  // keeps its first date and its FAQ flag in that file, so publishing the draft later brings it back as the same post. A
  // deleted post that the site's own list does not name leaves no file at all.
  const mark = { slug, removed: true, title, removedAt: new Date().toISOString() };
  if (keep && typeof entry?.published === 'string') mark.published = entry.published;
  if (keep && typeof entry?.faqOk === 'boolean') mark.faqOk = entry.faqOk;
  const deletions = [`content/posts/${slug}.html`];
  const additions = [];
  if (named || keep) additions.push(textAddition(`content/cms/${slug}.json`, `${JSON.stringify(mark, null, 2)}\n`));
  else if (ownFile) deletions.push(`content/cms/${slug}.json`);
  try {
    const commit = await fromGit(() => api.commit({ ...message(keep ? 'Unpublish' : 'Delete', title, user, ''), additions, deletions, expectedHeadOid: headOid }));
    return { commit, title };
  } catch (e) {
    // the post is still on the site: the draft made a moment ago is taken back, so nothing stands in anyone's way
    if (madeId) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM site_draft_versions WHERE draft_id = ?').bind(madeId),
        env.DB.prepare('DELETE FROM site_drafts WHERE id = ? AND site = ?').bind(madeId, site),
      ]);
    }
    throw e;
  }
}

const removeRoute = (keep) => async (request, m, env) => {
  const { user } = await requireSession(env, request, { roles: PRIVILEGED });
  await limit(env, user, 'publish');
  const slug = m[1];
  if (slug.length > SLUG_MAX || !SLUG_RE.test(slug)) return error(404, 'not_found');
  const site = env.SITE_ID;
  const done = await withRetry(() => removeOnce(env, user, slug, keep));
  // the drafts that were on this post are plain drafts now (publishing one makes the post again)
  await env.DB.prepare("UPDATE site_drafts SET live_slug = NULL, base_blob = NULL WHERE site = ? AND live_slug = ? AND status = 'draft'").bind(site, slug).run();
  resetWildlifeCache();
  await audit(env, user.id, keep ? 'post.unpublished' : 'post.deleted', `${site}:post:${slug}`, { commit: done.commit, slug, site });
  return json({ commit: done.commit });
};

/** The routes of this kind of website, with the first website's addresses (src/sites.js sends /v1/sites/<site>/<rest> here as /v1/<rest>). */
export const WILDLIFE_ROUTES = [
  ['GET', /^\/v1\/site$/, siteRoute],
  ['GET', /^\/v1\/posts$/, postsRoute],
  ['GET', /^\/v1\/posts\/([^/]{1,200})$/, postRoute],
  ['POST', /^\/v1\/drafts$/, createDraftRoute],
  ['GET', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})$/, getDraftRoute],
  ['PUT', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})$/, saveDraftRoute],
  ['GET', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/versions$/, versionsRoute],
  ['POST', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/restore\/([0-9]{1,9})$/, restoreRoute],
  ['POST', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/publish$/, publishRoute],
  ['POST', /^\/v1\/posts\/([^/]{1,200})\/unpublish$/, removeRoute(true)],
  ['DELETE', /^\/v1\/posts\/([^/]{1,200})$/, removeRoute(false)],
  ['GET', /^\/v1\/audience$/, audienceRoute],
  ['GET', /^\/v1\/status\/([^/]{1,100})$/, statusRoute],
];
