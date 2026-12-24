// Posts list, drafts with optimistic saves and versions, and draft pictures.
//
// Who sees what: owner and admin see and edit every draft; a publisher sees the live posts and only their own drafts.
// Another publisher's draft answers 404, exactly like a draft that does not exist (no existence leak).
// An open draft has status 'draft'. A live post has at most one open draft (also a unique index, migration 0006).
// Saves are optimistic: PUT carries the rev it started from; a newer save in between answers 409 newer_version.
// Every save writes a version (n = the new rev); the last 50 are kept.
// Draft pictures live in R2 at drafts/<draftId>/<name> until publish copies them to assets/posts/<name> (Task 10).
import { json, error, readJson, readBytes, noContent, safeText } from './http.js';
import { isWindowsReserved, pathReserved } from './reserved.js';
import { requireSession } from './session.js';
import { randomToken } from './crypto.js';
import { audit } from './audit.js';
import { catalog, postIndex, liveAliases } from './catalog.js';
import { gh, ghFetch } from './github.js';
import { webpStrict } from './webp.js';
import { VIDEO_NAME_RE, MEDIA_KINDS, checkMedia } from './media-spec.js';
import { limit } from './limits.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import { POST_KEY_ORDER } from '../../scripts/lib/frontmatter-write.mjs';
import { SLUG_RE } from '../../scripts/lib/validate.mjs';

const DRAFT_JSON_LIMIT = 1024 * 1024; // the request; body and data have their own, smaller caps below
const BODY_MAX = 200 * 1024; // UTF-8 bytes of the Markdown body
const DATA_MAX = 16 * 1024; // UTF-8 bytes of the front matter as JSON
const SLUG_MAX = 100;
export const KEEP_VERSIONS = 50;
const PICTURE_MAX = 250 * 1024;
const PICTURE_MAX_PX = 1400; // longest side
export const DRAFTS_MAX = 200; // open drafts a person may hold
export const PICTURES_PER_DRAFT = 10;
export const BYTES_PER_DRAFT = 2 * 1024 * 1024; // 8 pictures at the 250 KB cap
export const BYTES_PER_PERSON = 10 * 1024 * 1024; // over all the person's open drafts
const HIDDEN_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u; // control, format (zero-width, bidi, BOM) and line-separator characters
const ALIASES_MAX = 10;
const FUTURE_DAYS = 366;
const LINK_MAX = 300;
const LINK_KEYS = new Set(['imageSource']);
const PICTURE_KEYS = new Set(['image', 'heroImage', 'emailImage']);
export const PICTURE_PATH_RE = /^assets\/(?:posts\/|img\/(?:[a-z0-9-]+\/)*)[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
// Addresses an alias must never take: the site's own folders and routes, and its fixed pages (more are added from
// content/categories.json at publish).
export const RESERVED_ALIASES = new Set([
  'post', 'posts', 'category', 'label', 'tag', 'tags', 'popular', 'search', 'author', 'authors', 'results', 'rss', 'feed', 'sitemap',
  'newsletter', 'manage', 'assets', 'js', 'css', 'data', 'vendor', 'pdf', 'view', 'past-papers', 'api', 'admin', 'cms', '404',
  'about', 'advertise', 'ai-use-terms', 'cache-policy', 'comment-policy', 'contact', 'cookie-policy', 'editorial-policy',
  'fact-checking-policy', 'privacy-policy', 'terms-of-service',
]);
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
const NAME_MAX = 80;
const KEYS = new Set(POST_KEY_ORDER);
const LIST_KEYS = new Set(['tags', 'aliases', 'section']);
const BOOL_KEYS = new Set(['featured', 'draft', 'sample']); // the build's parser reads these as true/false
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Results and past-papers posts (front matter app:). Used for the list only, where post files are not read;
// GET /v1/posts/:slug and draft creation read the real front matter.
export const APP_SLUG_RE = /^necta-[a-z]+-(?:results|past-papers)-\d{4}$/;

const enc = new TextEncoder();
const utf8Bytes = (s) => enc.encode(s).byteLength;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const wellFormed = (s) => (typeof s.isWellFormed === 'function' ? s.isWellFormed() : !/\p{Surrogate}/u.test(s));
const invalid = (fields) => json({ error: 'invalid', fields }, 422);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------- shared ----------

const isPrivileged = (user) => user.role === 'owner' || user.role === 'admin';
const canSee = (user, row) => isPrivileged(user) || row.author_id === user.id;

// The draft row, or THROWS 404 not_found when it does not exist or the caller may not see it.
async function visibleDraft(env, user, id) {
  const row = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(id).first();
  if (!row || !canSee(user, row)) throw error(404, 'not_found');
  return row;
}

async function draftOut(env, row) {
  const { results } = await env.DB.prepare('SELECT name, bytes FROM draft_media WHERE draft_id = ? ORDER BY name').bind(row.id).all();
  return {
    id: row.id,
    slug: row.slug,
    data: JSON.parse(row.data_json),
    body: row.body,
    rev: row.rev,
    baseBlob: row.base_blob ?? null,
    liveSlug: row.live_slug ?? null,
    authorId: row.author_id,
    updatedAt: row.updated_at,
    media: results.map((m) => ({ name: m.name, bytes: m.bytes })),
    // the new post's request key (null for a draft of a live post): the app clears its local copy kept under it
    clientKey: row.client_key ?? null,
  };
}

// GitHub or the site could not be reached: 503 catalog_unavailable (as profile.js), never a stack or a token.
async function fromSite(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Response) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// The notice an unpublish leaves in a post file (publish.js withDraftTrue). They are not fields of a post: checkData refuses them, so a
// post opened with them could never be saved again.
export const NOTICE_KEYS = ['unpublished', 'unpublishedNote', 'unpublishedAt'];
export const withoutNotice = (data) => Object.fromEntries(Object.entries(data).filter(([k]) => !NOTICE_KEYS.includes(k)));

async function liveFile(env, slug) {
  const f = await fromSite(() => gh(env).file(`content/posts/${slug}.md`));
  if (!f || typeof f.text !== 'string') return null;
  const { data, body } = parseFrontMatter(f.text);
  return { data: withoutNotice(data), body, oid: f.oid };
}

// Front matter from the app: a plain object whose keys are known post keys (never app:) and whose values are strings
// (one line), lists of non-empty strings for tags/aliases/section, and true/false for featured/draft/sample.
// THROWS a ready Response: 400 bad_data for a wrong shape or key, 413 too_large, 422 invalid with field messages.
export function checkData(data, { role = null } = {}) {
  if (!isPlainObject(data)) throw error(400, 'bad_data');
  const fields = {};
  for (const key of Object.keys(data)) {
    if (FORBIDDEN_KEYS.has(key) || !KEYS.has(key) || key === 'app') throw error(400, 'bad_data');
    const v = data[key];
    if (BOOL_KEYS.has(key)) {
      if (typeof v !== 'boolean') fields[key] = 'Must be true or false.';
      else if (key === 'featured' && v && role === 'publisher') fields[key] = 'Only an admin can feature a post.';
      continue;
    }
    const strings = LIST_KEYS.has(key) ? v : [v];
    if (!Array.isArray(strings)) throw error(400, 'bad_data');
    for (const s of strings) {
      if (typeof s !== 'string' || !wellFormed(s)) throw error(400, 'bad_data');
      if (/[\r\n]/.test(s)) fields[key] = 'One line only.';
      else if (HIDDEN_RE.test(s)) fields[key] = 'Has hidden characters.';
      else if (LIST_KEYS.has(key) && s.trim() === '') fields[key] = `${key[0].toUpperCase()}${key.slice(1)} cannot be empty.`;
    }
    if (fields[key]) continue;
    if (key === 'aliases') {
      if (v.length > ALIASES_MAX) fields[key] = `Use at most ${ALIASES_MAX} aliases.`;
      else if (v.some((a) => a.length > SLUG_MAX || !SLUG_RE.test(a) || RESERVED_ALIASES.has(a) || isWindowsReserved(a))) fields[key] = 'Alias is not valid.';
    } else if (key === 'date' || key === 'updated') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(v) && Date.parse(`${v}T00:00:00Z`) > Date.now() + FUTURE_DAYS * 86400000) fields[key] = 'Date is too far in the future.';
    } else if (LINK_KEYS.has(key) && v !== '') {
      if (!linkOk(v)) fields[key] = 'Link must be a web address starting with https://.';
    } else if (PICTURE_KEYS.has(key) && v !== '') {
      if (!PICTURE_PATH_RE.test(v) || pathReserved(v)) fields[key] = 'Picture must be a WebP file in assets/.';
    }
  }
  if (utf8Bytes(JSON.stringify(data)) > DATA_MAX) throw error(413, 'too_large');
  if (Object.keys(fields).length) throw invalid(fields);
}

// An https address with a host, no user name or password, no spaces, at most 300 characters.
function linkOk(v) {
  if (v.length > LINK_MAX || /\s/.test(v) || !v.startsWith('https://')) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname !== '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

// The body with every line ending as \n. THROWS 400 bad_data or 413 too_large.
function checkBody(body) {
  if (typeof body !== 'string' || !wellFormed(body)) throw error(400, 'bad_data');
  const text = body.replace(/\r\n?/g, '\n');
  if (utf8Bytes(text) > BODY_MAX) throw error(413, 'too_large');
  return text;
}

const isUnique = (e) => /UNIQUE constraint failed/i.test(String(e?.message ?? e));
const slugUsed = () => invalid({ slug: 'That slug is already used.' });

// THROWS 422 slug used when slug belongs to a live post other than ownLive, or to another open (or publishing) draft.
async function checkSlugFree(env, slug, { draftId = null, ownLive = null } = {}) {
  if (!slug) return;
  const other = await env.DB.prepare("SELECT 1 FROM drafts WHERE status IN ('draft', 'publishing') AND slug = ? AND (? IS NULL OR id != ?) LIMIT 1")
    .bind(slug, draftId, draftId).first();
  if (other) throw slugUsed();
  if (slug === ownLive) return;
  const c = await fromSite(() => catalog(env));
  if (c.postFiles.has(slug)) throw slugUsed();
}

function checkSlug(slug) {
  if (typeof slug !== 'string') throw error(400, 'bad_data');
  if (slug !== '' && (slug.length > SLUG_MAX || !SLUG_RE.test(slug))) {
    throw invalid({ slug: 'Slug must be lowercase letters, numbers and hyphens.' });
  }
  if (isWindowsReserved(slug)) throw invalid({ slug: 'That slug is not available.' }); // con, nul, com1...: breaks a Windows checkout
}

const OPEN_FOR_LIVE = 'SELECT * FROM drafts WHERE live_slug = ? AND status = ?';
const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const BY_CLIENT_KEY = 'SELECT * FROM drafts WHERE author_id = ? AND client_key = ?';

function draftExists(user, row) {
  return json(canSee(user, row) ? { error: 'draft_exists', draftId: row.id } : { error: 'draft_exists' }, 409);
}

// An EMPTY COPY of a live post: a draft made from the live post (live_slug) that was never saved again (rev 1) and holds no
// pictures. The app used to make one the moment a post was opened, so a post nobody edited showed as "live + draft" and kept
// other people out. The app now makes the draft at the first change; an empty copy that is still around (made by an older
// app, or by a crash before the first save) is not a draft: the posts list and the post view ignore it and the next draft
// of that post replaces it. A saved draft (rev 2 or more) or one with a picture is real.
const EMPTY_COPY_SQL = `d.live_slug IS NOT NULL AND d.rev = 1 AND NOT EXISTS (SELECT 1 FROM draft_media m WHERE m.draft_id = d.id)`;
async function isEmptyCopy(env, row) {
  if (!row || !row.live_slug || row.rev !== 1) return false;
  const m = await env.DB.prepare('SELECT 1 AS x FROM draft_media WHERE draft_id = ? LIMIT 1').bind(row.id).first();
  return !m;
}
async function dropEmptyCopy(env, id) {
  // guarded by rev = 1 again: a save that arrives in between keeps the draft (the insert that follows then meets the one-open-draft rule)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM draft_versions WHERE draft_id = ?1 AND EXISTS (SELECT 1 FROM drafts WHERE id = ?1 AND rev = 1)').bind(id),
    env.DB.prepare("DELETE FROM drafts WHERE id = ? AND rev = 1 AND status = 'draft'").bind(id),
  ]);
}

// One save, atomic: the draft moves from expectedRev to expectedRev + 1 only if nobody saved in between, the new
// version is written and versions older than the last 50 are dropped. Returns the new rev, or null when the rev moved.
async function commitSave(env, id, expectedRev, dataJson, body, slug, userId) {
  const now = Date.now();
  const newRev = expectedRev + 1;
  const out = await env.DB.batch([
    env.DB.prepare('UPDATE drafts SET data_json = ?, body = ?, slug = COALESCE(?, slug), rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ? AND status = ? RETURNING rev')
      .bind(dataJson, body, slug ?? null, now, id, expectedRev, 'draft'),
    // n = rev. When the UPDATE lost to another save that reached the same rev, that save's version is already there.
    env.DB.prepare('INSERT OR IGNORE INTO draft_versions (draft_id, n, data_json, body, saved_at, saved_by) SELECT id, rev, data_json, body, updated_at, ? FROM drafts WHERE id = ? AND rev = ?')
      .bind(userId, id, newRev),
    env.DB.prepare('DELETE FROM draft_versions WHERE draft_id = ? AND n <= (SELECT rev FROM drafts WHERE id = ?) - ?')
      .bind(id, id, KEEP_VERSIONS),
  ]).catch((e) => {
    if (isUnique(e)) throw slugUsed(); // another open draft took the slug a moment ago (index drafts_open_slug)
    throw e;
  });
  return out[0]?.results?.length === 1 ? out[0].results[0].rev : null;
}

async function saveRefused(env, id) {
  const now = await env.DB.prepare('SELECT rev, status FROM drafts WHERE id = ?').bind(id).first();
  if (!now) return error(404, 'not_found');
  if (now.status !== 'draft') return error(409, 'not_open');
  return json({ error: 'newer_version', rev: now.rev }, 409);
}

// ---------- site and posts ----------

// GET /v1/site -> {headOid, categories, authors, tags, assetNames}. tags: every tag name used on the live site
// (data/tags.json). assetNames: the file names in assets/posts at the head, sorted (the editor's picture checks).
export async function siteRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const c = await fromSite(() => catalog(env));
  let tags = [];
  try {
    const res = await ghFetch(env, `${env.SITE_ORIGIN}/data/tags.json`, { headers: { 'User-Agent': 'mayobe-cms' } });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) tags = list.map((t) => (Array.isArray(t) ? t[0] : t)).filter((t) => typeof t === 'string');
    }
  } catch {
    tags = [];
  }
  return json({ headOid: c.headOid, categories: c.categories, authors: c.authors, tags, assetNames: [...c.assetNames].sort() });
}

function slugsOf(categories, catName, labelName) {
  const list = Array.isArray(categories) ? categories : [];
  const cat = list.find((x) => x && x.name === catName);
  const label = cat && Array.isArray(cat.labels) ? cat.labels.find((x) => x && x.name === labelName) : null;
  return { category: cat?.slug ?? null, label: label?.slug ?? null };
}

const nameOf = (row) => {
  try {
    const p = JSON.parse(row.profile_json || '{}');
    if (typeof p.name === 'string' && p.name) return p.name;
  } catch { /* fall back to the invite name */ }
  return row.user_name ?? null;
};

// GET /v1/posts -> [{slug, title, url, status, category, label, date, author, draftId?, updatedAt?, readOnly, blob?, aliases?}].
// aliases (live rows): the post's old slugs from the deployed data/post-index.json, when its entry is current.
// updatedAt (ms) is the open draft's last save, on every row that has a draft.
// Live posts come from the catalog (the post file list and search.json): no post file is fetched, so this costs at
// most 3 subrequests. For a live post, category and label are mapped from search.json's names to slugs and author is
// null (search.json does not carry it). readOnly is guessed from the slug (results and past-papers posts).
export async function postsRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const c = await fromSite(() => catalog(env));
  const own = isPrivileged(user) ? '' : ' AND d.author_id = ?';
  let stmt = env.DB.prepare(`SELECT d.id, d.slug, d.live_slug, d.data_json, d.author_id, d.updated_at, d.rev, u.name AS user_name, u.profile_json,
    (${EMPTY_COPY_SQL}) AS empty_copy
    FROM drafts d LEFT JOIN users u ON u.id = d.author_id WHERE d.status = 'draft'${own} ORDER BY d.updated_at DESC`);
  if (own) stmt = stmt.bind(user.id);
  const { results: drafts } = await stmt.all();
  // the posts' old addresses (aliases), from the deployed post index: best effort, never fails the list
  const aliases = await liveAliases(env, c);

  const out = [];
  const draftOfLive = new Map();
  for (const d of drafts) {
    if (d.live_slug && c.postFiles.has(d.live_slug)) {
      if (!d.empty_copy) draftOfLive.set(d.live_slug, d); // an empty copy is not a draft (see EMPTY_COPY_SQL)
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
      label: str('label'),
      date: str('date'),
      author: str('author') ?? (nameOf(d) === null ? null : safeText(nameOf(d))),
      draftId: d.id,
      updatedAt: d.updated_at,
      rev: d.rev,
      readOnly: false,
    });
  }
  for (const slug of c.postFiles.keys()) {
    const t = c.titles.get(slug);
    const own = draftOfLive.get(slug);
    const draftId = own?.id;
    const entry = {
      slug,
      title: typeof t?.t === 'string' ? safeText(t.t) : slug,
      url: typeof t?.u === 'string' ? safeText(`${env.SITE_ORIGIN}${t.u}`) : null,
      status: draftId ? 'live+draft' : 'live',
      ...slugsOf(c.categories, t?.c, t?.l),
      date: typeof t?.d === 'string' ? safeText(t.d) : null,
      author: null,
      readOnly: APP_SLUG_RE.test(slug),
      // the post file's blob id, from the tree already read: the app's quality report keys its cache on it
      blob: c.postFiles.get(slug),
    };
    if (aliases.has(slug)) entry.aliases = aliases.get(slug);
    if (own) {
      entry.draftId = own.id;
      entry.updatedAt = own.updated_at;
      entry.rev = own.rev;
    }
    out.push(entry);
  }
  return json(out);
}

// GET /v1/posts/:slug -> {live: {data, body, oid}|null, draft: Draft|null, readOnly}. 404 when neither exists
// (for the caller: a draft they may not see does not count).
export async function postRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const slug = m[1];
  if (!SLUG_RE.test(slug)) return error(404, 'not_found');
  const live = await liveFile(env, slug);
  // With a live post only its own draft (live_slug) belongs here; a new draft is matched by slug only when no live
  // post has that slug.
  const own = !isPrivileged(user);
  const match = live ? 'live_slug = ?1' : '(live_slug = ?1 OR (live_slug IS NULL AND slug = ?1))';
  let stmt = env.DB.prepare(`SELECT * FROM drafts WHERE status = 'draft' AND ${match}${own ? ' AND author_id = ?2' : ''}
    ORDER BY live_slug IS NULL, updated_at DESC LIMIT 1`);
  stmt = own ? stmt.bind(slug, user.id) : stmt.bind(slug);
  const row = await stmt.first();
  if (!live && !row) return error(404, 'not_found');
  const real = row && !(await isEmptyCopy(env, row)) ? row : null;
  return json({
    live,
    draft: real ? await draftOut(env, real) : null,
    readOnly: Boolean(live && live.data.app !== undefined),
  });
}

// ---------- drafts ----------

// POST /v1/drafts {fromLive?: slug} or {slug?, data?, body?, clientKey?} -> 201 Draft (200: the draft that clientKey already made).
// fromLive copies the live post's front matter and body, its blob oid (baseBlob, for conflict checks at publish)
// and its slug (liveSlug). 403 read_only for results and past-papers posts; 409 draft_exists when the live post
// already has an open draft (with its id only when the caller may see that draft).
export async function createDraftRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'draft');
  const input = await readJson(request, DRAFT_JSON_LIMIT);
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
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return error(404, 'not_found');
    const existing = await env.DB.prepare(OPEN_FOR_LIVE).bind(slug, 'draft').first();
    if (existing && !(await isEmptyCopy(env, existing))) return draftExists(user, existing);
    const live = await liveFile(env, slug);
    if (!live) return error(404, 'not_found');
    if (live.data.app !== undefined) return error(403, 'read_only');
    dataJson = JSON.stringify(live.data);
    body = live.body;
    baseBlob = live.oid;
    liveSlug = slug;
    if (existing) await dropEmptyCopy(env, existing.id); // the empty copy of an older app or an earlier visit
  } else {
    // a new post's request key: the same key again (a lost answer, sent again) returns that draft as it is now
    if (input.clientKey !== undefined) {
      if (typeof input.clientKey !== 'string' || !CLIENT_KEY_RE.test(input.clientKey)) throw invalid({ clientKey: 'Request key is not valid.' });
      clientKey = input.clientKey;
      const seen = await env.DB.prepare(BY_CLIENT_KEY).bind(user.id, clientKey).first();
      if (seen) return json(await draftOut(env, seen));
    }
    slug = input.slug ?? '';
    const data = input.data ?? {};
    body = input.body ?? '';
    checkSlug(slug);
    checkData(data, { role: user.role });
    body = checkBody(body);
    await checkSlugFree(env, slug);
    dataJson = JSON.stringify(data);
  }

  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO drafts (id, slug, author_id, data_json, body, base_blob, live_slug, status, rev, updated_at, client_key)
        SELECT ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?
        WHERE (? IS NULL OR NOT EXISTS (SELECT 1 FROM drafts WHERE live_slug = ? AND status = 'draft'))
        AND (SELECT COUNT(*) FROM drafts WHERE author_id = ? AND status = 'draft') < ?`)
        .bind(id, slug, user.id, dataJson, body, baseBlob, liveSlug, now, clientKey, liveSlug, liveSlug, user.id, DRAFTS_MAX),
      env.DB.prepare('INSERT INTO draft_versions (draft_id, n, data_json, body, saved_at, saved_by) SELECT id, 1, data_json, body, updated_at, ? FROM drafts WHERE id = ?')
        .bind(user.id, id),
    ]);
  } catch (e) {
    if (!isUnique(e)) throw e;
    if (clientKey) {
      // drafts_client_key: the same request arrived twice at once
      const seen = await env.DB.prepare(BY_CLIENT_KEY).bind(user.id, clientKey).first();
      if (seen) return json(await draftOut(env, seen));
    }
    if (!liveSlug) throw slugUsed(); // drafts_open_slug: another open draft took the slug a moment ago
    // else drafts_one_open_per_live: someone started a draft of this live post a moment ago (answered below)
  }
  const row = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(id).first();
  if (!row) {
    const held = await env.DB.prepare("SELECT COUNT(*) AS n FROM drafts WHERE author_id = ? AND status = 'draft'").bind(user.id).first();
    if (held.n >= DRAFTS_MAX) return error(429, 'too_many_drafts');
    const existing = await env.DB.prepare(OPEN_FOR_LIVE).bind(liveSlug, 'draft').first();
    return existing ? draftExists(user, existing) : error(409, 'draft_exists');
  }
  await audit(env, user.id, 'draft.create', `draft:${id}`, { slug, fromLive: liveSlug });
  return json(await draftOut(env, row), 201);
}

// GET /v1/drafts/:id -> Draft
export async function getDraftRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  return json(await draftOut(env, await visibleDraft(env, user, m[1])));
}

// PUT /v1/drafts/:id {data, body, rev, slug?} -> {rev}; 409 {"error":"newer_version","rev"} when another save came
// first; 409 not_open when the draft is no longer open (published or discarded). Saves are not audited one by one.
export async function saveDraftRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const input = await readJson(request, DRAFT_JSON_LIMIT);
  if (!Number.isSafeInteger(input.rev) || input.rev < 1) return error(400, 'bad_data');
  if (input.slug !== undefined) checkSlug(input.slug);
  checkData(input.data, { role: user.role });
  const body = checkBody(input.body);
  // Checked when the slug changes (a GitHub read); publish checks it again against the head it commits on.
  if (input.slug !== undefined && input.slug !== row.slug) {
    await checkSlugFree(env, input.slug, { draftId: row.id, ownLive: row.live_slug });
  }
  const rev = await commitSave(env, row.id, input.rev, JSON.stringify(input.data), body, input.slug, user.id);
  if (rev === null) return saveRefused(env, row.id);
  return json({ rev });
}

// GET /v1/drafts/:id/versions -> [{n, savedAt, savedBy, title}], newest first.
export async function versionsRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const { results } = await env.DB.prepare('SELECT n, data_json, saved_at, saved_by FROM draft_versions WHERE draft_id = ? ORDER BY n DESC')
    .bind(row.id).all();
  return json(results.map((v) => {
    const data = JSON.parse(v.data_json);
    return { n: v.n, savedAt: v.saved_at, savedBy: v.saved_by, title: typeof data.title === 'string' ? data.title : '' };
  }));
}

// POST /v1/drafts/:id/restore/:n -> {rev}. Version n becomes the draft again as a new save (rev + 1, a new version).
export async function restoreRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const n = Number(m[2]);
  const v = await env.DB.prepare('SELECT data_json, body FROM draft_versions WHERE draft_id = ? AND n = ?').bind(row.id, n).first();
  if (!v) return error(404, 'not_found');
  const rev = await commitSave(env, row.id, row.rev, v.data_json, v.body, null, user.id);
  if (rev === null) return saveRefused(env, row.id);
  await audit(env, user.id, 'draft.restore', `draft:${row.id}`, { n, rev });
  return json({ rev });
}

// ---------- draft pictures ----------

function pictureName(raw) {
  let name;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return name.length <= NAME_MAX && (NAME_RE.test(name) || VIDEO_NAME_RE.test(name)) && !isWindowsReserved(name) ? name : null;
}

// A draft's media is a WebP picture (assets/posts/<name>) or a video file (assets/video/<name>: .webm, .mp4, or .vtt captions).
const VIDEO_PER_DRAFT = 6;
export const VIDEO_BYTES_PER_DRAFT = 18 * 1024 * 1024; // two 8 MB videos, a poster and captions
export const VIDEO_BYTES_PER_PERSON = 40 * 1024 * 1024;
const MEDIA_TYPE = { webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', vtt: 'text/vtt' };
const extOf = (name) => name.slice(name.lastIndexOf('.') + 1);

// The git blob id GitHub gives these bytes: SHA-1 of "blob <length>\0" + bytes.
export async function blobOid(bytes) {
  const head = enc.encode(`blob ${bytes.byteLength}\0`);
  const all = new Uint8Array(head.byteLength + bytes.byteLength);
  all.set(head, 0);
  all.set(bytes, head.byteLength);
  return hex(await crypto.subtle.digest('SHA-1', all));
}

// One picture, one post: the same bytes under ANOTHER name, either in assets/posts (matched by blob id) or in
// another open draft (matched by SHA-256), is refused. Answers {slug, title} of the post or draft that has it, or null
// when the picture is new. Both are null for a site picture no post uses, when the post index cannot be read, and for
// a draft the person may not see (another publisher's draft is private: no title or slug leaks). `place` says
// where it is: 'site' or 'draft'.
// The same name with the same bytes is not a reuse (a live post's own cover, or a draft replacing its own file).
async function pictureInUse(env, user, c, draftId, name, oid, sha) {
  const other = await env.DB.prepare(`SELECT d.slug, d.data_json, d.author_id FROM draft_media m JOIN drafts d ON d.id = m.draft_id
    WHERE m.sha256 = ? AND m.draft_id != ? AND d.status = 'draft' LIMIT 1`).bind(sha, draftId).first();
  if (other) {
    if (!canSee(user, other)) return { slug: null, title: null, place: 'draft' };
    let title = null;
    try {
      const t = JSON.parse(other.data_json)?.title;
      if (typeof t === 'string' && t.trim()) title = t.trim();
    } catch { /* keep null */ }
    return { slug: other.slug || null, title: title ?? (other.slug || null), place: 'draft' };
  }
  const copies = [...(c.assetOids ?? new Map())].filter(([n, o]) => o === oid && n !== name).map(([n]) => `assets/posts/${n}`);
  if (!copies.length) return null;
  try {
    const index = await postIndex(env, c);
    for (const [slug, e] of index) {
      if (e.p.some((p) => copies.includes(p))) return { slug, title: c.titles.get(slug)?.t ?? slug, place: 'site' };
    }
  } catch { /* the index could not be read: still refused, without a name */ }
  return { slug: null, title: null, place: 'site' };
}

// PUT /v1/drafts/:id/media/:name (body image/webp) -> {path: "assets/posts/<name>"}.
// 422 bad_name; 415 unsupported_type (not image/webp, or not a WebP file); 413 too_large (over 250 KB, refused
// while reading); 422 too_wide (longest side over 1400 px); 409 picture_exists (a different picture already has
// this name on the site, or another open draft uses it); 409 picture_in_use {slug, title} (the same picture under
// another name: see pictureInUse).
export async function mediaPutRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'upload');
  const row = await visibleDraft(env, user, m[1]);
  const name = pictureName(m[2]);
  if (!name) return error(422, 'bad_name');
  if (row.status !== 'draft') return error(409, 'not_open');
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = extOf(name);
  if (type !== MEDIA_TYPE[ext]) return error(415, 'unsupported_type');
  const video = ext !== 'webp';
  const bytes = await readBytes(request, video ? MEDIA_KINDS[ext].max : PICTURE_MAX);
  let info = { width: undefined, height: undefined };
  if (video) {
    // a video, or its captions: judged by its own bytes (media-spec.js), never by its name or the type the sender claims
    const r = checkMedia(ext, bytes);
    if (!r.ok) return error(r.error === 'too_large' ? 413 : 415, r.error === 'too_large' ? 'too_large' : 'unsupported_type');
  } else {
    info = webpStrict(bytes);
    if (info.error === 'bad') return error(415, 'unsupported_type');
    if (info.error) return error(422, 'picture_not_allowed'); // animated, or EXIF, XMP or a large ICC profile inside
    if (Math.max(info.width, info.height) > PICTURE_MAX_PX) return error(422, 'too_wide');
  }
  const taken = await env.DB.prepare(`SELECT 1 FROM draft_media m JOIN drafts d ON d.id = m.draft_id
    WHERE m.name = ? AND m.draft_id != ? AND d.status = 'draft' LIMIT 1`).bind(name, row.id).first();
  if (taken) return error(409, 'picture_exists');
  const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
  if (!video) {
    const c = await fromSite(() => catalog(env));
    const liveOid = c.assetOids ? c.assetOids.get(name) : (c.assetNames.has(name) ? '' : undefined);
    const oid = await blobOid(bytes);
    if (liveOid !== undefined && liveOid !== oid) return error(409, 'picture_exists');
    const inUse = await pictureInUse(env, user, c, row.id, name, oid, sha);
    if (inUse) return json({ error: 'picture_in_use', ...inUse }, 409);
  }

  // One statement checks the caps and stores the row, so two uploads at once cannot both pass: at most 10 pictures and 2 MB
  // in the draft, and 10 MB in all the open drafts of the draft's author (a picture replaced under its own name is not counted twice).
  // Videos and captions have their own count and totals (?9 = 1 for a picture, 0 for the others), so a video never uses up the
  // room of the pictures.
  const added = await env.DB.prepare(`INSERT OR REPLACE INTO draft_media (draft_id, name, bytes, sha256)
    SELECT ?1, ?2, ?3, ?4
    WHERE (SELECT COUNT(*) FROM draft_media WHERE draft_id = ?1 AND name != ?2 AND (name LIKE '%.webp') = ?9) < ?5
      AND (SELECT COALESCE(SUM(bytes), 0) FROM draft_media WHERE draft_id = ?1 AND name != ?2 AND (name LIKE '%.webp') = ?9) + ?3 <= ?6
      AND (SELECT COALESCE(SUM(m.bytes), 0) FROM draft_media m JOIN drafts d ON d.id = m.draft_id
           WHERE d.author_id = ?7 AND d.status = 'draft' AND (m.name LIKE '%.webp') = ?9 AND NOT (m.draft_id = ?1 AND m.name = ?2)) + ?3 <= ?8`)
    .bind(row.id, name, bytes.byteLength, sha, video ? VIDEO_PER_DRAFT : PICTURES_PER_DRAFT, video ? VIDEO_BYTES_PER_DRAFT : BYTES_PER_DRAFT,
      row.author_id, video ? VIDEO_BYTES_PER_PERSON : BYTES_PER_PERSON, video ? 0 : 1).run();
  if (!added.meta?.changes) {
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM draft_media WHERE draft_id = ? AND name != ? AND (name LIKE '%.webp') = ?`).bind(row.id, name, video ? 0 : 1).first();
    if (video) return error(422, n.n >= VIDEO_PER_DRAFT ? 'too_many_files' : 'files_too_large');
    return error(422, n.n >= PICTURES_PER_DRAFT ? 'too_many_pictures' : 'pictures_too_large');
  }
  try {
    await env.MEDIA.put(`drafts/${row.id}/${name}`, bytes, { httpMetadata: { contentType: MEDIA_TYPE[ext] } });
  } catch (e) {
    await env.DB.prepare('DELETE FROM draft_media WHERE draft_id = ? AND name = ?').bind(row.id, name).run();
    throw e;
  }
  await audit(env, user.id, 'media.add', `draft:${row.id}`, { name, bytes: bytes.byteLength, width: info.width, height: info.height });
  return json({ path: video ? `assets/video/${name}` : `assets/posts/${name}` });
}

// GET /v1/drafts/:id/media/:name -> the WebP, or 404.
export async function mediaGetRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const name = pictureName(m[2]);
  if (!name) return error(404, 'not_found');
  const known = await env.DB.prepare('SELECT 1 FROM draft_media WHERE draft_id = ? AND name = ?').bind(row.id, name).first();
  const obj = known ? await env.MEDIA.get(`drafts/${row.id}/${name}`) : null;
  if (!obj) return error(404, 'not_found');
  return new Response(await obj.arrayBuffer(), {
    status: 200,
    headers: { 'content-type': MEDIA_TYPE[extOf(name)], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

// DELETE /v1/drafts/:id/media/:name -> 204, or 404.
export async function mediaDeleteRoute(request, m, env) {
  const { user } = await requireSession(env, request);
  const row = await visibleDraft(env, user, m[1]);
  const name = pictureName(m[2]);
  if (!name) return error(404, 'not_found');
  if (row.status !== 'draft') return error(409, 'not_open');
  const r = await env.DB.prepare('DELETE FROM draft_media WHERE draft_id = ? AND name = ?').bind(row.id, name).run();
  if (!r.meta?.changes) return error(404, 'not_found');
  await env.MEDIA.delete(`drafts/${row.id}/${name}`);
  await audit(env, user.id, 'media.delete', `draft:${row.id}`, { name });
  return noContent();
}
